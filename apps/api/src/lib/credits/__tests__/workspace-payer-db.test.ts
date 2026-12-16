/**
 * K6 — who pays (collaboration V1), end to end on a real Postgres (CI's db-tests job: the runtime role is
 * blitz_api_app, NOBYPASSRLS, so the 0051 account policies bite and the privileged path is what lets a member's ask
 * reach the workspace's funding). One harness; each request names its caller.
 *
 *   - gina (Can edit, switch on) asks: the charge lands on the OWNER's account, spent_by_user_id = gina; her own
 *     balance is untouched.
 *   - otto (Can edit, switch off) asks: his own account pays.
 *   - the owner asks: the owner's account, as before K6.
 *   - empty balances refuse before any model call, with the right line for each payer (ws_empty / me_empty).
 *   - Can view can't start a run; a non-member can't use the privileged path (route and function level).
 *   - "Moe's work here": the owner reads this month per person, scoped to the workspace.
 *
 * Flips the global billing_settings row to enforce for its duration (as run-credit-ceiling does) and restores it.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../../moe-content/store.js";
import type { Database } from "../../../db/index.js";
import { NotAFundedMemberError, fundedRunner, resolvePayer, settleOnPayer } from "../payer.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

const collabOn = () =>
  setSnapshot({
    version: 1,
    values: new Map([["setting:collab.enabled", 1]]),
    hashes: new Map([["setting:collab.enabled", "x"]]),
  });

describe.runIf(RUN)("K6: who pays for Moe in a shared workspace", () => {
  const P = "00000000-0000-0000-0000-00000006b0";
  const orgId = `${P}01`;
  const clerkOrgId = "clerk_org_k6_pay";
  // Workspace W: funded owner, gina on the switch, otto off, vera Can view.
  const owner = `${P}11`;
  const gina = `${P}12`;
  const otto = `${P}13`;
  const vera = `${P}14`;
  const nina = `${P}15`; // in no workspace here
  // Workspace E: the owner's balance is empty; eve on the switch (her own is full), fay off (her own is empty).
  const ownerE = `${P}21`;
  const eve = `${P}22`;
  const fay = `${P}23`;
  // Workspace M: the owner has no billing account yet (an admin owner, never provisioned); mia is on the switch.
  const ownerM = `${P}24`;
  const mia = `${P}25`;
  const ws = `${P}31`;
  const wsE = `${P}32`;
  const wsM = `${P}33`;
  const acc = {
    owner: `${P}41`,
    gina: `${P}42`,
    otto: `${P}43`,
    ownerE: `${P}44`,
    eve: `${P}45`,
    fay: `${P}46`,
  };
  const people: Array<[string, string, string]> = [
    [owner, "ana@k6pay.test", "Ana Owner"],
    [gina, "gina-k6pay@gmail.com", "Gina"],
    [otto, "otto@k6pay.test", "Otto"],
    [vera, "vera@k6pay.test", "Vera"],
    [nina, "nina@k6pay.test", "Nina"],
    [ownerE, "erin@k6pay.test", "Erin Owner"],
    [eve, "eve@k6pay.test", "Eve"],
    [fay, "fay@k6pay.test", "Fay"],
    [ownerM, "max@k6pay.test", "Max Owner"],
    [mia, "mia@k6pay.test", "Mia"],
  ];
  const turn = fakeTurn();
  let h: Harness;
  let priorEnforcementMode: string | null = null;

  const clerkOf = (id: string) => `clerk_k6pay_${id.slice(-2)}`;
  const as = (userId: string) => ({ "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId });
  const headers = (userId: string) => ({ "Content-Type": "application/json", ...as(userId) });
  /** A Moe ask as `userId`: the status, and the body (the 402's JSON, or the SSE text). */
  const ask = async (userId: string, workspaceId: string) => {
    const res = await fetch(`${h.baseUrl}/workspaces/${workspaceId}/moe/run`, {
      method: "POST",
      headers: headers(userId),
      body: JSON.stringify({ prompt: "research everything" }),
    });
    const text = await res.text();
    return { status: res.status, text, json: () => JSON.parse(text) as Record<string, unknown> };
  };
  const debits = async (accountId: string) =>
    h.migratorClient!`
      SELECT spent_by_user_id::text AS by, credits FROM credit_ledger
       WHERE account_id = ${accountId} AND kind = 'debit' ORDER BY created_at`;
  const deps = () => ({
    db: h.fastify.db as Database,
    adminDb: h.fastify.adminDb as Database,
    ensureUserBillingAccount: h.fastify.ensureUserBillingAccount,
  });

  beforeAll(async () => {
    collabOn();
    h = await createHarness({
      useRealDb: true,
      fixtures: { userId: owner, clerkUserId: clerkOf(owner), orgId, clerkOrgId, workspaceId: ws },
      orchestrator: { runTurn: turn },
      routes: async (f) => {
        const { default: people } = await import("../../../routes/workspaces/people.js");
        await f.register(people);
      },
    });
    const m = h.migratorClient!;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
            VALUES (${orgId}, ${clerkOrgId}, 'Org K6 pay', true)
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    for (const [id, email, name] of people)
      await m`INSERT INTO users (id, email, name, clerk_user_id)
              VALUES (${id}, ${email}, ${name}, ${clerkOf(id)})
              ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
              (${ws}, 'K6 pay', ${owner}, ${orgId}),
              (${wsE}, 'K6 pay empty', ${ownerE}, ${orgId}),
              (${wsM}, 'K6 pay mint', ${ownerM}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role, pays_from_workspace) VALUES
              (${ws}, ${owner}, 'owner', true),
              (${ws}, ${gina}, 'editor', true),
              (${ws}, ${otto}, 'editor', false),
              (${ws}, ${vera}, 'viewer', true),
              (${wsE}, ${ownerE}, 'owner', true),
              (${wsE}, ${eve}, 'editor', true),
              (${wsE}, ${fay}, 'editor', false),
              (${wsM}, ${ownerM}, 'owner', true),
              (${wsM}, ${mia}, 'editor', true)
            ON CONFLICT DO NOTHING`;
    await m`INSERT INTO credit_accounts
              (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits, has_purchased)
            VALUES
              (${acc.owner}, 'user', ${owner}, 'payg', 10000, 10000, true),
              (${acc.gina}, 'user', ${gina}, 'payg', 10000, 10000, true),
              (${acc.otto}, 'user', ${otto}, 'payg', 10000, 10000, true),
              (${acc.ownerE}, 'user', ${ownerE}, 'payg', 0, 100, true),
              (${acc.eve}, 'user', ${eve}, 'payg', 10000, 10000, true),
              (${acc.fay}, 'user', ${fay}, 'payg', 0, 100, true)
            ON CONFLICT (id) DO NOTHING`;
    const [prior] = await m`SELECT enforcement_mode FROM billing_settings WHERE key = 'default'`;
    priorEnforcementMode = (prior?.enforcement_mode as string | undefined) ?? null;
    await m`INSERT INTO billing_settings (key, enforcement_mode) VALUES ('default', 'enforce')
            ON CONFLICT (key) DO UPDATE SET enforcement_mode = 'enforce'`;
  });

  afterAll(async () => {
    setSnapshot(EMPTY_SNAPSHOT);
    if (!h) return;
    const m = h.migratorClient!;
    if (priorEnforcementMode === null) await m`DELETE FROM billing_settings WHERE key = 'default'`;
    else
      await m`UPDATE billing_settings SET enforcement_mode = ${priorEnforcementMode} WHERE key = 'default'`;
    const ids = people.map((p) => p[0]);
    await m`DELETE FROM metered_usage_events WHERE workspace_id IN (${ws}, ${wsE}, ${wsM})`;
    await m`DELETE FROM credit_ledger WHERE account_id IN (
              SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id IN ${m(ids)})`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id IN ${m(ids)}`;
    await m`DELETE FROM moe_runs WHERE workspace_id IN (${ws}, ${wsE}, ${wsM})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${ws}, ${wsE}, ${wsM})`;
    await m`DELETE FROM workspaces WHERE id IN (${ws}, ${wsE}, ${wsM})`;
    await m`DELETE FROM users WHERE id IN ${m(ids)}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await h.close();
  });

  it("a member on the switch is charged to the workspace's funding, named on the charge; her own is untouched", async () => {
    const r = await ask(gina, ws);
    expect(r.status).toBe(200);
    expect(r.text).toContain("run:completed");
    const onOwner = await debits(acc.owner);
    expect(onOwner.map((d) => d.by)).toContain(gina);
    expect(await debits(acc.gina)).toHaveLength(0);
    const events = await h.migratorClient!`
      SELECT DISTINCT account_id::text AS account FROM metered_usage_events
       WHERE workspace_id = ${ws} AND user_id = ${gina}`;
    expect(events.map((e) => e.account)).toEqual([acc.owner]);
  });

  it("an owner with no account yet gets one on the first ask on the switch; the member is charged to it", async () => {
    const m = h.migratorClient!;
    expect(
      await m`SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${ownerM}`
    ).toHaveLength(0);
    const r = await ask(mia, wsM);
    expect(r.status).toBe(200);
    expect(r.text).toContain("run:completed");
    const [made] = await m`
      SELECT id::text AS id FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${ownerM}`;
    expect(made).toBeTruthy();
    expect((await debits(made!.id as string)).map((d) => d.by)).toContain(mia);
    // Mia was charged nothing on an account of her own (none was made for her).
    expect(
      await m`SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${mia}`
    ).toHaveLength(0);
  });

  it("the switch turned off while the work runs: the settle is left to the reconciler, the work carries on", async () => {
    const payer = await resolvePayer(deps(), { userId: gina, orgId }, ws);
    expect(payer.kind).toBe("workspace");
    const m = h.migratorClient!;
    await m`UPDATE workspace_members SET pays_from_workspace = false
             WHERE workspace_id = ${ws} AND user_id = ${gina}`;
    try {
      const warned: string[] = [];
      const out = await settleOnPayer(payer, async () => "settled", {
        warn: (_o, msg) => warned.push(msg),
      });
      expect(out).toBeNull();
      expect(warned).toHaveLength(1);
    } finally {
      await m`UPDATE workspace_members SET pays_from_workspace = true
               WHERE workspace_id = ${ws} AND user_id = ${gina}`;
    }
  });

  it("a member with the switch off pays from their own balance", async () => {
    const r = await ask(otto, ws);
    expect(r.status).toBe(200);
    expect((await debits(acc.otto)).map((d) => d.by)).toEqual([otto]);
    expect((await debits(acc.owner)).map((d) => d.by)).not.toContain(otto);
  });

  it("the owner's ask is unchanged: the owner's account, named the owner", async () => {
    const r = await ask(owner, ws);
    expect(r.status).toBe(200);
    expect((await debits(acc.owner)).map((d) => d.by)).toContain(owner);
  });

  it("an empty workspace balance refuses before any model call, with the workspace's line; no fallback", async () => {
    const before = turn.calls.length;
    const r = await ask(eve, wsE);
    expect(r.status).toBe(402);
    expect(r.json()).toMatchObject({
      error: "out_of_budget",
      line: "ws_empty",
      vars: { name: "Erin Owner" },
      message: "This workspace's balance is empty. Erin Owner can top it up.",
    });
    expect(turn.calls.length).toBe(before);
    expect(await debits(acc.eve)).toHaveLength(0);
    // The owner, on the same empty funding: the same line.
    const o = await ask(ownerE, wsE);
    expect(o.status).toBe(402);
    expect(o.json()).toMatchObject({ line: "ws_empty" });
    expect(turn.calls.length).toBe(before);
  });

  it("an empty own balance refuses before any model call, with the own-balance line", async () => {
    const before = turn.calls.length;
    const r = await ask(fay, wsE);
    expect(r.status).toBe(402);
    expect(r.json()).toMatchObject({
      error: "out_of_budget",
      line: "me_empty",
      message: "Your balance is empty. Top up, or ask Erin Owner to have the workspace pay.",
    });
    expect(turn.calls.length).toBe(before);
  });

  it("Can view can't start a run, and a non-member is refused at the route", async () => {
    const before = turn.calls.length;
    expect((await ask(vera, ws)).status).toBeGreaterThanOrEqual(403);
    expect((await ask(nina, ws)).status).toBeGreaterThanOrEqual(403);
    expect(turn.calls.length).toBe(before);
    expect((await debits(acc.owner)).map((d) => d.by)).not.toContain(nina);
  });

  it("the privileged path refuses anyone but a Can edit member with the switch on", async () => {
    const read = (userId: string) =>
      fundedRunner(h.fastify.adminDb as Database, ws, userId)(async () => "read");
    await expect(read(gina)).resolves.toBe("read");
    for (const who of [nina, otto, vera, owner])
      await expect(read(who)).rejects.toBeInstanceOf(NotAFundedMemberError);
    // The resolver itself: only gina is a workspace payer.
    const kind = async (userId: string) => (await resolvePayer(deps(), { userId, orgId }, ws)).kind;
    expect(await kind(gina)).toBe("workspace");
    expect(await kind(otto)).toBe("own");
    expect(await kind(owner)).toBe("own");
    expect(await kind(nina)).toBe("own");
    expect((await resolvePayer(deps(), { userId: gina, orgId }, ws)).account?.accountId).toBe(
      acc.owner
    );
  });

  it("collaboration off: everyone pays their own, as before K6", async () => {
    setSnapshot(EMPTY_SNAPSHOT);
    try {
      expect((await resolvePayer(deps(), { userId: gina, orgId }, ws)).kind).toBe("own");
      await expect(
        fundedRunner(h.fastify.adminDb as Database, ws, gina)(async () => 1)
      ).rejects.toBeInstanceOf(NotAFundedMemberError);
    } finally {
      collabOn();
    }
  });

  it("Moe's work here: the owner reads this month per person from the workspace's funding; nobody else can", async () => {
    const res = await fetch(`${h.baseUrl}/workspaces/${ws}/people/spend`, {
      headers: as(owner),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      people: Array<{ userId: string; asks: number; usd: number }>;
    };
    const byId = new Map(body.people.map((p) => [p.userId, p]));
    expect(byId.get(gina)?.asks).toBeGreaterThanOrEqual(1);
    expect(byId.get(owner)?.asks).toBeGreaterThanOrEqual(1);
    // Otto paid his own: not the workspace's funding.
    expect(byId.has(otto)).toBe(false);
    const asGina = await fetch(`${h.baseUrl}/workspaces/${ws}/people/spend`, {
      headers: as(gina),
    });
    expect(asGina.status).toBe(403);
  });
});
