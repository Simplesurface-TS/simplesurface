// The clock probe0 waits on (F4, 2026-09-25). probe0's own waits (the 5-a-second Exa search rate
// limiter and the 1 s Exa retry backoff, both exa.ts) sleep through `clock.sleep`, never a bare
// setTimeout. A live run waits for real. A dry run (dry/wire.ts) and a replay (replay/wire.ts,
// whose Exa is served from a saved run, so there is nothing to pace) install a virtual clock:
// sleep(ms) moves that clock's time forward by ms and returns at once. So a dry run or a test
// never really sleeps, and the waits are still computed and taken, in virtual time.
// Measurements (the `ms` fields in calls/funnel) stay on Date.now(): they report real time.
//
// Not covered: moe-next/llm.ts's own retry waits (a 5xx waits 2 s) are outside probe0; the dry
// wire's scripted Fireworks 503 (brief §7 "Dry wire") therefore still costs one real 2 s per run.
export type Clock = { now(): number; sleep(ms: number): Promise<void> };

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

let current: Clock = realClock;

/** Whichever clock is installed right now -- read on every call, so a limiter built at import
 *  time (exa.ts's shared search limiter) follows a later install. */
export const clock: Clock = {
  now: () => current.now(),
  sleep: (ms) => current.sleep(ms),
};

export type VirtualClock = Clock & { /** Total ms slept on this clock. */ slept(): number };

/** A clock that never waits: real time plus everything slept so far. */
export function virtualClock(): VirtualClock {
  let offset = 0;
  return {
    now: () => Date.now() + offset,
    sleep: async (ms) => {
      offset += Math.max(0, ms);
    },
    slept: () => offset,
  };
}

export function installClock(c: Clock): void {
  current = c;
}

export function restoreRealClock(): void {
  current = realClock;
}
