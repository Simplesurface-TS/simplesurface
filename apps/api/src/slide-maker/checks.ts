/**
 * What code checks on the slide plan, before anything is drawn for the analyst.
 *
 *   one slide   the design library's V1–V8 (checkStoryboard: schema, refs, no typed figure, no figure to check in a
 *               headline, data shapes, measured fit, icons) + trace (every figure on the slide is written in one of
 *               the facts the slide draws on) + tie (a sum code works out matches a total the same passage states)
 *   whole set   the same thing shown with the same value on every slide; no two slides naming different leaders;
 *               the summary's figures are figures the body shows
 *
 * Failures are plain sentences; they go back to the slide's fix round.
 */
import {
  checkStoryboard,
  doubledUnits,
  sourceLine,
  type SlideLayout,
  type LayoutContext,
  type Resolved,
  type SlideCheck,
} from "@simplesurface/shared/design";
import { keptRef, labelFailures, verifyFacts, type KeptWords } from "./claims.js";
import { paletteOf } from "./theme.js";
import { defineNumber, defineText } from "../moe-content/store.js";
import { defineRegexRule } from "../moe-content/rules.js";
import type { Facts } from "./facts.js";
import { labelNames } from "@simplesurface/shared/figures";

/** Where a slide sits, for its furniture: the section it is in and its page number. */
export type SlidePlace = {
  section: string;
  page: number | null;
  summary: boolean;
  /** Lab frame only: the deck's page count, for a page number written "02 / 11". */
  pages?: number;
  /** A slide changed in place: what it already said, not judged again where it stays as it was (claims.ts). */
  kept?: KeptWords;
};

/** Said after the sources when a slide shows a figure code worked out: the word spreadsheet apps use, "calculated". */
export const calcSourceLine = defineText(
  "copy:slides.CALC_SOURCE_LINE",
  "Growth rates, shares, ratios and totals calculated from these figures."
);

export function layoutContext(facts: Facts, place: SlidePlace): LayoutContext {
  const calcLine = calcSourceLine();
  const palette = paletteOf(facts.look, facts.labPalette);
  return {
    palette,
    // Lab frame only: the eyebrow is the slide's own section label, and the page number may name the count.
    ...(palette.frame
      ? { section: place.section, ...(place.pages ? { pages: place.pages } : {}) }
      : {}),
    // A deck made from an outline has no sections (decks S3): its eyebrow is the title alone.
    eyebrow: place.summary || !place.section ? facts.title : `${place.section} · ${facts.title}`,
    footer: facts.title,
    page: place.page,
    marks: false,
    sourceFor: (keys) => {
      // Each figure's own citation (a report's [1] → IEA), else its source's publisher: empty for Moe's own material, so
      // an uncited figure names no source.
      const publishers = keys
        .filter((k) => !k.startsWith("calc:"))
        .flatMap((k) => {
          const f = facts.figures.get(k);
          const cited = (f?.cites ?? [])
            .map((n) => facts.citations.get(n))
            .filter((x): x is string => !!x);
          return cited.length ? cited : [facts.publisher.get(k.split(":")[0]!) ?? ""];
        });
      // The publishers, then the word Excel uses for figures code works out: "calculated".
      const named = sourceLine(publishers, false);
      return keys.some((k) => k.startsWith("calc:")) ? `${named} ${calcLine}`.trim() : named;
    },
  };
}

export type SlideResult = {
  ok: boolean;
  failures: string[];
  check: SlideCheck | null;
};

const REF_TOKEN = /([A-Za-z]\d+:n\d+)/g;

/** Every ref the slide's JSON names (in data and in words). */
export function refsIn(raw: unknown): string[] {
  // The facts the slide declares name its refs again: what it shows is the rest.
  const shown =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? Object.fromEntries(Object.entries(raw).filter(([k]) => k !== "facts"))
      : raw;
  return [...new Set(JSON.stringify(shown ?? {}).match(REF_TOKEN) ?? [])];
}

/** Trace: each figure is written in a fact the slide draws on (its `from`, or the same source paragraph). */
function traceFailures(raw: unknown, facts: Facts, kept?: KeptWords): string[] {
  const from = new Set(
    Array.isArray((raw as { from?: unknown })?.from) ? ((raw as { from: string[] }).from ?? []) : []
  );
  const out: string[] = [];
  for (const ref of refsIn(raw)) {
    const f = facts.figures.get(ref);
    if (!f) {
      out.push(`${ref} is not a figure in the facts`);
      continue;
    }
    // A figure the slide already showed stays where it was drawn from (a slide changed in place).
    if (from.size && !from.has(f.itemId) && keptRef(kept, ref)) kept!.held?.(ref, { of: "source" });
    else if (from.size && !from.has(f.itemId))
      out.push(
        `${ref} (${f.written}) is in ${f.itemId}, which is not in this slide's "from": add it or use a figure from the slide's facts`
      );
  }
  return out;
}

const TOTAL = /\btotal(?:led|ing|s)?\b|\baltogether\b|\bin all\b|\bcombined\b/i;
const totalRule = defineRegexRule("rule:slides.TOTAL", TOTAL);

/** Two figures are the same when they are at most this far apart, in basis points (100 = 1%). */
const figureTolerance = defineNumber("setting:slides.figure_tolerance_bp", 100);

/** Tie: a sum code works out from a passage's parts matches the total that passage states, when it states one. */
export function tieFailures(calcs: readonly Resolved[], facts: Facts): string[] {
  const out: string[] = [];
  const total = totalRule();
  const tolerance = figureTolerance() / 10_000;
  for (const c of calcs) {
    if (c.calc?.op !== "sum") continue;
    const items = new Set(c.refs.map((r) => facts.figures.get(r)?.itemId).filter(Boolean));
    for (const fig of facts.figures.values()) {
      if (!items.has(fig.itemId) || c.refs.includes(fig.key) || !total.test(fig.sentence)) continue;
      const parts = c.refs.map((r) => facts.figures.get(r)!);
      if (parts.some((p) => p.sentence === fig.sentence && p.key === fig.key)) continue;
      // Only a total of the same kind (a per cent against per cents, money against money).
      const pct = /%|per ?cent/i.test(fig.written);
      if (pct !== /%|per ?cent/i.test(parts[0]!.written)) continue;
      const diff = Math.abs(fig.value - c.value) / Math.max(Math.abs(fig.value), 1e-9);
      if (diff > tolerance)
        out.push(
          `The parts add to ${c.text}, but ${fig.itemId} states a total of ${fig.written}: show the stated total or say why they differ`
        );
    }
  }
  return out;
}

/** Every line the slide prints, as text. */
export function printedLines(layout: SlideLayout): string[] {
  return layout.elements.flatMap((e) =>
    e.kind === "text" ? e.lines.map((l) => l.runs.map((r) => r.text).join("")) : []
  );
}

/** A unit or symbol printed twice ("86.2%%"): code catches what the words around a ref repeated. */
function doubledFailures(layout: SlideLayout): string[] {
  const found = printedLines(layout).flatMap((l) => doubledUnits(l));
  return found.length
    ? [
        `The slide prints a unit twice (${[...new Set(found)].map((x) => `"${x}"`).join(", ")}): a ref already carries its unit`,
      ]
    : [];
}

/**
 * The names with a number in them that the slide's own material (the items in its "from", else every item) uses as
 * table labels: "S&P 500" in "| S&P 500 | +1.6% |" (round 2 c-dd10, job 6653fbfc). Typed on the slide, such a number
 * is part of the name, not a figure.
 */
function namesOf(raw: unknown, facts: Facts): string[] {
  const from =
    raw && typeof raw === "object" && Array.isArray((raw as { from?: unknown }).from)
      ? new Set((raw as { from: unknown[] }).from.filter((x): x is string => typeof x === "string"))
      : null;
  const items = facts.items.filter((i) => !from?.size || from.has(i.id));
  return labelNames(items.map((i) => i.text).join("\n\n"));
}

/**
 * The design library's checks on one slide (V1–V7), laid out where it will sit: no side effects, so code can ask whether a
 * block it built passes before it uses it (make.ts useTableChart). A frame error: the reply is no storyboard at all.
 */
export function checkDesign(
  raw: unknown,
  facts: Facts,
  place: SlidePlace
): { frameError: string } | { check: SlideCheck | null } {
  const result = checkStoryboard({
    storyboard: { section: place.summary ? "summary" : "deck", slides: [raw] },
    context: {
      section: place.summary ? "summary" : "deck",
      scope: { section: "deck", get: (ref: string) => facts.book.get(ref) },
      tables: [],
    },
    contentIds: [],
    layout: layoutContext(facts, place),
    names: namesOf(raw, facts),
  });
  return result.frameError
    ? { frameError: result.frameError }
    : { check: result.slides[0] ?? null };
}

/** Every check on one slide, laid out where it will sit. */
export function checkSlide(raw: unknown, facts: Facts, place: SlidePlace): SlideResult {
  const design = checkDesign(raw, facts, place);
  if ("frameError" in design) return { ok: false, failures: [design.frameError], check: null };
  const check = design.check;
  // The model's facts, verified against the source; the ones that pass hold for the whole set.
  const verify = verifyFacts(raw, facts, place.kept);
  for (const d of verify.verified) facts.declared.set(d.ref, d);
  for (const v of verify.log) facts.factLog.set(`${v.ref}|${v.verdict}|${v.quote ?? v.reason}`, v);
  const failures = [
    ...(check?.failures.map((f) => f.reason) ?? ["no slide came back"]),
    ...traceFailures(raw, facts, place.kept),
    ...(check?.layout ? tieFailures(check.layout.calcs, facts) : []),
    ...(check?.layout ? doubledFailures(check.layout) : []),
    ...(check?.layout && leakedIds(check.layout).length
      ? [
          `The slide prints internal ids (${[...new Set(leakedIds(check.layout))].join(", ")}): take them out`,
        ]
      : []),
    ...verify.failures,
    ...labelFailures(raw, facts, place.kept),
  ];
  return { ok: failures.length === 0 && !!check?.layout, failures, check };
}

/* ── The whole set ─────────────────────────────────────────────────── */

const STOP = new Set(
  "the a an of in on for to by and or with at as its from total share size value".split(" ")
);
const labelKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/\{[^}]*\}/g, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !STOP.has(w) && !/^(?:19|20)\d{2}$/.test(w))
    .sort()
    .join(" ");

/** The (label, ref) pairs a slide shows: a bar, a tile, a part, a row cell, a profile figure. */
export function labelled(raw: unknown): { label: string; ref: string }[] {
  const out: { label: string; ref: string }[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const value = o.value as { ref?: unknown } | undefined;
    if (typeof o.label === "string" && value && typeof value.ref === "string")
      out.push({ label: o.label, ref: value.ref });
    Object.values(o).forEach(walk);
  };
  walk((raw as { blocks?: unknown })?.blocks);
  return out;
}

const LEADER =
  /\b((?:[A-Z][\w&'.-]*)(?:\s+(?:[A-Z][\w&'.-]*|of|and|&)){0,4})\s+(?:is|was|remains|became|stays|is now)\s+(?:still\s+)?(?:the\s+)?(?:clear\s+|undisputed\s+)?(market leader|leader|largest|biggest|leading|top|number one|no\. 1)\b/g;

function leadersIn(raw: unknown): { who: string; claim: string }[] {
  const s = raw as {
    headline?: string;
    takeaways?: { text?: string }[];
    findings?: { text?: string }[];
    sowhat?: string;
  };
  const texts = [
    s?.headline,
    s?.sowhat,
    ...(s?.takeaways ?? []).map((t) => t.text),
    ...(s?.findings ?? []).map((t) => t.text),
  ].filter((t): t is string => typeof t === "string");
  const out: { who: string; claim: string }[] = [];
  for (const t of texts)
    for (const m of t.matchAll(LEADER)) {
      const claim = m[2]!
        .toLowerCase()
        .replace(/^(?:market leader|leading|top|number one|no\. 1)$/, "leader");
      out.push({ who: m[1]!.trim(), claim: claim === "biggest" ? "largest" : claim });
    }
  return out;
}

export type SetSlide = { index: number; raw: unknown; summary: boolean };

/**
 * Whole-set consistency, by slide index: the same labelled thing for the same period with two different values; two
 * slides naming different leaders; a summary figure no body slide shows.
 */
export function consistencyFailures(
  slides: readonly SetSlide[],
  facts: Facts
): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const add = (i: number, msg: string) => out.set(i, [...(out.get(i) ?? []), msg]);
  const tolerance = figureTolerance() / 10_000;
  const seen = new Map<string, { index: number; ref: string; written: string }>();
  for (const s of slides)
    for (const p of labelled(s.raw)) {
      const n = facts.book.get(p.ref);
      if (!n) continue;
      // Only the same label, the same period and the same unit are the same thing (proof s7 compared a count of
      // 1,390,000 with a share of 10 for "United States"): a figure with no period or no unit is never compared.
      const unit = n.measure.percent
        ? "%"
        : [n.measure.currency, n.measure.unit, n.measure.scale].filter(Boolean).join(" ");
      if (!n.period || !unit || !labelKey(p.label)) continue;
      const key = `${labelKey(p.label)}|${n.period.label}|${unit}`;
      const first = seen.get(key);
      if (!first) {
        seen.set(key, { index: s.index, ref: p.ref, written: n.written });
        continue;
      }
      const other = facts.book.get(first.ref)!;
      const diff = Math.abs(other.value - n.value) / Math.max(Math.abs(other.value), 1e-9);
      if (first.index !== s.index && diff > tolerance) {
        const msg = `"${p.label}" is ${n.written} here but ${other.written} on slide ${first.index + 1}: use one figure for the same thing on every slide, or say how they differ in the label`;
        add(s.index, msg);
        add(
          first.index,
          `"${p.label}" is ${other.written} here but ${n.written} on slide ${s.index + 1}: use one figure for the same thing on every slide, or say how they differ in the label`
        );
      }
    }
  const leaders = new Map<string, { index: number; who: string }>();
  for (const s of slides)
    for (const l of leadersIn(s.raw)) {
      const first = leaders.get(l.claim);
      if (!first) leaders.set(l.claim, { index: s.index, who: l.who });
      else if (first.index !== s.index && first.who.toLowerCase() !== l.who.toLowerCase()) {
        add(
          s.index,
          `This slide says ${l.who} is the ${l.claim}; slide ${first.index + 1} says ${first.who} is: the slides must agree`
        );
        add(
          first.index,
          `This slide says ${first.who} is the ${l.claim}; slide ${s.index + 1} says ${l.who} is: the slides must agree`
        );
      }
    }
  const bodyRefs = new Set(slides.filter((s) => !s.summary).flatMap((s) => refsIn(s.raw)));
  for (const s of slides.filter((x) => x.summary)) {
    const missing = refsIn(s.raw).filter((r) => !bodyRefs.has(r));
    if (missing.length)
      add(
        s.index,
        `The summary shows ${missing.map((r) => facts.book.get(r)?.written ?? r).join(", ")}, which no other slide shows: a summary figure must be one the slides after it prove`
      );
  }
  return out;
}

/** An internal id printed on the slide ("R3.p3", "S1:n4"): the check fails it. */
export function leakedIds(layout: SlideLayout): string[] {
  return printedLines(layout).flatMap((l) => l.match(/\b[A-Z]\d+(?:\.[pt]\d+|:n\d+)\b/g) ?? []);
}
