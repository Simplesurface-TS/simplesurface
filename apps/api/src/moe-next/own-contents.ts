/**
 * The analyst's own contents list, kept as written (PRD 3.5.18, 28 Nov). When the analyst gives the simpledoc's parts
 * ("1. Why now 2. Market size …") they become its parts exactly as written. Moe passes them on (prompt:agent.STORYLINE);
 * this is the check. Code reads the analyst's list from their message and compares the headings Moe files with it:
 * a heading renamed or left out is flagged back to Moe, which files again with their words. It never rewrites what
 * Moe sent (a check flags, never overrides), and it only speaks when Moe's list is plainly theirs (most of their
 * headings are in it word for word), so an outline Moe writes itself is never held to a list of questions.
 *
 *   analystContents(text)   the headings of the list in a message, or null when it holds none
 *   headingsOf(markdown)    the headings and list entries Moe is filing, in order
 *   contentsDrift(t, o)     what of theirs was renamed or left out, or null when every heading is kept
 */

/** "1. ", "1) ", "- ", "* ", "• ", "## ", "Part 2: " at the start of a line that is one entry of a list. */
const ENTRY =
  /^\s*(?:#{1,6}\s+|[-*•+]\s+|\(?\d{1,2}(?:\.\d{1,2})*[.)]\s+|(?:part|section|chapter)\s+(?:\d{1,2}|[ivxlc]+)\s*[:.—–-]\s*)(.+?)\s*$/i;
/** A number or "Part 2 —" ahead of a title: the simpledoc numbers its own parts. */
const LEAD_NUMBER =
  /^\s*(?:(?:part|section|chapter)\s+(?:\d{1,2}|[ivxlc]+)\b|\d{1,2}(?:\.\d{1,2})*\.?\)?)\s*[·:.—–-]?\s+/i;
/** A label that only introduces the list. */
const LABEL = /^\s*(?:table of contents|contents|toc|outline|structure|sections|parts)\s*:?\s*$/i;

/** A heading as compared: marks, citations, a lead number, end punctuation and case set aside. */
export function plainHeading(text: string): string {
  return text
    .replace(/\s*\[[^\]]*\](?:\([^)]*\))?/g, "")
    .replace(/[*_`"“”]/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(LEAD_NUMBER, "")
    .replace(/\s+/g, " ")
    .replace(/[\s.:;,]+$/, "")
    .trim()
    .toLowerCase();
}

/**
 * The analyst's list: the longest run of two or more list lines (numbered, bulleted or headings) in their message,
 * blank lines allowed between entries. Null when the message holds no such run.
 */
export function analystContents(text: string | null | undefined): string[] | null {
  const runs: string[][] = [];
  let run: string[] = [];
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const m = ENTRY.exec(line);
    const title = m ? m[1]!.replace(/\s+/g, " ").trim() : "";
    if (title && !LABEL.test(title) && plainHeading(title)) {
      run.push(title);
      continue;
    }
    if (run.length) runs.push(run);
    run = [];
  }
  if (run.length) runs.push(run);
  const best = runs.reduce<string[]>((a, r) => (r.length > a.length ? r : a), []);
  return best.length >= 2 ? best : null;
}

/** What Moe files, as headings in order: every heading below a level-1 title, and every list entry. */
export function headingsOf(markdown: string): string[] {
  const out: string[] = [];
  let first = true;
  for (const line of markdown.split("\n")) {
    if (!line.trim()) continue;
    // A first level-1 heading is the simpledoc's title, not a part.
    if (first && /^#\s+/.test(line)) {
      first = false;
      continue;
    }
    first = false;
    const m = ENTRY.exec(line);
    const title = m ? m[1]!.trim() : "";
    if (title && !LABEL.test(title) && plainHeading(title)) out.push(title);
  }
  return out;
}

type Drift = {
  /** Their heading and the one Moe filed in its place. */
  renamed: { theirs: string; ours: string }[];
  /** Their headings Moe left out. */
  missing: string[];
};

/**
 * Their heading kept: the same words, or their words with a note after a colon or dash that Moe left off
 * ("Market size: how big is it" filed as "Market size").
 */
function kept(theirs: string, ours: string): boolean {
  const t = plainHeading(theirs);
  const o = plainHeading(ours);
  if (!o) return false;
  if (t === o) return true;
  return t.startsWith(o) && /^\s*[:—–-]/.test(t.slice(o.length));
}

/**
 * What of the analyst's list Moe's headings do not keep, in their order: each of theirs not found, paired with the
 * heading Moe filed in its place when there is one. Null when every one is kept, or when Moe's list is not plainly
 * theirs (fewer than half of their headings kept word for word).
 */
export function contentsDrift(theirs: readonly string[], ours: readonly string[]): Drift | null {
  if (theirs.length < 2 || !ours.length) return null;
  const used = new Set<number>();
  const lost: string[] = [];
  for (const t of theirs) {
    const at = ours.findIndex((o, i) => !used.has(i) && kept(t, o));
    if (at >= 0) used.add(at);
    else lost.push(t);
  }
  if (!lost.length) return null;
  if (theirs.length - lost.length < Math.ceil(theirs.length / 2)) return null;
  const spare = ours.filter((_, i) => !used.has(i));
  const renamed: Drift["renamed"] = [];
  const missing: string[] = [];
  lost.forEach((t, i) => {
    const o = spare[i];
    if (o !== undefined) renamed.push({ theirs: t, ours: o });
    else missing.push(t);
  });
  return { renamed, missing };
}

/** The changes in one phrase: '"Why now" filed as "Context"; "Risks" left out'. */
export function driftWords(d: Drift): string {
  return [
    ...d.renamed.map((r) => `"${r.theirs}" filed as "${r.ours}"`),
    ...d.missing.map((m) => `"${m}" left out`),
  ].join("; ");
}
