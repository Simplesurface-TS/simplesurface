/**
 * Moe explicit run-cancel route (Inc 8.7b).
 *
 *   POST /workspaces/:workspaceId/moe/run/:runId/cancel
 *
 * Grace-period keep-alive (8.7b) removes the only chat-run stop that existed
 * before — closing the socket no longer aborts generation, it opens a grace
 * window. So a client needs an EXPLICIT, cross-instance way to truly stop a
 * run and stop paying for further rounds. (Mirrors the standalone skill-run
 * cancel at routes/workspaces/skill-runs.ts, but for chat runs.)
 *
 * Cross-instance by construction: the producer may be on a different Cloud
 * Run instance than this POST (min=1/max=10), so the in-memory skill-abort
 * registry (single-instance-only) is deliberately NOT reused — we set a Redis
 * cancel KEY the producer observes at its loop-top and grace poll.
 *
 * Both layers act on ONE turn: the one that owns the row now (moe_runs.round_id,
 * read with the ownership check). runId is the chat's stable id, and the turn
 * the analyst sends right after Stop takes the same row; keyed by round, the
 * Stop can never reach that next turn (review of PR #915).
 *
 * Two layers (like the skill-run cancel):
 *   1) grace.requestCancel(runId, roundId) — the cross-instance signal; the producer
 *      sees it and aborts → its existing catch finalizes 'aborted' (the
 *      authoritative close, guarded by the single-finalize claim).
 *   2) read-then-flip moe_runs.status 'running' → 'aborted' (guarded WHERE
 *      status='running') so visible state is immediately correct even if the
 *      producer is elsewhere and hasn't polled yet — and NEVER clobbers a
 *      row the producer already finalized 'completed' (reconnect-vs-cancel
 *      race). This flip touches no token totals, so it can't double-count.
 *
 * With Redis down, layer 1 fails quietly; layer 2 still stops the run, because the producer's cancel poll also reads
 * the row's status (orchestrator.ts). Only when NEITHER layer was set does the route answer 503, so the chat never
 * says "stopped" about a run that goes on.
 *
 * SECURITY: ownership is verified BEFORE requestCancel — otherwise a caller
 * could cancel an arbitrary user's run by guessing a runId.
 */

import type { FastifyInstance } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { moeRuns } from "../../db/schema.js";
import { createRunGrace } from "../../lib/run-grace.js";

export async function registerCancelRoute(fastify: FastifyInstance): Promise<void> {
  fastify.post<{ Params: { workspaceId: string; runId: string } }>(
    "/workspaces/:workspaceId/moe/run/:runId/cancel",
    {
      onRequest: [fastify.authenticate],
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const grace = createRunGrace(fastify.redis, { logger: fastify.log });
      // With grace OFF, closing the socket already cancels + saves cost (today's
      // behavior), so an explicit cancel is dead surface — say so cleanly.
      if (!grace.enabled) {
        return reply.status(503).send({ error: "resume_unavailable" });
      }

      const userId = request.authUser?.id;
      if (!userId) return reply.status(401).send({ error: "unauthorized" });
      const orgId = request.authUser?.activeOrgId ?? null;
      const { workspaceId, runId } = request.params;

      // Ownership FIRST (membership viewer + run owned by this user, in this
      // workspace) — a non-owner must not be able to set the cancel key for an
      // arbitrary runId. Capture the current status for the read-then-flip.
      const lookup = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "viewer",
        });
        if (!access) return null;
        const [run] = await tx
          .select({ status: moeRuns.status, roundId: moeRuns.roundId })
          .from(moeRuns)
          .where(
            and(
              eq(moeRuns.id, runId),
              eq(moeRuns.workspaceId, workspaceId),
              eq(moeRuns.userId, userId)
            )
          )
          .limit(1);
        return run ?? null;
      });
      if (!lookup) {
        if (!reply.sent) return reply.status(404).send({ error: "run_not_found" });
        return; // requireWorkspaceAccess already responded
      }

      // 1) Cross-instance cancel signal for the turn that owns the row (now that ownership is proven). A row from
      //    before migration 0127 has no round id: no turn polls a key for it, so only the flip below stops it.
      const signalled = lookup.roundId ? await grace.requestCancel(runId, lookup.roundId) : false;

      // 2) Read-then-flip visible state — only while still 'running' so we
      //    never clobber a producer-finalized 'completed'/'errored' row.
      if (lookup.status !== "running") {
        return reply.status(204).send(); // already terminal — idempotent no-op
      }
      let flipped: Array<{ id: string }>;
      try {
        flipped = await withRLS(fastify.db, { userId, orgId }, (tx) =>
          tx
            .update(moeRuns)
            .set({ status: "aborted", endedAt: new Date(), stopReason: "cancelled" })
            .where(
              and(
                eq(moeRuns.id, runId),
                eq(moeRuns.workspaceId, workspaceId),
                eq(moeRuns.userId, userId),
                eq(moeRuns.status, "running"),
                // Only the turn read above: a turn that took the row since is not this Stop's.
                lookup.roundId ? eq(moeRuns.roundId, lookup.roundId) : isNull(moeRuns.roundId)
              )
            )
            .returning({ id: moeRuns.id })
        );
      } catch (err) {
        // The cross-instance signal is set: the producer stops on it and finalizes the row itself.
        if (signalled) return reply.status(202).send({ status: "cancelling", flipped: false });
        fastify.log.error({ err, runId }, "moe.run cancel: neither the signal nor the row was set");
        return reply.status(503).send({ error: "cancel_unavailable" });
      }
      // 202 whether or not THIS flip won the race (a concurrent producer
      // finalize may have just closed it) — the cancel signal is set either
      // way and the producer will stop. Idempotent + async-accepted.
      return reply.status(202).send({ status: "cancelling", flipped: flipped.length > 0 });
    }
  );
}
