/**
 * The Document Engine from the chat (LEAD-CONTRACT.md §3). Replaces routes/documents/deck.ts.
 *
 *   POST /moe/files/offer                 FileOfferRequest → FileOffer (201) | 404 thread | 422 { error, message }
 *   GET  /moe/files/offers/:offerId                         → FileOffer (the chat hydrates a file_offer segment)
 *   POST /moe/files/offers/:offerId/decline                 → FileOffer ("Not now")
 *   PUT  /moe/files/offers/:offerId/card  FileCardSave     → FileOffer | 404 | 409 card_changed, card_closed
 *        (a new deck's card edits, saved as the analyst makes them: S6)
 *   POST /moe/files/jobs                  FileJobRequest   → FileJob (201) | 402 | 404 | 409 | 422 { error, message }
 *   GET  /moe/files/jobs/:jobId                             → FileJob (polled; the chat hydrates a file_job segment)
 *   POST /moe/files/jobs/:jobId/stop                        → FileJob
 *
 * The thread's report is the thread's filing state (routes/moe/file-store.ts, read only). Offers and jobs live in
 * `file_jobs` (lib/file-jobs.ts). An offer made here (the analyst said yes to a nudge, or picked another format) and
 * every started job add one assistant message to the thread carrying its segment (`file_offer` / `file_job`), so the
 * offer and the card come back after a reload. An offer Moe makes with `make_file` rides on Moe's answer instead. Reading needs workspace membership; offering, changing a card, starting and stopping need editor
 * rights (a file is added to the workspace and may cost money).
 */
import { inWorkspaceLooks, loadWorkspaceLooks } from "../../simpleslides/bench/workspace-looks.js";
import { templateForDeck } from "../../simpleslides/template-in-chat.js";
import { simpleslidesOn } from "../../simpleslides/switch.js";
import { markSimplesheet } from "../../sheets/store.js";
import { distinctName, isMoeMade, moeMadeDocuments } from "../../file-maker/moe-made.js";
import { recordMadeVersion } from "../../lib/collab/file-save.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  fileCardSaveSchema,
  fileJobRequestSchema,
  fileOfferRequestSchema,
  MAX_UPLOAD_BYTES,
  type FileFormat,
  type FileOffer,
} from "@simplesurface/shared";
import { documents, fileJobs, moeRuns, simpleDocs, workspaces } from "../../db/schema.js";
import type { Database } from "../../db/index.js";
import { withRLS, type RlsContext } from "../../db/with-rls.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { getFile, putFile } from "../../lib/file-store.js";
import { reportImageReader } from "../../lib/report-images.js";
import { standaloneCreditGate } from "../../lib/credits/standalone-gate.js";
import { isUnmeteredUser } from "../../lib/credits/enforcement.js";
import { getAccountGateState } from "../../lib/credits/ledger.js";
import { resolvePayer } from "../../lib/credits/payer.js";
import {
  chargeMeteredWork,
  estimateCreditsForCost,
  getBillingPolicy,
} from "../../lib/credits/metered-usage.js";
import { fileJobAsk } from "../../lib/credits/asks.js";
import { donePriceUsd } from "../../lib/credits/metered-usage-math.js";
import { renderSlides } from "../../lib/deck-render.js";
import {
  againHints,
  againOfNewest,
  createOffer,
  dbFileJobStore,
  declineOffer,
  saveCard,
  isChatFormat,
  noBoxRefusal,
  readJob,
  startJob,
  stopJob,
  offerShown,
  inSvcLooks,
  chargeableUsd,
  jobCapUsd,
  keepTurnCardFlags,
  replaceTurnOffers,
  type FileJobRecord,
  type FileServices,
  type PlacedOffer,
  type Refusal,
  type RowLeft,
  type Settled,
  type StaleCharge,
} from "../../lib/file-jobs.js";
import { callHosts, filesChat, filesChatJSON } from "../../moe-next/llm.js";
import { gated, openRecord, type RecordGate } from "../../moe-next/scoped-record.js";
import { clipValue } from "../../moe-next/call-capture.js";
import { documentUrl } from "../../moe-next/evidence.js";
import { instanceName } from "../../moe-next/trace.js";
import { logVoiceDrop, voiceOutcome } from "../../moe-next/voice.js";
import { agentFor } from "../../document-agents/index.js";
import type { AgentResult, FileHints } from "../../document-agents/types.js";
import { docxSource, fileTarget, stateOf } from "./file-store.js";
import { sameTitleDoc, workspaceSimpledocs } from "./simpledoc-match.js";
import { deckEditServices } from "./deck-edit-services.js";
import { reportIsEmpty } from "../../moe-next/briefing.js";
import {
  loadSessionSources,
  loadThread,
  loadThreadMessages,
  type ThreadMessageRow,
} from "./update-store.js";
import { researchAnswers, textOf } from "../../moe-next/update/material.js";
import {
  headingOf,
  type DeckSources,
  type WorkspaceFile,
} from "../../document-agents/deck-material.js";
import { citedSourceIds } from "./harness-turn.js";
import {
  DEFAULT_TIER,
  MODELS,
  modelFor,
  type ModelInfo,
  type ModelKey,
  type Tier,
} from "../../moe-next/models.js";
import { boxFromEnv } from "../../file-maker/box.js";
import { defineText } from "../../moe-content/store.js";
import {
  gatherMaterial,
  matchUploads,
  pickAnswers,
  readSourceFull,
  type MakerRequest,
} from "../../file-maker/material.js";
import { briefingOf, takeSnapshot } from "../../document-agents/briefing.js";
import {
  appendMessage,
  type MessageSegmentFileJob,
  type MessageSegmentFileOffer,
  type RunPersistContext,
} from "./persistence.js";
import {
  inContentScope,
  jobDraftScope,
  workspaceOfJob,
  workspaceOfOffer,
  workspaceOfThread,
} from "./content-scope.js";

/** The caller's org role rides along for the credit gate's admin or member wording (launch A-N5). */
type Ctx = RunPersistContext & { orgRole?: string | null };
type MinRole = "viewer" | "editor";

export type FilesRouteOptions = {
  /** The runner's services for one caller (tests pass fakes). Defaults to Postgres, the file store and the models. */
  services?: (fastify: FastifyInstance, ctx: Ctx, gate?: RecordGate) => FileServices;
  /** The thread's workspace and report; null when the caller can't see the thread. */
  thread?: (
    fastify: FastifyInstance,
    ctx: Ctx,
    threadId: string
  ) => Promise<{ workspaceId: string; documentId: string | null } | null>;
  /** Workspace role check; on refusal the reply is already sent. */
  access?: (
    fastify: FastifyInstance,
    ctx: Ctx,
    reply: FastifyReply,
    workspaceId: string,
    minRole: MinRole
  ) => Promise<boolean>;
  /** Saves an offer's or a job's segment on a new assistant message of the thread. */
  appendSegment?: (
    fastify: FastifyInstance,
    ctx: Ctx,
    threadId: string,
    segment: MessageSegmentFileOffer | MessageSegmentFileJob
  ) => Promise<void>;
};

async function dbAppendSegment(
  fastify: FastifyInstance,
  ctx: Ctx,
  threadId: string,
  segment: MessageSegmentFileOffer | MessageSegmentFileJob
): Promise<void> {
  await appendMessage(fastify.db, ctx, { runId: threadId, role: "assistant", segments: [segment] });
}

/**
 * A file job ledger line, under the one billing rule (lib/credits/metered-usage.ts chargeMeteredWork): what it
 * metered (`billedUsd`, its spend capped at its hard budget), at cost plus the margin, however it ended (made,
 * stopped, failed, cut off by a restart). Billing is the job OWNER's whoever ends it: the owner's own request uses its
 * context; a colleague's poll of a stale job and the boot sweep use the owner with the workspace's org. The default key
 * is the job's (`file-job:<id>`); a failed job's outcome voice line uses `file-job:<id>:outcome`. Returns what it
 * charged (US$), whether it charged (false on an unmetered account), and what the work cost at our prices (cost plus
 * the margin, the chat line's rule: costOfSettled), which the card says however the job ended.
 */
export async function chargeFileJob(
  fastify: FastifyInstance,
  job: FileJobRecord,
  billedUsd: number,
  o: { ctx?: Ctx; made?: AgentResult | null; spentUsd?: number; idempotencyKey?: string } = {}
): Promise<Settled> {
  const owner: Ctx =
    o.ctx && o.ctx.userId === job.userId
      ? o.ctx
      : { userId: job.userId, orgId: await workspaceOrgOf(fastify, job) };
  const chatFile = !!job.detail.capUsd;
  // The model the job's tier made the file with, and the host it was asked of first.
  const tier = job.tier ?? DEFAULT_TIER;
  const makerKey = modelFor(tier, "maker");
  const slidesKey = modelFor(tier, "slides");
  const primary = (key: ModelKey) => callHosts(key)[0] ?? "together";
  // K6: the job's workspace decides who pays (its funding for a member on the pay switch, else the job's owner).
  const payer = await resolvePayer(fastify, owner, job.workspaceId);
  const result = await payer.run((tx) =>
    chargeMeteredWork(
      tx,
      {
        idempotencyKey: o.idempotencyKey ?? `file-job:${job.id}`,
        userId: job.userId,
        orgId: owner.orgId,
        workspaceId: job.workspaceId,
        provider: chatFile
          ? `${primary(makerKey)}+exa`
          : job.format === "pptx"
            ? primary(slidesKey)
            : "document-engine",
        model: chatFile
          ? ((MODELS[makerKey] as ModelInfo).hosts[primary(makerKey)]?.id ?? makerKey)
          : job.format === "pptx"
            ? slidesKey
            : null,
        tool: "make_file",
        operation: `files.${job.format}`,
        units: { format: job.format, ...(o.made ? { units: o.made.units } : {}) },
        providerCostUsd: billedUsd,
        action: "make_file",
        description: `${job.detail.title} — ${agentFor(job.format)?.noun ?? job.format}`,
        metadata: {
          threadId: job.threadId,
          sourceDocumentId: job.documentId,
          jobId: job.id,
          // One job is one ask (money M2), its outcome line (`file-job:<id>:outcome`) included.
          ask: fileJobAsk(job.id),
          tier,
          // How it ended, for the cost reports: a file, or a stop, failure or restart before one.
          made: !!o.made,
          // The charge is the spend capped at the job's hard budget: the true spend is kept here (and on the job
          // row) when the cap cut it.
          ...(o.spentUsd !== undefined && o.spentUsd !== billedUsd
            ? { actualProviderCostUsd: o.spentUsd }
            : {}),
        },
      },
      { ensureAccount: fastify.ensureUserBillingAccount, payer }
    )
  );
  return costOfSettled(billedUsd, result, await getBillingPolicy(fastify.db));
}

/**
 * A job's settlement for the card: what was charged, and what the work cost at our prices. Charged: the ledger's own
 * amount. Not charged (an unmetered account): the provider cost through the same pricing (donePriceUsd, the chat
 * line's rule), so the card can say "38¢ · not charged".
 */
export function costOfSettled(
  billedUsd: number,
  result: { chargedUsd: number; charged: boolean },
  policy: { marginPct: number; creditValueUsd: number }
): Settled {
  return {
    chargedUsd: result.chargedUsd,
    charged: result.charged,
    costUsd: donePriceUsd(
      { providerCostUsd: billedUsd, customerCostUsd: result.chargedUsd },
      { charged: result.charged, policy }
    ),
  };
}

/**
 * The boot sweep's charge for a job a restart cut off (lib/file-jobs.ts failStaleFileJobs): what it metered up to its
 * last beat, capped at its hard budget (a signed deck's cap read with today's margin), on the owner's ledger.
 */
export const staleFileJobCharge =
  (fastify: FastifyInstance): StaleCharge =>
  async (job, spentUsd) => {
    const factor = estimateCreditsForCost(1, await getBillingPolicy(fastify.db)).customerCostUsd;
    const billed = chargeableUsd(spentUsd, jobCapUsd(job, Math.max(1, factor)));
    return chargeFileJob(fastify, job, billed, { spentUsd });
  };

/** The org of a job's workspace: whose balance the job's owner spends in it. Null when it can't be read. */
async function workspaceOrgOf(
  fastify: FastifyInstance,
  job: FileJobRecord
): Promise<string | null> {
  const [row] = await withRLS(fastify.db, { userId: job.userId, orgId: null }, (tx) =>
    tx
      .select({ orgId: workspaces.orgId })
      .from(workspaces)
      .where(eq(workspaces.id, job.workspaceId))
      .limit(1)
  );
  return row?.orgId ?? null;
}

/** The slide review needs the Document Server; without it slides ship without that look. */
const canRender = () => !!(process.env.ONLYOFFICE_URL && process.env.PUBLIC_API_URL);

/** The services on Postgres (under the caller's RLS view), the file store, the billing gate and the models. */
export function dbFileServices(
  fastify: FastifyInstance,
  ctx: Ctx,
  /** The request's bench marker (the Moe bench's records; see moe-next/scoped-record.ts). */
  gate: RecordGate = {}
): FileServices {
  const policy = () => getBillingPolicy(fastify.db);
  return {
    store: dbFileJobStore(fastify.db, ctx),
    loadReport: (documentId) => loadReportOn(fastify.db, ctx, documentId),
    async reportUpdatedAt(documentId) {
      const [row] = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select({ updatedAt: simpleDocs.updatedAt })
          .from(simpleDocs)
          .where(eq(simpleDocs.documentId, documentId))
          .limit(1)
      );
      return row?.updatedAt ?? null;
    },
    async price(estimateUsd) {
      const e = estimateCreditsForCost(estimateUsd, await policy());
      return { quoteUsd: e.customerCostUsd, credits: e.credits };
    },
    async balance(workspaceId) {
      if (await isUnmeteredUser(fastify.db, ctx.userId))
        return { balanceUsd: null, enforced: false };
      const p = await policy();
      // K6: the balance that pays in this workspace (its funding for a member on the pay switch, else the caller's).
      const payer = await resolvePayer(fastify, ctx, workspaceId, { provision: false });
      const account = payer.account;
      if (!account) return { balanceUsd: null, enforced: false };
      const gate = await payer.run((tx) => getAccountGateState(tx, account.accountId));
      return {
        balanceUsd: gate ? Math.max(0, gate.balanceCredits) * p.creditValueUsd : null,
        enforced: p.enforcementMode === "enforce",
      };
    },
    async gate(credits, workspaceId) {
      // The shared gate replies itself; catch its reply so the start can answer in plain words.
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
    putFile,
    // Decks S4: a change to slides made in place, under the file's check-out.
    ...deckEditServices(fastify, ctx),
    async readDocument(workspaceId, documentId) {
      const [doc] = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select({ storagePath: documents.storagePath })
          .from(documents)
          .where(
            and(
              eq(documents.id, documentId),
              eq(documents.workspaceId, workspaceId),
              isNull(documents.deletedAt)
            )
          )
          .limit(1)
      );
      return doc?.storagePath ? getFile(doc.storagePath) : null;
    },
    readImage: reportImageReader(fastify.db, ctx),
    // Looks (S4): the workspace's default look for a new deck's card (read under the caller's access).
    async defaultLook(workspaceId) {
      const [row] = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select({ defaultLook: workspaces.defaultLook })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1)
      );
      return row?.defaultLook ?? null;
    },
    // The decks this chat made that are still in the workspace, newest first (a change names one of these, C3).
    async decksOf(threadId, workspaceId, limit) {
      const rows = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select({
            fileId: documents.id,
            title: documents.title,
            madeAt: fileJobs.finishedAt,
          })
          .from(fileJobs)
          .innerJoin(documents, eq(documents.id, fileJobs.resultDocumentId))
          .where(
            and(
              eq(fileJobs.threadId, threadId),
              eq(fileJobs.workspaceId, workspaceId),
              eq(fileJobs.kind, "job"),
              eq(fileJobs.status, "done"),
              // A deck Moe made: a .pptx, or a simpleslides deck (both can be changed by asking).
              inArray(documents.format, ["pptx", "simpleslides"]),
              isNull(documents.deletedAt)
            )
          )
          .orderBy(desc(fileJobs.finishedAt))
          .limit(50)
      );
      const seen = new Set<string>();
      return rows
        .filter((r) => !seen.has(r.fileId) && !!seen.add(r.fileId))
        .slice(0, limit)
        .map((r) => ({
          fileId: r.fileId,
          title: r.title.replace(/\.pptx$/i, ""),
          madeAt: r.madeAt ? r.madeAt.toISOString().slice(0, 10) : null,
        }));
    },
    answerHeading: (threadId, answers) => answerHeading(fastify, ctx, threadId, answers),
    async addDocument(job, made, storagePath) {
      return withRLS(fastify.db, ctx, async (tx) => {
        const existing = await tx
          .select({
            position: documents.position,
            title: documents.title,
            deletedAt: documents.deletedAt,
          })
          .from(documents)
          .where(eq(documents.workspaceId, job.workspaceId));
        const position = existing.length ? Math.max(...existing.map((e) => e.position)) + 1 : 0;
        // A new workbook never takes the name of a file the workspace holds (walk 18 Nov: the new model took the name
        // of Moe's earlier one): "Name (2).xlsx". The job's card reads the same name.
        if (job.format === "xlsx")
          made.fileName = distinctName(
            made.fileName,
            existing.filter((e) => !e.deletedAt).map((e) => e.title)
          );
        const [row] = await tx
          .insert(documents)
          .values({
            workspaceId: job.workspaceId,
            title: made.fileName,
            // A simpleslides deck is a deck's job whose file is a "simpleslides" document (slice 1).
            format: made.documentFormat ?? job.format,
            mimeType: made.mime,
            sizeBytes: made.bytes.length,
            storagePath,
            fileId: randomUUID(),
            uploadedBy: job.userId,
            position,
            version: 1,
            updatedBy: job.userId,
          })
          .returning({ id: documents.id });
        return row!.id;
      }).then(async (id) => {
        // A workbook's first version is Moe's, made for the analyst (walk 18 Nov: it read "Saved by" the analyst). A
        // "moe" row numbered 1 can only be this: Moe's changes always keep the copy before them as a version first.
        if (job.format === "xlsx")
          await recordMadeVersion(fastify, {
            documentId: id,
            workspaceId: job.workspaceId,
            storagePath,
            sizeBytes: made.bytes.length,
            userId: job.userId,
          }).catch((err: unknown) =>
            fastify.log.warn({ err, documentId: id }, "file job: first version not recorded")
          );
        // A model built as a simplesheet is marked one (sheets/store.ts): the same xlsx row, Moe's sheet tools allowed.
        if (made.simplesheet)
          await markSimplesheet(fastify, {
            documentId: id,
            workspaceId: job.workspaceId,
            userId: job.userId,
          });
        return id;
      });
    },
    settle: (job, billedUsd, made, spentUsd, idempotencyKey) =>
      chargeFileJob(fastify, job, billedUsd, { ctx, made, spentUsd, idempotencyKey }),
    model: { chatJSON: filesChatJSON },
    maker: { chat: filesChat, box: boxFromEnv() },
    material: (offer, signal) => chatMaterial(fastify, ctx, offer, signal),
    deckSources: (q) => deckSourcesOn(fastify.db, ctx, q),
    renderFor: canRender()
      ? (workspaceId) => (bytes) => renderSlides(workspaceId, bytes)
      : undefined,
    // The card's line in the chat voice's words (moe-next/voice.ts outcome); code's own when it has none.
    voiceOutcome: async (facts) => {
      const r = await voiceOutcome({ facts });
      logVoiceDrop(fastify.log, r.dropped);
      return { line: r.line, voiced: r.voiced, usd: r.call?.usd ?? 0 };
    },
    // The Moe bench's records of offers and jobs (admin-only rows, written through the admin handle).
    // The caller rides along: a platform admin's bench request records (scoped-record.ts confirms it on live).
    record: gated(fastify.moeRecords, { ...gate, userId: gate.userId ?? ctx.userId }),
    // A bench draft job's drafts, read again on whichever instance runs it (content-scope.ts jobDraftScope).
    draftScope: jobDraftScope(fastify),
    // Looks S7: the job's workspace's own looks, read as the caller under RLS (a member reads them; anyone else none).
    workspaceLooks: (workspaceId) =>
      withRLS(fastify.db, ctx, (tx) => loadWorkspaceLooks(tx, workspaceId)),
    log: fastify.log,
    now: () => new Date(),
  };
}

/**
 * The heading of the first answer a deck is made from: the first answer the request names, else the chat's newest.
 * Its first Markdown heading, plain (no marks, no citation numbers); null when it has none.
 */
async function answerHeading(
  fastify: FastifyInstance,
  ctx: Ctx,
  threadId: string,
  answers: number[] | null
): Promise<string | null> {
  const messages = await loadThreadMessages(fastify.db, ctx, threadId);
  const picked = pickAnswers(messages, { answers }, null);
  const first = picked.numbers.length ? Math.min(...picked.numbers) : null;
  const answer = first ? researchAnswers(messages)[first - 1]?.m : undefined;
  return answer ? headingOf(`A${first}`, textOf(answer)) : null;
}

// An answer's first heading as plain words (the deck reader's, one derivation): "## **The market** [3]" → "The market".
export { headingOf };

/**
 * A deck's material (decks S2), read by code with no spend: the chat's messages (as they were when the offer was made,
 * when `offeredAt` is given), the simpledoc as a snapshot, and the chat's sources. The sources the messages cite, and
 * those at a page the simpledoc's Sources list, come whole with their figure ledgers: one figure check reads them for
 * an answer and a simpledoc part alike (deck-material.ts). When the rows name files (`files`, Phase 1 S3), the
 * workspace's files are listed (names only) and this chat's sources at those files' addresses come whole too. Nothing
 * is fetched or extracted again: every body and ledger is the one stored when Moe read the page or the file.
 */
export async function deckSourcesOn(
  db: Database,
  ctx: RlsContext,
  q: {
    threadId: string;
    documentId: string | null;
    offeredAt: Date | null;
    files?: readonly string[];
  }
): Promise<DeckSources> {
  const thread = await loadThread(db, ctx, q.threadId);
  if (!thread) throw new Error("the chat can't be found");
  const all = await loadThreadMessages(db, ctx, thread.id, {
    includeHidden: q.offeredAt !== null,
  });
  const messages = q.offeredAt ? messagesForOffer(all, q.offeredAt) : all;
  const report = q.documentId ? await loadReportOn(db, ctx, q.documentId).catch(() => null) : null;
  const snapshot =
    report && q.documentId
      ? takeSnapshot({
          documentId: q.documentId,
          fallbackTitle: report.title.replace(/\.simpledoc$/i, ""),
          json: (report.json ?? null) as never,
          takenAt: new Date().toISOString(),
        })
      : null;
  // The workspace's files a row may name (the briefing's FILES, simpledocs aside), newest first; only when one does.
  const files = q.files?.length ? await workspaceFiles(db, ctx, thread.workspaceId) : undefined;
  const named = files ? matchUploads(files, [...q.files!]).found : [];
  const sessionSources = await loadSessionSources(db, ctx, thread, {
    sourceIds: citedSourceIds(messages),
    urls: [
      ...(snapshot?.sources.map((s) => s.url) ?? []),
      ...named.map((f) => documentUrl(f.documentId)),
    ],
  });
  // The turn that offered the card is still running: the chat's run row says running, and no question came after the
  // card (a later one means the card's turn has ended, whatever it left). Read from the run record, never a clock.
  const turnRunning = q.offeredAt
    ? (await runStatus(db, ctx, thread.id)) === "running" &&
      !all.some((m) => m.role === "user" && m.createdAt.getTime() > q.offeredAt!.getTime())
    : false;
  return { messages, sessionSources, turnRunning, report: snapshot, ...(files ? { files } : {}) };
}

/** The workspace's files a deck's row may name, by name, newest first: every file but a simpledoc (named by its parts). */
async function workspaceFiles(
  db: Database,
  ctx: RlsContext,
  workspaceId: string
): Promise<WorkspaceFile[]> {
  const rows = await withRLS(db, ctx, (tx) =>
    tx
      .select({ id: documents.id, title: documents.title, format: documents.format })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)))
      .orderBy(desc(documents.createdAt))
  );
  return rows
    .filter((r) => r.format !== "simpledoc")
    .map((r) => ({ documentId: r.id, name: r.title }));
}

/** A simpledoc's title and body under the caller's view; null when it is gone or not a simpledoc. */
async function loadReportOn(db: Database, ctx: RlsContext, documentId: string) {
  return withRLS(db, ctx, async (tx) => {
    const [doc] = await tx
      .select({ id: documents.id, title: documents.title, format: documents.format })
      .from(documents)
      .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
      .limit(1);
    if (!doc || doc.format !== "simpledoc") return null;
    const [body] = await tx
      .select({ contentJson: simpleDocs.contentJson, updatedAt: simpleDocs.updatedAt })
      .from(simpleDocs)
      .where(eq(simpleDocs.documentId, doc.id))
      .limit(1);
    return {
      title: doc.title,
      json: body?.contentJson ?? null,
      updatedAt: body?.updatedAt ?? new Date(0),
    };
  });
}

/** The chat's run row's status ("running" while a turn is live; moe_runs.status), or null when it can't be read. */
async function runStatus(db: Database, ctx: RlsContext, runId: string): Promise<string | null> {
  const [row] = await withRLS(db, ctx, (tx) =>
    tx.select({ status: moeRuns.status }).from(moeRuns).where(eq(moeRuns.id, runId)).limit(1)
  );
  return row?.status ?? null;
}

/**
 * The material a file from the chat is made from (file-maker/material.ts): the answers the request names (else the
 * one the offer sits under), the uploads it names as stored, the thread's report as Markdown when the chat has one,
 * and every source the answers cite, read again in full.
 */
/**
 * The messages a file from the chat is made from: what the chat shows, plus the messages a roll back took out AFTER
 * the file was offered (a file asked for before the roll back is still made from the answers it was asked for, and
 * numbers them as they were then). A file offered after a roll back never reads, numbers or cites the rolled-back
 * answers.
 */
export function messagesForOffer<M extends { hiddenAt?: Date }>(all: M[], offeredAt: Date): M[] {
  return all.filter((m) => !m.hiddenAt || m.hiddenAt.getTime() > offeredAt.getTime());
}

async function chatMaterial(
  fastify: FastifyInstance,
  ctx: Ctx,
  offer: {
    id: string;
    threadId: string;
    workspaceId: string;
    documentId: string | null;
    detail: { request?: MakerRequest | null };
    createdAt: Date;
  },
  signal: AbortSignal
) {
  const thread = await loadThread(fastify.db, ctx, offer.threadId);
  if (!thread) throw new Error("the chat can't be found");
  const messages = messagesForOffer(
    await loadThreadMessages(fastify.db, ctx, thread.id, { includeHidden: true }),
    offer.createdAt
  );
  const sessionSources = await loadSessionSources(fastify.db, ctx, thread, {
    sourceIds: citedSourceIds(messages),
  });
  const req: MakerRequest = offer.detail.request ?? { what: "" };
  const uploads: { name: string; bytes: Buffer }[] = [];
  const notes: string[] = [];
  let missing: string[] = [];
  if (req.uploads?.length) {
    const files = await withRLS(fastify.db, ctx, (tx) =>
      tx
        .select({
          name: documents.title,
          format: documents.format,
          storagePath: documents.storagePath,
          sizeBytes: documents.sizeBytes,
        })
        .from(documents)
        .where(and(eq(documents.workspaceId, offer.workspaceId), isNull(documents.deletedAt)))
    );
    const matched = matchUploads(
      files.filter((f) => f.format !== "simpledoc" && !!f.storagePath),
      req.uploads
    );
    missing = matched.missing;
    for (const f of matched.found) {
      if ((f.sizeBytes ?? 0) > MAX_UPLOAD_BYTES) {
        notes.push(`${f.name} is over 30 MB, so it was left out.`);
        continue;
      }
      const bytes = await getFile(f.storagePath!);
      if (bytes) uploads.push({ name: f.name, bytes });
      else missing.push(f.name);
    }
  }
  // The chat's report, when it has one: Markdown the script can read (parts still saying "To come" are left out).
  if (offer.documentId) {
    const report = await dbFileServices(fastify, ctx)
      .loadReport(offer.documentId)
      .catch(() => null);
    if (report) {
      const snap = takeSnapshot({
        documentId: offer.documentId,
        fallbackTitle: report.title.replace(/\.simpledoc$/i, ""),
        json: (report.json ?? null) as never,
        takenAt: new Date().toISOString(),
      });
      const md = briefingOf(snap, { skipEmptyParts: true }).plainMarkdown;
      if (md.trim()) uploads.push({ name: "report.md", bytes: Buffer.from(md, "utf8") });
    }
  }
  const got = await gatherMaterial({
    messages,
    sessionSources,
    req,
    offerId: offer.id,
    uploads,
    readFull: readSourceFull,
    signal,
  });
  // A file Moe made earlier is material, never a source of the new file (walk 18 Nov).
  const made = await moeMadeDocuments(
    fastify.db,
    ctx,
    offer.workspaceId,
    got.sources.map((s) => s.url)
  ).catch(() => new Set<string>());
  const sources = got.sources.map((s) =>
    isMoeMade(made, s.url) ? { ...s, moeMade: true as const } : s
  );
  return { ...got, sources, notes: [...notes, ...got.notes], missingUploads: missing };
}

/**
 * The thread and its report: the thread's own, else the simple.doc open beside the chat when it is one of this
 * workspace (the one a filing adopts, file-store.ts fileTarget), so make_file sees the report the briefing names.
 */
async function dbThread(
  fastify: FastifyInstance,
  ctx: Ctx,
  threadId: string,
  openDocumentId: string | null = null
) {
  const thread = await loadThread(fastify.db, ctx, threadId);
  if (!thread) return null;
  const messages = await loadThreadMessages(fastify.db, ctx, threadId);
  const target = fileTarget(stateOf(messages).state, openDocumentId);
  let documentId = target?.documentId ?? null;
  if (documentId && target?.adopt) {
    const id = documentId;
    const [doc] = await withRLS(fastify.db, ctx, (tx) =>
      tx
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.id, id),
            eq(documents.workspaceId, thread.workspaceId),
            eq(documents.format, "simpledoc"),
            isNull(documents.deletedAt)
          )
        )
        .limit(1)
    );
    if (!doc) documentId = null;
  }
  return {
    workspaceId: thread.workspaceId,
    documentId: await unlessEmpty(fastify, ctx, documentId),
    tier: thread.tier,
  };
}

/** The simpledocs among `ids` of this workspace, live and not empty, in the order given. */
async function attachedSimpledocs(
  fastify: FastifyInstance,
  ctx: Ctx,
  workspaceId: string,
  ids: readonly string[]
): Promise<string[]> {
  const rows = await withRLS(fastify.db, ctx, (tx) =>
    tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          inArray(documents.id, [...ids]),
          eq(documents.workspaceId, workspaceId),
          eq(documents.format, "simpledoc"),
          isNull(documents.deletedAt)
        )
      )
  );
  const live = new Set(rows.map((r) => r.id));
  const kept: string[] = [];
  for (const id of ids)
    if (live.has(id) && !kept.includes(id) && (await unlessEmpty(fastify, ctx, id))) kept.push(id);
  return kept;
}

/**
 * The report, or null when it is empty: an empty report counts as no report (moe-next/briefing.ts reportIsEmpty).
 * Its stored word count, rewritten on every persist, is one row read. The document and the thread's documentId stay.
 */
export async function unlessEmpty(
  fastify: FastifyInstance,
  ctx: Ctx,
  documentId: string | null
): Promise<string | null> {
  if (!documentId) return null;
  const [row] = await withRLS(fastify.db, ctx, (tx) =>
    tx
      .select({ words: simpleDocs.wordCount })
      .from(simpleDocs)
      .where(eq(simpleDocs.documentId, documentId))
      .limit(1)
  );
  return row && reportIsEmpty(row) ? null : documentId;
}

async function dbAccess(
  fastify: FastifyInstance,
  ctx: Ctx,
  reply: FastifyReply,
  workspaceId: string,
  minRole: MinRole
) {
  const access = await withRLS(fastify.db, ctx, (tx) =>
    requireWorkspaceAccess(tx, reply, workspaceId, ctx.userId, { minRole })
  );
  return !!access;
}

const NO_REPORT =
  "Slides and DOCX files are made from this chat's simpledoc, and there is none yet.";
/** The store's read of it (copy:jobs.NO_REPORT), per refusal. */
const noReport = defineText("copy:jobs.NO_REPORT", NO_REPORT);

/**
 * An offer for the thread's report: what `make_file` and `POST /moe/files/offer` both create. The caller has already
 * checked the caller's access to the thread.
 */
export async function offerForThread(
  svc: FileServices,
  thread: {
    threadId: string;
    workspaceId: string;
    documentId: string | null;
    userId: string;
    /** The chat's tier, copied onto the offer and the job made from it. */
    tier?: Tier;
    /** make_file mid-turn: the turn is still writing its answer, which a deck's rows may name (OfferInput). */
    answerToCome?: boolean;
  },
  format?: FileFormat,
  request?: MakerRequest | null,
  hints?: FileHints
): Promise<PlacedOffer | Refusal> {
  // Excel needs the box; this server may have none (said before the no-report line, which is about the report).
  const noBox = noBoxRefusal(format);
  if (noBox) return noBox;
  // Word files (and a change to slides of a simpledoc) are made from the report; an Excel workbook from the chat needs
  // none, and neither does a deck from its outline (its rows name the answers they draw on).
  const deck = format === "pptx" && !!hints?.outline?.length;
  if (!thread.documentId && format && !isChatFormat(format) && !deck && !hints?.edit)
    return { status: 422, error: "no_report", message: noReport() };
  return createOffer(svc, {
    threadId: thread.threadId,
    workspaceId: thread.workspaceId,
    userId: thread.userId,
    documentId: thread.documentId,
    format,
    request,
    ...(hints ? { hints } : {}),
    ...(thread.tier ? { tier: thread.tier } : {}),
    ...(thread.answerToCome ? { answerToCome: true } : {}),
  });
}

/**
 * Moe's `make_file` (document-agents/make-file.ts), wired in the orchestrator for the turn's thread:
 *   makeFileTool({ offer: (format, hints) => makeFileOffer(fastify, ctx, runId, format, hints) })
 * The run already holds the caller's workspace access.
 */
export async function makeFileOffer(
  fastify: FastifyInstance,
  ctx: Ctx,
  threadId: string,
  format?: FileFormat,
  request?: MakerRequest | null,
  hints?: FileHints,
  /** The simple.doc open beside the chat, if any: it counts as the report when the thread has none. */
  openDocumentId: string | null = null,
  /** The turn is still writing its answer (its message is not stored yet): a deck's rows may name it. */
  answerToCome = false,
  /** The workspace files the turn read, by document id: stored when it ends, a deck's rows may name them now. */
  filesRead: readonly string[] = [],
  /** The documents the analyst attached to this message: a simpledoc among them is the one a DOCX is made from. */
  attached: readonly string[] = [],
  /** The analyst's own words this turn: "use my template" offers a new deck in their template's look. */
  asked = ""
): Promise<PlacedOffer | Refusal> {
  const thread = await dbThread(fastify, ctx, threadId, openDocumentId);
  if (!thread)
    return { status: 404, error: "thread_not_found", message: "This chat can't be found." };
  // A DOCX of the simpledoc the analyst attached, when they attached one (11 Nov): read here, of the chat's workspace.
  // F1 (18 Nov): else the one Moe named (make_file `simpledoc`), else, in a chat with none, the one simpledoc of the
  // workspace whose title is the DOCX's own: never a new simpledoc per chat for a brief already written.
  let documentId =
    format === "docx" && attached.length
      ? docxSource(
          thread.documentId,
          await attachedSimpledocs(fastify, ctx, thread.workspaceId, attached)
        )
      : thread.documentId;
  if (format === "docx" && !attached.length) {
    const named = hints?.simpledoc
      ? await attachedSimpledocs(fastify, ctx, thread.workspaceId, [hints.simpledoc])
      : [];
    if (named.length) documentId = named[0]!;
    else if (!documentId && hints?.title) {
      const docs = await workspaceSimpledocs(fastify.db, ctx, thread.workspaceId);
      const same = sameTitleDoc(hints.title, docs);
      if (same) documentId = await unlessEmpty(fastify, ctx, same);
    }
  }
  // Looks S7 (walk 26 Nov): a new deck in the analyst's own template, attached to this message or asked for. The card
  // is offered in the workspace's looks as they are after it (a template read now is among them); Moe hears what of
  // the template was applied (`template`). No template in play: the offer exactly as before.
  const newDeck = format === "pptx" && !!hints?.outline?.length && !hints.edit && simpleslidesOn();
  const tpl = newDeck
    ? await templateForDeck({ db: fastify.db, who: ctx, log: fastify.log }, thread.workspaceId, {
        attached,
        message: asked,
      }).catch((err: unknown) => {
        fastify.log.warn({ err, threadId }, "files: the chat's template was not read");
        return null;
      })
    : null;
  const deckHints: FileHints | undefined =
    tpl?.use.kind === "look" ? { ...hints, look: tpl.use.lookId, lookAsked: true } : hints;
  const offer = () =>
    offerForThread(
      dbFileServices(fastify, ctx),
      {
        threadId,
        userId: ctx.userId,
        ...thread,
        documentId,
        ...(answerToCome ? { answerToCome } : {}),
        ...(filesRead.length ? { filesRead: [...new Set(filesRead)] } : {}),
      },
      format,
      request,
      deckHints
    );
  if (!tpl) return offer();
  const out = await inWorkspaceLooks(thread.workspaceId, tpl.looks, offer);
  return isRefusal(out) ? out : { ...out, template: tpl.use };
}

/** The deck cards a turn made, read as Start reads them once its answer is stored (lib/file-jobs.ts). */
export type TurnCards = {
  /**
   * Stores each card's rows' (and reading changes') flags as Start reads them now; returns the rows left flagged that
   * name the answer.
   */
  keep(offerIds: readonly string[]): Promise<RowLeft[]>;
  /** One card per answer: the offers the turn put away become `replaced` by the card it kept (`byId`). */
  replace?(offerIds: readonly string[], byId: string): Promise<unknown>;
};

/** The turn's deck cards on Postgres, under the turn's own view (the orchestrator, at the end of a turn). */
export function dbTurnCards(fastify: FastifyInstance, ctx: Ctx): TurnCards {
  const svc = dbFileServices(fastify, ctx);
  return {
    keep: (offerIds) => keepTurnCardFlags(svc, offerIds),
    replace: (offerIds, byId) => replaceTurnOffers(svc, offerIds, byId),
  };
}

/** The answer an offer is made from: the newest assistant message with text at or before the one carrying the offer. */
function answerOfOffer(messages: ThreadMessageRow[], offerId: string): string | null {
  const at = messages.findIndex((m) =>
    (Array.isArray(m.segments) ? m.segments : []).some(
      (seg) =>
        (seg as { type?: unknown }).type === "file_offer" &&
        (seg as { offerId?: unknown }).offerId === offerId
    )
  );
  for (let i = at; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "assistant" && textOf(m).trim()) return m.id;
  }
  return null;
}

/**
 * An offer made outside a turn ("Try again" under a failed file, or the web's own offer) on the Moe bench's record:
 * what was asked, what came back, and the job it follows. The web sends no job id with "Try again", so the parent is
 * worked out, and only where it is sure: the chat's newest failed or stopped job of the format whose offer was made
 * from the same answer as this one. Anything else stays unlinked. The gate comes first: the reads that work it out run
 * only for a record that is on (moe-next/scoped-record.ts), never for a real user's offer on the live service.
 */
async function recordOfferMade(
  fastify: FastifyInstance,
  ctx: Ctx,
  svc: FileServices,
  o: { threadId: string; workspaceId: string; format: FileFormat | null; out: FileOffer | Refusal }
): Promise<void> {
  if (!svc.record?.on()) return;
  try {
    const format = isRefusal(o.out) ? o.format : o.out.format;
    const offerId = isRefusal(o.out) ? null : o.out.offerId;
    const orec = await openRecord(svc.record, {
      scope: "offer",
      runId: o.threadId,
      workspaceId: o.workspaceId,
      format,
      jobId: offerId,
      parentJobId: null,
      forRoundId: null,
      messageId: null,
      links: async () => {
        if (!offerId) return {};
        const messages = await loadThreadMessages(fastify.db, ctx, o.threadId);
        const answer = answerOfOffer(messages, offerId);
        if (!answer) return {};
        const ended = await withRLS(fastify.db, ctx, (tx) =>
          tx
            .select({ id: fileJobs.id, offerId: fileJobs.offerId })
            .from(fileJobs)
            .where(
              and(
                eq(fileJobs.threadId, o.threadId),
                eq(fileJobs.kind, "job"),
                inArray(fileJobs.status, ["failed", "stopped"]),
                ...(format ? [eq(fileJobs.format, format)] : [])
              )
            )
            .orderBy(desc(fileJobs.updatedAt))
            .limit(20)
        );
        const parent = ended.find(
          (j) => j.offerId && answerOfOffer(messages, j.offerId) === answer
        );
        return parent ? { parentJobId: parent.id, parentInferred: true } : {};
      },
    });
    if (!orec.enabled) return;
    orec.done("file", "offer.made", {
      input: { toolArgs: { format: o.format } },
      output: {
        toolResult: clipValue(o.out),
        ...(isRefusal(o.out)
          ? { decision: { guard: o.out.error, verdict: "refused", why: o.out.message } }
          : {}),
        instance: instanceName(),
      },
    });
    void orec.finish();
  } catch {
    // The record never costs the offer.
  }
}

const isRefusal = (x: unknown): x is Refusal =>
  !!x && typeof x === "object" && typeof (x as Refusal).status === "number";

const refuse = (reply: FastifyReply, r: Refusal) =>
  reply.status(r.status).send({ ...(r.extra ?? {}), error: r.error, message: r.message });

const UUID = z.string().uuid();

export async function registerFilesRoutes(
  fastify: FastifyInstance,
  opts: FilesRouteOptions = {}
): Promise<void> {
  const auth = { onRequest: [fastify.authenticate] };
  const servicesFor = opts.services ?? dbFileServices;
  const threadOf = opts.thread ?? dbThread;
  const accessTo = opts.access ?? dbAccess;
  const appendSegment = opts.appendSegment ?? dbAppendSegment;
  /** A lost segment only costs the card after a reload; the offer or job itself is saved. */
  const keepSegment = async (
    ctx: Ctx,
    threadId: string,
    segment: MessageSegmentFileOffer | MessageSegmentFileJob
  ) => {
    try {
      await appendSegment(fastify, ctx, threadId, segment);
    } catch (err) {
      fastify.log.error({ err, threadId, segment }, "files: the chat segment was not saved");
    }
  };
  const ctxOf = (request: FastifyRequest): Ctx => ({
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
    orgRole: request.authUser!.activeOrgRole ?? null,
  });

  const badBody = (reply: FastifyReply, message: string) =>
    reply.status(400).send({ error: "invalid_body", message });

  fastify.post<{ Body: unknown }>(
    "/moe/files/offer",
    auth,
    inContentScope(fastify, workspaceOfThread(fastify), async (request, reply) => {
      const parsed = fileOfferRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success || !UUID.safeParse(parsed.data.threadId).success)
        return badBody(reply, "Send a threadId and, if you like, a format.");
      const ctx = ctxOf(request);
      const thread = await threadOf(fastify, ctx, parsed.data.threadId);
      if (!thread) return reply.status(404).send({ error: "thread_not_found" });
      if (!(await accessTo(fastify, ctx, reply, thread.workspaceId, "editor"))) return;
      const gate = { bench: parsed.data.bench === true };
      const svc = servicesFor(fastify, ctx, gate);
      // Looks S7: the card lists the workspace's own looks and takes one as its default or Moe's (inSvcLooks).
      return inSvcLooks(svc, thread.workspaceId, async () => {
        // "Try again" under a deck: the outline, title and reader the analyst agreed, copied from the job's offer. Under a
        // spreadsheet: its offer's request and title (the web sends no job for one: the chat's newest failed one is it).
        const again = parsed.data.againOf
          ? await againHints(svc, parsed.data.againOf, parsed.data.threadId)
          : await againOfNewest(svc, parsed.data.threadId, parsed.data.format);
        const out = await offerForThread(
          svc,
          {
            threadId: parsed.data.threadId,
            userId: ctx.userId,
            ...thread,
            ...(again ? { documentId: again.documentId } : {}),
          },
          parsed.data.format,
          again?.request ?? null,
          again?.hints
        );
        const record = () =>
          recordOfferMade(fastify, ctx, servicesFor(fastify, ctx, gate), {
            threadId: parsed.data.threadId,
            workspaceId: thread.workspaceId,
            format: parsed.data.format ?? null,
            out,
          });
        if (isRefusal(out)) {
          await record();
          return refuse(reply, out);
        }
        await keepSegment(ctx, out.threadId, { type: "file_offer", offerId: out.offerId });
        await record();
        return reply.status(201).send(out);
      });
    })
  );

  /** The bench marker of a request with no schema of its own: `{ "bench": true }` (decline, Stop) or `?bench=1` (the job poll). */
  const benchOf = (request: FastifyRequest): RecordGate => ({
    bench:
      (request.body as { bench?: unknown } | null | undefined)?.bench === true ||
      (request.query as { bench?: unknown } | null | undefined)?.bench === "1",
  });

  /** 3.5.16: the card as this reader sees it: whether they are the analyst whose chat made it. */
  const viewed = <T extends object>(shown: T, owner: string, request: FastifyRequest) => ({
    ...shown,
    viewerOwns: owner === ctxOf(request).userId,
  });

  /** The offer under the caller's view, with a role check; null = already replied. */
  async function offerWithAccess(
    request: FastifyRequest<{ Params: { offerId: string } }>,
    reply: FastifyReply,
    minRole: MinRole
  ) {
    const ctx = ctxOf(request);
    const svc = servicesFor(fastify, ctx, benchOf(request));
    const offer = await svc.store.getOffer(request.params.offerId);
    if (!offer) {
      reply.status(404).send({ error: "offer_not_found" });
      return null;
    }
    if (!(await accessTo(fastify, ctx, reply, offer.workspaceId, minRole))) return null;
    return { svc, offer };
  }

  fastify.get<{ Params: { offerId: string } }>(
    "/moe/files/offers/:offerId",
    auth,
    async (request, reply) => {
      const found = await offerWithAccess(request, reply, "viewer");
      if (!found) return;
      const { svc, offer } = found;
      const shown = await inSvcLooks(svc, offer.workspaceId, () => offerShown(svc, offer));
      // 3.5.16: whether the reader is the analyst, so a long deck's storyline is drawn read-only for a colleague.
      return reply.send(viewed(shown, offer.userId, request));
    }
  );

  fastify.post<{ Params: { offerId: string } }>(
    "/moe/files/offers/:offerId/decline",
    auth,
    async (request, reply) => {
      const found = await offerWithAccess(request, reply, "editor");
      if (!found) return;
      const offer = await inSvcLooks(found.svc, found.offer.workspaceId, () =>
        declineOffer(found.svc, found.offer.id)
      );
      return offer ? reply.send(offer) : reply.status(404).send({ error: "offer_not_found" });
    }
  );

  // A new deck's card edits (S6), saved as the analyst makes them. Under RLS: only a member of the chat's workspace
  // reads the card (404 otherwise), and only an editor changes it, as only an editor starts it.
  fastify.put<{ Params: { offerId: string }; Body: unknown }>(
    "/moe/files/offers/:offerId/card",
    auth,
    async (request, reply) => {
      const parsed = fileCardSaveSchema.safeParse(request.body ?? {});
      if (!parsed.success) return badBody(reply, "Send the card's version and its rows.");
      const found = await offerWithAccess(request, reply, "editor");
      if (!found) return;
      // 3.5.16: a long deck's storyline is the analyst's (and Moe's) to edit; a colleague's save is refused.
      const out = await inSvcLooks(found.svc, found.offer.workspaceId, () =>
        saveCard(found.svc, found.offer.id, parsed.data, ctxOf(request).userId)
      );
      if (!out) return reply.status(404).send({ error: "offer_not_found" });
      if (isRefusal(out)) return refuse(reply, out);
      return reply.send(viewed(out, found.offer.userId, request));
    }
  );

  fastify.post<{ Body: unknown }>(
    "/moe/files/jobs",
    auth,
    inContentScope(fastify, workspaceOfOffer(fastify), async (request, reply) => {
      const parsed = fileJobRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) return badBody(reply, "Send the offerId and the answers.");
      const ctx = ctxOf(request);
      // The job inherits its Start request's bench marker: its record, if any, is decided here.
      const svc = servicesFor(fastify, ctx, { bench: parsed.data.bench === true });
      const offer = await svc.store.getOffer(parsed.data.offerId);
      if (!offer) return reply.status(404).send({ error: "offer_not_found" });
      if (!(await accessTo(fastify, ctx, reply, offer.workspaceId, "editor"))) return;
      // Looks S7: a `ws-` look picked on the card (or the workspace's default) resolves as the deck's look at Start.
      const out = await inSvcLooks(svc, offer.workspaceId, () =>
        startJob(svc, offer.id, {
          userId: ctx.userId,
          answers: parsed.data.answers,
          onlyPartsWithMaterial: parsed.data.onlyPartsWithMaterial,
          ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
          ...(parsed.data.look !== undefined ? { look: parsed.data.look } : {}),
          ...(parsed.data.outline !== undefined ? { outline: parsed.data.outline } : {}),
          ...(parsed.data.thesis !== undefined ? { thesis: parsed.data.thesis } : {}),
          ...(parsed.data.deckType !== undefined ? { deckType: parsed.data.deckType } : {}),
          ...(parsed.data.cardVersion !== undefined
            ? { cardVersion: parsed.data.cardVersion }
            : {}),
          ...(parsed.data.acceptCapUsd !== undefined
            ? { acceptCapUsd: parsed.data.acceptCapUsd }
            : {}),
        })
      );
      if (isRefusal(out)) return refuse(reply, out);
      await keepSegment(ctx, out.threadId, { type: "file_job", jobId: out.id });
      return reply.status(201).send(out);
    })
  );

  /** The job under the caller's view, with a role check; null = already replied. */
  async function jobWithAccess(
    request: FastifyRequest<{ Params: { jobId: string } }>,
    reply: FastifyReply,
    minRole: MinRole
  ) {
    const ctx = ctxOf(request);
    const svc = servicesFor(fastify, ctx, benchOf(request));
    const job = await svc.store.getJob(request.params.jobId);
    if (!job) {
      reply.status(404).send({ error: "job_not_found" });
      return null;
    }
    if (!(await accessTo(fastify, ctx, reply, job.workspaceId, minRole))) return null;
    return { svc, job };
  }

  fastify.get<{ Params: { jobId: string } }>(
    "/moe/files/jobs/:jobId",
    auth,
    inContentScope(fastify, workspaceOfJob(fastify), async (request, reply) => {
      const found = await jobWithAccess(request, reply, "viewer");
      if (!found) return;
      const job = await readJob(found.svc, found.job.id);
      return job ? reply.send(job) : reply.status(404).send({ error: "job_not_found" });
    })
  );

  /** Slides: the preview's laid-out pages (the shared design layout; the web draws them with design/render.tsx). */
  fastify.get<{ Params: { jobId: string } }>(
    "/moe/files/jobs/:jobId/preview",
    auth,
    async (request, reply) => {
      const found = await jobWithAccess(request, reply, "viewer");
      if (!found) return;
      const path = found.job.detail.previewPath;
      const bytes = path ? await getFile(path) : null;
      if (!bytes) return reply.status(404).send({ error: "preview_not_ready" });
      return reply.header("content-type", "application/json").send(bytes);
    }
  );

  /** simpleslides: the deck's pages so far (a SimpleDeck), each time one is finished. */
  fastify.get<{ Params: { jobId: string } }>(
    "/moe/files/jobs/:jobId/pages",
    auth,
    async (request, reply) => {
      const found = await jobWithAccess(request, reply, "viewer");
      if (!found) return;
      const path = found.job.detail.pagesPath;
      const bytes = path ? await getFile(path) : null;
      if (!bytes) return reply.status(404).send({ error: "pages_not_ready" });
      return reply.header("content-type", "application/json").send(bytes);
    }
  );

  fastify.post<{ Params: { jobId: string } }>(
    "/moe/files/jobs/:jobId/stop",
    auth,
    async (request, reply) => {
      const found = await jobWithAccess(request, reply, "editor");
      if (!found) return;
      const job = await stopJob(found.svc, found.job.id);
      return job ? reply.send(job) : reply.status(404).send({ error: "job_not_found" });
    }
  );
}
