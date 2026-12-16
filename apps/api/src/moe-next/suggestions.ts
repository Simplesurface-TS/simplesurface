/**
 * Suggestion chips in the workspace's empty document panel and on Home (Joshua, 21 Oct): the same engine as the chat's
 * "Next steps" (voice.ts, the fast voice model), in two more places. This module is the code around the
 * call, with no database and no model: the wording (packages/shared/skills/chat/suggestions/SKILL.md, apart from the
 * comms skill, so the chat's request never changes with it), the context a place is given, the basis that says when
 * a saved set is still good, and the repair of what the model wrote. The call itself is voice.ts voiceChips; the
 * route is routes/moe/suggestions.ts.
 *
 *   context  read only from data we already have, newest first, capped at about 1,500 tokens (6,000 characters)
 *   basis    a fingerprint of ids only: an answer finishing, or a document or file added, changes it; an edit, a
 *            rename or a save does not, so opening a place again costs nothing
 *   repair   never trusts the model's shape: a kind outside the list is inferred from the words, a label is cut
 *            to 60 characters, anything shown already is left out, and a chip about a workspace carries that
 *            workspace's id only when it names one of the labels (W1, W2, …) the context gave the model
 *
 * The brief is the suggestions skill alone (22 Oct): not Moe's character or the chat's role, which the chat's own
 * voice moments carry. Home's chips are actions on the analyst's recent workspaces ("Continue research on …",
 * "Create a PPTX from your … research"), each with its workspace's id, so picking one opens that workspace.
 *
 * The wording and the call's numbers are content-store keys (moe-content/store.ts), edited on the bench's "Next
 * questions" node: the skill file is `skill:chat/suggestions/SKILL.md` (the file on disk is its default), and the time
 * limit, room, chips per set and context cap are `setting:suggestions.*`. With an empty store they are the constants
 * below, byte for byte.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SUGGESTION_KINDS, type SuggestionChip, type SuggestionKind } from "@simplesurface/shared";
import { parseSkill } from "@simplesurface/shared/skills";
import { skillsRoot } from "../document-agents/skills.js";
import { defineNumber, defineText, derive } from "../moe-content/store.js";

export { SUGGESTION_KINDS, type SuggestionChip, type SuggestionKind };
export type SuggestPlace = "home" | "workspace";

/** A model set asks for this many chips. */
export const CHIP_COUNT = 3;
/**
 * The fewest usable chips a set is shown with (when the chip count asks for more): two good chips are shown rather
 * than the fixed sets. Before 24 Nov a set needed all three, and 31% of sets were thrown away (study of 23 Nov). Each
 * chip shown has still passed every check of repairChips: a broken chip is never shown, only fewer.
 */
export const MIN_USABLE_CHIPS = 2;
export const CHIP_TEXT_MAX = 60;
export const CHIP_FILL_MAX = 500;
/** About 1,500 tokens at about four characters a token. */
export const CONTEXT_MAX_CHARS = 6_000;
/** At most this many shown labels or messages come from the web on a refresh. */
export const SHOWN_MAX = 30;
/** At most this many shown entries go into the prompt (the saved set's six first, then the web's 30). */
export const SHOWN_PROMPT_MAX = 40;
/**
 * Recently active workspaces Home reads (22 Oct: three, from five: fewer reads and a shorter prompt). On the bench
 * this is setting:suggestions.home_workspaces (1 to 5).
 */
export const HOME_WORKSPACES = 3;
/** Recent workspaces Home reads. Seeded with today's constant (3). On the bench: 1 to 5. */
export const homeWorkspaces = defineNumber("setting:suggestions.home_workspaces", HOME_WORKSPACES);
/** The call's time limit: three chips with their messages are longer than two next questions. */
export const SUGGESTIONS_TIMEOUT_MS = 10_000;
/** Room for three chips with their messages, as JSON. */
export const SUGGESTIONS_MAX_TOKENS = 600;
/** Bumped when what a workspace's basis covers changes, so its saved sets are made again. */
export const SUGGESTIONS_BASIS_VERSION = 1;
/** The same for Home's basis (22 Oct: chips about the recent workspaces, a basis from the workspace list). */
export const HOME_BASIS_VERSION = 2;

/*
 * The numbers above that the bench tunes (chat.next_questions, config:chips). The web shows three chips at most and
 * tops a short set up from its fixed sets, so the chip count's range stops at three.
 */
export const suggestionsTimeoutMs = defineNumber(
  "setting:suggestions.timeout_ms",
  SUGGESTIONS_TIMEOUT_MS
);
export const suggestionsMaxTokens = defineNumber(
  "setting:suggestions.max_tokens",
  SUGGESTIONS_MAX_TOKENS
);
export const chipCount = defineNumber("setting:suggestions.chip_count", CHIP_COUNT);
export const contextMaxChars = defineNumber("setting:suggestions.context_chars", CONTEXT_MAX_CHARS);

/* ───────────────────────── the wording ───────────────────────── */

const PLACE_HEAD = /^(home|workspace):/;

/**
 * The suggestions skill split into the part both places share (before the first "home:" or "workspace:" paragraph)
 * and each place's own paragraphs. Throws when the file breaks the skill format or a place has no paragraph.
 */
export function suggestionParts(body: string): { shared: string } & Record<SuggestPlace, string> {
  const shared: string[] = [];
  const own: Partial<Record<SuggestPlace, string[]>> = {};
  let current: SuggestPlace | null = null;
  for (const raw of body.split(/\n\s*\n/)) {
    const block = raw.trim();
    if (!block) continue;
    const m = PLACE_HEAD.exec(block);
    if (m) current = m[1] as SuggestPlace;
    if (current) (own[current] ??= []).push(block);
    else shared.push(block);
  }
  const missing = (["home", "workspace"] as const).filter((p) => !own[p]?.length);
  if (missing.length)
    throw new Error(`The suggestions skill has no paragraph for: ${missing.join(", ")}`);
  if (!shared.length) throw new Error("The suggestions skill has no shared part");
  return {
    shared: shared.join("\n\n"),
    home: own.home!.join("\n\n"),
    workspace: own.workspace!.join("\n\n"),
  };
}

/** Reads `<root>/chat/suggestions/SKILL.md`. Throws when it is missing or breaks the skill format. */
export function readSuggestionsSkill(root: string): ReturnType<typeof suggestionParts> {
  const file = join(root, "chat", "suggestions", "SKILL.md");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`No ${file}`);
  }
  return parseSuggestionsSkill(text);
}

/** The suggestions skill as one text (the store key's value), split by place. Throws when it breaks the format. */
export function parseSuggestionsSkill(text: string): ReturnType<typeof suggestionParts> {
  const skill = parseSkill(text, "suggestions");
  if (skill.problems.length)
    throw new Error(`The suggestions skill breaks the format: ${skill.problems.join("; ")}`);
  return suggestionParts(skill.body);
}

/**
 * The file as read at load: the store's default. A missing file registers an empty default, so the chat still loads
 * and only suggestions fail (suggestionsBrief throws; the routes show the fixed sets).
 */
function diskSuggestionsSkill(): string {
  const root = skillsRoot();
  if (!root) return "";
  try {
    return readFileSync(join(root, "chat", "suggestions", "SKILL.md"), "utf8");
  } catch {
    return "";
  }
}

export const SUGGESTIONS_SKILL_KEY = "skill:chat/suggestions/SKILL.md";
const suggestionsSkill = defineText(SUGGESTIONS_SKILL_KEY, diskSuggestionsSkill());

/**
 * The system prompt for one place: the suggestions skill's shared part and the place's own paragraph, nothing else
 * (22 Oct: not Moe's character or the chat's role; the chips are a short job of their own, and a shorter prompt answers
 * sooner), as the request's content scope has them (parsed once per version, moe-content/store.ts derive). A broken
 * file, or a broken edit with no good default under it, fails suggestions only, never the chat.
 */
export function suggestionsBrief(where: SuggestPlace): string {
  const parts = derive("suggestionParts", [SUGGESTIONS_SKILL_KEY], () => {
    const text = suggestionsSkill();
    if (!text) throw new Error("The suggestions skill was not found (chat/suggestions/SKILL.md)");
    return parseSuggestionsSkill(text);
  });
  return [parts.shared, parts[where]].join("\n\n");
}

/* ───────────────────────── the context ───────────────────────── */

/** What the workspace panel is given, newest first. */
export type WorkspaceFacts = {
  workspaceId: string;
  name: string;
  /** The latest finished Moe answer in the workspace, or none. */
  answer: {
    id: string;
    /** The chat's title (moe_runs.title); may be empty. */
    runTitle: string;
    /** The analyst's question before it, when there is one. */
    question: string | null;
    text: string;
    /** The next questions already shown for it (stored on the thread or its filing). */
    next: string[];
  } | null;
  /** simple.docs, newest first, with the first line of their text. */
  documents: { id: string; title: string; firstLine: string }[];
  /** Every other file (uploads, Office files), newest first. */
  files: { id: string; name: string }[];
};

/**
 * What Home is given: the most recently active workspaces that have something to build on (pickHomeWorkspaces),
 * newest first, each with its latest answer and its latest saved document.
 */
export type HomeFacts = { workspaces: HomeWorkspace[] };
export type HomeWorkspace = {
  id: string;
  name: string;
  answer: { id: string; title: string } | null;
  document?: { id: string; title: string } | null;
};

/** At most this many recently active workspaces are read to find Home's few with something to build on. */
export const HOME_SCAN_MAX = 20;

/** A real answer: not a toy sum, not a placeholder title. */
const realAnswer = (w: HomeWorkspace): boolean =>
  !!w.answer && !isTrivialArithmetic(w.answer.title) && !isPlaceholderName(w.answer.title);

/**
 * Home's workspaces (22 Oct): the `limit` most recently active ones that have a real answer or a saved document, read
 * newest first (`recent`, already in activity order) one at a time and no further than HOME_SCAN_MAX, so three empty
 * new workspaces never push the analyst's actual work out.
 */
export async function pickHomeWorkspaces<T>(
  recent: readonly T[],
  read: (w: T) => Promise<HomeWorkspace>,
  limit: number = homeWorkspaces()
): Promise<HomeWorkspace[]> {
  const out: HomeWorkspace[] = [];
  for (const w of recent.slice(0, HOME_SCAN_MAX)) {
    if (out.length >= limit) break;
    const facts = await read(w);
    // Bench eval runs ("bench golden-conversations N") are not the analyst's work.
    if (facts.name.startsWith("bench ")) continue;
    if (realAnswer(facts) || facts.document) out.push(facts);
  }
  return out;
}

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => {
  const f = flat(s);
  return f.length > n ? `${f.slice(0, n - 1).trimEnd()}…` : f;
};
/** The opening and the close of an answer: where it says what it found and what to do next. */
const headAndTail = (s: string, head: number, tail: number) => {
  const f = flat(s);
  return f.length > head + tail + 10 ? `${f.slice(0, head)} [...] ${f.slice(-tail)}` : f;
};

/** Lines added until the budget runs out, with a count of what was left. */
function capped(lines: string[], budget: number): string[] {
  const out: string[] = [];
  let used = 0;
  for (const [i, line] of lines.entries()) {
    if (used + line.length + 1 > budget) {
      out.push(`- … and ${lines.length - i} more`);
      break;
    }
    out.push(line);
    used += line.length + 1;
  }
  return out;
}

const ANSWER_CHARS = 2_200;
const LIST_MAX = 25;

/* ───────────────────────── names that are not subjects ───────────────────────── */

/** "Untitled", "New workspace", "Workspace 3": a name nobody chose. */
export const isPlaceholderName = (name: string): boolean =>
  /^(?:(?:new|untitled)(?: workspace| chat)?|workspace|untitled)(?:\s*\(?\d+\)?)?$/i.test(
    flat(name)
  ) || !flat(name);

/** Words a toy question is made of, besides its sums: "What is 3 + 3? Answer in one word." */
const TRIVIAL_WORDS =
  /\b(?:what|whats|is|the|answer|in|one|word|words|line|a|of|please|calculate|compute|sum|equals?|and|short|briefly|just|number)\b/gi;

/** A sum and nothing else worth researching: "What is 3 + 3? Answer in one", "45 + 43". */
export function isTrivialArithmetic(text: string): boolean {
  if (!/\d\s*[-+*/x×÷^]\s*\d/.test(text)) return false;
  const rest = text
    .replace(/\d+(?:[.,]\d+)?(?:\s*[-+*/x×÷^=]\s*\d+(?:[.,]\d+)?)+/g, " ")
    .replace(TRIVIAL_WORDS, " ")
    .replace(/[^\p{L}]+/gu, "");
  return rest.length < 3;
}

/** A name that stops mid-sentence: "Which state in this file has Panaji as", or the start of a longer `full` title. */
const ENDS_MID_SENTENCE =
  /\b(?:a|an|the|of|in|on|as|to|for|and|or|is|it|its|with|by|at|from|one|how|what|which|this|that|be|are|was|has|have|do|does)$/;
export function looksCutOff(name: string, ...full: (string | null | undefined)[]): boolean {
  const n = flat(name);
  if (!n || /[.?!)"'”’\]]$/.test(n)) return false;
  const starts = (f: string) => f.length > n.length && f.toLowerCase().startsWith(n.toLowerCase());
  if (full.some((f) => starts(flat(f ?? "")))) return true;
  // Cut mid-word: "What is the size of India's cold chain l" (lowercase: "Plan B", "Vitamin A" are names).
  if (/\s[b-hj-z]$/.test(n)) return true;
  return ENDS_MID_SENTENCE.test(n);
}

/**
 * A workspace name worth showing the model as a subject, or null: not a placeholder, not a toy sum, not cut off
 * mid-sentence (the auto-name from a first question). `full` is what the name may be the start of (the latest
 * answer's title, the question).
 */
export function subjectName(name: string, ...full: (string | null | undefined)[]): string | null {
  if (isPlaceholderName(name) || isTrivialArithmetic(name) || looksCutOff(name, ...full))
    return null;
  return flat(name);
}

/**
 * The workspace's material for the model, or null when it has nothing to go on (no answer, no document and no file:
 * a name alone is not context). Newest first; at most the context cap (setting:suggestions.context_chars).
 */
export function workspaceContext(f: WorkspaceFacts): string | null {
  // A toy sum ("what is 45 + 43?") is no subject to research: with no document or file either, nothing to go on.
  const answer =
    f.answer && !isTrivialArithmetic(f.answer.question ?? f.answer.text) ? f.answer : null;
  if (!answer && !f.documents.length && !f.files.length) return null;
  const max = contextMaxChars();
  // The name only when it is a subject; a placeholder or a cut-off auto-name gives way to the answer's title, or to
  // nothing (the answer and the files then say what the workspace is about).
  const subject =
    subjectName(f.name, answer?.runTitle, answer?.question) ??
    (answer?.runTitle ? subjectName(answer.runTitle, answer.question) : null);
  // The chat's title beside the answer only when it is a subject too (an auto-title can be a cut-off question).
  const answerTitle = answer?.runTitle ? subjectName(answer.runTitle, answer.question) : null;
  const sections: string[] = subject ? [`THE WORKSPACE\n${clip(subject, 120)}`] : [];
  if (answer) {
    const lines = [
      answer.question ? `Q: ${clip(answer.question, 300)}` : "",
      `A: ${headAndTail(answer.text, 900, 500)}`,
    ].filter(Boolean);
    sections.push(
      `THE LATEST ANSWER${answerTitle ? ` (${clip(answerTitle, 100)})` : ""}\n` +
        lines.join("\n").slice(0, ANSWER_CHARS)
    );
    if (answer.next.length)
      sections.push(
        `NEXT QUESTIONS SHOWN FOR IT\n${answer.next
          .slice(0, 4)
          .map((q) => `- ${clip(q, 200)}`)
          .join("\n")}`
      );
  }
  let left = max - sections.join("\n\n").length;
  if (f.documents.length && left > 200) {
    const lines = f.documents
      .slice(0, LIST_MAX)
      .map(
        (d) =>
          `- "${clip(d.title || "Untitled", 120)}"${d.firstLine ? `: ${clip(d.firstLine, 160)}` : ""}`
      );
    const block = `DOCUMENTS (newest first)\n${capped(lines, Math.min(left - 40, 2_000)).join("\n")}`;
    sections.push(block);
    left -= block.length + 2;
  }
  if (f.files.length && left > 120) {
    const lines = f.files.slice(0, LIST_MAX).map((x) => `- "${clip(x.name || "Untitled", 140)}"`);
    sections.push(`FILES (newest first)\n${capped(lines, left - 40).join("\n")}`);
  }
  return sections.join("\n\n").slice(0, max);
}

/** A recent workspace as the model knows it: a short label (W1, W2, …) in place of its id. */
export type WorkspaceLabel = { label: string; id: string };

/** Home's material, and the workspaces it lists by label. */
export type HomeContext = { text: string; workspaces: WorkspaceLabel[] };

/**
 * Home's material, or null when no workspace listed has a real Moe answer or a saved document (first visit). Each
 * workspace listed gets a label (W1 the newest listed) that a chip about it names; its id never goes to the model. A
 * workspace whose only signal is a placeholder or toy-sum name is left out; a name that is a placeholder or stops
 * mid-sentence gives way to its answer's title, so the model never quotes it.
 */
export function homeContext(f: HomeFacts, limit: number = homeWorkspaces()): HomeContext | null {
  const lines: string[] = [];
  const workspaces: WorkspaceLabel[] = [];
  let worked = false;
  for (const w of f.workspaces) {
    if (workspaces.length >= limit) break;
    if (w.name.startsWith("bench ")) continue;
    const title = w.answer?.title ?? "";
    const real = realAnswer(w);
    const name = subjectName(w.name, title);
    // A document's title only when it is a subject ("Untitled" is not).
    const doc = w.document ? subjectName(w.document.title) : null;
    const label = `W${workspaces.length + 1}`;
    let line: string | null = null;
    if (name && real && name.toLowerCase() !== flat(title).toLowerCase())
      line = `- ${label} "${clip(name, 120)}": latest answer "${clip(title, 160)}"`;
    else if (real) line = `- ${label}: latest answer "${clip(title, 160)}"`;
    else if (doc)
      line = `- ${label}${name ? ` "${clip(name, 120)}"` : ""}: latest document "${clip(doc, 160)}"`;
    else if (name && w.document)
      line = `- ${label} "${clip(name, 120)}": a document, no answer yet`;
    else if (name) line = `- ${label} "${clip(name, 120)}": no answer yet`;
    if (!line) continue;
    if (real || w.document) worked = true;
    lines.push(line);
    workspaces.push({ label, id: w.id });
  }
  if (!worked) return null;
  return {
    text: `RECENT WORKSPACES (newest first)\n${lines.join("\n")}`.slice(0, contextMaxChars()),
    workspaces,
  };
}

/* ───────────────────────── the basis ───────────────────────── */

const fingerprint = (o: unknown) =>
  createHash("sha256").update(JSON.stringify(o)).digest("hex").slice(0, 32);

/** One set of a workspace's files (its simple.docs, or its other files), read cheaply: no titles, no text. */
export type FileSetDigest = {
  count: number;
  /** When the newest one was added (ISO), or null. */
  latest: string | null;
  /** A digest of their ids, so a delete and an add in the same moment still change it. */
  ids: string;
};
export const NO_FILES: FileSetDigest = { count: 0, latest: null, ids: "" };

/**
 * What the workspace's basis is made from: cheap metadata only, read without the chat thread or any document text
 * (suggestions-store.ts loadWorkspaceBasis), so opening the panel with a good saved set costs one small read.
 */
export type WorkspaceBasisFacts = {
  workspaceId: string;
  /** The latest finished answer's message id, or null. */
  answerId: string | null;
  documents: FileSetDigest;
  files: FileSetDigest;
};

/** True when the workspace has nothing to go on (no answer, document or file): first visit. */
export const workspaceIsEmpty = (f: WorkspaceBasisFacts): boolean =>
  !f.answerId && !f.documents.count && !f.files.count;

/**
 * The workspace's basis: the latest answer, and how many documents and files there are, the newest one's time and
 * their ids. Titles, text, renames and saves are left out, so only new work makes a new set.
 */
export function workspaceBasis(f: WorkspaceBasisFacts): string {
  const set = (d: FileSetDigest) => [d.count, d.latest, d.ids];
  return fingerprint({
    v: SUGGESTIONS_BASIS_VERSION,
    where: "workspace",
    workspace: f.workspaceId,
    answer: f.answerId,
    documents: set(f.documents),
    files: set(f.files),
  });
}

/** A workspace Home may read (suggestions-store.ts loadHomeCandidates): only what the workspace list already holds. */
export type HomeCandidate = { id: string; name: string; lastActivityAt: string | null };

/**
 * Home's basis, from the workspace list alone (no answer or document read): the candidates Home may read and when
 * each last saw a Moe message or a document save, and how many Home lists. A saved set whose basis holds is given
 * back with one query; any new work in those workspaces makes a new one. Their order is left out.
 */
export function homeBasis(
  candidates: readonly Pick<HomeCandidate, "id" | "lastActivityAt">[],
  limit: number = homeWorkspaces()
): string {
  return fingerprint({
    v: HOME_BASIS_VERSION,
    where: "home",
    limit,
    workspaces: candidates
      .slice(0, HOME_SCAN_MAX)
      .map((w) => [w.id, w.lastActivityAt])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  });
}

/* ───────────────────────── the reply ───────────────────────── */

/** The chips in the model's JSON reply ({"chips": [...]}, or a bare list), unchecked; none when it is not JSON. */
export function parseChips(text: string | null): unknown[] {
  const s = (text ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/```(?:json)?/g, "");
  const tryParse = (from: number, to: number): unknown => {
    try {
      return JSON.parse(s.slice(from, to + 1));
    } catch {
      return undefined;
    }
  };
  const o = s.indexOf("{");
  const oe = s.lastIndexOf("}");
  const a = s.indexOf("[");
  const ae = s.lastIndexOf("]");
  if (o >= 0 && oe > o && (a < 0 || o < a)) {
    const v = tryParse(o, oe);
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const list =
        (v as Record<string, unknown>).chips ?? (v as Record<string, unknown>).suggestions;
      if (Array.isArray(list)) return list;
    }
  }
  if (a >= 0 && ae > a) {
    const v = tryParse(a, ae);
    if (Array.isArray(v)) return v;
  }
  // Not one whole JSON value: most often a reply cut off at its output allowance (finish "length"), or one stray
  // character after a good chip. The chip objects that are whole are kept; the cut one is not (repairChips then needs
  // enough of them, MIN_USABLE_CHIPS). Before 24 Nov a set with one cut chip was thrown away whole.
  return wholeObjects(a >= 0 ? s.slice(a + 1) : "");
}

/**
 * The JSON objects that are complete, one after another, in `s` (the inside of a list, possibly cut off): each one
 * that parses on its own. Strings are read with their escapes, so a brace inside a label never ends an object.
 */
function wholeObjects(s: string): unknown[] {
  const out: unknown[] = [];
  let depth = 0;
  let from = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") {
      if (depth === 0) from = i;
      depth++;
    } else if (c === "}" && depth > 0) {
      depth--;
      if (depth === 0 && from >= 0) {
        try {
          const v: unknown = JSON.parse(s.slice(from, i + 1));
          if (v && typeof v === "object" && !Array.isArray(v)) out.push(v);
        } catch {
          // Not an object after all: left out.
        }
        from = -1;
      }
    } else if (c === "]" && depth === 0) break;
  }
  return out;
}

const KIND_ALIASES: Record<string, SuggestionKind> = {
  continue: "continue",
  resume: "continue",
  explore: "explore",
  research: "explore",
  question: "explore",
  ask: "explore",
  dig: "explore",
  compare: "compare",
  comparison: "compare",
  versus: "compare",
  source: "sources",
  sources: "sources",
  citations: "sources",
  evidence: "sources",
  slide: "slides",
  slides: "slides",
  deck: "slides",
  presentation: "slides",
  pptx: "slides",
  spreadsheet: "spreadsheet",
  sheet: "spreadsheet",
  workbook: "spreadsheet",
  excel: "spreadsheet",
  xlsx: "spreadsheet",
  table: "spreadsheet",
  document: "document",
  doc: "document",
  docx: "document",
  report: "document",
  brief: "document",
  memo: "document",
};

/** A kind the model named, or one read from the chip's words when it named none of the list. */
export function kindOf(kind: unknown, words: string): SuggestionKind {
  const k =
    typeof kind === "string"
      ? kind
          .trim()
          .toLowerCase()
          .replace(/[^a-z]/g, "")
      : "";
  if (KIND_ALIASES[k]) return KIND_ALIASES[k]!;
  if (/^\s*(?:continue|pick up|resume)\b/i.test(words)) return "continue";
  if (/\b(slides?|deck|presentation|pptx)\b/i.test(words)) return "slides";
  if (/\b(spreadsheet|workbook|excel|xlsx)\b/i.test(words)) return "spreadsheet";
  if (/\b(report|brief|memo|write-?up|document|docx)\b/i.test(words)) return "document";
  if (/\b(compare|comparison|versus|vs\.?|side by side)\b/i.test(words)) return "compare";
  if (/\b(sources?|citations?|cited|references?)\b/i.test(words)) return "sources";
  return "explore";
}

const KIND_PREFIX = new RegExp(
  `^\\s*(?:${[...new Set([...SUGGESTION_KINDS, ...Object.keys(KIND_ALIASES)])].join("|")})\\s*[·:|•\\-–—]\\s*`,
  "i"
);

/** A label: no kind in front, no quotes, one line, sentence case, at most CHIP_TEXT_MAX characters. */
export function cleanText(raw: string): string {
  let t = capitalise(
    flat(raw)
      .replace(KIND_PREFIX, "")
      .replace(/^["'“‘]+|["'”’]+$/g, "")
      .trim()
  );
  if (t.length > CHIP_TEXT_MAX) {
    const cut = upTo(t, CHIP_TEXT_MAX - 1);
    const at = cut.lastIndexOf(" ");
    t = `${(at > 20 ? cut.slice(0, at) : cut).replace(/[\s,;:.\-–—]+$/, "")}…`;
  }
  return t;
}

/** The message: one paragraph, at most CHIP_FILL_MAX characters, cut at a sentence or a word. */
export function cleanFill(raw: string): string {
  let f = capitalise(
    flat(raw)
      .replace(/^["“]+|["”]+$/g, "")
      .trim()
  );
  if (f.length > CHIP_FILL_MAX) {
    const cut = upTo(f, CHIP_FILL_MAX);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "));
    const space = cut.lastIndexOf(" ");
    f = end > CHIP_FILL_MAX / 2 ? cut.slice(0, end + 1) : space > 0 ? cut.slice(0, space) : cut;
  }
  return f;
}

/**
 * The first character upper-cased, before any cut: one that becomes two ("ß" to "SS") can then never push a label
 * past its limit. A character outside the basic plane (an emoji) is taken whole.
 */
function capitalise(s: string): string {
  const first = String.fromCodePoint(s.codePointAt(0) ?? 0);
  return s ? first.toUpperCase() + s.slice(first.length) : "";
}

/** At most `max` UTF-16 units of `s`, never splitting a character in two (an emoji's surrogate pair). */
function upTo(s: string, max: number): string {
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

const key = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * The chips worth showing from what the model wrote, at most `want` (the chip count): each with a kind of the list, a label
 * and a message; none that repeats another or anything in `shown` (labels or messages, compared lowercased without
 * punctuation). When more are usable than wanted, the ones that cover the most kinds are kept (pickByKind); a set is
 * never refused for its mix. Fewer than wanted means the reply was not usable as it is. `stats.repeated` counts the
 * chips left out because they were shown already; `have` names the kinds already kept (a retry adds to them).
 *
 * `workspaces` (Home) are the labelled workspaces the context listed. A chip naming one ("workspace": "W1") carries
 * its id; a chip naming a label that is not there is left out (it was meant for a workspace, and would otherwise open
 * a new one); a chip naming none is a fresh idea. On Home the chips are actions on the same few workspaces, so only the
 * same words count as a repeat, not the same subject: "Create a PPTX from your … research" after "Continue research on
 * …" is a new chip.
 */
export function repairChips(
  raw: unknown[],
  shown: readonly string[],
  stats?: { repeated: number },
  want: number = chipCount(),
  have: readonly SuggestionKind[] = [],
  names: readonly string[] = [],
  workspaces: readonly WorkspaceLabel[] | null = null
): SuggestionChip[] {
  const shownKeys = new Set(shown.map(key).filter(Boolean));
  const shownTopics = workspaces ? [] : shown.map(topicOf).filter((t) => t.size >= 2);
  const seen = new Set(shownKeys);
  const usable: SuggestionChip[] = [];
  // Home's tags (W1, …) are for the "workspace" field only: one written into the words is taken out.
  const tags = workspaces?.length
    ? new RegExp(`\\s*[([]?\\b(?:${workspaces.map((w) => w.label).join("|")})\\b[)\\]]?:?`, "g")
    : null;
  const untag = (s: string) => (tags ? s.replace(tags, "") : s);
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const rawText = untag(
      typeof o.text === "string" ? o.text : typeof o.label === "string" ? o.label : ""
    );
    const rawFill = untag(
      typeof o.fill === "string" ? o.fill : typeof o.message === "string" ? o.message : ""
    );
    const fill = cleanFill(rawFill || rawText);
    const text = cleanText(rawText || rawFill);
    if (!text || !fill) continue;
    const at = workspaceOf(o.workspace, workspaces);
    if (at === false) continue;
    if (aboutWorkspaces(text, fill, names, !!at)) continue;
    const keys = [key(text), key(fill)];
    // A repeat: the same words as something shown, or (a refresh) mostly the same subject in other words.
    const repeat =
      keys.some((k) => shownKeys.has(k)) ||
      [topicOf(text), topicOf(fill)].some((t) => shownTopics.some((s) => sameTopic(t, s)));
    if (repeat) {
      if (stats) stats.repeated++;
      continue;
    }
    if (keys.some((k) => !k || seen.has(k))) continue;
    for (const k of keys) seen.add(k);
    usable.push({
      kind: kindOf(o.kind, `${rawText} ${rawFill}`),
      text,
      fill,
      ...(at ? { workspaceId: at } : {}),
    });
  }
  return pickByKind(usable, want, have);
}

/**
 * The id of the workspace a chip names by its label ("W1", "w1", "1"): null when it names none, false when it names
 * one the context did not list (or there was no list: the workspace panel's chips name none).
 */
function workspaceOf(
  named: unknown,
  workspaces: readonly WorkspaceLabel[] | null
): string | null | false {
  if (named === undefined || named === null) return null;
  const raw = String(named).trim();
  if (!raw || /^(?:none|null|n\/?a|-)$/i.test(raw)) return null;
  const m = /^w?\s*(\d{1,2})$/i.exec(raw.replace(/["'\s]/g, ""));
  if (!m || !workspaces) return false;
  return workspaces.find((w) => w.label === `W${Number(m[1])}`)?.id ?? false;
}

/** Words that say what to do, not what about: left out of a chip's subject. */
const NOT_SUBJECT = new Set(
  (
    "a an the of in on at to for and or but with by from into about as is are was were be this that these those " +
    "its their our your my what which how why when where who whom whose than then vs versus each per any all both " +
    "find check compare list make create show give gather identify review verify look pull get ask moe using use " +
    "latest current recent data figures figure source sources file files report brief deck slides spreadsheet " +
    "document summary summarise summarize side by up out new more most also over against between can could would " +
    "should will please do does did has have had"
  ).split(" ")
);

/** A text's subject words: lowercased, without what-to-do words, a plural "s" dropped; numbers kept. */
export function topicOf(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w && !NOT_SUBJECT.has(w) && (/\d/.test(w) || w.length >= 3))
      .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
  );
}

/**
 * `a` (a new chip's label or message) is on the same subject as `b` (something shown): at least 60% of a's subject
 * words are in b. Both need two or more, so a one-word label never matches everything.
 */
export function sameTopic(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size < 2 || b.size < 2) return false;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / a.size >= 0.6;
}

/**
 * A chip about the app, not research: its label says "workspace" or "Untitled", its message quotes "Untitled" or a
 * name that stops mid-sentence, or its label is a workspace's name and nothing more (every subject word of the label
 * is in the name, and they make up most of it: "German heat pump sales" for "German heat pumps" adds "sales" and
 * stays; "Verify cold chain sources" is a part of a longer name, and stays). A chip that opens its workspace
 * (`opensWorkspace`) may be about the workspace's subject, so its label is not held against the names.
 */
export function aboutWorkspaces(
  text: string,
  fill: string,
  names: readonly string[],
  opensWorkspace = false
): boolean {
  if (/\b(?:workspaces?|untitled)\b/i.test(text) || /\buntitled\b/i.test(fill)) return true;
  const lowerFill = flat(fill).toLowerCase();
  const lowerText = flat(text).toLowerCase();
  const label = topicOf(text);
  return names.some((raw) => {
    const name = flat(raw);
    if (name.length >= 12 && looksCutOff(name)) {
      const n = name.toLowerCase();
      if (lowerFill.includes(n) || lowerText.includes(n)) return true;
    }
    if (opensWorkspace) return false;
    const words = topicOf(name);
    if (label.size === 0 || words.size < 2) return false;
    const inName = [...label].filter((w) => words.has(w)).length;
    return inName === label.size && inName / words.size >= 0.6;
  });
}

/**
 * `want` chips from `chips`, covering the most kinds: first one of each kind not yet in `have`, in order, then the
 * rest in order; returned in the model's order.
 */
export function pickByKind(
  chips: readonly SuggestionChip[],
  want: number,
  have: readonly SuggestionKind[] = []
): SuggestionChip[] {
  if (chips.length <= want) return [...chips];
  const kinds = new Set(have);
  const picked = new Set<number>();
  chips.forEach((c, i) => {
    if (picked.size < want && !kinds.has(c.kind)) {
      picked.add(i);
      kinds.add(c.kind);
    }
  });
  chips.forEach((_, i) => {
    if (picked.size < want) picked.add(i);
  });
  return chips.filter((_, i) => picked.has(i));
}

/** How many different kinds a set has (logged per made set, to watch the mix). */
export const kindMix = (chips: readonly SuggestionChip[]): number =>
  new Set(chips.map((c) => c.kind)).size;
