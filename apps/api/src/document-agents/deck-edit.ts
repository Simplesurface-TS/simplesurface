/**
 * Fixing a deck in place (decks S4, as amended 3 Nov): "fix slides 2 and 7", "add a slide after 4 with the top
 * players", "remove slide 3" change that file as it is now, and nothing else.
 *
 *   read     the file as it is now. Its plan travels inside it (slide-maker/plan-file.ts); a file saved in the editor
 *            since lost that part, so the plan is read from the newest earlier version that carries it. With the plan
 *            comes what Moe drew on each plan slide (`drawn`): a slide that reads otherwise now was changed by hand.
 *   place    each named slide is matched to its plan slide: by position when the file has as many slides as the plan,
 *            else by its words. A slide that can't be matched (added by hand) can't be changed, only removed.
 *   refill   the changed slides, all at once, each starting from its words as the file holds them now (the analyst's
 *            hand edits included), and each new slide from one new plan row, checked alone and against the set
 *            (slide-maker/edit.ts editSlides). The ceiling holds: an add past it is declined with its reason.
 *   splice   the changed and new pages go into the file as it is now, the removed ones come out (slide-maker/splice.ts);
 *            every other slide keeps its bytes. Only hand layout on a changed slide can be lost, and the card says so
 *            in one line when that applies.
 *   title    a new title is laid out on every page from the plan when the file is Moe's own as made; on a file changed
 *            by hand, the old title's words are swapped for the new ones in place, so the hand layout stays.
 *   record   the saved plan says again what Moe drew: the slides this change drew are read from what it drew, every other
 *            slide's record is carried over as it was. Never from the saved file as a whole: it holds the analyst's edits.
 *
 * The runner saves the result over the same file with a version kept (lib/file-jobs.ts, FileServices.replaceDocument)
 * while the job holds the file's check-out.
 */
import { exhibitOf } from "../slide-maker/measures.js";
import {
  blockTypesOf,
  editSlides,
  SlideEditError,
  type PlacedAdd,
  type PlacedChange,
} from "../slide-maker/edit.js";
import { editWords, type WordsResult, type WordsTarget } from "../slide-maker/edit-words.js";
import { readFacts, type FactsInput } from "../slide-maker/facts.js";
import { firstPage, preview } from "../slide-maker/make.js";
import { drawnOf, planOf, withPlan } from "../slide-maker/plan-file.js";
import {
  deckSlides,
  retitle,
  retitledWords,
  rewordSlides,
  sameObjects,
  sameWords,
  spliceSlides,
  type DeckSlides,
  type SlideSeen,
  type SpliceStep,
} from "../slide-maker/splice.js";
import { lookOf } from "../slide-maker/theme.js";
import type { MakeResult, PlanFile } from "../slide-maker/types.js";
import { defineTable, defineText, fill } from "../moe-content/store.js";
import { documentIdOf } from "../moe-next/evidence.js";
import {
  answerPartRefs,
  changeFlag,
  fileRefs,
  maxCite,
  namesAnswer,
  readsMaterial,
  shiftCites,
  type AddMaterial,
} from "./deck-material.js";

import { AgentError, type AgentDeps, type DeckChange, type FileHints } from "./types.js";

/** A change to a deck made earlier: the file, each change (slide 1 is the cover), and maybe a new title. */
export type DeckEdit = NonNullable<FileHints["edit"]>;

/** The most changes one card carries. */
export const MAX_CHANGES = 40;

const KINDS = new Set(["change", "add", "remove", "move"]);

/** The most characters of a change's words, a new slide's headline and a new title. */
const CHANGE_CHARS = 500;
const HEADLINE_CHARS = 300;
const TITLE_CHARS = 200;

/** Why a change Moe sent can't go on a card: no card is made, and Moe fixes it in the same round (C3). */
export type DeckEditProblem =
  /** The edit names no file. */
  | { of: "file" }
  /** It names no change and no new title. */
  | { of: "none" }
  /** Change `n` (1 = the first) has a kind that is not change, add or remove. */
  | { of: "kind"; n: number; kind: string }
  /** Change `n` names no slide a deck can have. */
  | { of: "slide"; n: number; slide: string }
  /** Change `n` (a change or an add) says nothing to do. */
  | { of: "words"; n: number }
  /** Change `n` is a move with no place to move the slide to (3.5.12). */
  | { of: "to"; n: number; slide: number };

/** What was cut to fit, said to Moe; nothing on the card changes meaning. */
export type DeckEditNote =
  | { of: "change_words" | "headline"; n: number; max: number }
  | { of: "title"; max: number };

/** A change as read: the edit (null when nothing names a file and a change), why it can't be a card, what was cut. */
export type DeckEditRead = {
  edit: DeckEdit | null;
  problems: DeckEditProblem[];
  notes: DeckEditNote[];
  /** The changes past MAX_CHANGES, left off the card (the card says so: copy:slides.CHANGES_CUT). */
  cut: DeckChange[];
};

/** No card was made: the edit's file is not a deck of this workspace; the chat's decks, newest first. */
export type DeckFileFix = {
  of: "file";
  fileId: string;
  decks: { fileId: string; title: string; madeAt: string | null }[];
};

/** The most answers, parts or files one new slide names (as an outline row). */
const FROM_REFS = 20;

/**
 * A new slide's or a change's `from` as Moe passed it (every answer number kept, so one that names nothing is named back
 * to Moe; parts of answers by their number and heading, as an outline row names them), and the card's `fromLabel`, `flag` and `waits` as an offer stored them (C3b). The offer reads them again by
 * code, so whatever Moe sent in them is never what the card shows. A change whose `from` names nothing has none: it
 * refills from the deck's own facts, as before.
 */
function addFrom(
  x: Record<string, unknown>,
  kind: NonNullable<DeckChange["kind"]>
): Pick<DeckChange, "from" | "fromLabel" | "flag" | "waits"> {
  const f = x.from && typeof x.from === "object" ? (x.from as Record<string, unknown>) : null;
  const answers = Array.isArray(f?.answers)
    ? [...new Set(f.answers.map(Number))].slice(0, FROM_REFS)
    : [];
  const parts = Array.isArray(f?.parts)
    ? f.parts
        .filter((p): p is string => typeof p === "string" && !!p.trim())
        .map((p) => p.trim().slice(0, 200))
        .slice(0, FROM_REFS)
    : [];
  // Parts of answers, read as an outline row's are (deck-material.ts answerPartRefs).
  const answerParts = answerPartRefs(f?.answerParts).slice(0, FROM_REFS);
  // The workspace's files, by name, as an outline row names them (Phase 1 S3).
  const files = fileRefs(f?.files).slice(0, FROM_REFS);
  const text = (v: unknown, max: number) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
  const label = text(x.fromLabel, 600);
  const flag = text(x.flag, 600);
  const named =
    answers.length > 0 || parts.length > 0 || answerParts.length > 0 || files.length > 0;
  return {
    ...(f && (kind === "add" || named)
      ? {
          from: {
            ...(answers.length ? { answers } : {}),
            ...(parts.length ? { parts } : {}),
            ...(answerParts.length ? { answerParts } : {}),
            ...(files.length ? { files } : {}),
          },
        }
      : {}),
    ...(label ? { fromLabel: label } : {}),
    ...(flag ? { flag } : {}),
    ...(kind === "change" && x.waits === true ? { waits: true as const } : {}),
  };
}

/**
 * The change as Moe passed it, or as an older offer or job stored it (one slide: `{fileId, slide, change}`). What was
 * dropped quietly before is a problem now: an unknown kind, a slide that is no slide, a change or add with no words.
 * A change with no kind is a change, as stored changes are. Readers of a stored change take `edit` only.
 */
export function deckEditOf(raw: unknown): DeckEditRead {
  const read: DeckEditRead = { edit: null, problems: [], notes: [], cut: [] };
  if (!raw || typeof raw !== "object") return read;
  const e = raw as Record<string, unknown>;
  const fileId = typeof e.fileId === "string" ? documentIdOf(e.fileId) : "";
  if (!fileId) read.problems.push({ of: "file" });
  const list = Array.isArray(e.changes)
    ? e.changes
    : e.slide !== undefined
      ? [{ slide: e.slide, change: e.change }]
      : [];
  const changes: DeckChange[] = [];
  list.forEach((c, i) => {
    const n = i + 1;
    const x = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
    const given = x.kind === undefined || x.kind === null ? "change" : x.kind;
    if (typeof given !== "string" || !KINDS.has(given)) {
      read.problems.push({ of: "kind", n, kind: String(given).slice(0, 40) });
      return;
    }
    const kind = given as NonNullable<DeckChange["kind"]>;
    const slide = Number(x.slide);
    if (!Number.isInteger(slide) || slide < (kind === "add" ? 0 : 1)) {
      read.problems.push({ of: "slide", n, slide: String(x.slide ?? "").slice(0, 40) });
      return;
    }
    const words = typeof x.change === "string" ? x.change.trim() : "";
    // A move is code's (3.5.12): the slide and where it goes; its words, when Moe gives them, are the analyst's ask.
    const to = Number(x.to);
    if (kind === "move" && (!Number.isInteger(to) || to < 1)) {
      read.problems.push({ of: "to", n, slide });
      return;
    }
    if (!words && kind !== "remove" && kind !== "move") {
      read.problems.push({ of: "words", n });
      return;
    }
    if (words.length > CHANGE_CHARS) read.notes.push({ of: "change_words", n, max: CHANGE_CHARS });
    const head =
      kind === "add" && typeof x.headline === "string"
        ? x.headline.replace(/\s+/g, " ").trim()
        : "";
    if (head.length > HEADLINE_CHARS) read.notes.push({ of: "headline", n, max: HEADLINE_CHARS });
    changes.push({
      ...(kind === "change" ? {} : { kind }),
      slide,
      ...(kind === "move" ? { to } : {}),
      change: words.slice(0, CHANGE_CHARS),
      ...(head ? { headline: head.slice(0, HEADLINE_CHARS) } : {}),
      ...(kind === "remove" || kind === "move" ? {} : addFrom(x, kind)),
    });
  });
  const named = typeof e.title === "string" ? e.title.replace(/\s+/g, " ").trim() : "";
  if (named.length > TITLE_CHARS) read.notes.push({ of: "title", max: TITLE_CHARS });
  const title = named ? named.slice(0, TITLE_CHARS) : undefined;
  if (!changes.length && !title && !read.problems.length) read.problems.push({ of: "none" });
  if (!fileId || (!changes.length && !title)) return read;
  read.cut = changes.slice(MAX_CHANGES);
  read.edit = {
    fileId,
    changes: changes.slice(0, MAX_CHANGES),
    ...(title ? { title } : {}),
  };
  return read;
}

/** The change card's line when it holds fewer changes than were asked (copy:slides.CHANGES_CUT): a row was dropped. */
const changesCut = defineText(
  "copy:slides.CHANGES_CUT",
  "Only the first {{max}} changes are on this card."
);
export const changesCutNote = (): string => fill(changesCut(), { max: String(MAX_CHANGES) });

const kindOf = (c: DeckChange) => c.kind ?? "change";

/** The slides changed or removed, by number, once each (what the editor's line names). */
export const slidesOf = (edit: DeckEdit): number[] =>
  [...new Set(edit.changes.filter((c) => kindOf(c) !== "add").map((c) => c.slide))].sort(
    (a, z) => a - z
  );

/** The new slides asked for. */
export const addsOf = (edit: DeckEdit): number =>
  edit.changes.filter((c) => kindOf(c) === "add").length;

/** "2", "2 and 7", "2, 5 and 7" */
export function listWords(ns: readonly (number | string)[]): string {
  const s = ns.map(String);
  if (s.length <= 1) return s.join("");
  return `${s.slice(0, -1).join(", ")} and ${s.at(-1)}`;
}

/**
 * The change card's words, by code from what was done (copy:slides.EDITED_LINE, the Bench's words; the numbers are
 * code's, as the file was before the change). A slide "changed" only when its words in the saved file differ from
 * before; one that came out the same is said to be as it was. Then: a new title, what was declined with why, a changed
 * slide that started from the analyst's own edits (only when every sentence they typed is still on it; else the
 * sentences the change replaced, by name: `typed_gone_*`), one changed in its words only (its layout is the analyst's), and
 * one that came out with the same words. `by_hand_ahead` and `own_layout_ahead` are said on the change card before
 * Start (offerShown in lib/file-jobs.ts).
 */
export const editedLine = defineTable("copy:slides.EDITED_LINE", {
  one: "Slide {{slides}} changed; the other {{others}} are as they were.",
  many: "Slides {{slides}} changed; the other {{others}} are as they were.",
  changed_one: "slide {{slides}} changed",
  changed_many: "slides {{slides}} changed",
  added_one: "a new slide added after {{slides}}",
  added_many: "new slides added after {{slides}}",
  removed_one: "slide {{slides}} removed",
  /** 3.5.12: a slide moved by asking, read back from the deck as saved (its place before, and now). */
  moved: "Slide {{slide}} moved to {{to}}.",
  /** A move to the cover's place: the cover stays first. */
  move_cover: "Slide {{slide}} wasn't moved to 1: the cover stays first.",
  /** A move asked of a PPTX file: its slides are moved in the file. */
  move_pptx:
    "Slide {{slide}} wasn't moved to {{to}}: in a PPTX file, slides are moved in the file itself.",
  removed_many: "slides {{slides}} removed",
  others: "; the other {{others}} are as they were.",
  one_other_one: "Slide {{slides}} changed; the other slide is as it was.",
  many_other_one: "Slides {{slides}} changed; the other slide is as it was.",
  others_one: "; the other slide is as it was.",
  none: "No slide changed.",
  title: "The title is now “{{title}}” on every slide.",
  layout_one: "Slide {{slides}} changed, starting from your edits.",
  layout_many: "Slides {{slides}} changed, starting from your edits.",
  typed_gone_one:
    "Slide {{slides}} changed; your sentence {{words}} was replaced. The earlier version keeps it.",
  typed_gone_many:
    "Slide {{slides}} changed; your sentences {{words}} were replaced. The earlier version keeps them.",
  words_one:
    "Only the words of slide {{slides}} changed: its layout is yours, and it stays as you made it.",
  words_many:
    "Only the words of slides {{slides}} changed: their layout is yours, and it stays as you made it.",
  same_one: "Slide {{slides}} came out with the same words, so it is as it was.",
  same_many: "Slides {{slides}} came out with the same words, so they are as they were.",
  too_many: "A deck holds {{max}} slides at most, so the slide after {{slide}} wasn't added.",
  last_slide: "A deck keeps at least one slide after the cover, so slide {{slide}} wasn't removed.",
  by_hand_ahead: "Slide {{slide}} was added by hand: Moe can change its words, not its layout.",
  own_layout_ahead:
    "You added pictures or charts to slide {{slide}}: Moe can change its words, not its layout, so they stay.",
  cover:
    "Slide 1 is the cover, drawn from the title and the reader, so it was left as it is: ask for a new title to change it.",
  no_slide:
    "There is no slide {{slide}} in this deck (the file has {{total}} slides), so nothing was done there.",
  more_one: "1 more note isn't shown here; Moe has it.",
  more_many: "{{n}} more notes aren't shown here; Moe has them.",
  form: "Slide {{slide}} now shows {{now}}, not {{was}}.",
  form_chart: "a chart",
  form_table: "a table",
  form_tiles: "figure tiles",
  form_words: "text only",
  declined_why: "Slide {{slide}} wasn't changed: {{why}}",
  declined_one: "Slide {{slides}} wasn't changed; Moe has the reason.",
  declined_many: "Slides {{slides}} weren't changed; Moe has the reasons.",
  not_added_why: "The slide after {{slide}} wasn't added: {{why}}",
  not_added_one: "The slide after {{slides}} wasn't added; Moe has the reason.",
  not_added_many: "The slides after {{slides}} weren't added; Moe has the reasons.",
  other_one: "1 change wasn't made; Moe has the reason.",
  other_many: "{{n}} changes weren't made; Moe has the reasons.",
});

/** The longest reason the card gives for a slide not changed, as it was written; a longer one is shortened by sentence. */
const REASON_CHARS = 200;

/** Sentences, split after . ! or ? before a capital or a quote (figures such as 5.50% stay whole). */
const reasonSentences = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+(?=[\p{Lu}“"‘'])/u)
    .filter(Boolean);

/**
 * The card's words for the changes declined, short (tester 10 Nov, job 597dc96c: seven reasons of 400 to 700
 * characters each, the card cut after the second): a reason that is short already, as it is; a longer one for a slide as
 * "Slide 3 wasn't changed: " and its first sentence, when that is short; else the slide is named with the others whose
 * reasons Moe has (outcome.declined keeps every reason whole, for Moe's next turn).
 */
export function shortDeclines(whys: readonly string[]): string[] {
  const w = editedLine();
  const out: string[] = [];
  /** Slides not changed, and new slides not added (by the slide they follow), whose reasons only Moe gets. */
  const bare = { changed: [] as number[], added: [] as number[] };
  let other = 0;
  // The two endings a reason has (slide-maker/edit.ts declined, notAdded).
  const forms = [
    { tail: /,? so slide (\d+) wasn't changed\.$/, of: "changed" as const, says: w.declined_why },
    {
      tail: /,? so the slide after (\d+) wasn't added\.$/,
      of: "added" as const,
      says: w.not_added_why,
    },
  ];
  for (const raw of whys) {
    const why = raw.replace(/\s+/g, " ").trim();
    if (!why) continue;
    if (why.length <= REASON_CHARS) {
      out.push(why);
      continue;
    }
    const form = forms.find((f) => f.tail.test(why));
    const slide = form ? form.tail.exec(why)![1]! : null;
    const first = reasonSentences(why)[0] ?? "";
    // The first sentence alone, without its own ending when it is the whole reason.
    const lead = form ? first.replace(form.tail, "").replace(/[.;:]+$/, "") : "";
    if (form && slide && lead && lead.length <= REASON_CHARS - 40)
      out.push(fill(form.says, { slide, why: `${lead.charAt(0).toLowerCase()}${lead.slice(1)}.` }));
    else if (form && slide) bare[form.of].push(Number(slide));
    else if (first.length <= REASON_CHARS) out.push(first);
    else other++;
  }
  const listed = (ns: number[]) => listWords([...new Set(ns)].sort((a, z) => a - z));
  if (bare.changed.length)
    out.push(
      fill(bare.changed.length === 1 ? w.declined_one : w.declined_many, {
        slides: listed(bare.changed),
      })
    );
  if (bare.added.length)
    out.push(
      fill(bare.added.length === 1 ? w.not_added_one : w.not_added_many, {
        slides: listed(bare.added),
      })
    );
  // Never a change left unsaid: a long reason of no known form is counted.
  if (other) out.push(fill(other === 1 ? w.other_one : w.other_many, { n: String(other) }));
  return out;
}

/** The most characters of the change card's line (the card's field holds this many: FileJob.edited.line). */
export const LINE_CHARS = 600;

/**
 * The card's line from its sentences, whole (tester 10 Nov, job 597dc96c: a line cut at 600 characters ended "…the US
 * 10-y"): each sentence in order while it fits, the ones that don't left out and counted in a last sentence that says how
 * many more Moe has. Never a sentence cut in two.
 */
export function fitLine(parts: readonly string[], max = LINE_CHARS): string {
  const w = editedLine();
  const said = parts.map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
  const all = said.join(" ");
  if (all.length <= max) return all;
  const more = (n: number) => fill(n === 1 ? w.more_one : w.more_many, { n: String(n) });
  // Room for the count at its longest (left out cannot pass the number of sentences).
  const room = max - more(said.length).length - 1;
  const kept: string[] = [];
  let used = 0;
  for (const s of said) {
    const add = (kept.length ? 1 : 0) + s.length;
    if (used + add <= room) {
      kept.push(s);
      used += add;
    }
  }
  return [...kept, more(said.length - kept.length)].join(" ");
}

/** The card's line for a change made (never before the file holds it); a simpleslides deck's too (simpleslides/change.ts). */
export function editedWords(o: {
  changed: number[];
  added?: number[];
  removed?: number[];
  /** Slides in the file before the change. */
  total: number;
  declined: string[];
  title: string | null;
  /** Changed slides that started from the analyst's own edits, every sentence they typed still on them. */
  fromEdits: number[];
  /** Changed slides that started from the analyst's edits, with the sentences they typed that the change replaced. */
  typedGone?: { page: number; sentences: string[] }[];
  /** Changed slides whose words alone changed, in place (their layout is the analyst's). */
  wordsOnly: number[];
  /** Slides asked for that came out with the same words: as they were. */
  same: number[];
  /** Figures a changed slide already showed that their check would fail now, one line each (walk 5 Nov, Check B). */
  kept?: string[];
  /** 3.5.12: slides moved, each by its place before and its place in the deck as saved. */
  moved?: { from: number; to: number }[];
}): string {
  const w = editedLine();
  const added = o.added ?? [];
  const removed = o.removed ?? [];
  const moved = o.moved ?? [];
  const parts: string[] = [];
  const others = Math.max(0, o.total - o.changed.length - removed.length);
  if (!added.length && !removed.length && o.changed.length)
    parts.push(
      fill(
        others === 1
          ? o.changed.length === 1
            ? w.one_other_one
            : w.many_other_one
          : o.changed.length === 1
            ? w.one
            : w.many,
        {
          slides: listWords(o.changed),
          others: String(others),
        }
      )
    );
  else if (o.changed.length || added.length || removed.length) {
    const said = [
      o.changed.length
        ? fill(o.changed.length === 1 ? w.changed_one : w.changed_many, {
            slides: listWords(o.changed),
          })
        : "",
      added.length
        ? fill(added.length === 1 ? w.added_one : w.added_many, { slides: listWords(added) })
        : "",
      removed.length
        ? fill(removed.length === 1 ? w.removed_one : w.removed_many, {
            slides: listWords(removed),
          })
        : "",
    ].filter(Boolean);
    const line = said.join("; ");
    parts.push(
      `${line.charAt(0).toUpperCase()}${line.slice(1)}${fill(others === 1 ? w.others_one : w.others, { others: String(others) })}`
    );
  } else if (!o.title && !moved.length) parts.push(w.none);
  for (const m of moved) parts.push(fill(w.moved, { slide: String(m.from), to: String(m.to) }));
  if (o.title) parts.push(fill(w.title, { title: o.title }));
  parts.push(...shortDeclines(o.declined));
  const about = (pages: number[], one: string, many: string) => {
    if (pages.length)
      parts.push(fill(pages.length === 1 ? one : many, { slides: listWords(pages) }));
  };
  about(o.fromEdits, w.layout_one, w.layout_many);
  for (const g of o.typedGone ?? [])
    parts.push(
      fill(g.sentences.length === 1 ? w.typed_gone_one : w.typed_gone_many, {
        slides: String(g.page),
        words: listWords(g.sentences.map((s) => `“${s}”`)),
      })
    );
  about(o.wordsOnly, w.words_one, w.words_many);
  about(o.same, w.same_one, w.same_many);
  parts.push(...(o.kept ?? []));
  return fitLine(parts);
}

const NO_PLAN =
  "That file has no slide plan in it (it was made before this slide maker), so its slides can't be changed one by one. New slides can be made from the same simpledoc.";

/** No slide whose words alone change. */
const NO_WORDS: WordsResult = { done: new Map(), declined: [], usd: 0, timings: [] };

/** The plan, and what Moe drew on each of its slides, by row (null: no record, read as the analyst's layout). */
type Source = { file: PlanFile; drawn: (SlideSeen | null)[] };

/**
 * The plan with what Moe drew: its own record (`drawn`), carried in the plan since Moe drew each slide. A plan saved
 * before the record was kept has none: the file it came in stands for it, as before (that file may be one of Moe's
 * changes, so it can hold hand edits made before it; remaking the deck ends that).
 */
function sourceOf(file: PlanFile, bytes: Buffer): Source {
  if (file.drawn) return { file, drawn: file.drawn };
  const read = drawnOf(bytes, file.plan);
  return { file, drawn: file.plan.slides.map((_, row) => read[row] ?? null) };
}

/** The plan: in the file as it is now, else in the newest earlier version that carries it. */
async function planSource(
  current: Buffer,
  edit: DeckEdit,
  deps: Pick<AgentDeps, "readVersions">
): Promise<Source | null> {
  const own = planOf(current);
  if (own) return sourceOf(own, current);
  for (const read of (await deps.readVersions?.(edit.fileId)) ?? []) {
    const bytes = await read().catch(() => null);
    const file = bytes ? planOf(bytes) : null;
    if (file && bytes) return sourceOf(file, bytes);
  }
  return null;
}

/** Words of a slide, for matching a slide moved by hand to its plan slide. */
const wordsOf = (paras: readonly string[]) =>
  new Set(
    paras
      .join(" ")
      .toLowerCase()
      .split(/[^a-z0-9%]+/)
      .filter((w) => w.length > 2)
  );

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / Math.max(a.size, b.size);
}

/** The plan row of the file's slide `page` (1 is the cover), or -1 when it has none (a slide added by hand). */
function rowFinder(source: Source, now: DeckSlides): (page: number) => number {
  const plan = source.file.plan;
  const first = firstPage(plan);
  const sameCount = now.length === plan.slides.length + first - 1;
  let byWords: number[] | null = null;
  return (page) => {
    if (page < first || page > now.length) return -1;
    if (sameCount) return page - first;
    byWords ??= rowsByWords(source, now, first);
    return byWords[page - first]!;
  };
}

/**
 * Slides were added or removed by hand: each page's plan slide is the one whose words these are, when one clearly is
 * (half its words or more). Plan slides can read alike (two "points" slides with the same items): a page whose words
 * match several equally takes the one at its own place in the plan, counted on from the page before it that matched (so
 * slides added by hand before it, and plan slides removed before that, are counted out), never simply the first.
 */
function rowsByWords(source: Source, now: DeckSlides, first: number): number[] {
  const drawn = source.drawn.map((m) => (m ? wordsOf(m.paragraphs) : null));
  const out: number[] = [];
  let prev = -1;
  for (let page = first; page <= now.length; page++) {
    const mine = wordsOf(now[page - 1]!.paragraphs);
    const scores = drawn.map((d) => (d ? overlap(mine, d) : 0));
    const best = Math.max(0, ...scores);
    const rows = best >= 0.5 ? scores.flatMap((s, r) => (s === best ? [r] : [])) : [];
    if (!rows.length) {
      out.push(-1);
      continue;
    }
    // The row this page would have if nothing moved since the last page that matched. A plan slide removed since then
    // can only put its row later, so of two rows as near, the later one.
    const at = prev + 1;
    const row = rows.reduce((a, r) => {
      const d = Math.abs(r - at) - Math.abs(a - at);
      return d < 0 || (d === 0 && r > a) ? r : a;
    });
    out.push(row);
    prev = row;
  }
  return out;
}

/**
 * How a slide asked to change is changed, from what the analyst sees on it against what Moe drew there (never its
 * bytes: an editor's save writes every slide again, the ones nobody touched included):
 *   refill      Moe's slide, as Moe drew it or with words changed by hand (`hand`): filled again from its words as the
 *               file holds them now, and laid out again.
 *   words       a slide whose layout is the analyst's: added by hand (no plan row), or one of Moe's they put pictures or
 *               charts on, or took some off. Only its words change, in place, so nothing they made is lost. A plan slide
 *               with no record of what Moe drew is read as the analyst's layout: losing their picture costs more than a
 *               words-only change.
 */
type Route =
  | { of: "refill"; row: number; hand: boolean }
  | { of: "words"; why: "by_hand" }
  | { of: "words"; why: "own_layout"; row: number };

function routeOf(source: Source, now: DeckSlides, page: number, row: number): Route {
  if (row < 0 || row >= source.file.plan.slides.length) return { of: "words", why: "by_hand" };
  const moe = source.drawn[row];
  const slide = now[page - 1]!;
  if (!moe || !sameObjects(slide, moe)) return { of: "words", why: "own_layout", row };
  return { of: "refill", row, hand: !sameWords(slide.paragraphs, moe.paragraphs) };
}

/** The most characters of one typed sentence the card names (a longer one is cut with "…"). */
const SENTENCE_CHARS = 140;

/** A sentence as compared: one space, one case. */
const plainWords = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** A paragraph's sentences, as typed: split after . ! or ? (and a closing quote) before a space. */
const sentencesOf = (p: string) =>
  p
    .split(/(?<=[.!?][”"’']?)\s+/)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));

/**
 * The sentences on a slide the analyst typed themselves (walk 5 Nov): those in its words now that are not in what Moe
 * drew there (#1014's record). A sentence Moe wrote that they changed by a word is theirs now; one they deleted is not
 * here. Compared with one space and one case, as the card reads them.
 */
function typedSentences(now: readonly string[], drawn: readonly string[]): string[] {
  const moe = plainWords(drawn.join(" "));
  const out: string[] = [];
  for (const s of now.flatMap(sentencesOf))
    if (!moe.includes(plainWords(s)) && !out.includes(s)) out.push(s);
  return out;
}

/** The typed sentences still on a slide's words (anywhere on it: a rewritten point that keeps one keeps it). */
const stillOn = (typed: readonly string[], paragraphs: readonly string[]) => {
  const words = plainWords(paragraphs.join(" "));
  return typed.filter((s) => words.includes(plainWords(s)));
};

/**
 * A slide's words as Moe's record keeps them: the analyst's typed sentences taken out, so a later change still reads
 * them as theirs (never "what Moe drew"). A paragraph left with nothing is not one.
 */
const withoutTyped = (paragraphs: readonly string[], typed: readonly string[]): string[] => {
  if (!typed.length) return [...paragraphs];
  const theirs = new Set(typed.map(plainWords));
  return paragraphs
    .map((p) =>
      sentencesOf(p).some((s) => theirs.has(plainWords(s)))
        ? sentencesOf(p)
            .filter((s) => !theirs.has(plainWords(s)))
            .join(" ")
        : p
    )
    .filter(Boolean);
};

type Placed = {
  changes: PlacedChange[];
  /** The pages refilled whose words had been changed by hand since Moe wrote them. */
  hand: number[];
  /** The sentences the analyst typed on each slide asked to change (refilled or words alone), by page. */
  typed: Map<number, string[]>;
  /** The slides whose words alone change, in place. */
  words: WordsTarget[];
  /** The plan row of each of those that is Moe's slide, by page: its record takes the new words. */
  wordsRows: Map<number, number>;
  adds: PlacedAdd[];
  /** Plan rows removed. */
  removes: number[];
  /** Pages removed from the file (a slide added by hand has no plan row, and goes all the same). */
  removedPages: number[];
  declined: { page: number; why: string }[];
};

/**
 * Each named slide on its plan slide, with its words as the file holds them now (or on its own, its words alone to
 * change: routeOf); each new slide after the plan slide it follows. The cover and slides past the end are refused in
 * plain words. An add past the ceiling, or a removal that would leave no slide after the cover, is declined with its
 * reason.
 */
function place(
  edit: DeckEdit,
  source: Source,
  now: DeckSlides,
  maxSlides: number,
  /**
   * Each new slide's own facts, and each change's new facts (by its index in the changes), when it was read from what it
   * names (C3b; a change since 4 Nov).
   */
  rowSources?: ReadonlyMap<number, string[]>
): Placed {
  const plan = source.file.plan;
  const first = firstPage(plan);
  const out: Placed = {
    changes: [],
    hand: [],
    typed: new Map(),
    words: [],
    wordsRows: new Map(),
    adds: [],
    removes: [],
    removedPages: [],
    declined: [],
  };
  const w = editedLine();
  const rowOf = rowFinder(source, now);
  /**
   * A change that names the cover or a slide past the end is declined on its own, once per slide, and every other change
   * goes ahead (tester 10 Nov, job 0de76a9a: slide 1 among ten changes voided all ten, and the job still ended "done").
   */
  const refused = new Set<number>();
  const named = (c: DeckChange): boolean => {
    const why =
      c.slide === 1 && plan.cover !== false && kindOf(c) !== "add"
        ? w.cover
        : c.slide > now.length
          ? fill(w.no_slide, { slide: String(c.slide), total: String(now.length) })
          : null;
    if (!why) return true;
    if (!refused.has(c.slide)) {
      refused.add(c.slide);
      out.declined.push({ page: c.slide, why });
    }
    return false;
  };
  // Removals first: they decide how many slides an add may bring.
  const removing = [
    ...new Set(edit.changes.filter((c) => kindOf(c) === "remove").map((c) => c.slide)),
  ];
  for (const page of removing.sort((a, z) => a - z)) {
    if (!named({ kind: "remove", slide: page, change: "" })) continue;
    if (now.length - out.removedPages.length - 1 < first) {
      out.declined.push({ page, why: fill(w.last_slide, { slide: String(page) }) });
      continue;
    }
    out.removedPages.push(page);
    const row = rowOf(page);
    if (row >= 0) out.removes.push(row);
  }
  let count = now.length - out.removedPages.length;
  for (const [i, c] of edit.changes.entries()) {
    const kind = kindOf(c);
    if (kind === "remove") continue;
    if (kind === "move") {
      out.declined.push({
        page: c.slide,
        why: fill(w.move_pptx, { slide: String(c.slide), to: String(c.to ?? "") }),
      });
      continue;
    }
    if (!named(c)) continue;
    if (kind === "add") {
      if (count + 1 > maxSlides) {
        out.declined.push({
          page: c.slide,
          why: fill(w.too_many, { max: String(maxSlides), slide: String(c.slide) }),
        });
        continue;
      }
      count++;
      // After the cover (or before the first slide): the first plan row; else after the plan row of the slide named.
      const afterRow = c.slide < first ? -1 : rowOf(c.slide);
      out.adds.push({
        afterRow: afterRow < 0 && c.slide >= first ? plan.slides.length - 1 : afterRow,
        after: c.slide,
        ask: c.change,
        ...(c.headline ? { headline: c.headline } : {}),
        ...(rowSources?.has(i) ? { sources: rowSources.get(i)! } : {}),
      });
      continue;
    }
    if (out.removedPages.includes(c.slide)) continue;
    const route = routeOf(source, now, c.slide, rowOf(c.slide));
    if (route.of === "words") {
      // A second change named for the same slide joins the first, as a refilled slide's does (edit.ts).
      const had = out.words.find((x) => x.page === c.slide);
      if (had) had.change = `${had.change}; ${c.change}`;
      else
        out.words.push({
          page: c.slide,
          change: c.change,
          paragraphs: now[c.slide - 1]!.paragraphs,
        });
      if (route.why === "own_layout") {
        out.wordsRows.set(c.slide, route.row);
        const moe = source.drawn[route.row];
        if (moe)
          out.typed.set(c.slide, typedSentences(now[c.slide - 1]!.paragraphs, moe.paragraphs));
      }
      continue;
    }
    if (route.hand && !out.hand.includes(c.slide)) out.hand.push(c.slide);
    const typed = route.hand
      ? typedSentences(now[c.slide - 1]!.paragraphs, source.drawn[route.row]!.paragraphs)
      : [];
    if (typed.length) out.typed.set(c.slide, typed);
    out.changes.push({
      row: route.row,
      page: c.slide,
      change: c.change,
      current: now[c.slide - 1]!.paragraphs,
      ...(typed.length ? { typed } : {}),
      ...(rowSources?.has(i) ? { sources: rowSources.get(i)! } : {}),
    });
  }
  return out;
}

type DeckEdited = {
  /** The file as it will be saved (the plan inside it). */
  bytes: Buffer;
  made: MakeResult;
  /** The facts the plan carries (the title in them when it changed). */
  facts: PlanFile["facts"];
  /** The card's line. */
  line: string;
  /** The slides whose words in the saved file differ from before (as the file was numbered). */
  changed: number[];
  /** The slides asked for that came out with the same words: left as they were. */
  same: number[];
  /** The slides each new one follows, as the file was. */
  added: number[];
  removed: number[];
  declined: { page: number; why: string }[];
  /** Pages in the file after the change. */
  total: number;
  /** True when the title changed (the file's name follows it). */
  retitled: boolean;
  /**
   * Figures a changed slide already showed that their check would fail now, and a slide added as its material's own
   * sentences, one line each (also in `line`).
   */
  kept: string[];
  /**
   * Nothing landed: every change was declined, each with its reason in `line` (walk 5 Nov, Check B). The file is left
   * as it is (no new version); the job ends done, its card saying what wasn't changed and why, never "didn't finish".
   */
  unchanged?: true;
  /** Nothing landed because the change reached its cost or time limit: Try again may make it (walk 10 Nov). */
  retry?: true;
};

/**
 * Every change declined (the facts can't carry it, no such slide, the most slides; or the change's cost limit, which a
 * retry may get past: `retry`): the file as it is, nothing written, and the card's line the reasons.
 */
function nothingChanged(
  current: Buffer,
  source: Source,
  now: DeckSlides,
  why: readonly string[],
  /** A slide was not made because the change reached its cost or time limit: a retry may make it. */
  limited = false
): DeckEdited {
  const plan = source.file.plan;
  return {
    bytes: current,
    made: { plan, pages: [], pptx: current, log: { facts: [], checks: [] }, usd: 0, timings: [] },
    facts: source.file.facts,
    line: fitLine(shortDeclines(why)) || editedLine().none,
    changed: [],
    same: [],
    added: [],
    removed: [],
    declined: [],
    total: now.length,
    retitled: false,
    kept: [],
    unchanged: true,
    ...(limited ? { retry: true as const } : {}),
  };
}

/** The letter a deck's new slides' facts are kept under ("E1", "E2"): the plan's own ids never take it by accident. */
const ADDED = "E";

/**
 * The plan's facts with the change's material joined to them (C3b; a change's since 4 Nov): each new source under its
 * own id (E1, E2, past any E already there, so a later change finds every slide's facts in the file), its citation marks
 * and Sources moved past the deck's own, so one `citations` list still names the real source behind every mark. Returns
 * the facts and each reading row's source ids, by its index in the changes.
 */
export function withAddedFacts(
  base: FactsInput,
  material: AddMaterial
): { facts: FactsInput; sources: Map<number, string[]> } {
  const sources = new Map<number, string[]>();
  if (!material.facts.sources.length) return { facts: base, sources };
  const by = Math.max(
    0,
    ...(base.citations ?? []).map((c) => c.n),
    ...base.sources.map((s) => maxCite(s.text))
  );
  let next = Math.max(
    0,
    ...base.sources.map((s) => (s.id.startsWith(ADDED) ? Number(s.id.slice(1)) || 0 : 0))
  );
  const ids = new Map<string, string>();
  const added = material.facts.sources.map((s) => {
    const id = `${ADDED}${++next}`;
    ids.set(s.id, id);
    const { figures: _figures, ...rest } = s;
    void _figures;
    // A file's own text is never renumbered: its marks are its own, not this deck's citations (facts.ts primary).
    return { ...rest, id, text: s.primary ? s.text : shiftCites(s.text, by) };
  });
  for (const [i, row] of material.rows)
    sources.set(
      i,
      row.sources.flatMap((s) => (ids.has(s) ? [ids.get(s)!] : []))
    );
  const citations = [
    ...(base.citations ?? []),
    ...(material.facts.citations ?? []).map((c) => ({ ...c, n: c.n + by })),
  ];
  return {
    facts: {
      ...base,
      sources: [...base.sources, ...added],
      ...(citations.length ? { citations } : {}),
    },
    sources,
  };
}

/**
 * What Moe drew on each plan slide once this change is saved, by its row in the plan now. A slide this change drew
 * (refilled and put in, or added) reads as it drew it, Moe's own pictures and charts counted. One of Moe's slides whose
 * words alone changed takes its new words and keeps the pictures and charts Moe drew, so what the analyst put on it stays
 * theirs. Every other slide keeps its record as it was (its words retitled in place when the title changed): never read
 * from the file, which holds the analyst's edits. Sentences the analyst typed that a change kept are never recorded as
 * Moe's (walk 5 Nov): the next change still reads them as theirs.
 */
function drawnNow(
  source: Source,
  o: {
    r: { plan: PlanFile["plan"]; pptx: Buffer; rows: (number | null)[] } | null;
    /** Plan rows (now) this change drew. */
    wrote: number[];
    /** The analyst's typed sentences still on a slide this change drew, by its plan row now: never Moe's words. */
    typed: ReadonlyMap<number, string[]>;
    /**
     * Moe's slides whose words alone changed: their row in the plan as it was, and their words now (the analyst's typed
     * sentences taken out by the caller).
     */
    reworded: { row: number; paragraphs: string[] }[];
    title: { from: string; to: string } | null;
  }
): (SlideSeen | null)[] {
  const fresh = o.r ? drawnOf(o.r.pptx, o.r.plan) : [];
  const wrote = new Set(o.wrote);
  const words = new Map(o.reworded.map((x) => [x.row, x.paragraphs]));
  const was = o.r?.rows ?? source.file.plan.slides.map((_, row) => row);
  return was.map((old, row) => {
    if (wrote.has(row)) {
      const drew = fresh[row];
      return drew
        ? { ...drew, paragraphs: withoutTyped(drew.paragraphs, o.typed.get(row) ?? []) }
        : null;
    }
    const had = old === null ? null : (source.drawn[old] ?? null);
    if (!had) return null;
    const now = words.get(old!);
    if (now) return { ...had, paragraphs: now };
    return o.title
      ? { ...had, paragraphs: retitledWords(had.paragraphs, o.title.from, o.title.to) }
      : had;
  });
}

/** The change, made: the file as it will be saved, and what was done. Throws AgentError in plain words. */
export async function editDeck(
  edit: DeckEdit,
  deps: AgentDeps,
  maker: Parameters<typeof editSlides>[2],
  opts: {
    maxSlides: number;
    /**
     * The material of the new slides and of the changes that name theirs, read from what each names (C3b), given the
     * deck's title: a new slide is made from it, as an outline row's slide is, and a changed slide's new words may use
     * it beside the facts it was made from. Absent (an older caller): both draw on the plan's facts.
     */
    addMaterial?: (title: string) => Promise<AddMaterial>;
  }
): Promise<DeckEdited> {
  const current = deps.readDocument ? await deps.readDocument(edit.fileId) : null;
  if (!current) throw new AgentError("That file couldn't be read, so nothing was changed.");
  const found = await planSource(current, edit, deps);
  if (!found) throw new AgentError(NO_PLAN);
  const material =
    opts.addMaterial && edit.changes.some(readsMaterial)
      ? await opts.addMaterial(found.file.plan.title)
      : null;
  const joined = material ? withAddedFacts(found.file.facts, material) : null;
  const source: Source = joined
    ? { ...found, file: { ...found.file, facts: joined.facts } }
    : found;
  const now = deckSlides(current);
  try {
    const placed = place(edit, source, now, opts.maxSlides, joined?.sources);
    const oldTitle = source.file.plan.title;
    const title = edit.title && edit.title !== oldTitle ? edit.title : null;
    const removedPages = placed.removedPages;
    if (
      !placed.changes.length &&
      !placed.words.length &&
      !placed.adds.length &&
      !removedPages.length &&
      !title
    )
      throw new SlideEditError(placed.declined.map((d) => d.why));
    const facts = title ? { ...source.file.facts, title } : source.file.facts;
    // The plan's slides refilled, added and removed, and the words of the analyst's own slides, at the same time.
    const planned = placed.changes.length || placed.adds.length || placed.removes.length || title;
    const [refills, words] = await Promise.all([
      planned
        ? editSlides(source.file, placed.changes, maker, {
            title,
            adds: placed.adds,
            removes: placed.removes,
          }).catch((e: unknown) => {
            // Every refill declined: the words of the analyst's own slides may still change, slides may still go, and
            // its reasons join the others (a cover declined in place() among them).
            if (e instanceof SlideEditError) return e;
            throw e;
          })
        : null,
      placed.words.length
        ? editWords(
            readFacts(facts, lookOf(source.file.plan.look), source.file.plan.labPalette),
            placed.words,
            maker
          )
        : NO_WORDS,
    ]);
    const r = refills instanceof SlideEditError ? null : refills;
    const planDeclined = refills instanceof SlideEditError ? refills.reasons : [];
    if (!r && !words.done.size && !removedPages.length)
      throw new SlideEditError(
        [
          ...placed.declined.map((d) => d.why),
          ...planDeclined,
          ...words.declined.map((d) => d.why),
        ],
        { limited: (refills instanceof SlideEditError && refills.limited) || !!words.limited }
      );
    const first = r ? firstPage(r.plan) : firstPage(source.file.plan);
    const base = title ? retitle(current, oldTitle, title) : current;
    const before = title ? deckSlides(base) : now;
    // "Changed" is what the saved file shows: a refilled page whose words come out as the slide reads now is not put
    // in (it stays as it was, the analyst's layout included), and is said to have come out the same.
    const fresh = r ? deckSlides(r.pptx) : [];
    const refilled = (r?.changed ?? []).map((c) => ({
      ...c,
      same: sameWords(fresh[c.row + first - 1]?.paragraphs ?? [], before[c.page - 1]!.paragraphs),
    }));
    const written = refilled.filter((c) => !c.same);
    // "Starting from your edits" only when every sentence the analyst typed is still on the slide (walk 5 Nov); else the
    // card names the ones the change replaced (the earlier version keeps them). The record keeps the survivors theirs.
    const typedKept = new Map<number, string[]>();
    const typedGone: { page: number; sentences: string[] }[] = [];
    const fromEdits: number[] = [];
    for (const c of written) {
      const typed = placed.typed.get(c.page) ?? [];
      const kept = stillOn(typed, fresh[c.row + first - 1]?.paragraphs ?? []);
      if (kept.length) typedKept.set(c.row, kept);
      const gone = typed.filter((s) => !kept.includes(s));
      if (gone.length)
        typedGone.push({
          page: c.page,
          sentences: gone.map((s) =>
            s.length > SENTENCE_CHARS ? `${s.slice(0, SENTENCE_CHARS - 1).trimEnd()}…` : s
          ),
        });
      else if (placed.hand.includes(c.page)) fromEdits.push(c.page);
    }
    // The analyst's own slides: only the paragraphs whose words differ are put in.
    const reworded = placed.words.flatMap((t) => {
      const out = words.done.get(t.page);
      const changes = new Map<number, string>();
      out?.forEach((p, i) => {
        if (p !== t.paragraphs[i]) changes.set(i, p);
      });
      return changes.size ? [{ page: t.page, words: changes }] : [];
    });
    const same = [
      ...refilled.filter((c) => c.same).map((c) => c.page),
      ...[...words.done.keys()].filter((page) => !reworded.some((x) => x.page === page)),
    ].sort((a, z) => a - z);
    const added = r ? r.added : [];
    // A new title is laid out again on every page only on Moe's own file as made: byte for byte as Moe wrote it (an
    // editor's save writes it again), and every slide reads as the plan draws it (no hand edit carried over from a
    // change before). Else the title's words are swapped in place, so every hand edit stays.
    const fingerprints = planOf(current)?.made;
    const asMade =
      !!r &&
      !!fingerprints &&
      fingerprints.length === now.length &&
      fingerprints.every((h, i) => h === now[i]!.hash) &&
      fresh.length === before.length &&
      before.every(
        (s, i) =>
          written.some((c) => c.page === i + 1) ||
          (sameWords(s.paragraphs, fresh[i]!.paragraphs) && sameObjects(s, fresh[i]!))
      );
    let bytes: Buffer;
    let drawn: (SlideSeen | null)[];
    if (title && asMade && !removedPages.length && !added.length && !reworded.length) {
      bytes = r!.pptx;
      drawn = drawnOf(r!.pptx, r!.plan);
    } else {
      const own = reworded.length ? rewordSlides(base, reworded) : base;
      const steps: SpliceStep[] = [
        ...written.map((c) => ({ at: c.page, from: c.row + first })),
        ...added.map((a) => ({ after: a.after, from: a.row + first })),
        ...removedPages.map((page) => ({ remove: page })),
      ];
      bytes = steps.length ? spliceSlides(own, r?.pptx ?? own, steps) : own;
      const ownNow = reworded.length ? deckSlides(own) : [];
      drawn = drawnNow(source, {
        r,
        wrote: [...written, ...added].map((c) => c.row),
        typed: typedKept,
        reworded: reworded.flatMap((x) => {
          const row = placed.wordsRows.get(x.page);
          if (row === undefined) return [];
          const words = ownNow[x.page - 1]!.paragraphs;
          return [{ row, paragraphs: withoutTyped(words, placed.typed.get(x.page) ?? []) }];
        }),
        title: title ? { from: oldTitle, to: title } : null,
      });
    }
    // The preview draws only the pages this change wrote, as they are in the file now.
    if (r) {
      const drawn = new Set([
        ...written.map((c) => c.row + first),
        ...added.map((a) => a.row + first),
      ]);
      preview(
        maker,
        r.pages.filter((p) => drawn.has(p.page))
      );
    }
    const all = [...placed.declined, ...(r?.declined ?? []), ...words.declined].sort(
      (a, z) => a.page - z.page
    );
    const changed = [...written.map((c) => c.page), ...reworded.map((x) => x.page)].sort(
      (a, z) => a - z
    );
    const addedAfter = added.map((a) => a.after).sort((a, z) => a - z);
    // Figures a written slide already showed that their check would fail now (walk 5 Nov, Check B): the change landed,
    // and the card and Moe are told, one line each. A slide put back as it was says nothing of its figures.
    // A slide added as its material's own sentences (salvage.ts, one rule with a new deck's slides) says so, once.
    // A written slide whose exhibit changed kind (a table now a chart, a chart now text) says so, one line each (tester
    // 10 Nov, job 597dc96c: slides 2 and 7 lost their table and chart and nothing said it). Read from what Moe drew
    // there before and what this change drew, never from the words asked.
    const w = editedLine();
    const formWord = {
      chart: w.form_chart,
      table: w.form_table,
      tiles: w.form_tiles,
      words: w.form_words,
    };
    // The slide was refilled only when it reads as Moe drew it (routeOf: its pictures and charts are the plan's), so the
    // plan's old slide is what the file showed.
    const forms = r
      ? written.flatMap((c) => {
          const old = r.rows[c.row];
          const was =
            old === null || old === undefined ? null : source.file.plan.slides[old]?.slide;
          if (!was) return [];
          const before = exhibitOf(blockTypesOf(was));
          const after = exhibitOf(blockTypesOf(r.plan.slides[c.row]?.slide));
          return before === after
            ? []
            : [
                {
                  page: c.page,
                  lines: [
                    fill(w.form, {
                      slide: String(c.page),
                      was: formWord[before],
                      now: formWord[after],
                    }),
                  ],
                },
              ];
        })
      : [];
    // One slide's lines together, in slide order: its form, then its notes.
    const kept = [
      ...[...forms, ...(r?.notes ?? []).filter((n) => written.some((c) => c.page === n.page))]
        .map((x, i) => ({ ...x, i }))
        .sort((a, z) => a.page - z.page || a.i - z.i)
        .flatMap((n) => n.lines),
      ...[...added].sort((a, z) => a.after - z.after).flatMap((a) => (a.note ? [a.note] : [])),
    ];
    const plan = r?.plan ?? source.file.plan;
    const result: MakeResult = {
      ...(r ?? { plan, pages: [], pptx: bytes, log: { facts: [], checks: [] } }),
      usd: (r?.usd ?? 0) + words.usd,
      timings: [...(r?.timings ?? []), ...words.timings],
    };
    return {
      bytes: withPlan(bytes, { plan, facts, drawn }),
      made: result,
      facts,
      line: editedWords({
        changed,
        added: addedAfter,
        removed: removedPages,
        total: now.length,
        declined: [...all.map((d) => d.why), ...planDeclined],
        title,
        fromEdits: fromEdits.sort((a, z) => a - z),
        typedGone: typedGone.sort((a, z) => a.page - z.page),
        wordsOnly: reworded.map((x) => x.page).sort((a, z) => a - z),
        same,
        kept,
      }),
      kept,
      changed,
      same,
      added: addedAfter,
      removed: removedPages,
      declined: all,
      total: now.length + added.length - removedPages.length,
      retitled: !!title,
    };
  } catch (e) {
    if (e instanceof SlideEditError)
      return nothingChanged(current, source, now, e.reasons, e.limited);
    throw e;
  }
}

/**
 * Before Start, on the change card (CEO 4 Nov: the analyst learns it before paying): each asked slide whose words alone
 * can change, by its index in the changes, with the line that says so. Read as the job reads the file and its plan
 * (routeOf), with no model call. A file that can't be read, or has no plan, says nothing here: the job says it.
 */
export async function wordsOnlyAhead(
  edit: DeckEdit,
  deps: Pick<AgentDeps, "readDocument" | "readVersions">
): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const asked = edit.changes.flatMap((c, i) => (kindOf(c) === "change" ? [{ c, i }] : []));
  if (!asked.length || !deps.readDocument) return out;
  const current = await deps.readDocument(edit.fileId);
  const source = current ? await planSource(current, edit, deps) : null;
  if (!current || !source) return out;
  const now = deckSlides(current);
  const rowOf = rowFinder(source, now);
  const first = firstPage(source.file.plan);
  const removed = new Set(edit.changes.filter((c) => kindOf(c) === "remove").map((c) => c.slide));
  const w = editedLine();
  for (const { c, i } of asked) {
    if (c.slide < first || c.slide > now.length || removed.has(c.slide)) continue;
    const route = routeOf(source, now, c.slide, rowOf(c.slide));
    if (route.of === "words")
      out.set(
        i,
        fill(route.why === "by_hand" ? w.by_hand_ahead : w.own_layout_ahead, {
          slide: String(c.slide),
        })
      );
  }
  return out;
}

/**
 * Before Start, on the change card, and again at Start (walk 4 Nov, slide 2): each changed slide drawn as figure tiles
 * whose fill would have fewer than two figures in reach, by the index of its first change, with the line that says so.
 * A tiles slide is refilled with the facts it was made from plus what its changes name; with fewer than two figures
 * there, the job could only fail ("KPI tiles take 2 to 6 tiles"), so the card says it first and its button waits.
 * Read as the job reads the file, its plan and the material (no model call). What it can't see is intent: an ask to take
 * the figures off a tiles slide that has them in reach still reaches the job. A change naming the answer still being
 * written is not judged (its figures are not known yet); a file that can't be read, or has no plan, says nothing here.
 */
export async function tilesAhead(
  edit: DeckEdit,
  deps: Pick<AgentDeps, "readDocument" | "readVersions">,
  material: AddMaterial | null
): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const asked = edit.changes.flatMap((c, i) => (kindOf(c) === "change" ? [{ c, i }] : []));
  if (!asked.length || !deps.readDocument) return out;
  const current = await deps.readDocument(edit.fileId);
  const source = current ? await planSource(current, edit, deps) : null;
  if (!current || !source) return out;
  const plan = source.file.plan;
  const joined = material ? withAddedFacts(source.file.facts, material) : null;
  const facts = readFacts(joined?.facts ?? source.file.facts, lookOf(plan.look), plan.labPalette);
  const now = deckSlides(current);
  const rowOf = rowFinder(source, now);
  const first = firstPage(plan);
  const removed = new Set(edit.changes.filter((c) => kindOf(c) === "remove").map((c) => c.slide));
  const slides = new Map<number, { i: number; c: DeckChange }[]>();
  for (const x of asked) slides.set(x.c.slide, [...(slides.get(x.c.slide) ?? []), x]);
  for (const [page, on] of slides) {
    if (page < first || page > now.length || removed.has(page)) continue;
    const route = routeOf(source, now, page, rowOf(page));
    if (route.of !== "refill") continue;
    const planned = plan.slides[route.row]!.planned;
    if (!planned.blocks.includes("kpi_tiles")) continue;
    const toCome = material?.toCome ?? null;
    if (toCome !== null && on.some(({ c }) => namesAnswer(c.from, toCome))) continue;
    const items = new Set(planned.from);
    const named = new Set(on.flatMap(({ i }) => joined?.sources.get(i) ?? []));
    const inReach = new Set(
      [...facts.figures.values()]
        .filter((f) => items.has(f.itemId) || named.has(f.sourceId))
        .map((f) => f.key)
    );
    if (inReach.size < 2) out.set(on[0]!.i, fill(changeFlag().tiles, { slide: String(page) }));
  }
  return out;
}

/** The most characters of a slide's words a line names. */
const SLIDE_WORDS_CHARS = 90;

/**
 * A slide's headline, as the card names it: its first line that is not the deck's title (which every slide of Moe's
 * carries above its headline); a slide added by hand, its first line. Cut to fit.
 */
function headlineOf(paragraphs: readonly string[], deckTitle: string): string {
  const title = plainWords(deckTitle);
  const words = (paragraphs.find((p) => p.trim() && plainWords(p) !== title) ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return words.length > SLIDE_WORDS_CHARS
    ? `${words.slice(0, SLIDE_WORDS_CHARS - 1).trimEnd()}…`
    : words;
}

/** The change card's name for the slide each change names, as the file shows it (copy:slides.CARD_SLIDE). */
const cardSlide = defineTable("copy:slides.CARD_SLIDE", {
  change: "Slide {{slide}} · “{{words}}”",
  remove: "Remove slide {{slide}} · “{{words}}”",
  add: "Add a slide after {{slide}} · “{{words}}”",
  /** chat-copy-1: new slides after one slide, as the card groups them (one line, then one line per new slide). */
  add_many: "Add {{n}} slides after {{slide}} · “{{words}}”",
  move: "Move slide {{slide}} to {{to}} · “{{words}}”",
});

/**
 * The change card's "you mean this one?" (walk 5 Nov, Check A): each change's slide by its number and its headline as
 * the deck's newest saved file shows it (a slide added by hand: its first line), by the change's index. Read each time
 * the card is shown; no model call. A slide past the end, or one with no words, says nothing.
 */
export function slidesSeen(
  edit: DeckEdit,
  /** The .pptx file, or a simpleslides deck's slides as their words (simpleslides/change.ts slidesWords). */
  bytes: Buffer | readonly Pick<SlideSeen, "paragraphs">[],
  deckTitle: string
): Map<number, string> {
  const now = Buffer.isBuffer(bytes) ? deckSlides(bytes) : bytes;
  const w = cardSlide();
  const out = new Map<number, string>();
  // chat-copy-1: the new slides after one slide, counted, so the card names them once (change-offer.tsx groups them).
  const adds = new Map<number, number>();
  for (const c of edit.changes)
    if (kindOf(c) === "add") adds.set(c.slide, (adds.get(c.slide) ?? 0) + 1);
  edit.changes.forEach((c, i) => {
    const slide = c.slide >= 1 ? now[c.slide - 1] : undefined;
    const words = slide ? headlineOf(slide.paragraphs, deckTitle) : "";
    const n = kindOf(c) === "add" ? (adds.get(c.slide) ?? 1) : 1;
    if (words)
      out.set(
        i,
        fill(n > 1 ? w.add_many : w[kindOf(c)], {
          slide: String(c.slide),
          to: String(c.to ?? ""),
          n: String(n),
          words,
        })
      );
  });
  return out;
}
