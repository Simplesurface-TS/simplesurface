/**
 * Filing (LEAD-CONTRACT.md Appendix F) — Moe puts answers into the report when the analyst asks ("Add to report", /update,
 * or in words through Moe's put_in_report tool). Nothing is filed after an answer by itself (13 Oct).
 *
 *   POST /moe/file                      FileRequest          → Filing (201) | 200 { filing: null } | 400 not_asked
 *   GET  /moe/file/:filingId                                 → Filing + { answerAt, sourceNs, sources }
 *   POST /moe/file/:filingId/answer     FilingAnswerRequest (a clash, a detour, "Add it as a part", a nudge) → Filing
 *   POST /moe/file/:filingId/undo                            → Filing (undone) | 409 { reason }
 *   GET  /moe/file/thread/:threadId                          → ThreadReportState (+ answerNext, answerReplies: the
 *                                                             chips Moe wrote with its newest answer, moe-next/chips.ts)
 *
 * With no report yet, the filing makes one under the answer's heading, else "Untitled simpledoc" (14 Oct: nothing is
 * asked first; R10, 18 Nov: never a sentence of the chat).
 *
 * Engine: moe-next/filing/ (on top of moe-next/update/). Storage: the thread's messages (file-store.ts). Document
 * writes: file-doc-port.ts. Access: the thread's workspace (editor to write). Billing: the chat's gate and settle,
 * as /moe/update — when the gate fails, the filing says so in plain words (`notFiled`) instead of a 402.
 *
 * The lead (LEAD-CONTRACT.md): each filing call gets the turn's briefing and the chat so far, and gives the next
 * questions and a nudge candidate; the nudge budget is applied here, in code (moe-next/filing/lead.ts), from the
 * thread's `nudges`.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  FILING_PARTS_LABEL,
  fileRequestSchema,
  filingAnswerRequestSchema,
  type ThreadReportState,
} from "@simplesurface/shared";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { isUnmeteredUser, shouldBlockForTrialExpiry } from "../../lib/credits/enforcement.js";
import { getAccountGateState } from "../../lib/credits/ledger.js";
import { ownPayer, payerRefusal, resolvePayer, type Payer } from "../../lib/credits/payer.js";
import {
  companyBalanceRefusal,
  companyRefusalContext,
  orgRefusalWords,
} from "../../lib/credits/org-billing.js";
import {
  chargeStatus,
  donePriceUsd,
  getBillingPolicy,
  recordUsageEvent,
  settleUsageForRun,
  turnUsageTotals,
} from "../../lib/credits/metered-usage.js";
import { withMeteringRetry } from "../../lib/credits/metering-write-guard.js";
import { filingAsk } from "../../lib/credits/asks.js";
import { withRLS } from "../../db/with-rls.js";
import { MODELS, type Host, type ModelInfo } from "../../moe-next/models.js";
import { providerKey } from "../../moe-next/keys.js";
import type { CallResult } from "../../moe-next/llm.js";
import {
  UpdatePlanError,
  type ModelCall,
  type PlannedChange,
} from "../../moe-next/update/engine.js";
import {
  buildMaterial,
  withTurnCalcs,
  type TurnCalcs,
  researchAnswers,
  textOf,
  type Material,
} from "../../moe-next/update/material.js";
import { newSimpledocTitle } from "../../moe-next/put-in-report.js";
import {
  addAsPart,
  answerQuestion,
  EMPTY_INTERNALS,
  isSilent,
  runFiling,
  undoPlan,
  type StoredFiling,
} from "../../moe-next/filing/engine.js";
import {
  answerNudge,
  candidateNudge,
  decideNudge,
  recordShown,
  threadDigest,
} from "../../moe-next/filing/lead.js";
import { formatBriefing, reportFacts } from "../../moe-next/briefing.js";
import { undoChanged } from "../../moe-next/filing/undo.js";
import { undoSheetChange } from "../../sheets/undo.js";
import { editHover } from "../../moe-next/edit-simpledoc.js";
import { filingDocParts } from "../../moe-next/filing/doc-parts.js";
import type { FilingPort, PortError } from "../../moe-next/filing/port.js";
import type { LeftOut } from "../../moe-next/filing/leave-out.js";
import { logVoiceDrop, voiceOutcome, type FastCall } from "../../moe-next/voice.js";
import { filingQueue, type ThreadQueue } from "../../moe-next/filing/queue.js";
import type { RunPersistContext, TurnOwner } from "./persistence.js";
import { inProcessFilingPort } from "./file-doc-port.js";
import { gatherBriefing } from "./briefing.js";
import {
  appendFiling,
  filingsOf,
  findFiling,
  lastFilingSeq,
  mayOfferOffPlan,
  newFilingId,
  fileTarget,
  resolveForceMessage,
  saveState,
  stateOf,
  updateFiling,
  type ThreadFileState,
} from "./file-store.js";
import {
  loadSessionSources,
  loadThread,
  loadThreadMessages,
  type ThreadMessageRow,
  type ThreadRow,
} from "./update-store.js";
import { citedSourceIds } from "./harness-turn.js";
import { clipValue, currentRoundId, recordCalls } from "../../moe-next/call-capture.js";
import { NO_RECORDS, gated, openRecord, type RecordStarter } from "../../moe-next/scoped-record.js";
import type { TurnRecord } from "../../moe-next/trace.js";
import { inContentScope, workspaceOfFiling, workspaceOfThread } from "./content-scope.js";
import { defineNumber, defineTable } from "../../moe-content/store.js";
import { workspaceSimpledocs, type WorkspaceSimpledoc } from "./simpledoc-match.js";

export type FileRouteOptions = {
  /** The model call (tests pass a scripted one). Defaults to moe-next/llm.ts `chat`. */
  call?: ModelCall;
  /** The simple.doc bridge (tests pass a fake). Defaults to the in-process foundation routes. */
  docPort?: (fastify: FastifyInstance, request: FastifyRequest) => FilingPort;
  skipApiKeyCheck?: boolean;
  queue?: ThreadQueue;
  now?: () => Date;
  /**
   * The chat voice's model call (moe-next/voice.ts): a refused filing's line (tests pass a scripted one). Defaults to moe-next/llm.ts `chat`.
   */
  fastCall?: FastCall;
  /** The Moe bench's records of filings and post-turn requests (moe-next/scoped-record.ts). Default: the database's. */
  records?: RecordStarter;
  /** F1: the workspace's simpledocs a filing may go into (tests pass a list). Default: the database's, under RLS. */
  simpledocs?: (
    fastify: FastifyInstance,
    request: FastifyRequest,
    workspaceId: string
  ) => Promise<WorkspaceSimpledoc[]>;
};

const UUID = z.string().uuid();
/** The chat as the lead reads it (newest turns kept). */
const LEAD_CHAT_CHARS = 3_000;

// --- content/quickwins: the plain words of a failed billing gate (copy:file.GATE_WORDS, shown on the filed line with
// "Try again"), and how much of the chat the lead and the next questions read (setting:file.lead_chat_chars). ---
const GATE_WORDS = defineTable("copy:file.GATE_WORDS", {
  trial_expired: "Top up your balance to keep going; nothing was added.",
  out_of_budget: "Your balance is empty, so nothing was added.",
});
const leadChatChars = defineNumber("setting:file.lead_chat_chars", LEAD_CHAT_CHARS);

/** The gate's words, by reason, as the content store has them. */
export const gateWords = (): Record<string, string> => ({ ...GATE_WORDS() });

/** One metered event per paid model call, at its host and price — the same shape as /moe/update. */
export function meteredCalls(calls: CallResult[], step: string) {
  return calls
    .filter((c) => c.usd > 0)
    .map((c) => ({
      provider: c.host,
      model: (MODELS[c.model] as ModelInfo).hosts[c.host as Host]?.id ?? c.model,
      operation: `llm.${step}`,
      providerCostUsd: c.usd,
      units: { inputTokens: c.inTok, cachedInputTokens: c.cachedTok, outputTokens: c.outTok },
    }));
}

/**
 * Who pays for a filing (K6: lib/credits/payer.ts), and the account; its settle runs on `payer.run`. `charged` is the
 * one charge rule (chargeStatus, money M1): false for an admin, a free domain or no account, whose filing line says
 * "· not charged".
 */
type Billing = { unmetered: boolean; charged: boolean; accountId: string | null; payer: Payer };

/** What a filing cost at our prices, for its line ("Added to … · 3¢"), and whether it was charged. */
type FilingPrice = { priceUsd: number; charged: boolean };

/** The filing's line says what it cost (money M1): stored on the filing, so a reload says it too. */
function withPrice(stored: StoredFiling, price: FilingPrice): void {
  stored.filing.priceUsd = Number(price.priceUsd.toFixed(6));
  stored.filing.charged = price.charged;
}

/**
 * The filing steps the routes below and Moe's put_in_report tool (routes/moe/put-in-report.ts) share: the billing
 * gate, metering, one filing of the thread's answers (or one forced answer).
 * None of them queue: callers run them inside the thread's filing queue.
 */
export function createFiler(fastify: FastifyInstance, opts: FileRouteOptions = {}) {
  const portFor = opts.docPort ?? inProcessFilingPort;
  const queue = opts.queue ?? filingQueue;
  const now = opts.now ?? (() => new Date());
  // Decorated by plugins/db.ts (the BYPASSRLS handle stays out of this route); absent in a bare test app.
  const records = opts.records ?? fastify.moeRecords ?? NO_RECORDS;

  const ctxOf = (request: FastifyRequest): RunPersistContext => ({
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
  });
  /** F1: the workspace's live simpledocs, newest first, as the caller may see them. */
  const simpledocsOf = (request: FastifyRequest, workspaceId: string) =>
    opts.simpledocs
      ? opts.simpledocs(fastify, request, workspaceId)
      : workspaceSimpledocs(fastify.db, ctxOf(request), workspaceId);

  /**
   * The chat's credit gate (orchestrator.ts), for the workspace the filing is in: who pays follows its pay switch
   * (K6). A refusal comes back as plain words, never as a 402.
   */
  async function billingGate(
    request: FastifyRequest,
    workspaceId: string | null
  ): Promise<Billing | { refused: string }> {
    const ctx = ctxOf(request);
    if (await isUnmeteredUser(fastify.db, ctx.userId))
      return {
        unmetered: true,
        charged: false,
        accountId: null,
        payer: await ownPayer(fastify.db, ctx),
      };
    const policy = await getBillingPolicy(fastify.db);
    let payer = await resolvePayer(fastify, ctx, workspaceId);
    const team = payerRefusal(payer);
    let account = payer.account;
    // The workspace's funding has no account: refused, never the member's own balance instead.
    if (!account && payer.kind === "workspace") return { refused: team!.message };
    if (!account) {
      // Launch A-N5: a company with no shared balance yet — say who sets it up, never bill a personal balance.
      const orgRefusal =
        policy.enforcementMode === "enforce"
          ? await companyBalanceRefusal(fastify, ctx, request.authUser!.activeOrgRole)
          : null;
      if (orgRefusal)
        return { refused: orgRefusalWords(orgRefusal, "not_set_up", "so nothing was added") };
      await fastify.ensureUserBillingAccount(ctx.userId);
      payer = await ownPayer(fastify.db, ctx, payer.team);
      account = payer.account;
    }
    if (!account) return { unmetered: false, charged: false, accountId: null, payer };
    const gate = await payer.run((tx) => getAccountGateState(tx, account!.accountId));
    if (policy.enforcementMode === "enforce" && gate) {
      const expired = shouldBlockForTrialExpiry({
        plan: gate.plan,
        trialEndsAt: gate.trialEndsAt,
        hasPurchased: gate.hasPurchased,
      });
      if (expired || gate.balanceCredits <= 0) {
        // K6 — a workspace with more than one person: whose balance is empty, in the Bench's words.
        if (team) return { refused: team.message };
        const company = await companyRefusalContext(
          fastify,
          account.ownerType,
          ctx.orgId,
          request.authUser!.activeOrgRole
        );
        if (company && !expired)
          return { refused: orgRefusalWords(company, "empty", "so nothing was added") };
        return { refused: GATE_WORDS()[expired ? "trial_expired" : "out_of_budget"] };
      }
    }
    const { charged } = await chargeStatus(fastify.db, {
      userId: ctx.userId,
      accountId: account.accountId,
      policy,
    });
    return { unmetered: false, charged, accountId: account.accountId, payer };
  }

  /**
   * Records every paid call of one filing on the thread's run, then settles them (one debit). Returns what it cost at
   * our prices, from the metered record (the chat line's rule, donePriceUsd): the charged amount, or on an account
   * never charged what it would have cost.
   */
  async function meterAndSettle(
    request: FastifyRequest,
    input: {
      thread: ThreadRow;
      filingId: string;
      step: string;
      calls: CallResult[];
      billing: Billing;
      /** The question this filing is part of (Moe filing in a turn): its charge is that question's. Else its own. */
      ask?: string;
    }
  ): Promise<FilingPrice> {
    const ctx = ctxOf(request);
    const events = meteredCalls(input.calls, input.step);
    if (!events.length) return { priceUsd: 0, charged: input.billing.charged };
    const keys: string[] = [];
    let seq = 0;
    const step = input.step;
    for (const e of events) {
      const idempotencyKey = `${input.thread.id}:${input.filingId}:${step}:${++seq}:${e.operation}`;
      keys.push(idempotencyKey);
      await withMeteringRetry(
        () =>
          withRLS(fastify.db, ctx, (tx) =>
            recordUsageEvent(tx, {
              idempotencyKey,
              userId: ctx.userId,
              orgId: ctx.orgId,
              workspaceId: input.thread.workspaceId,
              accountId: input.billing.accountId,
              moeRunId: input.thread.id,
              provider: e.provider,
              model: e.model,
              operation: e.operation,
              providerCostUsd: e.providerCostUsd,
              units: e.units,
              billable: !input.billing.unmetered,
              freeReason: input.billing.unmetered ? "internal" : null,
              metadata: {
                filingId: input.filingId,
                ask: input.ask ?? filingAsk(input.thread.id, input.filingId),
              },
            })
          ),
        {
          site: "moe.file.recordMetered",
          operation: e.operation,
          providerCostUsd: e.providerCostUsd,
          idempotencyKey,
          runId: input.thread.id,
          workspaceId: input.thread.workspaceId,
        },
        fastify.log
      );
    }
    if (!input.billing.unmetered) {
      try {
        await input.billing.payer.run((tx) =>
          settleUsageForRun(tx, {
            moeRunId: input.thread.id,
            userId: ctx.userId,
            idempotencyKeys: keys,
            action: "moe_chat",
            description: "Moe filing",
          })
        );
      } catch (err) {
        fastify.log.error({ err, runId: input.thread.id }, "moe.file settle failed");
      }
    }
    // Charge first, then the amount the line says (the one billing rule).
    try {
      const spent = await withRLS(fastify.db, ctx, (tx) =>
        turnUsageTotals(tx, { moeRunId: input.thread.id, idempotencyKeys: keys })
      );
      const policy = await getBillingPolicy(fastify.db);
      return {
        priceUsd: donePriceUsd(spent, { charged: input.billing.charged, policy }),
        charged: input.billing.charged,
      };
    } catch (err) {
      fastify.log.warn({ err, runId: input.thread.id }, "moe.file could not read its cost");
      return { priceUsd: 0, charged: input.billing.charged };
    }
  }

  /** A filing that did nothing, with the reason in plain words (stored, so a reload still shows the line). */
  const notFiledFiling = (
    thread: ThreadRow,
    documentId: string | null,
    reason: string,
    createdReport = false
  ): StoredFiling => ({
    filing: {
      id: newFilingId(thread.id),
      threadId: thread.id,
      documentId,
      documentTitle: null,
      createdReport,
      versionId: null,
      entries: [],
      question: null,
      offPlan: null,
      next: [],
      nudge: null,
      notFiled: reason.slice(0, 300),
      undone: false,
      costUsd: 0,
      createdAt: now().toISOString(),
    },
    internals: { ...EMPTY_INTERNALS },
  });

  /** The filing's last record rows: what it did (or why it failed), then the record closes. */
  function endFiling(
    frec: TurnRecord,
    run: Awaited<ReturnType<typeof runFiling>> | null,
    err: unknown,
    /** The parts the filing touched, before and after (the bench's Document tab); null when it wrote nothing. */
    parts: ReturnType<typeof filingDocParts> = null
  ): void {
    if (!frec.enabled) return;
    const f = run?.stored.filing;
    frec.done("report", "filing.result", {
      output: run
        ? {
            entries: clipValue(f!.entries),
            question: clipValue(f!.question),
            offPlan: clipValue(f!.offPlan),
            notFiled: f!.notFiled,
            notAdded: clipValue(f!.notAdded),
            next: f!.next,
            checks: clipValue(run.stored.internals.checks ?? null),
            style: clipValue(run.style ?? null),
          }
        : { error: err instanceof Error ? err.message.slice(0, 300) : "the filing failed" },
    });
    // The snapshot goes under `toolResult`, a body: the polled reads leave it out, the one-row read serves it.
    if (parts)
      frec.done("report", FILING_PARTS_LABEL, {
        output: { parts: parts.parts, toolResult: parts.snapshot },
      });
    void frec.finish({ ok: !!run });
  }

  /**
   * Files the thread's unfiled answers into its report (or one forced answer). Runs inside the thread's queue.
   * Returns the stored filing, or null when there is nothing to show.
   */
  async function fileNow(
    request: FastifyRequest,
    input: {
      thread: ThreadRow;
      documentId: string;
      forceSeq: number | null;
      createdReport: boolean;
      billing: Billing;
      /** The forced answer's message id: the filing's line shows under it (`Filing.forMessageId`). */
      forMessageId?: string;
      /** The request came from a bench workspace (the Moe bench may record this filing; see scoped-record.ts). */
      bench?: boolean;
      /**
       * Content Moe wrote (put_in_report `content`): filed as this material, never the thread's answers, where Moe
       * named (`changes`), else where it fits.
       */
      content?: {
        material: Material;
        changes?: PlannedChange[];
        leftOut?: LeftOut[];
        unchecked?: LeftOut[];
      };
      /** The running turn that files it (Moe's put_in_report): stored hidden once another turn owns the chat. */
      owner?: TurnOwner;
      /** The question this filing is part of (Moe's put_in_report in its turn): the charge carries its ask. */
      ask?: string;
      /**
       * The calculations of the answer being filed as it is saved: its run summary, which keeps them, is written after
       * this filing (update/material.ts withTurnCalcs).
       */
      turnCalcs?: TurnCalcs;
    }
  ): Promise<StoredFiling | null> {
    const ctx = ctxOf(request);
    const { thread, documentId } = input;
    const keep = (stored: StoredFiling) => {
      if (input.forMessageId) stored.filing.forMessageId = input.forMessageId;
      return appendFiling(fastify.db, ctx, thread.id, stored, input.owner);
    };
    const port = portFor(fastify, request);
    const doc = await port.load(documentId);
    if (!doc.ok) {
      const reason =
        doc.status === 404
          ? "The simpledoc is no longer there, so nothing was added."
          : "Moe couldn't open the simpledoc, so nothing was added.";
      const stored = notFiledFiling(thread, documentId, reason, input.createdReport);
      await keep(stored);
      return stored;
    }
    if (doc.workspaceId !== thread.workspaceId) {
      const stored = notFiledFiling(
        thread,
        documentId,
        "That simpledoc is in another workspace, so nothing was added.",
        input.createdReport
      );
      await keep(stored);
      return stored;
    }
    const messages = await loadThreadMessages(fastify.db, ctx, thread.id);
    const sources = await loadSessionSources(fastify.db, ctx, thread, {
      sourceIds: citedSourceIds(messages),
    });
    const filings = filingsOf(messages);
    const material =
      input.content?.material ??
      withTurnCalcs(
        buildMaterial({
          messages,
          sources,
          documentId,
          sinceSeq: lastFilingSeq(filings, stateOf(messages).state),
          onlySeqs: input.forceSeq !== null ? new Set([input.forceSeq]) : undefined,
          noReuse: true,
        }),
        input.turnCalcs
      );
    if (!material.answers.length) return null;
    const newest = material.answers[material.answers.length - 1]!;
    const answerAt = input.content
      ? now().toISOString()
      : (messages.find((m) => m.sequenceNum === newest.seq)?.createdAt.toISOString() ?? null);
    const filingId = newFilingId(thread.id);
    const found = stateOf(messages);
    const docInput = {
      json: doc.json,
      map: doc.map,
      analystEdited: doc.analystEdited,
      title: doc.title,
    };
    // The lead's inputs: the same briefing the turn had (with the facts the app sent then) and the chat so far.
    const briefing = await gatherBriefing(fastify, request, {
      workspaceId: thread.workspaceId,
      threadId: thread.id,
      messages,
      facts: found.state.facts,
      report: { documentId, doc: docInput },
    }).catch((err: unknown) => {
      fastify.log.warn({ err, runId: thread.id }, "moe.file: briefing failed; filing without it");
      return null;
    });
    const asked = messages.flatMap((m) => (m.role === "user" && textOf(m) ? [textOf(m)] : []));

    let run: Awaited<ReturnType<typeof runFiling>>;
    const call = opts.call ?? (await defaultCall());
    // The filing's record (the Moe bench): what it was given, every model call (planner, writers), what it did. A
    // filing Moe's put_in_report makes inside a turn links to that turn.
    const forRoundId = currentRoundId();
    // The gate comes first (moe-next/scoped-record.ts): inside a traced turn the turn is the marker; the Add to report
    // button's request carries `bench`. On the live service a plain user's filing reads and writes nothing for it.
    const frec = await openRecord(
      gated(records, { bench: input.bench, userId: request.authUser?.id }),
      {
        scope: "filing",
        runId: thread.id,
        workspaceId: thread.workspaceId,
        jobId: filingId,
        parentJobId: null,
        forRoundId,
        messageId: input.forMessageId ?? null,
      }
    );
    if (frec.enabled)
      frec.done("report", "filing.start", {
        input: {
          documentId,
          forceSeq: input.forceSeq,
          createdReport: input.createdReport,
          content: !!input.content,
          forcedChanges: clipValue(input.content?.changes ?? null),
          leftOut: clipValue(input.content?.leftOut ?? null),
          ...(input.content?.unchecked?.length
            ? { unchecked: clipValue(input.content.unchecked) }
            : {}),
        },
        output: {
          answers: material.answers.map((a) => ({ id: a.id, seq: a.seq })),
          throughSeq: material.throughSeq,
          reused: material.reused,
          leftBehind: material.leftBehind ?? 0,
          sources: material.sources.length,
        },
      });
    try {
      run = await recordCalls(frec, "filing", () =>
        runFiling({
          filingId,
          threadId: thread.id,
          documentId,
          docTitle: doc.map.title ?? doc.title,
          doc: docInput,
          material,
          answerAt,
          force: input.forceSeq !== null || !!input.content,
          offerOffPlan: mayOfferOffPlan(filings, documentId),
          createdReport: input.createdReport,
          call,
          port,
          now,
          tier: thread.tier,
          forcedChanges: input.content?.changes,
          ...(input.content?.leftOut ? { leftOut: input.content.leftOut } : {}),
          ...(input.content?.unchecked ? { unchecked: input.content.unchecked } : {}),
          lead: briefing
            ? {
                briefing: formatBriefing(briefing),
                chat: threadDigest(messages, { maxChars: leadChatChars(), keep: "newest" }),
                asked,
              }
            : null,
        })
      );
    } catch (err) {
      endFiling(frec, null, err);
      const calls = err instanceof UpdatePlanError ? err.calls : [];
      const price = await meterAndSettle(request, {
        thread,
        filingId,
        step: "file",
        calls,
        billing: input.billing,
        ...(input.ask ? { ask: input.ask } : {}),
      });
      fastify.log.warn({ err, runId: thread.id, filingId }, "moe.file failed");
      const stored = notFiledFiling(
        thread,
        documentId,
        "Moe couldn't work out where this goes. Try again.",
        input.createdReport
      );
      stored.filing.id = filingId;
      withPrice(stored, price);
      await keep(stored);
      return stored;
    }
    const price = await meterAndSettle(request, {
      thread,
      filingId,
      step: "file",
      calls: run.calls,
      billing: input.billing,
      ...(input.ask ? { ask: input.ask } : {}),
    });
    const { stored } = run;
    withPrice(stored, price);
    // The report after the filing, read only when the record is on (a bench filing) and something went in: never a
    // read for a user the record skips. The nudge below reuses it rather than reading again.
    const recordedAfter =
      frec.enabled && stored.filing.entries.length
        ? await port.load(documentId).catch(() => null)
        : null;
    endFiling(
      frec,
      run,
      null,
      recordedAfter?.ok
        ? filingDocParts({ documentId, filingId, before: doc.json, after: recordedAfter.json })
        : null
    );
    if (input.content && stored.filing.notAdded) {
      // Content is no answer that "Add it as a part" could file later: the line just says nothing went in.
      stored.filing.notFiled = `${stored.filing.notAdded.text}.`;
      stored.filing.notAdded = null;
      stored.internals.notAdded = null;
    }
    // Every answer this filing read is covered now, whatever came of it, and so is every older one: the filing after
    // the next answer never reads them again. "Add to report" (forced) covers the answer it names the same way.
    const failed =
      !!stored.filing.notFiled && !stored.filing.entries.length && !stored.filing.question;
    let nextState = found.state;
    if (!failed && material.throughSeq > found.state.consumedThroughSeq)
      nextState = { ...nextState, consumedThroughSeq: material.throughSeq };

    // The lead line's one nudge, after the budget. Never a file: a file is offered only when the analyst asks for one
    // (Moe's make_file). The nudge reads the report as it is now.
    if (!failed && briefing) {
      // The one numbering of answers (update/material.ts answerNumbers): /update's own messages are not answers.
      const answers = researchAnswers(messages).length;
      let report = briefing.report;
      // Nothing filed: the report is as loaded above.
      const after = stored.filing.entries.length
        ? (recordedAfter ?? (await port.load(documentId)))
        : doc;
      if (after.ok) report = reportFacts(documentId, after);
      const nudge = decideNudge({
        answers,
        nudges: found.state.nudges,
        exploring: found.state.exploring,
        questionPending: !!(stored.filing.question || stored.filing.offPlan),
        keptInChat: found.state.offPlanMuted && !stored.filing.entries.length,
        foundNothing: stored.internals.lead.foundNothing,
        lastQuestion: newest.question ?? null,
        candidates: [
          candidateNudge(stored.internals.lead.nudge, { files: briefing.files, report }),
        ],
      });
      if (nudge) {
        stored.filing.nudge = nudge;
        nextState = { ...nextState, nudges: recordShown(found.state.nudges, nudge, answers) };
      }
    }
    if (nextState !== found.state) await saveState(fastify.db, ctx, thread.id, found, nextState);
    fastify.log.info(
      {
        runId: thread.id,
        filingId,
        documentId,
        answers: material.answers.length,
        entries: stored.filing.entries.length,
        question: !!stored.filing.question,
        offPlan: !!stored.filing.offPlan,
        next: stored.filing.next.length,
        nudge: stored.filing.nudge?.kind ?? null,
        calls: run.calls.length,
        costUsd: stored.filing.costUsd,
        style: run.style ?? null,
      },
      "moe.file"
    );
    if (isSilent(stored.filing) && !input.createdReport) {
      // Nothing to show. A detour that was not offered is still stored, so the next filing knows the previous
      // one was off the plan (§5: offered once per detour).
      if (stored.internals.offPlan) await keep(stored);
      return null;
    }
    await keep(stored);
    return stored;
  }

  async function defaultCall(): Promise<ModelCall> {
    const { chat } = await import("../../moe-next/llm.js");
    return chat;
  }

  /**
   * The report a filing goes into: the thread's, else the simple.doc open beside the chat (it becomes the report),
   * else a new one, made now: under `title` when given, else the answer's own heading, else "Untitled simpledoc"
   * (never a sentence of the chat, R10). The thread's state records it. `startNew` (Moe's put_in_report "new" in a chat that has its own, 11 Nov):
   * a new one even so, and the chat follows it; earlier filings keep their own simpledoc (Show, Undo). `into` (F1, 18
   * Nov): a simpledoc of the workspace Moe named, or the one whose title a "new" one shares (put-in-report.ts placeOf,
   * which verified it): that one, and the chat follows it.
   */
  async function reportFor(
    request: FastifyRequest,
    input: {
      thread: ThreadRow;
      messages: ThreadMessageRow[];
      sources: Awaited<ReturnType<typeof loadSessionSources>>;
      /** The answer the title comes from when there is no `title`. */
      seq: number | null;
      title?: string;
      openDocumentId: string | null;
      startNew?: boolean;
      into?: string;
    }
  ): Promise<{ ok: true; documentId: string; createdReport: boolean } | PortError> {
    const ctx = ctxOf(request);
    const { thread, messages } = input;
    const found = stateOf(messages);
    const target = input.into
      ? { documentId: input.into, adopt: input.into !== found.state.documentId }
      : input.startNew
        ? null
        : fileTarget(found.state, input.openDocumentId);
    let documentId = target?.documentId ?? null;
    let createdReport = false;
    if (!documentId) {
      // R10 (18 Nov): Moe's title, else the answer's own heading, else "Untitled simpledoc"; never its first sentence.
      const title =
        input.title ??
        newSimpledocTitle({
          markdown:
            buildMaterial({
              messages,
              sources: input.sources,
              documentId: null,
              onlySeqs: new Set(input.seq === null ? [] : [input.seq]),
            }).answers.at(-1)?.markdown ?? "",
        });
      // The title is the report's name, not a heading in its body too.
      const created = await portFor(fastify, request).createSimpleDocFromMarkdown(
        thread.workspaceId,
        title,
        ""
      );
      if (!created.ok) return created;
      documentId = created.documentId;
      createdReport = true;
    }
    // A switch to a new simpledoc (`startNew`) also lifts "Keep it in the chat": that was about the earlier one's plan.
    // The covered marker stays: what was filed into the earlier one is not filed again, and what comes after the
    // switch goes into the new one.
    if (!target || target.adopt)
      await saveState(fastify.db, ctx, thread.id, found, {
        ...found.state,
        documentId,
        exploring: false,
        ...(found.state.documentId && found.state.documentId !== documentId
          ? { offPlanMuted: false }
          : {}),
      });
    return { ok: true, documentId, createdReport };
  }

  /** Answers up to `seq` are covered: the filing after the next answer never reads them (or older ones) again. */
  async function coverThrough(request: FastifyRequest, threadId: string, seq: number) {
    const ctx = ctxOf(request);
    const found = stateOf(await loadThreadMessages(fastify.db, ctx, threadId));
    if (found.state.consumedThroughSeq >= seq) return;
    await saveState(fastify.db, ctx, threadId, found, { ...found.state, consumedThroughSeq: seq });
  }

  /**
   * A refused filing's line in the chat voice's words (moe-next/voice.ts outcome), else the gate's own. The account
   * is out of balance here, so the call is not metered: a fraction of a cent, ours.
   */
  async function refusedLine(refused: string): Promise<string> {
    try {
      const { line, dropped } = await voiceOutcome({
        facts: { kind: "filing refused", what: "the answer", line: refused },
        call: opts.fastCall,
      });
      logVoiceDrop(fastify.log, dropped);
      return line;
    } catch {
      return refused;
    }
  }

  return {
    ctxOf,
    portFor,
    queue,
    now,
    billingGate,
    meterAndSettle,
    refusedLine,
    notFiledFiling,
    fileNow,
    records,
    reportFor,
    coverThrough,
    defaultCall,
    simpledocsOf,
  };
}

export type Filer = ReturnType<typeof createFiler>;

export async function registerFileRoutes(
  fastify: FastifyInstance,
  opts: FileRouteOptions = {}
): Promise<void> {
  const auth = { onRequest: [fastify.authenticate] };
  const {
    ctxOf,
    portFor,
    queue,
    now,
    billingGate,
    meterAndSettle,
    notFiledFiling,
    fileNow,
    reportFor,
    defaultCall,
    records,
  } = createFiler(fastify, opts);

  const llmReady = (reply: FastifyReply): boolean => {
    if (opts.skipApiKeyCheck || providerKey("fireworks") || providerKey("together")) return true;
    reply.status(503).send({ error: "llm_not_configured" });
    return false;
  };

  /** The thread plus a workspace role check. Null = already replied. */
  async function threadWithAccess(
    request: FastifyRequest,
    reply: FastifyReply,
    threadId: string,
    minRole?: "editor"
  ): Promise<ThreadRow | null> {
    const ctx = ctxOf(request);
    const thread = await loadThread(fastify.db, ctx, threadId);
    if (!thread) {
      reply.status(404).send({ error: "thread_not_found" });
      return null;
    }
    const access = await withRLS(fastify.db, ctx, (tx) =>
      requireWorkspaceAccess(tx, reply, thread.workspaceId, ctx.userId, minRole ? { minRole } : {})
    );
    return access ? thread : null;
  }

  const reportState = (state: ThreadFileState): ThreadReportState => ({
    documentId: state.documentId,
    exploring: state.exploring,
    nudges: state.nudges,
    answerNext: state.answerNext,
    answerReplies: state.answerReplies,
  });

  // ── POST /moe/file ────────────────────────────────────────────
  fastify.post<{ Body: unknown }>(
    "/moe/file",
    { ...auth, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    inContentScope(fastify, workspaceOfThread(fastify), async (request, reply) => {
      const parsed = fileRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: "invalid_request" });
      const { threadId, openDocumentId, forceMessageId, everything } = parsed.data;
      // Only on the analyst's ask: "Add to report" names its answer, /update asks for everything. Nothing else files.
      if (forceMessageId === undefined && !everything)
        return reply.status(400).send({ error: "not_asked" });
      if (!UUID.safeParse(threadId).success)
        return reply.status(404).send({ error: "thread_not_found" });
      if (!llmReady(reply)) return;
      const ctx = ctxOf(request);
      const thread = await threadWithAccess(request, reply, threadId, "editor");
      if (!thread) return;

      return queue.run(thread.id, async () => {
        const messages = await loadThreadMessages(fastify.db, ctx, thread.id);
        let found = stateOf(messages);
        let forceSeq: number | null = null;
        if (forceMessageId !== undefined) {
          const r = resolveForceMessage(messages, forceMessageId);
          if (r === "invalid") return reply.status(400).send({ error: "invalid_force_message_id" });
          if (r === null) return reply.status(404).send({ error: "message_not_found" });
          forceSeq = r;
        }
        // The thread's report, else the simple.doc open in the editor, which becomes the report (its outline is the
        // plan), else a new one made now for the answer (as Moe's put_in_report does). Nothing to file: nothing made.
        const target = fileTarget(found.state, openDocumentId);
        const seq = forceSeq ?? researchAnswers(messages).at(-1)?.m.sequenceNum ?? null;
        if (!target && seq === null) return reply.status(200).send({ filing: null });
        // The simple.doc the client names becomes the thread's report only when it is one of the thread's workspace,
        // read here on the server (as put_in_report's openReport does): never adopted, written or recorded otherwise.
        if (target?.adopt) {
          const open = await portFor(fastify, request).load(target.documentId);
          if (!open.ok) return reply.status(404).send({ error: "document_not_found" });
          if (open.workspaceId !== thread.workspaceId)
            return reply.status(403).send({ error: "other_workspace" });
        }

        const forMessageId =
          forceSeq !== null ? messages.find((m) => m.sequenceNum === forceSeq)?.id : undefined;
        const billing = await billingGate(request, thread.workspaceId);
        if ("refused" in billing) {
          const stored = notFiledFiling(thread, target?.documentId ?? null, billing.refused);
          if (forMessageId) stored.filing.forMessageId = forMessageId;
          await appendFiling(fastify.db, ctx, thread.id, stored);
          return reply.status(201).send(stored.filing);
        }
        const report = await reportFor(request, {
          thread,
          messages,
          sources: await loadSessionSources(fastify.db, ctx, thread, {
            sourceIds: citedSourceIds(messages),
          }),
          seq,
          openDocumentId,
        });
        if (!report.ok) return reply.status(report.status).send({ error: report.error });
        const stored = await fileNow(request, {
          thread,
          documentId: report.documentId,
          forceSeq,
          createdReport: report.createdReport,
          billing,
          forMessageId,
          ...(parsed.data.bench ? { bench: true } : {}),
        });
        if (!stored) return reply.status(200).send({ filing: null });
        if (stored.filing.entries.length && found.state.offPlanMuted) {
          found = stateOf(await loadThreadMessages(fastify.db, ctx, thread.id));
          await saveState(fastify.db, ctx, thread.id, found, {
            ...found.state,
            offPlanMuted: false,
          });
        }
        return reply.status(201).send(stored.filing);
      });
    })
  );

  // ── GET /moe/file/thread/:threadId ────────────────────────────
  fastify.get<{ Params: { threadId: string } }>(
    "/moe/file/thread/:threadId",
    auth,
    async (request, reply) => {
      const thread = await threadWithAccess(request, reply, request.params.threadId);
      if (!thread) return;
      const messages = await loadThreadMessages(fastify.db, ctxOf(request), thread.id);
      return reply.send(reportState(stateOf(messages).state));
    }
  );

  // ── GET /moe/file/:filingId ───────────────────────────────────
  fastify.get<{ Params: { filingId: string } }>(
    "/moe/file/:filingId",
    auth,
    async (request, reply) => {
      const found = await findFiling(fastify.db, ctxOf(request), request.params.filingId);
      if (!found) return reply.status(404).send({ error: "filing_not_found" });
      const thread = await threadWithAccess(request, reply, found.runId);
      if (!thread) return;
      const { filing, internals } = found.stored;
      return reply.send({
        ...filing,
        answerAt: internals.answerAt,
        sourceNs: internals.sources.map((s) => s.n),
        sources: internals.sources,
        // An edit of the simpledoc: the margin hover's words (copy:edit.HOVER).
        ...(internals.edit ? { hover: editHover() } : {}),
      });
    }
  );

  // ── POST /moe/file/:filingId/answer ───────────────────────────
  fastify.post<{ Params: { filingId: string }; Body: unknown }>(
    "/moe/file/:filingId/answer",
    auth,
    inContentScope(fastify, workspaceOfFiling(fastify), async (request, reply) => {
      const parsed = filingAnswerRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: "invalid_request" });
      const ctx = ctxOf(request);
      const found = await findFiling(fastify.db, ctx, request.params.filingId);
      if (!found) return reply.status(404).send({ error: "filing_not_found" });
      // A filing from rolled-back messages keeps only its Undo: answering it would read nothing the chat still shows.
      if (found.hidden && parsed.data.kind !== "nudge")
        return reply.status(409).send({ error: "rolled_back" });
      const thread = await threadWithAccess(request, reply, found.runId, "editor");
      if (!thread) return;
      const port = portFor(fastify, request);

      return queue.run(thread.id, async () => {
        // Read again inside the queue: a filing or answer just before this one may have rewritten it.
        const fresh = await findFiling(fastify.db, ctx, request.params.filingId);
        if (!fresh) return reply.status(404).send({ error: "filing_not_found" });
        const { stored } = fresh;
        if (parsed.data.kind === "nudge") {
          // The lead line's nudge: the outcome goes on the thread's records. A declined nudge never returns; a
          // re-offered report the analyst accepts ends "just exploring".
          const nudge = stored.filing.nudge;
          if (!nudge) return reply.status(409).send({ error: "no_nudge" });
          const state = stateOf(fresh.messages);
          const nudges = answerNudge(state.state.nudges, nudge, parsed.data.choice);
          if (typeof nudges === "string") return reply.status(409).send({ error: nudges });
          const reopen = nudge.kind === "report_reoffer" && parsed.data.choice === "accepted";
          await saveState(fastify.db, ctx, thread.id, state, {
            ...state.state,
            nudges,
            ...(reopen ? { exploring: false } : {}),
          });
          return reply.send(stored.filing);
        }
        if (stored.filing.undone) return reply.status(409).send({ error: "undone" });
        if (parsed.data.kind === "question") {
          const out = await answerQuestion({ stored, choice: parsed.data.choice, port });
          if (!out.ok) return reply.status(out.status).send({ error: out.error });
          await updateFiling(fastify.db, ctx, fresh.messageId, out.stored);
          return reply.send(out.stored.filing);
        }
        const from = parsed.data.kind;
        if (from === "offPlan" && !stored.filing.offPlan)
          return reply.status(409).send({ error: "no_off_plan" });
        if (from === "notAdded" && !stored.filing.notAdded)
          return reply.status(409).send({ error: "no_offer" });
        if ((from === "offPlan" ? stored.filing.offPlan : stored.filing.notAdded)?.answer)
          return reply.status(409).send({ error: "already_answered" });
        const messages = fresh.messages;
        const state = stateOf(messages);
        if (parsed.data.kind === "offPlan" && parsed.data.choice !== "add") {
          const next: StoredFiling = {
            ...stored,
            filing: {
              ...stored.filing,
              offPlan: { ...stored.filing.offPlan!, answer: parsed.data.choice },
            },
          };
          await updateFiling(fastify.db, ctx, fresh.messageId, next);
          if (parsed.data.choice === "chat")
            await saveState(fastify.db, ctx, thread.id, state, {
              ...state.state,
              offPlanMuted: true,
            });
          return reply.send(next.filing);
        }
        if (!llmReady(reply)) return;
        if (!stored.filing.documentId) return reply.status(409).send({ error: "no_report" });
        const billing = await billingGate(request, thread.workspaceId);
        if ("refused" in billing) {
          const next: StoredFiling = {
            ...stored,
            filing: { ...stored.filing, notFiled: billing.refused },
          };
          await updateFiling(fastify.db, ctx, fresh.messageId, next);
          return reply.send(next.filing);
        }
        const doc = await port.load(stored.filing.documentId);
        if (!doc.ok) return reply.status(doc.status).send({ error: doc.error });
        const sources = await loadSessionSources(fastify.db, ctx, thread, {
          sourceIds: citedSourceIds(messages),
        });
        const kept = from === "offPlan" ? stored.internals.offPlan : stored.internals.notAdded;
        const material = buildMaterial({
          messages,
          sources,
          documentId: stored.filing.documentId,
          onlySeqs: new Set(kept?.answerSeqs ?? []),
        });
        const out = await addAsPart({
          stored,
          from,
          doc: { json: doc.json, map: doc.map, analystEdited: doc.analystEdited },
          material,
          call: opts.call ?? (await defaultCall()),
          port,
          now,
          tier: thread.tier,
        });
        if (!out.ok) return reply.status(out.status).send({ error: out.error });
        const price = await meterAndSettle(request, {
          thread,
          filingId: stored.filing.id,
          step: "file.add",
          calls: out.calls,
          billing,
        });
        // The line covers the filing and its "Add it as a part": both amounts.
        withPrice(out.stored, {
          priceUsd: (stored.filing.priceUsd ?? 0) + price.priceUsd,
          charged: price.charged,
        });
        await updateFiling(fastify.db, ctx, fresh.messageId, out.stored);
        return reply.send(out.stored.filing);
      });
    })
  );

  // ── POST /moe/file/:filingId/undo ─────────────────────────────
  fastify.post<{ Params: { filingId: string } }>(
    "/moe/file/:filingId/undo",
    auth,
    async (request, reply) => {
      const ctx = ctxOf(request);
      const found = await findFiling(fastify.db, ctx, request.params.filingId);
      if (!found) return reply.status(404).send({ error: "filing_not_found" });
      const thread = await threadWithAccess(request, reply, found.runId, "editor");
      if (!thread) return;
      const port = portFor(fastify, request);
      return queue.run(thread.id, async () => {
        const fresh = await findFiling(fastify.db, ctx, request.params.filingId);
        if (!fresh) return reply.status(404).send({ error: "filing_not_found" });
        const { stored } = fresh;
        if (stored.filing.undone) return reply.status(409).send({ reason: "Already undone" });
        if (!stored.filing.documentId) return reply.status(409).send({ reason: "Nothing to undo" });
        // Moe's change to a simplesheet: its copy before comes back as the next version (sheets/undo.ts).
        if (stored.internals.sheet) {
          const got = await undoSheetChange(
            fastify,
            ctx,
            stored.filing.documentId,
            stored.internals.sheet
          );
          if (!got.ok)
            return got.changed
              ? reply.status(409).send({ reason: undoChanged() })
              : reply.status(got.status).send({ error: got.error });
          const done: StoredFiling = { ...stored, filing: { ...stored.filing, undone: true } };
          await updateFiling(fastify.db, ctx, fresh.messageId, done);
          fastify.log.info({ runId: thread.id, filingId: stored.filing.id }, "moe.file.undo_sheet");
          return reply.send(done.filing);
        }
        const out = await port.undoFiling(stored.filing.documentId!, undoPlan(stored));
        if (!out.ok) {
          if (out.status === 409)
            return reply.status(409).send({ reason: out.reason ?? undoChanged() });
          return reply.status(out.status).send({ error: out.error });
        }
        const next: StoredFiling = {
          ...stored,
          filing: { ...stored.filing, undone: true },
          internals: { ...stored.internals, figureChange: null, figureChanges: [] },
        };
        await updateFiling(fastify.db, ctx, fresh.messageId, next);
        fastify.log.info(
          {
            runId: thread.id,
            filingId: stored.filing.id,
            removed: out.removed,
            restored: out.restored,
          },
          "moe.file.undo"
        );
        return reply.send(next.filing);
      });
    }
  );
}
