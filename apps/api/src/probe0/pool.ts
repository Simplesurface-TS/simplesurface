// A tiny concurrency limit for lap 1's per-target work (run.ts): at most `limit` tasks run at once,
// the rest wait in the order they were queued. No dependency: a counter and a queue.

/** Lap 1 runs up to this many targets' calls side by side (per kind: Exa, pointer). */
export const LAP1_CONCURRENCY = 5;

export type Limited = <T>(task: () => Promise<T>) => Promise<T>;

/** Returns a function that runs a task once fewer than `limit` are running; its promise settles
 *  with the task's own result. */
export function limiter(limit: number): Limited {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    if (active >= limit) return;
    const start = queue.shift();
    if (!start) return;
    active += 1;
    start();
  };
  return <T>(task: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      queue.push(() => {
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(() => {
            active -= 1;
            next();
          });
      });
      next();
    });
}
