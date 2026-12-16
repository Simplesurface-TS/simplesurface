/**
 * Which blocks fit which kind of point (Phase 1, S5; spikes/phase1-plan.md §2.2, §2.3). One Bench key,
 * `rule:slides.MESSAGE_BLOCKS`, read by code: the table is judgement the coordinator tunes on the Bench without a deploy.
 *
 * A slide whose declared message and drawn blocks disagree is a NOTE, never a failure: it feeds `messageMismatch` in the
 * deck measures, the job's tally note and the look judge's hint, and triggers no repair. `mismatchedSlides` is the one
 * function all three call. It lives here, not in measures.ts, because make.ts (the tally note) must call it and
 * measures.ts imports make.ts; the measures only count what it returns. Kept apart from the slide maker (like
 * score-thresholds.ts) so the contract can import the schema without a cycle.
 */
import { z } from "zod";
import { BLOCK_TYPES } from "@simplesurface/shared/design";
import { MESSAGE_KINDS, type MessageKind } from "@simplesurface/shared";
import { defineJson } from "../moe-content/store.js";
import type { PlanSlide } from "./types.js";

const blockName = z.string().refine((b) => (BLOCK_TYPES as readonly string[]).includes(b), {
  message: "not a block of the design library",
});

/** Per kind of point, the blocks that fit it. A kind left out allows anything. */
export const MessageBlocksSchema = z
  .object(
    Object.fromEntries(MESSAGE_KINDS.map((k) => [k, z.array(blockName).optional()])) as Record<
      MessageKind,
      z.ZodOptional<z.ZodArray<typeof blockName>>
    >
  )
  .strict();
export type MessageBlocks = z.infer<typeof MessageBlocksSchema>;

export const MESSAGE_BLOCKS_KEY = "rule:slides.MESSAGE_BLOCKS";

/** The seed (the playbook's table cut to our blocks, spikes/phase1-plan.md §2); editable on the Bench. */
export const DEFAULT_MESSAGE_BLOCKS: MessageBlocks = {
  change: ["line", "column", "stacked", "table"],
  ranking: ["bar_ranked", "table"],
  magnitude: ["bar_ranked", "column", "kpi_tiles", "table"],
  part_to_whole: ["stacked", "donut", "waterfall", "table"],
  deviation: ["bar_ranked", "column", "table"],
  correlation: ["scatter", "table"],
  flow: ["waterfall", "flow"],
  sequence: ["timeline", "flow"],
  structure: ["matrix_2x2", "two_sided", "points", "profile", "table"],
};

const tableKey = defineJson<MessageBlocks>(MESSAGE_BLOCKS_KEY, DEFAULT_MESSAGE_BLOCKS);

/** The table now in force: the Bench's, else the seed if what is stored does not parse. */
export function messageBlocks(): MessageBlocks {
  const parsed = MessageBlocksSchema.safeParse(tableKey());
  return parsed.success ? parsed.data : DEFAULT_MESSAGE_BLOCKS;
}

/** A message kind from loose text (case, spaces and hyphens read as the stored form); undefined when it is none. */
export function messageKindOf(v: unknown): MessageKind | undefined {
  const s =
    typeof v === "string"
      ? v
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_")
      : "";
  return MESSAGE_KINDS.find((k) => k === s);
}

/** Whether a slide's drawn blocks fit its message: at least one of them is allowed for it. A kind the table does not
 *  list, or a slide with no blocks, fits. */
export function messageFits(
  message: MessageKind,
  blocks: readonly string[],
  table: MessageBlocks = messageBlocks()
): boolean {
  const allowed = table[message];
  return !allowed || !blocks.length || blocks.some((b) => allowed.includes(b));
}

/** The block types a stored slide (SlideSchema JSON) draws. */
export function slideBlocks(slide: unknown): string[] {
  const raw =
    slide && typeof slide === "object" && !Array.isArray(slide)
      ? (slide as { blocks?: unknown }).blocks
      : undefined;
  return (Array.isArray(raw) ? raw : []).flatMap((b: unknown) =>
    b && typeof b === "object" && typeof (b as { type?: unknown }).type === "string"
      ? [(b as { type: string }).type]
      : []
  );
}

/**
 * The positions (0-based, in `slides`) whose declared message and drawn blocks disagree. The executive summary states
 * what the other slides prove, so it makes no single point and is never counted.
 */
export function mismatchedSlides(
  slides: readonly Pick<PlanSlide, "planned" | "slide" | "summary">[],
  table: MessageBlocks = messageBlocks()
): number[] {
  return slides.flatMap((s, i) => {
    const message = messageKindOf(s.planned.message);
    return message && !s.summary && !messageFits(message, slideBlocks(s.slide), table) ? [i] : [];
  });
}
