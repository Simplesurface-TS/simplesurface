/**
 * Sprint 1B — item G-4 — prompt queueing.
 *
 * A run streams for minutes; an analyst who thinks of the next question has to
 * wait for it to finish. This lets them enqueue follow-ups WHILE a run streams:
 * each queued prompt shows as a cancellable chip, and the next one auto-sends
 * when the current run ends (owner-approved default). Pure queue reducers here
 * (no React), so the ordering/removal logic is unit-tested independently of the
 * component that owns the state + the send effect.
 */

export interface QueuedPrompt {
  /** Stable id for the chip key + targeted cancel. */
  id: string;
  text: string;
}

/** Append a prompt to the queue (ignores empty/whitespace). Returns a new array. */
export function enqueuePrompt(queue: QueuedPrompt[], id: string, text: string): QueuedPrompt[] {
  if (text.trim().length === 0) return queue;
  return [...queue, { id, text }];
}

/**
 * Pop the FRONT of the queue (FIFO). Returns the next prompt (or null when
 * empty) and the remaining queue. Pure — never mutates the input.
 */
export function dequeuePrompt(queue: QueuedPrompt[]): {
  next: QueuedPrompt | null;
  rest: QueuedPrompt[];
} {
  if (queue.length === 0) return { next: null, rest: queue };
  return { next: queue[0], rest: queue.slice(1) };
}

/** Remove one queued prompt by id (the chip's cancel button). Returns a new array. */
export function removeQueuedPrompt(queue: QueuedPrompt[], id: string): QueuedPrompt[] {
  return queue.filter((q) => q.id !== id);
}
