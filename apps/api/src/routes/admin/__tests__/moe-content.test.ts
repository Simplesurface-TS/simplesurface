// Route tests for /admin/moe/bench/content (the Moe content store). DB-backed (real Fastify, real adminDb,
// `describe.runIf`, skipped without DATABASE_URL), like moe-bench.test.ts: publish's compare-and-swap, the row lock and
// the drafts' upsert are real Postgres behaviour a fake would only approximate. No model is called.
import "dotenv/config";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import {
  EVAL_SET_KEYS,
  QUICKWIN_KEYS,
  WORKFLOW_KEYS,
  FOUNDER_ALERT_KEYS,
  evalWorkspaceName,
} from "@simplesurface/shared";
import type {
  ContentKeysResponse,
  DiffResponse,
  EvalResponse,
  StartEvalResponse,
  VersionsResponse,
} from "@simplesurface/shared";
import type { Database } from "../../../db/index.js";
import * as schema from "../../../db/schema.js";
import { contentScopeFor, evalTurnGateFor } from "../../../moe-content/scope.js";
import { gradeEvalTurn } from "../../../moe-content/evals.js";
import {
  EMPTY_SNAPSHOT,
  content,
  currentSnapshot,
  defineText,
  registeredDefaults,
  setSnapshot,
  withContentScope,
} from "../../../moe-content/store.js";
import { goldenSet } from "../../../evals/bench/sets/golden.js";
import adminMoeContentRoutes from "../moe-content.js";
import { modelChoices } from "../../../moe-content/contract.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const ROLE = "prompt:agent.MOE_ROLE";
const ROLE_DEFAULT = "You are Moe (test default).";
// The site registers the real default once builder B moves it onto the store; until then the test does.
const moeRole = registeredDefaults().has(ROLE)
  ? () => content.get<string>(ROLE)
  : defineText(ROLE, ROLE_DEFAULT);

describe.runIf(RUN)("admin moe-content routes — DB-backed", () => {
  const id = (n: number) => `00000000-0000-0000-cccc-0000000003${String(n).padStart(2, "0")}`;
  const adminId = id(1);
  const admin2Id = id(2);
  const memberId = id(3);
  const orgId = id(4);
  const benchWs = id(5);
  const benchRun = id(6);
  const clientWs = id(7);
  // A3: a platform admin without the publish permission (drafts, tests and evals still work for them).
  const draftOnlyId = id(8);

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let adminDb: Database;
  let asAdmin: FastifyInstance;
  let asAdmin2: FastifyInstance;
  let asMember: FastifyInstance;
  let asDraftOnly: FastifyInstance;

  function authAs(userId: string) {
    return async (request: { authUser?: unknown }) => {
      request.authUser = {
        id: userId,
        clerkUserId: `clerk_${userId}`,
        email: `${userId}@rls.test`,
        displayName: userId,
        activeOrgId: null,
        activeClerkOrgId: null,
      };
    };
  }

  async function app(userId: string): Promise<FastifyInstance> {
    const f = Fastify({ logger: false });
    f.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    f.decorate("authenticate", authAs(userId));
    await f.register(adminMoeContentRoutes, { gradeWait: { waitMs: 50, pollMs: 10 } });
    return f;
  }

  const P = "/admin/moe/bench/content";
  const enc = encodeURIComponent;
  const put = (f: FastifyInstance, key: string, body: unknown) =>
    f.inject({ method: "PUT", url: `${P}/drafts/${enc(key)}`, payload: body as object });
  const post = (f: FastifyInstance, url: string, body: unknown = {}) =>
    f.inject({ method: "POST", url: `${P}${url}`, payload: body as object });
  const get = (f: FastifyInstance, url: string) => f.inject({ method: "GET", url: `${P}${url}` });

  async function clean() {
    await migrator`DELETE FROM moe_content_drafts WHERE user_id IN (${adminId}, ${admin2Id}, ${memberId}, ${draftOnlyId})`;
    await migrator`DELETE FROM moe_content_evals WHERE created_by IN (${adminId}, ${admin2Id}, ${memberId}, ${draftOnlyId})`;
    await migrator`DELETE FROM moe_content_versions WHERE version > 0`;
    setSnapshot(EMPTY_SNAPSHOT);
  }

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 4, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
    adminDb = drizzle(migrator, { schema }) as unknown as Database;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id, role, is_admin, can_publish_moe_content) VALUES
        (${adminId}, 'admin-cc03@rls.test', 'Admin CC', ${"clerk_" + adminId}, 'admin', true, true),
        (${admin2Id}, 'admin2-cc03@rls.test', 'Admin2 CC', ${"clerk_" + admin2Id}, 'admin', true, true),
        (${memberId}, 'member-cc03@rls.test', 'Member CC', ${"clerk_" + memberId}, 'member', false, false),
        (${draftOnlyId}, 'draftonly-cc03@rls.test', 'Draft CC', ${"clerk_" + draftOnlyId}, 'member', true, false)
      ON CONFLICT (id) DO UPDATE SET can_publish_moe_content = EXCLUDED.can_publish_moe_content`;
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_cccc_c3', 'Org content')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${benchWs}, 'bench dock cc', ${adminId}, ${orgId}),
        (${clientWs}, 'Client notes cc', ${adminId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${benchRun}, ${benchWs}, ${adminId}, 'bench chat')
      ON CONFLICT (id) DO NOTHING`;
    await clean();
    asAdmin = await app(adminId);
    asAdmin2 = await app(admin2Id);
    asMember = await app(memberId);
    asDraftOnly = await app(draftOnlyId);
  });

  beforeEach(clean);
  afterEach(() => vi.unstubAllEnvs());

  afterAll(async () => {
    await clean();
    await migrator`DELETE FROM moe_run_steps WHERE run_id = ${benchRun}`;
    await migrator`DELETE FROM moe_messages WHERE run_id = ${benchRun}`;
    await migrator`DELETE FROM moe_runs WHERE workspace_id IN (${benchWs}, ${clientWs})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${benchWs}, ${clientWs})`;
    await migrator`DELETE FROM admin_audit_log WHERE actor_user_id IN (${adminId}, ${admin2Id}, ${memberId}, ${draftOnlyId})`;
    await migrator`DELETE FROM users WHERE id IN (${adminId}, ${admin2Id}, ${memberId}, ${draftOnlyId})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await Promise.all([asAdmin.close(), asAdmin2.close(), asMember.close(), asDraftOnly.close()]);
    await migrator.end();
    await runtime.end();
  });

  it("refuses a non-admin on every route with 403", async () => {
    const calls: Array<[string, string]> = [
      ["GET", "/keys"],
      ["PUT", `/drafts/${enc(ROLE)}`],
      // The golden conversations eval set: only a platform admin edits it.
      ["PUT", `/drafts/${enc("rule:evalset.golden-conversations")}`],
      ["DELETE", `/drafts/${enc(ROLE)}`],
      ["DELETE", "/drafts"],
      ["POST", "/tests"],
      ["POST", "/evals"],
      ["GET", `/evals/${randomUUID()}`],
      ["POST", `/evals/${randomUUID()}/turns`],
      ["POST", `/evals/${randomUUID()}/stop`],
      ["POST", "/publish"],
      ["GET", "/versions"],
      ["GET", "/versions/diff?a=0&b=0"],
      ["POST", "/versions/0/rollback"],
      ["GET", "/switches"],
      ["POST", "/switches"],
    ];
    for (const [method, url] of calls) {
      const r = await asMember.inject({
        method: method as "GET",
        url: `${P}${url}`,
        ...(method === "GET" || method === "DELETE" ? {} : { payload: {} }),
      });
      expect(r.statusCode, `${method} ${url}`).toBe(403);
      expect(r.json()).toEqual({ error: "admin_required" });
    }
    const [{ n }] = await migrator`
      SELECT count(*)::int AS n FROM moe_content_drafts WHERE user_id = ${memberId}`;
    expect(n).toBe(0);
  });

  it("lists the 148 v1 (6 Dec added Charter's rail hero example; Wave 1 added four slide examples; 23 Nov added the two picture examples; the editor added model:slides_edit.*; simpleslides D added model:slides_look.*; simpleslides B added 21 slide examples and 6 model picks; decks S3 retired prompt:slides.STORYLINE_ROLE; C6 added model:slides_review.*; C4b retired prompt:orchestrator.EARLY_RETURNS; 12 Nov retired the correction round's budgets; read_help added prompt:help.LINES) + budget keys and the quick wins' on version 0, with slots and the store on", async () => {
    const r = await get(asAdmin, "/keys");
    expect(r.statusCode).toBe(200);
    const body = r.json() as ContentKeysResponse;
    expect(body.liveVersion).toBe(0);
    expect(body.storeOn).toBe(true);
    // content/quickwins: the editability quick wins add their own keys (shared moe/quickwins).
    // feat/workflows: the workflow runtime's keys, and the one repo seed (library:research-coverage)
    // listed as a dynamic key (workflow:deep-research is a bench draft, not a seed).
    // G2: the simpleslides catalogue's seeds, each a dynamic key listed once: 37 pieces, 25 sections, 12 deck types,
    // 21 examples and the kit (96); 23 Nov added the two picture examples (98); the looks engine added the two seeded
    // looks, slides:look/classic and slides:look/editorial (100); 28 Nov added seven looks read from templates (107), and
    // #1375 took them out again (100); Wave 1 (#1381) added four examples, each with its skill key (104); W3-B seeded
    // the first formal Style, slides:look/charter (105); fix-charter-charts B added Charter's rail hero example (106).
    // W3-A (w3a-1) seeded slides:look/atlas and slides:look/noir (108). W3-A (w3a-2) seeded slides:look/cobalt and
    // slides:look/ledger, and Cobalt's two panel examples (112; their skill keys are in the 150).
    // copy:slides.DECK_TYPE_LINES is a quick-win key, counted in QUICKWIN_KEYS.
    const slidesSeeds = body.keys.filter((k) => k.key.startsWith("slides:"));
    expect(slidesSeeds).toHaveLength(37 + 25 + 12 + 30 + 1 + 7);
    expect(new Set(body.keys.map((k) => k.key)).size).toBe(body.keys.length);
    expect(body.keys).toHaveLength(
      150 +
        QUICKWIN_KEYS.length +
        EVAL_SET_KEYS.length +
        WORKFLOW_KEYS.length +
        FOUNDER_ALERT_KEYS.length +
        1 +
        112
    );
    const role = body.keys.find((k) => k.key === ROLE)!;
    expect(role.live).toBeNull();
    expect(role.slots.map((s) => s.nodeId)).toContain("skill.role");
    const character = body.keys.find((k) => k.key === "skill:chat/CHARACTER.md")!;
    expect(character.slots.some((s) => s.section === "## How you sound")).toBe(true);
    // The Home and workspace chips' wording, on the Next questions node, by place.
    const chips = body.keys.find((k) => k.key === "skill:chat/suggestions/SKILL.md")!;
    expect(chips.slots.every((s) => s.nodeId === "chat.next_questions")).toBe(true);
    expect(chips.slots.map((s) => s.section)).toEqual(
      expect.arrayContaining(["home:", "workspace:"])
    );
    // f-bn6: a model key carries the picks the contract passes here (the Bench's model box); no other key has a list.
    const research = body.keys.find((k) => k.key === "model:research.casual")!;
    expect(research.models).toEqual(modelChoices("model:research.casual"));
    expect(role.models).toBeUndefined();
  });

  it("publish permission: without it, drafts and tests work but publish and rollback are 403; with it, both go", async () => {
    const keys = (await get(asDraftOnly, "/keys")).json() as ContentKeysResponse;
    expect(keys.canPublish).toBe(false);
    expect(((await get(asAdmin, "/keys")).json() as ContentKeysResponse).canPublish).toBe(true);

    expect((await put(asDraftOnly, ROLE, { value: "Draft-only role." })).statusCode).toBe(200);
    expect((await post(asDraftOnly, "/tests")).statusCode).toBe(200);
    const refused = await post(asDraftOnly, "/publish", { expectedVersion: 0 });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({
      error: "publish_permission_required",
      message: "Publishing needs the publish permission.",
    });
    expect(currentSnapshot().version).toBe(0);

    await put(asAdmin, ROLE, { value: "You are Moe v1." });
    expect((await post(asAdmin, "/publish", { expectedVersion: 0 })).statusCode).toBe(200);
    const rb = await post(asDraftOnly, "/versions/0/rollback", { expectedVersion: 1 });
    expect(rb.statusCode).toBe(403);
    expect(rb.json()).toMatchObject({ error: "publish_permission_required" });
    expect((await post(asAdmin, "/versions/0/rollback", { expectedVersion: 1 })).statusCode).toBe(
      200
    );

    // The refused attempts are still audited (the guard writes before the body runs).
    const audited = await migrator`
      SELECT action FROM admin_audit_log WHERE actor_user_id = ${draftOnlyId}
        AND action IN ('admin.moe_content.publish', 'admin.moe_content.rollback')`;
    expect(audited.map((r) => r.action).sort()).toEqual([
      "admin.moe_content.publish",
      "admin.moe_content.rollback",
    ]);
  });

  it("saves a draft with its tests; refuses a secret with 422 and stores nothing", async () => {
    const ok = await put(asAdmin, ROLE, { value: "You are Moe, drafted." });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ key: ROLE, value: "You are Moe, drafted.", baseVersion: 0 });
    expect(ok.json().tests.every((t: { ok: boolean }) => t.ok)).toBe(true);

    const secret = await put(asAdmin, "copy:voice.PLAIN_ACK", {
      value: "key sk-abcdefghijklmnopqrstuvwxyz0123",
    });
    expect(secret.statusCode).toBe(422);
    expect(secret.json().error).toBe("no_secrets");
    // A model pick is scanned too, and must be in the registry; the rejected value is never echoed.
    const modelSecret = await put(asAdmin, "model:research.casual", {
      value: "sk-abcdefghijklmnopqrstuvwxyz0123",
    });
    expect(modelSecret.statusCode).toBe(422);
    expect(modelSecret.json().error).toBe("no_secrets");
    expect(modelSecret.body).not.toContain("sk-abcdefghijklmnopqrstuvwxyz0123");
    const unknownModel = await put(asAdmin, "model:research.casual", { value: "not-a-model-xyz" });
    expect(unknownModel.statusCode).toBe(422);
    expect(unknownModel.json().error).toBe("model_known");
    expect(unknownModel.body).not.toContain("not-a-model-xyz");
    const big = await put(asAdmin, ROLE, { value: "x".repeat(40_000) });
    expect(big.statusCode).toBe(422);

    const rows =
      await migrator`SELECT key, value FROM moe_content_drafts WHERE user_id = ${adminId}`;
    expect(rows.map((r) => [r.key, r.value])).toEqual([[ROLE, "You are Moe, drafted."]]);

    // A key holding "/" travels encoded.
    const skillKey = "skill:chat/format/SKILL.md";
    expect((await put(asAdmin, skillKey, { reset: true })).statusCode).toBe(200);
    const keys = (await get(asAdmin, "/keys")).json() as ContentKeysResponse;
    expect(keys.keys.find((k) => k.key === skillKey)?.draft?.value).toBeNull();
    expect((await put(asAdmin, "prompt:nope.X", { value: "x" })).statusCode).toBe(404);

    const del = await asAdmin.inject({ method: "DELETE", url: `${P}/drafts/${enc(skillKey)}` });
    expect(del.json()).toEqual({ discarded: 1 });
    expect((await asAdmin.inject({ method: "DELETE", url: `${P}/drafts` })).json()).toEqual({
      discarded: 1,
    });
  });

  // Bench catalogue fix (18 Nov): a seeded slides record other records name, once overridden live, resets to its
  // default from the Bench (a reset draft, published like any change). Before, the "still named by" check refused it.
  it("resets an overridden seeded slides record that other records name", async () => {
    const BARS = "slides:piece/bars";
    const before = (await get(asAdmin, "/keys")).json() as ContentKeysResponse;
    const seed = before.keys.find((k) => k.key === BARS)!.default as Record<string, unknown>;
    // With no override, a null is read as a removal of a named record: refused.
    expect((await put(asAdmin, BARS, { reset: true })).json().error).toBe("slides_refs");
    const edited = await put(asAdmin, BARS, { value: { ...seed, name: "Ranked bars, edited" } });
    expect(edited.statusCode).toBe(200);
    expect((await post(asAdmin, "/publish", { expectedVersion: 0, keys: [BARS] })).json()).toEqual({
      version: 1,
    });
    const reset = await put(asAdmin, BARS, { reset: true });
    expect(reset.statusCode).toBe(200);
    expect((await post(asAdmin, "/publish", { expectedVersion: 1, keys: [BARS] })).json()).toEqual({
      version: 2,
    });
    const after = (await get(asAdmin, "/keys")).json() as ContentKeysResponse;
    expect(after.keys.find((k) => k.key === BARS)?.live).toBeNull();
  });

  // The slides save checks register through the service, not only through the test-only all-sites barrel: this file
  // never imports all-sites, so a refusal here is the server's own path refusing.
  it("runs the slides save checks on the server path: a kit whose CSS loads anything is refused", async () => {
    const bad = await put(asAdmin, "slides:kit", { value: { css: ".ss-x{background:url(x)}" } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error).toBe("slides_kit");
  });

  it("refuses an eval set draft that fails its schema with 422 and the path; a good one saves", async () => {
    const KEY = "rule:evalset.golden-conversations";
    const bad = JSON.parse(JSON.stringify(goldenSet)) as {
      cases: { turns: { expect: { type: string }[] }[] }[];
    };
    bad.cases[1]!.turns[0]!.expect[0] = { type: "sounds_good" };
    const refused = await put(asAdmin, KEY, { value: bad });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error).toBe("rule_schema");
    const why = (refused.json().tests as { id: string; why?: string }[]).find(
      (t) => t.id === "rule_schema"
    )?.why;
    expect(why).toMatch(/^cases › 2 › turns › 1 › expect › 1/);
    expect(
      await migrator`SELECT key FROM moe_content_drafts WHERE user_id = ${adminId}`
    ).toHaveLength(0);

    const good = await put(asAdmin, KEY, { value: JSON.parse(JSON.stringify(goldenSet)) });
    expect(good.statusCode).toBe(200);
    const rows = await migrator`SELECT key FROM moe_content_drafts WHERE user_id = ${adminId}`;
    expect(rows.map((r) => r.key)).toEqual([KEY]);
  });

  it("publishes: a new version, drafts cleared, live everywhere on this instance", async () => {
    await put(asAdmin, ROLE, { value: "You are Moe v1." });
    const r = await post(asAdmin, "/publish", { expectedVersion: 0, note: "first" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ version: 1 });
    expect(currentSnapshot().version).toBe(1);
    expect(moeRole()).toBe("You are Moe v1.");
    const [{ n }] =
      await migrator`SELECT count(*)::int AS n FROM moe_content_drafts WHERE user_id = ${adminId}`;
    expect(n).toBe(0);
    const keys = (await get(asAdmin, "/keys")).json() as ContentKeysResponse;
    expect(keys.liveVersion).toBe(1);
    expect(keys.keys.find((k) => k.key === ROLE)?.live).toBe("You are Moe v1.");
    const versions = (await get(asAdmin, "/versions")).json() as VersionsResponse;
    expect(versions.versions[0]).toMatchObject({
      version: 1,
      prevVersion: 0,
      note: "first",
      // B3: the name too, so the Bench shows who published by name.
      who: { id: adminId, email: "admin-cc03@rls.test", name: "Admin CC" },
      rolledBackFrom: null,
    });
    expect(versions.versions[0]!.changes).toEqual([
      { key: ROLE, before: null, after: expect.any(String) },
    ]);
    expect(versions.versions.at(-1)?.version).toBe(0);
  });

  it("two publishes from one base: exactly one wins, the other gets 409 with the conflicts", async () => {
    await put(asAdmin, ROLE, { value: "Admin one's role." });
    await put(asAdmin2, ROLE, { value: "Admin two's role." });
    const [a, b] = await Promise.all([
      post(asAdmin, "/publish", { expectedVersion: 0 }),
      post(asAdmin2, "/publish", { expectedVersion: 0 }),
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const loser = a.statusCode === 409 ? a : b;
    expect(loser.json()).toEqual({ error: "version_moved", liveVersion: 1, conflicts: [ROLE] });
    const [{ n }] = await migrator`SELECT count(*)::int AS n FROM moe_content_versions`;
    expect(n).toBe(2);
    // The loser keeps the draft, to review and publish again.
    const loserId = a.statusCode === 409 ? adminId : admin2Id;
    const [{ d }] =
      await migrator`SELECT count(*)::int AS d FROM moe_content_drafts WHERE user_id = ${loserId}`;
    expect(d).toBe(1);
    // A stale expectedVersion is a 409 too.
    const stale = await post(loserId === adminId ? asAdmin : asAdmin2, "/publish", {
      expectedVersion: 0,
    });
    expect(stale.statusCode).toBe(409);
  });

  it("refuses to publish failing tests with 422 tests_failed", async () => {
    // Saved (a failure that isn't size or secret is stored and shown), but publish refuses it.
    const save = await put(asAdmin, "prompt:briefing.OPEN_OFFERS", { value: "Offers:\n{{lines}}" });
    expect(save.statusCode).toBe(200);
    expect(
      // content/quickwins: the note's button name is the placeholder {{button}}, so the failure is a missing placeholder.
      save.json().tests.some((t: { id: string; ok: boolean }) => t.id === "placeholders" && !t.ok)
    ).toBe(true);
    const r = await post(asAdmin, "/publish", { expectedVersion: 0 });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("tests_failed");
    expect(r.json().keys[0].key).toBe("prompt:briefing.OPEN_OFFERS");
    const tests = await post(asAdmin, "/tests");
    expect(tests.json().passed).toBe(false);
  });

  // R7: the slide layout menu follows the layouts in code. The Bench shows it read-only; the server refuses it too.
  it("refuses a draft of a read-only key, and refuses to publish one stored before", async () => {
    const SKELETONS = "prompt:slides.SKELETONS";
    const r = await put(asAdmin, SKELETONS, { value: ["panel"] });
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: "read_only" });
    const [{ n }] =
      await migrator`SELECT count(*)::int AS n FROM moe_content_drafts WHERE user_id = ${adminId}`;
    expect(n).toBe(0);
    // A draft written before the key was read-only (by hand here) never goes live, alone or with another.
    await migrator`
      INSERT INTO moe_content_drafts (user_id, key, value, base_version, base_hash, tests)
      VALUES (${adminId}, ${SKELETONS}, ${JSON.stringify(["panel"])}::jsonb, 0, null,
        ${JSON.stringify({ valueHash: "x", results: [] })}::jsonb)`;
    await put(asAdmin, ROLE, { value: "You are Moe, with the menu." });
    const pub = await post(asAdmin, "/publish", { expectedVersion: 0 });
    expect(pub.statusCode).toBe(422);
    expect(pub.json()).toMatchObject({ error: "read_only" });
    expect(currentSnapshot().version).toBe(0);
    // Publishing only the other key still works.
    expect((await post(asAdmin, "/publish", { expectedVersion: 0, keys: [ROLE] })).statusCode).toBe(
      200
    );
  });

  it("rolls back: a new version copying the old overrides; diff shows what moved", async () => {
    await put(asAdmin, ROLE, { value: "Role A." });
    expect((await post(asAdmin, "/publish", { expectedVersion: 0 })).json()).toEqual({
      version: 1,
    });
    await put(asAdmin, ROLE, { value: "Role B." });
    await put(asAdmin, "copy:voice.PLAIN_ACK", { value: "On it." });
    expect((await post(asAdmin, "/publish", { expectedVersion: 1 })).json()).toEqual({
      version: 2,
    });
    expect(moeRole()).toBe("Role B.");

    const diff = (await get(asAdmin, "/versions/diff?a=1&b=2")).json() as DiffResponse;
    expect(diff.keys.find((k) => k.key === ROLE)).toEqual({
      key: ROLE,
      a: "Role A.",
      b: "Role B.",
    });
    expect(diff.keys.map((k) => k.key).sort()).toEqual(["copy:voice.PLAIN_ACK", ROLE].sort());

    expect((await post(asAdmin, "/versions/1/rollback", { expectedVersion: 1 })).statusCode).toBe(
      409
    );
    const r = await post(asAdmin, "/versions/1/rollback", { expectedVersion: 2, note: "back" });
    expect(r.json()).toEqual({ version: 3, defaultDrift: [] });
    const [v1] = await migrator`SELECT overrides FROM moe_content_versions WHERE version = 1`;
    const [v3] =
      await migrator`SELECT overrides, rolled_back_from FROM moe_content_versions WHERE version = 3`;
    expect(v3!.overrides).toEqual(v1!.overrides);
    expect(v3!.rolled_back_from).toBe(1);
    expect(moeRole()).toBe("Role A.");
    expect((await get(asAdmin, "/versions/diff?a=1&b=3")).json().keys).toEqual([]);

    // Back to the repo defaults: roll back to version 0.
    expect((await post(asAdmin, "/versions/0/rollback", { expectedVersion: 3 })).json()).toEqual({
      version: 4,
      defaultDrift: [],
    });
    expect(moeRole()).toBe(registeredDefaults().get(ROLE));
    expect((await post(asAdmin, "/versions/99/rollback", { expectedVersion: 4 })).statusCode).toBe(
      404
    );
  });

  // A4: a one-click switch publishes straight to live: one version, one changed key, no draft read or removed, no
  // tests; it shows in Versions, rolls back, and is audited with what it was set to.
  it("a switch publishes one version changing only its key, and rolls back like any publish", async () => {
    const IMG = "setting:image.enabled";
    await put(asAdmin, ROLE, { value: "A draft the switch leaves alone." });
    const sw = async () =>
      ((await get(asAdmin, "/switches")).json() as { liveVersion: number; switches: unknown[] })
        .switches[0] as { id: string; key: string; on: boolean };
    expect(await sw()).toMatchObject({ id: "images", key: IMG, on: false });

    const on = await post(asAdmin, "/switches", { id: "images", on: true, expectedVersion: 0 });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toEqual({ version: 1 });
    expect((await sw()).on).toBe(true);
    const [v1] =
      await migrator`SELECT overrides, changes, note FROM moe_content_versions WHERE version = 1`;
    expect(Object.keys(v1!.overrides as object)).toEqual([IMG]);
    expect((v1!.overrides as Record<string, { v: unknown }>)[IMG]!.v).toBe(1);
    expect(v1!.changes).toEqual([{ key: IMG, before: null, after: expect.any(String) }]);
    expect(v1!.note).toBe("Image drawing on");

    const off = await post(asAdmin, "/switches", { id: "images", on: false, expectedVersion: 1 });
    expect(off.json()).toEqual({ version: 2 });
    const [v2] =
      await migrator`SELECT overrides, changes FROM moe_content_versions WHERE version = 2`;
    // An explicit 0, never the default: the switch does not depend on code's default.
    expect((v2!.overrides as Record<string, { v: unknown }>)[IMG]!.v).toBe(0);
    expect((v2!.changes as unknown[]).length).toBe(1);
    expect((await sw()).on).toBe(false);

    // Setting what is already live writes nothing; a stale version is a 409 like publish; an unknown switch is a 400.
    expect(
      (await post(asAdmin, "/switches", { id: "images", on: false, expectedVersion: 2 })).json()
    ).toEqual({ version: 2 });
    expect(
      (await post(asAdmin, "/switches", { id: "images", on: true, expectedVersion: 1 })).statusCode
    ).toBe(409);
    expect(
      (await post(asAdmin, "/switches", { id: "canvas", on: true, expectedVersion: 2 })).statusCode
    ).toBe(400);
    // A switch publishes, so it needs the publish permission like publish and rollback (A3).
    const noPerm = await post(asDraftOnly, "/switches", {
      id: "images",
      on: true,
      expectedVersion: 2,
    });
    expect(noPerm.statusCode).toBe(403);
    expect(noPerm.json()).toMatchObject({ error: "publish_permission_required" });
    const [{ n }] =
      await migrator`SELECT count(*)::int AS n FROM moe_content_versions WHERE version > 0`;
    expect(n).toBe(2);

    // The admin's own draft is untouched; Versions lists both; a rollback restores drawing on.
    const [{ d }] =
      await migrator`SELECT count(*)::int AS d FROM moe_content_drafts WHERE user_id = ${adminId} AND key = ${ROLE}`;
    expect(d).toBe(1);
    const versions = (await get(asAdmin, "/versions")).json() as VersionsResponse;
    expect(versions.versions.slice(0, 2).map((v) => v.note)).toEqual([
      "Image drawing off",
      "Image drawing on",
    ]);
    expect((await post(asAdmin, "/versions/1/rollback", { expectedVersion: 2 })).json()).toEqual({
      version: 3,
      defaultDrift: [],
    });
    expect((await sw()).on).toBe(true);

    const audit = await migrator`
      SELECT metadata FROM admin_audit_log
      WHERE actor_user_id = ${adminId} AND action = 'admin.moe_content.switch'
      ORDER BY created_at`;
    expect(audit.map((a) => (a.metadata as { on: unknown }).on)).toEqual([
      true,
      false,
      false,
      true,
      true,
    ]);
  });

  // Review of PR #915, finding 7: publish read the admin's drafts without saveDraft's lock, so a save landing mid-
  // publish could change the set publish had tested.
  it("publish waits for the admin's draft lock, as a save does", async () => {
    await put(asAdmin, ROLE, { value: "Locked role." });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const side = migrator.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`moe_content_drafts:${adminId}`}))`;
      locked();
      await held;
    });
    await isLocked;
    let done = false;
    const publishing = post(asAdmin, "/publish", { expectedVersion: 0 }).then((r) => {
      done = true;
      return r;
    });
    try {
      await new Promise((r) => setTimeout(r, 400));
      expect(done).toBe(false);
    } finally {
      // Always let go of the lock: a held lock would block every later save in this suite.
      release();
      await side;
    }
    expect((await publishing).json()).toEqual({ version: 1 });
  });

  // Review of PR #915, finding 6: rollback copied a version as it was, so a value that fails the hard tests (stored
  // before a key's type changed, or written by hand) went live and crashed the code that reads it.
  it("rollback runs the contract's hard tests on the version it restores", async () => {
    const bad = { [ROLE]: { v: 42, base: null } };
    const good = { [ROLE]: { v: "Fine role.", base: null } };
    await migrator`
      INSERT INTO moe_content_versions (version, prev_version, overrides, bytes, created_by) VALUES
        (1, 0, ${JSON.stringify(bad)}::jsonb, 64, ${adminId}),
        (2, 1, ${JSON.stringify(good)}::jsonb, 64, ${adminId})`;
    const r = await post(asAdmin, "/versions/1/rollback", { expectedVersion: 2 });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("tests_failed");
    expect(r.json().keys.map((k: { key: string }) => k.key)).toEqual([ROLE]);
    const [{ n }] = await migrator<{ n: number }[]>`
      SELECT count(*)::int AS n FROM moe_content_versions WHERE version > 2`;
    expect(n).toBe(0);
    // A version that passes still rolls back.
    expect((await post(asAdmin, "/versions/0/rollback", { expectedVersion: 2 })).statusCode).toBe(
      200
    );
  });

  it("kill switch: publish and rollback 409 store_off; drafts still save; reads give defaults", async () => {
    await put(asAdmin, ROLE, { value: "Live role." });
    await post(asAdmin, "/publish", { expectedVersion: 0 });
    expect(moeRole()).toBe("Live role.");
    vi.stubEnv("MOE_CONTENT_STORE", "0");
    expect(moeRole()).toBe(registeredDefaults().get(ROLE));
    expect((await put(asAdmin, ROLE, { value: "Another." })).statusCode).toBe(200);
    expect((await post(asAdmin, "/publish", { expectedVersion: 1 })).json()).toEqual({
      error: "store_off",
    });
    expect((await post(asAdmin, "/versions/0/rollback", { expectedVersion: 1 })).statusCode).toBe(
      409
    );
    expect(((await get(asAdmin, "/keys")).json() as ContentKeysResponse).storeOn).toBe(false);
  });

  it("drafts reach only the flagged bench request of the admin who wrote them", async () => {
    await put(asAdmin, ROLE, { value: "Drafted role." });
    const fastify = { adminDb } as unknown as FastifyInstance;
    const req = (userId: string) =>
      ({ authUser: { id: userId }, log: { warn: () => {} } }) as unknown as FastifyRequest;
    const read = async (
      userId: string,
      body: Parameters<typeof contentScopeFor>[2],
      workspaceId: string | null = benchWs
    ) =>
      withContentScope(await contentScopeFor(fastify, req(userId), body, { workspaceId }), () =>
        moeRole()
      );
    const live = registeredDefaults().get(ROLE);
    const DRAFT = { content: "draft", bench: true } as const;

    expect(await read(adminId, DRAFT)).toBe("Drafted role.");
    // No server-resolved workspace, or one that isn't a bench workspace: published content.
    expect(await read(adminId, DRAFT, null)).toBe(live);
    expect(await read(adminId, DRAFT, clientWs)).toBe(live);
    expect(await read(adminId, { content: "draft" })).toBe(live);
    expect(await read(adminId, { bench: true })).toBe(live);
    expect(await read(adminId, {})).toBe(live);
    expect(await read(memberId, DRAFT)).toBe(live);
    // Another admin with no drafts of their own sees live.
    expect(await read(admin2Id, DRAFT)).toBe(live);
    // Outside any scope: live.
    expect(moeRole()).toBe(live);
  });

  it("the runtime role sees nothing and can write nothing on the content tables", async () => {
    for (const table of ["moe_content_versions", "moe_content_drafts", "moe_content_evals"]) {
      let code: string | undefined;
      let rows: number | undefined;
      try {
        const r = (await runtime.unsafe(
          `SELECT count(*)::int AS n FROM ${table}`
        )) as unknown as Array<{
          n: number;
        }>;
        rows = r[0]!.n;
      } catch (err) {
        code = (err as { code?: string }).code;
      }
      // No GRANT (permission denied) or RLS with no policy (zero rows): either way, nothing.
      expect(code === "42501" || rows === 0, table).toBe(true);
    }
    let code: string | undefined;
    try {
      await runtime`INSERT INTO moe_content_versions (version, overrides, bytes) VALUES (999, '{}', 2)`;
    } catch (err) {
      code = (err as { code?: string }).code;
    }
    expect(code).toBe("42501");
  });

  describe("evals", () => {
    const roundId = id(20);
    const memberWs = id(21);
    const memberRun = id(22);
    const armIds: string[] = [];

    /** One replayed turn in an eval arm's workspace: what its gate recorded, its spend, and its answer. */
    async function armTurn(
      evalId: string,
      arm: "draft" | "live",
      item: number,
      o: { draft: boolean; usd?: number; content?: boolean; filed?: string[] } = {
        draft: arm === "draft",
      }
    ): Promise<{ runId: string; roundId: string; workspaceId: string }> {
      const ws = randomUUID();
      const run = randomUUID();
      const round = randomUUID();
      armIds.push(ws);
      await migrator`
        INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${ws}, ${evalWorkspaceName(evalId, arm, item)}, ${adminId}, ${orgId})`;
      await migrator`
        INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${run}, ${ws}, ${adminId}, 'eval arm')`;
      await migrator`
        INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
          (${run}, 'user', ${JSON.stringify([{ type: "text", text: "Compare the two plans." }])}::jsonb, 1),
          (${run}, 'assistant', ${JSON.stringify([{ type: "text", text: `${arm} reply.` }])}::jsonb, 2)`;
      await migrator`UPDATE moe_messages SET round_id = ${round} WHERE run_id = ${run} AND sequence_num = 2`;
      const gate = o.content === false ? { ask: "x" } : { content: { version: 0, draft: o.draft } };
      const rows: Array<[number, string, string, unknown, unknown, number]> = [
        [1, "gate", "gate", gate, { model: "m" }, 0],
        [2, "model", "research", null, { finish: "stop" }, o.usd ?? 0.01],
        [3, "done", "Done", null, { ok: true }, 0],
      ];
      for (const [seq, kind, label, input, output, usd] of rows)
        await migrator`
          INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, usd, input, output)
          VALUES (${run}, ${round}, ${ws}, ${seq}, ${kind}, ${label}, now(), ${usd},
                  ${input === null ? null : JSON.stringify(input)}::jsonb, ${JSON.stringify(output)}::jsonb)`;
      // Each `filed` text: one filing record naming the turn, whose parts row says part 3 now reads that text.
      for (const [i, text] of (o.filed ?? []).entries()) {
        const rec = randomUUID();
        const header = {
          record: {
            scope: "filing",
            jobId: `fil-${run}-0000000${i}`,
            parentJobId: null,
            forRoundId: round,
            messageId: null,
          },
        };
        const parts = { documentId: id(30), added: [], changed: ["s3"], removed: [], blocks: 1 };
        const snapshot = {
          documentId: id(30),
          parts: [
            {
              sid: "s3",
              number: "3",
              title: "Shortlist",
              change: "changed",
              before: "## Shortlist",
              after: `## Shortlist\n\n${text}`,
            },
          ],
        };
        await migrator`
          INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, input, output)
          VALUES (${run}, ${rec}, ${ws}, 1, 'note', 'record', now() + make_interval(secs => ${i}),
                  ${JSON.stringify(header)}::jsonb, null),
                 (${run}, ${rec}, ${ws}, 2, 'report', 'filing.parts', now() + make_interval(secs => ${i}),
                  null, ${JSON.stringify({ parts, toolResult: snapshot })}::jsonb),
                 (${run}, ${rec}, ${ws}, 3, 'done', 'Done', now() + make_interval(secs => ${i}),
                  null, '{"ok":true}'::jsonb)`;
      }
      return { runId: run, roundId: round, workspaceId: ws };
    }

    const turnBody = (arm: "draft" | "live", t: { runId: string; roundId: string }) => ({
      arm,
      item: 0,
      turn: 0,
      runId: t.runId,
      roundId: t.roundId,
    });

    beforeAll(async () => {
      await migrator`DELETE FROM moe_messages WHERE run_id = ${benchRun}`;
      await migrator`DELETE FROM moe_run_steps WHERE run_id = ${benchRun}`;
      await migrator`
        INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
          (${benchRun}, 'user', ${JSON.stringify([{ type: "text", text: "Compare the two plans." }])}::jsonb, 1)`;
      await migrator`
        INSERT INTO moe_messages (run_id, role, segments, sequence_num, round_id) VALUES
          (${benchRun}, 'assistant', ${JSON.stringify([{ type: "text", text: "Plan A costs less." }])}::jsonb, 2, ${roundId})`;
      for (const [seq, kind, label, out] of [
        [1, "gate", "gate", { model: "m" }],
        [2, "done", "Done", { ok: true }],
      ] as const)
        await migrator`
          INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, usd, output)
          VALUES (${benchRun}, ${roundId}, ${benchWs}, ${seq}, ${kind}, ${label}, now(), 0.02, ${JSON.stringify(out)}::jsonb)`;
      // A member's workspace that is only *named* like a bench one, with the same first message: never planned.
      await migrator`
        INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${memberWs}, 'bench fake', ${memberId}, ${orgId})
        ON CONFLICT (id) DO NOTHING`;
      await migrator`
        INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${memberRun}, ${memberWs}, ${memberId}, 'x')
        ON CONFLICT (id) DO NOTHING`;
      await migrator`
        INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
          (${memberRun}, 'user', ${JSON.stringify([{ type: "text", text: "Compare the two plans." }])}::jsonb, 1)`;
      await migrator`
        INSERT INTO moe_messages (run_id, role, segments, sequence_num, round_id) VALUES
          (${memberRun}, 'assistant', ${JSON.stringify([{ type: "text", text: "Member secret." }])}::jsonb, 2, ${id(23)})`;
      await migrator`
        INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at)
        VALUES (${memberRun}, ${id(23)}, ${memberWs}, 1, 'gate', 'gate', now())`;
    });

    afterAll(async () => {
      for (const ws of armIds) {
        await migrator`DELETE FROM moe_run_steps WHERE workspace_id = ${ws}`;
        await migrator`DELETE FROM moe_messages WHERE run_id IN (SELECT id FROM moe_runs WHERE workspace_id = ${ws})`;
        await migrator`DELETE FROM moe_runs WHERE workspace_id = ${ws}`;
        await migrator`DELETE FROM workspaces WHERE id = ${ws}`;
      }
      await migrator`DELETE FROM moe_run_steps WHERE run_id = ${memberRun}`;
      await migrator`DELETE FROM moe_messages WHERE run_id = ${memberRun}`;
      await migrator`DELETE FROM moe_runs WHERE id = ${memberRun}`;
      await migrator`DELETE FROM workspaces WHERE id = ${memberWs}`;
    });

    it("plans from an admin's recorded bench turns, grades the draft arm, and goes stale on a new draft", async () => {
      const noDrafts = await post(asAdmin, "/evals", { sourceChatId: benchRun, n: 1, capUsd: 1 });
      expect(noDrafts.statusCode).toBe(422);

      await put(asAdmin, ROLE, { value: "Eval role." });
      const start = await post(asAdmin, "/evals", {
        sourceChatId: benchRun,
        n: 3,
        capUsd: 1,
        mode: "vs_recording",
      });
      expect(start.statusCode).toBe(200);
      const { id: evalId, plan } = start.json() as StartEvalResponse;
      // Only the admin's chat: the member's look-alike "bench fake" workspace is never read.
      expect(plan).toEqual([
        {
          sourceRunId: benchRun,
          tier: "casual",
          messages: ["Compare the two plans."],
          gradeTurns: [0],
          recorded: {
            "0": { roundId, reply: "Plan A costs less.", usd: expect.any(Number) },
          },
        },
      ]);

      const draft = await armTurn(evalId, "draft", 0);
      const live = await armTurn(evalId, "live", 0, { draft: false });
      // vs_recording has no live arm; a turn is graded only from its own arm's workspace.
      expect(
        (await post(asAdmin, `/evals/${evalId}/turns`, turnBody("live", live))).statusCode
      ).toBe(400);
      const wrong = await post(asAdmin, `/evals/${evalId}/turns`, turnBody("draft", live));
      expect(wrong.statusCode).toBe(400);
      expect(wrong.json().error).toBe("not_this_arm_workspace");
      expect(
        (
          await post(
            asAdmin,
            `/evals/${evalId}/turns`,
            turnBody("draft", { runId: benchRun, roundId })
          )
        ).statusCode
      ).toBe(400);

      const turn = await post(asAdmin, `/evals/${evalId}/turns`, turnBody("draft", draft));
      expect(turn.statusCode).toBe(200);
      // The spend is everything run in this eval's arm workspaces: the live arm's turn above counted too.
      expect(turn.json()).toEqual({
        spentUsd: 0.02,
        stop: true,
        draftApplied: true,
        contentVersion: 0,
      });

      const view = (await get(asAdmin, `/evals/${evalId}`)).json() as EvalResponse;
      expect(view.status).toBe("done");
      expect(view.results).toHaveLength(1);
      // The money effect: the draft turn against the recorded one, per turn and in total.
      const cost = view.summary.cost!;
      expect(cost).toMatchObject({ against: "recording", paired: 1 });
      expect(cost.turns).toEqual([
        {
          item: 0,
          turn: 0,
          draft: view.results[0]!.usd,
          live: plan[0]!.recorded["0"]!.usd,
          deltaUsd: cost.deltaUsd,
        },
      ]);
      expect(cost.deltaUsd).toBeCloseTo(cost.draftUsd - cost.liveUsd, 4);
      expect(view.results[0]).toMatchObject({
        arm: "draft",
        item: 0,
        turn: 0,
        reply: "draft reply.",
        draftApplied: true,
        contentVersion: 0,
      });
      expect(view.summary.live).toBeNull();
      expect(view.summary.draft.total).toBe(1);
      expect(view.stale).toBe(false);

      // Publish attaches the finished eval of this draft set.
      expect((await post(asAdmin, "/publish", { expectedVersion: 0 })).statusCode).toBe(200);
      const [v] = await migrator`SELECT eval_id FROM moe_content_versions WHERE version = 1`;
      expect(v!.eval_id).toBe(evalId);

      await put(asAdmin, ROLE, { value: "Changed again." });
      expect(((await get(asAdmin, `/evals/${evalId}`)).json() as EvalResponse).stale).toBe(true);
      // Another admin can't read it.
      expect((await get(asAdmin2, `/evals/${evalId}`)).statusCode).toBe(404);
    });

    it("with a roundId, plans that one recorded turn of the source chat only (the Bench's Run again, B4)", async () => {
      await put(asAdmin, ROLE, { value: "Round role." });
      const start = await post(asAdmin, "/evals", {
        sourceChatId: benchRun,
        roundId,
        n: 1,
        capUsd: 1,
        mode: "vs_recording",
      });
      expect(start.statusCode).toBe(200);
      expect((start.json() as StartEvalResponse).plan).toEqual([
        {
          sourceRunId: benchRun,
          tier: "casual",
          messages: ["Compare the two plans."],
          gradeTurns: [0],
          recorded: {
            "0": { roundId, reply: "Plan A costs less.", usd: expect.any(Number) },
          },
        },
      ]);
      // A round the chat does not have, and a look-alike bench chat of a member: nothing to replay.
      for (const body of [
        { sourceChatId: benchRun, roundId: randomUUID() },
        { sourceChatId: memberRun, roundId: id(23) },
      ]) {
        const res = await post(asAdmin, "/evals", {
          ...body,
          n: 1,
          capUsd: 1,
          mode: "vs_recording",
        });
        expect(res.statusCode).toBe(422);
        expect(res.json().error).toBe("no_recorded_turns");
      }
    });

    it("each arm keeps the document its turn wrote: the parts its filings touched, after the last", async () => {
      await put(asAdmin, ROLE, { value: "Doc role." });
      const evalId = (
        (
          await post(asAdmin, "/evals", { sourceChatId: benchRun, n: 1, capUsd: 1, mode: "both" })
        ).json() as StartEvalResponse
      ).id;
      const draft = await armTurn(evalId, "draft", 0, {
        draft: true,
        filed: ["Draft first.", "Draft wording."],
      });
      const live = await armTurn(evalId, "live", 0, { draft: false, filed: ["Live wording."] });
      expect(
        (await post(asAdmin, `/evals/${evalId}/turns`, turnBody("draft", draft))).statusCode
      ).toBe(200);
      expect(
        (await post(asAdmin, `/evals/${evalId}/turns`, turnBody("live", live))).statusCode
      ).toBe(200);
      const view = (await get(asAdmin, `/evals/${evalId}`)).json() as EvalResponse;
      const doc = (arm: string) => view.results.find((r) => r.arm === arm)!.document;
      expect(doc("draft")).toEqual({
        documentId: id(30),
        filingIds: [`fil-${draft.runId}-00000000`, `fil-${draft.runId}-00000001`],
        parts: [
          {
            sid: "s3",
            number: "3",
            title: "Shortlist",
            change: "changed",
            markdown: "## Shortlist\n\nDraft wording.",
          },
        ],
      });
      expect(doc("live")!.parts[0]!.markdown).toBe("## Shortlist\n\nLive wording.");

      // A turn that filed nothing keeps no document.
      const plain = (
        (
          await post(asAdmin, "/evals", { sourceChatId: benchRun, n: 1, capUsd: 1 })
        ).json() as StartEvalResponse
      ).id;
      const none = await armTurn(plain, "draft", 0);
      await post(asAdmin, `/evals/${plain}/turns`, turnBody("draft", none));
      const v2 = (await get(asAdmin, `/evals/${plain}`)).json() as EvalResponse;
      expect(v2.results[0]!.document).toBeNull();
    });

    it("waits for a filing record that lands after the turn's done row, so the arm's document is not lost", async () => {
      await put(asAdmin, ROLE, { value: "Race role." });
      const evalId = (
        (
          await post(asAdmin, "/evals", { sourceChatId: benchRun, n: 1, capUsd: 1 })
        ).json() as StartEvalResponse
      ).id;
      const t = await armTurn(evalId, "draft", 0);
      // The filing's own record: its header is in, its parts and done rows land 300 ms after the turn's done.
      const rec = randomUUID();
      const header = {
        record: {
          scope: "filing",
          jobId: `fil-${t.runId}-0000000a`,
          parentJobId: null,
          forRoundId: t.roundId,
          messageId: null,
        },
      };
      await migrator`
        INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, input)
        VALUES (${t.runId}, ${rec}, ${t.workspaceId}, 1, 'note', 'record', now(), ${JSON.stringify(header)}::jsonb)`;
      const parts = { documentId: id(30), added: ["s9"], changed: [], removed: [], blocks: 1 };
      const snapshot = {
        documentId: id(30),
        parts: [
          {
            sid: "s9",
            number: "1",
            title: "Late",
            change: "added",
            before: null,
            after: "## Late",
          },
        ],
      };
      const late = new Promise<void>((resolve) =>
        setTimeout(() => {
          void migrator`
            INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, output)
            VALUES (${t.runId}, ${rec}, ${t.workspaceId}, 2, 'report', 'filing.parts', now(),
                    ${JSON.stringify({ parts, toolResult: snapshot })}::jsonb),
                   (${t.runId}, ${rec}, ${t.workspaceId}, 3, 'done', 'Done', now(), '{"ok":true}'::jsonb)`.then(
            () => resolve()
          );
        }, 300)
      );
      const out = await gradeEvalTurn(adminDb, adminId, evalId, turnBody("draft", t), {
        waitMs: 5_000,
        pollMs: 20,
      });
      await late;
      expect(out).toMatchObject({ ok: true });
      const view = (await get(asAdmin, `/evals/${evalId}`)).json() as EvalResponse;
      expect(view.results[0]!.document).toMatchObject({
        documentId: id(30),
        parts: [{ sid: "s9", markdown: "## Late" }],
      });
    });

    it("a draft arm turn that ran without the drafts makes the eval invalid, ungraded", async () => {
      await put(asAdmin, ROLE, { value: "Invalid role." });
      const evalId = (
        (
          await post(asAdmin, "/evals", { sourceChatId: benchRun, n: 1, capUsd: 1 })
        ).json() as StartEvalResponse
      ).id;
      // The server refused the drafts (e.g. no bench workspace), so the gate recorded draft: false.
      const draft = await armTurn(evalId, "draft", 0, { draft: false });
      const r = await post(asAdmin, `/evals/${evalId}/turns`, turnBody("draft", draft));
      expect(r.json()).toMatchObject({ stop: true, draftApplied: false, contentVersion: 0 });
      const view = (await get(asAdmin, `/evals/${evalId}`)).json() as EvalResponse;
      expect(view.status).toBe("failed");
      expect(view.results).toEqual([]);
      expect(view.summary.invalid).toMatch(/draft arm .* ran without the drafts/);
      // A turn whose record says nothing about content counts as "no drafts" too; the eval stays failed.
      expect(
        (await post(asAdmin, `/evals/${evalId}/turns`, turnBody("draft", draft))).statusCode
      ).toBe(409);

      // A live arm that got drafts is invalid as well.
      const second = (
        (
          await post(asAdmin, "/evals", { sourceChatId: benchRun, n: 1, capUsd: 1 })
        ).json() as StartEvalResponse
      ).id;
      const leaked = await armTurn(second, "live", 0, { draft: true });
      const l = await post(asAdmin, `/evals/${second}/turns`, turnBody("live", leaked));
      expect(l.json()).toMatchObject({ draftApplied: true, stop: true });
      expect(
        ((await get(asAdmin, `/evals/${second}`)).json() as EvalResponse).summary.invalid
      ).toMatch(/live arm .* ran with drafts/);
    });

    it("reaches the cap on the server: capped, stop, and every further turn refused", async () => {
      await put(asAdmin, ROLE, { value: "Cap role." });
      const evalId = (
        (
          await post(asAdmin, "/evals", { sourceChatId: benchRun, n: 1, capUsd: 0.05 })
        ).json() as StartEvalResponse
      ).id;
      const fastify = { adminDb } as unknown as FastifyInstance;

      // An ungraded replayed turn spends money too: the gate counts it before the next turn runs.
      const ungraded = await armTurn(evalId, "live", 0, { draft: false, usd: 0.03 });
      expect(await evalTurnGateFor(fastify, ungraded.workspaceId)).toEqual({ ok: true });
      const live = await armTurn(evalId, "live", 0, { draft: false, usd: 0.03 });
      const r = await post(asAdmin, `/evals/${evalId}/turns`, turnBody("live", live));
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ stop: true, draftApplied: false });
      expect(r.json().spentUsd).toBeCloseTo(0.06, 4);
      const view = (await get(asAdmin, `/evals/${evalId}`)).json() as EvalResponse;
      expect(view.status).toBe("capped");
      expect(view.spentUsd).toBeCloseTo(0.06, 4);

      // Further turns: the grader refuses, and so does the gate the entry points call before a turn runs.
      const draft = await armTurn(evalId, "draft", 0);
      expect(
        (await post(asAdmin, `/evals/${evalId}/turns`, turnBody("draft", draft))).statusCode
      ).toBe(409);
      expect(await evalTurnGateFor(fastify, draft.workspaceId)).toEqual({
        ok: false,
        why: "eval_capped",
      });
      // A workspace that isn't an eval arm passes.
      expect(await evalTurnGateFor(fastify, benchWs)).toEqual({ ok: true });
    });

    it("the gate caps a running eval whose ungraded spend already reached the cap", async () => {
      await put(asAdmin, ROLE, { value: "Gate role." });
      const evalId = (
        (
          await post(asAdmin, "/evals", { sourceChatId: benchRun, n: 1, capUsd: 0.05 })
        ).json() as StartEvalResponse
      ).id;
      const spent = await armTurn(evalId, "draft", 0, { draft: true, usd: 0.07 });
      const fastify = { adminDb } as unknown as FastifyInstance;
      expect(await evalTurnGateFor(fastify, spent.workspaceId)).toEqual({
        ok: false,
        why: "eval_capped",
      });
      expect(((await get(asAdmin, `/evals/${evalId}`)).json() as EvalResponse).status).toBe(
        "capped"
      );
    });

    it("can be stopped; refuses to start with the store off", async () => {
      await put(asAdmin, ROLE, { value: "Stop role." });
      const evalId = (
        (
          await post(asAdmin, "/evals", { sourceChatId: benchRun, n: 1, capUsd: 1 })
        ).json() as StartEvalResponse
      ).id;
      expect((await post(asAdmin2, `/evals/${evalId}/stop`)).statusCode).toBe(404);
      expect((await post(asAdmin, `/evals/${evalId}/stop`)).json()).toEqual({ stopped: true });
      const draft = await armTurn(evalId, "draft", 0);
      expect(
        (await post(asAdmin, `/evals/${evalId}/turns`, turnBody("draft", draft))).statusCode
      ).toBe(409);

      vi.stubEnv("MOE_CONTENT_STORE", "0");
      const off = await post(asAdmin, "/evals", { sourceChatId: benchRun, n: 1, capUsd: 1 });
      expect(off.statusCode).toBe(409);
      expect(off.json()).toEqual({ error: "store_off" });
    });
  });
});
