// GET /admin/moe/bench/runs for the new Bench's "Check a run" (B4, 28 Oct 2026): bench workspaces only, a since
// window, one key, one turn; each run with its workspace name, what its record says it did, the content it ran on and
// the keys it read. DB-backed (real Fastify, real adminDb), skipped without DATABASE_URL like moe-bench.test.ts.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { benchRunVerdict, type BenchRunListItem } from "@simplesurface/shared";
import type { Database } from "../../../db/index.js";
import * as schema from "../../../db/schema.js";
import adminMoeBenchRoutes from "../moe-bench.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("GET /admin/moe/bench/runs: the Check a run list (CI Postgres only)", () => {
  // Fixture ids namespaced 'bbbb-…04xx' so they never collide with other suites'.
  const id = (n: number) => `00000000-0000-0000-bbbb-0000000004${String(n).padStart(2, "0")}`;
  const adminId = id(1);
  const orgId = id(2);
  const benchWs = id(3);
  const clientWs = id(4);
  const evalWs = id(5);
  const benchRun = id(6);
  const clientRun = id(7);
  const evalRun = id(8);
  const deckRound = id(10);
  const doubtRound = id(11);
  const askedRound = id(12);
  const oldRound = id(13);
  const clientRound = id(14);
  const evalRound = id(15);
  const crashRound = id(16);
  const offerId = id(20);
  const jobId = id(21);

  let migrator: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;

  type Row = [kind: string, label: string, input: unknown, output: unknown, usd?: number];

  /** One turn's rows, its first `ageMinutes` ago. */
  async function seed(runId: string, roundId: string, ws: string, rows: Row[], ageMinutes = 5) {
    let seq = 0;
    for (const [kind, label, input, output, usd] of rows) {
      seq++;
      await migrator`
        INSERT INTO moe_run_steps
          (run_id, round_id, workspace_id, seq, kind, label, started_at, ms, usd, input, output)
        VALUES (${runId}, ${roundId}, ${ws}, ${seq}, ${kind}, ${label},
                now() - make_interval(mins => ${ageMinutes}) + make_interval(secs => ${seq}),
                ${kind === "done" ? 30_000 : 0}, ${usd ?? 0},
                ${input === null ? null : JSON.stringify(input)}::jsonb,
                ${output === null ? null : JSON.stringify(output)}::jsonb)`;
    }
  }
  const gate = (ask: string, content: unknown = { version: 3, draft: false }): Row => [
    "gate",
    "gate",
    { ask, content },
    { modelKey: "m" },
  ];
  const done = (out: Record<string, unknown>): Row => ["done", "Done", null, out];

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    const adminDb = drizzle(migrator, { schema }) as unknown as Database;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id, role, is_admin)
      VALUES (${adminId}, 'admin-bb04@rls.test', 'Admin BB4', ${"clerk_" + adminId}, 'admin', true)
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_bbbb_d1', 'Org bench list')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${benchWs}, 'bench coffee market', ${adminId}, ${orgId}),
        (${clientWs}, 'Client notes', ${adminId}, ${orgId}),
        (${evalWs}, 'bench eval 0123abcd draft 0', ${adminId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
        (${benchRun}, ${benchWs}, ${adminId}, 'bench run'),
        (${clientRun}, ${clientWs}, ${adminId}, 'client run'),
        (${evalRun}, ${evalWs}, ${adminId}, 'eval run')
      ON CONFLICT (id) DO NOTHING`;

    // A deck turn on drafts: it offered a deck, a job made 6 slides from it, it read two keys.
    await seed(benchRun, deckRound, benchWs, [
      gate("make 6 slides", { version: 3, draft: true, keys: ["prompt:slides.SECTION_ROLE"] }),
      ["model", "research", null, { finish: "stop" }, 0.02],
      ["file", "make_file", { format: "pptx" }, { offered: true, offerId }],
      done({
        ok: true,
        stopReason: "end_turn",
        content: { read: ["model:research.casual", "prompt:slides.SECTION_ROLE"] },
      }),
    ]);
    await migrator`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status)
      VALUES (${offerId}, 'offer', ${benchWs}, ${adminId}, ${benchRun}, 'pptx', 'started')`;
    await migrator`
      INSERT INTO file_jobs (id, kind, offer_id, workspace_id, user_id, thread_id, format, status, detail)
      VALUES (${jobId}, 'job', ${offerId}, ${benchWs}, ${adminId}, ${benchRun}, 'pptx', 'done',
        ${JSON.stringify({ units: "6 slides", outcome: { made: 6 } })}::jsonb)`;
    // A turn whose answer check kept two figure doubts, and a filing that filed two parts with one ratio doubt.
    await seed(benchRun, doubtRound, benchWs, [
      gate("size the market"),
      ["report", "put_in_report", { part: null }, { filed: 2 }],
      ["check", "doubt", null, { kind: "ratio_word", claim: "x", why: "y" }],
      ["check", "answer check", { pass: "first" }, { ok: true, claims: 0, doubts: 2 }],
      done({ ok: true, stopReason: "end_turn", content: { read: ["model:research.casual"] } }),
    ]);
    // A turn whose answer only asked questions; sent as a draft turn but run live.
    await seed(benchRun, askedRound, benchWs, [
      gate("make 10 slides", { version: 3, draft: false, askedDraft: true }),
      done({ ok: true, stopReason: "end_turn", asked: true }),
    ]);
    // A crash, recorded before keys were (no content.read).
    await seed(benchRun, crashRound, benchWs, [
      gate("will crash"),
      done({ ok: false, stopReason: "model_unavailable" }),
    ]);
    // Eight days old: outside a 7-day window.
    await seed(benchRun, oldRound, benchWs, [gate("old ask"), done({ ok: true })], 8 * 24 * 60);
    // Another tester's chat outside a bench workspace, and an eval arm's replay.
    await seed(clientRun, clientRound, clientWs, [gate("client ask"), done({ ok: true })]);
    await seed(evalRun, evalRound, evalWs, [gate("make 6 slides"), done({ ok: true })]);

    fastify = Fastify({ logger: false });
    fastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("authenticate", async (request: { authUser?: unknown }) => {
      request.authUser = {
        id: adminId,
        clerkUserId: `clerk_${adminId}`,
        email: "admin-bb04@rls.test",
        displayName: "Admin BB4",
        activeOrgId: null,
        activeClerkOrgId: null,
      };
    });
    await fastify.register(adminMoeBenchRoutes);
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_run_steps WHERE run_id IN (${benchRun}, ${clientRun}, ${evalRun})`;
    await migrator`DELETE FROM file_jobs WHERE id IN (${jobId}, ${offerId})`;
    await migrator`DELETE FROM moe_runs WHERE id IN (${benchRun}, ${clientRun}, ${evalRun})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${benchWs}, ${clientWs}, ${evalWs})`;
    await migrator`DELETE FROM admin_audit_log WHERE actor_user_id = ${adminId}`;
    await migrator`DELETE FROM users WHERE id = ${adminId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify?.close();
    await migrator?.end();
  });

  const list = async (qs: string): Promise<BenchRunListItem[]> => {
    const res = await fastify.inject({ method: "GET", url: `/admin/moe/bench/runs?${qs}` });
    expect(res.statusCode).toBe(200);
    return (res.json() as { runs: BenchRunListItem[] }).runs;
  };
  const since = () => new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString();

  it("lists only bench workspaces' turns from the window, eval arms left out, with each workspace's name", async () => {
    const runs = await list(`limit=200&bench=1&since=${encodeURIComponent(since())}`);
    const mine = runs.filter((r) => [benchRun, clientRun, evalRun].includes(r.runId));
    expect(mine.map((r) => r.roundId).sort()).toEqual(
      [deckRound, doubtRound, askedRound, crashRound].sort()
    );
    expect(new Set(mine.map((r) => r.workspaceName))).toEqual(new Set(["bench coffee market"]));
    // Newest first.
    const times = runs.map((r) => Date.parse(r.startedAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    // Without the filters, every traced turn (the old Bench's list).
    const all = (await list("limit=200")).map((r) => r.roundId);
    expect(all).toEqual(expect.arrayContaining([clientRound, evalRound]));
  });

  it("says what each turn's record says it did, and the shared rule reads it in the analyst's words", async () => {
    const runs = await list(`limit=200&bench=1&since=${encodeURIComponent(since())}`);
    const by = new Map(runs.map((r) => [r.roundId, r]));
    const deck = by.get(deckRound)!;
    expect(deck.result).toMatchObject({
      asked: false,
      doubts: 0,
      checkMisses: 0,
      filed: 0,
      offers: [offerId],
      error: null,
      file: { kind: "job", id: jobId, format: "pptx", status: "done", made: 6 },
    });
    expect(deck.content).toEqual({
      version: 3,
      draft: true,
      keys: ["prompt:slides.SECTION_ROLE"],
    });
    expect(deck.keysRead).toEqual(["model:research.casual", "prompt:slides.SECTION_ROLE"]);
    expect(benchRunVerdict(deck)).toEqual({ words: "Made 6 slides", tone: "ok", failed: false });

    const doubt = by.get(doubtRound)!;
    expect(doubt.result).toMatchObject({ doubts: 3, filed: 2 });
    expect(benchRunVerdict(doubt)).toMatchObject({ tone: "bad", failed: true });

    const asked = by.get(askedRound)!;
    expect(asked.content).toEqual({ version: 3, draft: false, askedDraft: true });
    expect(benchRunVerdict(asked)).toEqual({ words: "Asked first", tone: "ask", failed: false });

    const crash = by.get(crashRound)!;
    expect(crash.outcome).toBe("error");
    expect(crash.keysRead).toBeNull();
    expect(benchRunVerdict(crash)).toEqual({
      words: "Failed: the model was unavailable",
      tone: "bad",
      failed: true,
    });
  });

  it("lists the turns that read one key (Edit & publish's recent runs), and one turn by its round", async () => {
    const shaped = await list(
      `limit=50&bench=1&key=${encodeURIComponent("prompt:slides.SECTION_ROLE")}`
    );
    expect(shaped.map((r) => r.roundId)).toEqual([deckRound]);
    const one = await list(`round=${doubtRound}`);
    expect(one.map((r) => r.roundId)).toEqual([doubtRound]);
  });

  it("pages back with `before`: the turns at or before the oldest one shown, nothing newer", async () => {
    const days = (n: number) =>
      encodeURIComponent(new Date(Date.now() - n * 86_400_000).toISOString());
    // Everything this suite seeded but the 8-day-old turn started minutes ago: a cut six days back leaves only it.
    const older = await list(`limit=200&bench=1&before=${days(6)}`);
    const mine = older.filter((r) => r.runId === benchRun);
    expect(mine.map((r) => r.roundId)).toEqual([oldRound]);
    // A cut in the past of every seeded turn but the 8-day one: the first page is what `before` alone leaves out.
    const first = await list("limit=200&bench=1");
    const cut = first.find((r) => r.roundId === doubtRound)!.startedAt;
    const behind = await list(`limit=200&bench=1&before=${encodeURIComponent(cut)}`);
    // At or before: the turn the cut names comes again (the client drops the repeat), nothing newer does.
    expect(behind.every((r) => Date.parse(r.startedAt) <= Date.parse(cut))).toBe(true);
    expect(behind.map((r) => r.roundId)).toContain(oldRound);
  });

  it("refuses a malformed window, key or round", async () => {
    for (const qs of ["since=yesterday", "before=yesterday", "round=nope", "bench=yes"]) {
      const res = await fastify.inject({ method: "GET", url: `/admin/moe/bench/runs?${qs}` });
      expect(res.statusCode).toBe(400);
    }
  });
});
