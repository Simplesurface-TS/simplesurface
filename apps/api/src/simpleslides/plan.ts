/**
 * The deck's plan (simpleslides step B): one call before any page is written, on the tier's planner
 * (model:slides_plan), at the Bench's planning effort. It reads the brief and the reader, the deck's thesis, the agreed
 * outline (each row with the sources it draws on), a facts digest, the example catalogue (each body example's name, when
 * to use it and its word budget) and the cover examples' guidance. It returns one row per outline row: the slide's job,
 * its claim (the draft title), the figure refs it will use, the example it adapts and its exhibit; and the cover's
 * sentence.
 *
 * Code checks only what code can check: one plan row per outline row (the count is the outline's, never a model's), every
 * ref a figure of the sources its row draws on, every example a body example's name. A plan that fails goes back once
 * with the failures as sentences, then the job is refused with a plain line (PlanRefused): never a slide trimmed or
 * padded to fit a plan. One exception (27 Nov): when, after that retry, only a storyline rule of a deck type that shows
 * its sections still fails, the plan is kept, each refused row takes its section and pieces from an example, and the
 * gap is logged (simpleslides.plan.storyline_flag), never the deck lost.
 *
 * Two more flags of the same kind (28 Nov), checked by code and said back once, then kept and logged, never a row
 * changed by code: three rows in a row that look alike (the same example, or the same piece in the same layout: 3.5.8),
 * and a claim or the cover that shows another source's value for a quantity the deck's answer states (one figure
 * everywhere: 3.5.10).
 */
import {
  HAND_SLIDE_TYPE,
  SLIDE_LAYOUTS,
  SLIDE_TYPES,
  type SimplePlan,
  type SimplePlanRow,
  type SlideDeck,
  type SlideType,
} from "@simplesurface/shared";
import { SIMPLESLIDES_CHART_KINDS, isSimpleslidesChart } from "@simplesurface/shared/design";
import { JSONReplyError, type Msg } from "../moe-next/llm.js";
import type { ModelKey } from "../moe-next/models.js";
import { defineNumber, fill } from "../moe-content/store.js";
import { LimitStop, type Tally } from "../slide-maker/make.js";
import { factsDigest, itemsBlock, type FactFigure, type Facts } from "../slide-maker/facts.js";
import { readFigures } from "@simplesurface/shared/figures";
import { headLines } from "../slide-maker/prompts.js";
import { exampleNamed, examplesFor, examplesOfPiece, type SlideExample } from "./examples.js";
import { deckNow, deckSlot, piecesOfDeck, sectionsOfDeck } from "./bench/catalogue.js";
import { planEffort, planTokens } from "./switch.js";
import { planLines, planPrompt } from "./words.js";
import { planSheetBlock, sheetIndex, type FactSheet } from "./fact-sheet.js";
import { picturesAllowed } from "./pictures.js";
import { planExtraLine, type ExtraPage } from "./long-deck.js";
import { chartableTables } from "../document-agents/row-material.js";

/** Whether an example has a picture slot (the kit's figure.ss-picture): only such a row may ask for a picture. */
export const hasPictureSlot = (e: Pick<SlideExample, "html">): boolean =>
  /\bdata-picture="/.test(e.html) && /\bss-picture\b/.test(e.html);

/** Characters of facts the planning call reads (the pages read their own facts in full). */
const planDigestChars = defineNumber("setting:slides.plan_digest_chars", 24_000);

/** An outline row as the planner reads it. */
export type PlanInputRow = {
  title: string;
  sources: readonly string[];
  message?: string;
  /** 28 Nov: the analyst wrote this title themselves (OutlineIn.signed): its claim keeps their words. */
  own?: true;
  /** 3.5.16: a long deck's own page (a section opener or the summary): its line says what it is for. */
  extra?: ExtraPage;
  /**
   * fact-library (contract 3.7): its title as code settled it (make.ts settledTitle). A plan made from the approved
   * outline (with a fact sheet) takes it as the row's claim.
   */
  settled?: string;
};

/** The plan could not be made: the job is refused with the plain line (copy:slides.BUILD_LINES plan_failed). */
export class PlanRefused extends Error {
  constructor(public problems: string[]) {
    super(`plan refused: ${problems.join("; ")}`);
  }
}

const REF = /\b[A-Za-z]\d+:n\d+\b/g;

/** The planner's system message: prompt:slides.PLAN with the deck type's storyline lines in its slot (G2). */
export const planSystem = (): string =>
  fill(planPrompt(), { deck_storyline: deckSlot(deckNow()?.plan_lines) });

/**
 * G2: what a deck type that shows the planner its sections adds: the type, its sections in order (each with its
 * question and the pieces it may use), those pieces, and the fields each row then also gives. "" for a type that does
 * not (the Board paper's seed: today's planner).
 */
function sectionsBlock(deck: SlideDeck | null, examples: readonly SlideExample[]): string {
  if (!deck?.plan_sections) return "";
  const l = planLines();
  const pieces = piecesOfDeck(deck);
  const ok = new Set(pieces.map((p) => p.id));
  return [
    fill(l.deck_type, { name: deck.name, when: deck.when }),
    l.sections,
    ...sectionsOfDeck(deck).map((s) =>
      fill(l.section, {
        id: s.id,
        name: s.name,
        question: s.question,
        pieces: s.pieces.filter((p) => ok.has(p)).join(", "),
      })
    ),
    l.pieces,
    ...pieces.flatMap((p) => {
      const own = examplesOfPiece(p.id, examples);
      return [
        fill(l.piece, { id: p.id, name: p.name, use_when: p.use_when }),
        ...(own.length
          ? [fill(l.piece_examples, { examples: own.map((e) => e.name).join(", ") })]
          : []),
      ];
    }),
    fill(l.section_fields, { layouts: SLIDE_LAYOUTS.join(", ") }),
  ].join("\n");
}

/** Where the planner's storyline flags are logged (the job's logger, its jobId added); absent: not logged. */
export type PlanLog = { warn: (fields: Record<string, unknown>, msg: string) => void };

/** The section code takes from an example (a deck type that does not show its sections; a refused row's fallback). */
function exampleSection(
  ex: SlideExample,
  deckSections: readonly { id: string }[]
): string | undefined {
  const own = new Set(deckSections.map((s) => s.id));
  const section = ex.sections?.find((s) => own.has(s)) ?? ex.sections?.[0];
  return section && section !== "cover" ? section : undefined;
}

/** A plan row's example written as none ("none", "", "-"). */
const NO_EXAMPLE = /^(?:none|no example|n\/a|-)?$/i;

/** A plan row's chart written as none ("none", "", "-"). */
const NO_CHART = /^(?:none|no chart|n\/a|-)?$/i;

/** Wave 1: the types the planner may name: every type but the cover's (code draws the cover; it is never a row). */
export const PLANNED_TYPES: readonly SlideType[] = SLIDE_TYPES.filter((t) => t !== "cover");

/** A type or chart kind as the planner may write it ("Key figures", "bar-ranked"): lower case, words joined by "_". */
const idOf = (v: string): string =>
  v
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

/** Wave 1: the type code sets for a long deck's own page: an opener is a section divider, the summary a summary. */
export const extraType = (extra: ExtraPage): SlideType =>
  extra.kind === "opener" ? "section" : "summary";

/**
 * G2 round 3: the sections a deck type requires at this length (study §2: `required_from: n`, a section that must appear
 * once the deck has n or more content slides; a pool is met by any one of its sections). The asked count always wins:
 * when the required entries outnumber the rows, none is enforced. The appendix (outside_count) never is.
 */
export function requiredSections(deck: SlideDeck, contentSlides: number): string[][] {
  const due = deck.sections.flatMap((e) =>
    "pool" in e
      ? e.required_from !== undefined && e.required_from <= contentSlides
        ? [e.from]
        : []
      : e.required_from !== undefined && e.required_from <= contentSlides && !e.outside_count
        ? [[e.section]]
        : []
  );
  return due.length > contentSlides ? [] : due;
}

/**
 * fix-chart-density-2 (item 1): what a row's facts hold that code could chart, said as a fact under its outline row,
 * never as an ask: the fullest table code would chart (its measure, how many values, their period) and, when there are
 * more, how many. Whether the slide charts it is the planner's call by prompt:slides.PLAN's chart rule. Computed here
 * from the facts the plan already reads, so every planning call carries it (a deck's, and a change's new slides). A
 * long deck's own pages (extra) draw on no table of their own: none.
 */
export function holdsLines(facts: Facts, row: PlanInputRow): string[] {
  if (row.extra || !row.sources.length) return [];
  const tables = chartableTables(facts, row.sources);
  if (!tables.length) return [];
  const l = planLines();
  // The fullest table: the most values; a tie goes to the first in the facts' order.
  const best = tables.reduce((a, b) => (b.points > a.points ? b : a));
  const vars = {
    points: String(best.points),
    measure: best.measure || l.holds_unnamed,
    // A period the measure already names ("Turistas 2024 (millones)") is not said twice.
    period: best.period && !best.measure.includes(best.period) ? `, ${best.period}` : "",
    n: String(tables.length),
  };
  return [fill(tables.length > 1 ? l.holds_many : l.holds, vars)];
}

/** The planning call's messages: the system prompt, then the brief, the outline, the facts and the catalogue. */
export function planMessages(
  facts: Facts,
  reader: string | null,
  thesis: string | null,
  rows: readonly PlanInputRow[],
  examples: readonly SlideExample[] = examplesFor(deckNow()),
  pictures: number = picturesAllowed(),
  /** 28 Nov: the thesis is the analyst's own (changed on the card): the cover keeps their words. */
  thesisOwn = false,
  /**
   * fact-library (10 Dec, contract 3.3 and 3.7): Make's plan from the approved outline. The planner reads the deck's
   * fact sheet in place of the digest, and completes each row; its titles are the claims, set by code (checkPlan).
   */
  sheet: FactSheet | null = null
): Msg[] {
  const l = planLines();
  const words = (e: SlideExample) => (e.words ? `${e.words.min}-${e.words.max}` : "120-220");
  const covers = examples.filter((e) => e.cover);
  const sentence = (e: SlideExample) => {
    try {
      const c = JSON.parse(e.coverWords) as { subtitle?: unknown };
      return typeof c.subtitle === "string" ? c.subtitle.replace(REF, "Z01:n1") : "";
    } catch {
      return "";
    }
  };
  const user = [
    headLines(facts, reader),
    thesis ? fill(thesisOwn ? l.thesis_own : l.thesis, { thesis }) : "",
    [
      fill(l.outline, { n: String(rows.length) }),
      ...rows.flatMap((r, i) => [
        r.sources.length
          ? fill(l.row, { n: String(i + 1), title: r.title, sources: r.sources.join(", ") })
          : fill(l.row_none, { n: String(i + 1), title: r.title }),
        ...(r.message ? [fill(l.message, { message: r.message })] : []),
        ...holdsLines(facts, r),
        ...(r.own ? [l.own_row] : []),
        ...(r.extra ? [planExtraLine(r.extra)] : []),
      ]),
      ...(sheet ? [l.complete] : []),
    ].join("\n"),
    sheet
      ? planSheetBlock(sheet)
      : `${l.facts}\n${itemsBlock(factsDigest(facts, planDigestChars()), facts)}`,
    [
      l.catalogue,
      ...examples
        .filter((e) => !e.cover)
        .map((e) =>
          e.type
            ? fill(l.example_typed, { name: e.name, type: e.type, when: e.when, words: words(e) })
            : fill(l.example, { name: e.name, when: e.when, words: words(e) })
        ),
    ].join("\n"),
    covers.length
      ? [
          l.cover,
          ...covers.map((e) =>
            fill(l.cover_example, { name: e.name, why: e.why, sentence: sentence(e) })
          ),
        ].join("\n")
      : "",
    sectionsBlock(deckNow(), examples),
    // Pictures: offered only while the Bench allows them, and only with an example that has a slot for one.
    pictures > 0 && examples.some((e) => !e.cover && hasPictureSlot(e))
      ? fill(l.pictures, {
          n: String(pictures),
          examples: examples
            .filter((e) => !e.cover && hasPictureSlot(e))
            .map((e) => e.name)
            .join(", "),
        })
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: planSystem() },
    { role: "user", content: user },
  ];
}

/** Words of a figure's context that say what it counts (five letters or more), for telling two quantities apart. */
const contextWords = (s: string): Set<string> =>
  new Set((s.toLowerCase().match(/\p{L}{5,}/gu) ?? []).filter((w) => !COMMON.has(w)));
const COMMON = new Set([
  "about",
  "which",
  "their",
  "there",
  "these",
  "those",
  "after",
  "before",
  "since",
  "between",
]);

/**
 * The figures the deck's answer (the thesis) states, as the facts state them: each token it names, and each figure it
 * types that a fact states with the same value and unit. A typed figure no fact states is no one's: it is left out.
 */
export function thesisFigures(thesis: string | null | undefined, facts: Facts): FactFigure[] {
  const text = (thesis ?? "").trim();
  if (!text) return [];
  const out = new Map<string, FactFigure>();
  for (const ref of text.match(REF) ?? []) {
    const f = facts.figures.get(ref);
    if (f) out.set(f.key, f);
  }
  for (const r of readFigures(text.replace(/\{[^{}]*\}/g, " "), { every: true })) {
    if (r.range || !Number.isFinite(r.value)) continue;
    for (const f of facts.figures.values())
      if (f.unit === r.unit && Math.abs(f.value - r.value) <= Math.max(r.tolerance, 1e-9))
        out.set(f.key, f);
  }
  return [...out.values()];
}

/**
 * A figure that rivals one the answer states: another fact of the same unit and period whose context says it counts
 * the same thing, with a different value no more than a quarter apart (21% beside 22% for 2024; 2.9 million beside 3.0
 * million). Null when none does. A flag only: the planner reads it and decides.
 */
export function rivalOf(
  f: FactFigure,
  stated: readonly FactFigure[]
): { rival: FactFigure; own: FactFigure } | null {
  if (stated.some((t) => t.key === f.key)) return null;
  for (const t of stated) {
    if (!t.period || t.period !== f.period || t.unit !== f.unit || !t.value) continue;
    const gap = Math.abs(f.value - t.value) / Math.abs(t.value);
    if (gap === 0 || gap > 0.25) continue;
    const words = contextWords(t.context);
    if (![...contextWords(f.context)].some((w) => words.has(w))) continue;
    return { rival: f, own: t };
  }
  return null;
}

/**
 * The plan's reply checked: one row per outline row, every ref a figure of its row's sources, every example a body
 * example. Rows are matched by their "row" number when the reply gives one, else by order. The problems are the
 * sentences the retry reads; an empty list means the plan passes.
 *
 * `accepted` (27 Nov): present only when every problem is a storyline one (a section or piece refused, a borrowed
 * example, a required section missing) of a deck type that shows its sections. It is the plan code may keep after the
 * retry: each refused row with its section and pieces from an example (storylineFallback), no row added for a missing
 * section; `flags` are what the log reads. A refused row no example can serve stays a hard problem.
 */
export function checkPlan(
  data: unknown,
  rows: readonly PlanInputRow[],
  facts: Facts,
  examples: readonly SlideExample[] = examplesFor(deckNow()),
  pictures: number = picturesAllowed(),
  /** The deck's answer (the thesis), when there is one: the figures the cover and the claims must agree with. */
  thesis: string | null = null,
  /**
   * fact-library: the deck's fact sheet, for a plan made from the approved outline. Each row's claim is its settled
   * title (never the reply's), and every ref is a row the sheet keeps.
   */
  sheet: FactSheet | null = null
): {
  plan: SimplePlan;
  problems: string[];
  accepted?: { plan: SimplePlan; flags: string[] };
  /**
   * 28 Nov: the problems that are soft flags (look-alike, rival figure; Wave 1: an unknown type or chart kind), each also
   * in `problems`.
   */
  soft?: string[];
} {
  const l = planLines();
  const deck = deckNow();
  const deckSections = deck ? sectionsOfDeck(deck) : [];
  const allowed = new Set(deck ? piecesOfDeck(deck).map((p) => p.id) : []);
  const problems: string[] = [];
  /** The problems a storyline rule found (each also in problems), where the plan could be kept without them. */
  const storyline: string[] = [];
  /** By row index: the parts a refused row falls back to. */
  const fallen = new Map<
    number,
    Pick<SimplePlanRow, "example" | "section" | "pieces" | "layout">
  >();
  /** Wave 1: by row index, rows whose type is the planner's or code's own, not their example's. */
  const ownType = new Set<number>();
  /** 28 Nov: the soft flags, each also in problems and storyline (planDeck keeps a first plan with only these). */
  const soft: string[] = [];
  const flag = (line: string) => {
    problems.push(line);
    storyline.push(line);
    soft.push(line);
  };
  const empty: SimplePlan = { v: 1, rows: [] };
  if (!data || typeof data !== "object" || !Array.isArray((data as { rows?: unknown }).rows))
    return { plan: empty, problems: [l.not_json] };
  const got = (data as { rows: unknown[] }).rows.filter(
    (r): r is Record<string, unknown> => !!r && typeof r === "object"
  );
  if (got.length !== rows.length)
    problems.push(fill(l.count, { got: String(got.length), want: String(rows.length) }));
  const numbered = got.every((r) => typeof r.row === "number");
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const out: SimplePlanRow[] = [];
  const index = sheet ? sheetIndex(sheet) : null;
  rows.forEach((row, i) => {
    const n = i + 1;
    const r = numbered ? got.find((x) => x.row === n) : got[i];
    if (!r) {
      problems.push(fill(l.no_row, { n: String(n) }));
      return;
    }
    const claim = sheet ? (row.settled ?? row.title) : str(r.claim);
    if (!claim) problems.push(fill(l.no_claim, { n: String(n) }));
    // The refs it names, and any its claim's tokens name: each a figure of its row's own sources.
    const listed = Array.isArray(r.refs) ? r.refs.map(str).filter(Boolean) : [];
    const listedRefs = new Set(listed.flatMap((x) => x.match(REF) ?? []));
    const refs = [...new Set([...listedRefs, ...(claim.match(REF) ?? [])])];
    for (const ref of refs) {
      const f = facts.figures.get(ref);
      if (!f || !row.sources.includes(f.sourceId))
        problems.push(
          fill(l.bad_ref, { n: String(n), ref, sources: row.sources.join(", ") || "none" })
        );
      // The sheet holds the planner's own refs; a figure the approved title states is the deck's (it wins its rivalry).
      else if (index && !index.rowOf.has(ref) && listedRefs.has(ref)) {
        // A rival the sheet dropped names the row it keeps: a soft flag (sent back once, the plan kept), since which
        // figures are rivals is read from their words (CTO, 10 Dec). A heading's figure is no row at all: a problem.
        const kept = index.dropped.get(ref);
        const keptRow = kept ? index.rowOf.get(kept) : undefined;
        if (kept && keptRow)
          flag(
            fill(l.sheet_rival, {
              n: String(n),
              ref,
              written: f.written,
              kept: keptRow.written,
              own: `{${kept}}`,
            })
          );
        else problems.push(fill(l.sheet_none, { n: String(n), ref }));
      }
    }
    const name = str(r.example);
    const ex = exampleNamed(name, examples);
    // A deck type that shows its sections checks the example against the row's piece (rowParts), and a piece no example
    // shows is planned with "none".
    const none = !!deck?.plan_sections && NO_EXAMPLE.test(name);
    if (!ex && !none) problems.push(fill(l.bad_example, { n: String(n), example: name }));
    else if (ex?.cover) problems.push(fill(l.cover_example_row, { n: String(n), example: name }));
    // A picture only where the Bench allows pictures (else the field is not read at all), and only on a row whose
    // example has the slot for one.
    const picture = pictures > 0 ? str(r.picture).slice(0, 300) : "";
    const slotted = examples.filter((e) => !e.cover && hasPictureSlot(e)).map((e) => e.name);
    if (picture && ex && !hasPictureSlot(ex))
      problems.push(
        fill(l.bad_picture, {
          n: String(n),
          example: ex.name,
          examples: slotted.join(", ") || "none",
        })
      );
    // Wave 1: the row's chart kind (one code draws, or none) and its type: code's for a long deck's own page, else the
    // planner's, else its example's; a row that has neither is a chart when it draws one, else code's plain type. An
    // unknown kind or type is a soft flag (review of #1381): sent back once, and the plan is kept whatever the retry
    // brings (the kind dropped, the type its fallback), never the deck lost. A long deck's own page reads neither.
    const charted = str(r.chart);
    const kind = NO_CHART.test(charted) ? null : idOf(charted);
    const chart = row.extra || !isSimpleslidesChart(kind) ? null : kind;
    if (kind && !chart && !row.extra)
      flag(
        fill(l.bad_chart, {
          n: String(n),
          chart: charted,
          charts: SIMPLESLIDES_CHART_KINDS.join(", "),
        })
      );
    const typed = str(r.type);
    const planned = PLANNED_TYPES.find((t) => t === idOf(typed));
    if (!row.extra && typed && !planned)
      flag(fill(l.bad_type, { n: String(n), type: typed, types: PLANNED_TYPES.join(", ") }));
    if (row.extra || planned) ownType.add(out.length);
    const type: SlideType = row.extra
      ? extraType(row.extra)
      : (planned ?? ex?.type ?? (chart ? "chart" : HAND_SLIDE_TYPE));
    const parts = rowParts(r, ex, n, out.length);
    out.push({
      job: str(r.job),
      claim,
      refs,
      example: ex?.name ?? (none ? "" : name),
      exhibit: str(r.exhibit),
      ...parts,
      ...(picture ? { picture } : {}),
      type,
      ...(chart ? { chart } : {}),
    });
  });
  // The sections the deck type requires at this length each serve a row (only where the planner names the sections).
  const missingOf = (planned: readonly SimplePlanRow[]): string[] => {
    if (!deck?.plan_sections || got.length !== rows.length) return [];
    const used = new Set(planned.map((o) => o.section).filter(Boolean));
    return requiredSections(deck, rows.length)
      .filter((ids) => !ids.some((id) => used.has(id)))
      .map((ids) => fill(l.missing_section, { n: String(rows.length), section: ids.join(" or ") }));
  };
  const missing = missingOf(out);
  problems.push(...missing);
  storyline.push(...missing);
  // 28 Nov (3.5.8): no three slides in a row look alike. A flag (kept after the retry), never a row changed by code.
  if (out.length === rows.length)
    for (let k = 2; k < out.length; k++) {
      const [a, b, c] = [out[k - 2]!, out[k - 1]!, out[k]!];
      const at = { from: String(k - 1), mid: String(k), to: String(k + 1) };
      const piece = a.pieces?.main;
      if (a.example && a.example === b.example && b.example === c.example)
        flag(fill(l.look_alike, { ...at, example: a.example }));
      else if (
        piece &&
        a.layout &&
        [b, c].every((o) => o.pieces?.main === piece && o.layout === a.layout)
      )
        flag(fill(l.look_alike_piece, { ...at, piece, layout: a.layout }));
      else continue;
      k += 2;
    }
  /**
   * G2: the row's section, pieces and layout. A deck type that shows the planner its sections is checked: the section
   * is one of its own, the piece one that section allows. Otherwise code takes them from the example the row adapts.
   */
  function rowParts(
    r: Record<string, unknown>,
    ex: SlideExample | null,
    n: number,
    at: number
  ): Pick<SimplePlanRow, "section" | "pieces" | "layout"> {
    const asked = (SLIDE_LAYOUTS as readonly string[]).includes(str(r.layout))
      ? str(r.layout)
      : undefined;
    const layout = asked ?? ex?.layout;
    if (deck?.plan_sections) {
      const sid = str(r.section);
      const s = deckSections.find((x) => x.id === sid);
      const main = str(r.piece);
      // The row's storyline problems: problems as ever; kept apart so a plan failing only on them can still be kept.
      const refused: string[] = [];
      if (!s) refused.push(fill(l.bad_section, { n: String(n), section: sid || "none" }));
      else if (!s.pieces.includes(main) || !allowed.has(main))
        refused.push(fill(l.bad_piece, { n: String(n), piece: main || "none", section: sid }));
      // The example the row adapts shows the row's piece: the writer reads it, so a borrowed one draws another piece
      // (18 Nov demo: a table drawn from the scorecard example, a statement from the dark turn's stat rows).
      if (s && main && ex && !ex.cover && ex.pieces?.main !== main) {
        const own = examplesOfPiece(main, examples);
        refused.push(
          own.length
            ? fill(l.bad_piece_example, {
                n: String(n),
                example: ex.name,
                shown: ex.pieces?.main ?? "none",
                piece: main,
                examples: own.map((e) => e.name).join(", "),
              })
            : fill(l.no_piece_example, { n: String(n), piece: main, example: ex.name })
        );
      }
      if (refused.length) {
        problems.push(...refused);
        const fb = storylineFallback(s, main, ex, asked);
        if (fb) {
          storyline.push(...refused);
          fallen.set(at, fb);
        }
      }
      const companions = ex?.pieces?.main === main ? ex.pieces.companions : [];
      return {
        ...(sid ? { section: sid } : {}),
        ...(main ? { pieces: { main, companions } } : {}),
        ...(layout ? { layout } : {}),
      };
    }
    const main = ex?.pieces?.main;
    const section = ex ? exampleSection(ex, deckSections) : undefined;
    return {
      ...(section ? { section } : {}),
      ...(main ? { pieces: { main, companions: ex!.pieces!.companions } } : {}),
      ...(layout ? { layout } : {}),
    };
  }
  /**
   * 27 Nov: what a row whose section or piece was refused is kept as, when the plan fails only on the storyline (after
   * the retry). Its section and pieces come from an example, as code does for a deck type that does not show its
   * sections: an example of the row's own piece when only the example was borrowed; else the row's example with its own
   * piece (in the row's section when that section allows the piece, else in the example's own section); else, with no
   * example, the first example of a piece the row's section allows. null: no example can serve it (a hard problem).
   */
  function storylineFallback(
    s: ReturnType<typeof sectionsOfDeck>[number] | undefined,
    main: string,
    ex: SlideExample | null,
    asked: string | undefined
  ): Pick<SimplePlanRow, "example" | "section" | "pieces" | "layout"> | null {
    /** An example's main piece, when the deck type offers it. */
    const pieceOf = (e: SlideExample): string | null =>
      !e.cover && e.pieces?.main && allowed.has(e.pieces.main) ? e.pieces.main : null;
    const take = (e: SlideExample, section: string | undefined) => {
      const layout = asked ?? e.layout;
      return {
        example: e.name,
        ...(section ? { section } : {}),
        pieces: { main: pieceOf(e)!, companions: e.pieces?.companions ?? [] },
        ...(layout ? { layout } : {}),
      };
    };
    const own =
      s && s.pieces.includes(main) && allowed.has(main) ? examplesOfPiece(main, examples) : [];
    if (s && own[0]) return take(own[0], s.id);
    const shown = ex ? pieceOf(ex) : null;
    if (ex && shown)
      return take(ex, s?.pieces.includes(shown) ? s.id : exampleSection(ex, deckSections));
    const alt = s && examples.find((e) => !!pieceOf(e) && s.pieces.includes(pieceOf(e)!));
    return s && alt ? take(alt, s.id) : null;
  }
  const cover = str((data as { cover?: unknown }).cover);
  const coverPicture =
    pictures > 0 ? str((data as { cover_picture?: unknown }).cover_picture).slice(0, 300) : "";
  const asked = out.filter((o) => o.picture).length + (coverPicture ? 1 : 0);
  if (asked > pictures)
    problems.push(fill(l.too_many_pictures, { got: String(asked), max: String(pictures) }));
  // 28 Nov (3.5.10): one figure everywhere. A claim or the cover showing another source's value for a quantity the
  // deck's answer states is said back once; a flag (kept after the retry), never a figure changed by code.
  const stated = thesisFigures(thesis, facts);
  if (stated.length) {
    const said = (r: { rival: FactFigure; own: FactFigure }) => ({
      ref: r.rival.key,
      written: r.rival.written,
      said: r.own.written,
      period: r.own.period ?? "",
      own: `{${r.own.key}}`,
    });
    const rivalsIn = (text: string) =>
      [...new Set(text.match(REF) ?? [])]
        .map((ref) => facts.figures.get(ref))
        .flatMap((f) => (f ? [rivalOf(f, stated)] : []))
        .filter((r): r is NonNullable<typeof r> => r !== null);
    for (const r of rivalsIn(cover)) flag(fill(l.rival_cover, said(r)));
    // A row whose title the analyst wrote keeps their words (own_row): it is never asked to take another figure here.
    // From the approved outline (a sheet) every claim is code's: the writer's save check holds its figures.
    if (out.length === rows.length && !sheet)
      out.forEach((o, i) => {
        if (rows[i]?.own) return;
        for (const r of rivalsIn(o.claim))
          flag(fill(l.rival_claim, { n: String(i + 1), ...said(r) }));
      });
  }
  const plan: SimplePlan = {
    v: 1,
    rows: out,
    ...(cover ? { cover } : {}),
    ...(coverPicture ? { coverPicture } : {}),
  };
  const softOf = soft.length ? { soft } : {};
  if (!problems.length || problems.length !== storyline.length)
    return { plan, problems, ...softOf };
  // Every problem is a storyline one: the plan as code may keep it, each refused row fallen back to its example (a
  // picture only where the new example has the slot for one).
  const kept = out.map((o, i) => {
    const fb = fallen.get(i);
    if (!fb) return o;
    const { picture, section: _s, pieces: _p, layout: _l, ...base } = o;
    const ex = exampleNamed(fb.example, examples);
    // Wave 1: a type taken from the refused example follows the fallback's.
    const type = !ownType.has(i) && ex?.type ? { type: ex.type } : {};
    return {
      ...base,
      ...fb,
      ...type,
      ...(picture && ex && hasPictureSlot(ex) ? { picture } : {}),
    };
  });
  const after = missingOf(kept).filter((p) => !missing.includes(p));
  return {
    plan,
    problems,
    accepted: { plan: { ...plan, rows: kept }, flags: [...problems, ...after] },
    ...softOf,
  };
}

/**
 * The plan: one call, checked; one retry with the failures; then refused (PlanRefused). A stop or a failed host throws
 * as it is (the job fails as any failed call does); the cost or time limit before any page is written refuses too.
 */
export async function planDeck(
  tally: Tally,
  m: {
    facts: Facts;
    reader: string | null;
    thesis: string | null;
    /** 28 Nov: the thesis is the analyst's own. */
    thesisOwn?: boolean;
    rows: readonly PlanInputRow[];
    model: ModelKey;
    /** Where a storyline flag is logged (the job's log). */
    log?: PlanLog;
    /** fact-library: Make's plan from the approved outline, reading the deck's fact sheet (planMessages). */
    sheet?: FactSheet;
  }
): Promise<SimplePlan> {
  const examples = examplesFor(deckNow());
  if (!examples.some((e) => !e.cover)) throw new PlanRefused(["no example slides"]);
  const asked = planMessages(
    m.facts,
    m.reader,
    m.thesis,
    m.rows,
    examples,
    picturesAllowed(),
    !!m.thesisOwn,
    m.sheet ?? null
  );
  const opts = { model: m.model, effort: planEffort() };
  let last: string[] = [];
  let text = "";
  /**
   * 29 Nov (review of #1359): a first plan that fails only on the soft flags (look-alike, rival figure; Wave 1: an
   * unknown type or chart kind) is the plan the deck keeps whenever the retry is worse (a hard problem, an unreadable
   * reply, a limit or a failed call): a soft flag never refuses a deck that would have been made without it. Only a
   * Stop still stops.
   */
  let first: SimplePlan | null = null;
  const keepFirst = (why: unknown) => {
    m.log?.warn({ problems: last, retry: why }, "simpleslides.plan.soft_flag_kept_first");
    return first!;
  };
  for (let round = 0; round < 2; round++) {
    const msgs: Msg[] = round
      ? [
          ...asked,
          { role: "assistant", content: text || "{}" },
          { role: "user", content: `${planLines().fix}\n- ${last.join("\n- ")}` },
        ]
      : asked;
    let data: unknown;
    try {
      const r = await tally.ask(msgs, planTokens(), opts);
      data = r.data;
      text = r.text;
    } catch (err) {
      const stopped =
        err instanceof Error && (err.message === "stopped" || err.name === "AbortError");
      if (first && !stopped) return keepFirst(err instanceof Error ? err.message : String(err));
      if (err instanceof JSONReplyError) {
        last = [planLines().not_json];
        text = "";
        continue;
      }
      if (err instanceof LimitStop) throw new PlanRefused([err.message]);
      throw err;
    }
    const checked = checkPlan(
      data,
      m.rows,
      m.facts,
      examples,
      picturesAllowed(),
      m.thesis,
      m.sheet ?? null
    );
    if (!checked.problems.length) return checked.plan;
    const softOnly = checked.problems.every((p) => checked.soft?.includes(p));
    if (!round && softOnly) first = checked.plan;
    if (round && first && !softOnly) return keepFirst(checked.problems);
    // 27 Nov: after the retry, a plan that fails only on the storyline is kept and flagged, never the deck lost.
    if (round && checked.accepted) {
      m.log?.warn({ problems: checked.accepted.flags }, "simpleslides.plan.storyline_flag");
      return checked.accepted.plan;
    }
    last = checked.problems;
  }
  throw new PlanRefused(last);
}
