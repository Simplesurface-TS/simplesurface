/**
 * Smart update — reading one section out of a simple.doc (never the whole document) for the writer.
 */
import {
  docToMarkdown,
  layoutOf,
  renumberCitations,
  type DocMap,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import { normUrl, type IncomingSourceInput } from "@simplesurface/shared";

type JNode = { type: string; attrs?: Record<string, unknown>; content?: JNode[] };

const topBlocks = (json: SimpleDocJSON): JNode[] =>
  ((json as { content?: JNode[] }).content ?? []) as JNode[];

/** The section's own blocks (heading + body up to the next heading), or null when the sid is not a section. */
function ownBlocks(json: SimpleDocJSON, sid: string): JNode[] | null {
  const blocks = topBlocks(json);
  const span = layoutOf(blocks as never).sections.find((s) => s.sid === sid && !s.isSources);
  return span ? blocks.slice(span.start, span.ownEnd) : null;
}

/** The section as Markdown (heading included unless `body` is set). Null when not found. */
export function sectionMarkdown(
  json: SimpleDocJSON,
  sid: string,
  opts: { body?: boolean } = {}
): string | null {
  const own = ownBlocks(json, sid);
  if (!own) return null;
  const blocks = opts.body ? own.slice(1) : own;
  return docToMarkdown({ type: "doc", content: blocks } as SimpleDocJSON).trim();
}

/**
 * Gives the document's sources that the target sections cite a local number in the update's numbering, so the
 * writer sees ONE set of numbers. A document source already among the incoming ones (same url) reuses its number.
 * At apply time the foundation's Sources merge maps these back onto the document's own numbers (same url → same
 * number), so existing citations survive a rewrite unchanged.
 */
export function localizeDocSources(
  map: DocMap,
  sids: string[],
  incoming: IncomingSourceInput[]
): { sources: IncomingSourceInput[]; docToLocal: Map<number, number> } {
  const sources = [...incoming];
  const byUrl = new Map(sources.filter((s) => s.url).map((s) => [normUrl(s.url), s.localN]));
  const docToLocal = new Map<number, number>();
  const cited = new Set(
    map.sections.filter((s) => sids.includes(s.sid)).flatMap((s) => s.citations)
  );
  for (const entry of map.sources) {
    if (!cited.has(entry.n)) continue;
    const key = entry.url ? normUrl(entry.url) : null;
    let local = key ? byUrl.get(key) : undefined;
    if (local === undefined) {
      local = sources.reduce((m, s) => Math.max(m, s.localN), 0) + 1;
      sources.push({ localN: local, title: entry.title.slice(0, 1000), url: entry.url });
      if (key) byUrl.set(key, local);
    }
    docToLocal.set(entry.n, local);
  }
  return { sources, docToLocal };
}

/** Section Markdown with the document's citation numbers rewritten into the update's local numbers. */
export function toLocalNumbers(markdown: string, docToLocal: ReadonlyMap<number, number>): string {
  return renumberCitations(markdown, docToLocal).markdown;
}
