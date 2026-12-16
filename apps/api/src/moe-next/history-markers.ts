/**
 * The marks code puts in Moe's own view of the chat (C1, names Moe can see), and the guard that keeps every one of them
 * out of what the analyst reads.
 *
 * In the history: `[Answer n]` before answer n (the one numbering, update/material.ts answerNumbers), `[Card offer://…]`
 * where a card sat, `[File job job://…, started from its card]` where a job did. In the briefing: `document://`,
 * `offer://` and `job://` addresses. These are code labels, like the briefing's block labels (H3), never Bench words.
 *
 * The guard (`withoutMarkers`) runs on the answer's text as it becomes chat segments (routes/moe/harness-turn.ts
 * answerToSegments), which every answer the analyst sees goes through: Moe's answer, the voice's re-flow of it and the
 * correction. It takes out the addresses, the code labels above and the history's own bracketed lines ("[Moe did: …]",
 * a turn that stopped or failed, a history cut to fit), whose words are Bench content (moe-next/history-did.ts registers
 * their templates here, so a Bench edit to them stays covered).
 */
import { tidyAfterMarkers } from "./update/guards.js";

/** The code labels in the history. */
export const HISTORY_MARKERS = {
  answer: (n: number) => `[Answer ${n}]`,
  card: (address: string) => `[Card ${address}]`,
  job: (address: string) => `[File job ${address}, started from its card]`,
} as const;

/** The bracketed lines history-did.ts writes from Bench templates ("[Moe did: {{did}}]", …), read when the guard runs. */
let historyLineTemplates: () => readonly string[] = () => [];
/** history-did.ts hands the guard its templates (a function, so the turn's content scope is read each time). */
export function guardHistoryLines(read: () => readonly string[]): void {
  historyLineTemplates = read;
}

const SCHEME = "(?:document|offer|job)";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A markdown link to one of Moe's own addresses: its words stay, the address goes. */
const LINK = new RegExp(`\\[([^\\]\\n]*)\\]\\(\\s*<?${SCHEME}:\\/\\/[^)\\s]*>?\\s*\\)`, "gi");
/** A card's or a job's mark. */
const FRAME = new RegExp(`\\[\\s*(?:Card|File job)\\s+${SCHEME}:\\/\\/[^\\]\\n]*\\]`, "gi");
/** `[Answer 2]` at the start of a line: a copied history mark. */
const ANSWER_AT_START =
  /^([ \t]*(?:#{1,6}[ \t]+|>[ \t]*)?)\[\s*Answer\s+(\d{1,4})\s*\]\s*:?[ \t]*/i;
/** `[Answer 2]` inside a sentence: the analyst reads "answer 2", as the card names it. */
const ANSWER = /\[\s*Answer\s+(\d{1,4})\s*\]/gi;
/** A bare address, in angle brackets or not. */
const ADDRESS = new RegExp(`<?${SCHEME}:\\/\\/[A-Za-z0-9_-]*>?`, "gi");
/** What an address leaves behind: empty brackets, empty inline code. */
const EMPTY_PAIRS = /\(\s*\)|\[\s*\]|(?<!`)`[ \t]*`(?!`)/g;
const ANY = new RegExp(`${SCHEME}:\\/\\/|\\[\\s*Answer\\s+\\d`, "i");

/** A template as a pattern: its words as written, each `{{…}}` any run of text on the line. Only a bracketed line. */
function templatePattern(template: string): RegExp | null {
  const t = template.trim();
  if (!t.startsWith("[") || !t.endsWith("]")) return null;
  const words = t.split(/\{\{\w+\}\}/);
  // A template that is mostly placeholder would match any bracket: it must hold words of its own.
  if (words.join("").replace(/[[\]\s]/g, "").length < 6) return null;
  return new RegExp(`${words.map(escapeRe).join("[^\\n]*?")}(?!\\()`, "g");
}

/**
 * The text with every mark of Moe's own view taken out: the analyst never reads an address, an answer's code label or a
 * history line. A line left empty by it goes; the rest is tidied as a removed citation is. Text with no mark comes
 * back as it was.
 */
export function withoutMarkers(text: string): string {
  const lines = historyLineTemplates()
    .map(templatePattern)
    .filter((r): r is RegExp => !!r);
  const hasLine = lines.some((r) => {
    r.lastIndex = 0;
    return r.test(text);
  });
  if (!hasLine && !ANY.test(text)) return text;
  const out: string[] = [];
  let dropped = false;
  for (const line of text.split("\n")) {
    let l = line.replace(LINK, "$1").replace(FRAME, "");
    for (const r of lines) l = l.replace(r, "");
    l = l
      .replace(ANSWER_AT_START, "$1")
      .replace(ANSWER, (_m, n: string) => `answer ${n}`)
      .replace(ADDRESS, "")
      .replace(EMPTY_PAIRS, "");
    if (l === line) {
      out.push(line);
      continue;
    }
    const tidied = tidyAfterMarkers(l).replace(/[ \t]+$/, "");
    // A line that held only marks goes, with no blank line in its place.
    if (!tidied.trim() || /^[ \t]*(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]*$/.test(tidied)) {
      dropped = true;
      continue;
    }
    out.push(tidied);
  }
  if (!dropped) return out.join("\n");
  const joined = out.join("\n").replace(/\n{3,}/g, "\n\n");
  return text.startsWith("\n") ? joined : joined.replace(/^\n+/, "");
}
