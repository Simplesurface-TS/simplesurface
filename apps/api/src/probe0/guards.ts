// Live-run and dry-run refusal checks (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §2.5, §3 Round 1,
// item 7). Moved out of cli.ts unchanged so the engine-runs job (src/engine-runs/job.ts) can
// reuse the exact same checks without importing cli.ts's argv-parsing surface — cli.ts now just
// re-exports runLiveRefusalChecks/liveWait from here, so its own callers and tests are
// unaffected.
//
// refuseDryUnderCloudRunJob() is new: the job's local --dry is refused when CLOUD_RUN_JOB is
// set, so staging can never quietly serve dry/no-spend output dressed up as a real run (§2.5
// "Real output only" / §3 "safety rails in the app"). CLOUD_RUN_JOB is set only inside a Cloud
// Run Job container — never on a builder's own machine — so this changes nothing for cli.ts's
// existing (unchanged) behaviour there.
export const HARD_CAP_USD = 1.5;
export const LIVE_WAIT_MS = 10_000;
export const KEY_ENV_NAMES = ["FIREWORKS_API_KEY", "TOGETHER_API_KEY", "EXA_API_KEY"] as const;

export type LiveRefusalArgs = {
  capUsd: number | null;
  allowCapAbove150: boolean;
  replay: string | null;
};

/** True only when the process has a non-empty value for the env var (§2.5: boolean check, the
 *  value itself is never read into a log, echo or file). */
export function keyIsSet(name: (typeof KEY_ENV_NAMES)[number]): boolean {
  return Boolean(process.env[name]?.trim());
}

/**
 * The order is fixed by §2.6: cap given -> cap within the hard limit -> every key present ->
 * not running under vitest. Each check throws its own message so a test can assert on the
 * specific refusal without tripping an earlier one first.
 *
 * `run --replay <dir> --live` reuses this same function (cli.ts's own "run" case) but needs one
 * fewer key: a replayed Exa call never reaches the network (replay/wire.ts always serves it from
 * the saved run), so EXA_API_KEY is not required -- only FIREWORKS_API_KEY/TOGETHER_API_KEY,
 * which the two model hosts still really call.
 */
export function runLiveRefusalChecks(args: LiveRefusalArgs): void {
  if (args.capUsd === null || Number.isNaN(args.capUsd)) {
    throw new Error("--live refused: pass --cap-usd <n> (no default cap for a live run)");
  }
  if (args.capUsd > HARD_CAP_USD && !args.allowCapAbove150) {
    throw new Error(
      `--live refused: --cap-usd ${args.capUsd} is above the hard cap of $${HARD_CAP_USD.toFixed(2)}; pass --allow-cap-above-1.50 to raise it`
    );
  }
  const requiredKeys = args.replay
    ? KEY_ENV_NAMES.filter((name) => name !== "EXA_API_KEY")
    : KEY_ENV_NAMES;
  const missing = requiredKeys.filter((name) => !keyIsSet(name));
  if (missing.length > 0) {
    throw new Error(
      `--live refused: missing key(s): ${missing.join(", ")} (boolean check only, per §2.5)`
    );
  }
  if (process.env.VITEST) {
    throw new Error(
      "--live refused: process.env.VITEST is set (a test process may never spend real money)"
    );
  }
}

/** Waits LIVE_WAIT_MS, resolving early if `signal` aborts (Ctrl-C). Never called by the
 *  builder or by any test that reaches this point -- runLiveRefusalChecks() always throws
 *  first in this run's scope. */
export async function liveWait(signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => {
    const t = setTimeout(resolve, LIVE_WAIT_MS);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });
}

/** Refuses a dry run inside the engine-runs Cloud Run Job container. CLOUD_RUN_JOB is set only
 *  there (db/index.ts relies on the same env var to detect the job for its Cloud SQL socket
 *  check), so this can never fire on a builder's own machine running `probe0/cli.ts` by hand. */
export function refuseDryUnderCloudRunJob(): void {
  if (process.env.CLOUD_RUN_JOB) {
    throw new Error(
      "--dry refused: CLOUD_RUN_JOB is set (the job never serves dry/no-spend output)"
    );
  }
}
