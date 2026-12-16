// The contract every file writer implements (Wave 2: Moe makes files). A writer turns one checked answer, already
// laid out as report text, into the bytes of one file. Writers never call a model, never touch the database or
// storage, and never throw on bad input: they return { ok: false, reason } in words a user understands. A picture the
// app stores comes from the caller's `readImage`, which does the reading under the person's own access.
// simple.doc (#48) and PowerPoint (#52) are not made here; they go through the simple.doc store and the slide maker.

/** A format made by a writer in this folder. */
/** Excel is made by the file maker (apps/api/src/file-maker), not by a writer here. */
export type WrittenFormat = "docx";

/**
 * What every writer gets: the report text the "Create simple.doc" button builds (reportMarkdown) —
 * `# Title`, then the answer's prose with citation marks as links (`[[1]](https://…)`), lists, GFM tables, then
 * `## Sources` as a numbered list, and an optional dagger note. Parse it with `parseReport` (./parse.ts), never with
 * a second markdown library, so every format reads the same structure.
 */
export interface WriteInput {
  /** The file's title, already clean (no "…"). Also the document title inside the file where the format has one. */
  title: string;
  markdown: string;
  /**
   * The bytes of a picture in the report, by its address (an image node's `src`), or null when it cannot be read.
   * Callers read only the app's own stored pictures (lib/report-images.ts); `data:` pictures are decoded by the writer.
   * Absent: every picture that is not a `data:` one is left out with a line in its place.
   */
  readImage?: (src: string) => Promise<ReportImage | null>;
}

/** A picture's bytes as the caller read them. Width and height in pixels when known (else read from the bytes). */
export interface ReportImage {
  bytes: Uint8Array;
  /** image/png, image/jpeg, image/gif or image/webp; anything else is left out. */
  mimeType: string;
  widthPx?: number;
  heightPx?: number;
  /**
   * The width the picture is shown at in the simpledoc (CSS pixels, the image node's `width`), when someone resized
   * it there: the Word file draws it at that width (at 96 dpi), never wider than the page. Unset: its own size.
   */
  displayWidthPx?: number;
}

export type WriteResult =
  | {
      ok: true;
      bytes: Uint8Array;
      /** From fileNameFor(title, format): safe on every OS, with the right extension. */
      fileName: string;
      mimeType: string;
      /** One plain line when something was left out or changed, e.g. "The CSV holds the first of 3 tables." */
      note?: string;
      /**
       * Figures the report marks "(to check: …)" or "(no source)". The notes are left out of the file (they belong on
       * the report page); this count goes to the chat instead. Absent when there were none.
       */
      checkNotes?: number;
    }
  | { ok: false; reason: string };

export type FileWriter = (input: WriteInput) => Promise<WriteResult>;

/** A writer refuses (ok:false) rather than produce a file bigger than this. */
export const MAX_WRITE_BYTES = 20 * 1024 * 1024;

/** The Word writer's own type, and the workbook a Word chart embeds (docx-chart.ts). */
export const WRITTEN_MIME: Record<WrittenFormat | "xlsx", string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
