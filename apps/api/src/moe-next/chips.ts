/**
 * The chips under Moe's answer (CEO, 22 Oct): Moe writes them itself, as the last part of its answer, in one fenced
 * block. Either "Reply with" (`reply_with`: the analyst's likely answers to what Moe just asked) or "Next steps"
 * (`next_questions`: what the analyst could ask Moe next, with at most one `make` step that turns the answer into
 * something: the simpledoc, a deck, a spreadsheet), never both, or none:
 *
 *   ```chips
 *   {"reply_with": ["Looks right, go ahead", "Change the order: risks first"]}
 *   ```
 *   ```chips
 *   {"next_questions": ["Compare with Germany's 2025 installs", "What would change the 24 GW estimate?"],
 *    "make": {"deck": "Make a 6-slide deck on India's 2025 solar installs"}}
 *   ```
 *
 * When to offer which kind, the voice, the count and the examples are bench content (agent.ts prompt:agent.CHIPS).
 * Code takes the block out of the answer and checks its shape and lengths (splitChips): a block that is missing or
 * malformed gives no chips at all, never the other kind. Then, for the next steps only, code leaves out what it can
 * prove is no use (tidyChips): a make step the turn has no tool for, and a question that only repeats what the
 * analyst just asked or a heading of the answer. Nothing else about the words is judged here.
 */
import { MAKE_CHIP_KINDS, type MakeChip, type MakeChipKind } from "@simplesurface/shared";
import { defineNumber } from "../moe-content/store.js";

export type ChipsKind = "reply_with" | "next_questions";
export type AnswerChips = {
  kind: ChipsKind;
  items: string[];
  /** With next_questions only: the one step that turns the answer into something. */
  make?: MakeChip;
};

/**
 * How a next question reads, wherever one is written: under Moe's answer (prompt:agent.CHIPS) and under a filed line
 * (the filing call's "next", update/prompts.ts). One sentence, so the two seeds never drift apart.
 */
export const NEXT_QUESTION_VOICE = `Each is the analyst speaking to Moe, in their own words: a short research question about the subject, such as "Which retailers sell the most capsules?", never Moe asking the analyst, such as "Which risks do you want highlighted?".`;

/** How many chips the chat shows at most (0 turns them off). */
export const maxChips = defineNumber("setting:voice.max_replies", 3);
/** A chip at most, in characters. */
export const chipChars = defineNumber("setting:voice.replies_line_chars", 200);

/** Every chips fence: closed, or left open at the end of the answer (a reply cut short). */
const CHIPS_FENCE =
  /\n?[ \t]*(```|~~~)[ \t]*chips[ \t]*\r?\n([\s\S]*?)(?:\r?\n[ \t]*\1[ \t]*(?=\r?\n|$)|$)/gi;

/** The keys a chips block holds; a trailing object with any other key is the answer's own, and stays. */
const CHIP_KEYS: ReadonlySet<string> = new Set(["reply_with", "next_questions", "make"]);
/** How far back from the end a trailing chips object may start (a few short chips, with room to spare). */
const TRAILING_MAX = 4_000;
/** A fence closing the answer (on its own line, or right after the object), and one opening a block just before it. */
const CLOSING_FENCE = /(?:\r?\n|(?<=\}))[ \t]*(```|~~~)[ \t]*$/;
const OPENING_FENCE = /(^|\r?\n)[ \t]*(```|~~~)[^\n`~]*$/;
const FENCE_LINES = /^[ \t]*(?:```|~~~)/gm;

const chipsShaped = (v: unknown): boolean =>
  !!v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).length > 0 &&
  Object.keys(v).every((k) => CHIP_KEYS.has(k));

/**
 * A chips block Moe wrote without the chips fence: a JSON object closing the answer, bare or in any fence, one line or
 * many, whose only keys are reply_with, next_questions and/or make. Read by its structure (it parses, and those are its
 * keys), never its words. The answer before it and the object's text, or null when the answer ends otherwise.
 */
function trailingChips(text: string): { rest: string; body: string } | null {
  let t = text.replace(/\s+$/, "");
  const close = CLOSING_FENCE.exec(t);
  const fence = close?.[1] ?? null;
  if (close) t = t.slice(0, close.index).replace(/\s+$/, "");
  if (!t.endsWith("}")) return null;
  const floor = Math.max(0, t.length - TRAILING_MAX);
  // The shortest tail that parses is the trailing object (a longer one would end in its own closing brace).
  for (let i = t.lastIndexOf("{"); i >= floor; i = i > 0 ? t.lastIndexOf("{", i - 1) : -1) {
    let value: unknown;
    try {
      value = JSON.parse(t.slice(i));
    } catch {
      continue;
    }
    if (!chipsShaped(value)) return null;
    let rest = t.slice(0, i).replace(/[ \t]*(\r?\n)?[ \t]*$/, "");
    const open = OPENING_FENCE.exec(rest);
    // A closing fence needs its opening one right before the object. With none, a fence line there opens a block cut
    // short only when it is an opening one (an odd count of fence lines), never another block's closing fence.
    if (fence && open?.[2] !== fence) return null;
    if (open && (fence || (rest.match(FENCE_LINES)?.length ?? 0) % 2 === 1))
      rest = rest.slice(0, open.index + open[1]!.length);
    return { rest, body: t.slice(i) };
  }
  return null;
}

export type SplitChips = {
  /** The answer without any chips block. */
  answer: string;
  chips: AnswerChips | null;
  /** Set when a block was there and gave no chips: why, for the turn record. */
  dropped?: string;
};

const oneLine = (raw: string) => raw.replace(/\s+/g, " ").trim();

/** `{"deck": "…"}` (or `{"kind": "deck", "text": "…"}`): the first kind of the list that holds words. */
function makeOf(value: unknown, chars: number): MakeChip | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  if (typeof o.kind === "string" && typeof o.text === "string") {
    const kind = MAKE_CHIP_KINDS.find((k) => k === o.kind);
    const text = oneLine(o.text);
    return kind && text && text.length <= chars ? { kind, text } : null;
  }
  for (const kind of MAKE_CHIP_KINDS) {
    const raw = o[kind];
    if (typeof raw !== "string") continue;
    const text = oneLine(raw);
    if (text && text.length <= chars) return { kind, text };
  }
  return null;
}

/**
 * Checks one parsed block. Null with a reason when it is not exactly one kind of 1..max short, plain lines. A `make`
 * step rides with next_questions (or alone); with reply_with it is left out, and a malformed one never costs the
 * block its questions. The make step counts toward `max`; when the questions must give way, the first (the research
 * step) and the last (the check) are the ones kept.
 */
export function checkChips(
  value: unknown,
  limits: { max: number; chars: number }
): { chips: AnswerChips | null; dropped?: string } {
  if (limits.max <= 0)
    return { chips: null, dropped: "chips are off (setting:voice.max_replies 0)" };
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { chips: null, dropped: "the block is not an object" };
  const o = value as Record<string, unknown>;
  const kinds = (["reply_with", "next_questions"] as const).filter((k) => k in o);
  const make = "make" in o ? makeOf(o.make, limits.chars) : null;
  if (kinds.length === 0 && make) return { chips: { kind: "next_questions", items: [], make } };
  if (kinds.length !== 1)
    return {
      chips: null,
      dropped: kinds.length ? "both kinds in one block" : "neither reply_with nor next_questions",
    };
  const kind = kinds[0]!;
  const list = o[kind];
  if (!Array.isArray(list) || !list.every((x) => typeof x === "string"))
    return { chips: null, dropped: `${kind} is not a list of strings` };
  const items: string[] = [];
  for (const raw of list as string[]) {
    const t = oneLine(raw);
    if (!t) continue;
    if (t.length > limits.chars)
      return { chips: null, dropped: `a chip is longer than ${limits.chars} characters` };
    if (!items.includes(t)) items.push(t);
  }
  const withMake = kind === "next_questions" ? make : null;
  if (!items.length && !withMake) return { chips: null, dropped: `${kind} is empty` };
  const room = limits.max - (withMake ? 1 : 0);
  const kept =
    items.length <= room
      ? items
      : withMake && room >= 2
        ? [...items.slice(0, room - 1), items.at(-1)!]
        : items.slice(0, room);
  return {
    chips: { kind, items: kept, ...(withMake ? { make: withMake } : {}) },
    ...("make" in o && !withMake
      ? { dropped: make ? "a make step beside reply_with" : "the make step is malformed" }
      : {}),
  };
}

/* ───────────────────────── what code can prove ───────────────────────── */

/** What the turn can make: each kind's tool is offered, and (the simpledoc) the answer has something to file. */
export type CanMake = Readonly<Record<MakeChipKind, boolean>>;

/** The answer's own headings: markdown headings, and a line that is one bold phrase. */
export function answerHeadings(answer: string): string[] {
  const out: string[] = [];
  for (const line of answer.split(/\r?\n/)) {
    const m =
      /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line) ?? /^\s*\*\*([^*]+)\*\*:?\s*$/.exec(line);
    if (m?.[1]) out.push(m[1]);
  }
  return out;
}

/** `said` with more content words than this is not one question a chip could repeat (a pasted brief). */
const REPEAT_SAID_MAX = 12;

/**
 * Grammatical words only (articles, prepositions, auxiliaries, pronouns, question words, conjunctions). Never a verb or
 * noun that can carry the step ("verify", "compare", "latest", "figure", "report"): a check about the subject the
 * analyst just asked about differs from the question by exactly those words, and must stay.
 */
const GRAMMAR = new Set(
  (
    "a an the and or but nor of in on at to for from by with about into onto than then as " +
    "is are was were be been being am do does did done has have had having will would shall should can could may " +
    "might must what which who whom whose when where why how this that these those it its there here their they " +
    "them we our us you your i me my he she his her much many any some each every all both either neither not no " +
    "so if whether also very just"
  ).split(" ")
);

/** A text's content words: lowercased, without grammatical words, a plural "s" dropped; numbers kept. */
function contentWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w && !GRAMMAR.has(w) && (/\d/.test(w) || w.length >= 3))
      .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
  );
}

/**
 * `chip` only repeats `said` (the analyst's message, or one heading of the answer): it has two or more content words
 * and every one of them is in `said`, in any order, so it asks nothing new. Grammatical words aside, one new word
 * ("Germany", "2023", "verify", "current") makes it a new step, and so does a `said` too long to be one question.
 */
export function repeats(chip: string, said: string): boolean {
  const words = contentWords(chip);
  if (words.size < 2) return false;
  const have = contentWords(said);
  if (have.size > REPEAT_SAID_MAX) return false;
  for (const w of words) if (!have.has(w)) return false;
  return true;
}

/**
 * What the turn can make (tidyChips `can`): each kind's tool is offered, and the file's format can be made on this
 * server (`formats`, document-agents madeFormats: no file box, no xlsx). No deck or spreadsheet step under a card this
 * turn already put up; no simpledoc step for an answer with no cited claim, or one that asks the analyst something.
 */
export function canMakeThisTurn(t: {
  offered: ReadonlySet<string>;
  formats: readonly string[];
  claims: number;
  asks: boolean;
  cardsOffered: number;
}): CanMake {
  const file = t.offered.has("make_file") && t.cardsOffered === 0;
  return {
    simpledoc: t.offered.has("put_in_report") && t.claims > 0 && !t.asks,
    deck: file && t.formats.includes("pptx"),
    spreadsheet: file && t.formats.includes("xlsx"),
  };
}

/**
 * The next steps worth showing: no make step the turn can't act on, no question that repeats the analyst's last
 * message or a heading of the answer. The words are Moe's, never rewritten (sentence case is the prompt's ask). Null
 * when nothing is left; `dropped` says what went, for the turn record.
 */
export function tidyChips(
  chips: AnswerChips | null,
  turn: { question: string; answer: string; can: CanMake }
): { chips: AnswerChips | null; dropped?: string } {
  if (!chips || chips.kind !== "next_questions") return { chips };
  const said = [turn.question, ...answerHeadings(turn.answer)].filter((s) => s.trim());
  const gone: string[] = [];
  const items = chips.items.filter((q) => {
    const repeat = said.some((s) => repeats(q, s));
    if (repeat) gone.push(`"${q}" repeats the question or a heading`);
    return !repeat;
  });
  let make = chips.make;
  if (make && !turn.can[make.kind]) {
    gone.push(`the ${make.kind} step has nothing to act on this turn`);
    make = undefined;
  }
  const dropped = gone.length ? { dropped: gone.join("; ") } : {};
  if (!items.length && !make) return { chips: null, ...dropped };
  return {
    chips: {
      kind: "next_questions",
      items,
      ...(make ? { make } : {}),
    },
    ...dropped,
  };
}

/**
 * Takes every chips block out of Moe's answer and reads the last one (a trailing chips object outside the chips fence
 * counts as one). The answer comes back without them whatever
 * they hold, so a malformed block never reaches the analyst as raw text.
 */
export function splitChips(
  answer: string,
  limits: { max: number; chars: number } = { max: maxChips(), chars: chipChars() }
): SplitChips {
  let last: string | null = null;
  let stripped = answer.replace(CHIPS_FENCE, (_m, _fence: string, body: string) => {
    last = body;
    return "";
  });
  // No chips fence: the same block written as a trailing object, in a json or plain fence or bare.
  if (last === null) {
    const trailing = trailingChips(answer);
    if (!trailing) return { answer, chips: null };
    stripped = trailing.rest;
    last = trailing.body;
  }
  const clean = stripped.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse((last as string).trim());
  } catch {
    return { answer: clean, chips: null, dropped: "the block is not JSON" };
  }
  const checked = checkChips(parsed, limits);
  return { answer: clean, ...checked };
}
