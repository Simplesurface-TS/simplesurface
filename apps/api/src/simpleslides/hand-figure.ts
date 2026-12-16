/**
 * 3.5.13: a figure on a slide changed by hand by picking another sourced figure (never by typing one over it). Code
 * only, no model call.
 *
 *   choices  the figures the slide may show instead: the figures of the facts the deck was made from (its kit), from
 *            the sources the slide's outline row draws on (the trace check's own set; the cover: every source), never a
 *            heading's. Each as its source wrote it, with what it is in the source's words and the source the slide's
 *            foot would name. The figures of the same kind (unit and scale) as the one picked come first; capped.
 *   apply    the one token of the picked figure (`from`, its `nth` place among that figure's tokens in the slide's
 *            title then its body, or the cover's sentence) becomes the chosen figure's token. Only a figure of the
 *            choices may be put there, so no number without a source enters this way, and only a figure placed by its
 *            own ref can be swapped (a worked-out one, "{cagr …}", is Moe's to change). The route then draws the deck
 *            again through the guard (deck.ts rebuildDeck) and refuses a swap that makes the slide fail a check it
 *            passed, as typed words are.
 */
import type { SimpleDeck, SimpleSlidesFigureChoice } from "@simplesurface/shared";
import { inHeading, readFacts, type Facts } from "../slide-maker/facts.js";
import { sourceNamesOf } from "./assemble.js";
import type { SlideKit } from "./deck.js";

/** A figure placed by its own ref ("S2:n7"): the only kind a hand pick swaps. */
export const SIMPLE_REF = /^[A-Za-z]\d+:n\d+$/;

/** The most choices one figure lists. */
export const MAX_FIGURE_CHOICES = 40;

/** Why a pick was refused (copy:slides.CHANGE_LINES keys). */
export type FigureRefusal =
  | "not_found"
  | "sources_slide"
  | "figure_gone"
  | "figure_unsourced"
  | "figure_same"
  | "figure_worked";

/** One sourced figure the slide may show instead (GET /documents/:id/simpleslides/figure-choices). */
type FigureChoice = SimpleSlidesFigureChoice;

const cut = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** The sources a slide may draw on: its row's (the trace check's set); the cover's sentence, every source. */
function slideSources(deck: SimpleDeck, slideId: string, facts: Facts): Set<string> | null {
  const i = deck.slides.findIndex((s) => s.id === slideId);
  const slide = deck.slides[i];
  if (!slide || slide.end) return null;
  if (i === 0) return slide.cover ? new Set(facts.sources.map((s) => s.id)) : null;
  return slide.row ? new Set(slide.row.sources) : null;
}

/** The figures a slide's figure `from` may be swapped for, same kind first; null when the slide can't take one. */
export function figureChoices(
  deck: SimpleDeck,
  kit: SlideKit,
  slideId: string,
  from: string | null
): FigureChoice[] | null {
  const facts = readFacts(kit.input, kit.look);
  const sources = slideSources(deck, slideId, facts);
  if (!sources) return null;
  const was = from ? facts.figures.get(from) : undefined;
  const seen = new Set<string>();
  const out: (FigureChoice & { own: boolean; at: number })[] = [];
  let at = 0;
  for (const f of facts.figures.values()) {
    at++;
    if (f.key === from || !sources.has(f.sourceId) || inHeading(f)) continue;
    const source = sourceNamesOf([f.key], facts)[0] ?? "";
    const what = cut(f.context || f.sentence, 160);
    const dup = `${f.written}|${source}|${what}`;
    if (seen.has(dup)) continue;
    seen.add(dup);
    out.push({
      ref: f.key,
      written: f.written,
      what,
      period: f.period,
      source,
      same: !!was && was.unit === f.unit && was.scale === f.scale,
      own: !!was && was.sourceId === f.sourceId,
      at,
    });
  }
  out.sort(
    (a, z) => Number(z.same) - Number(a.same) || Number(z.own) - Number(a.own) || a.at - z.at
  );
  return out.slice(0, MAX_FIGURE_CHOICES).map(({ own: _o, at: _a, ...c }) => c);
}

/** A token of exactly this ref, spaces allowed inside the braces. */
const tokenOf = (ref: string) => new RegExp(`\\{\\s*${ref.replace(":", "\\:")}\\s*\\}`, "g");

/** Replace the `nth` token of `from` across `texts` (in order) with `to`'s; null when there is no such token. */
function swapNth(texts: string[], from: string, nth: number, to: string): string[] | null {
  let left = nth;
  const out = [...texts];
  for (let t = 0; t < out.length; t++) {
    const text = out[t]!;
    const hits = [...text.matchAll(tokenOf(from))];
    if (left < hits.length) {
      const m = hits[left]!;
      out[t] = `${text.slice(0, m.index)}{${to}}${text.slice(m.index! + m[0].length)}`;
      return out;
    }
    left -= hits.length;
  }
  return null;
}

/**
 * The deck with figure `from` (its `nth` place) on slide `slideId` swapped for `to`, a figure of that slide's choices.
 * Not drawn: the route draws it through the guard.
 */
export function applyFigure(
  deck: SimpleDeck,
  kit: SlideKit,
  input: { slide: string; from: string; nth: number; to: string }
): { deck: SimpleDeck; fig: string; source: string } | { refused: FigureRefusal } {
  const i = deck.slides.findIndex((s) => s.id === input.slide);
  if (i < 0) return { refused: "not_found" };
  const slide = deck.slides[i]!;
  if (slide.end) return { refused: "sources_slide" };
  if (!SIMPLE_REF.test(input.from)) return { refused: "figure_worked" };
  if (input.from === input.to) return { refused: "figure_same" };
  // Only a figure the slide may show: one of its choices (a figure of its own sources, from the deck's facts).
  const choice = figureChoices(deck, kit, input.slide, input.from)?.find((c) => c.ref === input.to);
  if (!choice || !SIMPLE_REF.test(input.to)) return { refused: "figure_unsourced" };
  const slides = [...deck.slides];
  if (i === 0) {
    const sentence = slide.cover?.sentence;
    const swapped = sentence ? swapNth([sentence], input.from, input.nth, input.to) : null;
    if (!swapped || !slide.cover) return { refused: "figure_gone" };
    slides[0] = { ...slide, cover: { ...slide.cover, sentence: swapped[0]! }, by: "hand" };
  } else {
    if (!slide.env) return { refused: "not_found" };
    const swapped = swapNth([slide.env.title, slide.env.html], input.from, input.nth, input.to);
    if (!swapped) return { refused: "figure_gone" };
    slides[i] = {
      ...slide,
      env: { ...slide.env, title: swapped[0]!, html: swapped[1]! },
      by: "hand",
    };
  }
  return { deck: { ...deck, slides }, fig: choice.written, source: choice.source };
}
