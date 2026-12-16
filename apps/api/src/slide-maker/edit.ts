/**
 * Changing a deck the slide maker made (decks S4; moved out of make.ts): slides changed, added and removed in one go.
 *
 *   change   the named slide is filled again with the analyst's change, starting from its words as the file holds them;
 *            when the change names what its new words are made from, those facts (narrowed to the ask) join the slide's.
 *   add      a new slide after the one named: one new plan row (its headline is Moe's line for it, else the analyst's
 *            ask), its facts narrowed to the ask (factsDigest), filled like any slide.
 *   remove   the slide's plan row goes.
 *
 * Every filled slide is checked alone and then against the whole set; a change the facts can't support is declined with
 * its reason, and the deck stays as it was there. An add is a slide of the deck like a new deck's (CEO, 19 Oct: never
 * drop a slide): what still fails after its fix rounds, or a fill that declines it, goes through the same salvage a new
 * deck's slide does (salvage.ts salvageSlide), so the failing figure goes with its sentence and the slide stays. Only an
 * add with nothing at all that can stand (no sentence of its own material) is declined, its reason naming the ask. A new title is laid out on every page with no model
 * call. The caller (document-agents/deck-edit.ts) puts only these pages into the file as it is now (splice.ts), so the
 * slides not named keep their bytes, hand edits and all.
 */
import { readFigures, type ReadFigure } from "@simplesurface/shared/figures";
import {
  checkSlide,
  consistencyFailures,
  printedLines,
  refsIn,
  type SlideResult,
} from "./checks.js";
import { fixRatioWords, plainLine, verifyFacts, type KeptNote, type KeptWords } from "./claims.js";
import { mendSlide, stripInternalRefs } from "./mend.js";
import { exhibitOf } from "./measures.js";
import { removeLabelled, salvageSlide, type Rechecked } from "./salvage.js";
import { factsDigest, readFacts, type FactItem, type Facts, type FactsInput } from "./facts.js";
import { fillMessages, repairMessages } from "./prompts.js";
import { designKit, type DesignKit } from "./skills.js";
import { lookOf } from "./theme.js";
import { defineNumber, defineTable, defineText, fill } from "../moe-content/store.js";
import type { Msg } from "../moe-next/llm.js";
import {
  buildFile,
  fillTokens,
  firstPage,
  LimitStop,
  look,
  maxRounds,
  notLookedAt,
  plannedSlide,
  preview,
  settleTypedFigures,
  Tally,
  throwIfStopped,
  tidy,
  visualFailure,
  type Looked,
} from "./make.js";
import { designCheckOf, notRun, rankFindings } from "./design-check.js";
import type { DesignCheck, MakeResult, MakerDeps, PlanSlide, SlidePlan } from "./types.js";

/** "The sources give 11 million, not 15 million, so slide 5 wasn't changed." */
export const declined = (why: string, page: number) => {
  const w = why.trim().replace(/[.;:]+$/, "");
  return `${w.charAt(0).toUpperCase()}${w.slice(1)}, so slide ${page} wasn't changed.`;
};

/** "…, so the slide after 4 wasn't added." */
const notAdded = (why: string, after: number) => {
  const w = why.trim().replace(/[.;:]+$/, "");
  return `${w.charAt(0).toUpperCase()}${w.slice(1)}, so the slide after ${after} wasn't added.`;
};

/** A change that can't be made, in plain words for the card: one reason a sentence (`reasons`), joined as its message. */
export class SlideEditError extends Error {
  readonly reasons: string[];
  /** A slide was not made because the change reached its cost or time limit: a retry may make it. */
  readonly limited: boolean;
  constructor(reasons: string | readonly string[], opts: { limited?: boolean } = {}) {
    const list = (typeof reasons === "string" ? [reasons] : [...reasons]).filter((r) => r.trim());
    super(list.join(" "));
    this.reasons = list;
    this.limited = !!opts.limited;
  }
}

/**
 * The slide's text as the file holds it now, given to the fill as its starting point (Bench content: how the change is
 * framed is Moe's wording). The analyst may have rewritten it by hand since Moe made it: the change asked is made in
 * full, and the rest of their words stay (the ask beats the keep, CEO 4 Nov).
 */
const fromFile = defineText(
  "prompt:slides.EDIT_FROM_FILE",
  "The slide as it reads in the file now (the analyst may have changed its words by hand since). Start from this wording: make the change asked in full, even where it rewrites words the analyst typed, and keep the rest as it reads.\n{{text}}"
);

/** A new slide's fill: what it is for (Bench content; the ask is the analyst's words). */
const newSlide = defineText(
  "prompt:slides.EDIT_NEW_SLIDE",
  "This is a NEW slide the analyst asked to add to the deck: {{ask}}. Write it from the facts below only; if they don't carry it, return the decline."
);

/**
 * A changed slide's fill and fix lines (Bench content, walk 5 Nov):
 *   typed          the sentences the analyst typed on the slide themselves (code reads them against what Moe drew).
 *   asked_figure   a figure the change names that the slide came back without: fed back once in the fix round.
 *   repair         how a changed slide's fix round closes: the same choice the fill has, make it or decline. Code never
 *                  drops a point asked for quietly: a slide that passes every check and shows part of what was asked
 *                  lands in part, and the card names what was left out (addLines.partial); one that shows none of it
 *                  is declined.
 */
const editLines = defineTable("prompt:slides.EDIT_LINES", {
  typed:
    "The analyst typed these sentences on the slide themselves: keep each, word for word, unless the change asks to change it.\n{{typed}}",
  asked_figure: "The change asks for {{figure}}; show it from its fact, or say it can't be shown.",
  repair:
    'Fix only what failed: keep the skeleton and from, and the analyst\'s own sentences unless the change asks to change them; shorten or reword; choose other refs, or another block that fits the same facts. A worked-out figure code refused cannot be forced: use a figure the facts state. If the facts can\'t carry the change asked, change nothing and return {"decline":"…"} instead, as the first reply allowed. Return the whole corrected slide as JSON only.',
});

/** The card's words for a change whose figures never landed on the slide; "…, so slide 2 wasn't changed." follows. */
const figureNotShown = defineText(
  "copy:slides.EDIT_FIGURE_NOT_SHOWN",
  "the change asks for {{figures}}, which Moe couldn't show from a source"
);

/**
 * The card's words for a change whose new words didn't hold with their sources (walk 5 Nov, Check B): what was asked,
 * as the card says it, then why; "…, so slide 2 wasn't changed." follows.
 */
const changeNotHeld = defineText(
  "copy:slides.EDIT_NOT_HELD",
  "Moe couldn't make the change “{{change}}” with every figure on its source ({{why}})"
);

/** A slide not changed because the change reached its cost or time limit before it held (walk 10 Nov). */
export const limitDeclined = (why: "cost" | "time", page: number): string =>
  declined(addLines()[why], page);

/** The most characters of the change the card's decline line repeats (a longer one is cut with "…"). */
const ASK_CHARS = 160;

/** The analyst's ask as a card line repeats it: one line, cut to ASK_CHARS with "…". */
const askWords = (change: string) => {
  const ask = change.replace(/\s+/g, " ").trim();
  return ask.length > ASK_CHARS ? `${ask.slice(0, ASK_CHARS - 1).trimEnd()}…` : ask;
};

/**
 * An added slide's card words (one rule with a new deck's slides, CEO 19 Oct):
 *   nothing   the add declined because nothing of its own material can stand on a slide; "…, so the slide after 4
 *             wasn't added." follows.
 *   as_text   the add landed as its material's own sentences (salvage.ts fallbackSlide): what it was asked for could
 *             not be written with every figure on its source.
 *   cost/time a slide (added or changed) whose fill reached the change's cost or time limit before it held (walk 10
 *             Nov: a change stops softly, as a new deck does); "…, so slide 2 wasn't changed." follows.
 */
const addLines = defineTable("copy:slides.EDIT_ADD_LINES", {
  partial: "Slide {{slide}} left out part of the change: {{why}}.",
  cost: "the change reached its cost limit before this slide held",
  time: "the change ran out of time before this slide held",
  nothing: "Moe has nothing with a source behind it that shows “{{ask}}”",
  as_text:
    "The slide added after {{after}} shows its sources' own sentences: Moe couldn't write “{{ask}}” with every figure on its source.",
});

/**
 * A figure a changed slide already showed that its check would fail now (walk 5 Nov, Check B): the change landed all
 * the same, and the card names the figure once, plainly, saying only what the check found (the year or label the slide
 * gives that no reading of its source matched; the source's own words against a reading of it).
 */
const keptFigure = defineTable("copy:slides.KEPT_FIGURE", {
  period: "Slide {{slide}} gives {{figure}} for {{shown}}, a year not matched to its source.",
  label: "Slide {{slide}}'s label for {{figure}} wasn't matched to its source.",
  rejected: "Slide {{slide}}'s {{figure}}: {{why}}.",
});

/**
 * The card's line for a figure the slide already showed that its check would fail now; none for one drawn from outside
 * the slide's own material (its Sources line names its source all the same: it is built from the figures shown).
 */
function keptLine(page: number, figure: string, note: KeptNote): string | null {
  const w = keptFigure();
  const at = { slide: String(page), figure };
  if (note.of === "period") return fill(w.period, { ...at, shown: note.shown });
  if (note.of === "rejected") return fill(w.rejected, { ...at, why: note.why });
  return note.of === "label" ? fill(w.label, at) : null;
}

/** A year or period label as a table writes it ("2030", "FY2030E"): never a figure the change asks for. */
const PERIOD = /^(?:FY\s?)?(?:19|20)\d{2}[EFPA]?$/i;

/** The figures a text names that are worth a source: read by the shared reader, years and period labels left out. */
const figuresNamed = (text: string): ReadFigure[] =>
  readFigures(text).filter(
    (f) => !(f.unit === null && f.scale === 1 && PERIOD.test(f.raw.replace(/^[^\dF]+/i, "")))
  );

const isPercent = (f: ReadFigure) => f.unit === "%";

/**
 * The same figure, as two texts write it: the same kind (a per cent or not) and the same value within the rounding either
 * shows, scaled ("USD 23.28 billion" and "23,280 million") or as written before its scale ("23.28" and "$23.28bn").
 */
function sameFigure(a: ReadFigure, b: ReadFigure): boolean {
  if (isPercent(a) !== isPercent(b)) return false;
  if (Math.abs(a.value - b.value) <= Math.max(a.tolerance, b.tolerance)) return true;
  return (
    Math.abs(a.shown - b.shown) <= Math.max(a.tolerance / a.scale, b.tolerance / b.scale) + 1e-12
  );
}

/**
 * The figures a change names that the slide does not already show (walk 5 Nov): each must be on the slide it comes back
 * as. "Replace 11 million with 15 million" asks for 15 million only; "remove the 11 million" asks for none.
 */
function askedFigures(change: string, current: readonly string[]): ReadFigure[] {
  const shown = figuresNamed(current.join("\n"));
  const out: ReadFigure[] = [];
  for (const f of figuresNamed(change))
    if (!shown.some((s) => sameFigure(f, s)) && !out.some((o) => sameFigure(f, o))) out.push(f);
  return out;
}

/** The asked figures a slide does not show: what it prints, and every figure its refs stand for (a chart's too). */
function notShown(
  wants: readonly ReadFigure[],
  raw: unknown,
  check: SlideResult["check"],
  facts: Facts
): ReadFigure[] {
  if (!wants.length) return [];
  const text = [
    ...(check?.layout ? printedLines(check.layout) : []),
    ...refsIn(raw).flatMap((r) => facts.figures.get(r)?.written ?? []),
  ].join("\n");
  const shown = readFigures(text, { every: true });
  return wants.filter((w) => !shown.some((s) => sameFigure(w, s)));
}

/** The block types a slide's JSON draws. */
export const blockTypesOf = (slide: unknown): string[] => {
  const blocks = (slide as { blocks?: unknown } | null)?.blocks;
  return Array.isArray(blocks)
    ? blocks.flatMap((b) =>
        b && typeof b === "object" && typeof (b as { type?: unknown }).type === "string"
          ? [(b as { type: string }).type]
          : []
      )
    : [];
};

/** A slide that shows a chart or a table (measures.ts exhibitOf). */
const keepsExhibit = (slide: unknown) => {
  const kind = exhibitOf(blockTypesOf(slide));
  return kind === "chart" || kind === "table";
};

/** "a", "a and b", "a, b and c" */
const listed = (xs: readonly string[]) =>
  xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

/** Characters of facts a new slide's fill, or a change to a slide's words alone, reads (narrowed to its ask). */
export const addDigestChars = defineNumber("setting:slides.add_digest_chars", 12_000);

/** One named change, placed: the plan's slide it is on, and the page the analyst named it by. */
export type PlacedChange = {
  /** The plan's slide (0 is the first after the cover). */
  row: number;
  /** The page as the analyst sees it in the file now (1 is the cover), for the words. */
  page: number;
  change: string;
  /** The slide's paragraphs as the file holds them now, when the file was read. */
  current?: string[];
  /** The sentences on it the analyst typed themselves (not in what Moe drew there): the fill keeps them unless asked. */
  typed?: string[];
  /**
   * The facts' sources the change names for its new words (4 Nov: "with the figures from your answer"), beside the
   * facts the slide was made from. Absent: the slide's own facts only, as before.
   */
  sources?: string[];
};

/** A new slide, placed: after which plan row (-1: first after the cover), and the page it follows in the file now. */
export type PlacedAdd = {
  afterRow: number;
  after: number;
  /** What the analyst asked the slide to show, in their words. */
  ask: string;
  /** Moe's line for the new slide's point, when it wrote one: its headline. */
  headline?: string;
  /**
   * The facts' sources the new slide is made from (C3b: what its change names, as an outline row's sources), and no
   * others. Absent (a change from before): its facts are the deck's, narrowed to the ask.
   */
  sources?: string[];
};

type EditResult = MakeResult & {
  /** The changes made: their plan slide now and the page they were named by. */
  changed: { row: number; page: number }[];
  /**
   * The slides added: their plan slide now and the page they follow in the file as it was, and the card's line for one
   * that landed as its material's own sentences.
   */
  added: { row: number; after: number; note?: string }[];
  /** The plan slides removed (their rows in the plan as it was). */
  removed: number[];
  /** Each plan slide's row in the plan as it was, by its row now; null for a slide added. */
  rows: (number | null)[];
  /** The changes not made, with why, in plain words. */
  declined: { page: number; why: string }[];
  /** Each changed slide's lines for figures it already showed that their check would fail now, by its page. */
  notes: { page: number; lines: string[] }[];
};

type Target = {
  /** Words for the card. */
  page: number;
  change: string;
  current?: string[];
  typed?: string[];
  add?: PlacedAdd;
};

/**
 * A slide filled: its JSON, the call that made it (a visual fix continues it), the figures its change asks for, and what
 * the slide already said (its checks leave that as it was).
 */
type Filled = {
  raw: unknown;
  asked: Msg[];
  reply: string;
  wants: ReadFigure[];
  kept?: KeptWords;
  /** The card's lines for figures the slide already showed that their check would fail now (keptLine). */
  notes: string[];
  /** An added slide's card line, when it landed as its material's own sentences (addLines.as_text). */
  addNote?: string;
};

/**
 * What a changed slide already said, as the file holds it (walk 5 Nov, Check B), figure by figure: for each ref whose
 * figure its words already show, the clause that figure sat in. A figure Moe wrote there before (a fallback slide's
 * sentences are never checked) or the analyst typed, left as its own clause gave it, never decides whether the change
 * lands; every figure the change adds, or gives another period or label, is checked in full.
 */
function keptOf(
  current: readonly string[] | undefined,
  facts: Facts,
  held: Map<string, KeptNote>
): KeptWords | undefined {
  // Each figure the slide shows now, with its own clause: the words from the figure before it to the figure after it,
  // never past its sentence (a period or label belongs to the figure it stands beside, not to the slide).
  const shown = (current ?? []).flatMap((para) => {
    const figs = figuresNamed(para);
    return figs.map((f, i) => {
      const lead = para.slice(i > 0 ? figs[i - 1]!.end : 0, f.start);
      const sentence = lead.search(/[.!?]\s+[^.!?]*$/);
      const after = para.slice(f.end, i + 1 < figs.length ? figs[i + 1]!.start : undefined);
      const stop = after.search(/[.!?](\s|$)/);
      return {
        f,
        clause: `${sentence < 0 ? lead : lead.slice(sentence + 1)}${f.raw}${stop < 0 ? after : after.slice(0, stop)}`,
      };
    });
  });
  if (!shown.length) return undefined;
  const clauses = new Map<string, string[]>();
  return {
    clausesOf: (ref) => {
      if (!clauses.has(ref)) {
        const f = facts.figures.get(ref);
        const read = f ? figuresNamed(f.written) : [];
        clauses.set(
          ref,
          shown.filter((s) => read.some((x) => sameFigure(x, s.f))).map((s) => s.clause)
        );
      }
      return clauses.get(ref)!;
    },
    // The first thing its check says of each figure that the card can name, as the slide reads now.
    held: (ref, note) => {
      if (!held.has(ref) || held.get(ref)!.of === "source") held.set(ref, note);
    },
  };
}

/** One slide filled (again) with its change, fix rounds included; its new slide, or why not. */
async function refill(
  plan: SlidePlan,
  at: number,
  t: Target,
  facts: Facts,
  kit: DesignKit,
  tally: Tally
): Promise<Filled | { why: string }> {
  const s = plan.slides[at]!;
  const page = at + firstPage(plan);
  const no = (why: string) =>
    t.add ? notAdded(plainLine(why, facts), t.add.after) : declined(plainLine(why, facts), t.page);
  const lines = editLines();
  const text = [
    t.current?.length ? `\n\n${fill(fromFile(), { text: t.current.join("\n") })}` : "",
    t.typed?.length ? `\n\n${fill(lines.typed, { typed: t.typed.join("\n") })}` : "",
  ].join("");
  // A change lands or is declined (walk 5 Nov): every figure it names that the slide does not show yet must be on it.
  const wants = t.add ? [] : askedFigures(t.change, t.current ?? []);
  const held = new Map<string, KeptNote>();
  const kept = t.add ? undefined : keptOf(t.current, facts, held);
  let asked = fillMessages(facts, kit, {
    reader: plan.reader,
    slide: s.planned,
    index: at,
    total: plan.slides.length,
    others: plan.slides
      .map((x, i) => (i === at ? "" : `${i + 1}. ${x.planned.headline}`))
      .filter(Boolean),
    items: facts.items.filter((it) => s.planned.from.includes(it.id)),
    edit: t.add ? fill(newSlide(), { ask: t.change }) : `${t.change}${text}`,
  });
  const place = { section: s.section, page, summary: s.summary, ...(kept ? { kept } : {}) };
  /**
   * A slide as this fill's checks read it, each round and each salvage step alike: its own checks (a figure the model
   * typed that the slide's facts state becomes that fact's ref, then code's mends, as in a new deck's build), and the
   * set as it stands (the slides already written; a new slide not yet written is not in it).
   */
  const checked = (given: unknown) => {
    let raw = given;
    let res = checkSlide(raw, facts, place);
    const typed = settleTypedFigures(raw, facts, res, place);
    if (typed) {
      raw = typed.raw;
      res = typed.result;
    }
    const mended = res.ok ? null : mendSlide(raw, facts, place);
    // A changed slide never loses its chart or table to code's mend (tester 10 Nov, job 597dc96c: a ranking written with
    // `groups` instead of `items` was mended into tiles with none, then into points, and slides 2 and 7 lost their
    // exhibits with no record). Its failure goes to the fix round instead, and the change is declined if it still fails.
    // Only a slide that showed a chart or table before: a text slide given one by the model alone may lose it, as before.
    if (
      mended &&
      !t.add &&
      keepsExhibit(s.slide) &&
      keepsExhibit(raw) &&
      !keepsExhibit(mended.slide)
    )
      tally.note(`slide ${page}: a mend that drew the chart or table as text was not taken`);
    else if (mended) {
      raw = mended.slide;
      res = checkSlide(raw, facts, place);
    }
    const set = consistencyFailures(
      plan.slides
        .map((x, index) => ({ index, raw: index === at ? raw : x.slide, summary: x.summary }))
        .filter((x) => x.raw !== null),
      facts
    );
    return { raw, res, set: set.get(at) ?? [] };
  };
  let failures: string[] = ["no slide came back"];
  /** The slide's own failures (not the set's), as last checked. */
  let own: readonly string[] = failures;
  let raw: unknown = null;
  let reply = "";
  let missing: ReadFigure[] = [];
  let toldOnce = false;
  let check: SlideResult["check"] = null;
  /**
   * The last draft that passed every check and showed part of what was asked (tester 10 Nov, job 597dc96c): a fix round
   * that then declines, or fails a check, never costs it; the change lands in part from it.
   */
  let best: {
    raw: unknown;
    missing: ReadFigure[];
    check: SlideResult["check"];
    asked: Msg[];
    reply: string;
    held: [string, KeptNote][];
  } | null = null;
  const fromBest = () => {
    if (!best) return false;
    ({ raw, missing, check, asked, reply } = best);
    held.clear();
    for (const [ref, note] of best.held) held.set(ref, note);
    failures = [];
    return true;
  };
  for (let round = 0; round <= maxRounds() && failures.length; round++) {
    if (round > 0) asked = repairMessages(asked, reply, failures, lines.repair);
    held.clear();
    const r = await tally.ask(asked, fillTokens());
    reply = r.text;
    const decline = (r.data as { decline?: unknown } | null)?.decline;
    if (typeof decline === "string" && decline.trim()) {
      if (!t.add) {
        if (fromBest()) break;
        return { why: no(decline) };
      }
      // An added slide is a slide of the deck like any other (never drop a slide): its fill's decline is kept for the
      // record, and the slide as it last stood (none, on the first round) goes to the salvage below.
      tally.note(`add after ${t.add.after}: the fill declined (${decline.trim().slice(0, 200)})`);
      break;
    }
    raw = stripInternalRefs(tidy(r.data)).slide;
    const ratio = fixRatioWords(raw, facts);
    if (ratio.did.length) raw = ratio.slide;
    const now = checked(raw);
    raw = now.raw;
    own = now.res.failures;
    failures = [...now.res.failures, ...now.set];
    check = now.res.check;
    // A slide that passes every check but leaves out a figure the change asks for is fed back once; still without it,
    // the change is declined and the slide keeps its bytes (never "changed" without what was asked).
    missing = failures.length ? [] : notShown(wants, raw, now.res.check, facts);
    if (!t.add && missing.length && wants.length > missing.length)
      best = { raw, missing, check, asked, reply, held: [...held] };
    if (missing.length) {
      if (toldOnce) break;
      toldOnce = true;
      failures = missing.map((f) => fill(lines.asked_figure, { figure: f.raw }));
    }
  }
  // The last round failed a check after a draft that landed in part: that draft stands.
  if (failures.length && !missing.length && !t.add) fromBest();
  // A change declined names what was asked (walk 5 Nov, Check B): the figures it asks for that never landed, else the
  // change as the card says it, with the check that still stood.
  const short = missing.length
    ? missing
    : failures.length
      ? notShown(wants, raw, check, facts)
      : [];
  // Part of what was asked landed and the slide passes every check (`missing` is only ever set on such a slide): the
  // part made is kept and the card names what was left out (tester 10 Nov, job 597dc96c: one figure without a source
  // voided a whole slide's change). Nothing asked landed: declined, as before.
  const partial =
    !t.add && missing.length && wants.length > missing.length
      ? fill(addLines().partial, {
          slide: String(t.page),
          why: fill(figureNotShown(), { figures: listed(missing.map((f) => f.raw)) }),
        })
      : null;
  if (short.length && !partial)
    return { why: no(fill(figureNotShown(), { figures: listed(short.map((f) => f.raw)) })) };
  // What was fed back for the figures left out is not a check that failed.
  if (partial) failures = [];
  if (failures.length && !t.add) {
    return {
      why: declined(
        fill(changeNotHeld(), {
          change: askWords(t.change),
          why: plainLine(failures[0]!, facts)
            .replace(/[.;:]+$/, "")
            .replace(/^The\b/, "the"),
        }),
        t.page
      ),
    };
  }
  // An add that still fails, or whose fill declined it, is salvaged as a new deck's slide is (salvage.ts salvageSlide):
  // the failing figure with its sentence, then the chart, then a figure another slide gives otherwise (the deck's own
  // slide keeps it, the new one gives way), and last its headline over its own material's sentences. Declined only
  // when nothing of it can stand.
  let asText = false;
  if (t.add && failures.length) {
    const sources = t.add.sources;
    const items: FactItem[] = sources
      ? facts.items.filter((i) => sources.includes(i.sourceId))
      : facts.items.filter((i) => s.planned.from.includes(i.id));
    let set: readonly string[] = [];
    const recheck = (given: unknown): Rechecked => {
      const now = checked(given);
      check = now.res.check;
      set = now.set;
      return { raw: now.raw, failures: now.res.failures, drawn: !!now.res.check?.layout };
    };
    if (raw !== null) recheck(raw);
    const out = salvageSlide({ raw, failures: own, drawn: !!check?.layout }, facts, {
      planned: s.planned,
      items,
      check: recheck,
      between: (now) => {
        let left = now;
        for (const label of labelsAtOdds(set)) {
          const cut = removeLabelled(left.raw, label);
          if (cut) left = recheck(cut);
        }
        return left;
      },
      onStep: (st) => {
        if (st.element === "slide") asText = true;
      },
    });
    // Nothing stands: the text block took no sentence of the material, or still can't be drawn.
    const took = (out.raw as { from?: unknown } | null)?.from;
    if (out.failures.length || !out.drawn || (asText && !(Array.isArray(took) && took.length)))
      return { why: notAdded(fill(addLines().nothing, { ask: askWords(t.change) }), t.add.after) };
    raw = out.raw;
    failures = [];
  }
  if (failures.length) return { why: no(failures[0]!) };
  // What the checks would say of a figure the slide already showed, still on it: named on the card, once each.
  const on = new Set(refsIn(raw));
  const notes = [
    ...(partial ? [partial] : []),
    ...[...held]
      .filter(([ref]) => on.has(ref))
      .flatMap(
        ([ref, note]) => keptLine(t.page, facts.figures.get(ref)?.written ?? ref, note) ?? []
      ),
  ];
  return {
    raw,
    asked,
    reply,
    // A visual fix must keep what landed; what was left out is already said.
    wants: partial ? wants.filter((x) => !missing.includes(x)) : wants,
    ...(kept ? { kept } : {}),
    notes,
    ...(asText && t.add
      ? {
          addNote: fill(addLines().as_text, {
            after: String(t.add.after),
            ask: askWords(t.change),
          }),
        }
      : {}),
  };
}

/** The labels of the figures a slide gives otherwise than another slide does (checks.ts consistencyFailures). */
const labelsAtOdds = (failures: readonly string[]): string[] => [
  ...new Set(
    failures.flatMap((f) => {
      const m = /^"(.+)" is .* here but .* on slide \d+:/.exec(f);
      return m ? [m[1]!] : [];
    })
  ),
];

/**
 * The analyst's changes to a deck: slides changed, added and removed, and/or a new title. Throws SlideEditError when
 * nothing could be done (every change and add declined, nothing removed, no new title), with the reasons.
 */
export async function editSlides(
  file: { plan: SlidePlan; facts: FactsInput },
  changes: readonly PlacedChange[],
  deps: MakerDeps,
  opts: { title?: string | null; adds?: readonly PlacedAdd[]; removes?: readonly number[] } = {}
): Promise<EditResult> {
  const tally = new Tally(deps);
  const title = opts.title?.trim() || null;
  const facts = readFacts(
    title ? { ...file.facts, title } : file.facts,
    lookOf(file.plan.look),
    file.plan.labPalette
  );
  // The facts the other slides declared, verified again: an edited slide may show them too.
  for (const x of file.plan.slides)
    for (const d of verifyFacts(x.slide, facts).verified) facts.declared.set(d.ref, d);
  const plan: SlidePlan = structuredClone(file.plan);
  if (title) plan.title = title;
  // A plan saved before the looks existed is classic, and says so from here on.
  plan.look = lookOf(plan.look);
  const removes = new Set((opts.removes ?? []).filter((r) => r >= 0 && r < plan.slides.length));
  // One change per slide: a second change named for the same slide joins the first, its sources too. A removed slide
  // is not changed.
  const byRow = new Map<number, PlacedChange>();
  for (const c of changes) {
    if (removes.has(c.row)) continue;
    const had = byRow.get(c.row);
    const sources = [...new Set([...(had?.sources ?? []), ...(c.sources ?? [])])];
    byRow.set(c.row, {
      ...(had ?? c),
      change: had ? `${had.change}; ${c.change}` : c.change,
      ...(sources.length ? { sources } : {}),
    });
  }
  // A change's new facts: what it names, narrowed to its ask as a new slide's are, beside the slide's own.
  const widened = (ps: PlanSlide, c: PlacedChange): PlanSlide => {
    if (!c.sources?.length) return ps;
    const own = { ...facts, items: facts.items.filter((i) => c.sources!.includes(i.sourceId)) };
    const extra = factsDigest(own, addDigestChars(), c.change).map((i) => i.id);
    return {
      ...ps,
      planned: { ...ps.planned, from: [...new Set([...ps.planned.from, ...extra])] },
    };
  };
  // The deck's rows as they will be: the old ones (minus the removed), each new one after the row it follows. A changed
  // row is filled with its widened facts; it keeps them only once its fill is in (`was`: the row as it stood).
  type Row = { ps: PlanSlide; old: number | null; target?: Target; was?: PlanSlide };
  const rows: Row[] = [];
  const adds = [...(opts.adds ?? [])];
  const addRow = (a: PlacedAdd, prev: PlanSlide | undefined): Row | null => {
    // A new slide named what it is made from: its own facts only, as an outline row's slide.
    const own = a.sources
      ? { ...facts, items: facts.items.filter((i) => a.sources!.includes(i.sourceId)) }
      : facts;
    const from = factsDigest(own, addDigestChars(), `${a.headline ?? ""} ${a.ask}`).map(
      (i) => i.id
    );
    const planned = plannedSlide(
      { skeleton: "panel", headline: a.headline?.trim() || a.ask, from },
      facts
    );
    if (!planned) return null;
    return {
      ps: {
        section: prev?.section ?? plan.sections[0]?.title ?? "",
        summary: false,
        planned,
        slide: null,
      },
      old: null,
      target: { page: a.after, change: a.ask, add: a },
    };
  };
  const placeAdds = (afterRow: number) => {
    for (const a of adds.filter((x) => x.afterRow === afterRow)) {
      const r = addRow(a, rows.at(-1)?.ps ?? plan.slides[0]);
      if (r) rows.push(r);
    }
  };
  placeAdds(-1);
  plan.slides.forEach((ps, i) => {
    if (!removes.has(i)) {
      const c = byRow.get(i);
      const wide = c ? widened(ps, c) : ps;
      rows.push({
        ps: wide,
        old: i,
        ...(wide !== ps ? { was: ps } : {}),
        ...(c
          ? {
              target: {
                page: c.page,
                change: c.change,
                ...(c.current ? { current: c.current } : {}),
                ...(c.typed?.length ? { typed: c.typed } : {}),
              },
            }
          : {}),
      });
    }
    placeAdds(i);
  });
  plan.slides = rows.map((r) => r.ps);
  const no: { page: number; why: string }[] = [];
  const targets = rows.flatMap((r, at) => (r.target ? [{ at, t: r.target }] : []));
  const fills = new Map<number, Filled>();
  let limited = false;
  if (targets.length) {
    const kit = await designKit();
    deps.onStep?.(2);
    tally.start("edit fill");
    // A slide whose fill reached the change's cost limit (it stops softly, as a new deck does) is not changed, and says
    // why; the slides already written and checked go on (always hand files over).
    const got = await Promise.all(
      targets.map(({ at, t }) =>
        refill(plan, at, t, facts, kit, tally).catch((e: unknown): { why: string } => {
          if (!(e instanceof LimitStop) || deps.signal.aborted) throw e;
          limited = true;
          return {
            why: t.add ? notAdded(addLines()[e.why], t.add.after) : limitDeclined(e.why, t.page),
          };
        })
      )
    );
    targets.forEach(({ at, t }, i) => {
      const f = got[i]!;
      if ("why" in f) no.push({ page: t.page, why: f.why });
      else fills.set(at, f);
    });
    // Each filled slide passed alone; now against the others filled with it. An added slide gives way first, as a new
    // deck's later slide does (the figure with that label taken off it, where the block keeps two or more), and stays
    // whatever is left (never drop a slide); a changed slide that no longer agrees is declined.
    if (fills.size > 1) {
      const setNow = () =>
        consistencyFailures(
          rows
            .map((r, index) => ({
              index,
              raw: fills.get(index)?.raw ?? r.ps.slide,
              summary: r.ps.summary,
            }))
            .filter((x) => x.raw !== null),
          facts
        );
      const first = setNow();
      for (const { at, t } of targets) {
        const f = first.get(at);
        const filled = fills.get(at);
        if (!t.add || !filled || !f?.length) continue;
        const ps = rows[at]!.ps;
        const place = { section: ps.section, page: at + firstPage(plan), summary: ps.summary };
        let raw = filled.raw;
        for (const label of labelsAtOdds(f)) {
          const cut = removeLabelled(raw, label);
          if (cut && checkSlide(cut, facts, place).ok) raw = cut;
        }
        fills.set(at, { ...filled, raw });
      }
      const set = setNow();
      for (const { at, t } of targets) {
        const f = set.get(at);
        if (!t.add && fills.has(at) && f?.length) {
          fills.delete(at);
          no.push({ page: t.page, why: declined(plainLine(f[0]!, facts), t.page) });
        }
      }
    }
  }
  // A new slide that wasn't written leaves the deck as it was there.
  const kept = rows
    .map((r, at) => ({ r, at }))
    .filter(({ r, at }) => !(r.target?.add && !fills.has(at)));
  const changed: { row: number; page: number }[] = [];
  const added: { row: number; after: number }[] = [];
  const fixes = new Map<number, Filled>();
  kept.forEach(({ r, at }, row) => {
    const f = fills.get(at);
    if (!f && r.was) r.ps = r.was;
    if (f) {
      r.ps = { ...r.ps, slide: f.raw };
      fixes.set(row, f);
      if (r.target?.add)
        added.push({ row, after: r.target.add.after, ...(f.addNote ? { note: f.addNote } : {}) });
      else changed.push({ row, page: r.target!.page });
    }
  });
  plan.slides = kept.map(({ r }) => r.ps);
  const removed = [...removes].sort((a, z) => a - z);
  if (!changed.length && !added.length && !removed.length && !title)
    throw new SlideEditError(no.length ? no.map((n) => n.why) : "There was no change to make.", {
      limited,
    });
  // The changed and new slides are drawn and looked at like the others; what the look flags gets one fix each.
  deps.onStep?.(3);
  tally.start("draw");
  throwIfStopped(deps.signal);
  let built = await buildFile(plan, facts);
  const first = firstPage(plan);
  const pages = [...fixes.keys()].map((row) => row + first);
  // The preview draws only the pages this change wrote: every other slide is the file's, hand edits and all, and the
  // plan does not hold those (the caller draws its final pages again once it knows which came out changed).
  const written = (all: typeof built.pages) => all.filter((p) => pages.includes(p.page));
  preview(deps, written(built.pages));
  throwIfStopped(deps.signal);
  // The design check on the slides this change wrote (none written, say a new title alone: nothing to look at).
  let designCheck: DesignCheck | undefined;
  if (pages.length && (!deps.render || !deps.review)) designCheck = notRun("renderer");
  else if (pages.length && tally.limit()) designCheck = notRun("budget");
  else if (pages.length) {
    deps.onStep?.(4);
    tally.start("render + review");
    const firstLook = await look(plan, facts, pages, deps, tally).catch((err) => {
      if (deps.signal.aborted) throw err;
      return notLookedAt(plan);
    });
    if (!firstLook) designCheck = notRun("renderer");
    else if (!firstLook.flags.length && pages.every((p) => firstLook.unchecked.includes(p)))
      designCheck = notRun("failed");
    else {
      const flags = firstLook.flags;
      const touched: number[] = [];
      let again: Looked | null = null;
      if (flags.length) {
        tally.start("edit fix (visual)");
        await Promise.all(
          [...fixes.entries()].map(async ([row, f]) => {
            const page = row + first;
            const mine = flags.filter((x) => x.page === page);
            if (!mine.length) return;
            try {
              const r = await tally.ask(
                repairMessages(f.asked, f.reply, mine.map(visualFailure), editLines().repair),
                fillTokens()
              );
              let raw = tidy(r.data);
              const s = plan.slides[row]!;
              const place = {
                section: s.section,
                page,
                summary: s.summary,
                ...(f.kept ? { kept: f.kept } : {}),
              };
              let res = checkSlide(raw, facts, place);
              // A figure the fix typed that a fact states is its ref, as in the fill.
              const typed = settleTypedFigures(raw, facts, res, place);
              if (typed) {
                raw = typed.raw;
                res = typed.result;
              }
              // A fix that loses a figure the change asked for is not taken: the slide stays as its fill made it.
              if (res.ok && !notShown(f.wants, raw, res.check, facts).length) {
                plan.slides[row] = { ...s, slide: raw };
                touched.push(page);
              }
            } catch (e) {
              if (deps.signal.aborted) throw e;
            }
          })
        );
        if (touched.length) {
          // The fixed slides are drawn again (no model call), so the file holds what the plan saved.
          throwIfStopped(deps.signal);
          built = await buildFile(plan, facts);
          preview(deps, written(built.pages));
          throwIfStopped(deps.signal);
          // Only the pages the fix changed are looked at again; one that can't be drawn keeps its first findings. At
          // the cost limit the second look is not made: the fixed slides passed their checks and are handed over.
          if (!tally.limit())
            again = await look(plan, facts, touched, deps, tally).catch((err) => {
              if (deps.signal.aborted) throw err;
              return null;
            });
        }
      }
      const out = designCheckOf({
        looked: pages,
        first: firstLook,
        fixRound: flags.length > 0,
        changed: touched,
        again,
      });
      designCheck = out.check;
      plan.problems = rankFindings([
        ...plan.problems.filter((p) => !pages.includes(p.page)),
        ...out.residue,
      ]);
    }
  }
  tally.end();
  return {
    plan,
    pages: built.pages,
    pptx: built.pptx,
    usd: tally.usd,
    timings: tally.timings,
    ...(designCheck ? { designCheck } : {}),
    log: { facts: [...facts.factLog.values()], checks: [] },
    changed,
    added,
    removed,
    rows: kept.map(({ r }) => r.old),
    declined: no,
    notes: [...fixes.entries()].flatMap(([row, f]) => {
      const page = changed.find((c) => c.row === row)?.page;
      return page !== undefined && f.notes.length ? [{ page, lines: f.notes }] : [];
    }),
  };
}

/**
 * The analyst's change to one slide (page 2 is the first slide after the cover), on the plan alone: kept for the
 * callers that change one slide of a plan (tests, the bench's evidence). Throws SlideEditError when it can't be made.
 */
export async function editSlide(
  file: { plan: SlidePlan; facts: FactsInput },
  page: number,
  change: string,
  deps: MakerDeps
): Promise<EditResult & { page: number }> {
  const row = page - firstPage(file.plan);
  if (!file.plan.slides[row])
    throw new SlideEditError(
      page === 1 && file.plan.cover !== false
        ? "Slide 1 is the cover, drawn from the title and the reader: ask for new slides to change it."
        : `There is no slide ${page} to change: the file has ${file.plan.slides.length + firstPage(file.plan) - 1} slides.`
    );
  const r = await editSlides(file, [{ row, page, change }], deps);
  if (!r.changed.length) throw new SlideEditError(r.declined.map((d) => d.why).join(" "));
  return { ...r, page };
}
