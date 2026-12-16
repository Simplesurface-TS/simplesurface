/**
 * Filing — one filing at a time per thread (LEAD-CONTRACT.md Appendix F §10). A simple in-process promise chain keyed by
 * thread id: a second filing for the same thread waits for the first; different threads run side by side. The
 * chain is dropped when idle, so the map never grows.
 */
export class ThreadQueue {
  private tails = new Map<string, Promise<unknown>>();

  /** Runs `fn` after whatever is queued for this thread; its result is returned, its error rethrown. */
  run<T>(threadId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(threadId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(
      () => undefined,
      () => undefined
    );
    this.tails.set(threadId, tail);
    void tail.then(() => {
      if (this.tails.get(threadId) === tail) this.tails.delete(threadId);
    });
    return next;
  }

  /** How many threads have work queued or running. */
  get size(): number {
    return this.tails.size;
  }
}

export const filingQueue = new ThreadQueue();
