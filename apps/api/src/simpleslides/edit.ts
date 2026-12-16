/**
 * simpleslides: the editor (17 Nov, the founder's call). One call, after every page is written and checked and before the
 * look, on the tier's editor (model:slides_edit, a different lab from the writer), that tightens the deck's wording into
 * plain analyst English. It is not in charge: it never changes the argument, what a slide covers, its figures or how its
 * space is used.
 *
 *   ask      the deck's words only: for each page, its title's and its body's text pieces in reading order, figures as
 *            their tokens ({A1:n4}). The markup never goes to the editor, so the structure (tags, classes, styles, chart
 *            slots, charts, facts, ground, label) is the writer's by construction. Pages past setting:slides.edit_batch
 *            go in further calls at once.
 *   check    code takes a page's edit only when every piece comes back, one for one; each piece keeps its tokens in
 *            order and every other number as written; each piece's length stays within -50% / +10% of the writer's
 *            (a few characters of slack on short pieces); no tag; its argument holds (no negation added, no rise turned
 *            into a fall or a fall into a rise) and so does what it covers (every name it gives is still there); and
 *            the page as assembled is no worse: no more figure
 *            failures, no more of code's findings, drawn no smaller, no value newly too wide. A page that fails any of
 *            these keeps the writer's words; the other pages keep their edits.
 *   stop     off per tier (setting:slides.edit.<tier>); skipped when its worst case would pass the job's cap, or too
 *            little time is left before the look's deadline. A limit, a failed call or an unreadable reply ships the
 *            writer's pages; only a Stop throws.
 *
 * What the editor changed and what code turned back is the job's record. One thing reaches the card (29 Nov, review of
 * #1359): a page whose edit was turned back because it changed what the slide claims or names (`argument`,
 * `coverage`) is named on the made deck's flags and result line (editKeptWriter), never a silent revert.
 */
import { parseDocument } from "htmlparser2";
import render from "dom-serializer";
import { Element, Text, type ChildNode, type ParentNode } from "domhandler";
import { z } from "zod";
import { defineNumber, defineText } from "../moe-content/store.js";
import type { Msg } from "../moe-next/llm.js";
import type { ModelKey, Tier } from "../moe-next/models.js";
import type { Tally } from "../slide-maker/make.js";
import { isInfo, type Assembled, type Envelope } from "./assemble.js";
import { deckLimit, deckNow } from "./bench/catalogue.js";
import { editEffort } from "./switch.js";

/* ── Bench ──────────────────────────────────────────────────────── */

/** 1 runs the editor on the tier's decks, 0 leaves the writer's words as they are. */
const editOn: Record<Tier, () => number> = {
  casual: defineNumber("setting:slides.edit.casual", 1),
  serious: defineNumber("setting:slides.edit.serious", 1),
};
export const editorOn = (tier: Tier): boolean => editOn[tier]() === 1;
/** The editor's output allowance per call (its pieces of text for the pages it is given). */
export const editTokens = defineNumber("setting:slides.edit_tokens", 8_000);
/** Pages one editor call takes; a longer deck is edited in several calls at once. */
const editBatch = defineNumber("setting:slides.edit_batch", 14);

const EDIT = `You are the deck's editor. A senior analyst wrote these slides; you tighten their wording, and nothing else. You are not in charge of the deck: never change what a slide claims, what it covers, which figures it shows or how its space is used.

You get each slide's words as a list of texts in reading order: its title's pieces, then every piece of text on the slide (a kicker, a card's bold clause and its follow-on, a table cell, a label). A figure is a token such as {A1:n4} or {growth A1:n3 A1:n9}; code writes it.

Edit every text into plain, human analyst English:
- Short, concrete sentences, one idea each; the figure carries the claim.
- Cut filler and stock phrases ("it is worth noting", "plays a pivotal role", "landscape", "robust", "underscore", "navigate", "in today's market").
- Undo the patterns that mark machine writing: the "X, not Y" or "X is not Y" contrast, lists of three for rhythm, hedges ("do not assume…", "should not be read as…"), chains of dashes, a generic claim any deck could make.
- One voice across the deck: the same word for the same thing on every slide.
- A title stays an action title: the slide's point as a sentence.
- One ask per deck section at most: where a slide that is not the recommendation or the close ends on an instruction ("approve…", "hold…", "validate before committing…"), make it state what the evidence means instead ("Margins erode if cell prices keep falling"), and never let two slides make the same ask, except the recommendation and the close, which ask for the same decision on purpose.

Code checks every slide, and a slide that breaks any of these keeps its writer's words:
- Return every text, one for one and in order: never merge, split, add or drop one. A text that needs no change comes back exactly as it is.
- Keep every token exactly as written and in the same order within its text, with the word after it that says what it counts ("{A1:n2} jobs" keeps "jobs"). Never type a figure, and keep every other number (a year, a period) as written.
- Keep each text's meaning, with its length the same or shorter: never more than a tenth longer, never under half.
- Keep what each text claims and what it covers: never turn a claim round (a rise into a fall, "has recovered" into "has not recovered"), and never drop a place, company, product or other name it gives.
- Plain text only: no tags, no markdown.
- A text that only names something (a kicker, a label, a table heading) changes only when its English is wrong.
- Never add words about the data, the sources, the review or another slide.`;
/** What the editor does (Bench content). The reply's shape is code's (RETURN_SHAPE), so the parse always matches. */
export const editPrompt = defineText("prompt:slides.EDIT", EDIT);

const RETURN_SHAPE = `Return JSON only: {"slides": [{"n": number, "texts": [string]}]}, every slide you were given, in order, each with exactly as many texts as it was given.`;

const ReplySchema = z.object({
  slides: z.array(z.object({ n: z.number().int(), texts: z.array(z.string()) })),
});

/* ── A page's words ─────────────────────────────────────────────── */

/** The text nodes of a fragment that carry words, in reading order (never inside a chart's slot). */
function wordNodes(parent: ParentNode, out: Text[] = []): Text[] {
  for (const c of parent.children as ChildNode[]) {
    if (c instanceof Text) {
      if (c.data.trim()) out.push(c);
    } else if (c instanceof Element && c.attribs["data-chart"] === undefined) wordNodes(c, out);
  }
  return out;
}

/** A page's words as the editor reads them: the title's pieces, then the body's, as written (tokens kept). */
export function wordsOf(env: Pick<Envelope, "title" | "html">): string[] {
  const t = parseDocument(env.title, { decodeEntities: true });
  const b = parseDocument(env.html, { decodeEntities: true });
  return [...wordNodes(t), ...wordNodes(b)].map((n) => n.data.trim());
}

/**
 * A page's title as one line, read as it shows (chat-copy-1, walk 8 Dec "waits ."): its text as written, the spaces
 * between pieces the writer's own (a line break is a space), never a space put between two pieces that touch
 * (`waits<em>…</em>.`). Tokens kept; spaces made one, trimmed.
 */
export function titleText(title: string): string {
  const out: string[] = [];
  const walk = (parent: ParentNode) => {
    for (const c of parent.children as ChildNode[]) {
      if (c instanceof Text) out.push(c.data);
      else if (c instanceof Element && c.name === "br") out.push(" ");
      else if (c instanceof Element && c.attribs["data-chart"] === undefined) walk(c);
    }
  };
  walk(parseDocument(title, { decodeEntities: true }));
  return out.join("").replace(/\s+/g, " ").trim();
}

/**
 * The page with its words replaced, one for one (wordsOf's order); every tag, attribute and the spaces around each piece
 * are the writer's. Null when the count differs.
 */
export function withWords(env: Envelope, texts: readonly string[]): Envelope | null {
  const t = parseDocument(env.title, { decodeEntities: true });
  const b = parseDocument(env.html, { decodeEntities: true });
  const tn = wordNodes(t);
  const bn = wordNodes(b);
  if (tn.length + bn.length !== texts.length) return null;
  [...tn, ...bn].forEach((n, k) => {
    const lead = /^\s*/.exec(n.data)![0];
    const trail = /\s*$/.exec(n.data)![0];
    n.data = `${lead}${texts[k]!.trim()}${trail}`;
  });
  const out = (d: ParentNode) => render(d.children, { encodeEntities: "utf8" });
  return { ...env, title: out(t), html: out(b) };
}

const TOKENS = /\{[^{}]*\}/g;
const tokensIn = (s: string) => (s.match(TOKENS) ?? []).map((x) => x.replace(/\s+/g, " "));
/** The numbers a piece types outside its tokens (years, periods), without the punctuation after them ("2024." is 2024). */
const numbersOutside = (s: string) => s.replace(TOKENS, " ").match(/\d+(?:[.,]\d+)*/g) ?? [];
/** Slack on a short piece's length, in characters ("Market size" may become "Market sizes"). */
const SHORT_SLACK = 4;

/**
 * The argument a piece makes, as code can prove it changed (3.5.9: the editor "may not change the argument"): how many
 * negations it has, and which way its verbs of change point. The editor may take a negation out (undoing an "X, not Y"
 * contrast is its job), never add one; and a piece that said a thing rose never comes back saying it fell, or the other
 * way round.
 */
// Review of #1359: only words that say one thing. "No", "without", "up", "more", "less", "lower" and "cut" are left
// out: an editor rewords with them either way round.
const NEGATION =
  /\b(?:not|never|cannot|(?:is|are|was|were|has|have|had|do|does|did|could|would|should)n['’]t|can['’]t|won['’]t)\b/gi;
const RISES =
  /\b(?:ris(?:e|es|ing)|rose|risen|grew|increas(?:e|es|ed|ing)|recover(?:s|ed|ing|y)?|rebound(?:s|ed|ing)?|surg(?:e|es|ed|ing)|doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing))\b/gi;
const FALLS =
  /\b(?:fall(?:s|ing|en)?|fell|declin(?:e|es|ed|ing)|decreas(?:e|es|ed|ing)|shr(?:ink|inks|ank|unk|inking)|slump(?:s|ed|ing)?|halv(?:e|es|ed|ing))\b/gi;
const count = (re: RegExp, s: string) => (s.replace(TOKENS, " ").match(re) ?? []).length;
const has = (re: RegExp, s: string) => count(re, s) > 0;

/** Why an edit changes the piece's argument ("argument"), or null when it holds. */
export function argumentProblem(was: string, now: string): string | null {
  if (count(NEGATION, now) > count(NEGATION, was)) return "argument";
  // A direction the writer never gave, where the writer gave the other one: the claim turned round.
  if (has(FALLS, now) && !has(FALLS, was) && has(RISES, was) && !has(RISES, now)) return "argument";
  if (has(RISES, now) && !has(RISES, was) && has(FALLS, was) && !has(FALLS, now)) return "argument";
  return null;
}

/**
 * The names a piece gives (3.5.9: the editor "may not change what is covered"): a word with a capital that does not
 * start a sentence ("Germany", "Vaillant", "EU"), as its stem (a possessive dropped). A name is still there when the
 * edit holds it anywhere, in any case and as the start of a longer word ("Europe" in "European").
 */
export function namesIn(s: string): string[] {
  const text = s.replace(TOKENS, " ");
  const out = new Set<string>();
  // Review of #1359: a piece of four words or fewer (a kicker, a label, a heading) and a piece set in title case name
  // nothing here: their capitals are style, not names.
  const words = text.match(/\p{L}[\p{L}'’&-]*/gu) ?? [];
  const capped = words.filter((w) => /^\p{Lu}/u.test(w)).length;
  if (words.length <= 4 || capped * 2 > words.length) return [];
  const re = /(^|[.!?:;]\s+|\s+|[("“‘'])((?:\p{Lu}[\p{L}&-]*)(?:['’]s)?)/gu;
  for (const m of text.matchAll(re)) {
    const lead = m[1] ?? "";
    const at = m.index ?? 0;
    const word = m[2]!.replace(/['’]s$/, "");
    // A sentence's first word is capitalised whatever it is: only a capital after a sentence has begun names something,
    // or a word in capitals throughout ("UK", "EU", "IEA") wherever it stands.
    const first = at === 0 || /[.!?:;]\s+$/.test(lead);
    if (first && !/^\p{Lu}{2,}$/u.test(word)) continue;
    if (word.length >= 2) out.add(word);
  }
  return [...out];
}

/** Why an edit drops what the piece covers ("coverage"), or null when it holds. */
export function coverageProblem(was: string, now: string): string | null {
  const keep = now.toLowerCase();
  return namesIn(was).some((n) => !keep.includes(n.toLowerCase())) ? "coverage" : null;
}

/** The pages whose edit was turned back because it changed what the slide claims or names: said on the card. */
export function editKeptWriter(record: Pick<EditRecord, "pages">): number[] {
  return record.pages
    .filter((p) => !p.kept && (p.why === "argument" || p.why === "coverage"))
    .map((p) => p.page);
}

/** Why one edited piece is turned back, or null when it holds. */
export function pieceProblem(was: string, now: string): string | null {
  const a = was.trim();
  const b = now.trim();
  if (!b && a) return "empty";
  if (/[<>]/.test(b)) return "tags";
  if (tokensIn(a).join("|") !== tokensIn(b).join("|")) return "tokens";
  if (numbersOutside(a).join("|") !== numbersOutside(b).join("|")) return "numbers";
  const argument = argumentProblem(a, b);
  if (argument) return argument;
  const coverage = coverageProblem(a, b);
  if (coverage) return coverage;
  // The length window: +10% / -50% unless the deck type sets its own (G2).
  const longer = 1 + deckLimit("edit_longer_pct", 10) / 100;
  const shorter = deckLimit("edit_shorter_pct", 50) / 100;
  if (b.length > Math.ceil(a.length * longer) + SHORT_SLACK) return "longer";
  if (a.length >= 2 * SHORT_SLACK && b.length < Math.floor(a.length * shorter)) return "shorter";
  return null;
}

/**
 * The figure failures (hard) and code's findings (soft) a page has, and how it is drawn. A hint, or a fault in code's
 * own drawing, never turns an edit back (G1): only what code proves does.
 */
const hardOf = (b: Pick<Assembled, "failures">) => b.failures.filter((f) => !f.soft).length;
const softOf = (b: Pick<Assembled, "failures">) =>
  b.failures.filter((f) => f.soft && !isInfo(f)).length;

/** Why an edited page, as assembled, is worse than the writer's; null when it is no worse. */
export function pageProblem(was: Assembled, now: Assembled): string | null {
  if (hardOf(now) > hardOf(was)) return "figure check";
  if (softOf(now) > softOf(was)) return "code's findings";
  if (now.fit.scale < was.fit.scale - 0.001) return "drawn smaller";
  if (now.fit.over && !was.fit.over) return "too tall";
  if ((now.fit.wide ?? 0) > (was.fit.wide ?? 0)) return "too wide";
  return null;
}

/* ── The call ───────────────────────────────────────────────────── */

/** A page the editor may edit: its reply and how it assembles, with no figure failing (never a title-only page). */
export type EditPage = {
  i: number;
  page: number;
  env: Envelope;
  built: Assembled;
  /** 28 Nov: the slide's title is the analyst's own words: the editor is told to return it as it is. */
  ownTitle?: true;
};

/** 28 Nov (live walk S6): the editor's line for slides whose title the analyst wrote themselves (Bench content). */
export const editOwnTitle = defineText(
  "prompt:slides.EDIT_OWN_TITLE",
  `A slide marked "analyst_title": true has a title the analyst wrote themselves: return its title's texts exactly as they are.`
);

/** What the editor did, for the job's record (never the card). */
export type EditRecord = {
  ran: boolean;
  skipped?: "off" | "cost" | "time" | "reply";
  model: ModelKey;
  /** Each page asked: kept (its edit taken), or turned back and why; how many pieces changed. */
  pages: { page: number; kept: boolean; why?: string; changed: number }[];
};

export type EditDeps = {
  tally: Tally;
  signal: AbortSignal;
  tier: Tier;
  model: ModelKey;
  pages: readonly EditPage[];
  /** The page as an edited reply assembles (assemble.ts assemblePage, as the writer's was). */
  assemble: (p: EditPage, env: Envelope) => Assembled;
  /** The job's spend and cap; absent: only the tally's own limit stops the call. */
  budget?: () => { spentUsd: number; limitUsd: number };
  /** No call starts within `minMs` of this (ms since the epoch). */
  deadline: number;
  minMs?: number;
};

/**
 * The editor's system message: prompt:slides.EDIT (the base), the deck type's style lines when it has any (G2), then the
 * reply's shape (code's).
 */
export function editSystem(): string {
  const style = deckNow()?.edit_style?.trim();
  return [editPrompt(), ...(style ? [style] : []), RETURN_SHAPE].join("\n\n");
}

/** The editor's messages for these pages: its brief and the reply's shape, then the pages' words as JSON. */
export function editMessages(pages: readonly EditPage[]): Msg[] {
  const slides = pages.map((p) => ({
    n: p.page,
    ...(p.ownTitle ? { analyst_title: true } : {}),
    texts: wordsOf(p.env),
  }));
  const json = JSON.stringify({ slides });
  return [
    { role: "system", content: editSystem() },
    {
      role: "user",
      content: pages.some((p) => p.ownTitle) ? `${editOwnTitle()}\n\n${json}` : json,
    },
  ];
}

/** The time the editor needs at least before the look's deadline: a whole deck's words in, then out. */
const EDIT_MIN_MS = 90_000;

/**
 * The editor over the deck: each page's edit, checked by code, as the page's new reply and assembly. Returns the pages
 * whose edit holds (the others keep the writer's), and the record. Never fails the deck; a Stop throws.
 */
export async function editDeck(
  d: EditDeps
): Promise<{ kept: { p: EditPage; env: Envelope; built: Assembled }[]; record: EditRecord }> {
  const record: EditRecord = { ran: false, model: d.model, pages: [] };
  const none = (skipped: EditRecord["skipped"]) => ({ kept: [], record: { ...record, skipped } });
  if (!editorOn(d.tier)) return none("off");
  if (!d.pages.length) return { kept: [], record };
  if (d.tally.now() + (d.minMs ?? EDIT_MIN_MS) >= d.deadline) return none("time");
  const size = Math.max(1, Math.min(40, Math.round(editBatch())));
  const batches: EditPage[][] = [];
  for (let k = 0; k < d.pages.length; k += size) batches.push(d.pages.slice(k, k + size));
  const worst = batches.reduce(
    (n, b) =>
      n + d.tally.worstUsd(editMessages(b), editTokens(), { model: d.model, ...editEffort() }),
    0
  );
  const b = d.budget?.();
  if (b && worst > b.limitUsd - b.spentUsd) return none("cost");

  d.tally.start("edit");
  const replies = await Promise.all(
    batches.map(async (batch) => {
      try {
        const r = await d.tally.ask(editMessages(batch), editTokens(), {
          model: d.model,
          ...editEffort(),
        });
        const parsed = ReplySchema.safeParse(r.data);
        return parsed.success ? { batch, slides: parsed.data.slides } : null;
      } catch (e) {
        // A Stop stops; a limit, a failed call or a reply that is no JSON leaves these pages as written.
        if (d.signal.aborted) throw e;
        return null;
      }
    })
  );
  d.tally.end();
  if (replies.every((r) => r === null)) return none("reply");
  record.ran = true;

  const kept: { p: EditPage; env: Envelope; built: Assembled }[] = [];
  for (const r of replies) {
    if (!r) continue;
    const got = new Map(r.slides.map((s) => [s.n, s.texts]));
    for (const p of r.batch) {
      const was = wordsOf(p.env);
      const texts = got.get(p.page);
      const turn = (why: string, changed = 0) =>
        void record.pages.push({ page: p.page, kept: false, why, changed });
      if (!texts) {
        turn("missing");
        continue;
      }
      if (texts.length !== was.length) {
        turn("count");
        continue;
      }
      const changed = texts.filter((t, k) => t.trim() !== was[k]).length;
      if (!changed) {
        record.pages.push({ page: p.page, kept: false, why: "unchanged", changed });
        continue;
      }
      const bad = texts.map((t, k) => pieceProblem(was[k]!, t)).find((x) => x !== null);
      if (bad) {
        turn(bad, changed);
        continue;
      }
      const env = withWords(p.env, texts);
      if (!env) {
        turn("count", changed);
        continue;
      }
      const built = d.assemble(p, env);
      const worse = pageProblem(p.built, built);
      if (worse) {
        turn(worse, changed);
        continue;
      }
      record.pages.push({ page: p.page, kept: true, changed });
      kept.push({ p, env, built });
    }
  }
  record.pages.sort((a, z) => a.page - z.page);
  return { kept, record };
}
