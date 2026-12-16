import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS, PROMPT_PASSAGES_PER_FILE } from "./types.js";

/** Splits plain text into passages on blank lines, cutting any paragraph longer than PASSAGE_CHARS. `label`, when
 *  given, is put in front of every passage ("Page 3: …"). Stops at `max` passages. */
export function toPassages(text: string, label?: string, max = MAX_PASSAGES_PER_FILE): string[] {
  const out: string[] = [];
  const room = PASSAGE_CHARS - (label ? label.length + 2 : 0);
  for (const para of text.split(/\n\s*\n/)) {
    const p = para.trim();
    if (!p) continue;
    for (let i = 0; i < p.length && out.length < max; i += room) {
      const piece = p.slice(i, i + room);
      out.push(label ? `${label}: ${piece}` : piece);
    }
    if (out.length >= max) break;
  }
  return out;
}

/** The first passages of a file shown whatever the question: its opening, its contents. */
const HEAD_PASSAGES = 10;

/**
 * Which passages of a file read in full the prompt shows: all of them when they fit, else the file's first
 * passages and the ones that share the most words with the question, in reading order, within the same
 * budget as ever (`max`). The rest stay in the record, reachable by page. `shown` and `total` let the caller say
 * so plainly.
 */
export function promptPassages(
  passages: string[],
  question: string,
  max = PROMPT_PASSAGES_PER_FILE
): { shown: string[]; total: number } {
  const total = passages.length;
  if (total <= max) return { shown: passages, total };
  // Words weigh by how rare they are in this file: "notes" on every page says nothing, "segment" on three says a lot.
  const stem = (w: string) => w.replace(/(?:ies|es|s)$/, "");
  const words = [
    ...new Set(
      question
        .toLowerCase()
        .split(/[^\p{L}\p{N}%$€£]+/u)
        .filter((w) => w.length > 2)
        .map(stem)
    ),
  ];
  const lower = passages.map((p) => p.toLowerCase());
  const weight = new Map(
    words.map((w) => {
      const df = lower.filter((t) => t.includes(w)).length;
      return [w, df ? Math.log(1 + total / df) : 0] as const;
    })
  );
  const score = (i: number) =>
    words.reduce((n, w) => n + (lower[i]!.includes(w) ? weight.get(w)! : 0), 0);
  const head = Math.min(HEAD_PASSAGES, max);
  const rest = passages
    .slice(head)
    .map((_, i) => ({ i: i + head, s: score(i + head) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, max - head);
  // Short of questions words to match, the rest of the budget goes on the passages that follow the opening.
  const filler = Array.from({ length: max - head - rest.length }, (_, k) => head + k).filter(
    (i) => !rest.some((r) => r.i === i)
  );
  const chosen = new Set([
    ...Array.from({ length: head }, (_, i) => i),
    ...rest.map((r) => r.i),
    ...filler,
  ]);
  return {
    shown: [...chosen].sort((a, b) => a - b).map((i) => passages[i]!),
    total,
  };
}
