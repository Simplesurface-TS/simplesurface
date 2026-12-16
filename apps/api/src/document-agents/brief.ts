/**
 * The Word file as a brief (item 15): summary first, about the length the analyst asked, no "To come", Sources last.
 * Pure code over the report's own sentences: nothing is written that the report does not say, every sentence keeps
 * its citation marks, and the Sources list holds the sources the file cites (renumbered 1, 2, 3 in order of use).
 *
 *   wordsAsked(text)        "a brief of about 400 words" -> 400; null when no length was given
 *   shapeBrief(briefing, n) the markdown of the file, and plain notes on what was left out
 */
import { withoutIds } from "../moe-next/update/outline.js";
import type { Briefing, ReportSource } from "./types.js";

/** The words the analyst asked for ("about 400 words", "a 400-word brief", "400 words"), else null. */
export function wordsAsked(text: string | null | undefined): number | null {
  const m = /\b(\d{2,5})\s*-?\s*words?\b/i.exec(text ?? "");
  const n = m ? Number(m[1]) : 0;
  return n >= 50 && n <= 20_000 ? n : null;
}

const SUMMARY_HEADING =
  /^\W*(?:\d+\W+)?(?:executive\s+)?(summary|overview|key (?:findings|points)|in brief)\b/i;
const PLACEHOLDER = /^\s*[([]?\s*(?:to come|tbd|tba|not yet written|todo)\s*[)\]]?\s*[.…]*\s*$/i;
const CITE = /\[(\d{1,3})\](?:\([^)\s]*\))?/g;

export const countWords = (s: string): number => s.match(/\S+/g)?.length ?? 0;

/** Words as a reader counts them: markdown marks, link addresses and table rules out. */
export function plainWords(markdown: string): number {
  const text = markdown
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\]\([^)\s]*\)/g, "]")
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, " ")
    .replace(/[#*_`>|]/g, " ");
  return countWords(text);
}

type Block = { kind: "heading" | "text" | "table" | "other"; text: string };

/** A part's markdown as blocks (blank-line separated); a heading line is its own block. */
function blocksOf(markdown: string): Block[] {
  return markdown
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((text): Block => {
      if (/^#{1,6}\s/.test(text)) return { kind: "heading", text };
      if (text.startsWith("|")) return { kind: "table", text };
      if (text.startsWith("```") || text.startsWith("<!--")) return { kind: "other", text };
      return { kind: "text", text };
    });
}

/** Drops "To come" paragraphs and the headings left with nothing under them. */
function withoutPlaceholders(blocks: Block[]): Block[] {
  const kept = blocks.filter((b) => !(b.kind === "text" && PLACEHOLDER.test(b.text)));
  return kept.filter((b, i) => {
    if (b.kind !== "heading") return true;
    const level = /^#+/.exec(b.text)![0].length;
    const next = kept[i + 1];
    // A heading with no body before the next heading of its level or higher is empty.
    return !!next && !(next.kind === "heading" && /^#+/.exec(next.text)![0].length <= level);
  });
}

const SENTENCE = /(?<=[.!?])\s+(?=[A-Z0-9"“(])/;
const sentencesOf = (text: string): string[] =>
  text
    .split(/\n/)
    .flatMap((line) => line.split(SENTENCE))
    .map((s) => s.trim())
    .filter(Boolean);

export type Brief = {
  markdown: string;
  /** Plain notes on what the file leaves out ("Left out: 2 · Suppliers (still To come)"). */
  notes: string[];
  words: number;
};

const headingText = (b: string) =>
  b
    .replace(/^#+\s*/, "")
    .replace(/\s*<!--[\s\S]*?-->\s*$/, "")
    .trim();

type ShapeOptions = {
  /** The analyst asked for a brief (or a summary) without a length: a Summary first all the same (PRD 3.5.19). */
  summary?: boolean;
};

/**
 * The file's markdown: the title and aim, a Summary first when a length is asked and there is more than one part (the
 * report's own when its first part is one; otherwise its lead sentences would only be said twice), the parts
 * with material in order (each heading kept), and the Sources the text cites, last. With `words`, the text is cut to
 * whole sentences so the file lands near that length: the first sentence of each paragraph first, then the rest in
 * order. Tables and charts are left out of a brief that short.
 */
export function shapeBrief(b: Briefing, words: number | null, opts: ShapeOptions = {}): Brief {
  const notes: string[] = [];
  const parts = b.parts.filter((p) => p.hasMaterial);
  const empty = b.parts.filter((p) => !p.hasMaterial).map((p) => p.where);
  if (empty.length) notes.push(`Left out, still "To come": ${empty.join(", ")}.`);

  const title = `# ${b.title}`;
  const aim = b.aim ?? "";
  const bodies = parts.map((p) => {
    const blocks = withoutPlaceholders(blocksOf(withoutIds(p.markdown)));
    return {
      where: p.where,
      heading: blocks[0]?.kind === "heading" ? blocks[0].text : `## ${p.title}`,
      rest: blocks.slice(blocks[0]?.kind === "heading" ? 1 : 0),
    };
  });
  const ownSummary = bodies[0] && SUMMARY_HEADING.test(headingText(bodies[0].heading));

  // Sentences of each part, in order, with a priority: the first of each paragraph (0), then the others (1).
  type Item = { part: number; at: number; text: string; first: boolean; lead: boolean };
  const items: Item[] = [];
  const kept: { part: number; block: Block; at: number }[] = [];
  bodies.forEach((p, part) =>
    p.rest.forEach((block, at) => {
      if (block.kind === "text" || block.kind === "heading") kept.push({ part, block, at });
      else if (words === null) kept.push({ part, block, at });
    })
  );
  for (const k of kept) {
    if (k.block.kind === "heading") continue;
    if (k.block.kind !== "text") continue;
    const list = /^(?:[-*+]|\d+[.)])\s/.test(k.block.text)
      ? [k.block.text]
      : sentencesOf(k.block.text);
    list.forEach((text, i) =>
      items.push({ part: k.part, at: k.at, text, first: i === 0, lead: false })
    );
  }
  // The lead sentence of each part (its first), for the Summary.
  const leads = new Map<number, Item>();
  for (const it of items) if (!leads.has(it.part)) leads.set(it.part, it);
  for (const it of leads.values()) it.lead = true;

  // The Summary is the parts' lead sentences. It only repeats the body when there is one part, or when no length was
  // asked and every part is kept whole (11 Nov): none then. With a length, it stands in for what the parts lose.
  // A brief asked for with no length (3.5.19) still opens on its Summary: the parts' lead sentences, the parts whole.
  const wantSummary = !ownSummary && parts.length > 1 && (words !== null || !!opts.summary);
  let summaryItems: Item[] = [];
  const target = words ?? Infinity;

  // Budget: the file's fixed words (title, headings, Sources estimate), then the summary, then the parts.
  const headingWords =
    bodies.reduce((n, p) => n + plainWords(p.heading), 0) + (wantSummary ? 1 : 0);
  const sourcesEstimate = Math.min(b.sources.length, 8) * 7 + 1;
  const room = Math.max(40, target - plainWords(title) - headingWords - sourcesEstimate);
  const aimWords = aim ? countWords(aim) : 0;
  const summaryRoom = words === null ? Infinity : Math.max(30, Math.round(room * 0.3));
  if (wantSummary) {
    let used = Math.min(aimWords, summaryRoom);
    summaryItems = [...leads.values()]
      .sort((a, z) => a.part - z.part)
      .filter((it) => {
        const w = countWords(it.text);
        if (used + w > summaryRoom && used > 0 && words !== null) return false;
        used += w;
        return true;
      });
  }
  const inSummary = new Set(summaryItems);
  const inParts = items.filter((it) => !inSummary.has(it));
  // A part keeps at least its lead when the summary took it (so no heading stands alone).
  const partRoom =
    words === null
      ? Infinity
      : room -
        (wantSummary
          ? summaryItems.reduce((n, i) => n + countWords(i.text), 0) +
            Math.min(aimWords, summaryRoom)
          : 0);
  const chosen = new Set<Item>();
  let used = 0;
  const take = (it: Item) => {
    const w = countWords(it.text);
    if (used + w > partRoom && chosen.size > 0) return false;
    chosen.add(it);
    used += w;
    return true;
  };
  for (const it of inParts.filter((i) => i.first)) take(it);
  for (const it of inParts.filter((i) => !i.first)) take(it);
  // A part must not be left with only a heading: take its lead sentence back.
  bodies.forEach((_, part) => {
    if (![...chosen].some((c) => c.part === part) && words !== null) {
      const own = items.find((i) => i.part === part);
      if (own) chosen.add(own);
    }
  });

  const lines: string[] = [title];
  if (aim) lines.push(aim);
  if (wantSummary) {
    lines.push("## Summary");
    for (const it of summaryItems) lines.push(it.text);
  }
  bodies.forEach((p, part) => {
    lines.push(p.heading);
    if (words === null) {
      for (const k of kept.filter((x) => x.part === part)) lines.push(k.block.text);
      return;
    }
    // Back in reading order, a paragraph's chosen sentences together.
    const mine = items.filter((i) => i.part === part && chosen.has(i));
    const byBlock = new Map<number, string[]>();
    for (const it of mine) byBlock.set(it.at, [...(byBlock.get(it.at) ?? []), it.text]);
    for (const at of [...byBlock.keys()].sort((a, z) => a - z))
      lines.push(byBlock.get(at)!.join(" "));
  });

  const markdown = withSources(lines.join("\n\n"), b.sources);
  return { markdown, notes, words: plainWords(markdown) };
}

/** "p. 4" or "pp. 3, 7, 12" (at most eight, then "…"), or "" with no pages. */
export function pagesText(pages: readonly number[] | undefined): string {
  const list = [...new Set(pages ?? [])]
    .filter((p) => Number.isInteger(p) && p > 0)
    .sort((a, z) => a - z);
  if (!list.length) return "";
  const shown = list.slice(0, 8).join(", ") + (list.length > 8 ? ", …" : "");
  return list.length === 1 ? `p. ${shown}` : `pp. ${shown}`;
}

/**
 * One Sources entry as the file prints it (PRD 3.5.19): its title, then the file it was read from when the title is
 * one read from inside it, then the pages the simpledoc cites. A web page links to its address; an uploaded file
 * (document://) has no address a reader can open, so it is named, not linked.
 */
export function sourceLine(s: ReportSource): string {
  const title = s.title.trim() || s.url;
  const named = /^https?:\/\//i.test(s.url) ? `[${title}](${s.url})` : title;
  const file = s.file && s.file.trim() && s.file.trim() !== title ? ` (${s.file.trim()})` : "";
  const pages = pagesText(s.pages);
  return `${named}${file}${pages ? `, ${pages}` : ""}`;
}

/**
 * Sources last: the ones the text cites, renumbered 1, 2, 3 in order of use, each with its title and the pages cited
 * (sourceLine). Citation marks with no entry in `sources` are left as they are; sources the text does not cite are not
 * listed.
 */
export function withSources(body: string, sources: readonly ReportSource[]): string {
  const order: number[] = [];
  for (const m of body.matchAll(CITE)) {
    const n = Number(m[1]);
    if (!order.includes(n)) order.push(n);
  }
  const known = new Map(sources.map((s) => [s.n, s]));
  const used = order.filter((n) => known.has(n));
  const renumber = (n: number) => used.indexOf(n) + 1;
  const text = body.replace(CITE, (whole, d: string) =>
    known.has(Number(d)) ? `[${renumber(Number(d))}]` : whole
  );
  const list = used.length
    ? ["## Sources", used.map((n, i) => `${i + 1}. ${sourceLine(known.get(n)!)}`).join("\n")]
    : [];
  return [text, ...list].join("\n\n");
}
