/**
 * Moe SSE resume route (Inc 8.7a buffered replay; Inc 8.7b-2 tail-follow).
 *
 *   GET /workspaces/:workspaceId/moe/run/:runId/resume[?roundId=<uuid>]
 *   header: Last-Event-ID: <seq>    (the monotonic id from 8.6a; optional)
 *
 * It replays ONE turn: the `roundId` the client names (the turn it was
 * following), else the turn that owns the run row now (`moe_runs.round_id`,
 * read in the ownership check, so no extra query). Frame ids restart at 1
 * every turn, so the cursor only means something within its own turn's
 * stream (defect B, 4 Nov 2026).
 *
 * Replays a run's already-emitted SSE frames so a client that lost the
 * stream (tab switch, network blip, reload) can pick up where it left off —
 * and, if the run is still IN-FLIGHT, keeps streaming new frames through to
 * completion (8.7b-2), now that the producer keeps generating after its own
 * socket drops (grace keep-alive, 8.7b-1).
 *
 * This route is DELIBERATELY a distinct, READ-ONLY entrypoint. It shares no
 * code path with the run handler's billing region: it does NOT call
 * startOrContinueRun / appendMessage, does NOT construct the LLM client or
 * enter the agentic loop, and does NOT call finalizeRun or any credit debit.
 * It opens Redis, reads the buffered frames after the cursor, then block-
 * follows the stream, writing frames to the socket VERBATIM with their
 * ORIGINAL ids. Re-billing is therefore impossible by construction — replay
 * and tail-follow only re-send events the run already emitted (and billed).
 *
 * Reconnect coordination (8.7b-2): once a reader catches up to a live run it
 * marks a cross-instance WATCH key (`grace.markReader`, refreshed on a
 * heartbeat) so the producer — possibly on another Cloud Run instance —
 * stands down its grace-abort deadline and keeps generating. When the reader
 * drops (or the run ends) the watch key is cleared / self-expires and the
 * producer's grace deadline re-arms.
 */

import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { sseCorsHeaders } from "../../lib/sse-cors.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { moeRuns } from "../../db/schema.js";
import { createSseEventStore, isTerminalFrame } from "../../lib/sse-event-store.js";
import { createRunGrace } from "../../lib/run-grace.js";
import { createSseWriter } from "../../lib/sse-writer.js";

/** Reader watch-key TTL (s). Long enough to survive a few missed heartbeats; short enough that a hard reader death frees the producer within ~one TTL. */
const WATCH_TTL_SECONDS = 15;
/** Heartbeat refresh (ms) — TTL/3 so one dropped beat still leaves the watch key live. */
const HEARTBEAT_MS = 5_000;
/**
 * Consecutive heartbeat ticks of CONTINUOUS backpressure (≈ one watch TTL)
 * after which we stop refreshing the watch key. A reader that has been unable
 * to drain a single write for this long is wedged, not merely slow — we stop
 * asserting its presence so the producer's grace deadline re-arms instead of
 * generating + billing for a socket that is accepting no data. A slow-but-
 * draining reader clears the streak on any non-backpressured tick.
 */
const WEDGE_TICKS = 3;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The turn to replay: the one the client names when it is a well-formed id, else the run row's current turn. Null
 * when neither is known (a row no turn has claimed since migration 0127): there is no turn stream to read.
 */
export function resumeRoundId(
  requested: string | undefined,
  rowRoundId: string | null
): string | null {
  if (typeof requested === "string" && UUID_RE.test(requested)) return requested;
  return rowRoundId;
}

/** Parse the Last-Event-ID header into a non-negative cursor (0 = from start). */
export function parseLastEventId(header: string | string[] | undefined): number {
  const raw = Array.isArray(header) ? header[0] : header;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export async function registerResumeRoute(fastify: FastifyInstance): Promise<void> {
  fastify.get<{
    Params: { workspaceId: string; runId: string };
    Querystring: { roundId?: string };
  }>(
    "/workspaces/:workspaceId/moe/run/:runId/resume",
    {
      onRequest: [fastify.authenticate],
      config: {
        // Reconnect storms (flaky network) shouldn't hammer the API; a
        // modest per-key cap is plenty for a human reloading a tab.
        rateLimit: { max: 30, timeWindow: "1 minute" },
      },
    },
    async (request, reply) => {
      const eventStore = createSseEventStore(fastify.redis, { logger: fastify.log });
      // Resume is best-effort infra. When it's off (no Redis / flag unset)
      // say so cleanly so the client falls back to today's behavior rather
      // than hanging on an empty stream.
      if (!eventStore.enabled) {
        return reply.status(503).send({ error: "resume_unavailable" });
      }

      const userId = request.authUser?.id;
      if (!userId) return reply.status(401).send({ error: "unauthorized" });
      const orgId = request.authUser?.activeOrgId ?? null;
      const { workspaceId, runId } = request.params;

      // Authorization, RLS-scoped — a DELIBERATE pairing (not drift):
      //   - minRole "viewer": replay is read-only, so it intentionally does
      //     NOT require the run route's "editor" (which gates state mutation);
      //   - AND run ownership (moe_runs WHERE id+workspaceId+userId): only the
      //     run's own user may replay it. This is STRICTER than the existing
      //     GET /moe/runs/:runId transcript read (which returns any member's
      //     run) — resume re-streams live, possibly-mid-flight output, so we
      //     scope it to the owner. (The looser GET :runId read pre-dates 8.7
      //     and is tracked separately for a userId-scope decision.)
      // requireWorkspaceAccess sends its own 403/404 on membership failure.
      const owned = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "viewer",
        });
        if (!access) return null;
        const [run] = await tx
          .select({ id: moeRuns.id, roundId: moeRuns.roundId })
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
      if (!owned) {
        // If requireWorkspaceAccess already responded (no membership), don't
        // double-send; otherwise the run row wasn't found for this user.
        if (!reply.sent) return reply.status(404).send({ error: "run_not_found" });
        return;
      }

      const roundId = resumeRoundId(request.query.roundId, owned.roundId);
      if (!roundId) return reply.status(404).send({ error: "run_not_found" });

      const lastEventId = parseLastEventId(request.headers["last-event-id"]);
      const { frames, cursor } = await eventStore.readBufferedWithCursor(
        runId,
        roundId,
        lastEventId
      );

      // Will we need to live-tail after the buffered replay? Only when the read
      // succeeded (cursor !== null — null means Redis errored, so fail soft to
      // 8.7a buffered-only behavior) AND the buffer does NOT already end in a
      // run-terminal frame (the producer always emits its terminal frame last;
      // if it's buffered, the run is finished and there is nothing live to
      // follow). An empty buffer with a real cursor ("0") is treated as
      // maybe-in-flight (a run that just started and hasn't teed yet).
      // A turn the row no longer holds has ended (the next turn could only take the row once it was not running, or
      // its owner was gone): replay what it buffered, never tail it (its stream gets no more frames).
      const lastFrame = frames.length > 0 ? frames[frames.length - 1] : undefined;
      const willTail =
        cursor !== null &&
        roundId === owned.roundId &&
        !(lastFrame && isTerminalFrame(lastFrame.dataJson));

      // SSE headers — identical to the run route so proxies/CORS behave the
      // same. hijack() bypasses Fastify's CORS hook (see lib/sse-cors.ts).
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        ...sseCorsHeaders(request),
      });
      reply.hijack();
      reply.raw.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EPIPE" || err.code === "ECONNRESET") return;
        fastify.log.warn({ err, runId }, "moe.resume SSE socket error");
      });

      // request.signal releases the drain gate if the client drops; replayFrame
      // never advances eventSeq and never tees (read-only).
      const writer = createSseWriter(reply.raw, request.signal);

      const grace = createRunGrace(fastify.redis, { logger: fastify.log });
      const connId = randomUUID();
      const tailAbort = new AbortController();
      const stopTail = (): void => tailAbort.abort();
      let heartbeat: ReturnType<typeof setInterval> | null = null;

      // Signal reader presence to the (possibly other-instance) producer BEFORE
      // the buffered replay — NOT after it. A long run can hold up to
      // MAXLEN(~10k) buffered frames and a slow client makes replay take
      // seconds; if markReader only fired afterwards, the producer's fixed
      // grace deadline could expire mid-replay and abort the very run we
      // reconnected to (its check-on-fire only sees a watch key that has
      // already landed). Marking first collapses the producer-notice window to
      // one SET RTT. The heartbeat keeps the key alive across replay + tail; it
      // STOPS refreshing under sustained backpressure (a wedged reader) so we
      // never keep the producer generating for a socket consuming nothing.
      if (willTail) {
        reply.raw.on("close", stopTail);
        await grace.markReader(runId, connId, WATCH_TTL_SECONDS);
        let bpStreak = 0;
        heartbeat = setInterval(() => {
          if (writer.isBackpressured()) {
            bpStreak += 1;
            if (bpStreak >= WEDGE_TICKS) return; // wedged — let the key lapse
          } else {
            bpStreak = 0;
          }
          void grace.markReader(runId, connId, WATCH_TTL_SECONDS);
        }, HEARTBEAT_MS);
        heartbeat.unref?.();
      }

      try {
        // Replay each buffered frame VERBATIM with its ORIGINAL id (preserving
        // Last-Event-ID monotonicity; the client dedupes by id). Routed through
        // the drain-aware writer (Inc 8.6a) so a slow reconnecting client
        // PAUSES replay at its backpressure boundary instead of piling up to
        // MAXLEN(~10k) frames on Node's write buffer (the OOM class 8.6a fixed).
        for (const frame of frames) {
          if (reply.raw.writableEnded) break;
          writer.replayFrame(frame.seq, frame.dataJson);
          await writer.flushBackpressure();
        }

        // Live-tail new frames through to the run's terminal frame, if it may
        // still be in flight and the client is still connected.
        if (willTail && cursor && !reply.raw.writableEnded) {
          await eventStore.tailFollow(runId, roundId, cursor, {
            signal: tailAbort.signal,
            onFrame: async (frame) => {
              if (reply.raw.writableEnded) {
                tailAbort.abort(); // socket gone — stop the tail loop
                return;
              }
              writer.replayFrame(frame.seq, frame.dataJson);
              await writer.flushBackpressure();
            },
            // Keep the SSE socket warm through quiet rounds (no frames teed
            // during a long tool call / thinking phase) so intermediaries
            // don't drop an idle connection.
            onIdle: () => {
              if (!reply.raw.writableEnded) writer.comment("ping");
            },
          });
        }
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        reply.raw.removeListener("close", stopTail);
        // Drop the reader claim immediately so the producer's next grace poll
        // re-arms its deadline (the short TTL self-heals if this DEL is lost).
        if (willTail) await grace.clearReader(runId);
        if (!reply.raw.writableEnded) reply.raw.end();
      }
    }
  );
}
