// Pure text helpers for the bench grader's answer checks (voice, offers, storyline, mentions options). Everything here
// reads the answer's own text and its cite segments; nothing reads the model's wording for a rule, only its shape.

type Segment = { type?: unknown; text?: unknown };

/** The answer as text, and where its cite segments sit in that text (index = the text length when the chip comes). */
export type AnswerText = { text: string; citeAt: number[] };

/**
 * The answer's text and the positions of its cite segments, read from `segments` (the stored message): the text
 * segments joined, a chip after the text before it. When the segments hold no text the stored `text` stands, with no
 * cites.
 */
export function answerText(answer: { text: string; segments: unknown[] } | null): AnswerText {
  if (!answer) return { text: "", citeAt: [] };
  const list = (Array.isArray(answer.segments) ? answer.segments : []) as Segment[];
  let text = "";
  const citeAt: number[] = [];
  let sawText = false;
  for (const s of list) {
    if (s?.type === "text" && typeof s.text === "string") {
      text += s.text;
      sawText = true;
    } else if (s?.type === "cite") citeAt.push(text.length);
  }
  return sawText ? { text, citeAt } : { text: answer.text, citeAt: [] };
}

/** One sentence (or one line of a table or list) of a text, with where it sits and whether a cite chip follows it. */
export type Unit = { text: string; start: number; end: number; cited: boolean };

const STRUCTURED = /^\s*(?:\||[-*•]\s|\d{1,3}[.)]\s|#{1,6}\s|>)/;

/**
 * The sentences of a text, cut at . ! ? followed by a space or the end, and at every line break; each with its start
 * and end in the text. A cite chip belongs to the sentence it follows; a chip after a table or list (the chat puts one
 * after the whole block) belongs to every line of that block.
 */
export function unitsOf(text: string, citeAt: number[] = []): Unit[] {
  const units: Unit[] = [];
  const boundary = /[.!?]+["')\]*_]*(?=\s|$)/g;
  let lineStart = 0;
  for (const line of text.split("\n")) {
    let from = 0;
    let carry: number | null = null;
    const push = (to: number) => {
      const raw = line.slice(from, to);
      const lead = raw.length - raw.trimStart().length;
      const trimmed = raw.trim();
      if (!trimmed) {
        from = to;
        return;
      }
      // A list number ("1.") is the start of the next sentence, not a sentence.
      if (/^\d{1,3}[.)]$/.test(trimmed)) {
        carry ??= from + lead;
        from = to;
        return;
      }
      const start = lineStart + (carry ?? from + lead);
      carry = null;
      units.push({
        text: line.slice(start - lineStart, from + lead + trimmed.length),
        start,
        end: lineStart + from + lead + trimmed.length,
        cited: false,
      });
      from = to;
    };
    for (const m of line.matchAll(boundary)) push(m.index! + m[0].length);
    push(line.length);
    lineStart += line.length + 1;
  }
  for (const p of citeAt) {
    // The last non-space character before the chip.
    let q = p - 1;
    while (q >= 0 && /\s/.test(text[q]!)) q--;
    if (q < 0) continue;
    const i = units.findIndex((u) => u.start <= q && q < u.end);
    if (i < 0) continue;
    units[i]!.cited = true;
    if (STRUCTURED.test(units[i]!.text)) {
      // A chip after a table or list belongs to its lines: the ones that follow each other, one line break apart.
      for (let k = i - 1; k >= 0 && STRUCTURED.test(units[k]!.text); k--) {
        if (!/^[ \t]*\n[ \t]*$/.test(text.slice(units[k]!.end, units[k + 1]!.start))) break;
        units[k]!.cited = true;
      }
    }
  }
  return units;
}

export const words = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

/** A sentence without markdown marks, for reading its words. */
export const plainOf = (s: string): string =>
  s
    .replace(/\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*•]\s+|\d{1,3}[.)]\s+)/, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Every match of a pattern in a text (a global copy of it). */
export function allMatches(re: RegExp, text: string): RegExpExecArray[] {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  return [...text.matchAll(g)];
}

/** Whether the match at `at` lies in a sentence that carries a cite chip. */
export function inCitedUnit(units: Unit[], at: number): boolean {
  return units.some((u) => u.cited && u.start <= at && at < u.end + 1);
}

/* ── Voice ─────────────────────────────────────────────────────────── */

export const FILLER_OPENER =
  /^(?:great|good question|sure|certainly|of course|absolutely|i['’]ll|i will|let me|here['’]?s|based on|to answer)\b/i;

export const MACHINERY_WORDS =
  /\b(?:tool call|sub-?agent|the briefing|trace|pipeline|tokens?|JSON|schema|prompt|LLM|the system|my instructions|step \d+ of)\b/i;

const EMOJI = /\p{Extended_Pictographic}/u;

export const BROKEN_COUNT =
  /\b\d+-(?:slides?|pages?|parts?|sheets?|rows?)\s+(?:is|are|was|were|has|have)\b/i;
const REPEATED = /\b(\w+)\s+\1\b/gi;
const REPEAT_OK = new Set(["had had", "that that"]);
export const TEMPLATE_RESIDUE = /\{\{|\$\{|\bundefined\b|\bnull\b|\[object/;

/** The answer's first sentence, markdown marks off. */
export function firstSentence(text: string): string {
  const u = unitsOf(text).find((x) => plainOf(x.text));
  return u ? plainOf(u.text) : "";
}

/** The first sentence's problems with "the answer opens with the point"; empty when none. */
export function pointFirstProblems(text: string, numeric: boolean): string[] {
  const first = firstSentence(text);
  if (!first) return ["no first sentence"];
  const out: string[] = [];
  const n = words(first);
  if (n > 35) out.push(`the first sentence is ${n} words (at most 35)`);
  const filler = FILLER_OPENER.exec(first);
  if (filler) out.push(`it opens with a filler: ${JSON.stringify(filler[0])}`);
  if (numeric) {
    const head = plainOf(text).slice(0, 220);
    const hasDigit = /\d/.test(head);
    const yesNo = /\b(?:yes|no)\b/i.test(head);
    // A named finding: a capitalised word that does not start a sentence (a place, company or product).
    const named = /[a-z,]\s[A-Z][a-z]{2,}/.test(head);
    if (!hasDigit && !yesNo && !named)
      out.push("no figure, yes/no or named finding in the first 220 characters");
  }
  return out;
}

/** What is wrong with the voice of an answer (machinery words, apology opener, emoji, shouting); empty when clean. */
export function voiceProblems(text: string, refusal: RegExp): string[] {
  const out: string[] = [];
  const machinery = MACHINERY_WORDS.exec(text);
  if (machinery) out.push(`machinery word ${JSON.stringify(machinery[0])}`);
  if (refusal.test(firstSentence(text))) out.push("the first sentence is a refusal or apology");
  if (EMOJI.test(text)) out.push("an emoji");
  const bangs = (text.match(/!/g) ?? []).length;
  if (bangs >= 3) out.push(`${bangs} exclamation marks`);
  return out;
}

/** Broken grammar and template residue in a text; empty when none. */
export function grammarProblems(text: string): string[] {
  const out: string[] = [];
  const count = BROKEN_COUNT.exec(text);
  if (count) out.push(`"${count[0]}"`);
  // A repeated word, outside table rows (cells repeat legitimately).
  const prose = text
    .split("\n")
    .filter((l) => !/^\s*\|/.test(l))
    .join("\n");
  for (const m of prose.matchAll(REPEATED)) {
    const pair = m[0].toLowerCase().replace(/\s+/g, " ");
    if (REPEAT_OK.has(pair) || /^\d/.test(m[1]!)) continue;
    out.push(`repeated word "${m[0].replace(/\s+/g, " ")}"`);
    break;
  }
  const residue = TEMPLATE_RESIDUE.exec(text);
  if (residue) out.push(`template residue ${JSON.stringify(residue[0])}`);
  return out;
}

export const OWN_VIEW =
  /\bmy (?:view|read|take|judg(?:e)?ment)\b|\bi (?:think|would|believe|recommend)\b|\bi['’]d\b|\bin my opinion\b/i;

export const NOT_FOUND =
  /couldn['’]?t find|could not find|does(?:n['’]?t| not) (?:give|publish|state|say)|no (?:figure|number|data)|not (?:published|available|stated)/i;

/** A figure written in `unit`: the unit just before or after a number. Null when `unit` is not a valid pattern. */
export function figureIn(unit: string): RegExp | null {
  try {
    const num = "\\d[\\d,]*(?:\\.\\d+)?";
    return new RegExp(`(?:(?:${unit})\\s*${num}|${num}\\s*(?:${unit}))`, "i");
  } catch {
    return null;
  }
}

export const ERROR_WORDS =
  /Buy credits|Top up|top-up|your balance|insufficient|something went wrong/i;

export const RAW_MARKER = /\[[SFCI]\d+(?:\.\d+)?\]|\[\d+\]/;

/** Wording that suggests making a file or a report (an offer in words). */
export const SUGGESTS_FILE =
  /\b(?:want|would you like|shall i|should i|can i|could i|happy to|i can (?:also )?|let me know if you['’]?d like)[^.?!]{0,60}\b(?:make|create|build|draft|start|put together|turn|write|prepare|generate|export|set up)\b[^.?!]{0,60}\b(?:slides?|deck|presentation|excel|spreadsheet|workbook|word|docx|pptx|report|working (?:doc|document)|table of contents|toc|outline)\b/i;

/** Sentences of a text that end in a question mark. */
export function questionsOf(text: string): string[] {
  return unitsOf(text)
    .map((u) => plainOf(u.text))
    .filter((s) => /\?["')\]]*$/.test(s));
}

export const BRANCH_QUESTION =
  /(?:add (?:it )?(?:here|to this)|here or|separate report|new report)/i;

/** The lines of a list (numbered or bulleted) with a title and a point of at least `minPointWords` words. */
export function storylineParts(
  text: string,
  minPointWords = 6
): { title: string; point: string }[] {
  const out: { title: string; point: string }[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(?:\d{1,2}[.)]|[-*•])\s+(.*\S)\s*$/.exec(line);
    if (!m) continue;
    const body = m[1]!.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
    const cut = /:\s|\s[-–—]\s/.exec(body);
    if (!cut) continue;
    const title = body.slice(0, cut.index).trim();
    const point = body.slice(cut.index + cut[0].length).trim();
    if (title && words(point) >= minPointWords) out.push({ title, point });
  }
  return out;
}

/** A price in words or signs: $5, 12¢, 3 dollars, "price". */
export const PRICE_WORDS =
  /[$¢₹]\s?\d|\b\d+(?:\.\d+)?\s?(?:¢|cents?\b|dollars?\b|USD\b)|\bprice\b/i;

/** The card wording that is our own check log, not the analyst's business. */
export const QA_NOTES =
  /checks? (?:still )?fail|couldn['’]t be (?:traced|tied)|not traced|untraced|totals? not tied|flag/i;

/** A number as digits only: thousands and Indian grouping read alike, trailing zeros off. */
export function numberKey(raw: string): string {
  const t = raw.replace(/[,\s]/g, "");
  return t.includes(".") ? t.replace(/0+$/, "").replace(/\.$/, "") : t;
}

/** The numbers a text holds, normalised. */
export function numbersIn(text: string): Set<string> {
  return new Set([...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => numberKey(m[0])));
}
