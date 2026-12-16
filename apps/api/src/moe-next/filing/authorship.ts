/**
 * Who wrote a simpledoc's text, as far as the record tells (Joshua, 12 Nov: "what if the user wrote the simpledoc").
 *
 * Every block Moe puts into a simpledoc carries its filing's or edit's mark (`moeFiling`, packages/simpledoc ids.ts:
 * "fil-…", "edit-…"), and the section hashes Moe recorded when it last wrote (simple_docs.moe_section_hashes) say which
 * of its sections the analyst has changed since. So a block is Moe's when it carries a mark and its section still reads
 * as Moe left it. Everything else is the analyst's: a block with no mark, and a block Moe wrote in a section the
 * analyst has since edited (the record cannot tell which of its words are whose, and the analyst's are never dropped).
 *
 * What it gives: the text of Moe's blocks, as the reader's passages hold it (markdown, whitespace squashed), so a passage
 * read from the simpledoc can be told apart by its words. Pure.
 */
import {
  docToMarkdown,
  documentMap,
  FILING_ATTR,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";

type Block = { type?: string; attrs?: Record<string, unknown> | null };

/** Text as the reader leaves it, for comparing: escapes and inline tags gone, whitespace squashed. */
const squash = (s: string): string =>
  s
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!~<>|])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/** The text of the blocks Moe wrote and the analyst has not changed since, one entry per block. */
export function moeWrote(json: SimpleDocJSON, moeHashes: Record<string, string> | null): string[] {
  const hashes = moeHashes ?? {};
  const edited = new Set(
    documentMap(json)
      .sections.filter((s) => s.sid && hashes[s.sid] !== undefined && hashes[s.sid] !== s.hash)
      .map((s) => s.sid)
  );
  const blocks = ((json as { content?: Block[] }).content ?? []) as Block[];
  const out: string[] = [];
  let section: string | null = null;
  for (const b of blocks) {
    if (b.type === "heading" && typeof b.attrs?.sid === "string") section = b.attrs.sid;
    const mark = b.attrs?.[FILING_ATTR];
    if (typeof mark !== "string" || !mark || (section && edited.has(section))) continue;
    const text = squash(docToMarkdown({ type: "doc", content: [b] } as SimpleDocJSON));
    if (text) out.push(text);
  }
  return out;
}

/**
 * Whether Moe wrote a passage read from the simpledoc: every line of it worth comparing (a table's header and rule
 * aside) is in a block Moe wrote. A passage with any line of the analyst's is the analyst's. The reader opens a passage
 * with its part's label ("Section: Compressor Technique: 2024 results: …"), and a part's title may hold ": " itself,
 * so a first line is compared from each ": " in it on.
 */
export function writtenByMoe(passage: string, moe: readonly string[]): boolean {
  if (!moe.length) return false;
  const lines = passage
    .split("\n")
    .map(squash)
    .filter((l) => l.length >= 12 && !/^\|?[\s:|-]+\|?$/.test(l));
  const inMoe = (l: string) => l.length >= 12 && moe.some((m) => m.includes(l));
  const fromLabel = (l: string) =>
    l.startsWith("Section: ") &&
    [...l.matchAll(/: /g)].some((m) => inMoe(l.slice(m.index! + 2).trim()));
  return lines.length > 0 && lines.every((l) => inMoe(l) || fromLabel(l));
}
