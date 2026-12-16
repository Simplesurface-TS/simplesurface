/**
 * Admin "Moe bench" — the turn record's reads and the eval grader.
 *
 *   GET  /admin/moe/bench/runs?limit=&bench=1&since=&key=&round= — one item per traced turn, newest first: in bench
 *                                           workspaces only, since a time, that read a content key, or one turn
 *   GET  /admin/moe/bench/runs/:runId/steps?roundId=&after=  — a record's steps (a turn's by default), each with the
 *                                           node that wrote it and the full record; a turn's with the records after it
 *   GET  /admin/moe/bench/jobs/:jobId      — a file job's, an offer's or a filing's lineage and every record about it
 *   GET  /admin/moe/bench/jobs/:jobId/thumbnails — one small PNG per slide of a slides job's file (cached beside it)
 *   GET  /admin/moe/bench/jobs/:jobId/renders — the stamp and count of the job's 1600x900 renders (no image bodies)
 *   GET  /admin/moe/bench/jobs/:jobId/renders/:n.png — one 1600x900 picture (drawn if missing; busy renderer: 503)
 *   GET  /admin/moe/bench/batches/:batchId/renders.zip — every done pptx job of a batch as <caseId>/<n>.png + manifest
 *   GET  /admin/moe/bench/filings/:filingId — the parts a filing touched, before and after (its record's parts row)
 *   GET  /admin/moe/bench/chats/:chatId?steps=&after=&job=&jobAfter= — one chat's turns, other records, offers and
 *                                           jobs; plus, when asked, a round's steps and a job's read (the bench's one poll)
 *   GET  /admin/moe/bench/runs/:runId/turns/:roundId/box — one turn's box (H6): what Moe knew, what it did, and the
 *                                           warn-only claim mismatches; on any service, a live user's chat included
 *   GET  /admin/moe/bench/chats/:chatId/boxes — the chat's turns that kept a box (Check a run's turn picker)
 *   POST /admin/moe/bench/runs/:runId/turns/:roundId/eval-draft — the turn as a new case in the caller's draft of the
 *                                           golden conversations (publishing is the usual flow)
 *   GET  /admin/moe/bench/registry         — the node registry plus this deploy's tools, flags and tier models
 *   GET  /admin/moe/bench/sets             — the in-process eval sets
 *   GET  /admin/moe/bench/sets/:setId?content=draft — one set, with its expectations (a stored set: published, or the
 *                                           calling admin's draft)
 *   GET  /admin/moe/bench/fixtures/:id     — the bytes of a fixture a turn attaches (`attach`), made by code
 *   POST /admin/moe/bench/grade            — grade one turn of a bench conversation against its set (`judge` rows by
 *                                           the LLM grader, its cost returned as judgeUsd)
 *   GET  /admin/moe/bench/batches?setId=   — the newest 20 graded batches
 *   GET  /admin/moe/bench/results?batchId= — the graded turns of a batch, each with the content it ran on and its job
 *
 * Registered wherever MOE_BENCH=1 (evals/bench/flag.ts), the live-named service included (Joshua's decision of 19 Oct
 * 2026: "Preview on; live bench-only; 90 days"; the live service writes the record only for bench workspaces). Every route is gated by
 * `requirePlatformAdmin` and reads and writes through `fastify.adminDb` (moe_run_steps and moe_bench_results are
 * admin-only tables, migration 0119). The record itself is written by the orchestrator (moe-next/trace.ts); the
 * thread, report, sources and files of a bench run are read through the ordinary workspace routes, because the bench
 * creates its workspace as the admin.
 *
 * The reads the bench polls have their own rate bucket (`BENCH_READ_LIMIT`), apart from the API's global one.
 */

import { z } from "zod";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  BenchGradeRequestSchema,
  BenchRunsQuerySchema,
  MOE_EDGES,
  MOE_LANES,
  MOE_NODES,
  MOE_STAGES,
  RENDER_SCORE_HEIGHT,
  RENDER_SCORE_WIDTH,
  type BenchBatchSummary,
  type BenchJobRendersResponse,
  type BenchRendersBusyResponse,
  type BenchRendersManifest,
  type BenchRendersManifestEntry,
  type BenchRendersManifestMissing,
  type BenchGradeResponse,
  type BenchRegistryModel,
  type BenchRegistryResponse,
  type BenchRegistryRole,
  type BenchResultRow,
  type BenchRunsResponse,
  type BenchStepsResponse,
  type BenchBoxTurnsResponse,
  type BenchEvalDraftResponse,
} from "@simplesurface/shared";
import { fileJobs, moeBenchResults, moeRunSteps, moeRuns, workspaces } from "../../db/schema.js";
import type {
  BenchChatResponse,
  BenchFilingDocResponse,
  BenchJobResponse,
  BenchJobThumbnailsResponse,
  BenchRecordRef,
  BenchStepResponse,
} from "@simplesurface/shared";
import {
  fileJobById,
  filingPartsOf,
  jobsOfChat,
  linkedTo,
  listTurns,
  offerLineage,
  polledRecord,
  recordRefs,
  stepsOfRecords,
  turnRounds,
  wholeStep,
} from "../../evals/bench/records.js";
import { runIdOfFiling } from "../moe/file-store.js";
import { jobRenders, jobThumbnails, type ThumbnailDeps } from "../../evals/bench/thumbnails.js";
import { renderSlidesIfIdle } from "../../lib/deck-render.js";
import { deleteFilesByPrefix, getFile, putFile } from "../../lib/file-store.js";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { moeTraceEnabled } from "../../moe-next/trace.js";
import { madeFormats } from "../../document-agents/index.js";
import { grade } from "../../evals/bench/grade.js";
import { BENCH_WORKSPACE_PREFIX, LIVE_SERVICE_NAME } from "../../evals/bench/flag.js";
import { callHosts } from "../../moe-next/llm.js";
import {
  asTier,
  DEFAULT_TIER,
  MODELS,
  TIER_NAMES,
  modelFor,
  type Tier,
} from "../../moe-next/models.js";
import { loadGradeInput } from "../../evals/bench/load.js";
import { moeBenchEnabled } from "../../evals/bench/flag.js";
import { getBenchFixture } from "../../evals/bench/fixtures/index.js";
import {
  getBenchSet,
  listBenchSets,
  storedSetKey,
  storedSetSchema,
} from "../../evals/bench/sets/index.js";
import { goldenSet } from "../../evals/bench/sets/golden.js";
import {
  boxTurnsOf,
  readTurnBox,
  turnBoxOf,
  withCaseFrom,
} from "../../evals/bench/turn-box-read.js";
import { saveDraft } from "../../moe-content/service.js";
import { extrasFor } from "../../evals/bench/judge.js";
import { draftScope } from "../../moe-content/scope.js";
import { withContentScope } from "../../moe-content/store.js";
import { langfuseTraceUrlBase } from "../../lib/telemetry/langfuse.js";
import { moeSpansConfigured } from "../../lib/telemetry/moe-spans.js";

export { BENCH_WORKSPACE_PREFIX };

export type MoeBenchRouteOptions = {
  /** The env the live-service check reads (tests). Default: the process env. */
  env?: Record<string, string | undefined>;
  /** How long `grade` waits for the turn's `done` row, and how often it looks (tests shorten both). */
  waitMs?: number;
  pollMs?: number;
  /** The slide thumbnails' renderer and file store (tests). Default: the OnlyOffice render and the file store. */
  thumbnails?: Partial<ThumbnailDeps>;
};

const stepsParamsSchema = z.object({ runId: z.string().uuid() });
const stepsQuerySchema = z.object({
  roundId: z.string().uuid().optional(),
  after: z.coerce.number().int().min(0).optional(),
});
const setParamsSchema = z.object({ setId: z.string().min(1).max(100) });
/** `content=draft`: a stored set (golden-conversations) as the calling admin's draft has it. */
const setQuerySchema = z.object({ content: z.enum(["draft"]).optional() });
const fixtureParamsSchema = z.object({ id: z.string().min(1).max(100) });
const batchesQuerySchema = z.object({ setId: z.string().min(1).max(100).optional() });
const resultsQuerySchema = z.object({ batchId: z.string().uuid() });
const jobParamsSchema = z.object({
  jobId: z.union([z.string().uuid(), z.string().regex(/^fil-[0-9a-f-]{36}-[0-9a-f]{8}$/i)]),
});
const chatParamsSchema = z.object({ chatId: z.string().uuid() });
/** The chat read's extras: the bench's one poll also carries the steps of the turn it follows and the job it shows. */
const chatQuerySchema = z.object({
  steps: z.string().uuid().optional(),
  after: z.coerce.number().int().min(0).optional(),
  job: jobParamsSchema.shape.jobId.optional(),
  jobAfter: z.string().max(4000).optional(),
});

/**
 * The bench's own rate bucket for its reads. The global limit is 120 requests a minute per user across the whole API;
 * the bench polls once a second while a turn or a job runs, and the admin's own chat (the dock) shares that budget, so
 * one turn could use it up. A route with its own `config.rateLimit` is counted in its own bucket (per route, still per
 * user: the global keyGenerator is inherited) and not in the global one. Admin-only, MOE_BENCH only.
 */
export const BENCH_READ_LIMIT = { rateLimit: { max: 300, timeWindow: "1 minute" } } as const;
const thumbParamsSchema = z.object({ jobId: z.string().uuid() });
const filingParamsSchema = z.object({
  filingId: z.string().regex(/^fil-[0-9a-f-]{36}-[0-9a-f]{8}$/i),
});
const jobQuerySchema = z.object({ after: z.string().max(4000).optional() });
const stepParamsSchema = z.object({
  runId: z.string().uuid(),
  seq: z.coerce.number().int().min(1),
});
const stepQuerySchema = z.object({ roundId: z.string().uuid() });
const turnParamsSchema = z.object({ runId: z.string().uuid(), roundId: z.string().uuid() });

/** MOE_TRACE is on for this service: bench turns here write rows (on the live-named service only bench ones do). */
const traceOn = (): boolean => moeTraceEnabled();

const ROLES: readonly BenchRegistryRole[] = [
  "research",
  "planner",
  "update",
  "voice",
  "check",
  "slides",
  "maker",
  "slides_review",
  "slides_plan",
  "slides_write",
  "slides_fix",
  "slides_look",
  "slides_edit",
];

const modelOf = (tier: Tier, role: BenchRegistryRole): BenchRegistryModel => {
  const key = modelFor(tier, role);
  return { model: key, label: MODELS[key].label, host: callHosts(key)[0] ?? null };
};

/**
 * The node registry as served: nodes.ts's tables plus what this process actually has (Excel available, the flags, the
 * model each role runs on per tier). Built on every request: a static manifest is the drift the registry exists to
 * end, and `modelFor` reads MOE_MODEL at call time. `env` covers the two flags only: the model table (MOE_MODEL) and the
 * Excel maker's formats read the process env themselves, and the route passes none.
 */
export function buildBenchRegistry(
  env: Record<string, string | undefined> = process.env
): BenchRegistryResponse {
  return {
    stages: MOE_STAGES,
    lanes: MOE_LANES,
    nodes: MOE_NODES,
    edges: MOE_EDGES,
    environment: {
      tools: { xlsx: madeFormats().includes("xlsx") },
      flags: { trace: moeTraceEnabled(env), bench: moeBenchEnabled(env) },
      tiers: Object.fromEntries(
        TIER_NAMES.map((tier) => [
          tier,
          Object.fromEntries(ROLES.map((role) => [role, modelOf(tier, role)])),
        ])
      ) as BenchRegistryResponse["environment"]["tiers"],
    },
  };
}

function rowsOf<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  const rows = (res as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

const iso = (v: unknown): string => new Date(v as string | number | Date).toISOString();
const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export default async function adminMoeBenchRoutes(
  fastify: FastifyInstance,
  options: MoeBenchRouteOptions = {}
) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * The chat and job reads (and the one-row read) on the live-named service open only bench chats (a workspace named
   * "bench …"), as the record there holds only those; every other service serves any chat.
   */
  const benchChatHere = async (chatId: string): Promise<boolean> => {
    if ((options.env ?? process.env).K_SERVICE !== LIVE_SERVICE_NAME) return true;
    const [row] = await fastify.adminDb
      .select({ name: workspaces.name })
      .from(moeRuns)
      .innerJoin(workspaces, eq(workspaces.id, moeRuns.workspaceId))
      .where(eq(moeRuns.id, chatId))
      .limit(1);
    return !!row?.name.startsWith(BENCH_WORKSPACE_PREFIX);
  };
  const waitMs = options.waitMs ?? 30_000;
  const pollMs = options.pollMs ?? 500;

  /**
   * A record's steps (a run's newest turn when no round is named), with the records that follow a turn. Null: no rows.
   * Rows land in the order they finish, so a step that ends late can carry a lower seq than one already served: a
   * client polling with `after` should refetch the whole turn once `done` arrives. Only the rows past `after` are read
   * whole, and never their prompt, reply or tool result (the one-row read serves those).
   */
  const stepsBody = async (
    runId: string,
    askedRound: string | undefined,
    after: number | undefined
  ): Promise<BenchStepsResponse | null> => {
    // The turns of the run, oldest first. A record written outside a turn is read by its roundId, never listed here.
    const rounds = await turnRounds(fastify.adminDb, runId);
    const roundId = askedRound ?? rounds[rounds.length - 1];
    if (!roundId) return null;
    const polled = await polledRecord(fastify.adminDb, runId, roundId, after);
    if (!polled) return null;
    // A turn's steps come with the records that follow it: its post-turn requests, and its offers' records and jobs.
    let linked: BenchRecordRef[] = [];
    if (polled.scope === "turn")
      linked = linkedTo(await recordRefs(fastify.adminDb, runId), roundId, polled.offerIds);
    return {
      steps: polled.steps,
      rounds,
      done: polled.done,
      scope: polled.scope ?? "turn",
      linked,
    };
  };

  /**
   * A file job, an offer or a filing: its lineage (the offer, its jobs, the jobs a retry follows) and every record about
   * it with its steps. A job's records are its own run, the events another request or instance wrote about it (the
   * stale check, a Stop), and its offer's. `afterRaw` is `<recordId>:<seq>,…`: per record, only the rows the client
   * lacks; never the bodies. Null: nothing of that id recorded (or, on the live service, not a bench chat's).
   */
  const jobBody = async (
    jobId: string,
    afterRaw: string | undefined
  ): Promise<BenchJobResponse | null> => {
    const filingChat = jobId.startsWith("fil-") ? runIdOfFiling(jobId) : null;
    const found = filingChat ? null : await fileJobById(fastify.adminDb, jobId);
    const chatId = filingChat ?? found?.threadId ?? null;
    if (!chatId || !(await benchChatHere(chatId))) return null;

    const offerId = found ? (found.kind === "offer" ? found.id : found.offerId) : null;
    const rows = offerId ? await offerLineage(fastify.adminDb, offerId) : [];
    const ids = new Set([jobId, ...rows.map((r) => r.id)]);
    const refs = await recordRefs(fastify.adminDb, chatId);
    const about = refs.filter(
      (r) =>
        (r.jobId !== null && ids.has(r.jobId)) || (r.parentJobId !== null && ids.has(r.parentJobId))
    );
    if (!found && !about.length) return null;
    const after = new Map(
      (afterRaw ?? "")
        .split(",")
        .map((p) => p.split(":"))
        .filter((p): p is [string, string] => p.length === 2 && /^\d+$/.test(p[1]!))
        .map(([id, n]) => [id, Number(n)] as const)
    );
    const steps = await stepsOfRecords(
      fastify.adminDb,
      chatId,
      about.map((r) => r.recordId),
      after
    );

    // Lineage: a job's parent is its offer; an offer's is the job its record says it retries.
    const own = about.find((r) => r.jobId === offerId && r.scope === "offer" && r.parentJobId);
    const parentJobId = found?.kind === "job" ? found.offerId : (own?.parentJobId ?? null);
    const children = [
      ...rows.filter((r) => r.kind === "job" && r.id !== jobId).map((r) => r.id),
      ...about
        .filter((r) => r.scope === "offer" && r.parentJobId !== null && ids.has(r.parentJobId))
        .flatMap((r) => (r.jobId && !ids.has(r.jobId) ? [r.jobId] : [])),
    ];
    return {
      jobId,
      chatId,
      rows,
      records: about.map((r) => ({ ...r, trace: steps.get(r.recordId) ?? [] })),
      lineage: {
        parentJobId,
        parentInferred: found?.kind === "job" ? false : own?.parentInferred === true,
        children: [...new Set(children)],
      },
    };
  };

  /** A set as the request sees it: published, or the calling admin's draft (stored sets only change). */
  const setInScope = async (
    userId: string | undefined,
    mode: "draft" | undefined,
    setId: string
  ): Promise<ReturnType<typeof getBenchSet>> =>
    mode === "draft" && userId
      ? withContentScope(await draftScope(fastify.adminDb, userId), () => getBenchSet(setId))
      : getBenchSet(setId);

  /* ── GET /admin/moe/bench/runs ─────────────────────────────── */
  fastify.get(
    "/admin/moe/bench/runs",
    {
      config: BENCH_READ_LIMIT,
      preHandler: requirePlatformAdmin(fastify, { action: "admin.moe_bench.runs.list" }),
    },
    async (request, reply) => {
      const parsed = BenchRunsQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_query", detail: parsed.error.flatten() });
      }
      const q = parsed.data;
      // One item per turn: a record written outside a turn (a job, a filing, a post-turn request) is not listed.
      const runs = await listTurns(fastify.adminDb, {
        limit: q.limit,
        ...(q.bench ? { bench: true } : {}),
        ...(q.since ? { since: new Date(q.since) } : {}),
        ...(q.before ? { before: new Date(q.before) } : {}),
        ...(q.key ? { key: q.key } : {}),
        ...(q.round ? { roundId: q.round } : {}),
      });
      // The trace viewer's address for the "Open trace" link (docs/observability.md): only where spans are sent, and
      // never a key. Null hides the link.
      const urlBase = moeSpansConfigured() ? await langfuseTraceUrlBase() : null;
      const body: BenchRunsResponse = {
        traceOn: traceOn(),
        runs,
        traceViewer: urlBase ? { urlBase } : null,
      };
      return reply.send(body);
    }
  );

  /* ── GET /admin/moe/bench/runs/:runId/steps ────────────────── */
  fastify.get(
    "/admin/moe/bench/runs/:runId/steps",
    {
      config: BENCH_READ_LIMIT,
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.steps.view",
        getMetadata: (req) => ({ runId: (req.params as { runId?: string }).runId ?? null }),
      }),
    },
    async (request, reply) => {
      const params = stepsParamsSchema.safeParse(request.params);
      const query = stepsQuerySchema.safeParse(request.query);
      if (!params.success || !query.success)
        return reply.status(400).send({ error: "invalid_request" });
      // On the live-named service only a bench chat's steps, like every other chat read here (review of PR #915).
      if (!(await benchChatHere(params.data.runId)))
        return reply.status(404).send({ error: "no_steps" });
      const body = await stepsBody(params.data.runId, query.data.roundId, query.data.after);
      if (!body) return reply.status(404).send({ error: "no_steps" });
      return reply.send(body);
    }
  );

  /* ── GET /admin/moe/bench/runs/:runId/steps/:seq ───────────── */
  // One row whole: its prompt (each system text a later row references filled back in), its reply, its tool result.
  fastify.get(
    "/admin/moe/bench/runs/:runId/steps/:seq",
    {
      config: BENCH_READ_LIMIT,
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.step.view",
        getMetadata: (req) => ({ runId: (req.params as { runId?: string }).runId ?? null }),
      }),
    },
    async (request, reply) => {
      const params = stepParamsSchema.safeParse(request.params);
      const query = stepQuerySchema.safeParse(request.query);
      if (!params.success || !query.success)
        return reply.status(400).send({ error: "invalid_request" });
      if (!(await benchChatHere(params.data.runId)))
        return reply.status(404).send({ error: "no_steps" });
      const step = await wholeStep(
        fastify.adminDb,
        params.data.runId,
        query.data.roundId,
        params.data.seq
      );
      if (!step) return reply.status(404).send({ error: "no_steps" });
      const body: BenchStepResponse = { step };
      return reply.send(body);
    }
  );

  /* ── GET /admin/moe/bench/jobs/:jobId ──────────────────────── */
  // A file job, an offer or a filing: its lineage (the offer, its jobs, the jobs a retry follows) and every record about
  // it with its steps. A job's records are its own run, the events another request or instance wrote about it (the
  // stale check, a Stop), and its offer's.
  fastify.get(
    "/admin/moe/bench/jobs/:jobId",
    {
      config: BENCH_READ_LIMIT,
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.jobs.view",
        getMetadata: (req) => ({ jobId: (req.params as { jobId?: string }).jobId ?? null }),
      }),
    },
    async (request, reply) => {
      const params = jobParamsSchema.safeParse(request.params);
      const query = jobQuerySchema.safeParse(request.query);
      if (!params.success || !query.success)
        return reply.status(400).send({ error: "invalid_request" });
      const body = await jobBody(params.data.jobId, query.data.after);
      if (!body) return reply.status(404).send({ error: "job_not_found" });
      return reply.send(body);
    }
  );

  /* ── GET /admin/moe/bench/jobs/:jobId/thumbnails ───────────── */
  // A slides job's file, one small PNG per slide: from the cache beside the file, else drawn by the reader's renderer
  // (OnlyOffice) and cached. No renderer here (local dev): a 200 saying "preview unavailable" and why.
  const thumbDeps: ThumbnailDeps = {
    canRender: () => {
      const env = options.env ?? process.env;
      return !!(env.ONLYOFFICE_URL && env.PUBLIC_API_URL);
    },
    render: (workspaceId, pptx, size) => renderSlidesIfIdle(workspaceId, pptx, size),
    getFile,
    putFile,
    deletePrefix: deleteFilesByPrefix,
    ...options.thumbnails,
  };
  fastify.get(
    "/admin/moe/bench/jobs/:jobId/thumbnails",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.jobs.thumbnails",
        getMetadata: (req) => ({ jobId: (req.params as { jobId?: string }).jobId ?? null }),
      }),
    },
    async (request, reply) => {
      const params = thumbParamsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_request" });
      const found = await fileJobById(fastify.adminDb, params.data.jobId);
      if (!found || found.kind !== "job" || !(await benchChatHere(found.threadId)))
        return reply.status(404).send({ error: "job_not_found" });
      const body: BenchJobThumbnailsResponse | null = await jobThumbnails(
        fastify.adminDb,
        found.id,
        thumbDeps,
        fastify.log
      );
      if (!body) return reply.status(404).send({ error: "job_not_found" });
      return reply.send(body);
    }
  );

  /* ── Score-size renders (1600x900) of a job's file ─────────── */
  // The pictures scorers grade: the same cache as the thumbnails, a second size (evals/bench/thumbnails.ts jobRenders).
  // Drawn on an idle renderer slot only; a busy renderer answers 503 with a retry hint. Never drawn by the job.
  const renderParamsSchema = z.object({ jobId: z.string().uuid() });
  const renderPngParamsSchema = z.object({
    jobId: z.string().uuid(),
    n: z.coerce.number().int().min(1).max(10_000),
  });
  const batchParamsSchema = z.object({ batchId: z.string().uuid() });
  const RENDERS_RETRY_SECONDS = 10;
  const rendersBusy = (reply: FastifyReply) => {
    const body: BenchRendersBusyResponse = {
      error: "renderer_busy",
      message: "The slide renderer is busy with analysts' work. Try again in a moment.",
      retryAfterSeconds: RENDERS_RETRY_SECONDS,
    };
    return reply.status(503).header("Retry-After", String(RENDERS_RETRY_SECONDS)).send(body);
  };
  const jobHere = async (jobId: string) => {
    const found = await fileJobById(fastify.adminDb, jobId);
    if (!found || found.kind !== "job" || !(await benchChatHere(found.threadId))) return null;
    return found;
  };

  fastify.get(
    "/admin/moe/bench/jobs/:jobId/renders",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.jobs.renders",
        getMetadata: (req) => ({ jobId: (req.params as { jobId?: string }).jobId ?? null }),
      }),
    },
    async (request, reply) => {
      const params = renderParamsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_request" });
      const found = await jobHere(params.data.jobId);
      if (!found) return reply.status(404).send({ error: "job_not_found" });
      const r = await jobRenders(fastify.adminDb, found.id, thumbDeps, "score", fastify.log);
      if (!r) return reply.status(404).send({ error: "job_not_found" });
      if (r.reason === "busy") return rendersBusy(reply);
      const body: BenchJobRendersResponse = {
        jobId: r.jobId,
        documentId: r.documentId,
        fileName: r.fileName,
        available: r.available,
        ...(r.reason ? { reason: r.reason, message: r.message } : {}),
        cached: r.cached,
        width: r.width,
        height: r.height,
        count: r.pngs.length,
        version: r.stamp?.version ?? null,
        sizeBytes: r.stamp?.sizeBytes ?? null,
        updatedAt: r.stamp?.updatedAt ?? null,
      };
      return reply.send(body);
    }
  );

  fastify.get(
    "/admin/moe/bench/jobs/:jobId/renders/:n(^\\d+).png",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.jobs.render_png",
        getMetadata: (req) => ({ jobId: (req.params as { jobId?: string }).jobId ?? null }),
      }),
    },
    async (request, reply) => {
      const params = renderPngParamsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_request" });
      const found = await jobHere(params.data.jobId);
      if (!found) return reply.status(404).send({ error: "job_not_found" });
      const r = await jobRenders(fastify.adminDb, found.id, thumbDeps, "score", fastify.log);
      if (!r) return reply.status(404).send({ error: "job_not_found" });
      if (r.reason === "busy") return rendersBusy(reply);
      const png = r.pngs[params.data.n - 1];
      if (!r.available || !png)
        return reply.status(404).send({ error: "render_not_found", reason: r.reason ?? null });
      return reply.header("Cache-Control", "private, max-age=300").type("image/png").send(png);
    }
  );

  // Every done pptx job of a graded batch, as <caseId>/<n>.png, with a manifest. Missing renders are drawn on the way,
  // one deck at a time on an idle slot; if the renderer turns busy the answer is 503 (what was drawn stays cached, so
  // asking again finishes the set). A deck that cannot be drawn for another reason is listed in `missing`.
  fastify.get(
    "/admin/moe/bench/batches/:batchId/renders.zip",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.batches.renders_zip",
        getMetadata: (req) => ({ batchId: (req.params as { batchId?: string }).batchId ?? null }),
      }),
    },
    async (request, reply) => {
      const params = batchParamsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_request" });
      const { batchId } = params.data;
      const rows = await fastify.adminDb
        .select({
          caseId: moeBenchResults.caseId,
          runId: moeBenchResults.runId,
          setId: moeBenchResults.setId,
          setVersion: moeBenchResults.setVersion,
          createdAt: moeBenchResults.createdAt,
        })
        .from(moeBenchResults)
        .where(eq(moeBenchResults.batchId, batchId));
      if (rows.length === 0) return reply.status(404).send({ error: "batch_not_found" });
      // A run is one case; its turns' newest grading is the case's `gradedAt`.
      const byRun = new Map<string, { caseId: string; gradedAt: Date }>();
      for (const r of rows) {
        const seen = byRun.get(r.runId);
        if (!seen || r.createdAt > seen.gradedAt)
          byRun.set(r.runId, { caseId: r.caseId, gradedAt: r.createdAt });
      }
      const setVersion = Math.max(...rows.map((r) => r.setVersion));
      const jobs = await fastify.adminDb
        .select({ id: fileJobs.id, threadId: fileJobs.threadId })
        .from(fileJobs)
        .where(
          and(
            inArray(fileJobs.threadId, [...byRun.keys()]),
            eq(fileJobs.kind, "job"),
            eq(fileJobs.format, "pptx"),
            eq(fileJobs.status, "done")
          )
        )
        .orderBy(asc(fileJobs.createdAt), asc(fileJobs.id));
      const perCase = new Map<string, number>();
      for (const j of jobs) {
        const c = byRun.get(j.threadId)!.caseId;
        perCase.set(c, (perCase.get(c) ?? 0) + 1);
      }

      const files: Record<string, [Uint8Array, { level: 0 }]> = {};
      const decks: BenchRendersManifestEntry[] = [];
      const missing: BenchRendersManifestMissing[] = [];
      for (const j of jobs) {
        if (!(await benchChatHere(j.threadId))) continue;
        const { caseId, gradedAt } = byRun.get(j.threadId)!;
        const r = await jobRenders(fastify.adminDb, j.id, thumbDeps, "score", fastify.log);
        if (!r) continue;
        if (r.reason === "busy") return rendersBusy(reply);
        if (!r.available || !r.stamp || !r.documentId) {
          missing.push({ caseId, jobId: j.id, reason: r.reason ?? "no_file" });
          continue;
        }
        // One deck per case is the usual shape; a case that made two keeps both, the folders suffixed with the job.
        const dir = (perCase.get(caseId) ?? 1) > 1 ? `${caseId}--${j.id}` : caseId;
        r.pngs.forEach((png, i) => {
          files[`${dir}/${i + 1}.png`] = [new Uint8Array(png), { level: 0 }];
        });
        decks.push({
          dir,
          caseId,
          jobId: j.id,
          documentId: r.documentId,
          documentVersion: r.stamp.version,
          slideCount: r.pngs.length,
          gradedAt: gradedAt.toISOString(),
        });
      }
      const manifest: BenchRendersManifest = {
        batchId,
        setId: rows[0]!.setId,
        setVersion,
        width: RENDER_SCORE_WIDTH,
        height: RENDER_SCORE_HEIGHT,
        decks,
        missing,
      };
      files["manifest.json"] = [strToU8(JSON.stringify(manifest, null, 2)), { level: 0 }];
      return reply
        .header("Content-Disposition", `attachment; filename="renders-${batchId}.zip"`)
        .type("application/zip")
        .send(Buffer.from(zipSync(files)));
    }
  );

  /* ── GET /admin/moe/bench/filings/:filingId ────────────────── */
  // The parts a filing added, changed or removed, and each before and after: its record's parts row.
  fastify.get(
    "/admin/moe/bench/filings/:filingId",
    {
      config: BENCH_READ_LIMIT,
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.filings.view",
        getMetadata: (req) => ({
          filingId: (req.params as { filingId?: string }).filingId ?? null,
        }),
      }),
    },
    async (request, reply) => {
      const params = filingParamsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_request" });
      const { filingId } = params.data;
      const chatId = runIdOfFiling(filingId);
      if (!chatId || !(await benchChatHere(chatId)))
        return reply.status(404).send({ error: "filing_not_found" });
      const refs = (await recordRefs(fastify.adminDb, chatId)).filter(
        (r) => r.scope === "filing" && r.jobId === filingId
      );
      const found = await filingPartsOf(
        fastify.adminDb,
        chatId,
        refs.map((r) => r.recordId)
      );
      const ref = [...refs].reverse().find((r) => found.has(r.recordId));
      if (!ref) return reply.status(404).send({ error: "filing_not_found" });
      const { parts, snapshot } = found.get(ref.recordId)!;
      const body: BenchFilingDocResponse = {
        filingId,
        chatId,
        recordId: ref.recordId,
        forRoundId: ref.forRoundId,
        parts,
        snapshot,
      };
      return reply.send(body);
    }
  );

  /* ── GET /admin/moe/bench/chats/:chatId ────────────────────── */
  // Everything recorded about one chat (a Moe thread): its traced turns, its other records, its offers and jobs.
  fastify.get(
    "/admin/moe/bench/chats/:chatId",
    {
      config: BENCH_READ_LIMIT,
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.chats.view",
        getMetadata: (req) => ({ chatId: (req.params as { chatId?: string }).chatId ?? null }),
      }),
    },
    async (request, reply) => {
      const params = chatParamsSchema.safeParse(request.params);
      const query = chatQuerySchema.safeParse(request.query);
      if (!params.success || !query.success)
        return reply.status(400).send({ error: "invalid_request" });
      const { chatId } = params.data;
      const [chat] = await fastify.adminDb
        .select({ workspaceId: moeRuns.workspaceId, title: moeRuns.title })
        .from(moeRuns)
        .where(eq(moeRuns.id, chatId))
        .limit(1);
      if (!chat || !(await benchChatHere(chatId)))
        return reply.status(404).send({ error: "chat_not_found" });
      const q = query.data;
      const [turns, records, jobs, steps, job] = await Promise.all([
        listTurns(fastify.adminDb, { limit: 500, runId: chatId }),
        recordRefs(fastify.adminDb, chatId),
        jobsOfChat(fastify.adminDb, chatId),
        q.steps ? stepsBody(chatId, q.steps, q.after) : undefined,
        q.job ? jobBody(q.job, q.jobAfter) : undefined,
      ]);
      const body: BenchChatResponse = {
        chatId,
        workspaceId: chat.workspaceId,
        title: chat.title,
        turns: turns.reverse(),
        records,
        jobs,
        // What runs now: a turn with no done row yet (listTurns says running), and the running jobs.
        active: {
          roundId: turns.find((t) => t.outcome === "running")?.roundId ?? null,
          jobIds: jobs.filter((j) => j.kind === "job" && j.status === "running").map((j) => j.id),
        },
        ...(steps !== undefined ? { steps } : {}),
        ...(job !== undefined ? { job } : {}),
      };
      return reply.send(body);
    }
  );

  /* ── GET /admin/moe/bench/registry ─────────────────────────── */
  fastify.get(
    "/admin/moe/bench/registry",
    {
      config: BENCH_READ_LIMIT,
      preHandler: requirePlatformAdmin(fastify, { action: "admin.moe_bench.registry.view" }),
    },
    async (_request, reply) => reply.send(buildBenchRegistry())
  );

  /* ── GET /admin/moe/bench/sets, /sets/:setId ───────────────── */
  fastify.get(
    "/admin/moe/bench/sets",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.moe_bench.sets.list" }) },
    async (_request, reply) => reply.send({ sets: listBenchSets() })
  );

  fastify.get(
    "/admin/moe/bench/sets/:setId",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.moe_bench.sets.view" }) },
    async (request, reply) => {
      const params = setParamsSchema.safeParse(request.params);
      const query = setQuerySchema.safeParse(request.query);
      if (!params.success || !query.success)
        return reply.status(400).send({ error: "invalid_request" });
      const set = await setInScope(request.authUser?.id, query.data.content, params.data.setId);
      if (!set) return reply.status(404).send({ error: "set_not_found" });
      return reply.send(set);
    }
  );

  /* ── GET /admin/moe/bench/fixtures/:id ─────────────────────── */
  fastify.get(
    "/admin/moe/bench/fixtures/:id",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.moe_bench.fixtures.view" }) },
    async (request, reply) => {
      const params = fixtureParamsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_request" });
      const fixture = getBenchFixture(params.data.id);
      if (!fixture) return reply.status(404).send({ error: "fixture_not_found" });
      const bytes = await fixture.make();
      return reply
        .header("content-type", fixture.mime)
        .header("content-length", String(bytes.length))
        .send(Buffer.from(bytes));
    }
  );

  /* ── POST /admin/moe/bench/grade ───────────────────────────── */
  fastify.post(
    "/admin/moe/bench/grade",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.grade",
        getMetadata: (req) => {
          const b = (req.body ?? {}) as Record<string, unknown>;
          return {
            setId: b.setId ?? null,
            caseId: b.caseId ?? null,
            turnIndex: b.turnIndex ?? null,
            runId: b.runId ?? null,
          };
        },
      }),
    },
    async (request, reply) => {
      const parsed = BenchGradeRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_request", detail: parsed.error.flatten() });
      }
      const body = parsed.data;
      // The contract leaves roundId a plain string; a non-UUID must not reach Postgres (it would 500).
      if (!z.string().uuid().safeParse(body.roundId).success) {
        return reply.status(400).send({ error: "invalid_request" });
      }

      // The expectations are the server's own, never the client's: the published set, or (content: "draft") the
      // calling admin's draft of a stored one, so a draft run is graded against the criteria it ran with.
      const set = await setInScope(request.authUser?.id, body.content, body.setId);
      if (!set) return reply.status(404).send({ error: "set_not_found" });
      const benchCase = set.cases.find((c) => c.id === body.caseId);
      if (!benchCase) return reply.status(404).send({ error: "case_not_found" });
      const turn = benchCase.turns[body.turnIndex];
      if (!turn) return reply.status(404).send({ error: "turn_not_found" });

      // Only a bench conversation can be graded: this cannot be pointed at a user's run.
      const [run] = await fastify.adminDb
        .select({
          workspaceId: moeRuns.workspaceId,
          workspaceName: workspaces.name,
          tier: moeRuns.tier,
        })
        .from(moeRuns)
        .innerJoin(workspaces, eq(workspaces.id, moeRuns.workspaceId))
        .where(eq(moeRuns.id, body.runId))
        .limit(1);
      if (!run) return reply.status(404).send({ error: "run_not_found" });
      if (!run.workspaceName.startsWith(BENCH_WORKSPACE_PREFIX)) {
        return reply.status(400).send({ error: "not_a_bench_workspace" });
      }
      // The result keeps the tier the run is on. A runner that says another has run the turn on the wrong one.
      const tier = asTier(run.tier) ?? DEFAULT_TIER;
      if (body.tier && body.tier !== tier) {
        return reply.status(409).send({ error: "tier_mismatch", runTier: tier });
      }

      const hasRows = async (): Promise<{ any: boolean; done: boolean }> => {
        const [r] = await fastify.adminDb
          .select({
            n: sql<number>`count(*)::int`,
            done: sql<boolean>`coalesce(bool_or(${moeRunSteps.kind} = 'done'), false)`,
          })
          .from(moeRunSteps)
          // The turn box (seq 0) is kept with tracing off too: it is not the record.
          .where(
            and(
              eq(moeRunSteps.runId, body.runId),
              eq(moeRunSteps.roundId, body.roundId),
              gt(moeRunSteps.seq, 0)
            )
          );
        return { any: (r?.n ?? 0) > 0, done: r?.done === true };
      };

      let state = await hasRows();
      // Tracing is off and nothing was recorded: there is nothing to grade.
      if (!state.any && !traceOn()) return reply.status(409).send({ error: "trace_off" });
      // The record's last row is written after the stream ends: wait for it, then grade what there is.
      const deadline = Date.now() + waitMs;
      while (!state.done && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, pollMs));
        state = await hasRows();
      }

      const loaded = await loadGradeInput(fastify.adminDb, {
        runId: body.runId,
        roundId: body.roundId,
        ...(body.jobId ? { jobId: body.jobId } : {}),
        ...(body.signOff ? { signOff: body.signOff } : {}),
      });
      // The post-turn records and the LLM grader's verdicts on `judge` rows (nothing is read or called without them).
      const extras = await extrasFor(
        fastify.adminDb,
        { runId: body.runId, roundId: body.roundId, input: loaded.input, renders: thumbDeps },
        turn.expect
      );
      const result = grade({ ...loaded.input, ...extras }, turn.expect);
      const judgeUsd = (extras.judged ?? []).reduce((n, j) => n + j.usd, 0);

      const values = {
        batchId: body.batchId,
        setId: set.id,
        setVersion: set.version,
        caseId: benchCase.id,
        turnIndex: body.turnIndex,
        runId: body.runId,
        roundId: body.roundId,
        workspaceId: run.workspaceId,
        passed: result.passed,
        checks: result.checks,
        usd: result.usd.toFixed(6),
        ms: Math.max(0, Math.round(result.ms)),
        tier,
        createdBy: request.authUser?.id ?? null,
      };
      // A re-grade of the same turn replaces its row.
      const [saved] = await fastify.adminDb
        .insert(moeBenchResults)
        .values(values)
        .onConflictDoUpdate({
          target: [
            moeBenchResults.runId,
            moeBenchResults.roundId,
            moeBenchResults.caseId,
            moeBenchResults.turnIndex,
          ],
          set: { ...values, createdAt: new Date() },
        })
        .returning({ id: moeBenchResults.id });

      const out: BenchGradeResponse = {
        resultId: saved!.id,
        passed: result.passed,
        checks: result.checks,
        usd: result.usd,
        ms: result.ms,
        tier,
        ...(extras.judged?.length ? { judgeUsd: Math.round(judgeUsd * 1e6) / 1e6 } : {}),
      };
      return reply.send(out);
    }
  );

  /* ── GET /admin/moe/bench/batches ──────────────────────────── */
  fastify.get(
    "/admin/moe/bench/batches",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.moe_bench.batches.list" }) },
    async (request, reply) => {
      const parsed = batchesQuerySchema.safeParse(request.query);
      if (!parsed.success) return reply.status(400).send({ error: "invalid_query" });
      const setFilter = parsed.data.setId ? sql`WHERE set_id = ${parsed.data.setId}` : sql``;
      const res = await fastify.adminDb.execute(sql`
        SELECT
          batch_id,
          (array_agg(set_id))[1]            AS set_id,
          max(created_at)                   AS created_at,
          (count(*) FILTER (WHERE passed))::int AS passed,
          count(*)::int                     AS total,
          -- Turns that did not pass only because the grader gave no verdict on a check (a grader error, not a fail).
          (count(*) FILTER (
            WHERE NOT passed
              AND jsonb_path_exists(checks, '$[*] ? (@.ungraded == true)')
              AND NOT jsonb_path_exists(checks, '$[*] ? (@.pass == false && (!exists(@.ungraded) || @.ungraded == false))')
          ))::int                           AS not_graded,
          coalesce(sum(usd), 0)             AS usd,
          coalesce(sum(ms), 0)              AS ms,
          max(tier)                         AS tier
        FROM moe_bench_results
        ${setFilter}
        GROUP BY batch_id
        ORDER BY max(created_at) DESC
        LIMIT 20
      `);
      const batches: BenchBatchSummary[] = rowsOf<{
        batch_id: string;
        set_id: string;
        created_at: unknown;
        passed: number;
        total: number;
        not_graded: number;
        usd: unknown;
        ms: unknown;
        tier: string | null;
      }>(res).map((r) => ({
        batchId: r.batch_id,
        setId: r.set_id,
        createdAt: iso(r.created_at),
        passed: num(r.passed),
        total: num(r.total),
        notGraded: num(r.not_graded),
        usd: num(r.usd),
        ms: num(r.ms),
        // max() of the tier names: 'serious' sorts after 'casual', so a batch that mixes tiers reads as serious.
        tier: asTier(r.tier) ?? DEFAULT_TIER,
      }));
      return reply.send({ batches });
    }
  );

  /* ── GET /admin/moe/bench/results ──────────────────────────── */
  fastify.get(
    "/admin/moe/bench/results",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.results.list",
        getMetadata: (req) => ({ batchId: (req.query as { batchId?: string }).batchId ?? null }),
      }),
    },
    async (request, reply) => {
      const parsed = resultsQuerySchema.safeParse(request.query);
      if (!parsed.success) return reply.status(400).send({ error: "invalid_query" });
      const rows = await fastify.adminDb
        .select()
        .from(moeBenchResults)
        .where(eq(moeBenchResults.batchId, parsed.data.batchId))
        .orderBy(moeBenchResults.createdAt, moeBenchResults.turnIndex);
      const results: BenchResultRow[] = rows.map((r) => ({
        id: r.id,
        batchId: r.batchId,
        setId: r.setId,
        setVersion: r.setVersion,
        caseId: r.caseId,
        turnIndex: r.turnIndex,
        runId: r.runId,
        roundId: r.roundId,
        workspaceId: r.workspaceId,
        passed: r.passed,
        checks: (Array.isArray(r.checks) ? r.checks : []) as BenchResultRow["checks"],
        usd: num(r.usd),
        ms: r.ms,
        tier: asTier(r.tier) ?? DEFAULT_TIER,
        createdAt: r.createdAt.toISOString(),
      }));
      // What each graded turn ran on (drafts or not, which version and keys) and the file job it led to, as the runs
      // list reads them from the turn's own record: one read for the whole batch.
      const turns = results.length
        ? await listTurns(fastify.adminDb, {
            limit: results.length,
            roundIds: [...new Set(results.map((r) => r.roundId))],
          })
        : [];
      const turnOf = new Map(turns.map((t) => [`${t.runId}:${t.roundId}`, t]));
      for (const r of results) {
        const t = turnOf.get(`${r.runId}:${r.roundId}`);
        if (!t) continue;
        r.content = t.content ?? null;
        if (t.result?.file?.kind === "job") r.jobId = t.result.file.id;
      }
      return reply.send({ results });
    }
  );

  /* ── GET /admin/moe/bench/runs/:runId/turns/:roundId/box ───── */
  // H6: one turn's box. Opens any chat's turn, on the live-named service too (the lead's decision of 30 Oct, approved by
  // Joshua with "every live turn can be diagnosed and replayed"): admin-only, and audited because both turn-box reads
  // are in SENSITIVE_READ_ACTIONS (lib/admin/require-platform-admin.ts; the Bench's other reads are GETs and are not
  // audited). The steps stay bench-only on live.
  fastify.get(
    "/admin/moe/bench/runs/:runId/turns/:roundId/box",
    {
      config: BENCH_READ_LIMIT,
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.turn_box.view",
        getMetadata: (req) => ({
          runId: (req.params as { runId?: string }).runId ?? null,
          roundId: (req.params as { roundId?: string }).roundId ?? null,
        }),
      }),
    },
    async (request, reply) => {
      const params = turnParamsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_request" });
      const body = await turnBoxOf(fastify.adminDb, params.data.runId, params.data.roundId);
      if (!body) return reply.status(404).send({ error: "turn_not_found" });
      return reply.send(body);
    }
  );

  /* ── GET /admin/moe/bench/chats/:chatId/boxes ──────────────── */
  fastify.get(
    "/admin/moe/bench/chats/:chatId/boxes",
    {
      config: BENCH_READ_LIMIT,
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.turn_box.list",
        getMetadata: (req) => ({ chatId: (req.params as { chatId?: string }).chatId ?? null }),
      }),
    },
    async (request, reply) => {
      const params = chatParamsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_request" });
      const turns = await boxTurnsOf(fastify.adminDb, params.data.chatId);
      const body: BenchBoxTurnsResponse = { chatId: params.data.chatId, turns };
      return reply.send(body);
    }
  );

  /* ── POST /admin/moe/bench/runs/:runId/turns/:roundId/eval-draft ── */
  // H6: "Make an eval from this turn". The turn's box becomes one case at the end of the caller's draft of the golden
  // conversations (their draft if they have one, else the published set): drafted only, published the usual way.
  fastify.post(
    "/admin/moe/bench/runs/:runId/turns/:roundId/eval-draft",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_bench.turn_box.eval_draft",
        getMetadata: (req) => ({
          runId: (req.params as { runId?: string }).runId ?? null,
          roundId: (req.params as { roundId?: string }).roundId ?? null,
        }),
      }),
    },
    async (request, reply) => {
      const params = turnParamsSchema.safeParse(request.params);
      const userId = request.authUser?.id;
      if (!params.success || !userId) return reply.status(400).send({ error: "invalid_request" });
      const { runId, roundId } = params.data;
      const box = await readTurnBox(fastify.adminDb, runId, roundId);
      if (!box) return reply.status(404).send({ error: "no_box" });
      const setId = goldenSet.id;
      const current = await setInScope(userId, "draft", setId);
      if (!current) return reply.status(404).send({ error: "set_not_found" });
      const { set, caseId } = withCaseFrom(current, box, { runId, roundId });
      if (!storedSetSchema(setId).safeParse(set).success)
        return reply.status(422).send({ error: "invalid_case" });
      const key = storedSetKey(setId);
      const saved = await saveDraft(fastify.adminDb, userId, key, { value: set });
      if (!saved.ok)
        return reply
          .status(saved.status)
          .send({ error: saved.error, ...(saved.tests ? { tests: saved.tests } : {}) });
      const body: BenchEvalDraftResponse = { key, setId, caseId };
      return reply.send(body);
    }
  );
}
