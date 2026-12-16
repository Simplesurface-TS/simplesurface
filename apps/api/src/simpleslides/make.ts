/**
 * simpleslides: a deck made as HTML pages from the outline the analyst agreed, instead of a .pptx. Behind a Bench switch
 * (setting:slides.simpleslides, off by default) read once when the deck is started (lib/file-jobs.ts).
 *
 *   read     the outline's material exactly as the .pptx path reads it (deck-material.ts deckMaterial, facts.ts
 *            readFacts): each row's sources, every figure with its ref.
 *   plan     (step B) one call on the tier's planner (model:slides_plan): one plan row per outline row, its job, claim,
 *            refs, example and exhibit (plan.ts). Code checks the count, the refs and the examples; one retry, then the
 *            job is refused. The plan is stored with the deck.
 *   write    (step B) in order, a batch at a time: the first batch is the cover and two slides (it sets the voice), then
 *            setting:slides.batch_size pages at once, on the tier's writer (model:slides_write) at the Bench's effort.
 *            Each call reads the whole plan, the slides already written (titles and bodies, as tokens), its own facts
 *            and the full example its plan row names. The reply is a JSON envelope {label, title, html, charts, facts}:
 *            figures as {ref} tokens, charts as slots + specs.
 *   check    code assembles each page (assemble.ts): sanitise, write every figure from its ref, the stray-figure scan,
 *            trace and the fact check, charts drawn by code. At most one fix round with the failures as sentences.
 *   edit     (edit.ts) one call on the tier's editor (model:slides_edit) over the written pages' words only: wording
 *            tightened, never the argument, the figures or the space; code keeps a page's edit only when its checks hold.
 *   look     (step D, look.ts) every written page drawn (the slide-render service) and looked at by the tier's eyes
 *            (model:slides_look); only the failing pages go back to the fixer (model:slides_fix), each fixed page is
 *            drawn and looked at again, and the better version of each is kept, for setting:slides.fix_rounds.<tier>
 *            rounds. No renderer, or no usable look: the deck ships as written; only the job's record says so.
 *   keep     only then the one deletion: a sentence or chart cell that still holds a failing figure goes (record,
 *            19 Oct); nothing else on the page is edited, and a body too tall is drawn smaller. A page whose reply never
 *            came (the cost or time limit, a failed call, a reply that is no JSON twice) keeps its row's title. Never a
 *            slide dropped. The card shows each page as it lands with the deletion already applied, so it never shows a
 *            figure code could not confirm.
 *
 * Each finished page goes out at once (deps.onPages), so the card shows the slides as they are made. Every call is
 * metered through the slide maker's Tally (deps.onSpend), so the job's cost line and its cap work as for a .pptx deck.
 * Every word a model or the analyst reads is a Bench key (words.ts); this file holds only the mechanics.
 */
import {
  SIMPLESLIDES_MIME,
  simpleDeckPages,
  type SimpleDeck,
  type SimplePlan,
  type SimplePicture,
  type SimplePlanRow,
  type SimpleSlide,
  type SlidePiece,
} from "@simplesurface/shared";
import { JSONReplyError, type ContentPart, type Msg } from "../moe-next/llm.js";
import { DEFAULT_TIER, MODELS, modelFor, type ModelKey, type Tier } from "../moe-next/models.js";
import { fill } from "../moe-content/store.js";
import {
  LimitStop,
  Tally,
  dateWords,
  titleNote,
  titleWords,
  type AskOpts,
} from "../slide-maker/make.js";
import { itemsBlock, readFacts, type Facts, type FactsInput } from "../slide-maker/facts.js";
import { plainLine } from "../slide-maker/claims.js";
import { factsKey, factsRule, headLines } from "../slide-maker/prompts.js";
import { paletteOf } from "../slide-maker/theme.js";
import { deckMaterial, type DeckSources } from "../document-agents/deck-material.js";
import { deckLines, maxSlides, outlineOf, outlineWithinCeiling } from "../document-agents/pptx.js";
import { withLongDeckPages, writeExtraLine, type ExtraPage } from "./long-deck.js";
import { AgentError, type AgentDeps, type AgentResult } from "../document-agents/types.js";
import {
  assemblePage,
  citedSource,
  coverSubtitle,
  dropSetOf,
  figureHtml,
  coverHeroSize,
  envelopeOf,
  isInfo,
  sendsRound,
  qualifierTail,
  REF_TOKEN,
  sourceKeysOf,
  thinChart,
  withoutTypedFigures,
  type Assembled,
  type Envelope,
  type SentenceCheck,
  type Fit,
  FIX_SCALE,
} from "./assemble.js";
import { kitCheckFor, writerCheck } from "./writer-check.js";
import {
  buildSheet,
  rivalsRecord,
  sheetFile,
  sheetLine,
  slideFacts,
  type FactSheet,
} from "./fact-sheet.js";
import {
  BODY_H,
  BODY_W,
  PANEL,
  RAIL_LIFT,
  formOf,
  houseCss,
  labelRowWidth,
  writerBoxOf,
} from "./frame.js";
import { strayFigures } from "@simplesurface/shared/design";
import { substituteTypedFigures } from "../slide-maker/repair.js";
import { failingFigures, headlineWithout } from "../slide-maker/salvage.js";
import { batchSize, earlyOpenOn, htmlTokens, simpleslidesTimeMs, writeEffort } from "./switch.js";
import { buildLines, checkLines, pageLines, writePrompt } from "./words.js";
import { budgetBox, wordBudget } from "./budget.js";
import {
  checkDeckFigures,
  creditsSomeone,
  deckSourceOf,
  figureCheckLine,
  figureCheckRecord,
  typedTitleText,
  writeOrigin,
} from "./figure-source-check.js";
import {
  exampleNamed,
  examplesFor,
  examplesOfPiece,
  placeholderRefs,
  type SlideExample,
} from "./examples.js";
import { PlanRefused, planDeck, thesisFigures } from "./plan.js";
import {
  fixRounds,
  lookAndFix,
  lookTimeMs,
  type LookDeps,
  type LookPage,
  type LookRecord,
} from "./look.js";
import { renderSlides, slideRenderAvailable } from "../lib/slide-render.js";
import { editDeck, editKeptWriter, type EditPage } from "./edit.js";
import { newPictureId, pictureRecord, picturesAllowed } from "./pictures.js";
import { drawSlidePicture, type DrawnPicture, type PictureMiss } from "./picture-draw.js";
import { stubGenerate } from "../routes/moe/image-placement.js";
import {
  deckNow as deckTypeNow,
  allPieces,
  deckSlot,
  resolveDeckType,
  withDeckType,
} from "./bench/catalogue.js";
import { DEFAULT_LOOK, lookNow, withDeckLook } from "./bench/looks.js";
import { withFaces } from "./faces.js";
import { isIconType } from "./icons.js";
import { minChartPoints } from "./hints.js";
import { scopeLogoOf } from "./bench/look-logo.js";
import {
  deckSize,
  drawnCover,
  framedPage,
  kitBytes,
  newSlideId,
  rebuildDeck,
  titleOnlyEnv,
  warnSourceFaults,
  writtenDeck,
  type SlideKit,
} from "./deck.js";

/**
 * The job's steps on the card (copy:slides.BUILD_LINES), read when the job starts. `step_plan` may name the slides it
 * plans ({{n}}: the outline's rows), so the Bench can say "Planning 6 slides".
 */
export function simpleslidesSteps(slides?: number): string[] {
  const w = buildLines();
  const plan = slides === undefined ? w.step_plan : fill(w.step_plan, { n: String(slides) });
  return [w.step_read, plan, w.step_write, w.step_check];
}

/* ── The prompt ─────────────────────────────────────────────────── */

/** The system prompt: the page's design, the reply's contract, then the figure lines the .pptx fill reads too. */
function systemPrompt(): string {
  return [
    fill(writePrompt(), {
      w: String(BODY_W),
      h: String(BODY_H),
      // G2: the deck type's lines for the writer (the Board paper's are the ones this prompt held before).
      deck_write: deckSlot(deckTypeNow()?.write_lines),
    }),
    factsKey(),
    factsRule(),
  ].join("\n\n");
}

export type Row = {
  title: string;
  /**
   * The row's title as a slide may show it (review of #1137): a figure it types that its own material states becomes that
   * figure's token; one no fact states is taken out (the .pptx path's code-only steps). What a fallback page shows.
   */
  settled: string;
  sources: string[];
  message?: string;
  /**
   * Figures the analyst typed by hand on this slide and kept (SimpleSlide.typed): a slide changed by asking is checked
   * with them, as the stored deck is (deck.ts rebuildDeck), so their own words are no stray figures. None on a new page.
   */
  typed?: readonly string[];
  /**
   * 28 Nov (live walk S6): the analyst wrote this row's title themselves (OutlineIn.signed). The planner, the writer and
   * the editor are told to keep their words; any change the deck still makes to it is named in the result line.
   */
  own?: true;
  /** 3.5.16: a long deck's own page (a section opener or the summary, long-deck.ts). Absent: a content slide. */
  extra?: ExtraPage;
};

/** A page title's words as a reader sees them: its tags taken out, its figure tokens left for titleNote to print. */
export const seenTitle = (html: string): string =>
  html
    // A title's markup is inline (a figure's spans: "12<span class="fig-u">%</span>"): only a line break is a space.
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/**
 * 29 Nov (top defect: signed titles rewritten): a title the analyst signed off on the card is the slide's title, word for
 * word. Code places it, as it places a figure: whatever title a writer, fixer or editor returns for that row, the page's
 * title is the row's settled title (settledTitle: their words as written, each figure they typed as the token of the
 * fact that states it). The one exception is a figure: a title with exactly their words, whose figures are the ones the
 * sources state (live walk C5: their 23% drawn as the sources' 21%), is kept as returned, and the result line names the
 * swap (titleNote). A row the analyst did not sign keeps the model's title. The card is the contract.
 */
export function signedEnv(
  row: Pick<Row, "own" | "title" | "settled">,
  env: Envelope,
  facts: Facts,
  /** Told the title a model returned, each time code puts the signed title over it (never silent: the result line). */
  onReplaced?: (returned: string) => void
): Envelope {
  if (!row.own || env.title === row.settled) return env;
  const same = titleWords(row.title, facts).join(" ") === titleWords(env.title, facts).join(" ");
  if (same) return env;
  onReplaced?.(env.title);
  return { ...env, title: row.settled };
}

/**
 * The titles code put the signed title over, by row (signedEnv), as the model returned them: the result line and the
 * flags name the slides ("Slide 3: the writer changed the title you signed off; your words are kept."), and the job's
 * outcome keeps what was returned, for the Bench. Code flags what it placed; it is never silent.
 */
export type SignedKept = Map<number, string[]>;
const keptBy = (kept: SignedKept | undefined, i: number) =>
  kept ? (t: string) => void kept.set(i, [...(kept.get(i) ?? []), t.slice(0, 300)]) : undefined;

/** A row's typed figures as the page's assemble context takes them. */
const typedOf = (row: Pick<Row, "typed">) => (row.typed?.length ? { typed: row.typed } : {});
/** The deck's writer check, as a page's assemble context takes it (DeckContext.check). */
const checkIn = (ctx: Pick<DeckContext, "check">) => (ctx.check ? { check: ctx.check } : {});
/** W2-A: page i's type as its plan row names it, which the deck's Style frames the page by (frame.ts formOf). */
const typeIn = (ctx: Pick<DeckContext, "plan">, i: number) => {
  const type = ctx.plan.rows[i]?.type;
  return type ? { type } : {};
};
/**
 * fix-charter-charts (A): page i's chart kind as its plan row names it, which the page is checked against (assemble.ts
 * chartMiss), for a page written fresh only: a page changed by asking follows the ask (Wave 1, review of #1381).
 */
const chartIn = (ctx: Pick<DeckContext, "plan" | "asked">, i: number) => {
  const chart = ctx.asked?.has(i) ? undefined : ctx.plan.rows[i]?.chart;
  return chart ? { chart } : {};
};

/** A row's title settled before any page is written: no figure is ever typed on a slide (settleHeadline, by code). */
export function settledTitle(title: string, facts: Facts, sources: readonly string[]): string {
  const own = new Set(facts.items.filter((i) => sources.includes(i.sourceId)).map((i) => i.id));
  const typed = substituteTypedFigures({ headline: title, from: [...own] }, facts, own, "first");
  let t = typed ? (typed.slide as { headline: string }).headline : title;
  if (failingFigures(t, facts, false).length) t = headlineWithout(t, facts) ?? t;
  // Whatever still types a figure, or names one that fails, loses it; its words stay.
  return failingFigures(t, facts, false).length || strayFigures(t).length
    ? withoutTypedFigures(t)
    : t;
}

/** A slide already written, as later pages read it: its title and body as the model wrote them (tokens, not figures). */
export type Written = { title: string; html: string } | { title: string; html?: undefined };

/** A plan row's fields as a line fills them. */
const planVars = (p: SimplePlanRow) => ({
  job: p.job,
  claim: p.claim,
  refs: p.refs.join(", ") || "none",
  example: p.example,
  exhibit: p.exhibit,
});

/**
 * The example(s) a page's writer reads: those of the piece its plan row names, and only those (G2 round 3; 18 Nov demo:
 * a row planned as a table was drawn from the scorecard example). A deck type that shows its sections names the piece:
 * its row's example when that one shows the piece, else every example of the piece the deck type offers, else none (the
 * writer then reads the piece itself). Any other deck (the Board paper: its pieces are taken from its examples) reads its
 * row's example, as before.
 */
export function writerExamples(own: SimplePlanRow | undefined): {
  piece: SlidePiece | null;
  examples: SlideExample[];
} {
  if (!own) return { piece: null, examples: [] };
  // W2-A: the deck's Style may have its own example for the row's type (frozen with the deck: lookNow); it is read in
  // place of the row's, when it is an example of that type. Intended: the Style's example replaces the row's piece too
  // (no ITS PIECE line), since it shows the piece as that Style draws it (contract note, 5 Dec, N2).
  const styled = own.type ? lookNow()?.rec.forms?.[own.type]?.example : undefined;
  const ofStyle = styled ? exampleNamed(styled) : null;
  if (ofStyle && !ofStyle.cover && ofStyle.type === own.type)
    return { piece: null, examples: [ofStyle] };
  const named = own.example ? exampleNamed(own.example) : null;
  const main = own.pieces?.main;
  if (!deckTypeNow()?.plan_sections || !main)
    return { piece: null, examples: named ? [named] : [] };
  const piece = allPieces().find((p) => p.id === main && !p.draft) ?? null;
  if (named && !named.cover && named.pieces?.main === main) return { piece, examples: [named] };
  return { piece, examples: examplesOfPiece(main, examplesFor(deckTypeNow())) };
}

/** The block tags of a page body: the line breaks and indents between them are layout of the source, not of the page. */
const BLOCK_TAG =
  /^<\/?(?:div|p|ul|ol|li|table|thead|tbody|tr|td|th|section|figure|figcaption|h[1-6]|blockquote|hr|br)\b/i;

/**
 * An example's body as the writer reads it (latency pass, 10 Dec): the indentation between its tags taken out, since a
 * writer that copies an indented example writes its reply indented too (output tokens, the call's time). A line break
 * between two inline parts stays one space, as the page draws it; the words are untouched.
 */
export function compactHtml(html: string): string {
  return html.replace(/(<[^>]*>)\s*\n\s*(?=<)/g, (all, tag: string, at: number) => {
    const next = html.slice(at + all.length).match(/^<[^>]*>/)?.[0] ?? "";
    return BLOCK_TAG.test(tag) || BLOCK_TAG.test(next) ? tag : `${tag} `;
  });
}

/** An example's charts as the writer reads them: the same JSON, with no indentation (compactHtml); as given if not JSON. */
function compactCharts(charts: string): string {
  try {
    return JSON.stringify(JSON.parse(charts));
  } catch {
    return charts;
  }
}

/** W2-A: a formed page's box lines (its body's box, and a panel's hero); none in the house frame. */
function formLines(type: SlidePlanType | undefined): string[] {
  const form = formOf(type);
  if (!form || form.frame === "default") return [];
  const l = pageLines();
  const box = writerBoxOf(form);
  return [
    fill(l.box, { frame: form.frame, w: String(box.w), h: String(box.h) }),
    ...(form.frame === "panel"
      ? [fill(l.panel, { w: String(PANEL.heroW), h: String(PANEL.heroH) })]
      : form.frame === "rail"
        ? [fill(l.rail, { w: String(RAIL_LIFT.w), h: String(RAIL_LIFT.h) })]
        : []),
  ];
}
type SlidePlanType = SimplePlanRow["type"];

/**
 * A page's call (step B). The system prompt, then, in the order every page shares (so a host's prompt cache reuses it):
 * the brief, the outline, the whole plan and the slides already written; then this slide's own lines: its plan row, the
 * kind of point it makes, its facts, and the full example its plan row names (tokens rewritten so none names a fact).
 */
export function pageMessages(
  facts: Facts,
  reader: string | null,
  rows: readonly Row[],
  i: number,
  plan: SimplePlan,
  written: readonly (Written | null)[],
  /** The picture this slide places (its plan row asked for one), when the deck has it. */
  picture?: { id: string; what: string } | null,
  /** The deck's one sentence as written (tokens), when it has one: every slide agrees with it. */
  sentence?: string | null,
  /**
   * Wave 1 (review of #1381): the row's chart kind is sent (chart_kind) only for a page written fresh. A page changed
   * by asking follows the ask, which may name another kind.
   */
  fresh = true,
  /** fit-first: the budget is for the box the page is drawn in (budget.ts). A new deck only (DeckContext.newDeck). */
  boxBudget = false,
  /**
   * fact-library (10 Dec): the deck's fact sheet. The writer reads its legend once (the deck's shared part, first) and
   * only its slide's rows and their passages (fact-sheet.ts slideFacts). Absent: every item of its row's sources.
   */
  sheet?: FactSheet | null
): Msg[] {
  const row = rows[i]!;
  const own = plan.rows[i];
  const mine = sheet ? slideFacts(facts, sheet, row.sources, own?.refs ?? []) : null;
  const items = mine?.items ?? facts.items.filter((it) => row.sources.includes(it.sourceId));
  const l = pageLines();
  // Each slide already written as one line (fact-library, CTO answer 2): its title, its example, the figure it leads
  // with. Every writer of a batch reads the same lines, and they grow by a line a slide, not by a page.
  const earlier = written
    .map((w, k) =>
      !w
        ? ""
        : w.html === undefined
          ? fill(l.earlier_title, { n: String(k + 2), title: w.title })
          : fill(l.earlier_row, {
              n: String(k + 2),
              title: w.title,
              example: plan.rows[k]?.example || "none",
              lead: w.html.match(/\{[^{}]*\}/)?.[0] ?? l.earlier_none,
            })
    )
    .filter(Boolean);
  const { piece, examples } = writerExamples(own);
  const exampleBlock = (ex: SlideExample) =>
    fill(l.example, {
      name: ex.name,
      when: ex.when,
      // fit-first: in a new deck, the budget for the box this page is drawn in (budget.ts wordBudget).
      words: wordBudget(ex.words, boxBudget ? budgetBox(own?.type, ex.name) : null),
      why: ex.why,
      label: ex.label,
      title: placeholderRefs(ex.title),
      // The example's picture slot names this slide's own picture (or none), so a copied slot is the right one.
      html: compactHtml(placeholderRefs(ex.html)).replace(
        /data-picture="p_[0-9a-f]{8}"/g,
        `data-picture="${picture?.id ?? "none"}"`
      ),
      charts: compactCharts(placeholderRefs(ex.charts)),
    });
  const user = [
    headLines(facts, reader),
    l.outline,
    rows.map((r, k) => fill(l.row, { n: String(k + 2), title: r.title })).join("\n"),
    [
      l.plan,
      ...plan.rows.map((p, k) => fill(l.plan_row, { n: String(k + 2), ...planVars(p) })),
    ].join("\n"),
    sentence?.trim() ? fill(l.sentence, { sentence: sentence.trim() }) : "",
    // The parts above are the same on every slide's call (the host's prompt cache reuses them); this slide's follow.
    sheet ? l.sheet : "",
    earlier.length ? [l.earlier_line, ...earlier].join("\n") : "",
    fill(l.slide, { n: String(i + 2), total: String(rows.length + 1), title: row.title }),
    own ? fill(fresh ? l.your_plan : l.your_plan_asked, planVars(own)) : "",
    fresh && own?.chart ? fill(l.chart_kind, { kind: own.chart }) : "",
    // The page's type holds whatever a change asks (unlike its chart kind): its items stay a set that takes icons.
    // On a page changed by asking, the line yields to the ask (review-1392): "remove the icons", "make this a table".
    own?.type && isIconType(own.type)
      ? fill(fresh ? l.icons : l.icons_asked, { type: own.type })
      : "",
    ...formLines(own?.type),
    row.own ? fill(l.own_title, { title: row.title }) : "",
    row.message ? fill(l.message, { message: row.message }) : "",
    writeExtraLine(row.extra),
    mine?.rows.length ? [l.sheet_rows, ...mine.rows.map(sheetLine)].join("\n") : "",
    items.length ? `${l.facts}\n${itemsBlock(items, facts)}` : l.none,
    // Type T4 (28 Nov): a fact that credits its figure to someone else, said once, so the slide keeps whose it is.
    items.some((it) => creditsSomeone(it.plain)) ? writeOrigin() : "",
    piece
      ? fill(l.piece, {
          name: piece.name,
          id: piece.id,
          shows: piece.shows,
          use_when: piece.use_when,
        })
      : "",
    piece && !examples.length
      ? fill(l.piece_no_example, {
          renderer: piece.renderer.replace(/^kit:/, ""),
          words: wordBudget(piece.words, boxBudget ? budgetBox(own?.type) : null),
        })
      : "",
    ...examples.map(exampleBlock),
    picture ? fill(l.picture, { id: picture.id, what: picture.what }) : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: systemPrompt() },
    { role: "user", content: user },
  ];
}

/* ── One page ───────────────────────────────────────────────────── */

/** How one page came out, for the job's record and the result line. */
type PageOutcome = {
  page: number;
  /**
   * "ok": passed; "fixed": passed after the fix round (or kept only soft findings); "trimmed": a sentence or chart cell
   * holding a failing figure was taken out; "title only": no reply.
   */
  how: "ok" | "fixed" | "trimmed" | "title only";
  failures: string[];
  why?: string;
  /** How its body sits in its box: height, fill (0–1), the scale it is drawn at, and whether it is still too tall. */
  fit?: Fit;
  /** The ground it asked for and the one it got. */
  ground?: Assembled["ground"];
  /**
   * fix-charter-charts (A): the chart kind its plan row names, when the page as kept still places no chart of it (and
   * the kinds it does place). For the job's record and the Bench; never the card.
   */
  chartMiss?: { planned: string; drawn: string[] };
  /**
   * What code noticed on the page as stored and passed on as information only (G1): the reviewer's hints ("hint: …")
   * and faults in code's own drawing ("code: …"). For us; never the card.
   */
  info?: string[];
  /**
   * A page changed by asking (change.ts) only: the part of the change its writer said it could not do, and why, in one
   * plain sentence (the reply's `not_done`). Never fails or refuses a page; the card says it.
   */
  notDone?: string;
  /**
   * fix-1408-followup, fix-1411: a page changed by asking whose reply took exhibits out (charts and tables counted
   * together), for the log (change.ts, simpleslides.page.chart_taken_out). `round`: what the one fix round's reply did,
   * the writer having read the ask: "relaid" (it kept fewer exhibits than the page had), "kept" (it put them back),
   * "failed" (the round did not run, gave no page, or its reply lost to the first under keepFirst), "none" (the first
   * reply that parsed was the round's own: no round was left). Never the writer's, the reviewer's or the card's.
   */
  chartOut?: {
    n: number;
    round: "relaid" | "kept" | "failed" | "none" | "swapped";
    /**
     * fix-walk-1207 F: the reply replaced `n` charts with charts of other figures (the exhibit count unchanged). Its
     * round: "relaid" the writer kept the new chart, "kept" it put the page's chart back, "failed" / "none" as above.
     * Absent: exhibits taken out, as above; there "swapped" is a round reply that put a chart of other figures in place
     * of the one taken out, which both branches of the round's line rule out: refused, the first reply stands.
     */
    swap?: true;
  };
};

/** The longest `not_done` the card carries, cut at a word. */
const NOT_DONE_CHARS = 240;

/**
 * A writer's `not_done`, as the card says it: plain words (no item ids or figure refs), one line, no closing stop (the
 * card's row adds its own), cut at a word to NOT_DONE_CHARS. Null when the reply has none.
 */
function notDoneOf(data: unknown, facts: Facts): string | null {
  const raw = (data as { not_done?: unknown } | null)?.not_done;
  if (typeof raw !== "string") return null;
  let line = plainLine(raw.replace(/\s+/g, " ").trim(), facts)
    .replace(/[\s.!?;:,]+$/, "")
    .trim();
  if (line.length > NOT_DONE_CHARS) {
    const cut = line.slice(0, NOT_DONE_CHARS - 1);
    const at = cut.lastIndexOf(" ");
    line = `${(at > 0 ? cut.slice(0, at) : cut).replace(/[\s.!?;:,]+$/, "")}…`;
  }
  return line || null;
}

/** A page's information-only findings, as the job's record keeps them. */
const infoOf = (a: Pick<Assembled, "failures">): string[] =>
  a.failures.filter(isInfo).map((f) => `${f.soft}: ${f.text}`.slice(0, 300));

/** The findings the writer acts on: everything but a hint or a fault in code's own drawing. */
const forWriter = (a: Pick<Assembled, "failures">) => a.failures.filter((f) => !isInfo(f));

/**
 * fix-walk-1207 F: the figures each chart of a page draws, one set a chart: every figure token its spec names, read as
 * the assembler reads a chart's refs (REF_TOKEN over the spec): a `{ref}` value, the figures a worked-out value is worked
 * out of (`{calc, of: [...]}`, fix-1412 S2), and a value written as a string ("{A1:n1}", "{growth A1:n1 A1:n2}",
 * fix-1412b), so no chart the assembler draws figures for has an empty set here.
 */
const chartRefs = (e: Pick<Envelope, "charts">): Set<string>[] =>
  (Array.isArray(e.charts) ? e.charts : []).map(
    (c) => new Set(JSON.stringify(c ?? null).match(REF_TOKEN) ?? [])
  );

/**
 * fix-walk-1207 F: charts `after` draws of figures none of `before`'s charts drew (a chart of other figures). A chart
 * redrawn (another kind, other colours) draws the same figures and is none; code reads figures, never the ask. A new
 * chart that draws any one figure an old chart drew counts as that chart (the same figures), not a chart of others.
 */
export function chartsOfOtherFigures(
  before: Pick<Envelope, "charts">,
  after: Pick<Envelope, "charts">
): number {
  const was = chartRefs(before);
  return chartRefs(after).filter((n) => n.size && !was.some((w) => [...w].some((r) => n.has(r))))
    .length;
}

/** fix-walk-1207 F: how many of `before`'s charts `after` charts none of the figures of. */
function chartsGone(before: Pick<Envelope, "charts">, after: Pick<Envelope, "charts">): number {
  const now = chartRefs(after);
  return chartRefs(before).filter((w) => w.size && !now.some((n) => [...w].some((r) => n.has(r))))
    .length;
}

/**
 * fix-walk-1207 F: how many of `before`'s charts `after` replaced with a chart of other figures: a chart gone (none of
 * its figures charted any more) and a chart of other figures standing, as many as both. The exhibit count is the same.
 */
export function chartsSwapped(
  before: Pick<Envelope, "charts">,
  after: Pick<Envelope, "charts">
): number {
  return Math.min(chartsGone(before, after), chartsOfOtherFigures(before, after));
}

/** A page body's chart slots (`data-chart="…"`, however written) and its tables, counted apart. */
const exhibitCounts = (html: string): { charts: number; tables: number } => ({
  charts: (html.match(/\bdata-chart\s*=/gi) ?? []).length,
  tables: (html.match(/<table[\s>]/gi) ?? []).length,
});

/** How many exhibits a page's body holds: its chart slots and its tables. */
const exhibitsIn = (html: string): number => {
  const n = exhibitCounts(html);
  return n.charts + n.tables;
};

/**
 * fix-walk-1207 F, fix-1412 S2: whether a step-D fix changed a page's exhibits: a chart or a table added or dropped
 * (counted apart, so a chart turned into a table is a change), or a chart of figures the page did not chart.
 */
export function exhibitsChanged(
  before: Pick<Envelope, "html" | "charts">,
  after: Pick<Envelope, "html" | "charts">
): boolean {
  const was = exhibitCounts(before.html);
  const now = exhibitCounts(after.html);
  return (
    was.charts !== now.charts ||
    was.tables !== now.tables ||
    chartsOfOtherFigures(before, after) > 0
  );
}

/**
 * prelive-2 (8 Dec walk, slide 4: a two-bar chart added by fix round 2 against the pair rule): the thin charts a fix
 * drew that the page before it did not, each with what thinChart found: a chart of fewer values than
 * setting:slides.thin_chart_points (a pair, which the writer shows as tiles) whose figures none of `before`'s charts
 * drew. A chart the page already had, redrawn or not, is not one; a chart joined from two sources alone is not one.
 */
export function thinChartsAdded(
  facts: Facts,
  before: Pick<Envelope, "charts">,
  after: { env: Pick<Envelope, "charts">; slide: Pick<Assembled, "chartData"> }
): { chart: string; kind: string; points: number }[] {
  const was = chartRefs(before);
  const specs = Array.isArray(after.env.charts) ? after.env.charts : [];
  const out: { chart: string; kind: string; points: number }[] = [];
  for (const [chart, { data }] of Object.entries(after.slide.chartData ?? {})) {
    const thin = thinChart(data, facts);
    if (!thin || thin.points >= minChartPoints()) continue;
    const spec = specs.find((c) => (c as { id?: unknown } | null)?.id === chart);
    const refs = new Set(JSON.stringify(spec ?? null).match(REF_TOKEN) ?? []);
    if (was.some((w) => [...w].some((r) => refs.has(r)))) continue;
    out.push({ chart, kind: thin.kind, points: thin.points });
  }
  return out;
}

/**
 * Step D's fix of one page (lookAtDeck's `fix`). fix-walk-1207 F, fix-1412 S2: on a page changed by asking, the writer
 * that read the ask set its exhibits, and step D may not change them (the 7 Dec walk's "take the chart out" came back
 * with a chart of other figures): such a fix is refused and logged, and the page stands as it was. A redraw of the same
 * figures (another kind) changes no exhibit and stands. prelive-2: a fix that adds a thin chart (thinChartsAdded) is
 * refused and logged the same way, on any page: it never ships, and no round is spent on it.
 */
export async function fixLookedPage(
  ctx: DeckContext,
  deps: Pick<AgentDeps, "warn">,
  p: Pick<LookPage, "i" | "page" | "env">,
  ask: ContentPart[],
  written: readonly (Written | null)[]
): Promise<{ env: Envelope; built: Assembled } | null> {
  const out = await fixPage(ctx, p.i, p.env, { ask }, written);
  if (out && ctx.asked?.has(p.i) && exhibitsChanged(p.env, out.env)) {
    deps.warn?.({ page: p.page }, "simpleslides.page.fix_chart_refused");
    return null;
  }
  const thin = out ? thinChartsAdded(ctx.facts, p.env, out) : [];
  if (thin.length) {
    deps.warn?.({ page: p.page, charts: thin }, "simpleslides.page.fix_thin_chart_refused");
    return null;
  }
  return out ? { env: out.env, built: out.slide } : null;
}

/**
 * fix-1408-followup, fix-1411: a guess, from the analyst's words, at whether an ask is to take a chart (or table, graph,
 * exhibit) out of the page: a removal word with the exhibit's name near it, in either order ("take the chart out",
 * "drop the table", "hide the graph", "the chart can go"), or the page made words ("words only", "no charts", "make it
 * a bullet list"). Read first, and never a removal: what is kept ("keep the chart"), what is not to be done ("don't
 * remove the chart"), and a part of a chart ("the chart title", "the caption under the chart"). A warning signal only:
 * it is the `asked` tag on the simpleslides.page.chart_taken_out log (change.ts), so a walk can set it beside what the
 * writer did. It never reaches the prompt and never refuses a reply: the writer reads the ask and decides.
 */
export function asksChartOut(ask: string): boolean {
  const thing = String.raw`(?:charts?|graphs?|plots?|tables?|exhibits?|visuals?|visuali[sz]ations?|diagrams?)`;
  const verb = String.raw`(?:remove|removing|delete|deleting|drop|dropping|cut|lose|ditch|scrap|strip|hide|get\s+rid\s+of|take\s+out|taking\s+out|take\s+off|replace|replacing|swap|without|instead\s+of|turn|convert)`;
  const after = String.raw`(?:out|off|away|removed|deleted|dropped|go|goes|gone|cut)`;
  const part = String.raw`(?:titles?|captions?|labels?|legends?|notes?|headings?|axis|axes|colou?rs?|sources?|keys?)`;
  const s = ask
    .replace(/\s+/g, " ")
    // A part of a chart is not the chart: "the chart title", "the caption under the chart".
    .replace(new RegExp(String.raw`\b${thing}(?:'s)?\s+${part}\b`, "gi"), " part ")
    .replace(
      new RegExp(
        String.raw`\b${part}\s+(?:under|of|on|above|below|beside|for|in|to)\s+(?:the\s+|each\s+|both\s+)?${thing}`,
        "gi"
      ),
      " part "
    )
    // What is kept, and what is not to be done, is no removal.
    .replace(
      new RegExp(String.raw`\b(?:keep|keeping|leave|retain)\b[^.;!?,]{0,20}?\b${thing}\b`, "gi"),
      " kept "
    )
    .replace(
      new RegExp(
        String.raw`\b(?:don'?t|do\s+not|never|no\s+need\s+to|without)\s+${verb}\b[^.;!?,]{0,40}?\b${thing}\b`,
        "gi"
      ),
      " kept "
    );
  return (
    /\b(?:words|text)\s+only\b|\bonly\s+(?:words|text)\b/i.test(s) ||
    /\b(?:make|turn|convert|rewrite|change)\b[^.;!?]{0,30}?\b(?:bullets?|bullet\s+points?|bullet\s+list|a\s+list|prose)\b/i.test(
      s
    ) ||
    new RegExp(String.raw`\bno\s+(?:more\s+)?${thing}`, "i").test(s) ||
    new RegExp(String.raw`\b${verb}\b[^.;!?]{0,40}?\b${thing}\b`, "i").test(s) ||
    new RegExp(String.raw`\b${thing}\b[^.;!?]{0,30}?\b${after}\b`, "i").test(s)
  );
}

/** Whether a page needs the paid fix round: a finding the writer acts on that is not a type finding alone (sendsRound). */
const needsRound = (a: Pick<Assembled, "failures">) => a.failures.some(sendsRound);

/**
 * A page as made, and how it came out. `env` is the reply the page was assembled from (absent on a title-only page): what
 * later pages read as the slide already written, and what step D's fixer starts from.
 */
export type Made = {
  slide: Assembled;
  outcome: PageOutcome;
  env?: Envelope;
  /** The page as `env` assembles before the one deletion: what step D's look and fixer read. */
  raw?: Assembled;
};

/**
 * What every page of one deck shares: the facts, the rows, the plan, the look, and each role's model and effort. Built
 * once by the job; step D's look-and-fix loop reuses it (fixPage) to fix a page with the same material.
 */
export type DeckContext = {
  tally: Tally;
  facts: Facts;
  reader: string | null;
  rows: readonly Row[];
  plan: SimplePlan;
  palette: ReturnType<typeof paletteOf>;
  signal: AbortSignal;
  /** The writer's model and effort (model:slides_write, setting:slides.effort_write). */
  write: AskOpts;
  /** The fixer's (model:slides_fix, the writer's effort). */
  fix: AskOpts;
  /** The pictures a page may place (asked for in the plan; pictures.ts). Absent: none. */
  pictures?: ReadonlySet<string>;
  /** Page i's picture (its id, and what the plan asked it to show), when its row asked for one. */
  pictureOf?: (i: number) => { id: string; what: string } | null;
  /**
   * 28 Nov (3.5.8/3.5.10): the deck's one sentence, as its cover states it: as written (tokens, what the writer reads)
   * and as drawn (figures written, what the reviewer reads). Every slide agrees with it. Absent: no sentence.
   */
  sentence?: { written: string; shown: string } | null;
  /** 29 Nov: the titles code put an analyst's signed title over (signedEnv), by row; absent: not recorded. */
  signedKept?: SignedKept;
  /**
   * Wave 1 (review of #1381): the rows of pages changed by asking (change.ts). Their writer and step D's fixer follow
   * the ask, so neither is told the row's chart kind. Absent: every page is written fresh.
   */
  asked?: ReadonlySet<number>;
  /** fix-walk-1207 F: what each page changed by asking was asked, in the analyst's words, for step D's fixer. */
  asks?: ReadonlyMap<number, string>;
  /**
   * fact-library (10 Dec): the writer's sentence check every page is held to (writer-check.ts), the same the stored deck
   * is drawn with (its kit's check). Absent: none (a change to a deck made before it).
   */
  check?: SentenceCheck;
  /** fact-library (10 Dec): the deck's fact sheet (fact-sheet.ts), which every writer reads its rows of. Absent: none. */
  sheet?: FactSheet;
  /**
   * fit-first (latency pass): set by makeDeck only. Its pages' word budgets are for the box each is drawn in. Absent (a
   * deck change): the example's own range, so a change's prompts are as before (review-1424 B4).
   */
  newDeck?: true;
};

/**
 * The cover's hero: the first figure of its sentence that a page declared what it is (a label the fact check verified),
 * set at the largest size that fits the cover's column. Its label, like any words on a page, types no figure. Null:
 * no hero.
 */
export function coverHeroOf(
  refs: readonly string[],
  facts: Facts
): { html: string; label: string; size: 88 | 64 | 48 } | null {
  for (const ref of refs) {
    const declared = facts.declared.get(ref);
    const said = declared?.label?.trim();
    // A label that ends on a qualifier ("…installed heat-pump stock, nearly", 17 Nov r2 deck B) says less than its
    // figure: the cover, which code draws, takes the next figure, or none (the Bench's qualifier list, hints.ts; the
    // page that declared it gives the reviewer a hint, assemble.ts).
    if (!said || strayFigures(said).length || qualifierTail(said)) continue;
    // The label is the page's words as declared: code adds nothing to it (G1; it used to append the declared period).
    const size = coverHeroSize(ref, facts);
    const html = size ? figureHtml(ref, facts) : null;
    if (size && html) return { html, label: said, size };
  }
  return null;
}

/** Words a phrase may not end on: a cut before one keeps the phrase whole ("market | in Europe"). */
const PHRASE_LINK =
  /^(?:in|for|of|and|or|to|on|by|vs\.?|versus|with|from|across|over|under|through|at|the|a|an|its|their)$/i;

/** The widest the marker may be: half the label row, so the slide's own label keeps the other half. */
const MARKER_SHARE = 0.5;

/**
 * The deck's short name for the label row's marker: its title without years or figures, whole when it fits half the
 * row, else cut where a phrase ends (punctuation, or before a linking word), never mid-phrase; "" when no phrase fits
 * (18 Nov demo: a four-word cap cut "European residential heat pump market" to "… heat pump").
 */
export function deckMarker(title: string): string {
  // The marker sits on every page with no source: it keeps no number at all, a year or a figure ("Top 10 …", review).
  const plain = withoutTypedFigures(title);
  const words: { w: string; stop: boolean }[] = [];
  for (const raw of plain.split(/\s+/)) {
    const w = raw.replace(/[:;,.—–]+$/, "");
    // A dash, a year or a figure dropped ends the phrase before it ("market 2025–2030 outlook").
    if (!w || /\d/.test(w) || /^[—–-]+$/.test(w)) {
      if (words.length) words[words.length - 1]!.stop = true;
      continue;
    }
    words.push({ w, stop: w !== raw });
  }
  const trim = (ws: string[]) => {
    const out = [...ws];
    while (out.length && PHRASE_LINK.test(out[out.length - 1]!)) out.pop();
    return out.join(" ");
  };
  const room = BODY_W * MARKER_SHARE;
  const whole = trim(words.map((x) => x.w));
  if (labelRowWidth(whole) <= room) return whole;
  // The longest phrase-whole start that fits: cut after a stop, or before a linking word.
  for (let k = words.length - 1; k > 0; k--) {
    const ends = words[k - 1]!.stop || PHRASE_LINK.test(words[k]!.w);
    if (!ends) continue;
    const cut = trim(words.slice(0, k).map((x) => x.w));
    if (cut && labelRowWidth(cut) <= room) return cut;
  }
  return "";
}

/**
 * How many sources the deck cites, as its cover says (pass 2, item 3): the distinct sources its pages' source lines
 * name (and the cover's own), by key (assemble.ts sourceKeysOf: a URL, else the title), not by the name shown. 16 Nov: the cover counted the outline's material (its answer parts, 10 in both decks) while
 * the footers named 14 sources in one deck and 9 in the other.
 */
export function citedCount(lines: readonly (readonly string[])[]): number {
  return new Set(lines.flat().filter(Boolean)).size;
}

/** A page with its row's title and nothing else: the page keeps its place. */
function titleOnlyPage(
  facts: Facts,
  palette: ReturnType<typeof paletteOf>,
  row: Row,
  page: number,
  why: string
): Made {
  return {
    slide: assemblePage(
      { title: row.settled, label: "", html: "" },
      { facts, palette, rowTitle: row.settled, sources: row.sources },
      { drop: new Set() }
    ),
    outcome: { page, how: "title only", failures: [], why },
  };
}

/** How many figure failures a page still has: the hard ones, which the last resort acts on. */
const hardCount = (a: Pick<Assembled, "failures">) => a.failures.filter((f) => !f.soft).length;

/**
 * The first reply is kept over the fix round's only when the fix round's has more hard figure failures; otherwise the
 * fix round's reply is the page (soft findings never decide it).
 */
export function keepFirst(
  first: Pick<Assembled, "failures"> | null,
  second: Pick<Assembled, "failures"> | null
): boolean {
  if (!first || !second || first === second) return false;
  return hardCount(second) > hardCount(first);
}

/** A page's outcome with how its body fits and the ground it stands on. */
const withFit = (made: Made): Made => {
  const { chartMiss: _was, ...outcome } = made.outcome;
  return {
    ...made,
    outcome: {
      ...outcome,
      fit: made.slide.fit,
      ground: made.slide.ground,
      ...(made.slide.chartMiss ? { chartMiss: made.slide.chartMiss } : {}),
    },
  };
};

/**
 * One page: the call, the check, at most one fix round, then the last resort. Throws only when the job was stopped or
 * the call failed outright; the caller hands every other outcome over as a page.
 */
export async function writePage(
  ctx: DeckContext,
  i: number,
  written: readonly (Written | null)[],
  /**
   * A page changed by asking (change.ts): the page as it stands (its words as the analyst left them) and the change, in
   * their words, the writer's turn after the page's own messages. Absent: a page written fresh.
   */
  start?: { env: Envelope; ask: string }
): Promise<Made> {
  const { tally, facts, signal } = ctx;
  const m = { rows: ctx.rows, i, palette: ctx.palette };
  const row = m.rows[m.i]!;
  const page = m.i + 2;
  const tokens = htmlTokens();
  const words = buildLines();
  const pageOf = (env: Envelope, drop?: ReadonlySet<string>) =>
    assemblePage(
      env,
      {
        facts,
        palette: m.palette,
        rowTitle: row.settled,
        sources: row.sources,
        ...typedOf(row),
        ...(ctx.pictures ? { pictures: ctx.pictures } : {}),
        ...typeIn(ctx, m.i),
        ...checkIn(ctx),
        // A page changed by asking follows the ask: it is never held to its row's chart kind.
        ...(start ? {} : chartIn(ctx, m.i)),
      },
      drop ? { drop } : {}
    );
  type Reply = { env: Envelope; text: string } | { error: string; text: string };
  /** What the writer of a page changed by asking said it could not do (the fix round's own, when it gives one). */
  let notDone: string | null = null;
  /** A page changed by asking carries it in its outcome; a new page never does. */
  const said = (made: Made): Made =>
    start && notDone ? { ...made, outcome: { ...made.outcome, notDone } } : made;
  const ask = async (msgs: Msg[]): Promise<Reply> => {
    try {
      const r = await tally.ask(msgs, tokens, ctx.write);
      if (start) notDone = notDoneOf(r.data, facts) ?? notDone;
      const e = envelopeOf(r.data);
      return "env" in e
        ? { env: signedEnv(row, e.env, facts, keptBy(ctx.signedKept, i)), text: r.text }
        : { error: e.error, text: r.text };
    } catch (err) {
      if (!signal.aborted && err instanceof JSONReplyError)
        return { error: checkLines().not_json, text: "" };
      throw err;
    }
  };
  const asked: Msg[] = [
    ...pageMessages(
      facts,
      ctx.reader,
      ctx.rows,
      i,
      ctx.plan,
      written,
      ctx.pictureOf?.(i),
      ctx.sentence?.written,
      !start,
      ctx.newDeck,
      ctx.sheet
    ),
    ...(start
      ? [
          { role: "assistant" as const, content: JSON.stringify(start.env) },
          { role: "user" as const, content: start.ask },
        ]
      : []),
  ];
  let first: Reply;
  try {
    first = await ask(asked);
  } catch (err) {
    if (err instanceof LimitStop && !signal.aborted)
      return titleOnlyPage(facts, m.palette, row, page, fill(words.why_limit, { limit: err.why }));
    throw err;
  }
  let env = "env" in first ? first.env : null;
  let built = env ? pageOf(env) : null;
  // fix-charter-r5, fix-1411: a change that took a chart out leaves the page laid out around it (an empty column or band
  // the fit need not see: the column beside it can still fill the box's height), or took out a chart it did not ask to.
  // The one fix round gets one line for either: re-lay the page if the change asked for it, put the chart back if not.
  // The writer has the ask in its turn and decides; code neither guesses the ask nor refuses the reply (keepFirst only).
  // A chart turned into a table is no exhibit taken out: charts and tables are counted together. The line is the
  // round's input only: it never goes onto a page (built, raw, the outcome's failures), so step D never reads it.
  const takenFrom = (e: Envelope) => (start ? exhibitsIn(start.env.html) - exhibitsIn(e.html) : 0);
  const taken = env ? takenFrom(env) : 0;
  // fix-walk-1207 F: a change can keep the count and still swap the chart ("take the chart out" came back with a chart
  // of other figures): code compares the figures the charts draw, and the round hears of it with the same choice.
  const swappedFrom = (e: Envelope) => (start ? chartsSwapped(start.env, e) : 0);
  const swapped = env && taken <= 0 ? swappedFrom(env) : 0;
  const chartLine =
    taken > 0
      ? fill(checkLines().chart_taken_out, { n: String(taken) })
      : swapped > 0
        ? fill(checkLines().chart_swapped, { n: String(swapped) })
        : null;
  const chartOut =
    (n: number, round: NonNullable<PageOutcome["chartOut"]>["round"], swap = false) =>
    (made: Made): Made =>
      n > 0
        ? {
            ...made,
            outcome: {
              ...made.outcome,
              chartOut: { n, round, ...(swap ? { swap: true as const } : {}) },
            },
          }
        : made;
  /** What the round did about the exhibits taken out (fix-1408-followup S1): set as the round goes. */
  let round: NonNullable<PageOutcome["chartOut"]>["round"] = "failed";
  // A hint or a fault in code's own drawing never sends a page to the paid fix round on its own, and never reaches the
  // writer: the reviewer reads the hints (look.ts), the job's record the rest. A type finding reaches the writer when a
  // round runs, but never causes one (assemble.ts "type").
  const pageFailures = built
    ? forWriter(built).map((f) => f.text)
    : ["error" in first ? first.error : ""];
  const failures = chartLine ? [...pageFailures, chartLine] : pageFailures;
  if (built && !needsRound(built) && !chartLine)
    return said(
      withFit({
        slide: built,
        outcome: { page, how: "ok", failures: [] },
        env: env!,
        raw: built,
      })
    );

  // The one fix round. Its reply is the page unless it has more hard figure failures than the first (keepFirst).
  const firstBuilt = built;
  /** N4: when the first reply gave no page, the round's reply is the first that parsed: its exhibits are counted. */
  let lateTaken = 0;
  /** The page's chartOut, once the round is over: no round was left when the round's reply was the first to parse. */
  const told = () =>
    taken > 0
      ? chartOut(taken, round)
      : swapped > 0
        ? chartOut(swapped, round, true)
        : chartOut(lateTaken, "none");
  try {
    const second = await ask([
      ...asked,
      { role: "assistant", content: first.text || "{}" },
      { role: "user", content: `${pageLines().fix}\n- ${failures.join("\n- ")}` },
    ]);
    if ("env" in second && !env) lateTaken = takenFrom(second.env);
    // fix-walk-1207 F: told to re-lay without the chart or to put it back as it was, a reply that puts a chart of other
    // figures in its place does neither: it is refused, and the first reply (the chart taken out) stands.
    const otherChart =
      "env" in second && taken > 0 && start && env
        ? chartsOfOtherFigures(start.env, second.env) > chartsOfOtherFigures(start.env, env)
        : false;
    if (otherChart) round = "swapped";
    else if ("env" in second) {
      // fix-1411: for the log only. The writer chose: fewer exhibits than the page had is a re-lay, as many is a restore.
      if (taken > 0) round = takenFrom(second.env) > 0 ? "relaid" : "kept";
      // fix-walk-1207 F: a swap's round: "kept" only when the page's own chart is back (its figures charted again);
      // the chart of other figures kept, or no chart at all, is the writer's choice ("relaid").
      if (swapped > 0) round = start && chartsGone(start.env, second.env) === 0 ? "kept" : "relaid";
      env = second.env;
      built = pageOf(env);
      if (!needsRound(built))
        return said(
          told()(
            withFit({
              slide: built,
              outcome: { page, how: "fixed", failures: pageFailures },
              env,
              raw: built,
            })
          )
        );
    }
  } catch (err) {
    // A stop throws; a cost or time limit, or a host that failed the fix round, keeps the first reply, trimmed.
    if (signal.aborted) throw err;
  }
  // The last resort: a sentence or chart cell still holding a failing figure goes, the page stays. A soft finding (fit,
  // a unit typed that is not the figure's own, a kicker) removes nothing: a body still too tall is drawn smaller.
  if (!env || !built) return titleOnlyPage(facts, m.palette, row, page, words.why_reply);
  if (keepFirst(firstBuilt, built) && "env" in first) {
    env = first.env;
    built = firstBuilt!;
    if (round !== "swapped") round = "failed";
  }
  const hard = built.failures.some((f) => !f.soft);
  const left = forWriter(built).map((f) => f.text);
  // fix-1408-followup (S1): a page sent to the round by the chart line alone (a type finding never sends one), whose round
  // failed or lost to the first reply (keepFirst), kept its first reply as it came: nothing was fixed, and it says so.
  return said(
    told()(
      lastResort(env, built, {
        page,
        how: hard ? "trimmed" : !chartLine || built.failures.some(sendsRound) ? "fixed" : "ok",
        failures: left,
      })
    )
  );

  /**
   * The one deletion, and nothing else: a sentence or chart cell that holds a failing figure reference goes, the page
   * stays as written; a body still too tall is drawn smaller, down to the floor (fit.ts FIT_FLOOR). The page before it
   * goes with it (raw), for step D's look, after which the deletion is made again on the page as it then is.
   */
  function lastResort(e: Envelope, b: Assembled, outcome: PageOutcome): Made {
    return settled(ctx, i, e, b, outcome);
  }
}

/** A page with the one deletion applied to its reply's failing figures (dropSetOf), and its fit in its outcome. */
export function settled(
  ctx: DeckContext,
  i: number,
  env: Envelope,
  raw: Assembled,
  outcome: PageOutcome
): Made {
  const row = ctx.rows[i]!;
  const slide = assemblePage(
    env,
    {
      facts: ctx.facts,
      palette: ctx.palette,
      rowTitle: row.settled,
      sources: row.sources,
      ...typedOf(row),
      ...(ctx.pictures ? { pictures: ctx.pictures } : {}),
      ...typeIn(ctx, i),
      ...chartIn(ctx, i),
      ...checkIn(ctx),
    },
    { drop: dropSetOf(raw.failures) }
  );
  return withFit({ slide, outcome, env, raw });
}

/**
 * A fix call's messages: the page's own messages (the plan, the slides written, its facts and example), its current
 * JSON, then what to fix: code's lead and the issues as lines, or step D's own turn (the look's issues, code's measures
 * and, for a fixer that reads images, the page as drawn).
 */
function fixMessages(
  ctx: DeckContext,
  i: number,
  current: Envelope,
  issues: readonly string[] | { ask: ContentPart[] },
  written: readonly (Written | null)[]
): Msg[] {
  // fix-walk-1207 F: a page changed by asking: its fixer reads the ask first (step D's look reads the stale plan row).
  const asked = ctx.asked?.has(i) ? ctx.asks?.get(i)?.trim() : undefined;
  const changed = asked ? `${fill(pageLines().asked_change, { change: asked })}\n` : "";
  const withAsk = (parts: ContentPart[]): ContentPart[] =>
    changed ? [{ type: "text", text: changed.trim() }, ...parts] : parts;
  return [
    ...pageMessages(
      ctx.facts,
      ctx.reader,
      ctx.rows,
      i,
      ctx.plan,
      written,
      ctx.pictureOf?.(i),
      ctx.sentence?.written,
      !ctx.asked?.has(i),
      ctx.newDeck,
      ctx.sheet
    ),
    { role: "assistant", content: JSON.stringify(current) },
    {
      role: "user",
      content:
        "ask" in issues
          ? withAsk(issues.ask)
          : `${changed}${pageLines().fix}\n- ${issues.join("\n- ")}`,
    },
  ];
}

/**
 * Step D's fixer: one page fixed against a list of issues (the look's, or code's), on the fixer's model, from the
 * page's current reply (fixMessages). Returns the page as the reply assembles (no last resort, no keep-better: the
 * caller ranks the versions), or null when the reply is no page's JSON. Throws as writePage's calls do.
 */
export async function fixPage(
  ctx: DeckContext,
  i: number,
  current: Envelope,
  issues: readonly string[] | { ask: ContentPart[] },
  written: readonly (Written | null)[]
): Promise<{ env: Envelope; slide: Assembled } | null> {
  const row = ctx.rows[i]!;
  let data: unknown;
  try {
    data = (
      await ctx.tally.ask(fixMessages(ctx, i, current, issues, written), htmlTokens(), ctx.fix)
    ).data;
  } catch (err) {
    if (!ctx.signal.aborted && err instanceof JSONReplyError) return null;
    throw err;
  }
  const e = envelopeOf(data);
  if (!("env" in e)) return null;
  const env = signedEnv(row, e.env, ctx.facts, keptBy(ctx.signedKept, i));
  return {
    env,
    slide: assemblePage(env, {
      facts: ctx.facts,
      palette: ctx.palette,
      rowTitle: row.settled,
      sources: row.sources,
      ...typedOf(row),
      ...(ctx.pictures ? { pictures: ctx.pictures } : {}),
      ...typeIn(ctx, i),
      ...chartIn(ctx, i),
      ...checkIn(ctx),
    }),
  };
}

/**
 * The order pages are written in: the first batch is two slides (with the cover, it sets the voice), then batches of
 * `size` (1 to 6). Every row is in exactly one batch, in order.
 */
export function batchesOf(n: number, size: number): number[][] {
  const s = Math.min(6, Math.max(1, Math.round(size)));
  const out: number[][] = [];
  const first = Math.min(2, n);
  if (first) out.push(Array.from({ length: first }, (_, k) => k));
  for (let k = first; k < n; k += s)
    out.push(Array.from({ length: Math.min(s, n - k) }, (_, j) => k + j));
  return out;
}

/**
 * The writing's count as the card shows it: the deck's slides as the card agreed them, the cover (drawn by code, so done
 * from the start) and a page a row (live 23 Nov: 25 agreed, and the counter read "of 24"). `written` pages are in. The
 * Sources page is code's, beyond the count, as the card said before Make.
 */
export const slidesDone = (written: number, rows: number): { done: number; total: number } => ({
  done: Math.min(rows, Math.max(0, written)) + 1,
  total: rows + 1,
});

/**
 * When the finishing step (the editor, the look and its fix rounds) must stop: setting:slides.look_time_ms after it
 * starts, and never later than that after the writing's own end. Calls already in flight finish after it.
 */
export const finishDeadline = (writeEnd: number, now: number): number =>
  Math.min(writeEnd, now) + lookTimeMs();

/** The tier's model for a simpleslides role. */
const roleModel = (
  tier: Tier,
  role: "slides_plan" | "slides_write" | "slides_fix" | "slides_look" | "slides_edit"
): ModelKey => modelFor(tier, role);

/* ── The job ────────────────────────────────────────────────────── */

/** A cost as the analyst reads it: "$0.02" (two places, never "$0"). */
const usdWords = (usd: number): string =>
  `$${Math.max(0.01, Math.round(usd * 100) / 100).toFixed(2)}`;

/** A title safe as a document's name. */
export const nameOf = (s: string) =>
  s
    .replace(/\s*:\s*/g, " - ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\\/*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || buildLines().untitled;

/**
 * A deck made from its outline as HTML pages. The same material, outline cut and refusals as makeSlidesFromChat
 * (document-agents/pptx.ts); a different maker and file.
 */
export async function makeSimpleSlidesFromChat(args: {
  title: string;
  sources: (signal: AbortSignal) => Promise<DeckSources>;
  answers: Record<string, string>;
  deps: AgentDeps;
}): Promise<AgentResult> {
  // G2: the whole job runs as its deck type (the card's, else the default): the prompts' lines and the limits read it;
  // and in its look (the card's, else classic): the kit every page is drawn and measured in reads it.
  return withDeckType(resolveDeckType(args.answers.deck_type ?? null), () =>
    withDeckLook(args.answers.look, () => makeDeck(args))
  );
}

async function makeDeck(args: {
  title: string;
  sources: (signal: AbortSignal) => Promise<DeckSources>;
  answers: Record<string, string>;
  deps: AgentDeps;
}): Promise<AgentResult> {
  const { deps, answers } = args;
  const title = answers.title?.trim() || args.title;
  // 3.5.16: a long deck in sections (or one whose analyst asked for sections, `sections`, CTO 5 Dec) gets an opener
  // before each and a summary at the end, in the room the rows leave
  // under the ceiling (never one of the rows asked for); they are rows from here on, each marked with what it is.
  const long = withLongDeckPages(
    outlineWithinCeiling(outlineOf(answers)),
    maxSlides(),
    answers.sections === "1"
  );
  const outline = long.rows;
  if (!outline.length) throw new AgentError(deckLines().nothing);
  deps.onStep(0);
  // Step D draws the pages once they are written: ask the renderer's health now, so the answer is fresh by then.
  slideRenderAvailable();
  const src = await args.sources(deps.signal);
  const read = deckMaterial(src, outline, title);
  const lost = read.rows.findIndex((r) => r.flag !== null);
  if (lost >= 0) throw new AgentError(fill(deckLines().row, { n: String(lost + 2) }));
  const input: FactsInput = {
    ...read.facts,
    // The simpledoc the rows draw on, by its own title: what a figure no citation names is traced to, never the deck.
    ...(src.report?.title?.trim() ? { docTitle: src.report.title.trim() } : {}),
    // The agreed outline is the storyline the slides follow, row by row (never a figure source).
    answer: read.rows.map((r, i) => `${i + 1}. ${r.title}`).join("\n"),
  };
  const look = answers.look;
  const facts = readFacts(title ? { ...input, title } : input, look);
  const palette = paletteOf(look);
  const reader = answers.reader?.trim() || null;
  const rows: Row[] = read.rows.map((r, i) => ({
    title: r.title,
    settled: settledTitle(r.title, facts, r.sources),
    sources: r.sources,
    ...(outline[i]?.message ? { message: outline[i]!.message } : {}),
    ...(outline[i]?.signed ? { own: true as const } : {}),
    ...(long.extras[i] ? { extra: long.extras[i]! } : {}),
  }));
  // fact-library (10 Dec): the deck's fact sheet, built once by code before the plan (fact-sheet.ts). The deck's answer
  // and the approved outline's titles (each slide's claim, as code settled it) state the figures that win a rivalry.
  const sheet = buildSheet(
    facts,
    rows,
    new Set([
      ...thesisFigures(answers.thesis, facts).map((f) => f.key),
      ...rows.flatMap((r) => r.settled.match(REF_TOKEN) ?? []),
    ])
  );
  if (sheet.rivals.length)
    deps.warn?.({ rivals: rivalsRecord(sheet) }, "simpleslides.sheet.rivals_dropped");
  // The sheet is frozen with the deck: stored by its own sha, which the kit names (CTO, 10 Dec).
  const sheetStored = sheetFile(sheet);
  const kitCheck = kitCheckFor(sheet, sheetStored.sha);
  const words = buildLines();
  const tier = deps.tier ?? DEFAULT_TIER;
  const models = {
    plan: roleModel(tier, "slides_plan"),
    write: roleModel(tier, "slides_write"),
    fix: roleModel(tier, "slides_fix"),
    look: roleModel(tier, "slides_look"),
    edit: roleModel(tier, "slides_edit"),
  };

  const tally = new Tally({
    model: deps.model,
    slideModel: models.write,
    signal: deps.signal,
    onSpend: deps.onSpend,
    ...(deps.overBudget ? { overBudget: deps.overBudget } : {}),
  });
  /** No page call is made past this; the look and its fix rounds then have setting:slides.look_time_ms more. */
  const writeEnd = tally.now() + simpleslidesTimeMs(rows.length + 1);
  tally.deadline = writeEnd;

  // The cover, by code: page 1 (its kicker is the .pptx cover's Bench copy). Its sentence's figures are code's, with
  // their source line, like any page's. Until the plan is in it states the outline's thesis; then the planner's sentence
  // when it passes the same guard, else still the thesis.
  let sub = coverSubtitle(answers.thesis, facts);
  /** The sentence the cover states, as written (tokens for figures): the cover's written form (deck v2). */
  let sentence: string | null = answers.thesis ?? null;
  const date = dateWords(new Date(tally.now()));
  // While the pages are being written the deck's total is not known (the Sources pages code draws last, G1, are counted
  // like any other): the live marks carry the page number alone and the cover no count, so no number changes under the
  // reader. The stored deck is rebuildDeck's drawing, with the total (deck.ts rebuildAs).
  const marker = deckMarker(title);
  // Deck v2: every slide's id is minted once, here, and never changes (the card's pages and the stored deck share them).
  const coverId = newSlideId();
  const ids = rows.map(() => newSlideId());
  // The split cover's right side: one hero figure the sentence states (once a page has declared what it is), and the
  // meta rows. Drawn again when every page is in, with the sources the pages cite.
  const coverOf = (cited: number): SimpleSlide =>
    drawnCover({ id: coverId, title, facts, sub, reader, date, cited });
  // Until the pages are in, the sources their rows' figures cite; then the ones their source lines name (citedCount).
  let cover = coverOf(
    citedCount([
      sub?.sourceKeys ?? [],
      sourceKeysOf(
        [...facts.figures.values()]
          .filter((f) => rows.some((r) => r.sources.includes(f.sourceId)))
          .map((f) => f.key),
        facts
      ),
    ])
  );
  const css = houseCss(palette);
  const done: (SimpleSlide | null)[] = rows.map(() => null);
  /** Each page's sources, by what tells them apart (a URL, else the title): what the cover counts. */
  const named: string[][] = rows.map(() => []);
  const framed = (s: Assembled, i: number): SimpleSlide =>
    framedPage(s, { id: ids[i]!, page: i + 2, marker });
  const outcomes: PageOutcome[] = [];
  let plan: SimplePlan | null = null;
  const deckNow = (): SimpleDeck => ({
    kind: "simpleslides",
    v: 1,
    theme: look ?? "classic",
    title,
    css,
    // Each page with the faces it draws in, so the card's frames embed those alone (faces.ts).
    slides: [cover, ...done.filter((s): s is SimpleSlide => s !== null)].map((s) =>
      withFaces(css, s)
    ),
    ...(plan ? { plan } : {}),
  });
  const publish = () => {
    try {
      deps.onPages?.(deckNow());
    } catch {
      // The card shows the pages when it can; the deck is still made.
    }
  };
  publish();

  // The plan (step B): one call, checked; refused with a plain line when it cannot hold one slide per row.
  deps.onStep(1);
  tally.start("plan");
  try {
    plan = await planDeck(tally, {
      facts,
      reader,
      thesis: answers.thesis?.trim() || null,
      thesisOwn: answers.thesis_own === "1",
      rows: rows.map((r) => ({
        title: r.title,
        settled: r.settled,
        sources: r.sources,
        ...(r.message ? { message: r.message } : {}),
        ...(r.own ? { own: true as const } : {}),
        ...(r.extra ? { extra: r.extra } : {}),
      })),
      model: models.plan,
      sheet,
      ...(deps.warn ? { log: { warn: deps.warn } } : {}),
    });
  } catch (err) {
    tally.end();
    // The card reads the plain line; the job's failure log carries what the plan's check found (err.problems).
    if (err instanceof PlanRefused && !deps.signal.aborted)
      throw Object.assign(new AgentError(words.plan_failed), { problems: err.problems });
    throw err;
  }
  tally.end();
  const planned = plan.cover ? coverSubtitle(plan.cover, facts) : null;
  if (planned) {
    sub = planned;
    sentence = plan.cover ?? null;
    cover = coverOf(
      citedCount([
        sub.sourceKeys,
        sourceKeysOf(
          [...facts.figures.values()]
            .filter((f) => rows.some((r) => r.sources.includes(f.sourceId)))
            .map((f) => f.key),
          facts
        ),
      ])
    );
  }
  publish();

  // Pictures (23 Nov): what the plan asked Moe to draw (the cover's and its rows', at most the Bench's count; the plan's
  // check holds it), each with its id now. They are drawn while the pages are written; a page places its picture by id
  // (the writer is told it), and one that could not be drawn is taken out of its slot when the deck is drawn at the end.
  const asks: { id: string; what: string; row: number | null }[] = [];
  if (picturesAllowed() > 0) {
    if (plan.coverPicture) asks.push({ id: newPictureId(), what: plan.coverPicture, row: null });
    plan.rows.forEach((r, i) => {
      if (r.picture) asks.push({ id: newPictureId(), what: r.picture, row: i });
    });
    asks.splice(picturesAllowed());
  }
  const pictureIds = new Set(asks.map((a) => a.id));
  const drawing: Promise<DrawnPicture[]> = asks.length
    ? (async () => {
        // Metered on the tally in whatever step runs (the cap counts it); the job's record has its own line (below).
        const out = await Promise.all(
          asks.map((a) =>
            drawSlidePicture({
              what: a.what,
              tally,
              signal: deps.signal,
              // The bench's free stub (MOE_IMAGE_STUB=1), as the chat's drawer uses it.
              ...(process.env.MOE_IMAGE_STUB === "1" ? { generate: stubGenerate } : {}),
            })
          )
        );
        return out;
      })()
    : Promise.resolve([]);
  // A Stop while drawing is the job's to report; until it is awaited, nothing is left unhandled.
  drawing.catch(() => undefined);

  const ctx: DeckContext = {
    tally,
    facts,
    reader,
    rows,
    plan,
    palette,
    signal: deps.signal,
    write: { model: models.write, effort: writeEffort() },
    fix: { model: models.fix, effort: writeEffort() },
    pictures: pictureIds,
    pictureOf: (i) => {
      const a = asks.find((x) => x.row === i);
      return a ? { id: a.id, what: a.what } : null;
    },
    // The sentence the cover states (the planner's when it passed the cover's guard, else the thesis), as written and
    // as drawn.
    sentence:
      sentence?.trim() && sub ? { written: sentence.trim(), shown: seenTitle(sub.html) } : null,
    signedKept: new Map(),
    check: writerCheck(kitCheck, facts)!,
    sheet,
    newDeck: true,
  };

  deps.onStep(2);
  tally.start("write");
  const progress = (n: number) => {
    const p = slidesDone(n, rows.length);
    deps.onProgress?.({
      ...p,
      label: fill(words.progress, { done: String(p.done), total: String(p.total) }),
    });
  };
  progress(0);
  let finished = 0;
  let failedCalls = 0;
  let firstError: unknown = null;
  /** Each page as made (step D starts from these), and what later pages read of it. */
  const asMade: (Made | null)[] = rows.map(() => null);
  const written: (Written | null)[] = rows.map(() => null);
  for (const batch of batchesOf(rows.length, batchSize())) {
    if (deps.signal.aborted) throw new Error("stopped");
    // Every page of a batch reads the same slides already written: the batches before it.
    const before = [...written];
    await Promise.all(
      batch.map(async (i) => {
        let made: Made;
        try {
          made = await writePage(ctx, i, before);
        } catch (err) {
          if (deps.signal.aborted) throw err;
          failedCalls += 1;
          firstError ??= err;
          // A call that failed outright (the host down): the page keeps its place with its row's title.
          made = titleOnlyPage(facts, palette, rows[i]!, i + 2, words.why_failed);
        }
        asMade[i] = made;
        // Wave 1's log line, kept: the page as written still places no chart of its row's kind (its outcome's chartMiss,
        // after the fix round; fix-charter-charts A).
        const miss = made.outcome.chartMiss;
        if (miss) deps.warn?.({ page: i + 2, ...miss }, "simpleslides.page.chart_kind_mismatch");
        // fix-chart-density-2 (item 4): a thin chart on the page as written (the reviewer reads it as a hint too).
        for (const [chart, { data }] of Object.entries(made.slide.chartData ?? {})) {
          const thin = thinChart(data, facts);
          if (thin)
            deps.warn?.(
              { page: i + 2, chart, planned: plan?.rows[i]?.chart ?? null, ...thin },
              "simpleslides.page.thin_chart"
            );
        }
        // Later pages read a page as its model wrote it, unless a line of it failed its figure check (a typed figure the
        // next page would copy): then, like a page with no reply, its row's settled title only.
        written[i] =
          made.env && made.outcome.how !== "trimmed"
            ? { title: made.env.title, html: made.env.html }
            : { title: rows[i]!.settled };
        done[i] = framed(made.slide, i);
        named[i] = made.slide.sourceKeys;
        outcomes.push(made.outcome);
        finished += 1;
        // The pages first, then the count the card refetches them on, so the card never reads one behind.
        publish();
        progress(finished);
      })
    );
  }
  tally.end();
  // Nothing was written at all (every call failed): the job fails honestly, and is charged what it spent.
  if (rows.length > 0 && failedCalls === rows.length) throw firstError;

  cover = coverOf(citedCount([sub?.sourceKeys ?? [], ...named]));

  // The card shows the deck as finished: the cover's sources.
  publish();

  /**
   * The deck as stored and the job's result, from the pages as they are in `r` (the end of the job; and, with
   * setting:slides.early_open, the deck as written, saved before the finishing step: polish.ts). Code only.
   */
  const resultOf = (r: {
    asMade: readonly (Made | null)[];
    outcomes: PageOutcome[];
    pictures: Record<string, SimplePicture>;
    pictureFiles: NonNullable<AgentResult["pictures"]>;
    missed: Map<PictureMiss, number>;
    pictureUsd: number;
    coverPicture: string | undefined;
    look?: LookRecord;
    edit?: Awaited<ReturnType<typeof editDeck>>["record"];
  }): AgentResult => {
    const { asMade, outcomes, pictures, pictureFiles, missed, pictureUsd, coverPicture } = r;
    // Deck v2: the deck is kept as written (each page's reply and row, the cover's sentence, the plan by slide id) with
    // its material frozen beside it (the kit), and what is stored is code's drawing of that (deck.ts rebuildDeck): the
    // same guard, so any page can be drawn again later at no model cost and draws exactly as stored.
    const kit: SlideKit = {
      v: 1,
      input: title ? { ...input, title } : input,
      look: look ?? null,
      reader,
      ...(deckTypeNow() ? { deckType: deckTypeNow()!.id } : {}),
      // fact-library: the writer's checks this deck was made with, so its redraw drops what Make refused.
      check: kitCheck,
      // Looks engine: the look's record as this job drew with it, so a later Bench edit never restyles the deck.
      ...(look && look !== DEFAULT_LOOK && lookNow()?.id === look
        ? { lookRecord: lookNow()!.rec }
        : {}),
      // Looks S7: a workspace look's template logo, frozen with its record (deck.ts SlideKit.lookLogo).
      ...(look && lookNow()?.id === look && scopeLogoOf(look)
        ? { lookLogo: scopeLogoOf(look) }
        : {}),
    };
    const kitFile = kitBytes(kit);
    // Logged as every redraw that is saved is: a source mark that disagrees, a title's marks left off.
    const rebuilt = warnSourceFaults(
      rebuildDeck(
        writtenDeck({
          title,
          theme: look ?? "classic",
          kitSha: kitFile.sha,
          cover: {
            id: coverId,
            form: { sentence, date, ...(coverPicture ? { picture: coverPicture } : {}) },
          },
          pages: rows.map((row, i) => ({
            id: ids[i]!,
            env: asMade[i]?.env ?? titleOnlyEnv(row),
            row: {
              title: row.title,
              settled: row.settled,
              sources: [...row.sources],
              ...(row.message ? { message: row.message } : {}),
            },
            ...(plan?.rows[i] ? { plan: plan.rows[i] } : {}),
          })),
          ...(plan?.cover ? { planCover: plan.cover } : {}),
          sourcesId,
          pictures,
        }),
        kit
      ),
      deps.warn
    );
    const deck = rebuilt.deck;
    // The slides the analyst asked for: the cover and a page a row (the Sources slide is code's, beyond the outline).
    const asked = simpleDeckPages(deck).length + 1;
    // The record and the flags read the pages as stored: each page's fit and ground as the rebuild drew it.
    for (const o of outcomes) {
      const drawn = rebuilt.pages.get(ids[o.page - 2]!);
      if (drawn) Object.assign(o, { fit: drawn.fit, ground: drawn.ground });
      const checked = rebuilt.checked.get(ids[o.page - 2]!);
      const info = checked ? infoOf(checked) : [];
      if (info.length) o.info = info;
    }
    // The deck's size: its slides (the cover and a page a row, the count the card agreed), and apart from them the
    // Sources pages code draws after them (deck.ts). 23 Nov walk: the card read "10 agreed · 12 made" because the made
    // count took in the 2 Sources pages; the page marks still count every page shown ("12 / 12").
    const sourcePages = deck.slides.filter((s) => s.end === "sources").length;
    const made = deck.slides.length - sourcePages;
    const size = { slides: made, sources: sourcePages };
    outcomes.sort((a, z) => a.page - z.page);
    const trimmed = outcomes.filter((o) => o.how === "trimmed").map((o) => o.page);
    const bare = outcomes.filter((o) => o.how === "title only").map((o) => o.page);
    const pages = (ps: readonly number[]) => ps.join(", ");
    // The figure check (28 Nov, types T5 and T4): each cited figure the pages show, looked up in the text stored for the
    // source it cites. It only says what it finds (figureCheckLine); it never changes a page.
    const figureCheck = checkDeckFigures({
      facts,
      pages: rows.flatMap((_, i) => {
        const drawn = rebuilt.pages.get(ids[i]!);
        return drawn
          ? [{ slide: i + 2, refs: drawn.refs, typedTitle: typedTitleText(drawn.titleHtml) }]
          : [];
      }),
      sourceOf: deckSourceOf(input.citations ?? [], src.sessionSources, (n) =>
        citedSource(n, facts)
      ),
    });
    const figureNote = figureCheckLine(figureCheck);
    // Title-only pages grouped by their own reason (a limit, no usable reply, a failed call), each said once.
    const whys = [...new Set(outcomes.filter((o) => o.how === "title only").map((o) => o.why))];
    const bareLines = whys.map((why) => {
      const ps = outcomes.filter((o) => o.how === "title only" && o.why === why).map((o) => o.page);
      return fill(ps.length > 1 ? words.bare_many : words.bare_one, {
        pages: pages(ps),
        why: why ?? words.why_reply,
      });
    });
    // A list of sources longer than the one Sources page holds: it says how many more, and so does the result line.
    const sourcesLeft = rebuilt.sourcesLeft
      ? fill(words.sources_left, { n: String(rebuilt.sourcesLeft) })
      : "";
    // 28 Nov (live walk S6): a title the analyst wrote that the deck does not show as written, named in one plain line
    // each (the .pptx path's titleNote). Since 29 Nov code places their words on the page (signedEnv), so what is left to
    // say is a figure: one of theirs drawn as the one its sources state is named as that swap (live walk C5: 23% drawn as
    // 22%, unsaid), and one no fact traces, taken out, is named as left out.
    const ownNote = titleNote(
      rows.flatMap((row, i) =>
        row.own
          ? [
              {
                page: i + 2,
                signed: row.title,
                // The title as drawn (its figures printed, worked figures included), not the writer's tokens.
                built: asMade[i] ? seenTitle(asMade[i]!.slide.titleHtml) : row.settled,
              },
            ]
          : []
      ),
      facts,
      words.own_figure
    );
    // 29 Nov (review of #1359): never a silent revert: pages whose edit changed their claim or names are said. The deck
    // as written (setting:slides.early_open) has had no edit yet: none.
    const keptWriter = r.edit ? editKeptWriter(r.edit) : [];
    const keptLine = keptWriter.length
      ? fill(keptWriter.length > 1 ? words.edit_kept_many : words.edit_kept_one, {
          pages: pages(keptWriter),
        })
      : "";
    // 29 Nov: the slides whose signed title code put back over the one a model returned (signedEnv), said once: code
    // flags what it placed, it never overrides in silence. None when every model kept their words.
    const replacedPages = [...(ctx.signedKept?.keys() ?? [])]
      .sort((a, z) => a - z)
      .map((i) => i + 2);
    const signedLine = replacedPages.length
      ? fill(replacedPages.length > 1 ? words.own_kept_many : words.own_kept_one, {
          pages: pages(replacedPages),
        })
      : "";
    const line = [
      deckSize(words.made, words.made_sources, size),
      ownNote ?? "",
      keptLine,
      signedLine,
      sourcesLeft,
      trimmed.length
        ? fill(trimmed.length > 1 ? words.trimmed_many : words.trimmed_one, {
            pages: pages(trimmed),
          })
        : "",
      ...bareLines,
      figureNote,
      // What Moe's pictures cost, and any it could not draw (the deck's own words, with its spend).
      Object.keys(pictures).length
        ? fill(Object.keys(pictures).length > 1 ? words.pictures_many : words.pictures_one, {
            n: String(Object.keys(pictures).length),
            usd: usdWords(pictureUsd),
          })
        : "",
      ...[...missed].map(([why, n]) =>
        fill(words.pictures_missed, {
          n: String(n),
          why:
            why === "check"
              ? words.picture_why_check
              : why === "limit"
                ? words.picture_why_limit
                : words.picture_why_down,
        })
      ),
    ]
      .filter(Boolean)
      .join(" ");
    // A body drawn smaller than the fix round's threshold (about 14px text), or too tall even at its smallest, is worth a
    // look too.
    const over = outcomes
      .filter((o) => o.fit && (o.fit.scale < FIX_SCALE || o.fit.wide))
      .map((o) => o.page);
    const worth = [...new Set([...trimmed, ...bare, ...over])].sort((a, z) => a - z);
    return {
      bytes: Buffer.from(JSON.stringify(deck)),
      fileName: nameOf(title),
      mime: SIMPLESLIDES_MIME,
      documentFormat: "simpleslides",
      units: deckSize(words.units, words.units_sources, size),
      flags: [
        ...(worth.length ? [fill(words.flag, { pages: pages(worth) })] : []),
        ...(sourcesLeft ? [sourcesLeft] : []),
        ...(figureNote ? [figureNote] : []),
        ...(keptLine ? [keptLine] : []),
        ...(signedLine ? [signedLine] : []),
      ],
      summary: deckSize(words.summary, words.summary_sources, size),
      resultLine: line.slice(0, 600),
      // The same line on the made deck's card (live walk C5: the result line is the bench's, never the card's).
      ...(ownNote ? { titlesLine: ownNote.slice(0, 600) } : {}),
      kit: kitFile,
      // fact-library: the deck's fact sheet, stored by the job under its workspace, by the sha its kit names.
      sheet: sheetStored,
      ...(pictureFiles.length ? { pictures: pictureFiles } : {}),
      outcome: {
        deck: "simpleslides",
        // The deck's fact sheet: its size, and every rival code dropped and why (contract 3.4).
        sheet: { rows: sheet.rows.length, notes: sheet.notes, rivals: rivalsRecord(sheet) },
        asked,
        made,
        // The Sources pages after them, not in `made`.
        sources: sourcePages,
        pages: outcomes,
        facts: [...facts.factLog.values()].slice(0, 200),
        // The figure check's counts (the rate we measure) and what it named, for us; the result line says the notes.
        figureCheck: { ...figureCheckRecord(figureCheck), notes: figureCheck.notes.slice(0, 50) },
        timings: tally.timings,
        // Step D's record, for us only (never the card, the flags or the result line).
        ...(r.look !== undefined ? { look: r.look } : {}),
        // The editor's record, for us only: what it changed and what code turned back.
        ...(r.edit !== undefined ? { edit: r.edit } : {}),
        // 29 Nov: each signed title code put back, with the titles the models returned for it (for the Bench).
        ...(replacedPages.length
          ? {
              signedKept: [...ctx.signedKept!].map(([i, returned]) => ({
                page: i + 2,
                signed: rows[i]!.title,
                returned: returned.slice(0, 5),
              })),
            }
          : {}),
        // The pictures asked for, drawn and missed, and what they cost (for us; the result line says it too).
        ...(asks.length
          ? {
              pictures: {
                asked: asks.length,
                drawn: Object.keys(pictures).length,
                usd: Math.round(pictureUsd * 10000) / 10000,
                missed: Object.fromEntries(missed),
              },
            }
          : {}),
      },
      trace: tally.timings.map((t) => ({
        step: t.step,
        usd: t.usd,
        ms: t.ms,
        model: t.model ?? models.write,
        note: `${t.calls} calls${t.note ? `; ${t.note}` : ""}`,
      })),
    };
  };

  // The Sources slide's id, minted once: the deck saved early and the finished deck share every slide's id.
  const sourcesId = newSlideId();

  // Deck latency PR 2 (option A, setting:slides.early_open): the deck as written is saved now and opens, while the
  // finishing step below runs on; the job lays the finished slides over it only where nobody changed them (polish.ts).
  // Off, or with no one to save it (deps.onWritten), nothing here runs: today's path exactly.
  let early: AgentResult | null = null;
  if (deps.onWritten && earlyOpenOn()) {
    try {
      early = resultOf({
        asMade,
        // Its own copy: the result's record writes on each outcome, and the finished deck's are drawn again.
        outcomes: structuredClone(outcomes),
        pictures: {},
        pictureFiles: [],
        missed: new Map(),
        pictureUsd: 0,
        coverPicture: undefined,
      });
      deps.onWritten(early);
    } catch (err) {
      early = null;
      deps.warn?.({ err: String(err) }, "simpleslides: the written deck was not saved early");
    }
  }

  const polish = async (): Promise<AgentResult> => {
    // The card's last step: the editor, then step D's look and its fix rounds (nothing about either reaches the card). The
    // one deletion is made again afterwards on every page the loop changed.
    deps.onStep(3);
    // The finishing step has setting:slides.look_time_ms from when it starts, never more (live 23 Nov: it also had what the
    // writing left of its own time, so a deck written early sat at "Finishing the slides" 10 minutes and more).
    tally.deadline = finishDeadline(writeEnd, tally.now());
    // The running line says what the step is doing (words in copy:slides.BUILD_LINES doing_*).
    deps.onDoing?.(words.doing_edit);
    // The editor (edit.ts): the written pages' wording tightened in one call before the look, so the look reads the edited
    // deck. Only a page whose figures all pass is edited, and only an edit code's check holds is kept.
    const editable: EditPage[] = [];
    asMade.forEach((m, i) => {
      if (m?.env && m.raw && !m.raw.failures.some((f) => !f.soft))
        editable.push({
          i,
          page: i + 2,
          env: m.env,
          built: m.raw,
          ...(rows[i]?.own ? { ownTitle: true as const } : {}),
        });
    });
    const edited = await editDeck({
      tally,
      signal: deps.signal,
      tier,
      model: models.edit,
      pages: editable,
      assemble: (p, env) =>
        assemblePage(signedEnv(rows[p.i]!, env, facts), {
          facts,
          palette,
          rowTitle: rows[p.i]!.settled,
          sources: rows[p.i]!.sources,
          pictures: pictureIds,
          ...typeIn(ctx, p.i),
          ...chartIn(ctx, p.i),
          ...checkIn(ctx),
        }),
      ...(deps.budget ? { budget: deps.budget } : {}),
      deadline: tally.deadline,
    });
    for (const k of edited.kept) {
      const made = settled(
        ctx,
        k.p.i,
        signedEnv(rows[k.p.i]!, k.env, facts, keptBy(ctx.signedKept, k.p.i)),
        k.built,
        asMade[k.p.i]!.outcome
      );
      asMade[k.p.i] = made;
      done[k.p.i] = framed(made.slide, k.p.i);
      named[k.p.i] = made.slide.sourceKeys;
    }
    if (edited.kept.length) {
      outcomes.splice(
        0,
        outcomes.length,
        ...asMade.filter((m): m is Made => !!m).map((m) => m.outcome)
      );
      cover = coverOf(citedCount([sub?.sourceKeys ?? [], ...named]));
      publish();
    }
    const looked = await lookAtDeck({
      ctx,
      deps,
      doing: (phase, n) => deps.onDoing?.(fill(words[`doing_${phase}`], { n: String(n) })),
      css,
      tier,
      model: models.look,
      asMade,
      // The reviewer's count is the slides it reads about: the cover and the pages (the Sources slide is code's).
      total: rows.length + 1,
      frame: (i, s) => framed(s, i).html,
    });
    for (const p of looked.pages) {
      const was = asMade[p.i]!;
      if (p.env === was.env) continue;
      const hard = p.built.failures.some((f) => !f.soft);
      const made = settled(ctx, p.i, p.env, p.built, {
        page: p.page,
        how: hard ? "trimmed" : "fixed",
        failures: [...was.outcome.failures, ...forWriter(p.built).map((f) => f.text)],
      });
      asMade[p.i] = made;
      done[p.i] = framed(made.slide, p.i);
      named[p.i] = made.slide.sourceKeys;
    }
    if (looked.pages.some((p) => p.env !== looked.before.get(p.i))) {
      outcomes.splice(
        0,
        outcomes.length,
        ...asMade.filter((m): m is Made => !!m).map((m) => m.outcome)
      );
      cover = coverOf(citedCount([sub?.sourceKeys ?? [], ...named]));
      publish();
    }

    // The pictures: every draw is in by now (or failed). A page's slot whose picture did not come is taken out when the
    // deck is drawn below (its id is not the deck's).
    const drawn = await drawing;
    const pictures: Record<string, SimplePicture> = {};
    const pictureFiles: NonNullable<AgentResult["pictures"]> = [];
    const missed = new Map<PictureMiss, number>();
    let pictureUsd = 0;
    asks.forEach((a, k) => {
      const d = drawn[k];
      if (d?.ok) {
        pictures[a.id] = pictureRecord(d.pic, "moe", a.what);
        if (!pictureFiles.some((f) => f.sha === d.pic.sha))
          pictureFiles.push({ sha: d.pic.sha, mime: d.pic.mime, bytes: d.pic.bytes });
        pictureUsd += d.usd;
      } else if (d) missed.set(d.why, (missed.get(d.why) ?? 0) + 1);
    });
    const coverPicture = asks.find((a) => a.row === null && pictures[a.id])?.id;

    deps.onDoing?.(words.doing_save);
    return resultOf({
      asMade,
      outcomes,
      pictures,
      pictureFiles,
      missed,
      pictureUsd,
      coverPicture,
      look: looked.record,
      edit: edited.record,
    });
  };
  if (!early) return polish();
  try {
    return await polish();
  } catch (err) {
    // A late failure never loses the deck (rule 3): the deck as written stays, as when a check fails late today. A Stop
    // also lands here; the runner reads it from the job's row and ends the job stopped, the deck kept.
    deps.warn?.(
      { err: String(err) },
      "simpleslides: the finishing step failed; the written deck stays"
    );
    return early;
  }
}

/**
 * Step D for one deck: the written pages (each with its reply; a title-only page has none to fix) handed to the look
 * and its fix rounds (look.ts) with this deck's renderer, fixer and limits. The renderer is the job's (tests) or the
 * slide-render service when it answers; without one the pages come back as written. A Stop throws.
 */
export async function lookAtDeck(a: {
  ctx: DeckContext;
  deps: AgentDeps;
  css: string;
  tier: Tier;
  model: ModelKey;
  asMade: readonly (Made | null)[];
  total: number;
  frame: (i: number, s: Assembled) => string;
  /** What the fixer reads of a slide not looked at (null in `asMade`): a change's untouched pages (change.ts). */
  others?: readonly (Written | null)[];
  /** The loop's phase as it starts, for the running line (look.ts LookDeps.doing). */
  doing?: LookDeps["doing"];
}): Promise<{ pages: LookPage[]; before: Map<number, Envelope>; record: LookRecord }> {
  const { ctx, deps } = a;
  const pages: LookPage[] = [];
  a.asMade.forEach((m, i) => {
    if (m?.env && m.raw) pages.push({ i, page: i + 2, env: m.env, built: m.raw, issues: null });
  });
  const before = new Map(pages.map((p) => [p.i, p.env]));
  // The renderer's own notes go to the look's record (ours only).
  const notes: string[] = [];
  const log = (msg: string, fields?: Record<string, unknown>) =>
    void notes.push(`${msg}${fields ? ` ${JSON.stringify(fields)}` : ""}`.slice(0, 300));
  if (!slideRenderAvailable())
    return {
      pages,
      before,
      record: lookSkipped(deps, pages.length, {
        ran: false,
        skipped: "renderer",
        how: [],
        rounds: [],
        left: [],
        found: [],
        notes: ["no renderer, or its last health check failed"],
      }),
    };
  /** What the fixer reads of the other slides: each as it stands now, a page still failing its figures by its title. */
  const writtenFor = (i: number): (Written | null)[] =>
    a.asMade.map((m, k) => {
      if (k === i) return null;
      if (!m) return a.others?.[k] ?? null;
      const p = pages.find((q) => q.i === k);
      const env = p?.env ?? m.env;
      const raw = p?.built ?? m.raw;
      return env && raw && !raw.failures.some((f) => !f.soft)
        ? { title: env.title, html: env.html }
        : { title: ctx.rows[k]!.settled };
    });
  const sees = !!(MODELS[ctx.fix.model ?? a.model] as { vision?: true }).vision;
  const record = await lookAndFix({
    tally: ctx.tally,
    signal: ctx.signal,
    model: a.model,
    facts: ctx.facts,
    brief: headLines(ctx.facts, ctx.reader),
    plan: ctx.plan.rows,
    sentence: ctx.sentence?.shown ?? null,
    total: a.total,
    pages,
    render: async (html) => {
      const got = await renderSlides(
        { css: a.css, slides: html.map((h) => ({ html: h })) },
        { signal: deps.signal, log }
      );
      return got ? got.map((g) => g.png) : null;
    },
    frame: (p, built) => a.frame(p.i, built),
    fix: (p, ask) => fixLookedPage(ctx, deps, p, ask, writtenFor(p.i)),
    fixWorstUsd: (p, ask) =>
      ctx.tally.worstUsd(
        fixMessages(ctx, p.i, p.env, { ask }, writtenFor(p.i)),
        htmlTokens(),
        ctx.fix
      ),
    fixSees: sees,
    rounds: fixRounds(a.tier),
    ...(a.doing ? { doing: a.doing } : {}),
    ...(deps.budget ? { budget: deps.budget } : {}),
    deadline: ctx.tally.deadline ?? Infinity,
  });
  return {
    pages,
    before,
    record: lookSkipped(deps, pages.length, { ...record, notes: [...notes, ...record.notes] }),
  };
}

/**
 * 3.5.1: a deck whose pages no model looked at (no renderer, the time or the cap reached first, no usable review) ships
 * as written, as before; code only flags it, in the job's log (`simpleslides.look_skipped`), so a deck made without
 * its review is seen, not assumed reviewed. The record is returned unchanged; nothing reaches the card.
 */
function lookSkipped(deps: Pick<AgentDeps, "warn">, pages: number, record: LookRecord): LookRecord {
  if (record.skipped)
    deps.warn?.(
      { skipped: record.skipped, pages, notes: record.notes.slice(0, 3) },
      "simpleslides.look_skipped"
    );
  return record;
}
