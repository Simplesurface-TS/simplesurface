/**
 * The work this instance is running that a shutdown must close (launch B-2, A3-S6): live chat turns and file jobs.
 *
 * A deploy or scale-in sends SIGTERM and gives the instance a few seconds. Before this, turns and jobs were simply
 * killed: no finalize, no metering, a row left 'running' for the reaper and the analyst told nothing. Now server.ts
 * stops each one first with a restart reason, so its own catch path finalizes it, charges what it metered (the one
 * billing rule, lib/credits/metered-usage.ts) and tells the analyst, and waits for those closes (bounded by the drain timeout) before the process exits.
 */

interface LiveWork {
  /** Stop it with a restart reason; its own catch path does the rest. */
  stop: () => void;
  /** Settles once its close is written. */
  done: Promise<void>;
}

const live = new Set<LiveWork>();

/**
 * Registers one piece of live work. `stop` is called at most once, on shutdown. Call the returned `release` when the
 * work has closed (in its `finally`).
 */
export function trackLiveWork(stop: () => void): () => void {
  let release!: () => void;
  const entry: LiveWork = { stop, done: new Promise<void>((r) => (release = r)) };
  live.add(entry);
  return () => {
    live.delete(entry);
    release();
  };
}

/** How many pieces of work are live now. */
export function liveWorkCount(): number {
  return live.size;
}

/** Stops every piece of live work with a restart reason and waits until each has closed. */
export async function stopLiveWork(): Promise<void> {
  const all = [...live];
  for (const w of all) {
    try {
      w.stop();
    } catch {
      // One failed stop never keeps the others from closing.
    }
  }
  await Promise.allSettled(all.map((w) => w.done));
}
