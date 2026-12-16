/**
 * What code does with a slide before it asks the model again (DESIGN-LIBRARY §8.4). Pure.
 *
 * Two things, both on the slide as the model returned it:
 *
 *   slideStub   the reply is no slide at all: no blocks, a block named but not filled, or the
 *               prompt's own "…" copied back. The design stage asks for it again, fresh; it is
 *               never checked, repaired or mended.
 *   healSlide   the slide fails only on a part it can do without: a so-what that itself does not
 *               pass, or a panel whose block came without its takeaways. Code leaves the
 *               so-what out, or draws the block full width. The caller checks the mended slide
 *               again; it stands only when it then passes every check.
 *
 * Code never touches a number, a ref, the headline or a block's data, and no check is loosened:
 * any other failure goes to the model's one repair, then to the plain slides, as before.
 */

import { fitsRegion } from "./library.js";
import type { Failure } from "./resolve.js";
import { BLOCK_TYPES, type BlockType } from "./storyboard.js";

const ELLIPSIS = /^\s*(?:\.{3}|…)\s*$/;

/** Any text in `v`, however deep, is only "…". */
export function hasPlaceholder(v: unknown): boolean {
  if (typeof v === "string") return ELLIPSIS.test(v);
  if (Array.isArray(v)) return v.some(hasPlaceholder);
  if (v && typeof v === "object") return Object.values(v).some(hasPlaceholder);
  return false;
}

/** A block's keys that are not its data. */
const BLOCK_FRAME = new Set(["type", "title", "focus"]);

/** Why `raw` is no slide at all, else null. */
export function slideStub(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "the reply is not a slide";
  const s = raw as Record<string, unknown>;
  if (!Array.isArray(s.blocks) || s.blocks.length === 0) return "the slide has no blocks";
  for (const b of s.blocks) {
    if (!b || typeof b !== "object" || typeof (b as { type?: unknown }).type !== "string")
      return "a block is named but not filled";
    if (!Object.keys(b).some((k) => !BLOCK_FRAME.has(k))) return "a block has no data";
  }
  if (hasPlaceholder(s)) return 'the slide repeats the prompt\'s "…"';
  return null;
}

const PANEL_SHORT = /^A panel slide takes 2 to 4 takeaways, not [01]$/;
const TAKEAWAY = /^Takeaway \d+\b/;
const PANEL_TOTAL = /^Takeaways and so-what have\b/;
const SOWHAT = /^(?:So-what\b|The headline or so-what states\b)/;

export interface Heal {
  /** The slide, mended: check it again before it is drawn. */
  slide: Record<string, unknown>;
  /** What code did, for the run's record ("so-what left out"). */
  did: string[];
}

/**
 * The slide with its failing optional parts taken out, or null when any failure is one code
 * does not mend (then nothing is changed). `failures` are the slide's own, from checkStoryboard.
 */
export function healSlide(raw: unknown, failures: readonly Failure[]): Heal | null {
  if (!failures.length || slideStub(raw)) return null;
  const slide = { ...(raw as Record<string, unknown>) };
  const widen = failures.some((f) => PANEL_SHORT.test(f.reason));
  const sowhat = failures.some((f) => SOWHAT.test(f.reason));
  // The panel's word total is not the so-what's fault: the so-what is the slide's point, so a takeaway gives way first
  // (the slide maker's mend.ts), never the so-what over a few words (tester trace 10 Nov, job 1cd99503 slide 6: 71
  // words against 70). Full width has no takeaways, and a so-what that fails on its own goes: either takes the word
  // total with it.
  const mendable = (f: Failure) =>
    PANEL_SHORT.test(f.reason) ||
    SOWHAT.test(f.reason) ||
    (widen && TAKEAWAY.test(f.reason)) ||
    ((widen || sowhat) && PANEL_TOTAL.test(f.reason));
  if (!failures.every(mendable)) return null;
  const did: string[] = [];
  if (widen) {
    const blocks = slide.blocks as { type: string }[];
    const type = blocks[0]!.type as BlockType;
    if (slide.skeleton !== "panel" || blocks.length !== 1) return null;
    if (!BLOCK_TYPES.includes(type) || !fitsRegion(type, "full")) return null;
    slide.skeleton = "full";
    delete slide.takeaways;
    did.push("drawn full width, without takeaways");
  }
  if (sowhat) {
    if (typeof slide.sowhat !== "string" || !slide.sowhat.trim()) return null;
    delete slide.sowhat;
    did.push("so-what left out");
  }
  return { slide, did };
}
