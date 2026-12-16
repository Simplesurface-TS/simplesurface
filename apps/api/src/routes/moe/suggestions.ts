/**
 * Suggestion chips in the workspace's empty document panel and on Home (Joshua, 21 Oct): the chat's next-questions
 * engine (moe-next/voice.ts voiceChips, the fast voice model) in two more places, billed like every model step.
 *
 *   GET  /moe/suggestions?where=home|workspace[&workspaceId=<uuid>]
 *   POST /moe/suggestions/refresh   { where, workspaceId?, shown?: string[] (the first 30 count) }
 *     → { chips: [{ kind, text, fill, workspaceId? }], source: "model" | "fixed",
 *         reason?: "first_visit" | "no_balance" | "disabled" | "failed", generatedAt? }
 *     chips: 3 when source is "model"; after a refresh where the model kept repeating what was shown, 1 or 2 (what
 *     was new), and a later GET gives that same set back.
 *     workspaceId (Home): the recent workspace a chip is about; always one of those the context listed (the model
 *     names a label, W1…, never an id). The web opens that workspace with Moe's box holding the fill.
 *
 * GET gives the saved set while its basis (moe-next/suggestions.ts: cheap metadata of the place's answers, documents
 * and files) is unchanged, at no charge; it makes a new set only when the basis changed or nothing is saved. Refresh
 * always makes one, billed, and never gives back the set it replaces: the saved set and what the web showed are kept
 * out, and a reply that repeats them is asked once more. "fixed" means the web shows its own example sets, and is
 * never charged:
 *
 *   first_visit  the place has nothing to go on (a workspace with no answer, document or file; Home with no answer
 *                in the recent workspaces)
 *   no_balance   the caller has no credit account of their own or their company's (suggestions never make one:
 *                a page open must not start a trial or a personal account), or the chat's credit gate refuses
 *                (routes/moe/file.ts createFiler billingGate, as next questions)
 *   disabled     the voice is off (MOE_VOICE=off), suggestions are off (MOE_SUGGESTIONS=off) or no host has a key
 *   failed       the model failed, was too slow or wrote no usable set; or (GET) Redis is not there to keep a set
 *
 * Billing: each made set is one metered event (operation llm.suggest.home|workspace, metadata.label "Suggestions"),
 * recorded with recordUsageEvent at the policy's margin (cost + 20%) and settled at once with
 * settleStandaloneUsageBatch into one credit_ledger debit, action "moe_chat", description "Suggestions": the next
 * questions' path (file.ts meterAndSettle) without a chat run to hang it on. A failed set is recorded as failed and
 * never charged. A GET's key carries the basis, so two opens racing for the same set charge once.
 *
 * Access: signed in (fastify.authenticate); in a workspace, a member (requireWorkspaceAccess: 404 otherwise).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { isUnmeteredUser } from "../../lib/credits/enforcement.js";
import { resolvePayer } from "../../lib/credits/payer.js";
import { recordUsageEvent, settleStandaloneUsageBatch } from "../../lib/credits/metered-usage.js";
import { withMeteringRetry } from "../../lib/credits/metering-write-guard.js";
import { withRLS } from "../../db/with-rls.js";
import { turnAsk } from "../../lib/credits/asks.js";
import type { CallResult } from "../../moe-next/llm.js";
import {
  CHIP_COUNT,
  CHIP_FILL_MAX,
  SHOWN_MAX,
  homeBasis,
  homeContext,
  kindMix,
  SUGGESTION_KINDS,
  SUGGESTIONS_TIMEOUT_MS,
  workspaceBasis,
  workspaceContext,
  workspaceIsEmpty,
  type SuggestionChip,
  type SuggestPlace,
  type WorkspaceLabel,
} from "../../moe-next/suggestions.js";
import {
  logVoiceDrop,
  voiceChips,
  voiceOn,
  voiceReady,
  type FastCall,
} from "../../moe-next/voice.js";
import { createFiler, meteredCalls, type Filer } from "./file.js";
import type { RunPersistContext } from "./persistence.js";
import {
  dropLock,
  loadHomeCandidates,
  loadHomeFacts,
  lockState,
  loadWorkspaceBasis,
  loadWorkspaceFacts,
  readSaved,
  savedKey,
  takeLock,
  writeSaved,
  type SavedSet,
} from "./suggestions-store.js";

/* ───────────────────────── the contract ───────────────────────── */

export const suggestionChipSchema = z.object({
  kind: z.enum(SUGGESTION_KINDS),
  text: z.string().min(1).max(60),
  fill: z.string().min(1).max(CHIP_FILL_MAX),
  /** Home: the recent workspace the chip is about (one the context listed); picking it opens there. */
  workspaceId: z.string().uuid().optional(),
});
export const SUGGESTION_REASONS = ["first_visit", "no_balance", "disabled", "failed"] as const;
export const suggestionsResponseSchema = z.object({
  chips: z.array(suggestionChipSchema).max(CHIP_COUNT),
  source: z.enum(["model", "fixed"]),
  reason: z.enum(SUGGESTION_REASONS).optional(),
  generatedAt: z.string().optional(),
});
export type SuggestionsResponse = z.infer<typeof suggestionsResponseSchema>;

const where = z.enum(["home", "workspace"]);
const needsWorkspace = (q: { where: SuggestPlace; workspaceId?: string }) =>
  q.where === "home" || !!q.workspaceId;

export const suggestionsQuerySchema = z
  .object({ where, workspaceId: z.string().uuid().optional() })
  .refine(needsWorkspace, { message: "workspaceId is required for where=workspace" });

export const suggestionsRefreshSchema = z
  .object({
    where,
    workspaceId: z.string().uuid().optional(),
    // Capped, never refused: only the first SHOWN_MAX count.
    shown: z
      .array(z.string().max(1_000))
      .max(500)
      .default([])
      .transform((list) => list.slice(0, SHOWN_MAX)),
  })
  .refine(needsWorkspace, { message: "workspaceId is required for where=workspace" });

/* ───────────────────────── the routes ───────────────────────── */

export type SuggestionRouteOptions = {
  /** The voice's model call (tests pass a scripted one). Defaults to moe-next/llm.ts `chat`. */
  fastCall?: FastCall;
  /** Tests: no host key needed. */
  skipApiKeyCheck?: boolean;
  now?: () => Date;
  /** How long a GET waits for another open's set before giving up (tests shorten it). */
  waitMs?: number;
};

type Billing = Exclude<Awaited<ReturnType<Filer["billingGate"]>>, { refused: string }>;

type Reason = (typeof SUGGESTION_REASONS)[number];

const fixed = (reason: Reason): SuggestionsResponse => ({
  chips: [],
  source: "fixed",
  reason,
});
const fromSet = (set: SavedSet): SuggestionsResponse => ({
  chips: set.chips,
  source: "model",
  generatedAt: set.generatedAt,
});

/**
 * How soon after an answer a workspace set counts as part of that answer's question. The set is made because the
 * answer changed the workspace's basis, as the page asks for it once the answer is in; a set made later (a file added
 * the next day) is background work of its own, not that question's.
 */
export const SUGGESTIONS_FOLLOW_ANSWER_MS = 10 * 60_000;

/**
 * The ask a workspace set joins (asks.ts turnAsk): the question its latest answer followed, when that answer was saved
 * within SUGGESTIONS_FOLLOW_ANSWER_MS. Undefined otherwise, and the set is its own ask. Read from the caller's own
 * chat under their RLS (loadWorkspaceBasis), never from anything the page sends.
 */
export function questionAskOf(
  answer: {
    run_id: string;
    question_seq?: number | string | null;
    created_at?: Date | string | null;
  } | null,
  at: Date
): string | undefined {
  if (!answer || answer.question_seq === null || answer.question_seq === undefined)
    return undefined;
  const seq = Number(answer.question_seq);
  const saved = answer.created_at ? new Date(answer.created_at).getTime() : Number.NaN;
  if (!Number.isInteger(seq) || !Number.isFinite(saved)) return undefined;
  const age = at.getTime() - saved;
  if (age < 0 || age > SUGGESTIONS_FOLLOW_ANSWER_MS) return undefined;
  return turnAsk(answer.run_id, seq);
}

/** A GET holds the place's lock this long at most (the call's limit, and some). */
const LOCK_SECONDS = Math.ceil(SUGGESTIONS_TIMEOUT_MS / 1_000) + 10;
const POLL_MS = 250;

export async function registerSuggestionRoutes(
  fastify: FastifyInstance,
  opts: SuggestionRouteOptions = {}
): Promise<void> {
  const auth = { onRequest: [fastify.authenticate] };
  const { billingGate } = createFiler(fastify, { skipApiKeyCheck: opts.skipApiKeyCheck });
  const now = opts.now ?? (() => new Date());
  const waitMs = opts.waitMs ?? SUGGESTIONS_TIMEOUT_MS + 3_000;

  const ctxOf = (request: FastifyRequest): RunPersistContext => ({
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
  });

  let warnedNoKey = false;
  const disabled = (): boolean => {
    if ((process.env.MOE_SUGGESTIONS ?? "").trim().toLowerCase() === "off" || !voiceOn())
      return true;
    if (opts.skipApiKeyCheck || voiceReady()) return false;
    // Said once per process: a missing key on an environment otherwise looks like "works, just fixed chips".
    if (!warnedNoKey) {
      warnedNoKey = true;
      fastify.log.warn(
        "moe.suggestions: no key for the voice's host; showing the fixed sets (disabled)"
      );
    }
    return true;
  };

  /**
   * The chat's credit gate, never creating an account. The gate provisions a personal account (with its trial) when
   * none resolves; a page open must never do that, for a solo user or a company member alike. So an account must
   * already resolve (the company's pool or the caller's own, resolveBillingAccountId) before the gate is asked, and
   * then the gate finds it and creates nothing. Null on any refusal. Unmetered users (platform admins) pass, free.
   * Kept here rather than as an option inside billingGate, so file.ts stays as it is and merges with any release
   * that changes the gate (its refusals are still honoured, being asked second).
   */
  async function gate(
    request: FastifyRequest,
    workspaceId: string | null
  ): Promise<Billing | null> {
    const ctx = ctxOf(request);
    if (!(await isUnmeteredUser(fastify.db, ctx.userId))) {
      // K6: who pays follows the workspace's pay switch (lib/credits/payer.ts); still nothing is created here.
      const payer = await resolvePayer(fastify, ctx, workspaceId, { provision: false });
      if (!payer.account) return null;
    }
    const billing = await billingGate(request, workspaceId);
    return "refused" in billing ? null : billing;
  }

  /** A Redis call that never throws: null (and a warning) when Redis fails. */
  async function quietly<T>(what: string, fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn();
    } catch (err) {
      fastify.log.warn({ err, what }, "moe.suggestions redis failed");
      return null;
    }
  }

  /**
   * Records one made set's call on the meter, then settles it into one debit labelled "Suggestions". A failed set is
   * recorded as failed (provider cost kept for our books) and never charged; an unmetered account is recorded free.
   */
  async function meter(
    request: FastifyRequest,
    input: {
      calls: CallResult[];
      where: SuggestPlace;
      workspaceId: string | null;
      billing: Billing;
      key: string;
      basis: string;
      ok: boolean;
      /** The question this set follows (questionAskOf), whose charge it joins; else the set is its own ask. */
      ask?: string;
    }
  ): Promise<void> {
    const ctx = ctxOf(request);
    const events = meteredCalls(input.calls, `suggest.${input.where}`);
    if (!events.length) return;
    const keys: string[] = [];
    let seq = 0;
    for (const e of events) {
      const idempotencyKey = `${input.key}:${++seq}:${e.operation}`;
      keys.push(idempotencyKey);
      await withMeteringRetry(
        () =>
          withRLS(fastify.db, ctx, (tx) =>
            recordUsageEvent(tx, {
              idempotencyKey,
              userId: ctx.userId,
              orgId: ctx.orgId,
              workspaceId: input.workspaceId,
              accountId: input.billing.accountId,
              moeRunId: null,
              provider: e.provider,
              model: e.model,
              operation: e.operation,
              providerCostUsd: e.providerCostUsd,
              units: e.units,
              status: input.ok ? "succeeded" : "failed",
              billable: input.ok && !input.billing.unmetered,
              freeReason: input.billing.unmetered
                ? "internal"
                : input.ok
                  ? null
                  : "suggestions_failed",
              // One made set is one ask (money M2): its own charge key, `suggest:…`; or, made just after an answer,
              // part of that answer's question (one Billing row per question, walk 11 Nov).
              metadata: {
                label: "Suggestions",
                where: input.where,
                basis: input.basis,
                ask: input.ask ?? input.key,
              },
            })
          ),
        {
          site: "moe.suggestions.recordMetered",
          operation: e.operation,
          providerCostUsd: e.providerCostUsd,
          idempotencyKey,
          runId: null,
          workspaceId: input.workspaceId,
        },
        fastify.log
      );
    }
    if (!input.ok || input.billing.unmetered) return;
    try {
      await input.billing.payer.run((tx) =>
        settleStandaloneUsageBatch(tx, {
          idempotencyKeys: keys,
          userId: ctx.userId,
          action: "moe_chat",
          description: "Suggestions",
        })
      );
    } catch (err) {
      fastify.log.error({ err, where: input.where }, "moe.suggestions settle failed");
    }
  }

  /**
   * Waits for another open of the same place to save its set for this basis. Gives that set; or, without one, the
   * reason to answer with: the other open's outcome as soon as it ends (no_balance, failed), "failed" as soon as the
   * lock is gone or Redis fails, or when the wait runs out. The lock is read before the set, so a set saved just
   * before the lock is let go is still found.
   */
  async function waitForSet(
    redis: NonNullable<FastifyInstance["redis"]>,
    key: string,
    basis: string
  ): Promise<SavedSet | Reason> {
    const until = Date.now() + waitMs;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const lock = await quietly("lock", () => lockState(redis, key));
      // Redis failing: stop waiting now (failed), rather than poll a dead store until the wait runs out.
      if (lock === null) return "failed";
      const saved = await quietly("read", () => readSaved(redis, key));
      if (saved?.basis === basis) return saved;
      if (lock.state === "ended")
        return (SUGGESTION_REASONS as readonly string[]).includes(lock.outcome)
          ? (lock.outcome as Reason)
          : "failed";
      if (lock.state === "free") return "failed";
    }
    return "failed";
  }

  async function serve(
    request: FastifyRequest,
    reply: FastifyReply,
    input: {
      where: SuggestPlace;
      workspaceId: string | null;
      refresh: boolean;
      shown: string[];
    }
  ): Promise<FastifyReply | void> {
    const ctx = ctxOf(request);
    const { where: place, workspaceId, refresh } = input;
    if (place === "workspace") {
      const access = await withRLS(fastify.db, ctx, (tx) =>
        requireWorkspaceAccess(tx, reply, workspaceId!, ctx.userId)
      );
      if (!access) return;
    }
    if (disabled()) return reply.send(fixed("disabled"));
    const redis = fastify.redis;
    if (!redis && !refresh) {
      fastify.log.warn(
        { where: place },
        "moe.suggestions: no Redis to keep a set; showing the fixed sets"
      );
      return reply.send(fixed("failed"));
    }

    // The basis comes from a cheap read; the material for the model (in a workspace, the chat thread and the files'
    // titles and first lines) is read only when a set is to be made.
    let basis: string;
    let contextOf: () => Promise<string | null>;
    /** The place's workspace names: a chip that is one, or quotes one cut off mid-sentence, is left out. */
    let names: string[];
    /** Home: the workspaces the context lists by label; a chip naming one carries its id. */
    let labelled: WorkspaceLabel[] | undefined;
    const readStarted = Date.now();
    /** The question a workspace set follows, when it is made just after its answer (questionAskOf). */
    let questionAsk: string | undefined;
    if (place === "workspace") {
      const first = await loadWorkspaceBasis(fastify.db, ctx, workspaceId!);
      if (!first) return reply.status(404).send({ error: "workspace_not_found" });
      if (workspaceIsEmpty(first.basis)) return reply.send(fixed("first_visit"));
      basis = workspaceBasis(first.basis);
      if (!refresh) questionAsk = questionAskOf(first.answer, now());
      names = [first.name];
      contextOf = async () =>
        workspaceContext(await loadWorkspaceFacts(fastify.db, ctx, workspaceId!, first));
    } else {
      // One query decides the basis; the answers and documents are read only when a set is to be made.
      const candidates = await loadHomeCandidates(fastify.db, ctx);
      if (!candidates.length) return reply.send(fixed("first_visit"));
      basis = homeBasis(candidates);
      names = candidates.map((w) => w.name);
      contextOf = async () => {
        const home = homeContext(await loadHomeFacts(fastify.db, ctx, candidates));
        labelled = home?.workspaces;
        return home?.text ?? null;
      };
    }

    const key = savedKey(ctx.userId, workspaceId);
    const saved = redis ? await quietly("read", () => readSaved(redis, key)) : null;
    if (!refresh && saved?.basis === basis) {
      fastify.log.info(
        { where: place, saved: true, readMs: Date.now() - readStarted },
        "moe.suggestions saved set"
      );
      return reply.send(fromSet(saved));
    }

    // A GET makes a set once: a second open of the same place meanwhile waits for it.
    let token: string | null = null;
    /** How this open ended without a set, left on the lock for opens waiting on it. */
    let ended: Reason | null = "failed";
    if (!refresh && redis) {
      // null: Redis failed; { token: null }: another open holds the lock.
      const took = await quietly("lock", async () => ({
        token: await takeLock(redis, key, LOCK_SECONDS),
      }));
      if (!took) return reply.send(fixed("failed"));
      if (!took.token) {
        const got = await waitForSet(redis, key, basis);
        return reply.send(typeof got === "string" ? fixed(got) : fromSet(got));
      }
      token = took.token;
    }
    try {
      // A workspace's set is paid as its pay switch says; Home's by the caller.
      const billing = await gate(request, place === "workspace" ? workspaceId : null);
      if (!billing) {
        ended = "no_balance";
        return reply.send(fixed("no_balance"));
      }
      const context = await contextOf();
      const readMs = Date.now() - readStarted;
      if (!context) {
        ended = "first_visit";
        return reply.send(fixed("first_visit"));
      }
      // The set being replaced first, so it is never cut from what the model is told; then what the web showed.
      const shown = refresh
        ? [...(saved?.chips ?? []).flatMap((c) => [c.text, c.fill]), ...input.shown]
        : [];
      let made: Awaited<ReturnType<typeof voiceChips>>;
      const started = Date.now();
      try {
        made = await voiceChips({
          where: place,
          context,
          shown,
          today: now(),
          call: opts.fastCall,
          names,
          ...(labelled ? { workspaces: labelled } : {}),
          // A refresh never gives back the set it replaces: one more ask when the model repeats, then what is new.
          retryOnRepeat: refresh,
          partialOnRepeat: refresh,
        });
      } catch (err) {
        fastify.log.error({ err, where: place }, "moe.suggestions: the call could not be made");
        return reply.send(fixed("failed"));
      }
      logVoiceDrop(fastify.log, made.dropped, { where: place });
      // One line per generation, made or failed: wall time, the host's own time and the tokens of every call.
      const sum = (f: (c: CallResult) => number) => made.calls.reduce((n, c) => n + f(c), 0);
      fastify.log.info(
        {
          where: place,
          refresh,
          ok: made.chips.length > 0,
          // Before the call: the facts, the basis, the saved set, the credit gate and the context.
          readMs,
          ms: Date.now() - started,
          calls: made.calls.length,
          hostMs: sum((c) => c.ms),
          inTok: sum((c) => c.inTok),
          outTok: sum((c) => c.outTok),
          chips: made.chips.length,
          kinds: kindMix(made.chips),
          opens: made.chips.filter((c) => c.workspaceId).length,
        },
        "moe.suggestions generation"
      );
      const ok = made.chips.length > 0;
      const chargeKey = refresh
        ? `suggest:${place}:${ctx.userId}:${workspaceId ?? "home"}:refresh:${randomBytes(6).toString("hex")}`
        : `suggest:${place}:${ctx.userId}:${workspaceId ?? "home"}:${basis}`;
      if (!ok) {
        if (made.calls.length)
          await meter(request, {
            calls: made.calls,
            where: place,
            workspaceId,
            billing,
            key: `${chargeKey}:failed:${randomBytes(4).toString("hex")}`,
            basis,
            ok: false,
          });
        fastify.log.warn(
          { where: place, reason: made.dropped?.reason ?? "no reply" },
          "moe.suggestions failed; showing the fixed sets"
        );
        return reply.send(fixed("failed"));
      }
      const set: SavedSet = {
        basis,
        generatedAt: now().toISOString(),
        chips: made.chips as SuggestionChip[],
      };
      if (redis) {
        // A GET never writes over a set saved for this basis while it was making its own (a refresh at the same
        // moment): the analyst asked for that one.
        const newer = refresh ? null : await quietly("read", () => readSaved(redis, key));
        if (newer?.basis !== basis) await quietly("write", () => writeSaved(redis, key, set));
      }
      ended = null;
      await meter(request, {
        calls: made.calls,
        where: place,
        workspaceId,
        billing,
        key: chargeKey,
        basis,
        ok: true,
        ...(questionAsk ? { ask: questionAsk } : {}),
      });
      return reply.send(fromSet(set));
    } finally {
      if (token && redis)
        await quietly("unlock", () => dropLock(redis, key, token!, ended ?? undefined));
    }
  }

  // ── GET /moe/suggestions ──────────────────────────────────────
  fastify.get<{ Querystring: unknown }>(
    "/moe/suggestions",
    { ...auth, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = suggestionsQuerySchema.safeParse(request.query ?? {});
      if (!parsed.success) return reply.status(400).send({ error: "invalid_request" });
      const { where: place, workspaceId } = parsed.data;
      return serve(request, reply, {
        where: place,
        workspaceId: place === "workspace" ? workspaceId! : null,
        refresh: false,
        shown: [],
      });
    }
  );

  // ── POST /moe/suggestions/refresh ─────────────────────────────
  fastify.post<{ Body: unknown }>(
    "/moe/suggestions/refresh",
    { ...auth, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = suggestionsRefreshSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: "invalid_request" });
      const { where: place, workspaceId, shown } = parsed.data;
      return serve(request, reply, {
        where: place,
        workspaceId: place === "workspace" ? workspaceId! : null,
        refresh: true,
        shown,
      });
    }
  );
}
