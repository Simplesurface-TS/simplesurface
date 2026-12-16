/**
 * Lab-only helpers: validate Classic skeleton/blocks for row overrides, and neutral job titles for seed-jobs.
 */

import { BLOCK_TYPES, type BlockType } from "@simplesurface/shared/design";
import type { OutlineIn } from "../document-agents/deck-material.js";
import type { PlannedSlide } from "../slide-maker/prompts.js";
import { jobTitleOf } from "./lab-structure.js";
import type { SlotMapping } from "./types.js";

const SKELETONS = new Set<PlannedSlide["skeleton"]>(["panel", "full", "two", "summary"]);

export function asLabSkeleton(raw: unknown): PlannedSlide["skeleton"] | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().toLowerCase();
  return SKELETONS.has(s as PlannedSlide["skeleton"]) ? (s as PlannedSlide["skeleton"]) : undefined;
}

export function asLabBlocks(raw: unknown): BlockType[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const blocks = raw
    .map((b) =>
      typeof b === "string"
        ? b
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, "_")
        : ""
    )
    .filter((b): b is BlockType => (BLOCK_TYPES as readonly string[]).includes(b));
  return blocks.length ? blocks : undefined;
}

/**
 * A slot title as a short neutral job label (lab-structure.ts jobTitleOf): the slide's own job, never its role word
 * (walk 13 Nov: "Stakeholder map" and "Option B" both seeded as "exhibit").
 */
export function neutralJobTitle(title: string, _slot?: SlotMapping): string {
  return jobTitleOf(title);
}

/** Lab fields from a slot's Classic map, when valid. */
export function labFieldsFromSlot(
  slot: SlotMapping | undefined
): Pick<OutlineIn, "labSkeleton" | "labBlocks" | "labNeeds"> {
  if (!slot) return {};
  const labSkeleton = asLabSkeleton(slot.classic.skeleton);
  const labBlocks = asLabBlocks(slot.classic.blocks);
  const needs = [slot.classic.note, slot.fit !== "supported" ? `fit:${slot.fit}` : ""]
    .filter(Boolean)
    .join(" · ")
    .trim();
  return {
    ...(labSkeleton ? { labSkeleton } : {}),
    ...(labBlocks ? { labBlocks } : {}),
    ...(needs ? { labNeeds: needs.slice(0, 400) } : {}),
  };
}

/** Merge lab row fields from a prior outline by index when the successor omits them. */
export function mergeLabOutlineRows(
  prior: readonly OutlineIn[] | undefined,
  next: OutlineIn[]
): OutlineIn[] {
  if (!prior?.length) return next;
  return next.map((row, i) => {
    const p = prior[i];
    if (!p) return row;
    return {
      ...row,
      ...(!row.labSkeleton && p.labSkeleton ? { labSkeleton: p.labSkeleton } : {}),
      ...(!row.labBlocks?.length && p.labBlocks?.length ? { labBlocks: p.labBlocks } : {}),
      ...(!row.labNeeds?.trim() && p.labNeeds?.trim() ? { labNeeds: p.labNeeds } : {}),
    };
  });
}
