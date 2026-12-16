/**
 * SSE writer with backpressure + a monotonic event id (Inc 8.6a).
 *
 * The Moe run route streams Server-Sent Events straight onto the hijacked
 * raw socket. Before this, every frame went out through a bare
 * `reply.raw.write(...)` whose boolean return was discarded — so under a
 * slow client (or a slow LB/proxy hop) the un-drainable writes piled onto
 * Node's writable buffer with NO upper bound: one full assistant turn of
 * `text_delta` frames could grow the heap until the client drained,
 * disconnected, or the API process OOMed (worse with concurrent streams).
 *
 * This wraps the socket with:
 *   - `send()` — writes a frame and, when `write()` signals backpressure
 *     (returns false), arms a one-shot drain gate.
 *   - `flushBackpressure()` — awaited by the producer at its existing
 *     await boundaries (the token-delta sink) so the upstream LLM pull
 *     PAUSES while the socket is saturated, bounding buffer growth to a
 *     single socket-write. It resolves on `drain` OR on socket
 *     `close`/`error` OR on abort, so a vanished client can never deadlock
 *     the run loop waiting for a `drain` that will never come.
 *   - `comment()` — keepalive pings, skipped while backpressured so the
 *     heartbeat doesn't add to a saturated backlog.
 *   - a monotonic `id:` on every frame — the SSE Last-Event-ID seam Inc
 *     8.7 keys resume off. The current EventSource client ignores it (it
 *     only dispatches `data:` lines), so it is inert until 8.7 wires it.
 *
 * Extracted (vs inline in the route) so the drain/abort/id logic is
 * unit-testable without mounting Fastify + hijacking a socket, and so 8.7
 * has one tee point for the Redis event stream.
 */

/**
 * The structural subset of a Node `http.ServerResponse` we use. Declared
 * structurally so tests can pass a fake socket and so we don't couple to
 * the full ServerResponse surface.
 */
export interface SseSink {
  writableEnded: boolean;
  write(chunk: string): boolean;
  once(event: string, listener: () => void): unknown;
  removeListener(event: string, listener: () => void): unknown;
}

export interface SseWriter {
  /** Write one SSE data frame (with a monotonic `id:`). No-op once ended. */
  send(event: Record<string, unknown>): void;
  /**
   * Replay a STORED frame with its ORIGINAL id + pre-serialized `data:` JSON
   * (Inc 8.7 resume). Does NOT advance `eventSeq` — replayed ids must match
   * what the run originally emitted so Last-Event-ID monotonicity holds. Same
   * backpressure/drain gate as `send()`, so a slow reconnecting client pauses
   * replay (await `flushBackpressure()` between frames) instead of growing the
   * write buffer unbounded. No-op once ended.
   */
  replayFrame(id: number, dataJson: string): void;
  /** Write a raw SSE comment frame (keepalive). Skipped while backpressured or ended. */
  comment(text: string): void;
  /** Resolve once the socket can accept more — immediately when not backpressured. Abort/close-aware. */
  flushBackpressure(): Promise<void>;
  /**
   * True while a write is awaiting `drain` (the gate is armed). A reader that
   * stays backpressured continuously (never drains) is wedged, not just slow;
   * Inc 8.7b-2 samples this on its heartbeat to stop asserting reader presence
   * for a socket that is accepting no data (so the producer doesn't keep
   * generating+billing for a reader consuming nothing).
   */
  isBackpressured(): boolean;
  /** The id of the last frame emitted (the Inc 8.7 Last-Event-ID seam). */
  lastEventId(): number;
}

/**
 * Optional per-frame tee (Inc 8.7). Called with the monotonic `seq` and the
 * serialized `data:` JSON for every frame `send()` emits, so the frame can be
 * mirrored to a durable store (Redis stream) for resume. Best-effort: the
 * writer never awaits it and never lets it affect the socket write. In 8.7a
 * the tee fires AFTER the socket write (the `writableEnded` early-return is
 * unchanged); 8.7b moves it ahead of that return so post-disconnect
 * keep-alive frames still persist.
 */
export type SseFrameTee = (seq: number, dataJson: string) => void;

export function createSseWriter(
  raw: SseSink,
  abortSignal?: AbortSignal,
  onFrame?: SseFrameTee
): SseWriter {
  let eventSeq = 0;
  // The single in-flight drain gate. Non-null only while the socket has
  // signalled backpressure and not yet drained/closed/aborted.
  let drainPromise: Promise<void> | null = null;

  const armDrain = (): void => {
    if (drainPromise) return;
    drainPromise = new Promise<void>((resolve) => {
      // Settle on ANY of: socket drained, socket closed/errored (client
      // vanished — 'drain' will never fire), or run aborted. Remove every
      // listener on settle so thousands of deltas across many drain cycles
      // can't leak listeners (MaxListenersExceeded).
      const onSettle = (): void => {
        raw.removeListener("drain", onSettle);
        raw.removeListener("close", onSettle);
        raw.removeListener("error", onSettle);
        abortSignal?.removeEventListener("abort", onSettle);
        drainPromise = null;
        resolve();
      };
      raw.once("drain", onSettle);
      raw.once("close", onSettle);
      raw.once("error", onSettle);
      abortSignal?.addEventListener("abort", onSettle, { once: true });
    });
  };

  return {
    send(event: Record<string, unknown>): void {
      // Inc 8.7b: advance the seq + tee to the durable store FIRST — BEFORE
      // the writableEnded early-return. During grace keep-alive the producer
      // keeps emitting after its OWN socket closed; those frames must still
      // persist to Redis (for the reconnecting reader) with a MONOTONIC seq
      // (no gap, no reuse — the reader treats seq as Last-Event-ID). The tee
      // is best-effort/fire-and-forget and must not perturb the live write.
      eventSeq += 1;
      const data = JSON.stringify(event);
      onFrame?.(eventSeq, data);
      // Socket gone: the frame was teed; skip the socket write (and don't arm
      // a drain gate against a dead socket). Observable socket output is
      // unchanged vs pre-8.7b — no bytes are written after end.
      if (raw.writableEnded) return;
      const ok = raw.write(`id: ${eventSeq}\ndata: ${data}\n\n`);
      if (!ok) armDrain();
    },

    replayFrame(id: number, dataJson: string): void {
      if (raw.writableEnded) return;
      // Original id, pre-serialized data — no eventSeq advance, no tee.
      const ok = raw.write(`id: ${id}\ndata: ${dataJson}\n\n`);
      if (!ok) armDrain();
    },

    comment(text: string): void {
      if (raw.writableEnded || drainPromise) return;
      raw.write(`: ${text}\n\n`);
    },

    async flushBackpressure(): Promise<void> {
      if (drainPromise) await drainPromise;
    },

    isBackpressured(): boolean {
      return drainPromise !== null;
    },

    lastEventId(): number {
      return eventSeq;
    },
  };
}
