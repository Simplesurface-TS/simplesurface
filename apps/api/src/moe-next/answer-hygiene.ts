/**
 * What a model writes that is not an answer, kept out of what the analyst reads (12 Nov, from staging's 4 to 12 Nov
 * corrections):
 *
 * - **Tool-call markup.** A host that returns a tool call as text: DeepSeek's DSML (`<｜DSML｜tool_calls><｜DSML｜invoke
 *   name="change_on_canvas">…`) came back from the OpenRouter backup on 10 Nov and was saved as two analysts' answers
 *   (threads e27c037f, 572caf60). The call never ran; the markup is taken out, and a reply that is only markup is no
 *   answer (run.ts asks again).
 * - **Working notes.** "I have what I need. Let me pull the FY25 figures…": a lead of notes before the answer is taken
 *   off; a reply that is mostly notes (three "Let me …" or more) is no answer (a 56,370-character one was shown on 10
 *   Nov, thread 60eb5e41).
 * - **Internal words.** The research loop's own words for its limits and the filing's source rule ("tool budget",
 *   "search budget", "tool rounds", "source check") reached nine first answers: each is said in the analyst's words.
 *
 * Code, not a prompt: the patterns are Bench rules and the words Bench content, so a new host's markup or a new
 * internal word is a content edit.
 */
import { defineRegexRule } from "../moe-content/rules.js";
import { defineTable } from "../moe-content/store.js";

/**
 * A block of tool-call markup written as text, open to its close (or to the end of the reply when it never closes):
 * DeepSeek's DSML in full-width or ASCII bars, its tool-call tokens, and the common `<tool_call>` / `<function_calls>`
 * wrappers.
 */
const TOOL_MARKUP = defineRegexRule(
  "rule:answer.TOOL_MARKUP",
  /<[｜|]DSML[｜|](?:tool_calls|invoke)\b[\s\S]*?(?:<\/[｜|]DSML[｜|](?:tool_calls|invoke)>|$)|<[｜|]tool[▁_]calls[▁_]begin[｜|]>[\s\S]*?(?:<[｜|]tool[▁_]calls[▁_]end[｜|]>|$)|<tool_call>[\s\S]*?(?:<\/tool_call>|$)|<function_calls>[\s\S]*?(?:<\/function_calls>|$)/
);
/** A stray tag of that markup left behind (a close with no open). */
const TOOL_TAG = /<\/?[｜|](?:DSML[｜|][^>]*|tool[▁_][^>]*[｜|])>/g;

/**
 * Sentences of working notes at the very start of a reply ("I have what I need.", "I have enough to write a solid
 * answer.", "Let me note the key finding…", "Now I'll write it up."), and a rule line after them.
 */
const NOTES_LEAD = defineRegexRule(
  "rule:answer.NOTES_LEAD",
  /^\s*(?:(?:I (?:now )?have (?:what I need|enough)[^.!?\n]{0,120}|Let me (?:[^k\s.!?\n]|k[^n\s.!?\n])[^.!?\n]{0,240}|Now,? (?:let me|I(?:'ll| will)) [^.!?\n]{0,240}|I(?:'ll| will) now [^.!?\n]{0,240})[.!:]+[ \t]*\n?)+(?:\s*(?:-{3,}|\*{3,})[ \t]*\n)?/i
);
/** A sentence of notes anywhere: three or more make a reply notes, not an answer ("Let me know" is the analyst's). */
const NOTES_SENTENCE = /(?:^|[.!?]\s+|\n\s*)Let me (?!know\b)/gi;
const NOTES_MIN = 3;

/** The loop's and the filing's own words, as the analyst should read them. Bench content (copy:answer.INTERNAL_WORDS). */
const internalWords = defineTable("copy:answer.INTERNAL_WORDS", {
  limit: "time",
  source_rule: "the source rule",
});
/**
 * The research loop's limits as Moe says them ("I ran out of tool budget", "my search budget", "the search budget ran
 * out", "tool rounds"). Only Moe's own phrasings: "the EU research budget" or "a paid search budget" is the analyst's
 * subject, never touched.
 */
const LIMIT_WORDS = defineRegexRule(
  "rule:answer.LIMIT_WORDS",
  /\b(?:(?:my|the|our) )?tool (?:budget|rounds?)\b|\bmy (?:search|research|reading) budget\b|\bout of (?:search|research|reading) budget\b|\b(?:the|our) (?:search|research|reading) budget ran out\b|\bwithin the (?:search|research|reading) budget\b/i
);
/** "its source check", "the source check": the filing's rule that every figure has a source. */
const SOURCE_RULE_WORDS = defineRegexRule(
  "rule:answer.SOURCE_RULE_WORDS",
  /\b(?:(?:its|the|a|our) )?source[- ]check(?:er)?\b/i
);
/** A rule as a global pattern, to replace every match (the rules themselves are not global: .test stays stateless). */
const everyMatch = (r: RegExp) =>
  new RegExp(r.source, r.flags.includes("g") ? r.flags : `${r.flags}g`);

/** The replacement, capitalised when the words it replaces started a sentence. */
const as = (said: string, word: string) =>
  /^[A-Z]/.test(said) ? word.charAt(0).toUpperCase() + word.slice(1) : word;

/** The reply with every tool-call block and stray tag taken out; `had` says whether there was one. */
export function withoutToolMarkup(text: string): { text: string; had: boolean } {
  const stripped = text.replace(everyMatch(TOOL_MARKUP()), "").replace(TOOL_TAG, "");
  if (stripped === text) return { text, had: false };
  return { text: stripped.replace(/\n{3,}/g, "\n\n").trim(), had: true };
}

/** One DSML call in text: `<｜DSML｜invoke name="calculate">` … `</｜DSML｜invoke>`. */
const DSML_INVOKE = /<[｜|]DSML[｜|]invoke\s+name="([^"]+)"\s*>([\s\S]*?)<\/[｜|]DSML[｜|]invoke>/g;
/** One DSML parameter: `string="true"` holds text; otherwise the value is JSON (a number, a list, an object). */
const DSML_PARAM =
  /<[｜|]DSML[｜|]parameter\s+name="([^"]+)"(?:\s+string="(true|false)")?\s*>([\s\S]*?)<\/[｜|]DSML[｜|]parameter>/g;

/**
 * The tool calls a host wrote as DSML text instead of as tool calls (OpenRouter's DeepSeek, staging 10 and 12 Nov:
 * `<｜DSML｜invoke name="calculate">…` as the reply's text): each as a call the loop can run, its arguments as JSON.
 * Only whole invoke blocks with a name; a call it cannot read is left out (the markup is still taken out of the text).
 */
export function toolCallsInText(text: string): { name: string; arguments: string }[] {
  const calls: { name: string; arguments: string }[] = [];
  for (const m of text.matchAll(DSML_INVOKE)) {
    const args: Record<string, unknown> = {};
    for (const p of m[2]!.matchAll(DSML_PARAM)) {
      const raw = p[3]!.trim();
      if (p[2] === "true") args[p[1]!] = p[3]!;
      else
        try {
          args[p[1]!] = JSON.parse(raw);
        } catch {
          args[p[1]!] = raw;
        }
    }
    calls.push({ name: m[1]!, arguments: JSON.stringify(args) });
  }
  return calls;
}

/** The reply without a lead of working notes. */
export function withoutNotesLead(text: string): string {
  const lead = NOTES_LEAD().exec(text);
  if (!lead || !lead[0].trim()) return text;
  const rest = text.slice(lead[0].length).trimStart();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : text;
}

/** Whether the reply is the model's working notes rather than an answer. */
export function isWorkingNotes(text: string): boolean {
  return (text.match(NOTES_SENTENCE) ?? []).length >= NOTES_MIN;
}

/** The internal words said in the analyst's ("I ran out of tool budget" → "I ran out of time"). */
export function inAnalystWords(text: string): string {
  const w = internalWords();
  return text
    .replace(everyMatch(LIMIT_WORDS()), (m) => {
      // The words around the limit stay: "out of time", "time ran out", "within the time".
      const said = /^out of /i.test(m)
        ? `out of ${w.limit}`
        : /ran out$/i.test(m)
          ? `${w.limit} ran out`
          : /^within the /i.test(m)
            ? `within the ${w.limit}`
            : w.limit;
      return as(m, said);
    })
    .replace(everyMatch(SOURCE_RULE_WORDS()), (m) => as(m, w.source_rule));
}

/**
 * A model's reply made fit to be an answer: markup out, a notes lead off, internal words in the analyst's. `answer` is
 * "" when nothing an analyst can read is left (only markup, or working notes): the caller asks again or keeps a draft.
 */
export function answerText(raw: string): { answer: string; markup: boolean; notes: boolean } {
  const { text, had } = withoutToolMarkup(raw);
  if (isWorkingNotes(text)) return { answer: "", markup: had, notes: true };
  return { answer: inAnalystWords(withoutNotesLead(text)).trim(), markup: had, notes: false };
}
