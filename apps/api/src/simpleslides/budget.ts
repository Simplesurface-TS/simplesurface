/**
 * fit-first (latency pass, 9 Dec): the writer's word budget for the box its page is drawn in, as the writer's
 * `{{words}}` field reads it ("120-220"). Beside fit.ts, not in it: it reads the Style in force (bench/looks) and the
 * examples, and fit.ts measures with no store at all.
 */
import type { SlideType } from "@simplesurface/shared";
import { BODY_H, BODY_W, formOf, writerBoxOf } from "./frame.js";
import { lookNow } from "./bench/looks.js";
import { exampleNamed } from "./examples.js";

/** The budget a page's writer is given when its example names none (words.ts `example`, `piece_no_example`). */
const HOUSE_WORDS = { min: 120, max: 220 };

/**
 * A page's word budget for the box it is drawn in. An example's budget is written for the house frame's body (frame.ts
 * BODY_W × BODY_H). In a smaller box (a Style's rail column, its panel's main column, a band's shorter body) the same
 * budget overflows it, so it is scaled by the box's area, rounded to 5 words, at least 10 and the top 5 above the floor,
 * but neither end above the example's own. Never scaled up; the house frame's box (`box` null, or one with no measurable
 * area) keeps the budget exactly.
 */
export function wordBudget(
  words: { min: number; max: number } | null | undefined,
  box: { w: number; h: number } | null
): string {
  const w = words ?? HOUSE_WORDS;
  const area = box ? (box.w * box.h) / (BODY_W * BODY_H) : 1;
  const k = Number.isFinite(area) && area > 0 ? Math.min(1, area) : 1;
  if (k >= 1) return `${w.min}-${w.max}`;
  // Each end at most what the example asks: the floor of 10 and the rounding never raise one.
  const at = (n: number) => Math.min(n, Math.max(10, Math.round((n * k) / 5) * 5));
  const min = at(w.min);
  return `${min}-${Math.min(w.max, Math.max(min + 5, at(w.max)))}`;
}

/**
 * The box a page's word budget is for: its Style's writer box (frame.ts writerBoxOf) when the Style frames the page in a
 * form; null in the house frame, and for the example the Style itself names for the page's type (its budget is written
 * for that form already).
 */
export function budgetBox(
  type: SlideType | undefined,
  example?: string
): { w: number; h: number } | null {
  const form = formOf(type);
  if (!form || form.frame === "default") return null;
  const own = type ? lookNow()?.rec.forms?.[type]?.example : undefined;
  if (own && example && exampleNamed(own)?.name === example) return null;
  return writerBoxOf(form);
}
