/**
 * One guard before every side effect (H4). Before an acting tool runs, and again at the moment it would write (a block
 * placed, a change sent, a simpledoc written, a picture drawn, a file edit sent, a filing stored), the turn asks this
 * guard whether it may still act. It may not once the turn was stopped (the analyst pressed Stop, the turn's deadline or
 * a restart ended it) or the chat is no longer this turn's (another turn took the run row). Then the tool does not act:
 * the guard throws {@link TurnStopped}, and the tool round records a refused entry with the stopped reason (tools.ts).
 *
 * The turn's own abort signal is read first and again after the row is read, so a Stop that lands while a call is on
 * its way never lets it through. Once the guard has said stopped it says so for the rest of the turn.
 */

/** Thrown by the guard: the turn may not act any more. Tools let it through; the tool round records it as refused. */
export class TurnStopped extends Error {
  constructor() {
    super("The turn was stopped.");
    this.name = "TurnStopped";
  }
}

export const isTurnStopped = (e: unknown): e is TurnStopped =>
  e instanceof TurnStopped || (e instanceof Error && e.name === "TurnStopped");

/** Resolves when the turn may act; throws {@link TurnStopped} when it may not. */
export type TurnGuard = () => Promise<void>;

export function createTurnGuard(opts: {
  /** The turn's abort signal: Stop (seen by the cancel poll), the deadline, a restart. */
  signal?: AbortSignal;
  /**
   * Whether the run row is still this turn's and not stopped: false when another turn owns it or it was flipped to
   * aborted (the cancel route). Null when it cannot be read: the turn goes on (the write-time owner checks stay).
   */
  owns: () => Promise<boolean | null>;
}): TurnGuard {
  let stopped = false;
  const stop = (): never => {
    stopped = true;
    throw new TurnStopped();
  };
  return async () => {
    if (stopped || opts.signal?.aborted) stop();
    const owns = await opts.owns().catch(() => null);
    if (owns === false || opts.signal?.aborted) stop();
  };
}
