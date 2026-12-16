/**
 * Plain files (CSV, TSV, JSON, text, markdown): documents stored as format "other" that the workspace can show in a
 * simple read-only view, opened as a tab like a PDF. One place decides which documents those are, so the sidebar, the
 * tab store, citations and the viewer always agree.
 */

export type PlainFileKind = "csv" | "tsv" | "json" | "txt" | "md";

/** Files larger than this are not loaded into the viewer. */
export const PLAIN_FILE_MAX_BYTES = 5 * 1024 * 1024;

/** The most table rows the viewer draws. */
export const PLAIN_FILE_MAX_ROWS = 1000;

const BY_EXTENSION: Readonly<Record<string, PlainFileKind>> = {
  csv: "csv",
  tsv: "tsv",
  json: "json",
  txt: "txt",
  md: "md",
  markdown: "md",
};

const BY_MIME_TYPE: Readonly<Record<string, PlainFileKind>> = {
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "application/json": "json",
  "text/plain": "txt",
  "text/markdown": "md",
};

interface PlainFileCandidate {
  format: string;
  mimeType?: string | null;
  title?: string | null;
}

/** Which plain-file view a document gets, from its name and then its MIME type; null when it has none. Only files
 *  stored as "other" qualify: a PDF, Office file or simple.doc keeps its own viewer. */
export function plainFileKind(doc: PlainFileCandidate): PlainFileKind | null {
  if (doc.format !== "other") return null;
  const ext = (doc.title ?? "").toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext && BY_EXTENSION[ext]) return BY_EXTENSION[ext];
  const mime = (doc.mimeType ?? "").toLowerCase().split(";")[0]!.trim();
  return BY_MIME_TYPE[mime] ?? null;
}

export function isPlainFileDoc(doc: PlainFileCandidate): boolean {
  return plainFileKind(doc) !== null;
}

/**
 * Re-indent valid JSON text without changing any value: every number and string stays exactly as written
 * (1.10 stays 1.10, a long id stays whole). Returns null when the text is not valid JSON.
 */
export function prettyPrintJson(text: string): string | null {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try {
    JSON.parse(src);
  } catch {
    return null;
  }
  const isSpace = (c: string) => c === " " || c === "\n" || c === "\r" || c === "\t";
  let out = "";
  let depth = 0;
  let inString = false;
  const pad = () => "  ".repeat(depth);
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (inString) {
      out += c;
      if (c === "\\") out += src[++i] ?? "";
      else if (c === '"') inString = false;
      continue;
    }
    if (isSpace(c)) continue;
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "{" || c === "[") {
      let j = i + 1;
      while (j < src.length && isSpace(src[j]!)) j++;
      if (src[j] === (c === "{" ? "}" : "]")) {
        out += c + src[j];
        i = j;
      } else {
        depth++;
        out += `${c}\n${pad()}`;
      }
    } else if (c === "}" || c === "]") {
      depth--;
      out += `\n${pad()}${c}`;
    } else if (c === ",") {
      out += `,\n${pad()}`;
    } else if (c === ":") {
      out += ": ";
    } else {
      out += c;
    }
  }
  return out;
}
