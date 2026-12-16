// Route tests for /admin/moe/bench (the Moe bench). The flag tests need no DB; the rest are DB-backed (real Fastify,
// real adminDb, `describe.runIf`, skipped without DATABASE_URL) like engine-runs.test.ts: the grader's reads and the
// upsert are real drizzle queries, which a hand-rolled fake would only approximate.
import "dotenv/config";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { MOE_EDGES, MOE_LANES, MOE_NODES, MOE_STAGES } from "@simplesurface/shared";
import type { Database } from "../../../db/index.js";
import * as schema from "../../../db/schema.js";
import { madeFormats } from "../../../document-agents/index.js";
import { moeBenchEnabled } from "../../../evals/bench/flag.js";
import { MODELS, TIER_NAMES, TIERS, modelFor, type ModelInfo } from "../../../moe-next/models.js";
import adminMoeBenchRoutes, { BENCH_READ_LIMIT, buildBenchRegistry } from "../moe-bench.js";
import { strToU8, unzipSync, zipSync } from "fflate";
import { RenderBusyError } from "../../../lib/deck-render.js";
import { slideCount } from "../../../evals/bench/thumbnails.js";

describe("registered only when MOE_BENCH is on (no DB needed)", () => {
  it("is on wherever MOE_BENCH=1, the live-named service included (19 Oct 2026), and off without it", () => {
    expect(moeBenchEnabled({})).toBe(false);
    expect(moeBenchEnabled({ MOE_BENCH: "0" })).toBe(false);
    expect(moeBenchEnabled({ MOE_BENCH: "true" })).toBe(false);
    expect(moeBenchEnabled({ MOE_BENCH: "1" })).toBe(true);
    expect(moeBenchEnabled({ MOE_BENCH: "1", K_SERVICE: "blitz-v3-api-staging" })).toBe(true);
    expect(moeBenchEnabled({ MOE_BENCH: "1", K_SERVICE: "blitz-v3-api-preview" })).toBe(true);
    expect(moeBenchEnabled({ K_SERVICE: "blitz-v3-api-staging" })).toBe(false);
  });

  it("is what server.ts registers the routes through, with no live-service condition of its own", () => {
    const server = fs.readFileSync(
      fileURLToPath(new URL("../../../server.ts", import.meta.url)),
      "utf8"
    );
    expect(server).toContain("if (moeBenchEnabled()) await fastify.register(adminMoeBenchRoutes);");
    expect(server).toContain('import { moeBenchEnabled } from "./evals/bench/flag.js";');
  });

  it("404s every bench path when the plugin is never registered", async () => {
    const fastify = Fastify({ logger: false });
    fastify.decorate("authenticate", async () => {});
    const response = await fastify.inject({ method: "GET", url: "/admin/moe/bench/sets" });
    expect(response.statusCode).toBe(404);
    const registry = await fastify.inject({ method: "GET", url: "/admin/moe/bench/registry" });
    expect(registry.statusCode).toBe(404);
    await fastify.close();
  });
});

describe("the bench's own rate bucket (no DB needed)", () => {
  it("gives every polled read its own rate limit, apart from the global 120 a minute", async () => {
    const fastify = Fastify({ logger: false });
    fastify.decorate("authenticate", async () => {});
    const configs = new Map<string, unknown>();
    fastify.addHook("onRoute", (r) => {
      if (r.method === "GET" || (Array.isArray(r.method) && r.method.includes("GET")))
        configs.set(r.url, (r.config as { rateLimit?: unknown } | undefined)?.rateLimit);
    });
    await fastify.register(adminMoeBenchRoutes);
    await fastify.ready();
    for (const url of [
      "/admin/moe/bench/runs",
      "/admin/moe/bench/runs/:runId/steps",
      "/admin/moe/bench/runs/:runId/steps/:seq",
      "/admin/moe/bench/jobs/:jobId",
      "/admin/moe/bench/filings/:filingId",
      "/admin/moe/bench/chats/:chatId",
      "/admin/moe/bench/registry",
    ])
      expect(configs.get(url), url).toEqual(BENCH_READ_LIMIT.rateLimit);
    expect(BENCH_READ_LIMIT.rateLimit).toEqual({ max: 300, timeWindow: "1 minute" });
    // The slide render is not a poll: it stays in the global bucket.
    expect(configs.get("/admin/moe/bench/jobs/:jobId/thumbnails")).toBeUndefined();
    expect(configs.get("/admin/moe/bench/jobs/:jobId/renders")).toBeUndefined();
    await fastify.close();
  });

  it("is counted apart: a bench read is not refused when the global bucket is spent", async () => {
    const rateLimit = (await import("@fastify/rate-limit")).default;
    const fastify = Fastify({ logger: false });
    fastify.decorate("authenticate", async () => {});
    await fastify.register(rateLimit, { global: true, max: 1, timeWindow: "1 minute" });
    fastify.get("/other", async () => ({ ok: true }));
    fastify.get("/bench", { config: BENCH_READ_LIMIT }, async () => ({ ok: true }));
    await fastify.ready();
    expect((await fastify.inject({ method: "GET", url: "/other" })).statusCode).toBe(200);
    const spent = await fastify.inject({ method: "GET", url: "/other" });
    expect(spent.statusCode).toBe(429);
    expect(spent.headers["retry-after"]).toBeDefined();
    for (let i = 0; i < 5; i++)
      expect((await fastify.inject({ method: "GET", url: "/bench" })).statusCode).toBe(200);
    await fastify.close();
  });
});

describe("buildBenchRegistry (no DB needed)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("serves the shared tables whole: stages, lanes, nodes and edges", () => {
    const r = buildBenchRegistry({});
    expect(r.stages).toEqual(MOE_STAGES);
    expect(r.lanes).toEqual(MOE_LANES);
    expect(r.nodes).toEqual(MOE_NODES);
    expect(r.edges).toEqual(MOE_EDGES);
  });

  it("reports the flags from the env it is given and the Excel maker from madeFormats()", () => {
    expect(buildBenchRegistry({ MOE_TRACE: "1", MOE_BENCH: "1" }).environment.flags).toEqual({
      trace: true,
      bench: true,
    });
    expect(buildBenchRegistry({ MOE_BENCH: "1" }).environment.flags).toEqual({
      trace: false,
      bench: true,
    });
    // The live-named service: both flags are on there (bench-only trace is a per-turn matter, not a flag).
    expect(
      buildBenchRegistry({ MOE_TRACE: "1", MOE_BENCH: "1", K_SERVICE: "blitz-v3-api-staging" })
        .environment.flags
    ).toEqual({ trace: true, bench: true });
    expect(buildBenchRegistry({}).environment.tools.xlsx).toBe(madeFormats().includes("xlsx"));
  });

  it("names the model and host of every role on both tiers, from TIERS and MODELS", () => {
    const { tiers } = buildBenchRegistry({}).environment;
    expect(Object.keys(tiers).sort()).toEqual(["casual", "serious"]);
    const roles = [
      "check",
      "maker",
      "planner",
      "research",
      "slides",
      "slides_edit",
      "slides_fix",
      "slides_look",
      "slides_plan",
      "slides_review",
      "slides_write",
      "update",
      "voice",
    ] as const;
    for (const tier of TIER_NAMES) {
      expect(Object.keys(tiers[tier]).sort()).toEqual([...roles]);
      for (const role of roles) {
        const got = tiers[tier][role];
        const key = modelFor(tier, role);
        expect(got.model, `${tier}.${role}`).toBe(key);
        expect(got.label).toBe(MODELS[key].label);
        // The first host MODELS lists that has not withdrawn the model.
        const hosts = (MODELS[key] as ModelInfo).hosts;
        const first = Object.entries(hosts).find(([, h]) => !h?.withdrawn)?.[0] ?? null;
        expect(got.host, `${tier}.${role}`).toBe(first);
        expect(got.host).not.toBeNull();
      }
    }
    expect(tiers.casual.research.model).toBe(TIERS.casual.models.research);
    expect(tiers.serious.check.model).toBe(TIERS.serious.models.check);
  });

  it("is computed when asked: MOE_MODEL changes the research model on the next call", () => {
    const before = buildBenchRegistry({}).environment.tiers.casual.research.model;
    vi.stubEnv("MOE_MODEL", "kimi-k3");
    const after = buildBenchRegistry({}).environment.tiers.casual.research.model;
    expect(after).toBe("kimi-k3");
    expect(before).not.toBe(after);
  });
});

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("admin moe-bench routes — DB-backed (CI Postgres only)", () => {
  // Fixture ids namespaced 'bbbb-…02xx' so they never collide with other suites'.
  const id = (n: number) => `00000000-0000-0000-bbbb-0000000002${String(n).padStart(2, "0")}`;
  const adminId = id(1);
  const memberId = id(2);
  const orgId = id(3);
  const benchWs = id(4);
  const otherWs = id(5);
  const benchRun = id(6);
  const otherRun = id(7);

  let migrator: ReturnType<typeof postgres>;
  let adminDb: Database;
  let fastify: FastifyInstance;
  let memberFastify: FastifyInstance;

  function authAs(userId: string, email: string) {
    return async (request: { authUser?: unknown }) => {
      request.authUser = {
        id: userId,
        clerkUserId: `clerk_${userId}`,
        email,
        displayName: email,
        activeOrgId: null,
        activeClerkOrgId: null,
      };
    };
  }

  /** A traced turn in `runId`: gate, a model call, and (when `done`) the closing row. */
  async function seedTurn(o: {
    runId: string;
    roundId: string;
    workspaceId: string;
    ask?: string;
    done?: { ok: boolean };
    usd?: number;
    /** The gate row's content record (TurnContentRecord). */
    content?: Record<string, unknown>;
  }) {
    const gate = {
      ask: o.ask ?? "What is Atlas Copco revenue?",
      ...(o.content ? { content: o.content } : {}),
    };
    const rows: Array<[number, string, string, unknown, unknown, number, number]> = [
      [1, "gate", "gate", gate, { model: "m" }, 0, 0],
      [2, "model", "research", null, { finish: "stop" }, 900, o.usd ?? 0.01],
    ];
    if (o.done) rows.push([3, "done", "Done", null, o.done, 4000, 0]);
    for (const [seq, kind, label, input, output, ms, usd] of rows) {
      await migrator`
        INSERT INTO moe_run_steps
          (run_id, round_id, workspace_id, seq, kind, label, started_at, ms, usd, input, output)
        VALUES (${o.runId}, ${o.roundId}, ${o.workspaceId}, ${seq}, ${kind}, ${label}, now(), ${ms},
                ${usd}, ${input === null ? null : JSON.stringify(input)}::jsonb,
                ${output === null ? null : JSON.stringify(output)}::jsonb)`;
    }
  }

  /** A record written outside a turn: its header row, then `rows` (kind, label, input, output). */
  async function seedRecord(o: {
    runId: string;
    recordId: string;
    workspaceId: string;
    header: Record<string, unknown>;
    rows: Array<[string, string, unknown, unknown]>;
  }) {
    const all: Array<[string, string, unknown, unknown]> = [
      ["note", "record", { record: o.header }, null],
      ...o.rows,
    ];
    let seq = 0;
    for (const [kind, label, input, output] of all) {
      seq++;
      await migrator`
        INSERT INTO moe_run_steps
          (run_id, round_id, workspace_id, seq, kind, label, started_at, ms, usd, input, output)
        VALUES (${o.runId}, ${o.recordId}, ${o.workspaceId}, ${seq}, ${kind}, ${label},
                now() + make_interval(secs => ${seq}), 0, 0,
                ${input === null ? null : JSON.stringify(input)}::jsonb,
                ${output === null ? null : JSON.stringify(output)}::jsonb)`;
    }
  }

  /** The turn's saved answer (round_id set), a cite on s1, and the source row. */
  async function seedAnswer(runId: string, roundId: string, workspaceId: string, text: string) {
    const [{ top }] = await migrator`
      SELECT coalesce(max(sequence_num), 0)::int AS top FROM moe_messages WHERE run_id = ${runId}`;
    await migrator`
      INSERT INTO moe_messages (run_id, role, segments, sequence_num)
      VALUES (${runId}, 'user', '[]'::jsonb, ${top + 1})`;
    await migrator`
      INSERT INTO moe_messages (run_id, role, segments, sequence_num, round_id)
      VALUES (${runId}, 'assistant',
        ${JSON.stringify([
          { type: "text", text },
          { type: "cite", toolUseId: "c1", sourceIds: ["s1"], claim: "x" },
        ])}::jsonb, ${top + 2}, ${roundId})`;
    await migrator`
      INSERT INTO moe_sources (workspace_id, session_id, source_id, url, title)
      VALUES (${workspaceId}, ${runId}, 's1', 'https://example.com/ac', 'AC') ON CONFLICT DO NOTHING`;
  }

  const gradeBody = (over: Record<string, unknown> = {}) => ({
    setId: "core",
    caseId: "atlas-copco-revenue",
    turnIndex: 0,
    runId: benchRun,
    roundId: randomUUID(),
    batchId: randomUUID(),
    ...over,
  });

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    adminDb = drizzle(migrator, { schema }) as unknown as Database;

    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id, role, is_admin) VALUES
        (${adminId}, 'admin-bb02@rls.test', 'Admin BB', ${"clerk_" + adminId}, 'admin', true),
        (${memberId}, 'member-bb02@rls.test', 'Member BB', ${"clerk_" + memberId}, 'member', false)
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_bbbb_c1', 'Org bench routes')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${benchWs}, 'bench 21:00', ${adminId}, ${orgId}),
        (${otherWs}, 'Client notes', ${adminId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
        (${benchRun}, ${benchWs}, ${adminId}, 'bench run'),
        (${otherRun}, ${otherWs}, ${adminId}, 'client run')
      ON CONFLICT (id) DO NOTHING`;

    // Short waits: a turn with no done row is graded after 60 ms, not 30 s.
    fastify = Fastify({ logger: false });
    fastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("authenticate", authAs(adminId, "admin-bb02@rls.test"));
    await fastify.register(adminMoeBenchRoutes, { waitMs: 60, pollMs: 10 });

    memberFastify = Fastify({ logger: false });
    memberFastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    memberFastify.decorate("authenticate", authAs(memberId, "member-bb02@rls.test"));
    await memberFastify.register(adminMoeBenchRoutes, { waitMs: 60, pollMs: 10 });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_bench_results WHERE workspace_id IN (${benchWs}, ${otherWs})`;
    await migrator`DELETE FROM moe_runs WHERE id IN (${benchRun}, ${otherRun})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${benchWs}, ${otherWs})`;
    await migrator`DELETE FROM admin_audit_log WHERE actor_user_id IN (${adminId}, ${memberId})`;
    await migrator`DELETE FROM users WHERE id IN (${adminId}, ${memberId})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await memberFastify.close();
    await migrator.end();
  });

  it("403s a non-admin caller on every route", async () => {
    const reqs: Array<{ method: "GET" | "POST"; url: string; payload?: object }> = [
      { method: "GET", url: "/admin/moe/bench/runs" },
      { method: "GET", url: `/admin/moe/bench/runs/${benchRun}/steps` },
      { method: "GET", url: "/admin/moe/bench/registry" },
      { method: "GET", url: "/admin/moe/bench/sets" },
      { method: "GET", url: "/admin/moe/bench/sets/core" },
      { method: "GET", url: "/admin/moe/bench/sets/golden-conversations?content=draft" },
      { method: "GET", url: "/admin/moe/bench/fixtures/long-report-169.pdf" },
      { method: "POST", url: "/admin/moe/bench/grade", payload: gradeBody() },
      { method: "GET", url: "/admin/moe/bench/batches" },
      { method: "GET", url: `/admin/moe/bench/results?batchId=${randomUUID()}` },
      { method: "GET", url: `/admin/moe/bench/jobs/${randomUUID()}` },
      { method: "GET", url: `/admin/moe/bench/chats/${benchRun}` },
      { method: "GET", url: `/admin/moe/bench/jobs/${randomUUID()}/thumbnails` },
      { method: "GET", url: `/admin/moe/bench/jobs/${randomUUID()}/renders` },
      { method: "GET", url: `/admin/moe/bench/jobs/${randomUUID()}/renders/1.png` },
      { method: "GET", url: `/admin/moe/bench/batches/${randomUUID()}/renders.zip` },
      { method: "GET", url: `/admin/moe/bench/filings/fil-${benchRun}-0a1b2c3d` },
    ];
    for (const r of reqs) {
      const res = await memberFastify.inject(r);
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(403);
      expect(res.json()).toMatchObject({ error: "admin_required" });
    }
  });

  it("lists the sets and one set with its expectations", async () => {
    const list = await fastify.inject({ method: "GET", url: "/admin/moe/bench/sets" });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({
      sets: [
        { id: "core", version: 2, title: "Core", cases: 6, turns: 8 },
        { id: "files", version: 3, title: "Files", cases: 2, turns: 7 },
        {
          id: "decks",
          version: 3,
          title: "Decks: the outline card, changes in place, sign-off",
          cases: 8,
          turns: 23,
        },
        { id: "report", version: 1, title: "Report", cases: 3, turns: 8 },
        { id: "facts", version: 2, title: "Facts held as facts", cases: 7, turns: 8 },
        { id: "batch", version: 1, title: "Release batch (19 Oct)", cases: 11, turns: 38 },
        { id: "edit", version: 1, title: "Simpledoc edits", cases: 7, turns: 14 },
        {
          id: "images",
          version: 1,
          title: "Pictures: when Moe draws, and when not",
          cases: 22,
          turns: 23,
        },
        { id: "chips", version: 1, title: "Chips under the answer (draft)", cases: 3, turns: 3 },
        {
          id: "canvas",
          version: 3,
          title: "Canvas: placing, changing, answering in place",
          cases: 11,
          turns: 13,
        },
        {
          id: "golden-conversations",
          version: 1,
          title: "Golden conversations",
          cases: 12,
          turns: 22,
          contentKey: "rule:evalset.golden-conversations",
        },
        {
          id: "decks-design",
          version: 2,
          title: "Decks design: ten asks, measured for wow",
          cases: 10,
          turns: 23,
          contentKey: "rule:evalset.decks-design",
        },
      ],
    });
    const one = await fastify.inject({ method: "GET", url: "/admin/moe/bench/sets/core" });
    expect(one.json()).toMatchObject({ schema: 1, id: "core", version: 2 });
    expect(one.json().cases).toHaveLength(6);
    const files = await fastify.inject({ method: "GET", url: "/admin/moe/bench/sets/files" });
    expect(files.json()).toMatchObject({ id: "files" });
    expect(files.json().cases[0].turns[1].startFile).toBe(true);
    const missing = await fastify.inject({ method: "GET", url: "/admin/moe/bench/sets/nope" });
    expect(missing.statusCode).toBe(404);
  });

  it("serves a fixture's bytes to an admin as a PDF, and 404s one it does not have", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: "/admin/moe/bench/fixtures/long-report-169.pdf",
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/pdf");
    expect(res.rawPayload.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(res.rawPayload.length).toBeGreaterThan(100_000);
    const missing = await fastify.inject({
      method: "GET",
      url: "/admin/moe/bench/fixtures/nope.pdf",
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: "fixture_not_found" });
  });

  it("lists traced turns newest first with traceOn, outcome, cost and the ask", async () => {
    vi.stubEnv("MOE_TRACE", "1");
    const roundDone = randomUUID();
    const roundRunning = randomUUID();
    const roundFailed = randomUUID();
    await seedTurn({
      runId: benchRun,
      roundId: roundDone,
      workspaceId: benchWs,
      done: { ok: true },
    });
    await seedTurn({
      runId: benchRun,
      roundId: roundFailed,
      workspaceId: benchWs,
      ask: "will fail",
      done: { ok: false },
    });
    await seedTurn({
      runId: benchRun,
      roundId: roundRunning,
      workspaceId: benchWs,
      ask: "still going",
    });

    const res = await fastify.inject({ method: "GET", url: "/admin/moe/bench/runs?limit=200" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      traceOn: boolean;
      runs: Array<Record<string, unknown>>;
      traceViewer?: unknown;
    };
    expect(body.traceOn).toBe(true);
    // No trace viewer configured here: no link address (and never a key).
    expect(body.traceViewer).toBeNull();
    const mine = new Map(body.runs.map((r) => [r.roundId as string, r]));
    expect(mine.get(roundDone)).toMatchObject({
      runId: benchRun,
      workspaceId: benchWs,
      ask: "What is Atlas Copco revenue?",
      outcome: "ok",
      steps: 3,
      ms: 4000,
      tier: "casual",
    });
    expect(mine.get(roundDone)!.usd).toBeCloseTo(0.01, 6);
    expect(mine.get(roundFailed)).toMatchObject({ outcome: "error", ask: "will fail" });
    expect(mine.get(roundRunning)).toMatchObject({
      outcome: "running",
      ask: "still going",
      steps: 2,
    });
    // Newest first.
    const times = body.runs.map((r) => Date.parse(r.startedAt as string));
    expect(times).toEqual([...times].sort((a, b) => b - a));

    vi.stubEnv("MOE_TRACE", "");
    const off = await fastify.inject({ method: "GET", url: "/admin/moe/bench/runs" });
    expect((off.json() as { traceOn: boolean }).traceOn).toBe(false);
  });

  it("reading the list deletes nothing: the 90-day reap runs on its own schedule", async () => {
    const oldRound = randomUUID();
    await migrator`
      INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, created_at)
      VALUES (${benchRun}, ${oldRound}, ${benchWs}, 1, 'note', 'stale', now(), now() - interval '91 days')`;
    await fastify.inject({ method: "GET", url: "/admin/moe/bench/runs" });
    await new Promise((r) => setTimeout(r, 300));
    const [{ n }] = await migrator`
      SELECT count(*)::int AS n FROM moe_run_steps WHERE round_id = ${oldRound}`;
    expect(n).toBe(1);
  });

  it("returns a turn's steps with its rounds and done flag; 404 for an unknown run", async () => {
    const r1 = randomUUID();
    await seedTurn({ runId: otherRun, roundId: r1, workspaceId: otherWs, done: { ok: true } });
    const res = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/runs/${otherRun}/steps?roundId=${r1}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      steps: Array<Record<string, unknown>>;
      rounds: string[];
      done: boolean;
    };
    expect(body.done).toBe(true);
    expect(body.rounds).toEqual([r1]);
    expect(body.steps.map((s) => [s.seq, s.kind])).toEqual([
      [1, "gate"],
      [2, "model"],
      [3, "done"],
    ]);
    expect(body.steps[1]).toMatchObject({
      parentSeq: null,
      label: "research",
      usd: 0.01,
      ms: 900,
      output: { finish: "stop" },
    });
    expect(typeof body.steps[1]!.startedAt).toBe("string");

    // No roundId: the run's newest turn. `after` skips what the client has.
    const after = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/runs/${otherRun}/steps?after=2`,
    });
    expect((after.json() as { steps: unknown[] }).steps).toHaveLength(1);

    const missing = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/runs/${randomUUID()}/steps`,
    });
    expect(missing.statusCode).toBe(404);
    const wrongRound = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/runs/${otherRun}/steps?roundId=${randomUUID()}`,
    });
    expect(wrongRound.statusCode).toBe(404);
  });

  it("keeps records written outside a turn out of the runs list and the rounds, and links them to their turn", async () => {
    const chat = id(20);
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${chat}, ${benchWs}, ${adminId}, 'linked')
      ON CONFLICT (id) DO NOTHING`;
    const turn = randomUUID();
    const offerId = randomUUID();
    const jobId = randomUUID();
    const post = randomUUID();
    const stray = randomUUID();
    await seedTurn({ runId: chat, roundId: turn, workspaceId: benchWs, done: { ok: true } });
    const made = {
      offered: true,
      offerId,
      toolResult: "Offered.",
      decision: { guard: "asksForFile", verdict: "pass" },
    };
    await migrator`
      INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, output)
      VALUES (${chat}, ${turn}, ${benchWs}, 9, 'file', 'make_file', now(), ${JSON.stringify(made)}::jsonb)`;
    await seedRecord({
      runId: chat,
      recordId: post,
      workspaceId: benchWs,
      header: { scope: "post", jobId: null, parentJobId: null, forRoundId: turn, messageId: "m1" },
      rows: [
        [
          "model",
          "voice.suggest",
          { prompt: { messages: [{ role: "user", content: "digest" }] } },
          { finish: "stop", reply: { text: '{"next":["a","b"]}', finish: "stop" } },
        ],
        ["note", "next questions", null, { toolResult: ["a", "b"] }],
      ],
    });
    await seedRecord({
      runId: chat,
      recordId: jobId,
      workspaceId: benchWs,
      header: { scope: "job", jobId, parentJobId: offerId, forRoundId: null, messageId: null },
      rows: [["file", "job.start", { offerId }, { answers: { slides: "4" } }]],
    });
    await seedRecord({
      runId: chat,
      recordId: stray,
      workspaceId: benchWs,
      header: {
        scope: "post",
        jobId: null,
        parentJobId: null,
        forRoundId: randomUUID(),
        messageId: null,
      },
      rows: [],
    });

    const list = (
      await fastify.inject({ method: "GET", url: "/admin/moe/bench/runs?limit=200" })
    ).json() as { runs: Array<{ runId: string; roundId: string }> };
    expect(list.runs.filter((r) => r.runId === chat).map((r) => r.roundId)).toEqual([turn]);

    const steps = (
      await fastify.inject({
        method: "GET",
        url: `/admin/moe/bench/runs/${chat}/steps?roundId=${turn}`,
      })
    ).json() as {
      rounds: string[];
      scope: string;
      linked: Array<{ recordId: string; scope: string }>;
      steps: Array<Record<string, unknown>>;
    };
    expect(steps.rounds).toEqual([turn]);
    expect(steps.scope).toBe("turn");
    expect(steps.linked.map((l) => l.recordId).sort()).toEqual([jobId, post].sort());
    const fileRow = steps.steps.find((x) => x.label === "make_file")!;
    // The poll leaves the tool result out and says its size; the one-row read serves it.
    expect(fileRow.toolResult).toBeUndefined();
    expect(fileRow.bodies).toEqual({ toolResult: Buffer.byteLength('"Offered."') });
    expect(fileRow.decision).toEqual({ guard: "asksForFile", verdict: "pass" });
    expect(fileRow.output).toEqual({ offered: true, offerId });
    const one = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/runs/${chat}/steps/9?roundId=${turn}`,
    });
    expect(one.statusCode).toBe(200);
    expect((one.json() as { step: Record<string, unknown> }).step).toMatchObject({
      seq: 9,
      toolResult: "Offered.",
      node: "tool.make_file",
    });
    // `after` serves only the rows past it.
    const later = (
      await fastify.inject({
        method: "GET",
        url: `/admin/moe/bench/runs/${chat}/steps?roundId=${turn}&after=3`,
      })
    ).json() as { steps: Array<{ seq: number }> };
    expect(later.steps.map((x) => x.seq)).toEqual([9]);

    // A non-turn record is read by its roundId, with its scope and its lifted prompt and reply.
    const postSteps = (
      await fastify.inject({
        method: "GET",
        url: `/admin/moe/bench/runs/${chat}/steps?roundId=${post}`,
      })
    ).json() as { scope: string; linked: unknown[]; steps: Array<Record<string, unknown>> };
    expect(postSteps.scope).toBe("post");
    expect(postSteps.linked).toEqual([]);
    expect(postSteps.steps.map((x) => x.node)).toEqual([
      "chat.next_questions",
      "chat.next_questions",
      "chat.next_questions",
    ]);
    expect(postSteps.steps[1]).toMatchObject({ output: { finish: "stop" } });
    expect(postSteps.steps[1]!.prompt).toBeUndefined();
    expect(postSteps.steps[1]!.bodies).toMatchObject({
      prompt: expect.any(Number),
      reply: expect.any(Number),
    });
    const whole = (
      await fastify.inject({
        method: "GET",
        url: `/admin/moe/bench/runs/${chat}/steps/2?roundId=${post}`,
      })
    ).json() as { step: Record<string, unknown> };
    expect(whole.step).toMatchObject({
      prompt: { messages: [{ role: "user", content: "digest" }] },
      reply: { text: '{"next":["a","b"]}', finish: "stop" },
      node: "chat.next_questions",
      scope: "post",
    });

    // The chat's whole record.
    const chatRes = await fastify.inject({ method: "GET", url: `/admin/moe/bench/chats/${chat}` });
    expect(chatRes.statusCode).toBe(200);
    const body = chatRes.json() as {
      title: string;
      turns: Array<{ roundId: string }>;
      records: Array<{ recordId: string; scope: string }>;
      jobs: unknown[];
      active: { roundId: string | null; jobIds: string[] };
    };
    expect(body.title).toBe("linked");
    expect(body.turns.map((t) => t.roundId)).toEqual([turn]);
    expect(body.records.map((r) => r.scope).sort()).toEqual(["job", "post", "post"]);
    expect(body.jobs).toEqual([]);
    expect(body.active).toEqual({ roundId: null, jobIds: [] });
    // Not asked for: no extras.
    expect("steps" in body).toBe(false);
    expect("job" in body).toBe(false);

    // The bench's one poll: the chat read also carries a round's steps (with `after`) and a job's read.
    const polled = (
      await fastify.inject({
        method: "GET",
        url: `/admin/moe/bench/chats/${chat}?steps=${turn}&after=3&job=${jobId}`,
      })
    ).json() as {
      turns: Array<{ roundId: string }>;
      steps: { rounds: string[]; steps: Array<{ seq: number }>; linked: unknown[] } | null;
      job: { jobId: string; records: Array<{ recordId: string }> } | null;
    };
    expect(polled.turns.map((t) => t.roundId)).toEqual([turn]);
    expect(polled.steps?.rounds).toEqual([turn]);
    expect(polled.steps?.steps.map((x) => x.seq)).toEqual([9]);
    expect(polled.steps?.linked).toHaveLength(2);
    // This job has no file_jobs row: its own route 404s, so the extra is null (a job with rows: the lineage test).
    expect(polled.job).toBeNull();
    // A round with no rows yet, and a job with nothing recorded: null, as their own routes' 404.
    const empty = (
      await fastify.inject({
        method: "GET",
        url: `/admin/moe/bench/chats/${chat}?steps=${randomUUID()}&job=${randomUUID()}`,
      })
    ).json() as { steps: unknown; job: unknown };
    expect(empty.steps).toBeNull();
    expect(empty.job).toBeNull();
    const bad = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/chats/${chat}?steps=not-a-round`,
    });
    expect(bad.statusCode).toBe(400);
    const missing = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/chats/${randomUUID()}`,
    });
    expect(missing.statusCode).toBe(404);

    await migrator`DELETE FROM moe_runs WHERE id = ${chat}`;
  });

  it("serves a file job's lineage and every record about it, and a filing's by its id", async () => {
    const chat = id(21);
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${chat}, ${benchWs}, ${adminId}, 'jobs')
      ON CONFLICT (id) DO NOTHING`;
    const offerId = randomUUID();
    const jobId = randomUUID();
    const retryOffer = randomUUID();
    await migrator`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, detail)
      VALUES (${offerId}, 'offer', ${benchWs}, ${adminId}, ${chat}, 'pptx', 'started',
              ${JSON.stringify({ jobId })}::jsonb)`;
    await migrator`
      INSERT INTO file_jobs
        (id, kind, offer_id, workspace_id, user_id, thread_id, format, status, detail, heartbeat_at)
      VALUES (${jobId}, 'job', ${offerId}, ${benchWs}, ${adminId}, ${chat}, 'pptx', 'failed',
              ${JSON.stringify({ endedNote: "interrupted" })}::jsonb, now())`;
    await seedRecord({
      runId: chat,
      recordId: jobId,
      workspaceId: benchWs,
      header: {
        scope: "job",
        jobId,
        parentJobId: offerId,
        forRoundId: null,
        messageId: null,
        instance: "rev-a",
      },
      rows: [
        ["file", "job.start", { offerId }, { answers: { slides: "4" } }],
        [
          "model",
          "slides plan",
          { prompt: { messages: [{ role: "system", content: "plan" }] } },
          { finish: "stop", reply: { text: "{}", finish: "stop" } },
        ],
      ],
    });
    await seedRecord({
      runId: chat,
      recordId: randomUUID(),
      workspaceId: benchWs,
      header: {
        scope: "job.event",
        jobId,
        parentJobId: offerId,
        forRoundId: null,
        messageId: null,
        instance: "rev-b",
      },
      rows: [
        [
          "file",
          "job.stale",
          null,
          { changed: true, decision: { guard: "staleHeartbeat", verdict: "failed_job" } },
        ],
      ],
    });
    await seedRecord({
      runId: chat,
      recordId: randomUUID(),
      workspaceId: benchWs,
      header: {
        scope: "offer",
        jobId: retryOffer,
        parentJobId: jobId,
        parentInferred: true,
        forRoundId: null,
        messageId: null,
      },
      rows: [
        [
          "file",
          "offer.made",
          { toolArgs: { format: "pptx" } },
          { toolResult: { offerId: retryOffer } },
        ],
      ],
    });

    const res = await fastify.inject({ method: "GET", url: `/admin/moe/bench/jobs/${jobId}` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      chatId: string;
      rows: Array<{ id: string; kind: string; status: string }>;
      records: Array<{
        scope: string;
        instance: string | null;
        trace: Array<Record<string, unknown>>;
      }>;
      lineage: { parentJobId: string | null; parentInferred: boolean; children: string[] };
    };
    expect(body.chatId).toBe(chat);
    expect(body.rows.map((r) => [r.kind, r.status])).toEqual([
      ["offer", "started"],
      ["job", "failed"],
    ]);
    expect(body.records.map((r) => r.scope)).toEqual(["job", "job.event", "offer"]);
    expect(body.records[1]!.instance).toBe("rev-b");
    expect(body.records[1]!.trace[1]).toMatchObject({
      label: "job.stale",
      node: "job.runner",
      decision: { guard: "staleHeartbeat", verdict: "failed_job" },
      jobId,
    });
    expect(body.records[0]!.trace[2]).toMatchObject({ node: "job.pptx" });
    expect(body.records[0]!.trace[2]!.reply).toBeUndefined();
    // Per record `after`: only the rows the client lacks.
    const since = (
      await fastify.inject({
        method: "GET",
        url: `/admin/moe/bench/jobs/${jobId}?after=${jobId}:2`,
      })
    ).json() as { records: Array<{ recordId: string; trace: Array<{ seq: number }> }> };
    expect(since.records.find((r) => r.recordId === jobId)!.trace.map((x) => x.seq)).toEqual([3]);
    // The same read as the chat read's extra (the bench's one poll), `jobAfter` as the job route's `after`.
    const viaChat = (
      await fastify.inject({
        method: "GET",
        url: `/admin/moe/bench/chats/${chat}?job=${jobId}&jobAfter=${jobId}:2`,
      })
    ).json() as {
      jobs: unknown[];
      job: { jobId: string; records: Array<{ recordId: string; trace: Array<{ seq: number }> }> };
    };
    expect(viaChat.jobs).toHaveLength(2);
    expect(viaChat.job.jobId).toBe(jobId);
    expect(viaChat.job.records.find((r) => r.recordId === jobId)!.trace.map((x) => x.seq)).toEqual([
      3,
    ]);
    expect(body.lineage).toEqual({
      parentJobId: offerId,
      parentInferred: false,
      children: [retryOffer],
    });

    // The retry offer: its parent is the failed job, inferred.
    await migrator`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, detail)
      VALUES (${retryOffer}, 'offer', ${benchWs}, ${adminId}, ${chat}, 'pptx', 'open', '{}'::jsonb)`;
    const retry = (
      await fastify.inject({ method: "GET", url: `/admin/moe/bench/jobs/${retryOffer}` })
    ).json() as { lineage: { parentJobId: string | null; parentInferred: boolean } };
    expect(retry.lineage).toEqual({ parentJobId: jobId, parentInferred: true, children: [] });

    // A filing, by its id.
    const filingId = `fil-${chat}-0a1b2c3d`;
    await seedRecord({
      runId: chat,
      recordId: randomUUID(),
      workspaceId: benchWs,
      header: {
        scope: "filing",
        jobId: filingId,
        parentJobId: null,
        forRoundId: null,
        messageId: null,
      },
      rows: [
        ["report", "filing.start", null, { answers: [] }],
        ["model", "filing.plan", null, null],
      ],
    });
    const filing = (
      await fastify.inject({ method: "GET", url: `/admin/moe/bench/jobs/${filingId}` })
    ).json() as {
      rows: unknown[];
      records: Array<{ scope: string; trace: Array<{ node: string | null }> }>;
    };
    expect(filing.rows).toEqual([]);
    expect(filing.records.map((r) => r.scope)).toEqual(["filing"]);
    expect(filing.records[0]!.trace.map((s) => s.node)).toEqual([
      "filing.apply",
      "filing.planner",
      "filing.planner",
    ]);

    const unknown = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/jobs/${randomUUID()}`,
    });
    expect(unknown.statusCode).toBe(404);
    const bad = await fastify.inject({ method: "GET", url: "/admin/moe/bench/jobs/nope" });
    expect(bad.statusCode).toBe(400);
    await migrator`DELETE FROM moe_runs WHERE id = ${chat}`;
  });

  it("serves a filing's parts, before and after, from its record's parts row; 404 without one", async () => {
    const chat = id(31);
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${chat}, ${benchWs}, ${adminId}, 'filed')
      ON CONFLICT (id) DO NOTHING`;
    const filingId = `fil-${chat}-1a2b3c4d`;
    const recordId = randomUUID();
    const turnRound = randomUUID();
    const parts = { documentId: randomUUID(), added: ["s3"], changed: [], removed: [], blocks: 4 };
    const snapshot = {
      documentId: parts.documentId,
      parts: [
        {
          sid: "s3",
          number: "3",
          title: "Shortlist",
          change: "added",
          before: null,
          after: "## Shortlist\n\nThree hospitals.",
        },
      ],
    };
    await seedRecord({
      runId: chat,
      recordId,
      workspaceId: benchWs,
      header: {
        scope: "filing",
        jobId: filingId,
        parentJobId: null,
        forRoundId: turnRound,
        messageId: null,
      },
      rows: [
        ["report", "filing.start", null, { answers: [] }],
        ["report", "filing.result", null, { entries: [] }],
        ["report", "filing.parts", null, { parts, toolResult: snapshot }],
      ],
    });
    const res = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/filings/${filingId}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      filingId,
      chatId: chat,
      recordId,
      forRoundId: turnRound,
      parts,
      snapshot,
    });
    // The polled job read carries the part ids for the highlights, never the snapshot body.
    const polled = (
      await fastify.inject({ method: "GET", url: `/admin/moe/bench/jobs/${filingId}` })
    ).json() as { records: Array<{ trace: Array<Record<string, unknown>> }> };
    const row = polled.records[0]!.trace.find((t) => t.label === "filing.parts")!;
    expect(row).toMatchObject({ node: "filing.apply", output: { parts } });
    expect(row.toolResult).toBeUndefined();
    expect((row.bodies as { toolResult?: number }).toolResult).toBeGreaterThan(0);

    // A filing whose record has no parts row (nothing written), and one with no record: 404.
    const bare = `fil-${chat}-5e6f7a8b`;
    await seedRecord({
      runId: chat,
      recordId: randomUUID(),
      workspaceId: benchWs,
      header: {
        scope: "filing",
        jobId: bare,
        parentJobId: null,
        forRoundId: null,
        messageId: null,
      },
      rows: [["report", "filing.result", null, { entries: [] }]],
    });
    const get = (u: string) => fastify.inject({ method: "GET", url: u });
    expect((await get(`/admin/moe/bench/filings/${bare}`)).statusCode).toBe(404);
    expect((await get(`/admin/moe/bench/filings/fil-${chat}-99999999`)).statusCode).toBe(404);
    expect((await get("/admin/moe/bench/filings/nope")).statusCode).toBe(400);

    // On the live-named service, a filing in a chat outside a bench workspace is not served.
    const live = Fastify({ logger: false });
    live.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    live.decorate("authenticate", authAs(adminId, "admin-bb02@rls.test"));
    await live.register(adminMoeBenchRoutes, { env: { K_SERVICE: "blitz-v3-api-staging" } });
    const userFiling = `fil-${otherRun}-1a2b3c4d`;
    await seedRecord({
      runId: otherRun,
      recordId: randomUUID(),
      workspaceId: otherWs,
      header: {
        scope: "filing",
        jobId: userFiling,
        parentJobId: null,
        forRoundId: null,
        messageId: null,
      },
      rows: [["report", "filing.parts", null, { parts, toolResult: snapshot }]],
    });
    expect(
      (await live.inject({ method: "GET", url: `/admin/moe/bench/filings/${userFiling}` }))
        .statusCode
    ).toBe(404);
    expect(
      (await live.inject({ method: "GET", url: `/admin/moe/bench/filings/${filingId}` })).statusCode
    ).toBe(200);
    await live.close();
    await migrator`DELETE FROM moe_run_steps WHERE run_id = ${chat}`;
    await migrator`DELETE FROM moe_run_steps WHERE run_id = ${otherRun} AND label IN ('record', 'filing.parts')`;
    await migrator`DELETE FROM moe_runs WHERE id = ${chat}`;
  });

  describe("thumbnails", () => {
    const chat = id(32);
    const userChat = id(33);
    const docId = randomUUID();
    const userDocId = randomUUID();
    const storagePath = `workspaces/${benchWs}/123-deck.pptx`;
    const offerId = randomUUID();
    const jobId = randomUUID();
    const xlsxJob = randomUUID();
    const runningJob = randomUUID();
    const userJob = randomUUID();
    /** A pptx as the counter reads it: one part per slide. */
    const deck = (n: number) =>
      Buffer.from(
        zipSync(
          Object.fromEntries(
            Array.from({ length: n }, (_, i) => [
              `ppt/slides/slide${i + 1}.xml`,
              strToU8("<p:sld/>"),
            ])
          )
        )
      );

    type Fake = {
      files: Map<string, Buffer>;
      renders: number;
      rendererOn: boolean;
      fail: "throw" | "busy" | null;
      deleted: string[];
      gate: Promise<void> | null;
    };
    const fake: Fake = {
      files: new Map(),
      renders: 0,
      rendererOn: false,
      fail: null,
      deleted: [],
      gate: null,
    };
    let app: FastifyInstance;
    const get = (j: string, on: FastifyInstance = app) =>
      on.inject({ method: "GET", url: `/admin/moe/bench/jobs/${j}/thumbnails` });
    const thumbs = {
      canRender: () => fake.rendererOn,
      render: async (_ws: string, bytes: Buffer, size: { width: number; height: number }) => {
        fake.renders++;
        if (fake.gate) await fake.gate;
        if (fake.fail === "throw") throw new Error("DS down");
        if (fake.fail === "busy") throw new RenderBusyError();
        expect(size).toEqual({ width: 320, height: 180 });
        return Array.from({ length: slideCountOf(bytes) }, (_, i) => ({
          n: i + 1,
          png: Buffer.from(`png${i + 1}`),
        }));
      },
      getFile: async (p: string) => fake.files.get(p) ?? null,
      putFile: async (p: string, b: Buffer) => {
        fake.files.set(p, b);
      },
      deletePrefix: async (prefix: string) => {
        fake.deleted.push(prefix);
        for (const k of [...fake.files.keys()]) if (k.startsWith(prefix)) fake.files.delete(k);
      },
      maxSlides: 5,
    };
    const slideCountOf = (bytes: Buffer) => slideCount(bytes) ?? 0;
    const cacheKeys = () => [...fake.files.keys()].filter((k) => k.includes(".thumbs/")).sort();

    beforeAll(async () => {
      await migrator`
        INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${otherWs}, 'Client notes', ${adminId}, ${orgId})
        ON CONFLICT (id) DO NOTHING`;
      await migrator`
        INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
          (${chat}, ${benchWs}, ${adminId}, 'deck'),
          (${userChat}, ${otherWs}, ${adminId}, 'client deck')
        ON CONFLICT (id) DO NOTHING`;
      await migrator`
        INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path) VALUES
          (${docId}, ${benchWs}, 'deck.pptx', 'pptx', 'application/vnd.ms-powerpoint', 3, ${storagePath}),
          (${userDocId}, ${otherWs}, 'client.pptx', 'pptx', 'application/vnd.ms-powerpoint', 3,
           ${`workspaces/${otherWs}/1-client.pptx`})`;
      await migrator`
        INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, detail)
        VALUES (${offerId}, 'offer', ${benchWs}, ${adminId}, ${chat}, 'pptx', 'started', '{}'::jsonb)`;
      await migrator`
        INSERT INTO file_jobs
          (id, kind, offer_id, workspace_id, user_id, thread_id, format, status, detail, result_document_id)
        VALUES
          (${jobId}, 'job', ${offerId}, ${benchWs}, ${adminId}, ${chat}, 'pptx', 'done',
           ${JSON.stringify({ previewPath: "x/preview.json" })}::jsonb, ${docId}),
          (${xlsxJob}, 'job', ${offerId}, ${benchWs}, ${adminId}, ${chat}, 'xlsx', 'done', '{}'::jsonb, NULL),
          (${runningJob}, 'job', ${offerId}, ${benchWs}, ${adminId}, ${chat}, 'pptx', 'running', '{}'::jsonb, NULL),
          (${userJob}, 'job', ${offerId}, ${otherWs}, ${adminId}, ${userChat}, 'pptx', 'done', '{}'::jsonb, ${userDocId})`;
      fake.files.set(storagePath, deck(2));
      app = Fastify({ logger: false });
      app.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
      app.decorate("authenticate", authAs(adminId, "admin-bb02@rls.test"));
      await app.register(adminMoeBenchRoutes, { thumbnails: thumbs });
    });

    afterAll(async () => {
      await app.close();
      await migrator`DELETE FROM file_jobs WHERE thread_id IN (${chat}, ${userChat})`;
      await migrator`DELETE FROM documents WHERE id IN (${docId}, ${userDocId})`;
      await migrator`DELETE FROM moe_runs WHERE id IN (${chat}, ${userChat})`;
    });

    it("says why there are none: no renderer, not slides, no file", async () => {
      const off = await get(jobId);
      expect(off.statusCode).toBe(200);
      expect(off.json()).toMatchObject({
        jobId,
        documentId: docId,
        fileName: "deck.pptx",
        available: false,
        reason: "no_renderer",
        message: expect.stringMatching(/^Preview unavailable/),
        slides: [],
        layoutPreview: true,
      });
      expect((await get(xlsxJob)).json()).toMatchObject({ available: false, reason: "not_pptx" });
      expect((await get(runningJob)).json()).toMatchObject({ available: false, reason: "no_file" });
      expect((await get(offerId)).statusCode).toBe(404);
      expect((await get(randomUUID())).statusCode).toBe(404);
      expect(fake.renders).toBe(0);
    });

    it("a failed render answers render_failed and caches nothing; a busy renderer answers busy", async () => {
      fake.rendererOn = true;
      fake.fail = "throw";
      expect((await get(jobId)).json()).toMatchObject({
        available: false,
        reason: "render_failed",
      });
      fake.fail = "busy";
      expect((await get(jobId)).json()).toMatchObject({ available: false, reason: "busy" });
      expect(cacheKeys()).toEqual([]);
      fake.fail = null;
      fake.renders = 0;
    });

    it("draws once for concurrent asks, caches beside the file, notes it on the job, and serves the cache", async () => {
      let open!: () => void;
      fake.gate = new Promise<void>((r) => (open = r));
      const both = Promise.all([get(jobId), get(jobId)]);
      await new Promise((r) => setTimeout(r, 50));
      open();
      const [a, b] = await both;
      fake.gate = null;
      expect(fake.renders).toBe(1);
      expect(a.json()).toEqual(b.json());
      const drawn = a.json();
      expect(drawn).toMatchObject({ available: true, cached: false, width: 320, height: 180 });
      expect(drawn.slides).toEqual([
        { n: 1, png: `data:image/png;base64,${Buffer.from("png1").toString("base64")}` },
        { n: 2, png: `data:image/png;base64,${Buffer.from("png2").toString("base64")}` },
      ]);
      expect(cacheKeys()).toEqual(
        [
          `${storagePath}.thumbs/1.png`,
          `${storagePath}.thumbs/2.png`,
          `${storagePath}.thumbs/index.json`,
        ].sort()
      );
      const [job] = await migrator`SELECT detail FROM file_jobs WHERE id = ${jobId}`;
      expect(job!.detail).toMatchObject({
        previewPath: "x/preview.json",
        benchThumbs: { dir: `${storagePath}.thumbs/`, at: expect.any(String) },
      });
      // From the cache: no second render, even with the renderer gone.
      fake.rendererOn = false;
      const again = (await get(jobId)).json();
      expect(again).toMatchObject({ available: true, cached: true });
      expect(again.slides).toEqual(drawn.slides);
      expect(fake.renders).toBe(1);
    });

    it("a changed file is drawn again, the stale pictures removed first; a deck over the cap is not drawn", async () => {
      fake.rendererOn = true;
      fake.files.set(storagePath, deck(1));
      await migrator`UPDATE documents SET version = 2, size_bytes = 4, updated_at = now() WHERE id = ${docId}`;
      const redrawn = (await get(jobId)).json();
      expect(redrawn).toMatchObject({ available: true, cached: false });
      expect(redrawn.slides).toHaveLength(1);
      expect(fake.deleted).toEqual([`${storagePath}.thumbs/`]);
      expect(cacheKeys()).toEqual(
        [`${storagePath}.thumbs/1.png`, `${storagePath}.thumbs/index.json`].sort()
      );
      expect(fake.renders).toBe(2);

      fake.files.set(storagePath, deck(6));
      await migrator`UPDATE documents SET version = 3, updated_at = now() WHERE id = ${docId}`;
      expect((await get(jobId)).json()).toMatchObject({
        available: false,
        reason: "too_many_slides",
      });
      expect(fake.renders).toBe(2);
    });

    it("a deleted deck is neither drawn nor served from its cache", async () => {
      await migrator`UPDATE documents SET deleted_at = now() WHERE id = ${docId}`;
      expect((await get(jobId)).json()).toMatchObject({ available: false, reason: "deleted" });
      await migrator`UPDATE documents SET deleted_at = NULL WHERE id = ${docId}`;
    });

    it("on the live-named service serves only a bench chat's job", async () => {
      const live = Fastify({ logger: false });
      live.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
      live.decorate("authenticate", authAs(adminId, "admin-bb02@rls.test"));
      await live.register(adminMoeBenchRoutes, {
        env: { K_SERVICE: "blitz-v3-api-staging" },
        thumbnails: thumbs,
      });
      expect((await get(userJob, live)).statusCode).toBe(404);
      expect((await get(jobId, live)).statusCode).toBe(200);
      await live.close();
    });
  });

  describe("score-size renders", () => {
    const chatA = randomUUID();
    const chatB = randomUUID();
    const userChat = randomUUID();
    const docA = randomUUID();
    const docB = randomUUID();
    const docB2 = randomUUID();
    const userDoc = randomUUID();
    const offerA = randomUUID();
    const offerB = randomUUID();
    const offerUser = randomUUID();
    const jobA = randomUUID();
    const jobB = randomUUID();
    const jobB2 = randomUUID();
    const jobXlsx = randomUUID();
    const jobUser = randomUUID();
    const batch = randomUUID();
    const pathA = `workspaces/${benchWs}/201-a.pptx`;
    const pathB = `workspaces/${benchWs}/202-b.pptx`;
    const pathB2 = `workspaces/${benchWs}/203-b2.pptx`;
    const dirOf = (p: string) => `${p}.renders/1600x900/`;
    const deck = (n: number) =>
      Buffer.from(
        zipSync(
          Object.fromEntries(
            Array.from({ length: n }, (_, i) => [
              `ppt/slides/slide${i + 1}.xml`,
              strToU8("<p:sld/>"),
            ])
          )
        )
      );

    // The fake renderer and the fake store: the same seams as the thumbnails.
    const fake = {
      files: new Map<string, Buffer>(),
      sizes: [] as string[],
      rendererOn: true,
      busy: false,
      deleted: [] as string[],
    };
    const deps = {
      canRender: () => fake.rendererOn,
      render: async (_ws: string, bytes: Buffer, size: { width: number; height: number }) => {
        fake.sizes.push(`${size.width}x${size.height}`);
        if (fake.busy) throw new RenderBusyError();
        return Array.from({ length: slideCount(bytes) ?? 0 }, (_, i) => ({
          n: i + 1,
          png: Buffer.from(`${size.width}-png${i + 1}`),
        }));
      },
      getFile: async (p: string) => fake.files.get(p) ?? null,
      putFile: async (p: string, b: Buffer) => {
        fake.files.set(p, b);
      },
      deletePrefix: async (prefix: string) => {
        fake.deleted.push(prefix);
        for (const k of [...fake.files.keys()]) if (k.startsWith(prefix)) fake.files.delete(k);
      },
      maxSlides: 5,
    };
    const renderKeys = () => [...fake.files.keys()].filter((k) => k.includes(".renders/")).sort();
    const drawsAt = (size: string) => fake.sizes.filter((s) => s === size).length;

    let app: FastifyInstance;
    const meta = (j: string, on: FastifyInstance = app) =>
      on.inject({ method: "GET", url: `/admin/moe/bench/jobs/${j}/renders` });
    const png = (j: string, n: number | string, on: FastifyInstance = app) =>
      on.inject({ method: "GET", url: `/admin/moe/bench/jobs/${j}/renders/${n}.png` });
    const zip = (b: string, on: FastifyInstance = app) =>
      on.inject({ method: "GET", url: `/admin/moe/bench/batches/${b}/renders.zip` });
    const unzipped = (body: Buffer) => unzipSync(new Uint8Array(body));

    beforeAll(async () => {
      await migrator`
        INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${otherWs}, 'Client notes', ${adminId}, ${orgId})
        ON CONFLICT (id) DO NOTHING`;
      await migrator`
        INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
          (${chatA}, ${benchWs}, ${adminId}, 'deck a'),
          (${chatB}, ${benchWs}, ${adminId}, 'deck b'),
          (${userChat}, ${otherWs}, ${adminId}, 'client deck')`;
      await migrator`
        INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path) VALUES
          (${docA}, ${benchWs}, 'a.pptx', 'pptx', 'application/vnd.ms-powerpoint', 3, ${pathA}),
          (${docB}, ${benchWs}, 'b.pptx', 'pptx', 'application/vnd.ms-powerpoint', 3, ${pathB}),
          (${docB2}, ${benchWs}, 'b2.pptx', 'pptx', 'application/vnd.ms-powerpoint', 3, ${pathB2}),
          (${userDoc}, ${otherWs}, 'client.pptx', 'pptx', 'application/vnd.ms-powerpoint', 3,
           ${`workspaces/${otherWs}/204-client.pptx`})`;
      await migrator`
        INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, detail) VALUES
          (${offerA}, 'offer', ${benchWs}, ${adminId}, ${chatA}, 'pptx', 'started', '{}'::jsonb),
          (${offerB}, 'offer', ${benchWs}, ${adminId}, ${chatB}, 'pptx', 'started', '{}'::jsonb),
          (${offerUser}, 'offer', ${otherWs}, ${adminId}, ${userChat}, 'pptx', 'started', '{}'::jsonb)`;
      // Created in this order: B's two decks keep a stable order in the zip.
      await migrator`
        INSERT INTO file_jobs
          (id, kind, offer_id, workspace_id, user_id, thread_id, format, status, detail, result_document_id, created_at)
        VALUES
          (${jobA}, 'job', ${offerA}, ${benchWs}, ${adminId}, ${chatA}, 'pptx', 'done', '{}'::jsonb, ${docA}, now() - interval '5 minutes'),
          (${jobB}, 'job', ${offerB}, ${benchWs}, ${adminId}, ${chatB}, 'pptx', 'done', '{}'::jsonb, ${docB}, now() - interval '4 minutes'),
          (${jobB2}, 'job', ${offerB}, ${benchWs}, ${adminId}, ${chatB}, 'pptx', 'done', '{}'::jsonb, ${docB2}, now() - interval '3 minutes'),
          (${jobXlsx}, 'job', ${offerA}, ${benchWs}, ${adminId}, ${chatA}, 'xlsx', 'done', '{}'::jsonb, NULL, now()),
          (${jobUser}, 'job', ${offerUser}, ${otherWs}, ${adminId}, ${userChat}, 'pptx', 'done', '{}'::jsonb, ${userDoc}, now())`;
      // The graded batch: case "alpha" in chat A (two turns), case "beta" in chat B.
      await migrator`
        INSERT INTO moe_bench_results
          (batch_id, set_id, set_version, case_id, turn_index, run_id, round_id, workspace_id, passed, created_at)
        VALUES
          (${batch}, 'decks', 3, 'alpha', 0, ${chatA}, ${randomUUID()}, ${benchWs}, true, '2026-11-01T10:00:00Z'),
          (${batch}, 'decks', 3, 'alpha', 1, ${chatA}, ${randomUUID()}, ${benchWs}, true, '2026-11-01T10:05:00Z'),
          (${batch}, 'decks', 3, 'beta', 0, ${chatB}, ${randomUUID()}, ${benchWs}, false, '2026-11-01T10:10:00Z')`;
      fake.files.set(pathA, deck(2));
      fake.files.set(pathB, deck(1));
      fake.files.set(pathB2, deck(3));
      app = Fastify({ logger: false });
      app.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
      app.decorate("authenticate", authAs(adminId, "admin-bb02@rls.test"));
      await app.register(adminMoeBenchRoutes, { thumbnails: deps });
    });

    afterAll(async () => {
      await app.close();
      await migrator`DELETE FROM moe_bench_results WHERE batch_id = ${batch}`;
      await migrator`DELETE FROM file_jobs WHERE thread_id IN (${chatA}, ${chatB}, ${userChat})`;
      await migrator`DELETE FROM documents WHERE id IN (${docA}, ${docB}, ${docB2}, ${userDoc})`;
      await migrator`DELETE FROM moe_runs WHERE id IN (${chatA}, ${chatB}, ${userChat})`;
    });

    it("says why there are none (no renderer, not slides, an offer), as a 200 or a 404, never drawing", async () => {
      fake.rendererOn = false;
      expect((await meta(jobA)).json()).toMatchObject({
        jobId: jobA,
        available: false,
        reason: "no_renderer",
        count: 0,
        width: 1600,
        height: 900,
      });
      expect((await meta(jobXlsx)).json()).toMatchObject({ available: false, reason: "not_pptx" });
      expect((await meta(offerA)).statusCode).toBe(404);
      expect((await meta(randomUUID())).statusCode).toBe(404);
      expect((await png(jobA, 1)).statusCode).toBe(404);
      expect(fake.sizes).toEqual([]);
      fake.rendererOn = true;
    });

    it("a cache miss draws at 1600x900 beside the file and notes it on the job; the next ask is a cache hit", async () => {
      const first = await meta(jobA);
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({
        available: true,
        cached: false,
        count: 2,
        width: 1600,
        height: 900,
        documentId: docA,
        version: 1,
      });
      // The body names no pictures.
      expect(JSON.stringify(first.json())).not.toContain("data:image");
      expect(fake.sizes).toEqual(["1600x900"]);
      expect(renderKeys()).toEqual(
        [`${dirOf(pathA)}1.png`, `${dirOf(pathA)}2.png`, `${dirOf(pathA)}index.json`].sort()
      );
      const [job] = await migrator`SELECT detail FROM file_jobs WHERE id = ${jobA}`;
      expect(job!.detail).toMatchObject({
        benchRenders: { dir: dirOf(pathA), at: expect.any(String) },
      });
      expect(job!.detail).not.toHaveProperty("benchThumbs");
      // Nothing was written in the thumbnail folder.
      expect([...fake.files.keys()].filter((k) => k.includes(".thumbs/"))).toEqual([]);

      // From the cache: no second render, even with the renderer gone.
      fake.rendererOn = false;
      const again = await meta(jobA);
      expect(again.json()).toMatchObject({ available: true, cached: true, count: 2 });
      fake.rendererOn = true;
      expect(fake.sizes).toEqual(["1600x900"]);
    });

    it("serves one picture; a number past the end is a 404", async () => {
      const one = await png(jobA, 2);
      expect(one.statusCode).toBe(200);
      expect(one.headers["content-type"]).toBe("image/png");
      expect(one.rawPayload.toString()).toBe("1600-png2");
      const past = await png(jobA, 3);
      expect(past.statusCode).toBe(404);
      expect(past.json()).toMatchObject({ error: "render_not_found" });
      expect((await png(jobA, 0)).statusCode).toBe(400);
      expect((await png(randomUUID(), 1)).statusCode).toBe(404);
    });

    it("the two sizes live apart: drawing the thumbnails leaves the renders alone", async () => {
      const t = await app.inject({
        method: "GET",
        url: `/admin/moe/bench/jobs/${jobA}/thumbnails`,
      });
      expect(t.json()).toMatchObject({ available: true, cached: false, width: 320, height: 180 });
      expect(fake.sizes).toEqual(["1600x900", "320x180"]);
      expect(fake.files.has(`${pathA}.thumbs/index.json`)).toBe(true);
      expect(fake.files.has(`${dirOf(pathA)}index.json`)).toBe(true);
      expect(fake.deleted).toEqual([]);
      const [job] = await migrator`SELECT detail FROM file_jobs WHERE id = ${jobA}`;
      expect(job!.detail).toHaveProperty("benchThumbs");
      expect(job!.detail).toHaveProperty("benchRenders");
    });

    it("a changed file is drawn again, only the stale renders removed first", async () => {
      fake.files.set(pathA, deck(1));
      await migrator`UPDATE documents SET version = 2, size_bytes = 4, updated_at = now() WHERE id = ${docA}`;
      const redrawn = await meta(jobA);
      expect(redrawn.json()).toMatchObject({
        available: true,
        cached: false,
        count: 1,
        version: 2,
      });
      expect(fake.deleted).toEqual([dirOf(pathA)]);
      expect(renderKeys().filter((k) => k.startsWith(pathA))).toEqual(
        [`${dirOf(pathA)}1.png`, `${dirOf(pathA)}index.json`].sort()
      );
      // The thumbnails of the old version are not this route's to touch.
      expect(fake.files.has(`${pathA}.thumbs/index.json`)).toBe(true);
      // Back to two slides, version 3, for the zip below.
      fake.files.set(pathA, deck(2));
      await migrator`UPDATE documents SET version = 3, updated_at = now() WHERE id = ${docA}`;
      expect((await meta(jobA)).json()).toMatchObject({ count: 2, version: 3, cached: false });
    });

    it("a deck over the cap is not drawn; a deleted file is neither drawn nor served", async () => {
      fake.files.set(pathB2, deck(6));
      const big = await meta(jobB2);
      expect(big.statusCode).toBe(200);
      expect(big.json()).toMatchObject({ available: false, reason: "too_many_slides" });
      fake.files.set(pathB2, deck(3));

      await migrator`UPDATE documents SET deleted_at = now() WHERE id = ${docA}`;
      expect((await meta(jobA)).json()).toMatchObject({ available: false, reason: "deleted" });
      expect((await png(jobA, 1)).statusCode).toBe(404);
      await migrator`UPDATE documents SET deleted_at = NULL WHERE id = ${docA}`;
    });

    it("a busy renderer is a 503 with a retry hint, and caches nothing", async () => {
      fake.busy = true;
      const before = renderKeys();
      for (const res of [await meta(jobB), await png(jobB, 1)]) {
        expect(res.statusCode).toBe(503);
        expect(res.headers["retry-after"]).toBe("10");
        expect(res.json()).toMatchObject({ error: "renderer_busy", retryAfterSeconds: 10 });
      }
      expect(renderKeys()).toEqual(before);
      fake.busy = false;
    });

    it("the batch zip holds every done pptx job as <caseId>/<n>.png with a manifest; asking again is a cache hit", async () => {
      // jobA is cached already; B's two decks are drawn on the way.
      const drawnBefore = drawsAt("1600x900");
      const res = await zip(batch);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("application/zip");
      expect(res.headers["content-disposition"]).toContain(`renders-${batch}.zip`);
      const files = unzipped(res.rawPayload);
      // alpha made one deck (the xlsx job and the client's job are not in it); beta made two.
      expect(Object.keys(files).sort()).toEqual(
        [
          "alpha/1.png",
          "alpha/2.png",
          `beta--${jobB}/1.png`,
          `beta--${jobB2}/1.png`,
          `beta--${jobB2}/2.png`,
          `beta--${jobB2}/3.png`,
          "manifest.json",
        ].sort()
      );
      expect(Buffer.from(files["alpha/2.png"]!).toString()).toBe("1600-png2");
      const manifest = JSON.parse(Buffer.from(files["manifest.json"]!).toString("utf8"));
      expect(manifest).toMatchObject({
        batchId: batch,
        setId: "decks",
        setVersion: 3,
        width: 1600,
        height: 900,
        missing: [],
      });
      expect(manifest.decks).toEqual([
        {
          dir: "alpha",
          caseId: "alpha",
          jobId: jobA,
          documentId: docA,
          documentVersion: 3,
          slideCount: 2,
          // The newest grading of the case's turns.
          gradedAt: "2026-11-01T10:05:00.000Z",
        },
        {
          dir: `beta--${jobB}`,
          caseId: "beta",
          jobId: jobB,
          documentId: docB,
          documentVersion: 1,
          slideCount: 1,
          gradedAt: "2026-11-01T10:10:00.000Z",
        },
        {
          dir: `beta--${jobB2}`,
          caseId: "beta",
          jobId: jobB2,
          documentId: docB2,
          documentVersion: 1,
          slideCount: 3,
          gradedAt: "2026-11-01T10:10:00.000Z",
        },
      ]);
      // Only the two decks that had no pictures were drawn.
      expect(drawsAt("1600x900") - drawnBefore).toBe(2);

      fake.rendererOn = false;
      const again = await zip(batch);
      fake.rendererOn = true;
      expect(again.statusCode).toBe(200);
      expect(Object.keys(unzipped(again.rawPayload)).sort()).toEqual(Object.keys(files).sort());
      expect(drawsAt("1600x900") - drawnBefore).toBe(2);
    });

    it("the zip lists a deck it cannot draw as missing, and answers 503 when the renderer is busy", async () => {
      // A deleted file is listed, the rest still comes.
      await migrator`UPDATE documents SET deleted_at = now() WHERE id = ${docB2}`;
      const partial = await zip(batch);
      expect(partial.statusCode).toBe(200);
      const manifest = JSON.parse(
        Buffer.from(unzipped(partial.rawPayload)["manifest.json"]!).toString("utf8")
      );
      expect(manifest.missing).toEqual([{ caseId: "beta", jobId: jobB2, reason: "deleted" }]);
      expect(manifest.decks).toHaveLength(2);
      await migrator`UPDATE documents SET deleted_at = NULL WHERE id = ${docB2}`;

      // A stale deck needs a draw; the renderer is busy: no zip, a retry hint.
      await migrator`UPDATE documents SET version = 2, updated_at = now() WHERE id = ${docB}`;
      fake.busy = true;
      const busy = await zip(batch);
      expect(busy.statusCode).toBe(503);
      expect(busy.headers["retry-after"]).toBe("10");
      expect(busy.json()).toMatchObject({ error: "renderer_busy" });
      fake.busy = false;
      const done = await zip(batch);
      expect(done.statusCode).toBe(200);
      const redrawn = JSON.parse(
        Buffer.from(unzipped(done.rawPayload)["manifest.json"]!).toString("utf8")
      );
      expect(redrawn.decks.find((d: { jobId: string }) => d.jobId === jobB)).toMatchObject({
        documentVersion: 2,
      });
    });

    it("an unknown batch is a 404; on the live-named service a client chat's deck is never served", async () => {
      expect((await zip(randomUUID())).statusCode).toBe(404);
      expect(
        (await app.inject({ method: "GET", url: "/admin/moe/bench/batches/nope/renders.zip" }))
          .statusCode
      ).toBe(400);
      const live = Fastify({ logger: false });
      live.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
      live.decorate("authenticate", authAs(adminId, "admin-bb02@rls.test"));
      await live.register(adminMoeBenchRoutes, {
        env: { K_SERVICE: "blitz-v3-api-staging" },
        thumbnails: deps,
      });
      expect((await meta(jobUser, live)).statusCode).toBe(404);
      expect((await png(jobUser, 1, live)).statusCode).toBe(404);
      expect((await meta(jobA, live)).statusCode).toBe(200);
      await live.close();
    });
  });

  it("on the live-named service opens only bench chats in the chat, steps, job and one-row reads", async () => {
    const live = Fastify({ logger: false });
    live.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    live.decorate("authenticate", authAs(adminId, "admin-bb02@rls.test"));
    await live.register(adminMoeBenchRoutes, {
      waitMs: 60,
      pollMs: 10,
      env: { K_SERVICE: "blitz-v3-api-staging" },
    });
    const round = randomUUID();
    await seedTurn({ runId: otherRun, roundId: round, workspaceId: otherWs, done: { ok: true } });
    await seedTurn({ runId: benchRun, roundId: round, workspaceId: benchWs, done: { ok: true } });
    const get = (url: string) => live.inject({ method: "GET", url });
    expect((await get(`/admin/moe/bench/chats/${otherRun}`)).statusCode).toBe(404);
    expect((await get(`/admin/moe/bench/chats/${benchRun}`)).statusCode).toBe(200);
    // The steps read too (review of PR #915, finding 10): it had no bench check of its own.
    expect((await get(`/admin/moe/bench/runs/${otherRun}/steps?roundId=${round}`)).statusCode).toBe(
      404
    );
    expect((await get(`/admin/moe/bench/runs/${benchRun}/steps?roundId=${round}`)).statusCode).toBe(
      200
    );
    expect(
      (await get(`/admin/moe/bench/runs/${otherRun}/steps/1?roundId=${round}`)).statusCode
    ).toBe(404);
    expect(
      (await get(`/admin/moe/bench/runs/${benchRun}/steps/1?roundId=${round}`)).statusCode
    ).toBe(200);
    await live.close();
  });

  it("serves each step with the node that wrote it: by its label and its parent row; an old correction round's rows are unmapped", async () => {
    const round = randomUUID();
    // seq, parent_seq, kind, label
    const rows: Array<[number, number | null, string, string]> = [
      [1, null, "gate", "gate"],
      [2, null, "note", "round 1"],
      [3, 2, "search", "Searched the web · 2 results"],
      [4, null, "report", "put_in_report"],
      [5, 4, "check", "figure check"],
      [6, 4, "check", "doubt"], // the filing's doubt: its parent is the put_in_report row
      [7, 2, "check", "doubt"], // the turn's doubt: its parent is a round
      // A record from before 12 Nov: the correction round is retired, its own row unmapped, the research after it is
      // the research node's.
      [8, null, "correction", "correction round"],
      [9, null, "model", "research"],
      [10, null, "note", "round 1"],
      [11, null, "note", "something nobody claims"],
      [12, null, "done", "Done"],
    ];
    for (const [seq, parent, kind, label] of rows) {
      await migrator`
        INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, parent_seq, kind, label, started_at, ms, usd)
        VALUES (${otherRun}, ${round}, ${otherWs}, ${seq}, ${parent}, ${kind}, ${label}, now(), 0, 0)`;
    }
    const get = async (qs = "") => {
      const res = await fastify.inject({
        method: "GET",
        url: `/admin/moe/bench/runs/${otherRun}/steps?roundId=${round}${qs}`,
      });
      expect(res.statusCode).toBe(200);
      return (res.json() as { steps: Array<{ seq: number; node: string | null }> }).steps;
    };
    const nodes = Object.fromEntries((await get()).map((r) => [r.seq, r.node]));
    expect(nodes).toEqual({
      1: "turn.gate",
      2: "turn.research",
      3: "tool.search",
      4: "tool.put_in_report",
      5: "filing.figure_check",
      6: "filing.figure_check",
      7: "turn.check.doubts",
      8: null,
      9: "turn.research",
      10: "turn.research",
      11: null,
      12: "turn.done",
    });
    // The cursor only cuts what is served: a row whose parent sits below it still gets its node.
    const late = await get("&after=6");
    expect(late.map((r) => r.seq)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(late.find((r) => r.seq === 7)!.node).toBe("turn.check.doubts");
    expect(late.find((r) => r.seq === 11)!.node).toBeNull();
  });

  it("serves the registry to an admin: tables, environment and the model of every role per tier", async () => {
    vi.stubEnv("MOE_TRACE", "1");
    const res = await fastify.inject({ method: "GET", url: "/admin/moe/bench/registry" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ReturnType<typeof buildBenchRegistry>;
    expect(body.nodes).toHaveLength(MOE_NODES.length);
    expect(body.edges).toHaveLength(MOE_EDGES.length);
    expect(body.stages.map((s) => s.id)).toEqual(MOE_STAGES.map((s) => s.id));
    expect(body.lanes.map((l) => l.id)).toEqual(MOE_LANES.map((l) => l.id));
    expect(body.environment.flags).toEqual({ trace: true, bench: expect.any(Boolean) });
    expect(typeof body.environment.tools.xlsx).toBe("boolean");
    expect(body.environment.tiers.casual.research).toMatchObject({
      model: TIERS.casual.models.research,
    });
    expect(body.environment.tiers.serious.voice.host).not.toBeNull();
    // Computed per request: the flag moves with the process env.
    vi.stubEnv("MOE_TRACE", "");
    const off = await fastify.inject({ method: "GET", url: "/admin/moe/bench/registry" });
    expect((off.json() as typeof body).environment.flags.trace).toBe(false);
  });

  it("is registered and served on the live-named service when MOE_BENCH=1 (19 Oct 2026), the way server.ts does it", async () => {
    vi.stubEnv("K_SERVICE", "blitz-v3-api-staging");
    vi.stubEnv("MOE_BENCH", "1");
    vi.stubEnv("MOE_TRACE", "1");
    const live = Fastify({ logger: false });
    live.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    live.decorate("authenticate", authAs(adminId, "admin-bb02@rls.test"));
    if (moeBenchEnabled()) await live.register(adminMoeBenchRoutes);
    const sets = await live.inject({ method: "GET", url: "/admin/moe/bench/sets" });
    expect(sets.statusCode).toBe(200);
    const res = await live.inject({ method: "GET", url: "/admin/moe/bench/registry" });
    expect(res.statusCode).toBe(200);
    expect((res.json() as ReturnType<typeof buildBenchRegistry>).environment.flags).toEqual({
      trace: true,
      bench: true,
    });
    // The routes stay admin-only there: a member is refused.
    const asMember = Fastify({ logger: false });
    asMember.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    asMember.decorate("authenticate", authAs(memberId, "member-bb02@rls.test"));
    await asMember.register(adminMoeBenchRoutes);
    expect(
      (await asMember.inject({ method: "GET", url: "/admin/moe/bench/registry" })).statusCode
    ).toBe(403);
    await live.close();
    await asMember.close();
  });

  it("grade: 400 for a bad body, 404 for an unknown set, case, turn or run", async () => {
    const post = (payload: unknown) =>
      fastify.inject({ method: "POST", url: "/admin/moe/bench/grade", payload: payload as object });
    expect((await post({ setId: "core" })).statusCode).toBe(400);
    // A roundId that is not a UUID is a 400, not a Postgres error.
    expect((await post(gradeBody({ roundId: "not-a-uuid" }))).json()).toMatchObject({
      error: "invalid_request",
    });
    expect((await post(gradeBody({ setId: "nope" }))).json()).toMatchObject({
      error: "set_not_found",
    });
    expect((await post(gradeBody({ caseId: "nope" }))).statusCode).toBe(404);
    expect((await post(gradeBody({ turnIndex: 5 }))).json()).toMatchObject({
      error: "turn_not_found",
    });
    expect((await post(gradeBody({ runId: randomUUID() }))).json()).toMatchObject({
      error: "run_not_found",
    });
  });

  it("grade: 400 when the run is not in a bench workspace, so it cannot be pointed at a user's run", async () => {
    const round = randomUUID();
    await seedTurn({ runId: otherRun, roundId: round, workspaceId: otherWs, done: { ok: true } });
    const res = await fastify.inject({
      method: "POST",
      url: "/admin/moe/bench/grade",
      payload: gradeBody({ runId: otherRun, roundId: round }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "not_a_bench_workspace" });
  });

  it("grade: 409 trace_off when the flag is off and the turn left no rows", async () => {
    vi.stubEnv("MOE_TRACE", "");
    const res = await fastify.inject({
      method: "POST",
      url: "/admin/moe/bench/grade",
      payload: gradeBody(),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "trace_off" });
  });

  it("grade: grades a finished turn against the server's expectations and upserts on repeat", async () => {
    vi.stubEnv("MOE_TRACE", "1");
    const round = randomUUID();
    const batchId = randomUUID();
    await seedTurn({ runId: benchRun, roundId: round, workspaceId: benchWs, done: { ok: true } });
    await seedAnswer(
      benchRun,
      round,
      benchWs,
      "Atlas Copco's revenue in 2025 was SEK 100 billion [S1]."
    );

    const payload = gradeBody({ roundId: round, batchId });
    const first = await fastify.inject({ method: "POST", url: "/admin/moe/bench/grade", payload });
    expect(first.statusCode).toBe(200);
    const body = first.json() as {
      resultId: string;
      passed: boolean;
      checks: Array<{ type: string; pass: boolean }>;
      usd: number;
      ms: number;
    };
    expect(body.passed).toBe(true);
    expect(body.checks.map((c) => c.type)).toEqual([
      "record_complete",
      "answered",
      "citations_min",
      "usd_within_tier",
      "mentions",
    ]);
    expect(body.usd).toBeCloseTo(0.01, 6);
    expect(body.ms).toBe(4000);
    expect(body).toMatchObject({ tier: "casual" });

    // A re-grade of the same turn replaces its row.
    const again = await fastify.inject({ method: "POST", url: "/admin/moe/bench/grade", payload });
    expect(again.json().resultId).toBe(body.resultId);
    const [{ n }] = await migrator`
      SELECT count(*)::int AS n FROM moe_bench_results WHERE round_id = ${round}`;
    expect(n).toBe(1);
    const [row] = await migrator`
      SELECT created_by, set_version, passed FROM moe_bench_results WHERE id = ${body.resultId}`;
    expect(row).toMatchObject({ created_by: adminId, set_version: 2, passed: true });

    // The batch shows in the lists.
    const batches = await fastify.inject({
      method: "GET",
      url: "/admin/moe/bench/batches?setId=core",
    });
    const found = (batches.json() as { batches: BatchLike[] }).batches.find(
      (b) => b.batchId === batchId
    );
    expect(found).toMatchObject({
      setId: "core",
      passed: 1,
      total: 1,
      notGraded: 0,
      tier: "casual",
    });
    const results = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/results?batchId=${batchId}`,
    });
    const rows = (results.json() as { results: Array<Record<string, unknown>> }).results;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: body.resultId,
      batchId,
      setId: "core",
      setVersion: 2,
      caseId: "atlas-copco-revenue",
      turnIndex: 0,
      runId: benchRun,
      roundId: round,
      workspaceId: benchWs,
      passed: true,
      tier: "casual",
    });
    expect((rows[0]!.checks as unknown[]).length).toBe(5);
    expect(
      (await fastify.inject({ method: "GET", url: "/admin/moe/bench/results" })).statusCode
    ).toBe(400);
  });

  it("results: each graded turn says the content it ran on, from its gate row", async () => {
    const draftRound = randomUUID();
    const liveRound = randomUUID();
    const batchId = randomUUID();
    await seedTurn({
      runId: benchRun,
      roundId: draftRound,
      workspaceId: benchWs,
      done: { ok: true },
      content: { version: 7, draft: true, keys: ["prompt:moe.answer"] },
    });
    await seedTurn({
      runId: benchRun,
      roundId: liveRound,
      workspaceId: benchWs,
      done: { ok: true },
    });
    for (const [i, round] of [draftRound, liveRound].entries()) {
      await migrator`
        INSERT INTO moe_bench_results
          (batch_id, set_id, set_version, case_id, turn_index, run_id, round_id, workspace_id, passed)
        VALUES (${batchId}, 'core', 1, 'content-case', ${i}, ${benchRun}, ${round}, ${benchWs}, true)`;
    }
    const res = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/results?batchId=${batchId}`,
    });
    expect(res.statusCode).toBe(200);
    const rows = (res.json() as { results: Array<Record<string, unknown>> }).results;
    const byRound = new Map(rows.map((r) => [r.roundId, r]));
    expect(byRound.get(draftRound)).toMatchObject({
      content: { version: 7, draft: true, keys: ["prompt:moe.answer"] },
    });
    expect(byRound.get(draftRound)?.jobId).toBeUndefined();
    // A gate row that records no content: null, never a guess.
    expect(byRound.get(liveRound)).toMatchObject({ content: null });
  });

  it("grade: keeps the tier the run is on, and refuses a runner that names another", async () => {
    vi.stubEnv("MOE_TRACE", "1");
    await migrator`UPDATE moe_runs SET tier = 'serious' WHERE id = ${benchRun}`;
    try {
      const round = randomUUID();
      const batchId = randomUUID();
      await seedTurn({ runId: benchRun, roundId: round, workspaceId: benchWs, done: { ok: true } });
      await seedAnswer(
        benchRun,
        round,
        benchWs,
        "Atlas Copco's revenue in 2025 was SEK 100 billion [S1]."
      );

      const wrong = await fastify.inject({
        method: "POST",
        url: "/admin/moe/bench/grade",
        payload: gradeBody({ roundId: round, batchId, tier: "casual" }),
      });
      expect(wrong.statusCode).toBe(409);
      expect(wrong.json()).toMatchObject({ error: "tier_mismatch", runTier: "serious" });

      const ok = await fastify.inject({
        method: "POST",
        url: "/admin/moe/bench/grade",
        payload: gradeBody({ roundId: round, batchId, tier: "serious" }),
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ tier: "serious" });
      const [row] = await migrator`SELECT tier FROM moe_bench_results WHERE round_id = ${round}`;
      expect(row).toMatchObject({ tier: "serious" });

      const batches = await fastify.inject({
        method: "GET",
        url: "/admin/moe/bench/batches?setId=core",
      });
      const found = (batches.json() as { batches: BatchLike[] }).batches.find(
        (b) => b.batchId === batchId
      );
      expect(found).toMatchObject({ tier: "serious" });
      const runs = await fastify.inject({ method: "GET", url: "/admin/moe/bench/runs?limit=200" });
      const listed = (runs.json() as { runs: Array<{ roundId: string; tier: string }> }).runs.find(
        (r) => r.roundId === round
      );
      expect(listed).toMatchObject({ tier: "serious" });
    } finally {
      await migrator`UPDATE moe_runs SET tier = 'casual' WHERE id = ${benchRun}`;
    }
  });

  it("grade: a failing expectation fails the turn and names the check", async () => {
    vi.stubEnv("MOE_TRACE", "1");
    const round = randomUUID();
    await seedTurn({ runId: benchRun, roundId: round, workspaceId: benchWs, done: { ok: true } });
    await seedAnswer(benchRun, round, benchWs, "Revenue grew strongly [S1].");
    const res = await fastify.inject({
      method: "POST",
      url: "/admin/moe/bench/grade",
      payload: gradeBody({ roundId: round }),
    });
    const body = res.json() as { passed: boolean; checks: Array<{ type: string; pass: boolean }> };
    expect(body.passed).toBe(false);
    expect(body.checks.filter((c) => !c.pass).map((c) => c.type)).toEqual(["mentions"]);
  });

  it("grade: a turn whose record never ends is graded anyway, with record_complete failing", async () => {
    vi.stubEnv("MOE_TRACE", "1");
    const round = randomUUID();
    await seedTurn({ runId: benchRun, roundId: round, workspaceId: benchWs });
    await seedAnswer(benchRun, round, benchWs, "Atlas Copco 2025 revenue [S1].");
    const started = Date.now();
    const res = await fastify.inject({
      method: "POST",
      url: "/admin/moe/bench/grade",
      payload: gradeBody({ roundId: round }),
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { passed: boolean; checks: Array<{ type: string; pass: boolean }> };
    expect(body.checks[0]).toMatchObject({ type: "record_complete", pass: false });
    expect(body.passed).toBe(false);
  });
});

type BatchLike = {
  batchId: string;
  setId: string;
  passed: number;
  total: number;
  tier: string;
};
