// Picks the writer for a format. Owned by the Wave 2 foundation (#47); each writer replaces only its own file.
// No PDF writer: the document server's converter (lib/onlyoffice/preview.ts convertToPdf) reads a file it fetches from
// a stored workspace document, and writers never touch storage. A PDF is a step after the Word file is saved
// (lib/onlyoffice/rendition.ts does that for shared documents), not a writer.
import { writeDocx } from "./docx.js";
import type { FileWriter, WrittenFormat } from "./types.js";

export type { FileWriter, ReportImage, WriteInput, WriteResult, WrittenFormat } from "./types.js";
export { MAX_WRITE_BYTES, WRITTEN_MIME } from "./types.js";
export { parseReport, textOf, linkOf, citationNumber, citationNumbers, tablesOf } from "./parse.js";
export type { RNode, RMark, ReportTable } from "./parse.js";

const WRITERS: Record<WrittenFormat, FileWriter> = {
  docx: writeDocx,
};

export function writerFor(format: WrittenFormat): FileWriter {
  return WRITERS[format];
}

export const WRITTEN_FORMATS: readonly WrittenFormat[] = ["docx"];

export function isWrittenFormat(x: unknown): x is WrittenFormat {
  return typeof x === "string" && (WRITTEN_FORMATS as readonly string[]).includes(x);
}

/**
 * A file name from a title: characters Windows, macOS or a browser download refuse are replaced, runs of spaces
 * collapse, at most 120 characters (cut at a word), never empty.
 */
export function fileNameFor(title: string, format: WrittenFormat): string {
  const cleaned = title
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  let base = cleaned;
  if (base.length > 120) {
    const cut = base.slice(0, 120);
    const space = cut.lastIndexOf(" ");
    base = (space > 60 ? cut.slice(0, space) : cut).trim();
  }
  return `${base || "Report"}.${format}`;
}
