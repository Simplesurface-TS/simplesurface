/**
 * Workflow jobs from the chat (feat/workflows; workflows/jobs.ts runs them). The Start card is the file offer card,
 * generalised (web components/moe/files/start-card.tsx); Moe is the one run surface and a job starts from its Start
 * button only.
 *
 *   GET  /moe/workflows/jobs/:jobId          → WorkflowJobView (polled by the card; a stale running job is settled)
 *   POST /moe/workflows/jobs/:jobId/start    { acceptSignOff?, bench? } → WorkflowJobView (201) | 402 | 403 | 404 | 409 | 422 | 429 | 503
 *   POST /moe/workflows/jobs/:jobId/stop                               → WorkflowJobView
 *   POST /moe/workflows/jobs/:jobId/decline                            → WorkflowJobView ("Not now")
 *
 * Reading needs workspace membership; starting, stopping and declining need editor rights (a job writes into the
 * workspace and costs money), and only the job's owner may start it (403 not_owner): the job's ledger line is its
 * owner's, whoever settles it, so the balance gate at Start is the owner's too.
 *
 * Also here: the writers a hand-off uses (thin adapters over the existing makers) and the boot sweep.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Database } from "../../db/index.js";
import { withRLS } from "../../db/with-rls.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { standaloneCreditGate } from "../../lib/credits/standalone-gate.js";
import { resolvePayer } from "../../lib/credits/payer.js";
import { isUnmeteredUser } from "../../lib/credits/enforcement.js";
import {
  chargeMeteredWork,
  estimateCreditsForCost,
  getBillingPolicy,
  recordUsageEvent,
} from "../../lib/credits/metered-usage.js";
import { workflowJobAsk } from "../../lib/credits/asks.js";
import type { EvidenceStore } from "../../moe-next/evidence.js";
import type { RunPlace, Writers } from "../../workflows/catalogue/handoffs.js";
import {
  dbWorkflowJobStore,
  declineWorkflowJob,
  readWorkflowJob,
  startWorkflowJob,
  staleWorkflowJobIds,
  stopWorkflowJob,
  type WorkflowJobRecord,
  type WorkflowJobServices,
} from "../../workflows/jobs.js";
import { itemCounts } from "../../workflows/jobs.js";
import { wfCopy } from "../../workflows/keys.js";
// The catalogue entries other modules own (L3's Check targets), registered at startup.
import "../../workflows/boot.js";
import { sourceTierLookup } from "../../deep-research/source-tiers.js";
import { createFiler } from "./file.js";
import { inProcessFilingPort } from "./file-doc-port.js";
import { makeFileOffer } from "./files.js";
import {
  appendMessage,
  type MessageSegmentFileOffer,
  type MessageSegmentWorkflowJob,
  type RunPersistContext,
} from "./persistence.js";
import type { Tier } from "../../moe-next/models.js";
import type { TurnRecord } from "../../moe-next/trace.js";
import type { PlaceOnCanvas } from "../../moe-next/canvas.js";
import { workflowTools } from "../../workflows/moe-tool.js";
import { offerWorkflowJob } from "../../workflows/jobs.js";
import { putContent } from "./put-in-report.js";
import { loadThread } from "./update-store.js";
import { inContentScope, jobDraftScope, type WorkspaceOf } from "./content-scope.js";
import { eq } from "drizzle-orm";
import { workflowJobs } from "../../db/schema.js";

type Ctx = RunPersistContext & { orgRole?: string | null };

/** What the card reads. Never the items' bodies: the card shows counts, lines and the result's place. */
export type WorkflowJobView = {
  id: string;
  threadId: string;
  status: WorkflowJobRecord["status"];
  title: string;
  units: { one: string; many: string };
  /** The Start card: how many items, about how long, and the sign-off (the cap shows only then, as charged). */
  items: number;
  seconds: number | null;
  signOff: { capUsd: number } | null;
  progress: { done: number; total: number; failed: number; running: number } | null;
  kept: number;
  total: number;
  chargedUsd: number;
  line: string | null;
  /** The Start card's words (copy:wf.START_*, SIGNOFF_LINE): bench content, filled here. */
  card: { title: string; line: string; signOff: string | null; button: string };
  /** While it runs: the progress line (copy:wf.PROGRESS). */
  progressLine: string | null;
  result: { text: string; documentId?: string | null } | null;
  startedAt: number | null;
  createdAt: string;
};

const usdWords = (n: number) => `$${n.toFixed(2)}`;
const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * `signOffUsd`: what the job is charged at its cap (svc.price of the provider cap, the margin settle applies), shown
 * on the sign-off; the provider cap itself is never shown.
 */
export function toWorkflowJobView(
  j: WorkflowJobRecord,
  signOffUsd: number | null,
  now = Date.now()
): WorkflowJobView {
  const c = itemCounts(j.state);
  const units = j.detail.units ?? { one: "item", many: "items" };
  const items = j.state.offer?.items ?? 0;
  const minutes = Math.max(1, Math.round((j.detail.seconds ?? 0) / 60));
  const p = j.detail.progress;
  const data = j.detail.result?.data as { documentId?: string } | undefined;
  return {
    id: j.id,
    threadId: j.threadId,
    status: j.status,
    title: j.detail.title,
    units: j.detail.units ?? { one: "item", many: "items" },
    items: j.state.offer?.items ?? 0,
    seconds: j.detail.seconds ?? null,
    signOff: j.detail.signOff && signOffUsd !== null ? { capUsd: signOffUsd } : null,
    progress: j.status === "running" ? (j.detail.progress ?? null) : null,
    kept: c.kept,
    total: c.total,
    chargedUsd: j.chargedUsd,
    line: j.detail.line ?? null,
    card: {
      title: wfCopy("START_TITLE", { title: j.detail.title }),
      line: wfCopy("START_LINE", {
        count: items,
        units: items === 1 ? units.one : units.many,
        minutes,
      }),
      signOff:
        j.detail.signOff && signOffUsd !== null
          ? wfCopy("SIGNOFF_LINE", { cap: usdWords(signOffUsd) })
          : null,
      button: wfCopy("START_BUTTON"),
    },
    progressLine:
      j.status === "running"
        ? wfCopy("PROGRESS", {
            total: p?.total ?? items,
            units: units.many,
            done: p?.done ?? c.kept,
            elapsed: clock(now - (j.detail.startedAt ?? now)),
          })
        : null,
    result: j.detail.result
      ? { text: j.detail.result.text, ...(data?.documentId ? { documentId: data.documentId } : {}) }
      : null,
    startedAt: j.detail.startedAt ?? null,
    createdAt: j.createdAt.toISOString(),
  };
}

/* ───────────────────────── the writers: thin adapters over the existing makers ───────────────────────── */

/**
 * The makers a hand-off writes through, for one chat: the document maker (a new document), the filing engine (the
 * chat's document), the Document Engine's offer (slides, a file). The canvas is the turn's placer, so the orchestrator
 * adds it; a job has none. `onFileOffer` puts an offer's card in the chat (default: a new message carrying it).
 */
export function workflowWriters(
  fastify: FastifyInstance,
  request: FastifyRequest,
  ctx: Ctx,
  threadId: string,
  more: {
    canvas?: Writers["canvas"];
    onFileOffer?: (offerId: string) => void | Promise<void>;
  } = {}
): Writers {
  const filer = createFiler(fastify);
  return {
    async newDocument(title, markdown) {
      const thread = await loadThread(fastify.db, ctx, threadId);
      if (!thread) throw new Error("the chat is gone");
      const made = await inProcessFilingPort(fastify, request).createSimpleDocFromMarkdown(
        thread.workspaceId,
        title,
        markdown
      );
      if (!made.ok) throw new Error("the document could not be made");
      return { documentId: made.documentId, title };
    },
    async intoChatDocument(markdown: string, title: string, ev: EvidenceStore) {
      const thread = await loadThread(fastify.db, ctx, threadId);
      if (!thread) throw new Error("the chat is gone");
      const out = await filer.queue.run(thread.id, () =>
        putContent(fastify, filer, request, {
          thread,
          content: markdown,
          title,
          part: null,
          ev,
          message: title,
          openDocumentId: null,
        })
      );
      return { line: out.line };
    },
    ...(more.canvas ? { canvas: more.canvas } : {}),
    async offerFile(format) {
      const offer = await makeFileOffer(fastify, ctx, threadId, format);
      if (!("offerId" in offer)) return { line: offer.message };
      if (more.onFileOffer) await more.onFileOffer(offer.offerId);
      else
        await appendMessage(fastify.db, ctx, {
          runId: threadId,
          role: "assistant",
          segments: [{ type: "file_offer", offerId: offer.offerId }],
        });
      return { line: "An offer for the file is under the answer; it starts from its own button." };
    },
  };
}

/* ───────────────────────── services on Postgres ───────────────────────── */

/**
 * The job's services. Billing is always the job OWNER's (its row's user and company), whoever's request settles it (a
 * colleague's poll of a stale job, the boot sweep). `request` (the Start request) gives the writers their caller.
 */
export function dbWorkflowJobServices(
  fastify: FastifyInstance,
  ctx: Ctx | null,
  request?: FastifyRequest
): WorkflowJobServices {
  const owner = (job: WorkflowJobRecord): Ctx => ({ userId: job.userId, orgId: job.orgId });
  return {
    store: dbWorkflowJobStore(fastify.db, ctx),
    draftScope: jobDraftScope(fastify),
    async gate(providerUsd, workspaceId) {
      if (!ctx) return { ok: true };
      const credits = estimateCreditsForCost(
        providerUsd,
        await getBillingPolicy(fastify.db)
      ).credits;
      let body: Record<string, unknown> = {};
      const capture = {
        status() {
          return capture;
        },
        send(b: Record<string, unknown>) {
          body = b ?? {};
          return capture;
        },
      };
      const ok = await standaloneCreditGate(
        fastify,
        capture as unknown as FastifyReply,
        ctx.userId,
        ctx.orgId,
        credits,
        ctx.orgRole ?? null,
        workspaceId
      );
      // Any refusal stops it: a 402 (balance) or the 503 when no billing account could be made.
      return ok ? { ok: true } : { ok: false, body };
    },
    async settle(job, providerUsd) {
      const who = owner(job);
      const base = {
        idempotencyKey: `workflow-job:${job.id}:${job.session}`,
        userId: job.userId,
        orgId: job.orgId,
        workspaceId: job.workspaceId,
        provider: "workflow",
        model: null,
        tool: "workflow",
        operation: `workflow.${job.workflowId}`,
        units: { session: job.session },
        providerCostUsd: providerUsd,
        metadata: {
          threadId: job.threadId,
          jobId: job.id,
          tier: job.tier,
          session: job.session,
          // Every session of one job is one ask (money M2).
          ask: workflowJobAsk(job.id),
        },
      };
      if (await isUnmeteredUser(fastify.db, job.userId)) {
        await withRLS(fastify.db, who, (tx) =>
          recordUsageEvent(tx, {
            ...base,
            accountId: null,
            billable: false,
            freeReason: "internal",
          })
        );
        return { chargedUsd: 0, charged: false };
      }
      // K6: the job's workspace decides who pays (lib/credits/payer.ts). The one charge rule (chargeMeteredWork, money
      // M1): a free-domain account is "not charged" like an admin, never "charged $0.00".
      const payer = await resolvePayer(fastify, who, job.workspaceId);
      const settled = await payer.run((tx) =>
        chargeMeteredWork(
          tx,
          { ...base, action: "workflow", description: job.detail.title },
          { ensureAccount: fastify.ensureUserBillingAccount, payer }
        )
      );
      return { chargedUsd: settled.chargedUsd, charged: settled.charged };
    },
    async price(providerUsd) {
      return estimateCreditsForCost(providerUsd, await getBillingPolicy(fastify.db))
        .customerCostUsd;
    },
    place(job): RunPlace {
      const who = ctx ?? owner(job);
      return {
        userId: job.userId,
        workspaceId: job.workspaceId,
        threadId: job.threadId,
        orgId: job.orgId,
        ...(request ? { writers: workflowWriters(fastify, request, who, job.threadId) } : {}),
      };
    },
    // Loaded once per run (the runner calls it once) and handed to every helper's gather.
    sourceTiers: () => sourceTierLookup(fastify.db),
    log: fastify.log,
    now: () => new Date(),
  };
}

/* ───────────────────────── routes ───────────────────────── */

/** The workspace of the workflow job the route names by `:jobId`, under the caller's view (the draft check reads it). */
const workspaceOfWorkflowJob =
  (fastify: FastifyInstance): WorkspaceOf =>
  async (request) => {
    const id = (request.params as { jobId?: unknown } | null)?.jobId;
    const user = request.authUser;
    if (typeof id !== "string" || !UUID.safeParse(id).success || !user) return null;
    const [row] = await withRLS(
      fastify.db,
      { userId: user.id, orgId: user.activeOrgId ?? null },
      (tx) =>
        tx
          .select({ w: workflowJobs.workspaceId })
          .from(workflowJobs)
          .where(eq(workflowJobs.id, id))
          .limit(1)
    );
    return row?.w ?? null;
  };

const StartBody = z.object({
  acceptSignOff: z.boolean().optional(),
  bench: z.boolean().optional(),
});
const UUID = z.string().uuid();

export type WorkflowJobsRouteOptions = {
  services?: (fastify: FastifyInstance, ctx: Ctx, request: FastifyRequest) => WorkflowJobServices;
  access?: (
    fastify: FastifyInstance,
    ctx: Ctx,
    reply: FastifyReply,
    workspaceId: string,
    minRole: "viewer" | "editor"
  ) => Promise<boolean>;
};

async function dbAccess(
  fastify: FastifyInstance,
  ctx: Ctx,
  reply: FastifyReply,
  workspaceId: string,
  minRole: "viewer" | "editor"
) {
  const access = await withRLS(fastify.db, ctx, (tx) =>
    requireWorkspaceAccess(tx, reply, workspaceId, ctx.userId, { minRole })
  );
  return !!access;
}

export async function registerWorkflowJobsRoutes(
  fastify: FastifyInstance,
  opts: WorkflowJobsRouteOptions = {}
): Promise<void> {
  const auth = { onRequest: [fastify.authenticate] };
  const servicesFor =
    opts.services ?? ((f, ctx, request) => dbWorkflowJobServices(f, ctx, request));
  const accessTo = opts.access ?? dbAccess;
  const ctxOf = (request: FastifyRequest): Ctx => ({
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
    orgRole: request.authUser!.activeOrgRole ?? null,
  });

  async function jobWithAccess(
    request: FastifyRequest<{ Params: { jobId: string } }>,
    reply: FastifyReply,
    minRole: "viewer" | "editor"
  ) {
    if (!UUID.safeParse(request.params.jobId).success) {
      reply.status(404).send({ error: "not_found" });
      return null;
    }
    const ctx = ctxOf(request);
    const svc = servicesFor(fastify, ctx, request);
    const job = await svc.store.get(request.params.jobId);
    if (!job) {
      reply.status(404).send({ error: "not_found" });
      return null;
    }
    if (!(await accessTo(fastify, ctx, reply, job.workspaceId, minRole))) return null;
    return { svc, job };
  }

  /** The card's view: the sign-off shows what the job is charged at its cap. */
  const viewOf = async (svc: WorkflowJobServices, job: WorkflowJobRecord) =>
    toWorkflowJobView(job, job.detail.signOff ? await svc.price(job.capUsd) : null);

  fastify.get<{ Params: { jobId: string } }>(
    "/moe/workflows/jobs/:jobId",
    auth,
    async (request, reply) => {
      const found = await jobWithAccess(request, reply, "viewer");
      if (!found) return;
      const job = await readWorkflowJob(found.svc, found.job.id);
      return job
        ? reply.send(await viewOf(found.svc, job))
        : reply.status(404).send({ error: "not_found" });
    }
  );

  fastify.post<{ Params: { jobId: string }; Body: unknown }>(
    "/moe/workflows/jobs/:jobId/start",
    auth,
    // The job runs in the content it was offered under (detail.content: a bench draft's, or the published content).
    inContentScope(fastify, workspaceOfWorkflowJob(fastify), async (request, reply) => {
      const body = StartBody.safeParse(request.body ?? {});
      if (!body.success) return reply.status(400).send({ error: "invalid_body" });
      const found = await jobWithAccess(request, reply, "editor");
      if (!found) return;
      const out = await startWorkflowJob(found.svc, found.job.id, {
        by: request.authUser!.id,
        acceptSignOff: body.data.acceptSignOff === true,
      });
      if (!out.ok)
        return reply.status(out.refusal.status).send({
          ...(out.refusal.body ?? {}),
          error: out.refusal.error,
          message: out.refusal.message,
        });
      out.done.catch((err) => fastify.log.error({ err, jobId: out.job.id }, "workflow job failed"));
      return reply.status(201).send(await viewOf(found.svc, out.job));
    })
  );

  fastify.post<{ Params: { jobId: string } }>(
    "/moe/workflows/jobs/:jobId/stop",
    auth,
    async (request, reply) => {
      const found = await jobWithAccess(request, reply, "editor");
      if (!found) return;
      await stopWorkflowJob(found.svc, found.job.id);
      const job = await found.svc.store.get(found.job.id);
      return reply.send(await viewOf(found.svc, job ?? found.job));
    }
  );

  fastify.post<{ Params: { jobId: string } }>(
    "/moe/workflows/jobs/:jobId/decline",
    auth,
    async (request, reply) => {
      const found = await jobWithAccess(request, reply, "editor");
      if (!found) return;
      await declineWorkflowJob(found.svc, found.job.id);
      const job = await found.svc.store.get(found.job.id);
      return reply.send(await viewOf(found.svc, job ?? found.job));
    }
  );
}

/**
 * On boot: every running job whose beat is stale was cut off by a restart. Each is settled as interrupted under its
 * owner (everything metered up to its last beat charged), as a read of it would. System-wide, so the admin handle.
 */
export async function sweepStaleWorkflowJobsOnBoot(
  fastify: FastifyInstance,
  /** The system-wide handle (server.ts passes it: a sweep reads every chat's jobs). */
  sweepDb: Database
): Promise<void> {
  const ids = await staleWorkflowJobIds(sweepDb, new Date());
  for (const id of ids) {
    try {
      const svc = dbWorkflowJobServices(fastify, null);
      await readWorkflowJob({ ...svc, store: dbWorkflowJobStore(sweepDb, null) }, id);
    } catch (err) {
      fastify.log.error({ err, jobId: id }, "workflow jobs: the boot sweep could not settle a job");
    }
  }
}

/* ───────────────────────── the turn's side ───────────────────────── */

/**
 * Moe's workflow tools for one chat turn (the orchestrator's one call): the turn's place and writers (its canvas, a
 * file offer riding the answer), and a job's Start card saved and shown under the answer. `onSegment` puts a segment
 * on the answer and tells the chat (the same path make_file's offer takes).
 */
export function turnWorkflowTools(
  fastify: FastifyInstance,
  request: FastifyRequest,
  o: {
    tier: Tier;
    userId: string;
    orgId: string | null;
    workspaceId: string;
    threadId: string;
    record?: TurnRecord;
    canvas?: PlaceOnCanvas;
    onSegment: (segment: MessageSegmentFileOffer | MessageSegmentWorkflowJob) => void;
  }
) {
  const ctx: Ctx = { userId: o.userId, orgId: o.orgId };
  const canvas: Writers["canvas"] = o.canvas
    ? async (title, markdown) => {
        const res = await o.canvas!({
          kind: "text",
          title,
          content: { text: markdown },
          sources: {},
        });
        return { line: res.ok ? `Placed on the canvas: ${title}.` : res.message };
      }
    : undefined;
  return workflowTools({
    tier: o.tier,
    place: {
      userId: o.userId,
      orgId: o.orgId,
      workspaceId: o.workspaceId,
      threadId: o.threadId,
      writers: workflowWriters(fastify, request, ctx, o.threadId, {
        ...(canvas ? { canvas } : {}),
        onFileOffer: (offerId) => o.onSegment({ type: "file_offer", offerId }),
      }),
    },
    ...(o.record ? { record: o.record } : {}),
    sourceTiers: () => sourceTierLookup(fastify.db),
    async offerJob(w) {
      const job = await offerWorkflowJob(dbWorkflowJobStore(fastify.db, ctx), {
        place: {
          userId: o.userId,
          orgId: o.orgId,
          workspaceId: o.workspaceId,
          threadId: o.threadId,
        },
        workflowId: w.workflowId,
        definition: w.definition,
        title: w.def.title,
        ...(w.def.units ? { units: w.def.units } : {}),
        input: w.input,
        tier: o.tier,
        outcome: w.outcome,
      });
      o.onSegment({ type: "workflow_job", jobId: job.id });
      return { jobId: job.id };
    },
  });
}
