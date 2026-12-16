/**
 * What the design pass reads from a saved section (DESIGN-LIBRARY §8.1): its paragraphs and tables
 * numbered p1…/t1… in document order (as `parseWritten` splits the markdown), each table parsed
 * with the engine's numbers, and every number of the report by full id. Pure; shared by the web
 * (the design lab, `labData`) and the API (the design stage), so both check a storyboard against
 * the same ids.
 */

import { parseTables, type ParsedTable } from "../report-numbers/index.js";
import { numberBook, type EngineNumberIn, type NumberBook } from "./numbers.js";
import { parseWritten, type WrittenNumber } from "./written.js";

export interface ContentParagraph {
  id: string;
  text: string;
  sources: { title: string; url: string }[];
}

export interface SectionContent {
  id: string;
  title: string;
  /** "p1", "p2", …, "t1", … in document order. */
  contentIds: string[];
  paragraphs: ContentParagraph[];
  tables: { id: string; heading: string | null }[];
  parsedTables: ParsedTable[];
}

/** A section as saved (report_sections.result), as far as the design reads it. */
export interface SavedSectionIn {
  sectionId: string;
  title: string;
  markdown: string;
  numbers: readonly (EngineNumberIn & WrittenNumber)[];
}

/** The engine numbers' spans in the markdown. */
export function spansOf(numbers: readonly WrittenNumber[]): WrittenNumber[] {
  return numbers.map((n) => ({
    fieldId: n.fieldId,
    start: n.start,
    end: n.end,
    written: n.written,
  }));
}

/** One section's paragraphs and tables, numbered as the storyboard refers to them. */
export function sectionContent(section: SavedSectionIn): SectionContent {
  const spans = spansOf(section.numbers);
  const blocks = parseWritten(section.markdown, spans);
  const paragraphs: ContentParagraph[] = [];
  const tables: SectionContent["tables"] = [];
  const contentIds: string[] = [];
  let heading: string | null = null;
  for (const b of blocks) {
    if (b.kind === "heading") heading = b.text;
    else if (b.kind === "paragraph") {
      const id = `p${paragraphs.length + 1}`;
      const seen = new Set<string>();
      paragraphs.push({
        id,
        text: b.sentences.map((x) => x.text).join(" "),
        sources: b.sentences
          .flatMap((x) => x.cites)
          .filter((c) => (seen.has(c.url) ? false : (seen.add(c.url), true))),
      });
      contentIds.push(id);
    } else {
      const id = `t${tables.length + 1}`;
      tables.push({ id, heading });
      contentIds.push(id);
    }
  }
  return {
    id: section.sectionId,
    title: section.title,
    contentIds,
    paragraphs,
    tables,
    parsedTables: parseTables(section.markdown, spans),
  };
}

/** Every section's content, and the report's numbers by full id ("market-size:n12"). */
export function designInputs(sections: readonly SavedSectionIn[]): {
  book: NumberBook;
  sections: SectionContent[];
} {
  return {
    book: numberBook(sections.map((s) => ({ sectionId: s.sectionId, numbers: s.numbers }))),
    sections: sections.map(sectionContent),
  };
}

/** A publisher as a source line names it: the page's host without "www.". */
export function publisherOf(source: {
  host?: string | null;
  url?: string;
  title?: string;
}): string {
  let host = source.host || "";
  if (!host && source.url)
    try {
      host = new URL(source.url).host;
    } catch {
      host = "";
    }
  return (host || source.title || "").replace(/^www\./, "");
}

/** "Sources: Mordor Intelligence; ConsultingQuest." with what code worked out. */
export function sourceLine(publishers: readonly string[], worked: boolean): string {
  const named = [...new Set(publishers.filter(Boolean))];
  const cited = named.length ? `Source${named.length > 1 ? "s" : ""}: ${named.join("; ")}.` : "";
  return [
    cited,
    worked ? "Growth rates and totals worked out by Simplesurface from these figures." : "",
  ]
    .filter(Boolean)
    .join(" ");
}
