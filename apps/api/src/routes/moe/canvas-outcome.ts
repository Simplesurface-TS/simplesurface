/**
 * What the analyst's page did with a block Moe placed or a change Moe made (H4), told to the turn that made it.
 *
 *   POST /moe/canvas/outcome   { runId, roundId, confirmId, outcome, reason? }
 *        → 200 { stored: true } | { stored: false, duplicate: true } | 400 invalid_request | 404 not_found
 *
 * place_on_canvas and change_on_canvas reach the canvas as frames the asker's page applies (K4: into the asker's own
 * canvas, which their page saves). Until the page says so, the action is only sent: its ledger entry is pending, and
 * no receipt or "[Moe did: …]" claims it. The page reports by the frame's id (`confirmId`: a placed block's id, or the
 * change frame's own id) that it applied it, skipped it (the block was gone, it had changed since Moe read it, the
 * page could not take it), or holds it for the analyst (a change asked from the canvas waits for their go). The turn
 * waits a few seconds for the word while a page listens (canvas-placement.ts), and reads any late one before it saves
 * its ledger; a word that comes after the turn, or never, leaves the action pending.
 *
 * Same checks as POST /moe/edit/outcome: the caller's own run, still an editor of its workspace; and the turn named
 * must be the one that owns the chat now (moe_runs.round_id), so a stale tab cannot speak for another turn. The first
 * word for an action is kept (a retry, a replayed frame, two tabs).
 *
 * No table: the word is for a running turn, which may run on another instance (Cloud Run min=1/max=10). It is kept in
 * this process (the turn's own instance hears it at once) and in Redis under a short-lived key the turn polls, like
 * the cancel key (lib/run-grace.ts). Without Redis a word that lands on another instance is not heard: the action stays
 * pending, which is safe (never claimed as done).
 */
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { moeRuns } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";

/** The page's word on one action. */
export type CanvasReport = {
  outcome: "applied" | "skipped" | "held";
  reason?: "gone" | "changed" | "refused";
};

const reportSchema = z.object({
  outcome: z.enum(["applied", "skipped", "held"]),
  reason: z.enum(["gone", "changed", "refused"]).optional(),
});
const bodySchema = reportSchema.extend({
  runId: z.string().uuid(),
  roundId: z.string().uuid(),
  confirmId: z.string().trim().min(1).max(200),
});

/** The turn's side: wait for the page's word on one action, or read it if it came already. */
export type CanvasConfirm = {
  /** The page's word on `confirm`, waited for up to `ms`; null when none came (or the turn was stopped). */
  wait(confirm: string, ms: number): Promise<CanvasReport | null>;
  /** The page's word on `confirm` if it has come; null otherwise. */
  peek(confirm: string): Promise<CanvasReport | null>;
};

const PREFIX = "blitz-moe-canvas:";
/** As long as a turn can run (the longest whole-turn deadline is well under this). */
const TTL_SECONDS = 3600;
const POLL_MS = 250;

const keyOf = (runId: string, roundId: string, confirm: string) =>
  `${PREFIX}${runId}:${roundId}:${confirm}`;

/** Words heard in this process, by key, and the turns waiting on them. */
const heard = new Map<string, { report?: CanvasReport; waiters: Set<(r: CanvasReport) => void> }>();

const slot = (key: string) => {
  let s = heard.get(key);
  if (!s) {
    s = { waiters: new Set() };
    heard.set(key, s);
  }
  return s;
};

const parse = (raw: string | null): CanvasReport | null => {
  if (!raw) return null;
  try {
    const r = reportSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
};

/**
 * Keeps the page's word: here, for a turn on this instance, and in Redis, for one on another. The first word for an
 * action wins. `stored` false: a word was there already.
 */
export async function deliverCanvasReport(
  redis: Redis | null | undefined,
  at: { runId: string; roundId: string; confirm: string },
  report: CanvasReport
): Promise<{ stored: boolean }> {
  const key = keyOf(at.runId, at.roundId, at.confirm);
  const s = slot(key);
  let stored = false;
  if (!s.report) {
    s.report = report;
    stored = true;
    for (const w of s.waiters) w(report);
    s.waiters.clear();
    setTimeout(() => heard.delete(key), TTL_SECONDS * 1000).unref?.();
  }
  if (redis) {
    try {
      const set = await redis.set(key, JSON.stringify(report), "EX", TTL_SECONDS, "NX");
      if (set === "OK") stored = true;
    } catch {
      // Redis down: a turn on this instance has heard it; one elsewhere leaves the action pending (safe).
    }
  }
  return { stored };
}

/** The turn's channel for its own run and round. `signal` ends any wait (Stop). */
export function createCanvasConfirm(
  redis: Redis | null | undefined,
  turn: { runId: string; roundId: string; signal?: AbortSignal }
): CanvasConfirm {
  const fromRedis = async (key: string): Promise<CanvasReport | null> => {
    if (!redis) return null;
    try {
      return parse(await redis.get(key));
    } catch {
      return null;
    }
  };
  const peek = async (confirm: string) => {
    const key = keyOf(turn.runId, turn.roundId, confirm);
    return heard.get(key)?.report ?? (await fromRedis(key));
  };
  return {
    peek,
    async wait(confirm, ms) {
      const key = keyOf(turn.runId, turn.roundId, confirm);
      const now = await peek(confirm);
      if (now || turn.signal?.aborted || ms <= 0) return now;
      return new Promise<CanvasReport | null>((resolve) => {
        let done = false;
        const s = slot(key);
        const finish = (r: CanvasReport | null) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (poll) clearInterval(poll);
          s.waiters.delete(finish);
          // Nothing heard and nobody else waiting: nothing to keep.
          if (!s.report && !s.waiters.size) heard.delete(key);
          turn.signal?.removeEventListener("abort", stop);
          resolve(r);
        };
        const stop = () => finish(null);
        s.waiters.add(finish);
        const timer = setTimeout(stop, ms);
        timer.unref?.();
        const poll = redis
          ? setInterval(() => {
              void fromRedis(key).then((r) => {
                if (r) finish(r);
              });
            }, POLL_MS)
          : null;
        poll?.unref?.();
        turn.signal?.addEventListener("abort", stop, { once: true });
        // A word heard while the first look was on its way.
        if (s.report) finish(s.report);
      });
    },
  };
}

export async function registerCanvasOutcomeRoute(fastify: FastifyInstance): Promise<void> {
  fastify.post<{ Body: unknown }>(
    "/moe/canvas/outcome",
    {
      onRequest: [fastify.authenticate],
      config: { rateLimit: { max: 120, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const parsed = bodySchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: "invalid_request" });
      const ctx = {
        userId: request.authUser!.id,
        orgId: request.authUser!.activeOrgId ?? null,
      };
      const { runId, roundId, confirmId, outcome, reason } = parsed.data;
      // The caller's own run, and the turn that owns the chat now: a run of someone else, or a turn that is not the
      // chat's any more, is "not found".
      const [run] = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select({ workspaceId: moeRuns.workspaceId, roundId: moeRuns.roundId })
          .from(moeRuns)
          .where(and(eq(moeRuns.id, runId), eq(moeRuns.userId, ctx.userId)))
          .limit(1)
      );
      if (!run || run.roundId !== roundId) return reply.status(404).send({ error: "not_found" });
      const access = await withRLS(fastify.db, ctx, (tx) =>
        requireWorkspaceAccess(tx, reply, run.workspaceId, ctx.userId, { minRole: "editor" })
      );
      if (!access) return;
      const { stored } = await deliverCanvasReport(
        fastify.redis,
        { runId, roundId, confirm: confirmId },
        { outcome, ...(reason ? { reason } : {}) }
      );
      return reply.send(stored ? { stored: true } : { stored: false, duplicate: true });
    }
  );
}
