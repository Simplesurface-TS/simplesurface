/**
 * The Moe bench's Document tab: what the API keeps about the report a filing changed, the deck a slides job made, and
 * the document each eval arm wrote. One contract for the API (moe-bench.ts, file.ts, moe-content/evals.ts) and the web
 * bench (document pane, filing before/after, job preview, draft vs live document).
 *
 * A "part" is a simple.doc section, named by its stable `sid` (the heading's id; DocMap.sections[].sid). The blocks a
 * filing added also carry the filing's id (`moeFiling`), which the editor already marks.
 */

// ---------------------------------------------------------------------------
// Filing → parts, and the parts before and after (on the filing record)
// ---------------------------------------------------------------------------

/**
 * The label of the filing record's row that names the parts it touched (kind `report`, written after `filing.result`
 * on a filing that wrote something). Its `output.parts` is a FilingParts; its `output.toolResult` (a body: absent from
 * the polled reads, served whole by the one-row read and by GET /admin/moe/bench/filings/:filingId) is a
 * FilingSnapshot.
 */
export const FILING_PARTS_LABEL = "filing.parts";

export type FilingPartChange = "added" | "changed" | "removed";

/** Which parts one filing added, changed or removed, by sid, in document order. */
export type FilingParts = {
  documentId: string;
  added: string[];
  changed: string[];
  removed: string[];
  /** Top-level blocks in the report after the filing that carry its id (`moeFiling`): "Filed in Turn 5 · 4 blocks". */
  blocks: number;
};

/** One part as it stood before the filing and after it, as Markdown (null where it did not exist). */
export type FilingPartSnapshot = {
  sid: string;
  /** "3", "3.1"; from the after side, else the before side. */
  number: string;
  title: string;
  change: FilingPartChange;
  /** The part's heading and own body before the filing (cut to fit, head and tail kept, with a marker). */
  before: string | null;
  after: string | null;
};

/** The affected parts only, before and after. */
export type FilingSnapshot = {
  documentId: string;
  parts: FilingPartSnapshot[];
  /** Characters cut from the parts' texts to fit the record (absent when nothing was cut). */
  cutChars?: number;
};

/**
 * Most bytes the snapshot may take as stored JSON (UTF-8, after escaping), before and after together: under the trace
 * row's 208 KB cap with room for the part ids, so a large filing (Devanagari, CJK, heavy escaping) still keeps its row.
 * The texts are cut to fit, each part's head and tail kept.
 */
export const FILING_SNAPSHOT_MAX_BYTES = 180 * 1024;

/**
 * GET /admin/moe/bench/filings/:filingId — the parts a filing touched, before and after. 404 when the filing has no
 * record, or its record has no parts row (nothing was written, or it was filed before this existed). On the
 * live-named service only bench chats are served.
 */
export type BenchFilingDocResponse = {
  filingId: string;
  /** The chat (moe_runs.id). */
  chatId: string;
  /** The filing record's roundId (to read its rows through /runs/:runId/steps?roundId=). */
  recordId: string;
  /** The turn whose put_in_report made the filing, when one did. */
  forRoundId: string | null;
  parts: FilingParts;
  snapshot: FilingSnapshot;
};

// ---------------------------------------------------------------------------
// Slide thumbnails of a job's file
// ---------------------------------------------------------------------------

/** Why a job has no thumbnails. */
export const THUMBNAIL_UNAVAILABLE = [
  /** Not a slides job (only pptx is drawn). */
  "not_pptx",
  /** The job has not finished with a file (running, failed or stopped). */
  "no_file",
  /** No renderer on this server: the OnlyOffice Document Server is not configured (ONLYOFFICE_URL / PUBLIC_API_URL). */
  "no_renderer",
  /** The renderer was asked and failed. */
  "render_failed",
  /** The renderer is busy with the analysts' own slide reviews (the bench never queues ahead of them): try again. */
  "busy",
  /** The deck has more slides than the bench draws (THUMBNAIL_MAX_SLIDES); the laid-out preview still shows it. */
  "too_many_slides",
  /** The file was deleted. */
  "deleted",
] as const;
export type ThumbnailUnavailable = (typeof THUMBNAIL_UNAVAILABLE)[number];

/** Decks with more slides than this are not drawn for the bench (the render holds the shared renderer that long). */
export const THUMBNAIL_MAX_SLIDES = 60;

/** Thumbnail size in pixels (16:9). */
export const THUMBNAIL_WIDTH = 320;
export const THUMBNAIL_HEIGHT = 180;

/**
 * GET /admin/moe/bench/jobs/:jobId/thumbnails — one small PNG per slide of a pptx job's output file, in slide order,
 * drawn by the same renderer the reader opens the deck in and cached beside the file. `available: false` says why
 * there are none ("Preview unavailable"); it is a 200, not an error.
 */
export type BenchJobThumbnailsResponse = {
  jobId: string;
  /** The file the job produced (documents.id), when it produced one. */
  documentId: string | null;
  fileName: string | null;
  available: boolean;
  reason?: ThumbnailUnavailable;
  /** A plain line for the panel when unavailable ("Preview unavailable: no slide renderer on this server."). */
  message?: string;
  /** Served from the cache beside the file (no render this time). */
  cached: boolean;
  width: number;
  height: number;
  /** `n` is the slide's number (1-based); `png` a `data:image/png;base64,…` URL. */
  slides: { n: number; png: string }[];
  /**
   * The job also has the slide maker's laid-out pages (GET /moe/files/jobs/:jobId/preview, drawn by the web's
   * design/render.tsx): a preview that needs no renderer.
   */
  layoutPreview: boolean;
};

// ---------------------------------------------------------------------------
// Score-size renders of a job's file (Phase 0, slice C)
// ---------------------------------------------------------------------------

/** The size the design check reviews at, and the size scorers grade at (16:9). */
export const RENDER_SCORE_WIDTH = 1600;
export const RENDER_SCORE_HEIGHT = 900;

/**
 * GET /admin/moe/bench/jobs/:jobId/renders — the stamp and the count of a job's score-size renders, with no image
 * bodies (GET .../renders/:n.png serves one). Drawn on the way when missing, on an idle renderer slot only. Like the
 * thumbnails, `available: false` says why there are none and is a 200; a busy renderer is a 503 with a retry hint.
 */
export type BenchJobRendersResponse = {
  jobId: string;
  documentId: string | null;
  fileName: string | null;
  available: boolean;
  reason?: ThumbnailUnavailable;
  message?: string;
  /** Served from the cache beside the file (no render this time). */
  cached: boolean;
  width: number;
  height: number;
  /** Pictures kept; they are numbered 1..count. */
  count: number;
  /** The file version the pictures were drawn from. */
  version: number | null;
  sizeBytes: number | null;
  updatedAt: string | null;
};

/** The body of a 503 from the renders routes: the renderer is busy; ask again. */
export type BenchRendersBusyResponse = {
  error: "renderer_busy";
  message: string;
  retryAfterSeconds: number;
};

/** One deck in GET /admin/moe/bench/batches/:batchId/renders.zip (`manifest.json`). */
export type BenchRendersManifestEntry = {
  /** The folder in the zip holding `<n>.png`: the case id (suffixed with the job id when a case made two decks). */
  dir: string;
  caseId: string;
  jobId: string;
  documentId: string;
  /** The version of the file the pictures were drawn from. */
  documentVersion: number;
  slideCount: number;
  /** When the batch last graded this case (ISO). */
  gradedAt: string;
};

/** A deck of the batch that has no pictures in the zip, and why. */
export type BenchRendersManifestMissing = {
  caseId: string;
  jobId: string;
  reason: ThumbnailUnavailable;
};

export type BenchRendersManifest = {
  batchId: string;
  setId: string;
  setVersion: number;
  width: number;
  height: number;
  decks: BenchRendersManifestEntry[];
  missing: BenchRendersManifestMissing[];
};

// ---------------------------------------------------------------------------
// Eval arms keep their documents
// ---------------------------------------------------------------------------

/**
 * The document one eval arm's turn wrote (EvalResultRow.document): the parts its filings touched, as they stood after
 * them, read from the turn's filing records when it was graded. Null when the turn filed nothing (or wrote no record).
 * A turn that filed into two reports keeps the last one's parts only. Kept as long as the turn record (90 days), then
 * removed from the row (the field is absent again).
 */
export type EvalArmDocument = {
  documentId: string;
  /** The filings of the turn, oldest first. */
  filingIds: string[];
  /** The affected parts after the turn, in document order; a removed part has `markdown: null`. */
  parts: {
    sid: string;
    number: string;
    title: string;
    change: FilingPartChange;
    markdown: string | null;
  }[];
  cutChars?: number;
};

/** Most characters of part text one eval result row keeps. */
export const EVAL_DOCUMENT_MAX_CHARS = 24_000;
