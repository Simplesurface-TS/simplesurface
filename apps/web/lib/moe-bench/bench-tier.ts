/**
 * The bench's tier: how much a turn may spend and think ("casual" | "serious"). The API owns what a tier means (its
 * cap per run and per file) and the type is the shared contract's (`BenchTier`); the bench only picks one for a set
 * run, sends it on each turn as `tier` (any signed-in user may send it),
 * and shows the tier the API reports beside the results so two tiers can be read side by side.
 */

import { BenchTierSchema, type BenchTier } from "@simplesurface/shared";

export type { BenchTier };
export const BENCH_TIERS = BenchTierSchema.options;
export const DEFAULT_BENCH_TIER: BenchTier = "casual";

/** A tier read from a form control: the value when it is one of ours, else undefined. */
export function tierOf(value: unknown): BenchTier | undefined {
  const parsed = BenchTierSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
