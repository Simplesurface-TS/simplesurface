/**
 * OnlyOffice DS preview helper — Sprint 16 Phase 1 §3.9.
 *
 * Converts skill-output XLSX files to PDF (canvas preview) and PNG
 * (thumbnail) via the OnlyOffice Document Server's `/converter`
 * endpoint. Used by Phase 3+ skills (Market Sizing, Competitor Matrix,
 * Forecast) when their writer adapter has produced an XLSX and the
 * canvas needs a renderable preview.
 *
 * Per Phase 1 plan §3.9 (Spike 2 v2 findings):
 *   - DS endpoint: `POST <ONLYOFFICE_URL>/converter`
 *   - JWT-signed via existing `signJwt` from onlyoffice-config.ts
 *   - Cache key: `<fileId>_v<version>_preview_pdf` / `_preview_png_<W>x<H>`
 *     (DS itself caches by key — same key returns the previous output)
 *   - Sync mode (`async: false`) for v3 staging — DS holds the connection
 *     until conversion completes. Spike 2 v2 risk #2 flagged async path
 *     for prod load (Sprint 19).
 *   - Source URL signed via existing `generateDownloadToken` so DS can
 *     fetch the file from /onlyoffice-download server-to-server.
 *
 * Phase 1 ships the helper + types. Phase 3+ skills are first consumers.
 */

import { generateDownloadToken, signJwt } from "../onlyoffice-config.js";

const CONVERT_TIMEOUT_MS = 30_000;

// Env vars are read at FUNCTION CALL time (not module load) so tests
// can set / unset them per-case. Production callers see no behavior
// difference — Cloud Run sets the vars before the API boots, so the
// first invocation reads them once anyway.
function readEnv() {
  return {
    onlyofficeUrl: process.env.ONLYOFFICE_URL ?? "",
    onlyofficeJwtSecret: process.env.ONLYOFFICE_JWT_SECRET ?? "",
    publicApiUrl: process.env.PUBLIC_API_URL ?? "",
  };
}

export interface ConvertXlsxToPdfArgs {
  fileId: string;
  version: number;
  workspaceId: string;
  fileName: string;
}

export interface ConvertXlsxToPngArgs extends ConvertXlsxToPdfArgs {
  /** Default 800. */
  width?: number;
  /** Default 600. */
  height?: number;
}

/**
 * Source formats the DS `/converter` endpoint knows how to read.
 * `convertToPdf` is the general entry point (doc-sharing rendition
 * pipeline); `convertXlsxToPdf`/`convertXlsxToPng` below stay hardcoded
 * to `"xlsx"` for their existing callers.
 */
export type ConvertibleSourceFormat = "docx" | "pptx" | "xlsx";

export interface ConvertToPdfArgs {
  fileId: string;
  version: number;
  workspaceId: string;
  fileName: string;
  sourceFormat: ConvertibleSourceFormat;
  /**
   * The owning `documents.id` row. Required here (unlike the XLSX
   * wrappers below) because it routes the DS source fetch at the
   * real, currently-registered download endpoint — see the note on
   * `documentId` in `ConvertToFormatArgs`.
   */
  documentId: string;
}

export interface ConvertResult {
  /** URL the canvas <img>/<embed> can fetch. Lives on DS's cache server. */
  url: string;
  /** ISO timestamp when DS produced (or returned from its cache) the file. */
  cachedAt: string;
}

interface ConverterRequest {
  async: false;
  filetype: string;
  outputtype: "pdf" | "png";
  key: string;
  url: string;
  title: string;
  thumbnail?: { width: number; height: number; aspect: 1; first: boolean };
  token?: string;
}

interface ConverterResponse {
  endConvert?: boolean;
  fileUrl?: string;
  percent?: number;
  fileType?: string;
  error?: number;
}

// ────────────────────────────────────────────────────────────────

/**
 * Convert an XLSX file to PDF for canvas-card preview rendering.
 * Returns the URL of the converted PDF on the Document Server's
 * cache. Subsequent calls with the same (fileId, version) return
 * the cached file (DS-side cache hit).
 *
 * Errors thrown:
 *   - `onlyoffice_url_not_configured` — ONLYOFFICE_URL env var unset
 *   - `onlyoffice_jwt_secret_missing` — ONLYOFFICE_JWT_SECRET unset
 *   - `public_api_url_not_configured` — PUBLIC_API_URL unset (DS needs
 *     this to reach back to Blitz for the source download)
 *   - `onlyoffice_convert_failed_<code>` — DS-side error code
 *   - `onlyoffice_convert_timeout` — request exceeded CONVERT_TIMEOUT_MS
 */
export async function convertXlsxToPdf(args: ConvertXlsxToPdfArgs): Promise<ConvertResult> {
  return convertToFormat({ ...args, filetype: "xlsx", outputtype: "pdf" });
}

/**
 * Convert an XLSX file to PNG (first sheet thumbnail). Used for
 * canvas-card thumbnails when an embedded PDF would be too heavy.
 */
export async function convertXlsxToPng(args: ConvertXlsxToPngArgs): Promise<ConvertResult> {
  return convertToFormat({
    ...args,
    filetype: "xlsx",
    outputtype: "png",
    width: args.width ?? 800,
    height: args.height ?? 600,
  });
}

/**
 * Convert a DOCX or PPTX file to PDF. Doc-sharing rendition pipeline
 * (`lib/onlyoffice/rendition.ts`) entry point — general form of
 * `convertXlsxToPdf` with the source filetype parameterised.
 */
export async function convertToPdf(args: ConvertToPdfArgs): Promise<ConvertResult> {
  return convertToFormat({ ...args, filetype: args.sourceFormat, outputtype: "pdf" });
}

// ────────────────────────────────────────────────────────────────

interface ConvertToFormatArgs {
  fileId: string;
  version: number;
  workspaceId: string;
  fileName: string;
  filetype: ConvertibleSourceFormat;
  outputtype: "pdf" | "png";
  width?: number;
  height?: number;
  /**
   * When set, the DS source fetch is routed at
   * `/workspaces/:workspaceId/documents/:documentId/onlyoffice-download`
   * — the only download route actually registered (routes/documents/
   * index.ts, keyed by the documents.id row since the routes/files
   * removal in Sprint 12.5h). When unset (the two XLSX wrappers'
   * existing behaviour, preserved as-is), the source URL falls back
   * to the legacy `/workspaces/:workspaceId/files/:fileId/...` shape.
   * That shape has no matching route today — those two callers have
   * no production traffic yet (see preview.ts's module doc), so this
   * PR leaves their behaviour untouched rather than silently
   * "fixing" a path with no live caller to prove the fix against.
   */
  documentId?: string;
}

async function convertToFormat(args: ConvertToFormatArgs): Promise<ConvertResult> {
  const { onlyofficeUrl, onlyofficeJwtSecret, publicApiUrl } = readEnv();
  if (!onlyofficeUrl) {
    throw new Error("onlyoffice_url_not_configured");
  }
  if (!onlyofficeJwtSecret) {
    throw new Error("onlyoffice_jwt_secret_missing");
  }
  if (!publicApiUrl) {
    throw new Error("public_api_url_not_configured");
  }

  const downloadToken = generateDownloadToken(args.workspaceId, args.fileId);
  const sourceUrl = args.documentId
    ? `${publicApiUrl}/workspaces/${args.workspaceId}/documents/${args.documentId}` +
      `/onlyoffice-download?token=${encodeURIComponent(downloadToken)}`
    : `${publicApiUrl}/workspaces/${args.workspaceId}/files/${args.fileId}` +
      `/onlyoffice-download?token=${encodeURIComponent(downloadToken)}`;

  const cacheKey = buildCacheKey(args);
  const payload: ConverterRequest = {
    async: false,
    filetype: args.filetype,
    outputtype: args.outputtype,
    key: cacheKey,
    url: sourceUrl,
    title: args.fileName,
    ...(args.outputtype === "png" && args.width && args.height
      ? {
          thumbnail: {
            width: args.width,
            height: args.height,
            aspect: 1 as const,
            first: true,
          },
        }
      : {}),
  };

  return postConverter(payload, onlyofficeJwtSecret, CONVERT_TIMEOUT_MS);
}

/**
 * Render every slide of a PowerPoint to PNG (the deck engine's rendered-slide review). `sourceUrl` must be one DS can
 * fetch server-to-server; `key` must be unique per file content, since DS caches its output by key. DS answers with a
 * zip of `image1.png` … `imageN.png`; the URL returned is that zip.
 */
export async function convertPptxToSlideImages(args: {
  sourceUrl: string;
  key: string;
  width: number;
  height: number;
  timeoutMs: number;
}): Promise<ConvertResult> {
  const { onlyofficeUrl, onlyofficeJwtSecret } = readEnv();
  if (!onlyofficeUrl) throw new Error("onlyoffice_url_not_configured");
  if (!onlyofficeJwtSecret) throw new Error("onlyoffice_jwt_secret_missing");
  const payload: ConverterRequest = {
    async: false,
    filetype: "pptx",
    outputtype: "png",
    key: args.key,
    url: args.sourceUrl,
    title: "deck.pptx",
    thumbnail: { width: args.width, height: args.height, aspect: 1, first: false },
  };
  return postConverter(payload, onlyofficeJwtSecret, args.timeoutMs);
}

/**
 * A Word file to PDF from a URL DS can fetch server-to-server (a simpledoc's download, lib/simpledoc-pdf.ts). `key` must
 * be unique per file content, since DS caches its output by key. The URL returned is the PDF on DS's cache.
 */
export async function convertDocxUrlToPdf(args: {
  sourceUrl: string;
  key: string;
  title: string;
  timeoutMs: number;
}): Promise<ConvertResult> {
  const { onlyofficeUrl, onlyofficeJwtSecret } = readEnv();
  if (!onlyofficeUrl) throw new Error("onlyoffice_url_not_configured");
  if (!onlyofficeJwtSecret) throw new Error("onlyoffice_jwt_secret_missing");
  return postConverter(
    {
      async: false,
      filetype: "docx",
      outputtype: "pdf",
      key: args.key,
      url: args.sourceUrl,
      title: args.title,
    },
    onlyofficeJwtSecret,
    args.timeoutMs
  );
}

async function postConverter(
  payload: ConverterRequest,
  onlyofficeJwtSecret: string,
  timeoutMs: number
): Promise<ConvertResult> {
  const { onlyofficeUrl } = readEnv();
  // Sign the payload with HS256 (DS verifies on receipt)
  payload.token = signJwt(payload as unknown as Record<string, unknown>, onlyofficeJwtSecret);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${onlyofficeUrl}/converter`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("onlyoffice_convert_timeout");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`onlyoffice_convert_http_${response.status}`);
  }

  const body = (await response.json()) as ConverterResponse;
  if (typeof body.error === "number" && body.error !== 0) {
    throw new Error(`onlyoffice_convert_failed_${body.error}`);
  }
  if (!body.endConvert || !body.fileUrl) {
    // DS may return percent without fileUrl while in async mode;
    // sync mode should always have fileUrl when endConvert=true.
    throw new Error("onlyoffice_convert_no_fileurl");
  }

  return {
    url: body.fileUrl,
    cachedAt: new Date().toISOString(),
  };
}

interface CacheKeyArgs {
  fileId: string;
  version: number;
  workspaceId: string;
  fileName: string;
  outputtype: "pdf" | "png";
  width?: number;
  height?: number;
}

function buildCacheKey(args: CacheKeyArgs): string {
  const base = `${args.fileId}_v${args.version}_preview_${args.outputtype}`;
  if (args.outputtype === "png" && args.width && args.height) {
    return `${base}_${args.width}x${args.height}`;
  }
  return base;
}

/**
 * Test-only — exposed for unit tests to verify the cache key shape
 * without reaching the network.
 */
export const _buildCacheKey = buildCacheKey;
