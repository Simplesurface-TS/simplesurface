/**
 * PowerPoint: the slide maker (slide-maker/) as a DocumentAgent on the job runner (LEAD-CONTRACT.md §4).
 *
 * One slide plan, two outputs: the preview goes to the card as soon as the plan is checked, the PowerPoint is built
 * from the same plan right after, with no extra click; the PDF is the Document Server's conversion of that file (the
 * workspace document's rendition). A new deck is made from the outline the analyst agreed on its card (decks S2): one
 * slide per row after the cover, drawn from Moe's own answers and simpledoc parts the row names (deck-material.ts). A
 * change to one slide refills that slide only, from the plan the file carries (slide-maker/plan-file.ts).
 *
 * Price (Joshua, 15 Oct): the quote is only the estimate shown before the run and the balance gate (planning plus each
 * slide's fill and review, plus the billing margin: the runner's price()). The analyst is charged what the job really
 * spent, capped at its hard budget (lib/file-jobs.ts jobCapUsd / chargeableUsd: 1.5× the estimate, where the job also
 * stops itself), plus the normal 20% margin that settle() adds. A file that ends with nothing charges nothing. The job
 * row keeps the true spend.
 *
 * A change to slides (decks S4) is made in place: the file is replaced, with its earlier version kept in file_versions
 * (deck-edit.ts, lib/file-jobs.ts).
 */
import { callLabel, clipValue, currentCallRecord } from "../moe-next/call-capture.js";
import { writeFileSync } from "node:fs";
import { deckSplit, JOB_RECORD_LABELS, type OfferQuestion } from "@simplesurface/shared";
import { recordingModel, type RecordedReply } from "../slide-maker/replay.js";
import { visualReview } from "../slide-maker/visual-review.js";
import { designCheckLines } from "../slide-maker/design-check.js";
import { normalizePptxMasterThemes } from "../lib/onlyoffice/normalize-pptx.js";
import {
  makeSlides,
  PPTX_MIME,
  defaultSlideModel,
  SLIDE_STEPS,
  type MakeResult,
  type MakerDeps,
  type SlidePlan,
} from "../slide-maker/index.js";
import {
  blendedPriceOf,
  DEFAULT_TIER,
  MODELS,
  modelFor,
  primaryPriceOf,
  type ModelKey,
  type Tier,
} from "../moe-next/models.js";
import { addDigestChars } from "../slide-maker/edit.js";
import { withPlan } from "../slide-maker/plan-file.js";
import type { FactsInput } from "../slide-maker/facts.js";
import { defineNumber, defineTable, defineText, fill } from "../moe-content/store.js";
import {
  addMaterial,
  deckMaterial,
  readsMaterial,
  type AddMaterial,
  type DeckSources,
  type OutlineIn,
} from "./deck-material.js";
import { deckEditOf, editDeck, listWords, type DeckEdit } from "./deck-edit.js";
import { agentKit } from "./skills.js";
import { withDeckThemeColours, withDeckThemeFont } from "./deck-theme.js";
import { paletteOf, slideTheme } from "../slide-maker/theme.js";
import {
  AgentError,
  type AgentDeps,
  type AgentResult,
  type DeckChange,
  type DocumentAgent,
  type FileHints,
} from "./types.js";
import { asLabBlocks, asLabSkeleton } from "../template-reader/lab-layout.js";
import { applyLabTemplateToOutline, capLabTemplate } from "../template-reader/lab-template.js";
import { labPaletteOf } from "../template-reader/template-look.js";
import { labFrameOf } from "../template-reader/template-frame.js";
import { libraryOf } from "../template-reader/lab-structure.js";
import { estimateSimpleSlidesUsd, simpleslidesOn } from "../simpleslides/switch.js";

export { SLIDE_STEPS };

/** Fewer words than this and a change to slides made from a simpledoc is refused as "too short" (1: only an empty one). */
const MIN_SLIDE_WORDS = 1;
const minSlideWords = defineNumber("setting:slides.min_report_words", MIN_SLIDE_WORDS);
/** The most slides one file holds (the live Bench's 40, 3 Nov). */
export const MAX_SLIDES = 40;
export const maxSlides = defineNumber("setting:slides.max_slides", MAX_SLIDES);

/**
 * Provider cost of a slide set on DeepSeek V4 Pro (Together): 4¢ for planning plus 1.6¢ a slide (its fill, a share of
 * the fix rounds, the visual review). Set from the paid proof of 13 Oct (s7: 15 asked, 18¢ spent; s8: 40 asked, 68¢).
 */
const estimateDeepseekSlidesUsd = (slides: number) => 0.04 + 0.016 * slides;

/**
 * The same for the tier's slides model: the DeepSeek V4 Pro figure times the ratio of the tier's slides model price
 * (input plus output per million, models.ts blendedPriceOf) to DeepSeek V4 Pro's. Casual is DeepSeek V4 Pro, so its
 * figure is unchanged. The one estimate behind the offer's balance gate, the job's hard cap and the sign-off cap.
 */
export const estimateSlidesUsd = (slides: number, tier: Tier = DEFAULT_TIER) =>
  estimateDeepseekSlidesUsd(slides) *
  (blendedPriceOf(modelFor(tier, "slides")) / blendedPriceOf("deepseek-v4-pro"));

/*
 * A slide written in a change to a deck (changed or added) is priced from what its fill reads, on the tier's slides
 * model's own price (models.ts). Not the new deck's 1.6¢ a slide: that is a share of a set whose fills reuse one prompt,
 * and a change has no planning to pay for. Measured 4 Nov on the shipped skills: a fill's prompt is about 8,000
 * characters besides its facts, and the facts as the fill reads them (headings, figure refs) about 1.5 times their
 * source text. The evals' one-slide adds spent $0.028 (before C3b) and $0.035 (after) in the write step on DeepSeek V4
 * Pro: a fill and two fix rounds at this size.
 */
const SLIDE_PROMPT_CHARS = 8_000;
const FACTS_PROMPT_RATIO = 1.5;
/** Characters to a token (as the file maker's estTokens counts them). */
const CHARS_PER_TOKEN = 3.2;
/** A slide's JSON back. A reasoning model (the lab Tally gives thinking room) writes as much again in its thinking. */
const SLIDE_REPLY_TOKENS = 1_200;
/** Calls one written slide takes: the fill and two fix rounds. */
const SLIDE_CALLS = 3;
/** The design check's look at one page (its image and the review prompt in, its findings out). */
const REVIEW_TOKENS = { in: 3_000, out: 600 } as const;
/** The looks a written slide gets in a change: the first, and again after its visual fix. */
const LOOKS = 2;
/** The design check's findings as the visual fix reads them, after the fill's own prompt and reply. */
const VISUAL_FINDINGS_TOKENS = 300;
/**
 * A changed slide's material, which is in the file and not read before the job: a typical slide's facts (its plan row's
 * items, about 2,000 characters of source text) and its words now. A slide whose words alone can change (added by hand,
 * or with the analyst's pictures on it: slide-maker/edit-words.ts) is decided in the job, so it is priced the same: its
 * prompt is smaller (no design kit, about 2,900 characters) and has no look, but it reads up to the whole digest of the
 * deck's facts, and at that most it still runs inside this price's cap (edit-price.test.ts).
 */
const CHANGED_SLIDE_CHARS = 2_000;

/**
 * What one slide written in a change costs us, from the source text it reads (`materialChars`, held to what a new
 * slide's fill reads: setting:slides.add_digest_chars). The one figure behind a change's estimate, and so its hard cap
 * (lib/file-jobs.ts jobCapUsd: CAP_FACTOR times the estimate).
 */
export function writtenSlideUsd(materialChars: number, tier: Tier = DEFAULT_TIER): number {
  const c = writtenSlideCosts(materialChars, tier);
  return SLIDE_CALLS * c.call + c.visualFix + LOOKS * c.look;
}

/**
 * The parts of writtenSlideUsd: one fill call, the visual fix call, and one look at the page. A change runs, for each
 * slide it writes, the fill and its fix rounds (SLIDE_CALLS), then the look at the finished slide as slide-maker/edit.ts
 * runs it: a look, one fix call that continues the fill (its prompt, its reply and the findings in; a slide out), and a
 * second look at the slide it fixed. Walk 10 Nov: a one-slide add priced with one look and no visual fix stopped
 * "while looking at the finished slides".
 */
export function writtenSlideCosts(
  materialChars: number,
  tier: Tier = DEFAULT_TIER
): { call: number; visualFix: number; look: number } {
  const model = modelFor(tier, "slides");
  const p = primaryPriceOf(model);
  const facts = Math.min(Math.max(0, materialChars), addDigestChars());
  const inTokens = (SLIDE_PROMPT_CHARS + FACTS_PROMPT_RATIO * facts) / CHARS_PER_TOKEN;
  const outTokens = SLIDE_REPLY_TOKENS * (MODELS[model].lab === "openai" ? 2 : 1);
  const review = primaryPriceOf(modelFor(tier, "slides_review"));
  const fixIn = inTokens + outTokens + VISUAL_FINDINGS_TOKENS;
  return {
    call: (inTokens * p.in + outTokens * p.out) / 1e6,
    visualFix: (fixIn * p.in + outTokens * p.out) / 1e6,
    look: (REVIEW_TOKENS.in * review.in + REVIEW_TOKENS.out * review.out) / 1e6,
  };
}

export const clampSlides = (n: number) => Math.max(1, Math.min(maxSlides(), Math.round(n)));

/**
 * The outline held to the most one set holds: its rows, at most the ceiling less the cover. A deck's count is always
 * its rows plus the cover, so the card, the start and the planner all read this one cut.
 */
export function outlineWithinCeiling<T>(rows: readonly T[]): T[] {
  return rows.slice(0, Math.max(1, maxSlides() - 1));
}

/**
 * A deck's count: its outline's rows (held to the ceiling) plus the cover; on the HTML deck path (simpleslides) also a
 * long deck's section openers and summary, from 20 slides and when they fit (3.5.16, deck-split.ts), so its estimate,
 * its card's cap and its sign-off are for every page it writes. The older .pptx path makes no openers: rows plus the cover.
 */
export const deckCount = (
  rows: readonly { section?: string | undefined }[],
  sectionsAsked = false
): number =>
  simpleslidesOn()
    ? deckSplit(rows, maxSlides(), sectionsAsked).total
    : outlineWithinCeiling(rows).length + 1;

/** "40 is the most in one set, so this offer is for 40.": said when the analyst asked for more than a set holds. */
const limitNote = defineText(
  "copy:slides.LIMIT_NOTE",
  "{{max}} is the most in one set, so this offer is for {{max}}."
);

export function slidesLimitNote(hints?: FileHints): string | null {
  const max = maxSlides();
  return hints?.slidesAsked && hints.slidesAsked > max
    ? fill(limitNote(), { max: String(max) })
    : null;
}

/**
 * The offer's one line for a deck: who reads it, only when the analyst named a reader (never a template). One option,
 * so the card and the bench row show it as a plain line ("For partners", the reader as the analyst wrote it), never as
 * a choice; they write that line from the `reader` id, not from this label, so offers stored before and after read
 * alike. Start still carries it as the `reader` answer, so it reaches the deck.
 */
function readerQuestion(reader: string | null | undefined): OfferQuestion[] {
  const who = reader?.trim().slice(0, 120);
  return who ? [{ id: "reader", label: "Who reads it", options: [who], picked: who }] : [];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The job record's line (the bench reads it; the analyst's card never shows it: the card is the file's name, the count
 * when it differs from the ask, the charge and Download, CEO 22 Oct), written by code from the plan: count made against
 * count asked, whether the layout look ran, what the look found. Figures with no source are never named (CEO, 22 Oct):
 * `_checkNotes` (figures the figure check marked) and `_from` stay for the callers, unread.
 */
export function outcomeLine(
  plan: SlidePlan,
  _checkNotes = 0,
  _from: "report" | "answer" = "answer"
): string {
  const made = plan.slides.length + (plan.cover === false ? 0 : 1);
  const parts: string[] = [];
  const noted = plan.countNote ? ` ${plan.countNote}` : "";
  if (plan.asked === null) parts.push(`${plural(made, "slide")} made.${noted}`);
  else if (made === plan.asked) parts.push(`${plural(made, "slide")} made, as asked.${noted}`);
  else
    parts.push(
      `${plural(made, "slide")} made of ${plan.asked} asked${plan.countNote ? `: ${plan.countNote.replace(/\.$/, "")}` : ""}.`
    );
  // Figures with no source (from the answer, or marked in the simpledoc) are left off the slides silently (CEO, 22
  // Oct): the plan and the record keep them, the card never names them.
  // The look could not run (the Document Server was down): the record says so (B-3).
  if (plan.unreviewed) parts.push("Not looked over for layout.");
  if (plan.problems.length) {
    const pages = [...new Set(plan.problems.map((p) => p.page))].sort((a, z) => a - z);
    parts.push(
      `Worth a look: ${pages.length === 1 ? "slide" : "slides"} ${pages.join(", ")} (${plan.problems[0]!.text.replace(/\.$/, "")}).`
    );
  }
  return parts.join(" ").slice(0, 600);
}

function normalized(bytes: Buffer): Buffer {
  try {
    const out = normalizePptxMasterThemes(bytes);
    return out.defects.length ? out.bytes : bytes;
  } catch {
    return bytes;
  }
}

/** A title that is safe as a file name. */
const fileSafe = (s: string) =>
  s
    .replace(/\s*:\s*/g, " - ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\\/*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "Slides";

/**
 * SLIDES_RECORD=<file>: every model reply of the job is written to that file as it lands (a proof run records its
 * replies, and slide-maker/replay.ts replays them for free). Unset in production.
 */
function recorded(model: AgentDeps["model"]): AgentDeps["model"] {
  const file = process.env.SLIDES_RECORD?.trim();
  if (!file) return model;
  const sink: RecordedReply[] = [];
  const rec = recordingModel(model, sink);
  return {
    chatJSON: (async (o: Parameters<AgentDeps["model"]["chatJSON"]>[0]) => {
      try {
        return await rec.chatJSON(o);
      } finally {
        writeFileSync(file, JSON.stringify(sink, null, 1));
      }
    }) as AgentDeps["model"]["chatJSON"],
  };
}

/** The model the job's tier writes slides with (the casual one when the job names no tier). */
const slideModelOf = (deps: AgentDeps): ModelKey => modelFor(deps.tier ?? DEFAULT_TIER, "slides");

function makerDeps(deps: AgentDeps): MakerDeps {
  return {
    model: recorded(deps.model),
    // The job's tier picks the writer (absent: the casual one, defaultSlideModel).
    slideModel: slideModelOf(deps),
    signal: deps.signal,
    onStep: deps.onStep,
    ...(deps.onProgress ? { onProgress: deps.onProgress } : {}),
    onSpend: deps.onSpend,
    ...(deps.overBudget ? { overBudget: deps.overBudget } : {}),
    ...(deps.onPreview ? { onPreview: (p) => deps.onPreview!(p) } : {}),
    ...(deps.onPlanned
      ? {
          onPlanned: (p) => {
            // Job recorder: early PlannedSlide[] (pre-fill) for lab grade.
            const jrec = currentCallRecord()?.rec;
            if (jrec?.enabled) {
              const fit = slidesThatFit(
                p.slides.map((s, i) => ({
                  page: i + 2,
                  skeleton: s.skeleton,
                  blocks: s.blocks,
                  headline: s.headline,
                  ...(s.message ? { message: s.message } : {}),
                  ...(s.followed !== undefined ? { followed: s.followed } : {}),
                  ...(s.why ? { why: s.why } : {}),
                }))
              );
              jrec.done("file", JOB_RECORD_LABELS.planned, {
                output: {
                  toolResult: {
                    slides: fit.slides,
                    ...(fit.left ? { slidesLeftOut: fit.left } : {}),
                  },
                },
              });
            }
            deps.onPlanned!(p);
          },
        }
      : {}),
    ...(deps.onLabVerify ? { onLabVerify: deps.onLabVerify } : {}),
    ...(deps.render
      ? {
          render: (pptx: Buffer) => deps.render!(normalized(pptx)),
          // The review's cost goes to the maker's trace (its own step), which reports it to the job once. The job's
          // tier picks the design check's model (`slides_review`; the Bench refuses one that can't read images).
          review: (images, onUsd) =>
            callLabel("slides review", () =>
              visualReview(images, {
                client: deps.model,
                model: modelFor(deps.tier ?? DEFAULT_TIER, "slides_review"),
                signal: deps.signal,
                onCalls: (calls) => {
                  const usd = calls.reduce((n, c) => n + c.usd, 0);
                  if (onUsd) onUsd(usd);
                  else deps.onSpend(usd);
                },
              })
            ),
        }
      : {}),
  };
}

/**
 * The plan record's room in bytes, as stored (a 40-slide plan is larger than a tool result's cap). Slides that do not
 * fit are left out whole, from the end, and counted: a cut slide's half-JSON would read as nothing.
 */
const PLAN_BYTES = 150_000;

/** The plan's slides, as many as fit PLAN_BYTES whole, and how many were left out. */
function slidesThatFit(slides: readonly unknown[]): { slides: unknown[]; left: number } {
  const kept: unknown[] = [];
  let bytes = 0;
  for (const s of slides) {
    const n = Buffer.byteLength(JSON.stringify(s)) + 1;
    if (bytes + n > PLAN_BYTES) break;
    kept.push(s);
    bytes += n;
  }
  return { slides: kept, left: slides.length - kept.length };
}

/**
 * The job's record (the Moe bench, Move 2a): the plan as checked, slide by slide (`slides.plan`), and what was made
 * against what was asked (`slides.result`): the count asked and made, the pages, what was dropped, repaired, untraced
 * or still worth a look, and each slide's last check failures. Nothing when the job has no record.
 */
function recordPlan(r: MakeResult): void {
  const jrec = currentCallRecord()?.rec;
  if (!jrec?.enabled) return;
  // Each slide with the page it is on (the cover, when there is one, is page 1), so the plan and the result line up.
  const first = r.plan.cover === false ? 1 : 2;
  const fit = slidesThatFit(r.plan.slides.map((s, i) => ({ page: first + i, ...(s as object) })));
  jrec.done("file", JOB_RECORD_LABELS.plan, {
    output: {
      toolResult: {
        title: r.plan.title,
        reader: r.plan.reader,
        question: r.plan.question,
        ...(r.plan.thesis ? { thesis: r.plan.thesis } : {}),
        asked: r.plan.asked,
        sections: r.plan.sections,
        slides: fit.slides,
        ...(fit.left ? { slidesLeftOut: fit.left } : {}),
      },
    },
  });
  jrec.done("file", JOB_RECORD_LABELS.result, {
    output: {
      toolResult: clipValue({
        asked: r.plan.asked,
        made: r.pages.length,
        planned: r.plan.slides.length,
        pages: r.pages.map((p) => p.page),
        // Each page as made: its figures, what did not fit, what code noticed.
        slides: r.pages.map((p) => ({
          page: p.page,
          figures: p.layout.keys.length,
          ...(p.layout.overflow.length ? { overflow: p.layout.overflow } : {}),
          ...(p.layout.notes.length ? { notes: p.layout.notes } : {}),
        })),
        countNote: r.plan.countNote,
        dropped: r.plan.dropped,
        repaired: r.plan.repaired ?? [],
        untraced: r.plan.untraced,
        problems: r.plan.problems,
        // The design check as Moe reads it (design-check.ts), and its record.
        ...(r.designCheck
          ? {
              designCheck: r.designCheck,
              designCheckLines: designCheckLines({ designCheck: r.designCheck }),
            }
          : {}),
        lastChecks: (r.log?.checks ?? []).filter((c) => c.round === "last"),
      }),
    },
  });
}

/** The file's theme colours set to the deck's palette; a lab template deck's theme fonts set to the template's too. */
function deckThemed(bytes: Buffer, plan: MakeResult["plan"]): Buffer {
  const coloured = withDeckThemeColours(bytes, paletteOf(plan.look, plan.labPalette));
  const font = plan.labPalette?.font;
  return font ? withDeckThemeFont(coloured, font) : coloured;
}

function resultOf(
  r: MakeResult,
  facts: Parameters<typeof withPlan>[1]["facts"],
  summary: string,
  from: "report" | "answer" = "answer",
  /** The writer's model, for the trace (the job's tier picks it). */
  model: ModelKey = defaultSlideModel()
): AgentResult {
  const units = `${r.pages.length} slides`;
  recordPlan(r);
  return {
    bytes: withPlan(deckThemed(normalized(r.pptx), r.plan), {
      plan: r.plan,
      facts,
    }),
    fileName: `${fileSafe(r.plan.title)}.pptx`,
    mime: PPTX_MIME,
    units,
    flags: r.plan.problems.length
      ? [
          `Worth a look: slide${r.plan.problems.length > 1 ? "s" : ""} ${[...new Set(r.plan.problems.map((p) => p.page))].sort((a, z) => a - z).join(", ")}.`,
        ]
      : [],
    summary,
    resultLine: outcomeLine(r.plan, facts.checkNotes ?? 0, from),
    // Not read for the charge any more (every file is charged its real spend, capped); kept until the slide maker drops it.
    ...(r.plan.asked !== null && r.pages.length < r.plan.asked - 1
      ? { billedUsd: estimateSlidesUsd(r.pages.length) }
      : {}),
    outcome: {
      checkNotes: facts.checkNotes ?? 0,
      asked: r.plan.asked,
      made: r.pages.length,
      countNote: r.plan.countNote,
      untraced: r.plan.untraced,
      dropped: r.plan.dropped,
      ...(r.plan.repaired?.length ? { repaired: r.plan.repaired } : {}),
      problems: r.plan.problems,
      // What the design check found, fixed and left, or why it did not run (C6): Moe reads it through
      // design-check.ts designCheckSummary / designCheckLines; nothing is sent back to Moe by code.
      ...(r.designCheck ? { designCheck: r.designCheck } : {}),
      timings: r.timings,
      // Every declared fact's verdict and every round's check failures, for diagnosis.
      ...(r.log
        ? {
            facts: r.log.facts,
            checks: r.log.checks,
            ...(r.log.doubts?.length ? { doubts: r.log.doubts } : {}),
          }
        : {}),
    },
    trace: r.timings.map((t) => ({
      step: t.step,
      usd: t.usd,
      ms: t.ms,
      model,
      note: `${t.calls} calls${t.note ? `; ${t.note}` : ""}`,
    })),
  };
}

/** The change to slides the job carries (answers.edit, a one-slide change from an older job included), or null. */
function editOf(answers: Record<string, string>): DeckEdit | null {
  if (!answers.edit) return null;
  try {
    return deckEditOf(JSON.parse(answers.edit)).edit;
  } catch {
    return null;
  }
}

/**
 * A change to slides made earlier (decks S4): the named slides refilled from the plan the file carries, starting from
 * their words as the file holds them now, and put into the file as it is now; the other slides keep their bytes. The
 * result replaces the file in place (the runner keeps the earlier version).
 */
async function editOne(
  edit: DeckEdit,
  deps: AgentDeps,
  /** The chat, its sources and the simpledoc (no spend): a new slide is made from what it names (C3b). */
  sources?: (signal: AbortSignal) => Promise<DeckSources>
): Promise<AgentResult> {
  // The ceiling holds for a deck changed in place too: an add past it is declined with its reason.
  const r = await editDeck(edit, deps, makerDeps(deps), {
    maxSlides: maxSlides(),
    ...editMaterial(edit, deps, sources),
  });
  const made = resultOf(r.made, r.facts, r.line, "answer", slideModelOf(deps));
  return {
    ...made,
    bytes: r.bytes,
    units: `${r.total} slides`,
    resultLine: r.line,
    outcome: {
      ...made.outcome,
      // No "8 agreed · 5 made" on a change: the count is the file's own.
      asked: null,
      edit: { changes: edit.changes, ...(edit.title ? { title: edit.title } : {}) },
      // What the saved file shows: a slide changed only when its words differ; one that came out the same is `same`.
      changed: r.changed,
      same: r.same,
      added: r.added,
      removed: r.removed,
      declined: r.declined,
      // Facts for Moe's next turn (C3): figures a changed slide already showed that their check would fail now, and
      // whether the file was left as it was because every change was declined (its reasons are the line).
      ...(r.kept.length ? { kept: r.kept } : {}),
      ...(r.unchanged ? { unchanged: true } : {}),
    },
    replaces: {
      documentId: edit.fileId,
      line: r.line,
      ...(r.retitled ? { rename: made.fileName } : {}),
      // Every change declined: the file stays as it is, and the card says what wasn't changed and why.
      ...(r.unchanged ? { unchanged: true as const } : {}),
      ...(r.retry ? { retry: true as const } : {}),
    },
  };
}

/**
 * The material a change's new slides and named changes are made from (C3b), read from the chat at the job's run: a .pptx
 * deck's change and a simpleslides deck's (simpleslides/change.ts) alike. None without the chat's sources.
 */
export function editMaterial(
  edit: DeckEdit,
  deps: Pick<AgentDeps, "signal">,
  sources?: (signal: AbortSignal) => Promise<DeckSources>
): { addMaterial?: (title: string) => Promise<AddMaterial> } {
  if (!sources) return {};
  return {
    addMaterial: async (title: string) => {
      const read = addMaterial(await sources(deps.signal), edit.changes, title);
      // A new slide, or a change, that lost what it draws on since Start (a roll back, a part gone): as an outline row.
      for (const [i, row] of read.rows) {
        const c = edit.changes[i]!;
        if (row.flag)
          throw new AgentError(
            fill(c.kind === "add" ? deckLines().add : deckLines().change, {
              n: String(c.slide),
            })
          );
      }
      return read;
    },
  };
}

/** A change to slides made earlier (decks S4), as a job of its own. */
export async function changeSlides(
  edit: DeckEdit,
  deps: AgentDeps,
  /** The chat's material, read by code (no spend): each new slide is made from what it names (C3b). */
  sources?: (signal: AbortSignal) => Promise<DeckSources>
): Promise<AgentResult> {
  // A broken skill fails here, before any model call.
  await agentKit("design");
  return editOne(edit, deps, sources);
}

/**
 * What a change to slides is priced at before it runs: each slide it writes at writtenSlideUsd on the job's tier (a
 * removal or a new title alone writes nothing). A new slide reads the source text it names (`addChars`, by its index in
 * the changes, from deck-material.ts addMaterial); one whose material is not known yet (an answer still being written,
 * or no read) is priced at the most a new slide reads. A changed slide reads a typical slide's material, plus what its
 * changes name (4 Nov), read the same way: a slide's changes join, so their material adds up.
 */
export function editQuote(
  edit: DeckEdit,
  tier: Tier = DEFAULT_TIER,
  addChars?: ReadonlyMap<number, number>
): { usd: number; units: string } {
  const of = (kind: string) =>
    [
      ...new Set(edit.changes.filter((c) => (c.kind ?? "change") === kind).map((c) => c.slide)),
    ].sort((a, z) => a - z);
  const changed = of("change");
  const added = edit.changes.filter((c) => c.kind === "add").length;
  const removed = of("remove");
  const units = [
    changed.length
      ? `${changed.length === 1 ? "slide" : "slides"} ${listWords(changed)} changed`
      : "",
    added ? `${added} ${added === 1 ? "slide" : "slides"} added` : "",
    removed.length
      ? `${removed.length === 1 ? "slide" : "slides"} ${listWords(removed)} removed`
      : "",
  ].filter(Boolean);
  const named = (c: DeckChange, i: number) =>
    readsMaterial(c) ? (addChars?.get(i) ?? addDigestChars()) : 0;
  const addsUsd = edit.changes.reduce(
    (n, c, i) => (c.kind === "add" ? n + writtenSlideUsd(named(c, i), tier) : n),
    0
  );
  const changedUsd = changed.reduce(
    (n, slide) =>
      n +
      writtenSlideUsd(
        edit.changes.reduce(
          (k, c, i) =>
            (c.kind ?? "change") === "change" && c.slide === slide ? k + named(c, i) : k,
          CHANGED_SLIDE_CHARS
        ),
        tier
      ),
    0
  );
  return {
    usd: changedUsd + addsUsd,
    units: (units.join(", ") || "new title").slice(0, 80),
  };
}

/* ── A deck from its outline ───────────────────────── */

/** One price for a deck: its outline's rows plus the cover; a one-slide change is one slide. */
export function chatSlidesQuote(
  hints?: FileHints,
  tier: Tier = DEFAULT_TIER
): { usd: number; units: string } {
  if (hints?.edit) return editQuote(hints.edit, tier);
  const slides = deckCount(hints?.outline ?? [], !!hints?.sectionsAsked);
  // simpleslides (switch on): an HTML page costs more to write than a storyboard, so its own estimate (and so its cap).
  const usd = simpleslidesOn()
    ? estimateSimpleSlidesUsd(slides, tier)
    : estimateSlidesUsd(slides, tier);
  return { usd, units: `${slides} slides` };
}

export function chatSlidesQuestions(hints?: FileHints): OfferQuestion[] {
  if (hints?.edit) return [];
  return readerQuestion(hints?.reader);
}

/** A deck's outline as the job carries it (answers.outline): the rows the analyst kept at Start, in order. */
export function outlineOf(answers: Record<string, string>): OutlineIn[] {
  if (!answers.outline) return [];
  try {
    const rows = JSON.parse(answers.outline) as unknown;
    return Array.isArray(rows) ? (rows as OutlineIn[]) : [];
  } catch {
    return [];
  }
}

/** A deck that lost what it draws on between Start and the build (copy:slides.DECK_LINES): a roll back, a part gone. */
export const deckLines = defineTable("copy:slides.DECK_LINES", {
  nothing: "The outline has nothing to draw on any more. Ask Moe for the outline again.",
  row: "Slide {{n}} has nothing to draw on any more. Ask Moe for the outline again.",
  add: "The new slide after {{n}} has nothing to draw on any more. Ask Moe for the change again.",
  change:
    "What slide {{n}}'s change names has nothing to draw on any more. Ask Moe for the change again.",
});

/**
 * A deck made from its outline (decks S2): each row is one slide after the cover, in order, and draws only on Moe's
 * own writing (deck-material.ts: the answers and simpledoc parts the row names, through the figure check). No page is
 * read again and no upload is slide material. A change to slides made earlier refills that slide from the plan the
 * file carries.
 */
export async function makeSlidesFromChat(args: {
  title: string;
  /** The chat, its sources and the simpledoc, read by code (no spend). */
  sources: (signal: AbortSignal) => Promise<DeckSources>;
  answers: Record<string, string>;
  deps: AgentDeps;
}): Promise<AgentResult> {
  const { deps, answers } = args;
  // A broken skill fails here, before any model call.
  await agentKit("design");
  const edit = editOf(answers);
  if (edit) return editOne(edit, deps, args.sources);
  // The deck's title is the offer's title field as the analyst left it (answers.title), else the job's own.
  const title = answers.title?.trim() || args.title;
  // The planner's cut of the ceiling: rows plus the cover never pass the most a set holds.
  const outline = outlineWithinCeiling(outlineOf(answers));
  if (!outline.length) throw new AgentError(deckLines().nothing);
  const read = deckMaterial(await args.sources(deps.signal), outline, title);
  const lost = read.rows.findIndex((r) => r.flag !== null);
  if (lost >= 0) throw new AgentError(fill(deckLines().row, { n: String(lost + 2) }));
  const facts: FactsInput = {
    ...read.facts,
    // The agreed outline is the storyline the slides follow, row by row (never a figure source).
    answer: read.rows.map((r, i) => `${i + 1}. ${r.title}`).join("\n"),
  };
  // Lab: carry the one template record from answers (seed → Research → Start); fill row defaults from it.
  const labTemplate = (() => {
    if (!answers.labTemplate?.trim()) return undefined;
    try {
      return capLabTemplate(JSON.parse(answers.labTemplate));
    } catch {
      return undefined;
    }
  })();
  // Lab: the template's look tokens on the record, as the palette this Make draws in (null: none, or an older record).
  // …and its frame (title, label, rules, footer, cover) when the record carries this version's frame tokens.
  const labLook = labTemplate?.theme
    ? labPaletteOf(labTemplate.theme, slideTheme(answers.look), labTemplate.frame, labFrameOf)
    : null;
  const byMeaning = libraryOf(labTemplate).length > 0;
  const outlineWithLab = applyLabTemplateToOutline(
    outline.map((o) => ({
      title: o.title,
      from: o.from ?? {},
      ...(o.message ? { message: o.message } : {}),
      ...(o.signed ? { signed: true as const } : {}),
      ...(o.labSkeleton ? { labSkeleton: o.labSkeleton } : {}),
      ...(o.labBlocks?.length ? { labBlocks: o.labBlocks } : {}),
      ...(o.labNeeds?.trim() ? { labNeeds: o.labNeeds.trim() } : {}),
    })),
    labTemplate
  );
  const r = await makeSlides(
    facts,
    {
      reader: answers.reader?.trim() || null,
      title,
      look: answers.look,
      // The deck's one sentence as the card left it at Start: the cover's subtitle (S6).
      thesis: answers.thesis?.trim() || null,
      // Lab template-reader: genre skill draft for this Make only (offer.detail.hints.skillMarkdown).
      ...(answers.skillMarkdown?.trim() && answers.skillClear !== "1"
        ? { skillMarkdown: answers.skillMarkdown.trim() }
        : {}),
      ...(labTemplate ? { labTemplate } : {}),
      // Lab: the template's look (palette + font) when the record carries this version's look tokens; else classic.
      ...(labLook ? { labPalette: labLook.palette } : {}),
      // Lab third arm: force row layouts after plan (default path never forces).
      ...(answers.labForceLayout === "1" ? { labForceLayout: true as const } : {}),
      // A row's own message (Moe's intent) reaches the planner; deckMaterial reads one row per outline row, in order.
      // Lab layout-on-rows fields ride answers.outline into Make (never from make_file).
      outline: read.rows.map((row, i) => {
        const o = outlineWithLab[i] ?? outline[i];
        // A library record: the planner picks each row's template slide by meaning, so no row carries a layout that
        // reached it by position (walk 13 Nov: "Market size forecasts" carried "Maps out stakeholders").
        const labSkeleton = byMeaning ? undefined : asLabSkeleton(o?.labSkeleton);
        const labBlocks = byMeaning ? undefined : asLabBlocks(o?.labBlocks);
        return {
          title: row.title,
          sources: row.sources,
          ...(o?.message ? { message: o.message } : {}),
          ...(o?.signed ? { signed: true as const } : {}),
          ...(labSkeleton ? { labSkeleton } : {}),
          ...(labBlocks ? { labBlocks } : {}),
          ...(!byMeaning && o?.labNeeds?.trim() ? { labNeeds: o.labNeeds.trim() } : {}),
        };
      }),
    },
    makerDeps(deps)
  );
  return resultOf(
    r,
    facts,
    `${r.pages.length} slides from the outline.`,
    "answer",
    slideModelOf(deps)
  );
}

/**
 * Slides as a document agent: only a change to slides made earlier from a simpledoc goes through here now. A new deck
 * is always made from its outline (makeSlidesFromChat); the simpledoc is material its rows name, never the deck's plan.
 */
export const pptxAgent: DocumentAgent = {
  format: "pptx",
  noun: "slides",
  steps: SLIDE_STEPS,
  get minWords() {
    return minSlideWords();
  },
  skipsEmptyParts: true,
  chargesQuote: true, // not read any more: every file is charged its real spend, capped (lib/file-jobs.ts chargeableUsd)
  quote(_snapshot, hints, tier) {
    return chatSlidesQuote(hints, tier);
  },
  questions: () => [],
  async make(_briefing, answers, deps) {
    // A broken skill fails here, before any model call.
    await agentKit("design");
    const edit = editOf(answers);
    if (edit) return editOne(edit, deps);
    throw new AgentError(deckLines().nothing);
  },
};
