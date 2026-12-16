/**
 * simple.docs — Sources by code.
 *
 * A document keeps ONE numbered Sources list. New text Moe writes into it
 * cites its own local numbers ([1], [2] …, as in the chat); before it goes
 * in, `mergeSources` maps each local number onto the document's numbering:
 *
 *   - a source already in the document (same `normUrl`) keeps its number;
 *   - a new source takes the next free number;
 *   - existing numbers never change.
 *
 * …and rewrites the citation markers in the incoming Markdown to match.
 * `writeSourcesSection` (./sections) then rebuilds the managed list.
 */
import { normUrl } from "@simplesurface/shared";
import type { SourceEntry } from "./map.js";

/** A source the incoming Markdown cites by its local number. */
export interface IncomingSource {
  localN: number;
  title: string;
  url: string;
}

export interface SourcePlan {
  /** Local number -> document number. */
  numberMap: Map<number, number>;
  /** Existing entries plus the new ones, by number. */
  sources: SourceEntry[];
  /** Document numbers that are new. */
  added: number[];
}

const keyOf = (title: string, url: string): string =>
  url.trim() ? `u:${normUrl(url.trim())}` : `t:${title.replace(/\s+/g, " ").trim().toLowerCase()}`;

/** Decide every incoming source's document number. Pure. */
export function planSources(
  existing: readonly SourceEntry[],
  incoming: readonly IncomingSource[]
): SourcePlan {
  const sources = [...existing].sort((a, b) => a.n - b.n);
  const byKey = new Map<string, number>();
  for (const e of sources)
    if (!byKey.has(keyOf(e.title, e.url))) byKey.set(keyOf(e.title, e.url), e.n);
  let next = sources.reduce((m, e) => Math.max(m, e.n), 0) + 1;
  const numberMap = new Map<number, number>();
  const added: number[] = [];
  for (const inc of [...incoming].sort((a, b) => a.localN - b.localN)) {
    if (numberMap.has(inc.localN)) continue;
    const key = keyOf(inc.title, inc.url);
    let n = byKey.get(key);
    if (n === undefined) {
      n = next++;
      byKey.set(key, n);
      sources.push({ n, title: inc.title.trim() || inc.url.trim(), url: inc.url.trim() });
      added.push(n);
    }
    numberMap.set(inc.localN, n);
  }
  return { numberMap, sources, added };
}

/**
 * One citation marker in Markdown, in any of the shapes simple.docs holds:
 *   [\[3\]](url)  or  [[3]](url)     a link whose text is "[n]" (Wave 2 writer contract)
 *   \[[1](url), [2](url)\]           moe-report's linked group
 *   [1, 2]  /  \[1\]                 an unlinked group
 * A group directly followed by "(" is ordinary link text and is left alone.
 */
const CITE_RE =
  /\[(\\?\[)(\d{1,4})(\\?\])\]\(|(\\?\[)((?:\[\d{1,4}\]\([^)\s]*\)|\d{1,4})(?:,\s*(?:\[\d{1,4}\]\([^)\s]*\)|\d{1,4}))*)(\\?\])(?!\()/g;

/**
 * Walk every citation marker in Markdown; `fn(n)` returns the number to
 * write instead (undefined = leave it). A group is only rewritten when
 * `isCitation` says at least one of its numbers is a citation.
 */
function rewriteCitations(
  markdown: string,
  isCitation: (n: number) => boolean,
  fn: (n: number) => number | undefined
): string {
  const ITEM = /\[(\d{1,4})\](\([^)\s]*\))|(\d{1,4})/g;
  return markdown.replace(
    CITE_RE,
    (whole, lb1: string, n1: string, rb1: string, lb2: string, inner: string, rb2: string) => {
      if (n1 !== undefined) {
        const m = fn(Number(n1));
        return m === undefined ? whole : `[${lb1}${m}${rb1}](`;
      }
      const nums = [...inner.matchAll(ITEM)].map((x) => Number(x[1] ?? x[3]));
      if (!nums.some(isCitation)) return whole;
      const rewritten = inner.replace(
        ITEM,
        (_m, linked: string | undefined, href: string | undefined, bare: string | undefined) => {
          const d = Number(linked ?? bare);
          const n = fn(d) ?? d;
          return linked !== undefined ? `[${n}]${href}` : String(n);
        }
      );
      return `${lb2}${rewritten}${rb2}`;
    }
  );
}

/**
 * Rewrite citation numbers in Markdown through `numberMap`. Numbers not in
 * the map are left as written and reported in `unknown` (a group is only
 * touched when at least one of its numbers is known, so "[2024]" in prose
 * is never mistaken for a citation).
 */
export function renumberCitations(
  markdown: string,
  numberMap: ReadonlyMap<number, number>
): { markdown: string; unknown: number[] } {
  const unknown: number[] = [];
  const out = rewriteCitations(
    markdown,
    (n) => numberMap.has(n),
    (n) => {
      const m = numberMap.get(n);
      if (m === undefined && !unknown.includes(n)) unknown.push(n);
      return m;
    }
  );
  return { markdown: out, unknown };
}

/** Citation numbers in Markdown (any marker shape), in order, no repeats. `known` limits groups as in `renumberCitations`. */
export function citationNumbersIn(markdown: string, known?: ReadonlySet<number>): number[] {
  const seen: number[] = [];
  rewriteCitations(
    markdown,
    (n) => (known ? known.has(n) : true),
    (n) => {
      if ((!known || known.has(n)) && !seen.includes(n)) seen.push(n);
      return undefined;
    }
  );
  return seen;
}

export interface MergeSourcesResult {
  /** The incoming Markdown with citations renumbered to the document's numbering. */
  markdown: string;
  /** The merged Sources list (existing numbers unchanged). */
  sources: SourceEntry[];
  /** Local numbers the Markdown cites that `incomingSources` does not list (left as written). */
  unknown: number[];
}

/** Merge incoming sources into the document's list and renumber the incoming Markdown. Pure. */
export function mergeSources(
  existing: readonly SourceEntry[],
  incomingMarkdown: string,
  incomingSources: readonly IncomingSource[]
): MergeSourcesResult {
  const plan = planSources(existing, incomingSources);
  const { markdown, unknown } = renumberCitations(incomingMarkdown, plan.numberMap);
  return { markdown, sources: plan.sources, unknown };
}

/* ───────────────────── the document's own sources as [D n] ───────────────────── */

/**
 * Moe edits a simpledoc it was shown with its own sources written `[D3]` (edit_simpledoc's `look`), so they can never
 * be mistaken for the local numbers of new sources (`[1]`, `[2]` …, renumbered on the way in). These two turn the one
 * into the other.
 */

/**
 * A citation as a filing writes it, a link whose text is "[n]": `[[3]](url)`, or `[\[3\]](url)` as the document's
 * Markdown gives it back; and `[[3]]`, the same with its address left off (as Moe may copy it).
 */
const LINKED_CITE_RE = /\[\\?\[(\d{1,4})\\?\]\](?:\([^)\s]*\)|(?!\())/g;

/**
 * The citation groups of `markdown` whose numbers are all in `known` (the document's Sources numbers), written as
 * `[D3]` / `[D3, D4]`, linked ones included. Groups with any other number are left as written (a year, a footnote of
 * another kind).
 */
export function docCitationsToD(markdown: string, known: ReadonlySet<number>): string {
  const ITEM = /\[(\d{1,4})\](\([^)\s]*\))|(\d{1,4})/g;
  return markdown
    .replace(LINKED_CITE_RE, (whole, n: string) =>
      known.has(Number(n)) ? `[D${Number(n)}]` : whole
    )
    .replace(
      CITE_RE,
      (whole, _lb1: string, n1: string, _rb1: string, _lb2: string, inner: string) => {
        if (n1 !== undefined) return whole;
        const nums = [...inner.matchAll(ITEM)].map((x) => Number(x[1] ?? x[3]));
        if (!nums.length || !nums.every((n) => known.has(n))) return whole;
        return `[${nums.map((n) => `D${n}`).join(", ")}]`;
      }
    );
}

/** A `[D n]` group as Moe writes it: "[D3]", "[D3, D4]", "[ D3 ]". */
const D_GROUP_RE = /\[\s*D\s?(\d{1,4})((?:\s*,\s*D\s?\d{1,4})*)\s*\]/g;

/**
 * `[D3]` back to `[3]` for each number the document's Sources list has; a `[D n]` it does not have is dropped. Groups
 * that end up side by side ("[3][5]", "[3] [5]") are joined into one ("[3, 5]").
 */
export function resolveDocCitations(markdown: string, known: ReadonlySet<number>): string {
  const DROPPED = "⁣";
  const out = markdown.replace(D_GROUP_RE, (_m, first: string, rest: string) => {
    const ns = [first, ...[...rest.matchAll(/\d{1,4}/g)].map((x) => x[0])]
      .map(Number)
      .filter((n, i, all) => known.has(n) && all.indexOf(n) === i);
    return ns.length ? `[${ns.join(", ")}]` : DROPPED;
  });
  // A dropped group takes the space before it when punctuation follows ("rose [D9]." -> "rose.").
  let joined = out.replace(/[ \t]*⁣(?=[.,;:!?])/g, "").replace(/⁣/g, "");
  for (let i = 0; i < 4; i++) {
    const next = joined.replace(
      /\[(\d{1,4}(?:,\s*\d{1,4})*)\][ \t]?\[(\d{1,4}(?:,\s*\d{1,4})*)\](?!\()/g,
      (_m, a: string, b: string) => {
        const ns = [...a.split(","), ...b.split(",")]
          .map((x) => Number(x.trim()))
          .filter((n, k, all) => all.indexOf(n) === k);
        return `[${ns.join(", ")}]`;
      }
    );
    if (next === joined) break;
    joined = next;
  }
  return joined;
}

/** A url as a link target: spaces, parentheses and angle brackets would end it early. */
const linkTarget = (url: string): string =>
  url
    .trim()
    .replace(/[()<>\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);

/**
 * Bare citation groups ("[3]", "[3, 5]") written as the links a filing writes ("[[3]](url), [[5]](url)"), so text Moe
 * edits cites its sources the way filed text does. A group is linked only when every number in it has a url in `urls`
 * (the document's Sources); any other group, and a citation that is already a link, is left as written.
 */
export function linkCitationNumbers(markdown: string, urls: ReadonlyMap<number, string>): string {
  return markdown.replace(
    /(?<![[\\])\[(\d{1,4}(?:,\s*\d{1,4})*)\](?![\]\\(])/g,
    (whole, group: string) => {
      const ns = group.split(",").map((x) => Number(x.trim()));
      if (!ns.every((n) => urls.get(n)?.trim())) return whole;
      return ns.map((n) => `[[${n}]](${linkTarget(urls.get(n)!)})`).join(", ");
    }
  );
}
