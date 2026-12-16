/**
 * Client-side blank-file generators for the "+ New Presentation" and
 * "+ New Spreadsheet" affordances (Pass 19a).
 *
 * Blitz generates the empty files in the browser using libs we
 * already ship (xlsx, pptxgenjs) rather than adding a backend
 * endpoint. Benefits:
 *
 *   1. No new API + no template-file binaries in the repo — smaller
 *      surface area, no deploy dependency for a feature users can
 *      trigger the moment the frontend ships.
 *   2. The upload path is the existing apiUploadFile — same GCS
 *      storage, same file record, same sidebar refetch. The editor
 *      (OnlyOffice for pptx, Univer for xlsx) opens the blank the
 *      same way it opens an uploaded one; zero divergence between
 *      "new" and "uploaded" files downstream.
 *   3. No behavior split between these and user-uploaded blanks.
 *
 * MIME types intentionally use the verbose Office schema strings
 * that Blitz's mimeToMode() matcher recognizes (see
 * workspace-store.ts). The short variants ("application/pptx") work
 * in some places but fail the matcher.
 */

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/**
 * Create a blank .xlsx with a single empty sheet named "Sheet1".
 * Returns a File the caller can feed directly to apiUploadFile.
 *
 * Uses SheetJS's write(type: "array") path which returns a Uint8Array
 * that we wrap in a File with the canonical OOXML MIME type. Univer
 * opens this cleanly — no "file is corrupt" dialogs — because we
 * emit a full workbook with the minimum sheet + worksheet chain
 * Office requires.
 */
export async function createBlankXlsxFile(fileName: string): Promise<File> {
  // Dynamic import so the xlsx lib doesn't land in the initial
  // bundle unless a user actually hits this path.
  //
  // Sprint 39H audit note: `xlsx` (SheetJS) is pinned at npm's
  // latest published version 0.18.5, which carries two unpatched
  // high-severity advisories (prototype pollution GHSA-4r6h-8v6p-xvw6
  // and ReDoS GHSA-5pgg-2g8v-p4x9). SheetJS no longer publishes to
  // npm — fixed versions (0.20.x) are CDN-only at sheetjs.com. We
  // accept the residual risk for this client-side usage because:
  // (a) we feed only an empty sheet (no untrusted XLSX is parsed
  // through this path), and (b) the lib is dynamically imported and
  // only runs in the browser, not the server. Reassess if/when the
  // server-side ingest path also pulls xlsx, or if SheetJS resumes
  // npm publishing.
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([[]]); // empty sheet — aoa_to_sheet of [[]] is the recipe
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
  const buffer = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as Uint8Array;
  // TS's newer Uint8Array<ArrayBufferLike> can't be narrowed to
  // ArrayBuffer for File's BlobPart (SharedArrayBuffer is a possible
  // backing store, which Blob forbids). In practice xlsx returns a
  // standard ArrayBuffer-backed view, so a copy-on-construct via
  // Blob is safe and type-clean.
  return new File([new Blob([new Uint8Array(buffer).buffer])], fileName, { type: XLSX_MIME });
}

/**
 * Create a blank .pptx with a single title slide (no content).
 * Returns a File ready for apiUploadFile.
 *
 * pptxgenjs's writeFile vs. write: we use write({ outputType: "blob" })
 * which returns a Blob without triggering a browser download. Then
 * wrap in a File so apiUploadFile's FormData append gets a name.
 */
export async function createBlankPptxFile(fileName: string): Promise<File> {
  // Dynamic import — same reasoning as xlsx above.
  const mod = await import("pptxgenjs");
  // pptxgenjs's default export shape varies between ESM/CJS bundles;
  // both branches cover it.
  type PptxGenJsCtor = new () => {
    addSlide: () => unknown;
    write: (opts: { outputType: "blob" }) => Promise<Blob>;
  };
  const PptxGenJs = ((mod as { default?: unknown }).default ?? (mod as unknown)) as PptxGenJsCtor;
  const pres = new PptxGenJs();
  // One empty slide so the file opens cleanly in OnlyOffice / PPT
  // — an empty deck (no slides) is technically valid OOXML but
  // some viewers balk at it.
  pres.addSlide();
  const blob = await pres.write({ outputType: "blob" });
  return new File([blob], fileName, { type: PPTX_MIME });
}

/**
 * Given the set of file names already in the workspace, produce a
 * unique default name of the form "Untitled Presentation.pptx",
 * "Untitled Presentation 2.pptx", … — incremented until unused.
 * Keeps duplicate-creates from silently overwriting each other on
 * the sidebar's rendered list (server-side they're separate rows
 * by id regardless, but UI readability suffers otherwise).
 */
export function uniqueDefaultName(
  existing: ReadonlyArray<string>,
  base: string,
  ext: string
): string {
  const taken = new Set(existing);
  // Start at "Untitled Presentation.pptx" — no number until needed.
  let candidate = `${base}${ext}`;
  if (!taken.has(candidate)) return candidate;
  for (let i = 2; i < 10000; i++) {
    candidate = `${base} ${i}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
  // Absurd fallback; nobody will hit this but keeps the function
  // from returning undefined.
  return `${base} ${Date.now()}${ext}`;
}

/**
 * S4 (D19) — the default name a new Word document or simple.doc gets.
 *
 * Blank Office files have been numbered since Pass 19a ("Untitled
 * Presentation 2.pptx"), but the two formats created through the API
 * rather than uploaded were both given the literal string "Untitled",
 * so six new documents read as six identical sidebar rows and six
 * identical tabs. Same numbering as the Office blanks — one scheme,
 * not two — with the noun each format is known by.
 */
const DEFAULT_DOC_NAME = {
  docx: { base: "Untitled Document", ext: ".docx" },
  // No extension: a simple.doc is not a file, and its title renders as
  // the document's own H1.
  simpledoc: { base: "Untitled simpledoc", ext: "" },
} as const;

export function defaultDocumentName(
  existing: ReadonlyArray<string>,
  kind: "docx" | "simpledoc"
): string {
  const { base, ext } = DEFAULT_DOC_NAME[kind];
  return uniqueDefaultName(existing, base, ext);
}
