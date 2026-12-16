/**
 * The cut-offs that turn the code measures into the rubric's 0-2 for rows 3, 7 and 8 (spikes/phase0-plan.md §1). One
 * Bench content key, so the coordinator moves them after round 1 without a deploy. Kept apart from measures.ts (which
 * pulls in the slide maker) so the contract can import the schema without a cycle.
 */
import { z } from "zod";
import { defineJson } from "../moe-content/store.js";

/** The cut-offs of rubric rows 3, 7 and 8 (row 9 has none). Provisional: the coordinator moves them after round 1. */
export const ScoreThresholdsSchema = z.object({
  /** Row 3: `exhibitCredit` at or above `full` scores 2, at or above `partial` scores 1. */
  r3: z.object({ full: z.number().min(0).max(1), partial: z.number().min(0).max(1) }),
  /** Row 7: a slide is half-empty below `minCoverage`; 1 when at most `halfEmptyShare` of the slides are. */
  r7: z.object({ minCoverage: z.number().min(0).max(1), halfEmptyShare: z.number().min(0).max(1) }),
  /** Row 8: 2 at a run of at most `runFull` and a tiles-only share of at most `tilesFull`; 0 at a run of `runZero` or more, or a share above `tilesZero`. */
  r8: z.object({
    runFull: z.number().int().min(1),
    runZero: z.number().int().min(1),
    tilesFull: z.number().min(0).max(1),
    tilesZero: z.number().min(0).max(1),
  }),
});
export type ScoreThresholds = z.infer<typeof ScoreThresholdsSchema>;

export const SCORE_THRESHOLDS_KEY = "rule:decks.SCORE_THRESHOLDS";

/** The seed (spikes/phase0-plan.md §1); editable on the Bench. */
export const DEFAULT_SCORE_THRESHOLDS: ScoreThresholds = {
  r3: { full: 0.8, partial: 0.4 },
  r7: { minCoverage: 0.4, halfEmptyShare: 0.2 },
  r8: { runFull: 2, runZero: 4, tilesFull: 1 / 3, tilesZero: 0.5 },
};

const thresholdsKey = defineJson<ScoreThresholds>(SCORE_THRESHOLDS_KEY, DEFAULT_SCORE_THRESHOLDS);

/** The cut-offs now in force: the Bench's, else the seed if what is stored does not parse. */
export function scoreThresholds(): ScoreThresholds {
  const parsed = ScoreThresholdsSchema.safeParse(thresholdsKey());
  return parsed.success ? parsed.data : DEFAULT_SCORE_THRESHOLDS;
}
