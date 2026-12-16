/**
 * 3.5.16: a long deck's own pages. When the agreed outline is in sections (make_file outline `section`) and long
 * (deck-split.ts LONG_DECK_FROM), the deck gets an opener before each section and a summary at the end, when they fit
 * under the ceiling (deck-split.ts: they never displace a content row). Code adds their rows here, before the material
 * is read, so the plan, the writing, the look, the numbering and the Sources pages treat them as any page. An opener is
 * a page in words that draws on no source, so it has no figure and no source foot (walk 5 Dec); the summary restates the
 * deck's figures and draws on every row. What each page is for is the Bench's words (prompt:slides.LONG_DECK); the
 * writing is the model's.
 */
import { deckSplit, type DeckSplit } from "@simplesurface/shared";
import type { OutlineIn } from "../document-agents/deck-material.js";
import { fill } from "../moe-content/store.js";
import { longDeckLines } from "./words.js";

/** What a long deck's own page is: its kind, and for an opener the section it opens and the pages it spans. */
export type ExtraPage =
  | { kind: "opener"; section: string; count: number; from: number; to: number }
  | { kind: "summary" };

type From = OutlineIn["from"];

/** The rows' sources joined, each named once, in the order the rows name them. */
function joinedFrom(rows: readonly { from: From }[]): From {
  const once = <T>(xs: T[], key: (x: T) => string): T[] => {
    const seen = new Set<string>();
    return xs.filter((x) => {
      const k = key(x);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  const answers = once(
    rows.flatMap((r) => r.from.answers ?? []),
    String
  );
  const parts = once(
    rows.flatMap((r) => r.from.parts ?? []),
    (p) => p
  );
  const answerParts = once(
    rows.flatMap((r) => r.from.answerParts ?? []),
    (p) => `${p.answer}\u0000${p.part}`
  );
  const files = once(
    rows.flatMap((r) => r.from.files ?? []),
    (f) => f
  );
  return {
    ...(answers.length ? { answers } : {}),
    ...(parts.length ? { parts } : {}),
    ...(answerParts.length ? { answerParts } : {}),
    ...(files.length ? { files } : {}),
  };
}

/**
 * The outline with a long deck's own pages in place: an opener before each section's first row and the summary after
 * the last, as deckSplit allows under `max` (rows past the ceiling less the cover are cut first, as everywhere). Each
 * row with what it is (`extra`, null for a content row). An outline with no sections comes back as it was.
 */
export function withLongDeckPages(
  outline: readonly OutlineIn[],
  max: number,
  sectionsAsked = false
): { rows: OutlineIn[]; extras: (ExtraPage | null)[]; split: DeckSplit } {
  const split = deckSplit(outline, max, sectionsAsked);
  const content = outline.slice(0, split.content);
  const rows: OutlineIn[] = [];
  const extras: (ExtraPage | null)[] = [];
  const starts = new Map(split.openers ? split.sections.map((s) => [s.first, s]) : []);
  content.forEach((r, i) => {
    const s = starts.get(i);
    if (s) {
      // The opener is page rows.length + 2; its section's rows follow it.
      const from = rows.length + 3;
      rows.push({ title: s.name, from: {}, extra: "opener" });
      extras.push({ kind: "opener", section: s.name, count: s.rows, from, to: from + s.rows - 1 });
    }
    rows.push(r);
    extras.push(null);
  });
  if (split.summary) {
    rows.push({
      title: longDeckLines().summary_title,
      from: joinedFrom(content),
      extra: "summary",
    });
    extras.push({ kind: "summary" });
  }
  return { rows, extras, split };
}

/** The planner's line for a long deck's own page ("" for a content row). */
export function planExtraLine(extra: ExtraPage | null | undefined): string {
  if (!extra) return "";
  const l = longDeckLines();
  return extra.kind === "summary"
    ? l.plan_summary
    : fill(l.plan_opener, {
        section: extra.section,
        count: String(extra.count),
        from: String(extra.from),
        to: String(extra.to),
      });
}

/** The writer's line for a long deck's own page ("" for a content row). */
export function writeExtraLine(extra: ExtraPage | null | undefined): string {
  if (!extra) return "";
  const l = longDeckLines();
  return extra.kind === "summary"
    ? l.write_summary
    : fill(l.write_opener, {
        section: extra.section,
        from: String(extra.from),
        to: String(extra.to),
      });
}
