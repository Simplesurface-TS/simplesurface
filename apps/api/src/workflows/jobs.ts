/**
 * A workflow run as a background job (scope R5; CEO rulings of 22 Oct).
 *
 *   offer   Moe called a job-mode workflow: the steps above its Gate ran inside Moe's turn (billed on that turn) and the
 *           Start card waits (status `offered`). Nothing else runs until the analyst presses Start: a typed "go" never
 *           starts a job.
 *   start   startWorkflowJob: only the job's owner (who is charged, so the balance gate is theirs), limits (per
 *           server, per person, per company: bench settings; company wording only for a company), the sign-off when
 *           the card asked for one, the balance gate at the job's cap, then `running` (a new session) and the steps
 *           below the Gate run in the API's background.
 *   run     heartbeat every 15 s (setting:jobs.heartbeat_ms) saves the spend and reads Stop, so Stop works from any
 *           instance; the runner saves its state after every step and item; the cap is the runner's.
 *   end     ONE ledger line per session (CEO, 22 Oct: "you pay what is easiest for us to calculate"): everything
 *           metered after the Gate up to the stop, failure or end, at cost + the billing margin (settle), never above
 *           the cap; the end line says what was charged.
 *   resume  "Start the rest": the same row starts again (a new session); what was charged before is not charged
 *           twice (billed_provider_usd).
 *   stale   a running job whose beat is old (setting:jobs.stale_ms) was cut off by a restart: everything metered up
 *           to its last beat is charged and it reads "interrupted", ready to start the rest.
 *
 * Everything here takes a `WorkflowJobServices`, so it is tested without a database or a model.
 */
import {
  costText,
  unrecordedText,
  type WorkflowItemResult,
  type WorkflowRunState,
} from "@simplesurface/shared";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { workflowJobs, type WorkflowJobRow } from "../db/schema.js";
import { withRLS } from "../db/with-rls.js";
import { isUniqueViolation } from "../db/pg-error.js";
import { sanitizeForJsonb } from "../lib/sanitize-jsonb.js";
import type { Tier } from "../moe-next/models.js";
import type { TurnRecord } from "../moe-next/trace.js";
import { heartbeatMs, staleAfterMs } from "../lib/file-jobs.js";
import { withMeteringRetry } from "../lib/credits/metering-write-guard.js";
import { currentScope, liveScope, withContentScope } from "../moe-content/store.js";
import { jobContentOf, type ContentScope, type JobContent } from "../moe-content/scope.js";
import type { RunPlace } from "./catalogue/handoffs.js";
import { runWorkflow, type RunOutcome } from "./runner.js";
import { wfCopy, wfSetting } from "./keys.js";
import { moneyLines } from "../moe-content/money.js";

export const WORKFLOW_JOB_STATUSES = [
  "offered",
  "running",
  "done",
  "failed",
  "stopped",
  "capped",
  "interrupted",
  "declined",
] as const;
export type WorkflowJobStatus = (typeof WORKFLOW_JOB_STATUSES)[number];
/** The statuses Start may begin from: the card, or an end that has items left ("Start the rest"). */
const STARTABLE = new Set<WorkflowJobStatus>([
  "offered",
  "stopped",
  "failed",
  "capped",
  "interrupted",
]);

export type WorkflowJobDetail = {
  title: string;
  units?: { one: string; many: string };
  /** The line the chat shows when it ended (what was kept and what was charged). */
  line?: string | null;
  /** What the hand-off said (a document filed, Moe's text). */
  result?: { text: string; data?: unknown } | null;
  progress?: { done: number; total: number; failed: number; running: number } | null;
  signOff?: boolean;
  seconds?: number | null;
  /** When the session running now began (ms). */
  startedAt?: number;
  /** The content it was offered under (as file jobs pin theirs): every session runs in it, on any instance. */
  content?: JobContent;
  /** Settle failed twice: the line says so, and `owedUsd` is what it would have charged. */
  settlementFailed?: boolean;
  owedUsd?: number;
};

export type WorkflowJobRecord = {
  id: string;
  workspaceId: string;
  userId: string;
  orgId: string | null;
  threadId: string;
  workflowId: string;
  tier: Tier;
  status: WorkflowJobStatus;
  session: number;
  input: unknown;
  definition: unknown;
  state: WorkflowRunState;
  estimateUsd: number;
  capUsd: number;
  spentUsd: number;
  billedProviderUsd: number;
  chargedUsd: number;
  stopRequested: boolean;
  heartbeatAt: Date | null;
  detail: WorkflowJobDetail;
  createdAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
};

export type NewWorkflowJob = Omit<
  WorkflowJobRecord,
  | "id"
  | "session"
  | "spentUsd"
  | "billedProviderUsd"
  | "chargedUsd"
  | "stopRequested"
  | "heartbeatAt"
  | "createdAt"
  | "updatedAt"
  | "finishedAt"
>;

export type WorkflowJobPatch = Partial<
  Pick<
    WorkflowJobRecord,
    | "status"
    | "state"
    | "spentUsd"
    | "billedProviderUsd"
    | "chargedUsd"
    | "finishedAt"
    | "heartbeatAt"
    | "stopRequested"
    | "session"
  >
> & { detail?: Partial<WorkflowJobDetail> };

export interface WorkflowJobStore {
  insert(row: NewWorkflowJob): Promise<WorkflowJobRecord>;
  get(id: string): Promise<WorkflowJobRecord | null>;
  /** True when a row changed; with `ifStatus`, only a row in one of those statuses. */
  update(id: string, patch: WorkflowJobPatch, ifStatus?: WorkflowJobStatus[]): Promise<boolean>;
  /** Start: from a startable status to running, a new session. "running" when the chat already has one running. */
  claim(id: string, from: WorkflowJobStatus[]): Promise<WorkflowJobRecord | "running" | null>;
  /** The heartbeat: saves the spend; null when the job is no longer running. */
  beat(id: string, spentUsd: number): Promise<{ stopRequested: boolean } | null>;
  requestStop(id: string): Promise<boolean>;
  /** Jobs running now (a beat within the stale window) for this person, or this company. */
  countRunning(by: { userId: string } | { orgId: string }, freshAfter: Date): Promise<number>;
}

export type WorkflowJobLog = {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
};

export type WorkflowJobServices = {
  store: WorkflowJobStore;
  /**
   * The balance gate for this much provider cost (the job's cap), for work in this workspace (K6: who pays follows its
   * pay switch): `body` is its 402 reply.
   */
  gate(
    providerUsd: number,
    workspaceId: string
  ): Promise<{ ok: true } | { ok: false; body: Record<string, unknown> }>;
  /**
   * The one ledger line of a session: `providerUsd` (what it metered) charged at the billing margin. Returns what it
   * charged the analyst (US$) and whether the account is charged at all (false: an admin, a free domain or no account,
   * charged 0 and the line says "· not charged"). Idempotency key: workflow-job:<id>:<session>.
   */
  settle(
    job: WorkflowJobRecord,
    providerUsd: number
  ): Promise<{ chargedUsd: number; charged: boolean }>;
  /** What `providerUsd` of provider cost is charged at, at the margin settle applies (the sign-off line's cap). */
  price(providerUsd: number): Promise<number>;
  /** Where the hand-offs write (the chat, its workspace, the services the writers use). */
  place(job: WorkflowJobRecord): RunPlace;
  record?: (job: WorkflowJobRecord) => Promise<TurnRecord>;
  /** A draft job's scope: that admin's drafts, read again (moe-content/scope.ts scopeForJob). */
  draftScope?: (stored: JobContent) => Promise<ContentScope>;
  /** deep-research: the source-quality lookup for gather, loaded once per run. */
  sourceTiers?: () => Promise<(url: string) => "standard" | "soft_deny" | "low_quality">;
  log: WorkflowJobLog;
  now(): Date;
  heartbeatMs?: number;
};

/* ───────────────────────── settings ───────────────────────── */

// The file jobs' settings (setting:jobs.heartbeat_ms, setting:jobs.stale_ms): one heartbeat and staleness for both.
const heartbeatSetting = () => heartbeatMs();
const staleSetting = () => staleAfterMs();

/* ───────────────────────── billing (pure) ───────────────────────── */

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** The index of the Gate in the definition's step order (the steps after it are the job's). -1 when none. */
function gateIndex(definition: unknown): number {
  const steps = (definition as { steps?: { block?: unknown }[] } | null)?.steps;
  return Array.isArray(steps) ? steps.findIndex((s) => s?.block === "gate") : -1;
}

const finished = (i: WorkflowItemResult) => i.status === "done" || i.status === "partial";

/**
 * What a job charges for (provider US$; CEO, 22 Oct): everything metered after the Gate, finished or not (the steps
 * before it were billed on Moe's turn). Never above the cap.
 */
export function meteredUsd(job: WorkflowJobRecord): number {
  return round6(Math.max(0, Math.min(job.capUsd, job.state.spentUsd) - preGateUsd(job)));
}

/** Finished and all items over the job's fan-outs (the "9 of 20 sections" counts). */
export function itemCounts(state: WorkflowRunState): {
  kept: number;
  total: number;
  failed: number;
} {
  let kept = 0;
  let total = 0;
  let failed = 0;
  for (const r of Object.values(state.steps))
    for (const i of r.items ?? []) {
      total++;
      if (finished(i)) kept++;
      if (i.status === "failed") failed++;
    }
  return { kept, total, failed };
}

const usdWords = (n: number) => `$${n.toFixed(2)}`;
function elapsedWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * The ended line: what was kept and what it cost, in the bench's copy (copy:wf.*). `{{cost}}` is the house text
 * (money M1: "12¢", "12¢ · not charged", or the line of a charge that didn't save); `{{charged}}` is still filled with
 * the dollar amount, so a Bench edit written for it keeps working until it is republished.
 */
export function endedLine(
  status: WorkflowJobStatus,
  o: {
    state: WorkflowRunState;
    chargedUsd: number;
    /** What the session cost at our prices: what was charged, or what it would have cost when not charged. */
    costUsd?: number;
    /** False on an account never charged; absent means charged. */
    charged?: boolean;
    /** The charge could not be written: the line names what it cost and says so. */
    unrecordedUsd?: number;
    units?: { one: string; many: string };
    why?: string | null;
    elapsedMs: number;
  }
): string {
  const c = itemCounts(o.state);
  const many = o.units?.many ?? "items";
  const charged = usdWords(o.chargedUsd);
  const lines = moneyLines();
  // The templates put their own full stop after {{cost}}: the didn't-save sentence goes in without its own.
  const cost =
    o.unrecordedUsd !== undefined
      ? unrecordedText(o.unrecordedUsd, lines).replace(/\.\s*$/, "")
      : costText(o.costUsd ?? o.chargedUsd, o.charged ?? true, lines);
  switch (status) {
    case "done": {
      const done = wfCopy("DONE", {
        done: c.kept,
        total: c.total,
        units: many,
        elapsed: elapsedWords(o.elapsedMs),
        charged,
        cost,
      });
      return c.failed
        ? `${done} ${wfCopy("SOME_FAILED", { failed: c.failed, total: c.total, units: many, why: o.why ?? "they ran into a problem" })}`
        : done;
    }
    case "stopped":
      return wfCopy("STOPPED", { kept: c.kept, units: many, charged, cost });
    case "capped":
      return wfCopy("CAPPED", { kept: c.kept, units: many, charged, cost });
    case "interrupted":
      return wfCopy("RESTARTED", { kept: c.kept, units: many, charged, cost });
    default:
      return wfCopy("FAILED", {
        why: o.why ?? "a step failed",
        kept: c.kept,
        units: many,
        charged,
        cost,
      });
  }
}

/* ───────────────────────── offer ───────────────────────── */

/** Saves the Start card of a job-mode workflow whose offer phase ended at its Gate (`outcome.status === "waiting"`). */
export async function offerWorkflowJob(
  store: WorkflowJobStore,
  o: {
    place: RunPlace & { orgId?: string | null };
    workflowId: string;
    definition: unknown;
    title: string;
    units?: { one: string; many: string };
    input: unknown;
    tier: Tier;
    outcome: RunOutcome;
  }
): Promise<WorkflowJobRecord> {
  const offer = o.outcome.state.offer;
  if (o.outcome.status !== "waiting" || !offer) throw new Error("no Start card to offer");
  return store.insert({
    workspaceId: o.place.workspaceId,
    userId: o.place.userId,
    orgId: o.place.orgId ?? null,
    threadId: o.place.threadId,
    workflowId: o.workflowId,
    tier: o.tier,
    status: "offered",
    input: o.input,
    definition: o.definition,
    state: o.outcome.state,
    estimateUsd: offer.estimateUsd,
    capUsd: offer.capUsd,
    detail: {
      title: o.title,
      ...(o.units ? { units: o.units } : {}),
      signOff: offer.signOff,
      seconds: offer.seconds,
      content: jobContentOf(currentScope() ?? liveScope()),
    },
  });
}

/* ───────────────────────── start / run ───────────────────────── */

export type StartRefusal = {
  status: 402 | 403 | 404 | 409 | 422 | 429 | 503;
  error: string;
  message: string;
  body?: Record<string, unknown>;
};

/** Jobs this process is running: Stop reaches them directly; the per-server limit counts them. */
const live = new Map<string, { controller: AbortController; done: Promise<void> }>();

/** Test hook. */
export function __liveJobsForTests(): ReadonlyMap<string, unknown> {
  return live;
}

export async function startWorkflowJob(
  svc: WorkflowJobServices,
  jobId: string,
  /** `by`: who pressed Start. Only the job's owner may: the owner is charged, so the gate below is theirs. */
  opts: { by: string; acceptSignOff?: boolean }
): Promise<
  { ok: true; job: WorkflowJobRecord; done: Promise<void> } | { ok: false; refusal: StartRefusal }
> {
  const job = await svc.store.get(jobId);
  if (!job) return refuse(404, "not_found", "That job isn't here any more.");
  if (!STARTABLE.has(job.status))
    return job.status === "running"
      ? refuse(409, "running", wfCopy("LIMIT_PERSON"))
      : refuse(409, "not_startable", "This one has finished. Ask Moe for a new one.");
  if (job.userId !== opts.by)
    return refuse(
      403,
      "not_owner",
      "Not started: only the person who asked for this one can start it."
    );
  // Limits: the cheapest first. Company wording only when the person is in a company (orgId), so solo users never
  // see it.
  if (live.size >= wfSetting("jobs.per_instance")) return refuse(503, "busy", wfCopy("BUSY"));
  const freshAfter = new Date(svc.now().getTime() - staleSetting());
  if (
    (await svc.store.countRunning({ userId: job.userId }, freshAfter)) >=
    wfSetting("jobs.per_person")
  )
    return refuse(429, "limit_person", wfCopy("LIMIT_PERSON"));
  if (job.orgId) {
    const n = await svc.store.countRunning({ orgId: job.orgId }, freshAfter);
    if (n >= wfSetting("jobs.per_company"))
      return refuse(429, "limit_company", wfCopy("LIMIT_COMPANY", { count: n }));
  }
  if (job.detail.signOff && !opts.acceptSignOff)
    return refuse(
      422,
      "sign_off_required",
      wfCopy("SIGNOFF_LINE", { cap: usdWords(await svc.price(job.capUsd)) })
    );
  const left = Math.max(0, job.capUsd - job.billedProviderUsd);
  const gate = await svc.gate(left, job.workspaceId);
  if (!gate.ok && gate.body.error === "billing_unavailable")
    return refuse(503, "billing_unavailable", String(gate.body.message ?? ""));
  if (!gate.ok)
    return {
      ok: false,
      refusal: {
        status: 402,
        error: "balance_low",
        // K6 — in a workspace with more than one person, whose balance is empty (copy:collab.LINES).
        message:
          typeof gate.body.message === "string" && gate.body.line
            ? gate.body.message
            : "Add funds to start this.",
        body: gate.body,
      },
    };
  const claimed = await svc.store.claim(jobId, [...STARTABLE]);
  if (claimed === "running") return refuse(409, "running", wfCopy("LIMIT_PERSON"));
  if (!claimed) return refuse(409, "not_startable", "This one has already started.");
  const done = runJobNow(svc, claimed);
  return { ok: true, job: claimed, done };
}

function refuse(status: StartRefusal["status"], error: string, message: string) {
  return { ok: false as const, refusal: { status, error, message } };
}

/**
 * The scope a session runs in: the content the job was offered under. A draft job reads its admin's drafts again; a
 * live one runs on the published content, whoever presses Start; a job with none stored runs in the request's scope.
 */
async function scopeOf(svc: WorkflowJobServices, job: WorkflowJobRecord): Promise<ContentScope> {
  const stored = job.detail.content;
  if (!stored) return currentScope() ?? liveScope();
  if (!stored.draftOf || !svc.draftScope) return liveScope();
  try {
    return await svc.draftScope(stored);
  } catch (err) {
    svc.log.warn({ err, jobId: job.id }, "moe_content.job_drafts_unread");
    return liveScope();
  }
}

function runJobNow(svc: WorkflowJobServices, job: WorkflowJobRecord): Promise<void> {
  const controller = new AbortController();
  const startedAt = svc.now().getTime();
  let spent = job.state.spentUsd ?? 0;
  const beatEvery = svc.heartbeatMs ?? heartbeatSetting();
  const done = (async () => {
    const record = svc.record ? await svc.record(job).catch(() => undefined) : undefined;
    const timer = setInterval(() => {
      void svc.store
        .beat(job.id, spent)
        .then((b) => {
          if (!b || b.stopRequested) controller.abort();
        })
        .catch((err) => svc.log.warn({ err, jobId: job.id }, "workflow job: heartbeat failed"));
    }, beatEvery);
    let outcome: RunOutcome | null = null;
    let threw: unknown = null;
    try {
      const scope = await scopeOf(svc, job);
      outcome = await withContentScope(scope, () =>
        runWorkflow({
          workflowId: job.workflowId,
          definition: job.definition,
          input: job.input,
          tier: job.tier,
          phase: "run",
          state: job.state,
          capUsd: job.capUsd,
          signal: controller.signal,
          place: svc.place(job),
          ...(svc.sourceTiers ? { sourceTiers: svc.sourceTiers } : {}),
          ...(record ? { record } : {}),
          onSpend: (usd) => {
            spent = usd;
          },
          save: async (state) => {
            spent = state.spentUsd;
            await svc.store.update(
              job.id,
              { state: sanitizeForJsonb(state) as WorkflowRunState, spentUsd: state.spentUsd },
              ["running"]
            );
          },
          onProgress: (p) => {
            void svc.store
              .update(
                job.id,
                {
                  detail: {
                    progress: {
                      done: p.done,
                      total: p.total,
                      failed: p.failed,
                      running: p.running,
                    },
                  },
                },
                ["running"]
              )
              .catch(() => {});
          },
        })
      );
    } catch (err) {
      threw = err;
    } finally {
      clearInterval(timer);
    }
    const state = outcome?.state ?? job.state;
    const status: WorkflowJobStatus = outcome
      ? outcome.status === "done"
        ? "done"
        : outcome.status === "waiting"
          ? "failed"
          : outcome.status
      : "failed";
    const why = outcome?.error ?? (threw ? "something went wrong on our side" : null);
    await settleSession(svc, { ...job, state }, status, {
      from: "running",
      why,
      elapsedMs: svc.now().getTime() - startedAt,
      result: outcome?.result ?? null,
    });
    if (threw) svc.log.error({ err: threw, jobId: job.id }, "workflow job: the run threw");
    await record?.finish({ ok: status === "done", stopReason: status }).catch(() => {});
  })().finally(() => live.delete(job.id));
  live.set(job.id, { controller, done });
  return done;
}

/** The log as the metering guard reads it (it logs one structured `moe.metering.write_failed` after its one retry). */
const meterLog = (log: WorkflowJobLog) => ({
  warn: (obj: unknown, msg?: string) => log.warn(obj as object, msg ?? ""),
  error: (obj: unknown, msg?: string) => log.error(obj as object, msg ?? ""),
});

/**
 * Ends a session: charges what was metered and not charged before (one ledger line) and writes the ended line. Used by
 * a run that ends and by the stale sweep. The spend is the larger of the saved state's and the last beat's, so a
 * restart settles everything metered up to its last beat; the state keeps that total, so a resume counts on from it.
 * `from`: the status the row must still be in (running for a run's end; interrupted for the stale sweep, which claims
 * the row first), so an end never overwrites a row that has already ended elsewhere.
 */
async function settleSession(
  svc: WorkflowJobServices,
  ended: WorkflowJobRecord,
  status: WorkflowJobStatus,
  o: {
    from: WorkflowJobStatus;
    why: string | null;
    elapsedMs: number;
    result?: { text: string; data?: unknown } | null;
  }
): Promise<void> {
  const spentUsd = round6(Math.max(ended.state.spentUsd, ended.spentUsd));
  const job = { ...ended, state: { ...ended.state, spentUsd } };
  const newUsd = round6(Math.max(0, meteredUsd(job) - job.billedProviderUsd));
  let charged = 0;
  let billedNow = 0;
  let settlementFailed = false;
  let owedUsd: number | undefined;
  // What the session cost at our prices, for the line, and whether the account is charged (money M1).
  let costUsd = 0;
  let isCharged = true;
  if (newUsd > 0) {
    // One retry (the same idempotency key, so never charged twice), then one structured alert
    // (moe.metering.write_failed). Only a settle that went through counts as billed: one that failed twice stays
    // unbilled (the alert says so), and after a stop or a failure "Start the rest" charges it with the next session.
    const settled = await withMeteringRetry(
      () => svc.settle(job, newUsd),
      {
        site: "workflow-jobs.settle",
        operation: `workflow.${job.workflowId}`,
        providerCostUsd: newUsd,
        idempotencyKey: `workflow-job:${job.id}:${job.session}`,
        workspaceId: job.workspaceId,
      },
      meterLog(svc.log)
    );
    if (settled === null) {
      svc.log.error({ jobId: job.id, newUsd }, "workflow job: settlement failed");
      const priced = await svc.price(newUsd).catch(() => 0);
      if (priced > 0) owedUsd = priced;
      settlementFailed = true;
    } else {
      charged = settled.chargedUsd;
      billedNow = newUsd;
      isCharged = settled.charged;
      // Not charged: what it would have cost, through the same margin settle applies.
      costUsd = settled.charged ? settled.chargedUsd : await svc.price(newUsd).catch(() => 0);
    }
  }
  const chargedUsd = round6(job.chargedUsd + charged);
  // A charge that did not save says so, with what it cost: the owed amount is never passed off as "nothing charged".
  const line = endedLine(status, {
    state: job.state,
    chargedUsd: charged,
    costUsd,
    charged: isCharged,
    ...(settlementFailed && owedUsd ? { unrecordedUsd: owedUsd } : {}),
    ...(job.detail.units ? { units: job.detail.units } : {}),
    why: o.why,
    elapsedMs: o.elapsedMs,
  });
  const saved = await svc.store.update(
    job.id,
    {
      status,
      state: sanitizeForJsonb(job.state) as WorkflowRunState,
      spentUsd: job.state.spentUsd,
      billedProviderUsd: round6(job.billedProviderUsd + billedNow),
      chargedUsd,
      finishedAt: svc.now(),
      detail: {
        line,
        result: o.result ?? null,
        progress: null,
        ...(settlementFailed ? { settlementFailed: true, ...(owedUsd ? { owedUsd } : {}) } : {}),
      },
    },
    [o.from]
  );
  if (!saved)
    svc.log.warn({ jobId: job.id, from: o.from, status }, "workflow job: already ended elsewhere");
}

/** What the steps up to the Gate cost (billed on Moe's turn, never here). */
function preGateUsd(job: WorkflowJobRecord): number {
  const steps = (job.definition as { steps?: { id?: unknown }[] } | null)?.steps ?? [];
  return steps
    .slice(0, gateIndex(job.definition) + 1)
    .reduce((n, s) => n + (job.state.steps[String(s?.id)]?.usd ?? 0), 0);
}

/* ───────────────────────── stop, decline, read, stale ───────────────────────── */

export async function stopWorkflowJob(svc: WorkflowJobServices, jobId: string): Promise<boolean> {
  const asked = await svc.store.requestStop(jobId);
  live.get(jobId)?.controller.abort();
  return asked;
}

export async function declineWorkflowJob(
  svc: WorkflowJobServices,
  jobId: string
): Promise<boolean> {
  return svc.store.update(jobId, { status: "declined", finishedAt: svc.now() }, ["offered"]);
}

/** A job as read: a running job whose beat is stale (not in this process) is settled as interrupted first. */
export async function readWorkflowJob(
  svc: WorkflowJobServices,
  jobId: string
): Promise<WorkflowJobRecord | null> {
  const job = await svc.store.get(jobId);
  if (!job || job.status !== "running" || live.has(jobId)) return job;
  const beat = job.heartbeatAt?.getTime() ?? job.updatedAt.getTime();
  if (svc.now().getTime() - beat < staleSetting()) return job;
  // Claim the stale row before settling it, so two readers cannot charge it twice.
  if (!(await svc.store.update(jobId, { status: "interrupted" }, ["running"])))
    return svc.store.get(jobId);
  await settleSession(svc, job, "interrupted", { from: "interrupted", why: null, elapsedMs: 0 });
  return svc.store.get(jobId);
}

/** The jobs whose beat is stale (the boot sweep settles each with its owner's services). */
export async function staleWorkflowJobIds(db: Database, now: Date): Promise<string[]> {
  const rows = await db
    .select({ id: workflowJobs.id })
    .from(workflowJobs)
    .where(
      and(
        eq(workflowJobs.status, "running"),
        lt(workflowJobs.heartbeatAt, new Date(now.getTime() - staleSetting()))
      )
    );
  return rows.map((r) => r.id);
}

/* ───────────────────────── the DB store ───────────────────────── */

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const usd = (n: number) => n.toFixed(6);

function fromRow(r: WorkflowJobRow): WorkflowJobRecord {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    userId: r.userId,
    orgId: r.orgId,
    threadId: r.threadId,
    workflowId: r.workflowId,
    tier: (r.tier === "serious" ? "serious" : "casual") as Tier,
    status: r.status as WorkflowJobStatus,
    session: r.session,
    input: r.input,
    definition: r.definition,
    state: r.state as WorkflowRunState,
    estimateUsd: num(r.estimateUsd),
    capUsd: num(r.capUsd),
    spentUsd: num(r.spentUsd),
    billedProviderUsd: num(r.billedProviderUsd),
    chargedUsd: num(r.chargedUsd),
    stopRequested: r.stopRequested,
    heartbeatAt: r.heartbeatAt,
    detail: (r.detail ?? {}) as WorkflowJobDetail,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    finishedAt: r.finishedAt,
  };
}

function toSet(patch: WorkflowJobPatch): Record<string, unknown> {
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (patch.status !== undefined) set.status = patch.status;
  if (patch.state !== undefined) set.state = patch.state;
  if (patch.spentUsd !== undefined) set.spentUsd = usd(patch.spentUsd);
  if (patch.billedProviderUsd !== undefined) set.billedProviderUsd = usd(patch.billedProviderUsd);
  if (patch.chargedUsd !== undefined) set.chargedUsd = usd(patch.chargedUsd);
  if (patch.finishedAt !== undefined) set.finishedAt = patch.finishedAt;
  if (patch.heartbeatAt !== undefined) set.heartbeatAt = patch.heartbeatAt;
  if (patch.stopRequested !== undefined) set.stopRequested = patch.stopRequested;
  if (patch.session !== undefined) set.session = patch.session;
  if (patch.detail !== undefined)
    set.detail = sql`${workflowJobs.detail} || ${JSON.stringify(sanitizeForJsonb(patch.detail))}::jsonb`;
  return set;
}

/** The store on Postgres, under the caller's RLS view (`ctx`); the sweep passes the admin db and no ctx. */
export function dbWorkflowJobStore(
  db: Database,
  ctx: { userId: string; orgId: string | null } | null
): WorkflowJobStore {
  const run = <T>(fn: (tx: Database) => Promise<T>): Promise<T> =>
    ctx ? withRLS(db, ctx, (tx) => fn(tx as unknown as Database)) : fn(db);
  return {
    async insert(row) {
      const [r] = await run((tx) =>
        tx
          .insert(workflowJobs)
          .values({
            workspaceId: row.workspaceId,
            userId: row.userId,
            orgId: row.orgId,
            threadId: row.threadId,
            workflowId: row.workflowId,
            tier: row.tier,
            status: row.status,
            input: sanitizeForJsonb(row.input) as object,
            definition: sanitizeForJsonb(row.definition) as object,
            state: sanitizeForJsonb(row.state) as object,
            estimateUsd: usd(row.estimateUsd),
            capUsd: usd(row.capUsd),
            detail: sanitizeForJsonb(row.detail) as object,
          })
          .returning()
      );
      return fromRow(r!);
    },
    async get(id) {
      const [r] = await run((tx) =>
        tx.select().from(workflowJobs).where(eq(workflowJobs.id, id)).limit(1)
      );
      return r ? fromRow(r) : null;
    },
    async update(id, patch, ifStatus) {
      const rows = await run((tx) =>
        tx
          .update(workflowJobs)
          .set(toSet(patch))
          .where(
            ifStatus?.length
              ? and(
                  eq(workflowJobs.id, id),
                  sql`${workflowJobs.status} IN (${sql.join(
                    ifStatus.map((s) => sql`${s}`),
                    sql`, `
                  )})`
                )
              : eq(workflowJobs.id, id)
          )
          .returning({ id: workflowJobs.id })
      );
      return rows.length > 0;
    },
    async claim(id, from) {
      try {
        const [r] = await run((tx) =>
          tx
            .update(workflowJobs)
            .set({
              status: "running",
              session: sql`${workflowJobs.session} + 1`,
              stopRequested: false,
              heartbeatAt: new Date(),
              finishedAt: null,
              updatedAt: new Date(),
              detail: sql`${workflowJobs.detail} || ${JSON.stringify({ line: null, startedAt: Date.now() })}::jsonb`,
            })
            .where(
              and(
                eq(workflowJobs.id, id),
                sql`${workflowJobs.status} IN (${sql.join(
                  from.map((s) => sql`${s}`),
                  sql`, `
                )})`
              )
            )
            .returning()
        );
        return r ? fromRow(r) : null;
      } catch (err) {
        if (isUniqueViolation(err)) return "running";
        throw err;
      }
    },
    async beat(id, spentUsd) {
      const [r] = await run((tx) =>
        tx
          .update(workflowJobs)
          .set({ heartbeatAt: new Date(), spentUsd: usd(spentUsd), updatedAt: new Date() })
          .where(and(eq(workflowJobs.id, id), eq(workflowJobs.status, "running")))
          .returning({ stopRequested: workflowJobs.stopRequested })
      );
      return r ? { stopRequested: r.stopRequested } : null;
    },
    async requestStop(id) {
      const rows = await run((tx) =>
        tx
          .update(workflowJobs)
          .set({ stopRequested: true, updatedAt: new Date() })
          .where(and(eq(workflowJobs.id, id), eq(workflowJobs.status, "running")))
          .returning({ id: workflowJobs.id })
      );
      return rows.length > 0;
    },
    async countRunning(by, freshAfter) {
      // Under the caller's view (RLS): the person's own running jobs exactly; a company's, in the workspaces the person
      // belongs to (it may under-count a company's jobs elsewhere, so the company limit can let more through, never fewer).
      const [r] = await run((tx) =>
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(workflowJobs)
          .where(
            and(
              eq(workflowJobs.status, "running"),
              // gt(), not a raw sql template: the column maps the Date (a raw template sends it unserialised).
              gt(workflowJobs.heartbeatAt, freshAfter),
              "userId" in by ? eq(workflowJobs.userId, by.userId) : eq(workflowJobs.orgId, by.orgId)
            )
          )
      );
      return r?.n ?? 0;
    },
  };
}

/* ───────────────────────── an in-memory store (tests) ───────────────────────── */

export function memoryWorkflowJobStore(now: () => Date = () => new Date()): WorkflowJobStore & {
  rows: Map<string, WorkflowJobRecord>;
} {
  const rows = new Map<string, WorkflowJobRecord>();
  let n = 0;
  const clone = (r: WorkflowJobRecord) => structuredClone(r);
  return {
    rows,
    async insert(row) {
      const id = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
      const r: WorkflowJobRecord = {
        ...structuredClone(row),
        id,
        session: 0,
        spentUsd: 0,
        billedProviderUsd: 0,
        chargedUsd: 0,
        stopRequested: false,
        heartbeatAt: null,
        createdAt: now(),
        updatedAt: now(),
        finishedAt: null,
      };
      rows.set(id, r);
      return clone(r);
    },
    async get(id) {
      const r = rows.get(id);
      return r ? clone(r) : null;
    },
    async update(id, patch, ifStatus) {
      const r = rows.get(id);
      if (!r || (ifStatus && !ifStatus.includes(r.status))) return false;
      const { detail, ...rest } = patch;
      Object.assign(r, structuredClone(rest), { updatedAt: now() });
      if (detail) r.detail = { ...r.detail, ...structuredClone(detail) };
      return true;
    },
    async claim(id, from) {
      const r = rows.get(id);
      if (!r || !from.includes(r.status)) return null;
      if (
        [...rows.values()].some(
          (x) => x.id !== id && x.threadId === r.threadId && x.status === "running"
        )
      )
        return "running";
      Object.assign(r, {
        status: "running",
        session: r.session + 1,
        stopRequested: false,
        heartbeatAt: now(),
        finishedAt: null,
        updatedAt: now(),
      });
      r.detail = { ...r.detail, line: null, startedAt: now().getTime() };
      return clone(r);
    },
    async beat(id, spentUsd) {
      const r = rows.get(id);
      if (!r || r.status !== "running") return null;
      r.heartbeatAt = now();
      r.spentUsd = spentUsd;
      return { stopRequested: r.stopRequested };
    },
    async requestStop(id) {
      const r = rows.get(id);
      if (!r || r.status !== "running") return false;
      r.stopRequested = true;
      return true;
    },
    async countRunning(by, freshAfter) {
      return [...rows.values()].filter(
        (r) =>
          r.status === "running" &&
          (r.heartbeatAt?.getTime() ?? 0) > freshAfter.getTime() &&
          ("userId" in by ? r.userId === by.userId : r.orgId === by.orgId)
      ).length;
    },
  };
}
