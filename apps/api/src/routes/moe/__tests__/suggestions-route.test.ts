/**
 * Suggestion chips on a real database: GET /moe/suggestions and POST /moe/suggestions/refresh. A saved set is given
 * again at no charge while its basis holds; new work makes a new one; refresh always makes one and is charged; every
 * fixed answer (first visit, no balance, disabled, failed) is free. The fast model is scripted and Redis is an
 * in-memory stand-in; no paid call. Needs DATABASE_URL (a scratch database); skipped without one.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { registerSuggestionRoutes, suggestionsResponseSchema } from "../suggestions.js";
import type { CallOpts, CallResult } from "../../../moe-next/llm.js";
import type * as UpdateStore from "../update-store.js";
import type * as SuggestionsStore from "../suggestions-store.js";

/** S3: how many times a chat thread is read in full (update-store.ts loadThreadMessages). */
const threadLoads = vi.hoisted(() => ({ n: 0 }));
vi.mock("../update-store.js", async (importOriginal) => {
  const real = await importOriginal<typeof UpdateStore>();
  return {
    ...real,
    loadThreadMessages: (...args: Parameters<typeof real.loadThreadMessages>) => {
      threadLoads.n++;
      return real.loadThreadMessages(...args);
    },
  };
});

/** Review M2: how many times Home's answers and documents are read in full (suggestions-store.ts loadHomeFacts). */
const homeReads = vi.hoisted(() => ({ n: 0 }));
vi.mock("../suggestions-store.js", async (importOriginal) => {
  const real = await importOriginal<typeof SuggestionsStore>();
  return {
    ...real,
    loadHomeFacts: (...args: Parameters<typeof real.loadHomeFacts>) => {
      homeReads.n++;
      return real.loadHomeFacts(...args);
    },
  };
});

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

/** Just enough of ioredis for the saved sets: get, set (EX, NX), del; `broken` makes every call fail. */
function fakeRedis() {
  const store = new Map<string, string>();
  const state = { broken: false };
  const check = () => {
    if (state.broken) throw new Error("redis down");
  };
  const client = {
    async get(k: string) {
      check();
      return store.get(k) ?? null;
    },
    async set(k: string, v: string, ...args: (string | number)[]) {
      check();
      if (args.includes("NX") && store.has(k)) return null;
      store.set(k, v);
      return "OK";
    },
    async del(k: string) {
      check();
      return store.delete(k) ? 1 : 0;
    },
  };
  return { store, state, client: client as unknown as NonNullable<FastifyInstance["redis"]> };
}

/**
 * A set of three chips whose subject is its own (Area<n>, Region<n>): two sets share too few subject words to count as
 * the same subject (suggestions.ts sameTopic), so a refresh's new set is never taken for a repeat of the old one.
 */
const CHIPS = (n: number) =>
  JSON.stringify({
    chips: [
      {
        kind: "compare",
        text: `Area${n} pod prices ${n}`,
        fill: `Pod prices in Area${n} and Region${n} (${n}).`,
      },
      {
        kind: "slides",
        text: `Slides on Area${n} ${n}`,
        fill: `Make six slides on Area${n} and Region${n} pods (${n}).`,
      },
      {
        kind: "sources",
        text: `Region${n} pod share ${n}`,
        fill: `Pod share in Region${n} and Area${n} (${n}).`,
      },
    ],
  });

describe.runIf(RUN)("/moe/suggestions", () => {
  const orgId = "00000000-0000-0000-0000-0000000007e1";
  const userId = "00000000-0000-0000-0000-0000000007e2";
  const clerkOrgId = "clerk_7e1";
  const clerkUserId = "clerk_u_7e2";
  const wsId = "00000000-0000-0000-0000-0000000007e3";
  const emptyWsId = "00000000-0000-0000-0000-0000000007e4";
  const otherWsId = "00000000-0000-0000-0000-0000000007e5";
  const otherUserId = "00000000-0000-0000-0000-0000000007e6";
  const runId = "00000000-0000-0000-0000-0000000007e7";
  const accountId = "00000000-0000-0000-0000-0000000007e8";
  const headers = { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId };
  // B1: a company member and a solo user, neither with a credit account.
  const memberId = "00000000-0000-0000-0000-0000000007f1";
  const soloId = "00000000-0000-0000-0000-0000000007f2";
  const soloOrgId = "00000000-0000-0000-0000-0000000007f0";
  const soloWsId = "00000000-0000-0000-0000-0000000007f3";
  const soloRunId = "00000000-0000-0000-0000-0000000007f4";
  // S4: a workspace whose newest messages are a clarifying question and a failed turn.
  const solarWsId = "00000000-0000-0000-0000-0000000007d1";
  const solarRunA = "00000000-0000-0000-0000-0000000007d2";
  const solarRunB = "00000000-0000-0000-0000-0000000007d3";

  let harness: Harness;
  const redis = fakeRedis();
  let content = CHIPS(1);
  const usd = 0.05;
  const asked: CallOpts[] = [];
  let throwNext = false;
  /** Replies to give, in order, before falling back to `content`. */
  const replies: string[] = [];
  /** Run while the model is "writing" (to change Redis under a GET that is making a set). */
  let duringCall: (() => void) | null = null;
  const fastCall = async (o: CallOpts): Promise<CallResult> => {
    if (throwNext) {
      throwNext = false;
      throw new Error("together 503");
    }
    asked.push(o);
    if (duringCall) {
      const run = duringCall;
      duringCall = null;
      run();
    }
    return {
      message: { role: "assistant", content: replies.shift() ?? content },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 300,
      inTok: 900,
      cachedTok: 0,
      outTok: 200,
      thinkTok: 0,
      usd,
    };
  };
  let priorEnforcementMode: string | null = null;

  const get = (query: string) =>
    harness.fastify.inject({ method: "GET", url: `/moe/suggestions?${query}`, headers });
  const refresh = (payload: unknown) =>
    harness.fastify.inject({
      method: "POST",
      url: "/moe/suggestions/refresh",
      headers,
      payload: payload as never,
    });
  const events = async (operation: string) => {
    const m = harness.migratorClient!;
    return m<
      {
        operation: string;
        status: string;
        billable: boolean;
        provider_cost_usd: string;
        customer_cost_usd: string;
        settled_ledger_id: string | null;
        workspace_id: string | null;
        moe_run_id: string | null;
        metadata: Record<string, unknown>;
      }[]
    >`SELECT operation, status, billable, provider_cost_usd, customer_cost_usd, settled_ledger_id, workspace_id,
             moe_run_id, metadata
      FROM metered_usage_events WHERE user_id = ${userId} AND operation = ${operation}
        AND workspace_id IS DISTINCT FROM ${solarWsId} ORDER BY created_at`;
  };
  const ledger = async () => {
    const m = harness.migratorClient!;
    return m<{ id: string; description: string; action: string }[]>`
      SELECT id, description, action FROM credit_ledger WHERE spent_by_user_id = ${userId} ORDER BY created_at`;
  };

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      redis: redis.client,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      routes: (fastify) =>
        registerSuggestionRoutes(fastify, {
          fastCall,
          skipApiKeyCheck: true,
          now: () => new Date("2026-10-21T10:00:00Z"),
          waitMs: 900,
        }),
    });
    const m = harness.migratorClient!;
    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Org 7E')
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES
              (${userId}, 'u7e2@rls.test', 'U 7E2', ${clerkUserId}),
              (${otherUserId}, 'u7e6@rls.test', 'U 7E6', 'clerk_u_7e6')
            ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
              (${wsId}, 'Coffee pods', ${userId}, ${orgId}),
              (${emptyWsId}, 'Untitled', ${userId}, ${orgId}),
              (${otherWsId}, 'Not yours', ${otherUserId}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
              (${wsId}, ${userId}, 'owner'),
              (${emptyWsId}, ${userId}, 'owner'),
              (${otherWsId}, ${otherUserId}, 'owner')
            ON CONFLICT DO NOTHING`;
    await m`INSERT INTO credit_accounts (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
            VALUES (${accountId}, 'user', ${userId}, 'trial', 10000, 10000) ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status)
            VALUES (${runId}, ${wsId}, ${userId}, 'German pod market', 'completed')`;
    await m`INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
      (${runId}, 'user', ${JSON.stringify([{ type: "text", text: "How big is the German pod market?" }])}::jsonb, 1),
      (${runId}, 'assistant', ${JSON.stringify([
        {
          type: "text",
          text: "The German coffee pod market was €1.3 billion in 2024. Next, compare own-label prices.",
        },
      ])}::jsonb, 2)`;
    const [doc] = await m<{ id: string }[]>`
      INSERT INTO documents (workspace_id, title, format, mime_type, size_bytes)
      VALUES (${wsId}, 'Pod market brief', 'simpledoc', 'application/x-simpledoc', 0) RETURNING id`;
    await m`INSERT INTO simple_docs (document_id, yjs_state, content_text)
            VALUES (${doc!.id}, '\\x00'::bytea, ${"# Pod market brief\n\nGermany leads Europe in coffee pods."})`;
    await m`INSERT INTO documents (workspace_id, title, format, mime_type, uploaded_by, size_bytes)
            VALUES (${wsId}, 'Supplier RFI responses.pdf', 'pdf', 'application/pdf', ${userId}, 1000)`;
    // B1 fixtures: a company member of the shared workspace, and a solo user in their own personal org, no accounts.
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${soloOrgId}, 'clerk_7f0', 'Solo 7F', true)
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES
              (${memberId}, 'u7f1@rls.test', 'U 7F1', 'clerk_u_7f1'),
              (${soloId}, 'u7f2@rls.test', 'U 7F2', 'clerk_u_7f2')
            ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${soloWsId}, 'Heat pumps', ${soloId}, ${soloOrgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
              (${wsId}, ${memberId}, 'editor'),
              (${soloWsId}, ${soloId}, 'owner')
            ON CONFLICT DO NOTHING`;
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status)
            VALUES (${soloRunId}, ${soloWsId}, ${soloId}, 'UK heat pumps', 'completed')`;
    await m`INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
      (${soloRunId}, 'user', ${JSON.stringify([{ type: "text", text: "How many heat pumps were sold in the UK?" }])}::jsonb, 1),
      (${soloRunId}, 'assistant', ${JSON.stringify([{ type: "text", text: "About 60,000 in 2024 [S1.1]." }])}::jsonb, 2)`;
    // S4 fixtures: run A (completed) ends with Moe asking the analyst something; run B, newer, errored mid-turn.
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${solarWsId}, 'Solar panels', ${userId}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${solarWsId}, ${userId}, 'owner')
            ON CONFLICT DO NOTHING`;
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status, last_message_at) VALUES
      (${solarRunA}, ${solarWsId}, ${userId}, 'UK solar', 'completed', '2026-10-01T10:00:00Z'),
      (${solarRunB}, ${solarWsId}, ${userId}, 'France solar', 'errored', '2026-10-20T10:00:00Z')`;
    await m`INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
      (${solarRunA}, 'user', ${JSON.stringify([{ type: "text", text: "How big is the UK solar market?" }])}::jsonb, 1),
      (${solarRunA}, 'assistant', ${JSON.stringify([
        { type: "text", text: "The UK solar market was £2bn in 2024" },
        { type: "cite", toolUseId: "t1", sourceIds: ["s1"] },
        { type: "text", text: "." },
      ])}::jsonb, 2),
      (${solarRunA}, 'user', ${JSON.stringify([{ type: "text", text: "And Germany?" }])}::jsonb, 3),
      (${solarRunA}, 'assistant', ${JSON.stringify([
        {
          type: "text",
          text: "Which part of Germany's market do you mean: rooftop or utility-scale?",
        },
      ])}::jsonb, 4),
      (${solarRunB}, 'user', ${JSON.stringify([{ type: "text", text: "What about France?" }])}::jsonb, 1),
      (${solarRunB}, 'assistant', ${JSON.stringify([{ type: "text", text: "Searching French sources" }])}::jsonb, 2)`;
    const [prior] = await m`SELECT enforcement_mode FROM billing_settings WHERE key = 'default'`;
    priorEnforcementMode = (prior?.enforcement_mode as string | undefined) ?? null;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    redis.state.broken = false;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    if (priorEnforcementMode === null) await m`DELETE FROM billing_settings WHERE key = 'default'`;
    else
      await m`UPDATE billing_settings SET enforcement_mode = ${priorEnforcementMode} WHERE key = 'default'`;
    await m`DELETE FROM metered_usage_events WHERE user_id = ${userId}`;
    const all = [wsId, emptyWsId, otherWsId, soloWsId, solarWsId];
    const people = [userId, otherUserId, memberId, soloId];
    await m`DELETE FROM metered_usage_events WHERE user_id IN ${m(people)}`;
    await m`DELETE FROM moe_runs WHERE workspace_id IN ${m(all)}`;
    await m`DELETE FROM documents WHERE workspace_id IN ${m(all)}`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN ${m(all)}`;
    await m`DELETE FROM workspaces WHERE id IN ${m(all)}`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id IN ${m(people)}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id IN ${m(people)}`;
    await m`DELETE FROM users WHERE id IN ${m(people)}`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${soloOrgId})`;
    await harness.close();
  });

  it("refuses a bad query, and a workspace the caller cannot see (404)", async () => {
    expect((await get("where=workspace")).statusCode).toBe(400);
    expect((await get("where=office")).statusCode).toBe(400);
    expect((await get(`where=workspace&workspaceId=not-a-uuid`)).statusCode).toBe(400);
    const other = await get(`where=workspace&workspaceId=${otherWsId}`);
    expect(other.statusCode).toBe(404);
    const otherRefresh = await refresh({ where: "workspace", workspaceId: otherWsId });
    expect(otherRefresh.statusCode).toBe(404);
    expect(asked).toHaveLength(0);
  });

  it("B1: a company member with no credit account gets no_balance; no account is made, nothing charged", async () => {
    const m = harness.migratorClient!;
    const as = { "x-test-user-id": memberId, "x-test-clerk-org-id": clerkOrgId };
    const n = asked.length;
    for (const res of [
      await harness.fastify.inject({
        method: "GET",
        url: `/moe/suggestions?where=workspace&workspaceId=${wsId}`,
        headers: as,
      }),
      await harness.fastify.inject({
        method: "GET",
        url: "/moe/suggestions?where=home",
        headers: as,
      }),
      await harness.fastify.inject({
        method: "POST",
        url: "/moe/suggestions/refresh",
        headers: as,
        payload: { where: "workspace", workspaceId: wsId },
      }),
    ])
      expect(res.json()).toEqual({ chips: [], source: "fixed", reason: "no_balance" });
    expect(asked.length).toBe(n);
    expect(await m`SELECT 1 FROM credit_accounts WHERE owner_id = ${memberId}`).toHaveLength(0);
    expect(await m`SELECT 1 FROM metered_usage_events WHERE user_id = ${memberId}`).toHaveLength(0);
  });

  it("B1: a solo user with no credit account gets no_balance; no account is made, nothing charged", async () => {
    const m = harness.migratorClient!;
    const as = { "x-test-user-id": soloId, "x-test-clerk-org-id": "clerk_7f0" };
    const n = asked.length;
    const ws = await harness.fastify.inject({
      method: "GET",
      url: `/moe/suggestions?where=workspace&workspaceId=${soloWsId}`,
      headers: as,
    });
    expect(ws.json()).toEqual({ chips: [], source: "fixed", reason: "no_balance" });
    const home = await harness.fastify.inject({
      method: "POST",
      url: "/moe/suggestions/refresh",
      headers: as,
      payload: { where: "home" },
    });
    expect(home.json()).toEqual({ chips: [], source: "fixed", reason: "no_balance" });
    expect(asked.length).toBe(n);
    expect(
      await m`SELECT 1 FROM credit_accounts WHERE owner_id IN (${soloId}, ${soloOrgId})`
    ).toHaveLength(0);
    expect(await m`SELECT 1 FROM metered_usage_events WHERE user_id = ${soloId}`).toHaveLength(0);
  });

  it("S4: the latest answer skips Moe's clarifying question and a failed turn, as next questions do", async () => {
    content = CHIPS(40);
    const res = await get(`where=workspace&workspaceId=${solarWsId}`);
    expect(res.json()).toMatchObject({ source: "model" });
    const user = String(asked.at(-1)!.messages[1]!.content);
    asked.pop();
    expect(user).toContain("The UK solar market was £2bn in 2024.");
    expect(user).toContain("Q: How big is the UK solar market?");
    expect(user).not.toContain("Which part of Germany");
    expect(user).not.toContain("Searching French sources");
  });

  it("a workspace with nothing in it: the fixed sets (first visit), no call, no charge", async () => {
    const res = await get(`where=workspace&workspaceId=${emptyWsId}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ chips: [], source: "fixed", reason: "first_visit" });
    const r = await refresh({ where: "workspace", workspaceId: emptyWsId, shown: [] });
    expect(r.json()).toEqual({ chips: [], source: "fixed", reason: "first_visit" });
    expect(asked).toHaveLength(0);
  });

  it("workspace: makes a set from the answer, documents and files, saves it and charges once", async () => {
    content = CHIPS(1);
    const res = await get(`where=workspace&workspaceId=${wsId}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(suggestionsResponseSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({ source: "model", generatedAt: "2026-10-21T10:00:00.000Z" });
    expect(body.chips).toHaveLength(3);
    expect(body.chips[0]).toEqual({
      kind: "compare",
      text: "Area1 pod prices 1",
      fill: "Pod prices in Area1 and Region1 (1).",
    });
    expect(asked).toHaveLength(1);
    const user = String(asked[0]!.messages[1]!.content);
    expect(user).toContain("MOMENT: workspace");
    expect(user).toContain("THE WORKSPACE\nCoffee pods");
    expect(user).toContain("THE LATEST ANSWER (German pod market)");
    expect(user).toContain("Q: How big is the German pod market?");
    expect(user).toContain('- "Pod market brief": Germany leads Europe in coffee pods.');
    expect(user).toContain('- "Supplier RFI responses.pdf"');
    expect(String(asked[0]!.messages[0]!.content)).toContain("workspace: ");
    // Saved in Redis for the user and workspace.
    expect([...redis.store.keys()]).toContain(`moe:suggest:v1:ws:${userId}:${wsId}`);

    // Charged through the meter at the policy's margin, settled into one "Suggestions" debit.
    const ev = await events("llm.suggest.workspace");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({
      status: "succeeded",
      billable: true,
      workspace_id: wsId,
      moe_run_id: null,
    });
    expect(ev[0]!.metadata).toMatchObject({ label: "Suggestions", where: "workspace" });
    expect(Number(ev[0]!.provider_cost_usd)).toBeCloseTo(0.05, 6);
    expect(Number(ev[0]!.customer_cost_usd)).toBeGreaterThan(Number(ev[0]!.provider_cost_usd));
    expect(ev[0]!.settled_ledger_id).not.toBeNull();
    const debits = await ledger();
    expect(debits.at(-1)).toMatchObject({ description: "Suggestions", action: "moe_chat" });
  });

  it("opening the workspace again with nothing new: the saved set, no call, no charge", async () => {
    const before = await ledger();
    const loads = threadLoads.n;
    const res = await get(`where=workspace&workspaceId=${wsId}`);
    expect(res.json().chips[0].text).toBe("Area1 pod prices 1");
    const again = await get(`where=workspace&workspaceId=${wsId}`);
    expect(again.json()).toEqual(res.json());
    expect(asked).toHaveLength(1);
    expect(await events("llm.suggest.workspace")).toHaveLength(1);
    expect(await ledger()).toHaveLength(before.length);
    // S3: a saved set whose basis holds is given back without reading the chat thread.
    expect(threadLoads.n).toBe(loads);
  });

  it("a document added changes the basis: a new set, charged once", async () => {
    const m = harness.migratorClient!;
    await m`INSERT INTO documents (workspace_id, title, format, mime_type, uploaded_by, size_bytes)
            VALUES (${wsId}, 'Price list 2026.xlsx', 'xlsx',
                    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ${userId}, 1000)`;
    content = CHIPS(2);
    const res = await get(`where=workspace&workspaceId=${wsId}`);
    expect(res.json().chips[0].text).toBe("Area2 pod prices 2");
    expect(asked).toHaveLength(2);
    expect(String(asked[1]!.messages[1]!.content)).toContain('"Price list 2026.xlsx"');
    expect(await events("llm.suggest.workspace")).toHaveLength(2);
    await get(`where=workspace&workspaceId=${wsId}`);
    expect(asked).toHaveLength(2);
  });

  it("refresh always makes a set, avoids what was shown, saves it and is charged", async () => {
    content = CHIPS(3);
    const before = (await ledger()).length;
    const res = await refresh({
      where: "workspace",
      workspaceId: wsId,
      shown: ["Area2 pod prices 2"],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().chips[0].text).toBe("Area3 pod prices 3");
    expect(asked).toHaveLength(3);
    const user = String(asked[2]!.messages[1]!.content);
    expect(user).toContain("SHOWN ALREADY\n- Area2 pod prices 2");
    // The saved set's chips count as shown too.
    expect(user).toContain("- Slides on Area2 2");
    expect(await events("llm.suggest.workspace")).toHaveLength(3);
    expect((await ledger()).length).toBe(before + 1);
    // GET now gives the refreshed set, free.
    const got = await get(`where=workspace&workspaceId=${wsId}`);
    expect(got.json().chips[0].text).toBe("Area3 pod prices 3");
    expect(asked).toHaveLength(3);
  });

  it("a set the model wrote too little of: the fixed sets (failed), recorded but never charged", async () => {
    content = '{"chips":[{"kind":"explore","text":"Only one","fill":"Only one?"}]}';
    const before = (await ledger()).length;
    const res = await refresh({ where: "workspace", workspaceId: wsId, shown: [] });
    expect(res.json()).toEqual({ chips: [], source: "fixed", reason: "failed" });
    const ev = await events("llm.suggest.workspace");
    expect(ev).toHaveLength(4);
    expect(ev.at(-1)).toMatchObject({ status: "failed", billable: false, settled_ledger_id: null });
    expect(Number(ev.at(-1)!.customer_cost_usd)).toBe(0);
    expect((await ledger()).length).toBe(before);
    // The saved set is kept.
    const got = await get(`where=workspace&workspaceId=${wsId}`);
    expect(got.json().chips[0].text).toBe("Area3 pod prices 3");
  });

  it("a model error: the fixed sets (failed), nothing recorded, nothing charged", async () => {
    const before = (await events("llm.suggest.workspace")).length;
    const debits = (await ledger()).length;
    throwNext = true;
    const res = await refresh({ where: "workspace", workspaceId: wsId, shown: [] });
    expect(res.json()).toEqual({ chips: [], source: "fixed", reason: "failed" });
    expect(throwNext).toBe(false);
    expect(await events("llm.suggest.workspace")).toHaveLength(before);
    expect((await ledger()).length).toBe(debits);
  });

  /** The workspace's saved chips, as the model would write them again. */
  const savedChips = () =>
    JSON.parse(redis.store.get(`moe:suggest:v1:ws:${userId}:${wsId}`)!).chips as {
      kind: string;
      text: string;
      fill: string;
    }[];
  const thirtyShown = Array.from({ length: 30 }, (_, i) => `Something shown before number ${i}`);

  it("S5: refresh with 30 shown never gives back the set it replaces; one retry gets new chips", async () => {
    const old = savedChips();
    replies.push(JSON.stringify({ chips: old }), CHIPS(50));
    const n = asked.length;
    const before = (await events("llm.suggest.workspace")).length;
    const res = await refresh({ where: "workspace", workspaceId: wsId, shown: thirtyShown });
    expect(res.json().chips.map((c: { text: string }) => c.text)).toEqual([
      "Area50 pod prices 50",
      "Slides on Area50 50",
      "Region50 pod share 50",
    ]);
    expect(asked.length).toBe(n + 2);
    // The saved set is first in what the model is told was shown, and the retry is told about it too.
    const user = String(asked.at(-1)!.messages[1]!.content);
    expect(user).toContain(`SHOWN ALREADY\n- ${old[0]!.text}`);
    expect(user).toContain("- Something shown before number 29");
    expect(await events("llm.suggest.workspace")).toHaveLength(before + 2);
  });

  it("S5: shown is capped at 30, never refused", async () => {
    replies.push(CHIPS(51));
    const res = await refresh({
      where: "workspace",
      workspaceId: wsId,
      shown: [...thirtyShown, ...thirtyShown.map((t) => `${t} more`)],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().source).toBe("model");
    expect(String(asked.at(-1)!.messages[1]!.content)).not.toContain("number 0 more");
  });

  it("S5: a model that repeats the whole set twice: the fixed sets, and nothing charged", async () => {
    const old = savedChips();
    replies.push(JSON.stringify({ chips: old }), JSON.stringify({ chips: old }));
    const debits = (await ledger()).length;
    const before = await events("llm.suggest.workspace");
    const res = await refresh({ where: "workspace", workspaceId: wsId, shown: [] });
    expect(res.json()).toEqual({ chips: [], source: "fixed", reason: "failed" });
    const after = await events("llm.suggest.workspace");
    expect(after.slice(before.length).map((e) => [e.status, e.billable])).toEqual([
      ["failed", false],
      ["failed", false],
    ]);
    expect((await ledger()).length).toBe(debits);
    expect(savedChips()).toEqual(old);
  });

  it("S5: a retry that still repeats some: what is new is given, and charged", async () => {
    const old = savedChips();
    const one = JSON.parse(CHIPS(52)).chips[0];
    replies.push(JSON.stringify({ chips: old }), JSON.stringify({ chips: [old[0], one, old[1]] }));
    const debits = (await ledger()).length;
    const res = await refresh({ where: "workspace", workspaceId: wsId, shown: [] });
    expect(res.json()).toMatchObject({ source: "model", chips: [one] });
    expect((await ledger()).length).toBe(debits + 1);
    // Reopening gives the same partial set, free.
    const n = asked.length;
    const got = await get(`where=workspace&workspaceId=${wsId}`);
    expect(got.json().chips).toEqual([one]);
    expect(asked.length).toBe(n);
  });

  it("Home: the recent workspaces and their latest answers; saved per user; free on reopen", async () => {
    content = CHIPS(5);
    const res = await get("where=home");
    expect(res.json()).toMatchObject({ source: "model" });
    const user = String(asked.at(-1)!.messages[1]!.content);
    expect(user).toContain("MOMENT: home");
    expect(user).toMatch(/- W\d "Coffee pods": latest answer "German pod market"/);
    // The ids never go to the model: only the labels.
    expect(user).not.toContain(wsId);
    // A placeholder name with no answer is not a subject: it is left out of Home's material.
    expect(user).not.toContain("Untitled");
    expect(user).not.toContain("Not yours");
    expect(String(asked.at(-1)!.messages[0]!.content)).toContain("home: ");
    expect([...redis.store.keys()]).toContain(`moe:suggest:v1:home:${userId}`);
    const ev = await events("llm.suggest.home");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ billable: true, workspace_id: null });
    const n = asked.length;
    const reads = homeReads.n;
    await get("where=home");
    expect(asked.length).toBe(n);
    // Review M2: a reopen with nothing new reads the workspace list only, never the answers or documents.
    expect(homeReads.n).toBe(reads);
    expect(await events("llm.suggest.home")).toHaveLength(1);
  });

  it("Home: a new answer in a recent workspace makes a new set", async () => {
    const m = harness.migratorClient!;
    await m`INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
      (${runId}, 'user', ${JSON.stringify([{ type: "text", text: "And in France?" }])}::jsonb, 3),
      (${runId}, 'assistant', ${JSON.stringify([{ type: "text", text: "France was €0.9 billion." }])}::jsonb, 4)`;
    // As persistence.ts does when a message is saved: the workspace list (and so Home's basis) sees it.
    await m`UPDATE moe_runs SET last_message_at = now() WHERE id = ${runId}`;
    content = CHIPS(6);
    const n = asked.length;
    const res = await get("where=home");
    expect(res.json().chips[0].text).toBe("Area6 pod prices 6");
    expect(asked.length).toBe(n + 1);
    expect(await events("llm.suggest.home")).toHaveLength(2);
  });

  it("two opens at once make one set: the second waits for the first's", async () => {
    const key = `moe:suggest:v1:home:${userId}`;
    const saved = redis.store.get(key)!;
    redis.store.delete(key);
    redis.store.set(`${key}:lock`, "1");
    setTimeout(() => redis.store.set(key, saved), 200);
    const n = asked.length;
    const res = await get("where=home");
    expect(res.json().chips[0].text).toBe("Area6 pod prices 6");
    expect(asked.length).toBe(n);
    redis.store.delete(`${key}:lock`);
  });

  it("the other open lets go without a set: the second stops waiting at once (failed), no call", async () => {
    const key = `moe:suggest:v1:home:${userId}`;
    const saved = redis.store.get(key)!;
    redis.store.delete(key);
    redis.store.set(`${key}:lock`, "1");
    setTimeout(() => redis.store.delete(`${key}:lock`), 100);
    const n = asked.length;
    const started = Date.now();
    const res = await get("where=home");
    expect(res.json()).toEqual({ chips: [], source: "fixed", reason: "failed" });
    // Well before the 900 ms wait runs out.
    expect(Date.now() - started).toBeLessThan(800);
    expect(asked.length).toBe(n);
    redis.store.set(key, saved);
  });

  it("S2: Redis failing while a second open waits: it answers failed at once, not after the whole wait", async () => {
    const key = `moe:suggest:v1:home:${userId}`;
    const saved = redis.store.get(key)!;
    redis.store.delete(key);
    redis.store.set(`${key}:lock`, "someone-else");
    setTimeout(() => (redis.state.broken = true), 100);
    const n = asked.length;
    const started = Date.now();
    const res = await get("where=home");
    expect(res.json()).toEqual({ chips: [], source: "fixed", reason: "failed" });
    // The harness waits 900 ms at most; a failing Redis must end the wait at the first poll.
    expect(Date.now() - started).toBeLessThan(600);
    expect(asked.length).toBe(n);
    redis.state.broken = false;
    redis.store.delete(`${key}:lock`);
    redis.store.set(key, saved);
  });

  it("N1: a GET whose lock was taken over while it worked leaves the other open's lock alone", async () => {
    const key = `moe:suggest:v1:home:${userId}`;
    const saved = redis.store.get(key)!;
    redis.store.delete(key);
    content = CHIPS(60);
    duringCall = () => redis.store.set(`${key}:lock`, "another-open");
    const res = await get("where=home");
    expect(res.json().source).toBe("model");
    expect(redis.store.get(`${key}:lock`)).toBe("another-open");
    redis.store.delete(`${key}:lock`);
    redis.store.set(key, saved);
  });

  it("N2: a waiting open gives the holder's outcome (no_balance), not failed", async () => {
    const key = `moe:suggest:v1:home:${userId}`;
    const saved = redis.store.get(key)!;
    redis.store.delete(key);
    redis.store.set(`${key}:lock`, "holder");
    setTimeout(() => redis.store.set(`${key}:lock`, "outcome:no_balance"), 100);
    const n = asked.length;
    const res = await get("where=home");
    expect(res.json()).toEqual({ chips: [], source: "fixed", reason: "no_balance" });
    expect(asked.length).toBe(n);
    redis.store.delete(`${key}:lock`);
    redis.store.set(key, saved);
  });

  it("N10: a GET never writes over a set a refresh saved for the same basis meanwhile", async () => {
    const key = `moe:suggest:v1:home:${userId}`;
    const saved = JSON.parse(redis.store.get(key)!);
    const refreshed = { ...saved, chips: JSON.parse(CHIPS(61)).chips };
    redis.store.delete(key);
    content = CHIPS(62);
    duringCall = () => redis.store.set(key, JSON.stringify(refreshed));
    const res = await get("where=home");
    expect(res.json().chips[0].text).toBe("Area62 pod prices 62");
    expect(JSON.parse(redis.store.get(key)!).chips[0].text).toBe("Area61 pod prices 61");
  });

  it("8: every generation logs its time and tokens (and the kinds), made or failed", async () => {
    const info = vi.spyOn(harness.fastify.log, "info");
    content = CHIPS(70);
    await refresh({ where: "home", shown: [] });
    content = '{"chips":[]}';
    await refresh({ where: "home", shown: [] });
    const logged = info.mock.calls
      .filter((c) => c[1] === "moe.suggestions generation")
      .map((c) => c[0] as Record<string, unknown>);
    info.mockRestore();
    expect(logged).toHaveLength(2);
    expect(logged[0]).toMatchObject({
      where: "home",
      refresh: true,
      ok: true,
      calls: 1,
      hostMs: 300,
      inTok: 900,
      outTok: 200,
      chips: 3,
      kinds: 3,
    });
    expect(typeof logged[0]!.ms).toBe("number");
    expect(logged[1]).toMatchObject({ ok: false, calls: 1, chips: 0 });
    // For the hand-back: what the scripted model shows.
    console.log("[timing]", JSON.stringify(logged));
  });

  it("Home (22 Oct): a chip naming a listed label carries that workspace's id; any other label is left out", async () => {
    const n = asked.length;
    // The first ask shows which label Coffee pods has.
    await refresh({ where: "home", shown: [] });
    const user = String(asked.at(-1)!.messages[1]!.content);
    const coffee = /- (W\d) "Coffee pods"/.exec(user)![1]!;
    content = JSON.stringify({
      chips: [
        {
          kind: "continue",
          text: "Continue research on German coffee pods",
          fill: "Continue the German pod market research with own-label prices at Aldi and Lidl.",
          workspace: coffee,
        },
        {
          kind: "slides",
          text: "Create a PPTX from your pod market research",
          fill: "Make a six-slide PPTX from the German pod market research.",
          workspace: "W9",
        },
        {
          kind: "spreadsheet",
          text: "Build an XLSX of pod prices by retailer",
          fill: "An XLSX of German pod prices by retailer, monthly since 2024.",
          workspace: otherWsId,
        },
        {
          kind: "explore",
          text: "Who makes own-label pods in Europe?",
          fill: "Who makes own-label coffee pods for European retailers?",
        },
        {
          kind: "compare",
          text: "Compare pod and capsule margins",
          fill: "Compare retailer margins on pods and capsules in Germany, 2026.",
        },
      ],
    });
    const res = await refresh({ where: "home", shown: [] });
    expect(asked.length).toBe(n + 2);
    const body = suggestionsResponseSchema.parse(res.json());
    expect(body.chips.map((c) => [c.kind, c.workspaceId ?? null])).toEqual([
      ["continue", wsId],
      ["explore", null],
      ["compare", null],
    ]);
    // Saved with its id: a GET of the same basis gives it back as it was.
    const saved = JSON.parse(redis.store.get(`moe:suggest:v1:home:${userId}`)!);
    expect(saved.chips[0].workspaceId).toBe(wsId);
  });

  it("Redis down: GET shows the fixed sets (failed) free; refresh still makes a set and charges", async () => {
    const before = (await events("llm.suggest.home")).length;
    redis.state.broken = true;
    const n = asked.length;
    const g = await get("where=home");
    expect(g.json()).toEqual({ chips: [], source: "fixed", reason: "failed" });
    expect(asked.length).toBe(n);
    content = CHIPS(7);
    const r = await refresh({ where: "home", shown: [] });
    expect(r.json()).toMatchObject({ source: "model" });
    expect(asked.length).toBe(n + 1);
    expect(await events("llm.suggest.home")).toHaveLength(before + 1);
  });

  it("suggestions off, or the voice off: the fixed sets (disabled), no call", async () => {
    const n = asked.length;
    vi.stubEnv("MOE_SUGGESTIONS", "off");
    expect((await get("where=home")).json()).toEqual({
      chips: [],
      source: "fixed",
      reason: "disabled",
    });
    vi.unstubAllEnvs();
    vi.stubEnv("MOE_VOICE", "off");
    expect((await refresh({ where: "home" })).json()).toEqual({
      chips: [],
      source: "fixed",
      reason: "disabled",
    });
    expect(asked.length).toBe(n);
  });

  it("no balance under the chat's gate: the fixed sets (no_balance), no call, no charge", async () => {
    const m = harness.migratorClient!;
    await m`INSERT INTO billing_settings (key, enforcement_mode) VALUES ('default', 'enforce')
            ON CONFLICT (key) DO UPDATE SET enforcement_mode = 'enforce'`;
    await m`UPDATE credit_accounts SET balance_credits = 0 WHERE id = ${accountId}`;
    const n = asked.length;
    const before = await events("llm.suggest.home");
    const r = await refresh({ where: "home", shown: [] });
    expect(r.json()).toEqual({ chips: [], source: "fixed", reason: "no_balance" });
    // A GET whose basis changed is refused the same way.
    redis.store.clear();
    const g = await get("where=home");
    expect(g.json()).toEqual({ chips: [], source: "fixed", reason: "no_balance" });
    expect(asked.length).toBe(n);
    expect(await events("llm.suggest.home")).toHaveLength(before.length);
  });
});
