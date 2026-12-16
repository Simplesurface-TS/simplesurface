// DeckMeasures (Phase 0, slice A): what code measures about a made deck, frozen at grade time.
// Definitions: spikes/phase0-plan.md §2. The type only; the functions that fill it come in slice B.
import { z } from "zod";

const share = z.number().min(0).max(1);
const count = z.number().int().min(0);
const rowScore = z.union([z.literal(0), z.literal(1), z.literal(2)]);

/** What a slide shows as its exhibit. */
export const DECK_EXHIBITS = ["chart", "table", "tiles", "words"] as const;

/**
 * What kind of point a slide makes (Phase 1, S1): one stored value per slide (`PlannedSlide.message`). Moe may give one
 * per outline row; the planner keeps it or declares one. The message to blocks table is Bench content read by code
 * (S5); the card's word for each is copy (S6).
 */
export const MESSAGE_KINDS = [
  "change",
  "ranking",
  "magnitude",
  "part_to_whole",
  "deviation",
  "correlation",
  "flow",
  "sequence",
  "structure",
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];
export const messageKindSchema = z.enum(MESSAGE_KINDS);

export const DeckMeasuresPerSlideSchema = z.object({
  page: z.number().int().min(1),
  /** `skeleton` plus the sorted block types. */
  composition: z.string(),
  exhibit: z.enum(DECK_EXHIBITS),
  /** Distinct refs drawn on the slide. */
  refs: count,
  /** Distinct figures in the slide's material (`planned.from`). */
  figuresInReach: count,
  words: count,
  coverage: share,
  emptyBelowPt: z.number().min(0),
  sourced: z.boolean(),
  overflow: count,
  /** The slide's declared message type (version 2; absent on a v1 row and on a slide with none). */
  message: messageKindSchema.optional(),
});

/** The rubric mapping of the four rows code scores (rows 3, 7, 8, 9), 0 to 2 each. */
export const DeckCodeRowsSchema = z.object({
  r3: rowScore,
  r7: rowScore,
  r8: rowScore,
  r9: rowScore,
});

export const DeckMeasuresSchema = z.object({
  /** Bumped when a definition changes. 2 adds `messageMismatch` and `perSlide.message`; v1 rows still parse. */
  version: z.union([z.literal(1), z.literal(2)]),
  /** ISO time and the sha of the build that measured. */
  gradedAt: z.string(),
  commit: z.string(),
  /** Content slides (cover excluded). */
  slides: count,
  chartShare: share,
  tableShare: share,
  tilesOnlyShare: share,
  wordsOnlyShare: share,
  figureBearing: count,
  exhibitCredit: share,
  figuresPerSlide: z.number().min(0),
  titlesWithFigure: share,
  wordsPerSlide: z.object({ mean: z.number().min(0), max: count }),
  coverage: z.object({ mean: share, min: share }),
  halfEmpty: count,
  emptyBelowPt: z.number().min(0),
  longestSameRun: count,
  compositions: z.array(z.string()),
  overflowCount: count,
  figureSlidesNoSource: count,
  /** Slides whose message type and block disagree (version 2, filled by S5; absent on a v1 row). Judgement, never a failure. */
  messageMismatch: count.optional(),
  sections: count,
  designCheck: z.object({ ran: z.boolean(), found: count, left: count }),
  /** `file_jobs.spent_usd`. */
  jobUsd: z.number().min(0),
  /** Sum of `detail.trace[].ms`. */
  makerMs: z.number().min(0),
  /** `finished_at - created_at`, queue included. */
  jobSeconds: z.number().min(0),
  /** Spend per step (plan, fill, review, fix round). */
  stepUsd: z.record(z.string(), z.number().min(0)),
  perSlide: z.array(DeckMeasuresPerSlideSchema),
  codeRows: DeckCodeRowsSchema,
});
export type DeckMeasures = z.infer<typeof DeckMeasuresSchema>;
export type DeckMeasuresPerSlide = z.infer<typeof DeckMeasuresPerSlideSchema>;
export type DeckCodeRows = z.infer<typeof DeckCodeRowsSchema>;

/** One rubric row's score from a judge: 0 to 2, why, and the words or page it rests on. */
export const DeckRowScoreSchema = z.object({
  /** The rubric row, 1 to 10. */
  row: z.number().int().min(1).max(10),
  score: rowScore,
  why: z.string(),
  quote: z.string(),
});
export type DeckRowScore = z.infer<typeof DeckRowScoreSchema>;
