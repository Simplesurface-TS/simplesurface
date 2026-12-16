/**
 * The slide plan travels inside the PowerPoint it made (a part of its own, `simplesurface/slide-plan.json`), so a
 * later change to one slide starts from the same plan and the same facts. PowerPoint and the Document Server ignore
 * the part. A file saved again in an editor loses it (`planOf` returns null): a later change then reads the plan from
 * the file's earlier version that carries it (document-agents/deck-edit.ts planSource).
 *
 * The part keeps what Moe drew on each plan slide (`drawn`, types.ts PlanFile), so a later change knows which slides
 * were changed by hand since. That record is never the file Moe last saved: Moe's own changes save files that hold the
 * analyst's edits too, so a change carries each slide's record over and rewrites only the ones it drew.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { firstPage } from "./make.js";
import { deckSlides, slideHashes, type SlideSeen } from "./splice.js";
import type { PlanFile, SlidePlan } from "./types.js";

const PART = "simplesurface/slide-plan.json";

/** What the file shows on each plan slide, by its row in the plan (the cover is no plan slide). */
export function drawnOf(pptx: Uint8Array, plan: Pick<SlidePlan, "cover" | "slides">): SlideSeen[] {
  const first = firstPage(plan);
  return deckSlides(pptx)
    .slice(first - 1, first - 1 + plan.slides.length)
    .map(({ paragraphs, pictures, frames }) => ({ paragraphs, pictures, frames }));
}

/**
 * The file with its plan inside. `drawn` absent: the file is all Moe's (a deck just made), so each plan slide's record is
 * read from it. A change always passes its own (document-agents/deck-edit.ts editDeck).
 */
export function withPlan(pptx: Buffer, file: PlanFile): Buffer {
  const parts = unzipSync(new Uint8Array(pptx));
  parts[PART] = strToU8(
    JSON.stringify({
      ...file,
      made: slideHashes(pptx),
      drawn: file.drawn ?? drawnOf(pptx, file.plan),
    })
  );
  const types = strFromU8(parts["[Content_Types].xml"]!);
  if (!/Extension="json"/.test(types))
    parts["[Content_Types].xml"] = strToU8(
      types
        .replace("<Types ", "<Types ")
        .replace(/(<Types[^>]*>)/, '$1<Default Extension="json" ContentType="application/json"/>')
    );
  return Buffer.from(zipSync(parts, { level: 6 }));
}

const isSeen = (s: unknown): s is SlideSeen => {
  const x = s as SlideSeen | null;
  return (
    !!x &&
    Array.isArray(x.paragraphs) &&
    x.paragraphs.every((p) => typeof p === "string") &&
    Number.isInteger(x.pictures) &&
    Number.isInteger(x.frames)
  );
};

export function planOf(pptx: Buffer): PlanFile | null {
  try {
    const parts = unzipSync(new Uint8Array(pptx), { filter: (f) => f.name === PART });
    const raw = parts[PART];
    if (!raw) return null;
    const file = JSON.parse(strFromU8(raw)) as PlanFile;
    if (file?.plan?.version !== 1 || !Array.isArray(file.facts?.sources)) return null;
    // Records that don't line up with the plan's slides are no records: the change reads them as an older deck's.
    const { drawn, ...rest } = file;
    return Array.isArray(drawn) &&
      drawn.length === file.plan.slides.length &&
      drawn.every((d) => d === null || isSeen(d))
      ? { ...rest, drawn }
      : rest;
  } catch {
    return null;
  }
}
