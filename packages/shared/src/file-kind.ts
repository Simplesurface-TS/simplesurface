// Which kinds of file Moe can read, decided in one place so the web (what the paperclip accepts, what the @-menu
// lists) and the API (which reader runs) always agree.

/** Which reader handles a file. "text" is plain text and markdown; "slides" a PowerPoint (.pptx); "simpleslides" a deck
 *  Moe made (HTML pages stored as JSON). Mirrors the API's readers/types.ts FileKind. */
export type FileKind = "pdf" | "word" | "slides" | "data" | "simpledoc" | "simpleslides" | "text";

const ext = (name: string) => name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";

/** Which kind of file this is, from the document's format, its MIME type and its name; null when no reader fits. */
export function fileKind(format: string, mimeType: string, name: string): FileKind | null {
  const e = ext(name);
  if (format === "simpledoc") return "simpledoc";
  if (format === "simpleslides") return "simpleslides";
  if (format === "pdf" || mimeType === "application/pdf") return "pdf";
  if (format === "docx") return "word";
  if (format === "pptx") return "slides";
  if (format === "xlsx" || ["csv", "tsv", "json"].includes(e)) return "data";
  if (/^text\/(csv|tab-separated-values)$/.test(mimeType) || mimeType === "application/json")
    return "data";
  if (
    ["txt", "md", "markdown"].includes(e) ||
    mimeType === "text/plain" ||
    mimeType === "text/markdown"
  )
    return "text";
  return null;
}

/** The files a user can attach for Moe to read, by extension, with the MIME type each is stored under. */
export const MOE_READABLE_UPLOADS: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  txt: "text/plain",
  md: "text/markdown",
};

/** The MIME type a readable upload is stored under, from its name; null when Moe can't read that kind of file.
 *  Browsers often report "" or application/octet-stream for .md / .tsv, so the name decides. */
export function readableUploadMimeType(name: string): string | null {
  return MOE_READABLE_UPLOADS[ext(name)] ?? null;
}
