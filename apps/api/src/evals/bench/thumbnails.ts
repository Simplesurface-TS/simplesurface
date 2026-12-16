// Slide thumbnails of a slides job's file (the Moe bench's job panel; shared bench-docs.ts BenchJobThumbnailsResponse).
//
// The deck is drawn by the renderer the reader opens it in, the OnlyOffice Document Server (lib/deck-render.ts), at a
// small size, and the pictures are cached beside the file (`<storagePath>.thumbs/<n>.png` with an `index.json` that
// names the file version it was drawn from), so a job is rendered once per version of its file.
//
// Load: the bench never competes with the analysts' slide reviews. It renders through renderSlidesIfIdle (one bench
// render per process, only on an idle slot, a short wait, then "busy"); one render per job at a time (single flight);
// a deck over THUMBNAIL_MAX_SLIDES is not drawn.
//
// Two sizes, one function (jobRenders): `thumb` (320x180, the job panel; `<storagePath>.thumbs/`) and `score` (1600x900,
// the size the design check reviews at and scorers grade at; `<storagePath>.renders/1600x900/`, noted on the job as
// `detail.benchRenders`). Both are drawn from the job's final file, never from the job runner.
//
// Retention: the cache is noted on the job (`detail.benchThumbs`, `detail.benchRenders`), and it goes with the file (the hard-delete sweep),
// with the chat (the retention sweep's chat purge) and after the turn record's 90 days (the retention sweep).
// Where there is no renderer (local dev) the answer is "preview unavailable", never an error.
import { and, eq, sql } from "drizzle-orm";
import { unzipSync } from "fflate";
import {
  THUMBNAIL_HEIGHT,
  THUMBNAIL_MAX_SLIDES,
  THUMBNAIL_WIDTH,
  RENDER_SCORE_HEIGHT,
  RENDER_SCORE_WIDTH,
  type BenchJobThumbnailsResponse,
  type ThumbnailUnavailable,
} from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { documents, fileJobs } from "../../db/schema.js";
import { RenderBusyError, type SlideImage } from "../../lib/deck-render.js";

export type ThumbnailDeps = {
  /** The renderer is configured on this server. */
  canRender: () => boolean;
  /** Draws every slide; throws RenderBusyError when no slot is idle in time. */
  render: (
    workspaceId: string,
    pptx: Buffer,
    size: { width: number; height: number }
  ) => Promise<SlideImage[]>;
  getFile: (path: string) => Promise<Buffer | null>;
  putFile: (path: string, bytes: Buffer, mime: string) => Promise<void>;
  /** Removes a cache folder (a stale version's pictures). */
  deletePrefix: (prefix: string) => Promise<void>;
  /** Most slides drawn per job (default THUMBNAIL_MAX_SLIDES, or BENCH_THUMBNAIL_MAX_SLIDES). */
  maxSlides?: number;
};

const MESSAGES: Record<ThumbnailUnavailable, string> = {
  not_pptx: "Preview unavailable: only slides are previewed.",
  no_file: "Preview unavailable: the job has not produced a file.",
  no_renderer: "Preview unavailable: there is no slide renderer on this server.",
  render_failed: "Preview unavailable: the slide renderer failed.",
  busy: "Preview unavailable: the slide renderer is busy. Try again in a moment.",
  too_many_slides: "Preview unavailable: the deck has more slides than the bench draws.",
  deleted: "Preview unavailable: the file was deleted.",
};

/** The two sizes a job's file is drawn at. */
export type RenderSize = "thumb" | "score";
const SIZES: Record<RenderSize, { width: number; height: number }> = {
  thumb: { width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT },
  score: { width: RENDER_SCORE_WIDTH, height: RENDER_SCORE_HEIGHT },
};
/** The key of the job's note of each cache (read by the retention sweep). */
const NOTE_KEY: Record<RenderSize, "benchThumbs" | "benchRenders"> = {
  thumb: "benchThumbs",
  score: "benchRenders",
};

/** What the cache was drawn from: a different file version, size or edit time is a stale cache. */
type Stamp = { version: number; sizeBytes: number; updatedAt: string };
type CacheIndex = Stamp & { count: number; width: number; height: number };

/** The thumbnail cache folder beside a file (with its trailing slash, as a prefix). */
export const thumbsDir = (storagePath: string) => `${storagePath}.thumbs/`;
/** The score-size cache folder beside a file (with its trailing slash, as a prefix). */
const rendersDir = (storagePath: string) =>
  `${storagePath}.renders/${RENDER_SCORE_WIDTH}x${RENDER_SCORE_HEIGHT}/`;
const dirFor = (size: RenderSize, storagePath: string) =>
  size === "thumb" ? thumbsDir(storagePath) : rendersDir(storagePath);
const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;

/** The job's note of its cache, read by the retention sweep. */
export type BenchThumbsNote = { dir: string; at: string };

export const maxThumbnailSlides = (env: Record<string, string | undefined> = process.env) =>
  Math.max(1, Number(env.BENCH_THUMBNAIL_MAX_SLIDES) || THUMBNAIL_MAX_SLIDES);

/** Slides in a pptx, counted from its parts (ppt/slides/slideN.xml); null when it cannot be read. */
export function slideCount(pptx: Buffer): number | null {
  try {
    const names = Object.keys(
      unzipSync(new Uint8Array(pptx), {
        filter: (f) => /^ppt\/slides\/slide\d+\.xml$/.test(f.name),
      })
    );
    return names.length;
  } catch {
    return null;
  }
}

/** A job's pictures at one size, or why there are none. */
export type JobRenders = {
  jobId: string;
  documentId: string | null;
  fileName: string | null;
  layoutPreview: boolean;
  cached: boolean;
  width: number;
  height: number;
  available: boolean;
  reason?: ThumbnailUnavailable;
  message?: string;
  /** The file version the pictures are drawn from (when there is a file). */
  stamp: Stamp | null;
  /** Slide 1 first. Empty when unavailable. */
  pngs: Buffer[];
};

/** One render per job and size at a time: a second request while the first draws waits for its answer. */
const inFlight = new Map<string, Promise<JobRenders | null>>();

type Log = { warn(obj: Record<string, unknown>, msg: string): void };

/** Null when there is no such job (an offer, or no row). */
export function jobRenders(
  db: Database,
  jobId: string,
  deps: ThumbnailDeps,
  size: RenderSize,
  log?: Log
): Promise<JobRenders | null> {
  const key = `${size}:${jobId}`;
  const running = inFlight.get(key);
  if (running) return running;
  const p = rendersOnce(db, jobId, deps, size, log).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/** Null when there is no such job (an offer, or no row). The job panel's answer: data URLs at 320x180. */
export async function jobThumbnails(
  db: Database,
  jobId: string,
  deps: ThumbnailDeps,
  log?: Log
): Promise<BenchJobThumbnailsResponse | null> {
  const r = await jobRenders(db, jobId, deps, "thumb", log);
  if (!r) return null;
  return {
    jobId,
    documentId: r.documentId,
    fileName: r.fileName,
    cached: r.cached,
    width: THUMBNAIL_WIDTH,
    height: THUMBNAIL_HEIGHT,
    slides: r.pngs.map((p, i) => ({ n: i + 1, png: dataUrl(p) })),
    layoutPreview: r.layoutPreview,
    available: r.available,
    ...(r.reason ? { reason: r.reason, message: r.message } : {}),
  };
}

async function rendersOnce(
  db: Database,
  jobId: string,
  deps: ThumbnailDeps,
  size: RenderSize,
  log?: Log
): Promise<JobRenders | null> {
  const { width, height } = SIZES[size];
  const [job] = await db
    .select({
      kind: fileJobs.kind,
      format: fileJobs.format,
      status: fileJobs.status,
      workspaceId: fileJobs.workspaceId,
      resultDocumentId: fileJobs.resultDocumentId,
      detail: fileJobs.detail,
    })
    .from(fileJobs)
    .where(eq(fileJobs.id, jobId))
    .limit(1);
  if (!job || job.kind !== "job") return null;
  const layoutPreview = !!(job.detail as { previewPath?: unknown } | null)?.previewPath;
  const base = {
    jobId,
    documentId: job.resultDocumentId,
    fileName: null as string | null,
    layoutPreview,
    cached: false,
    width,
    height,
    stamp: null as Stamp | null,
    pngs: [] as Buffer[],
  };
  const none = (
    reason: ThumbnailUnavailable,
    fileName: string | null = null,
    stamp: Stamp | null = null
  ): JobRenders => ({
    ...base,
    fileName,
    stamp,
    available: false,
    reason,
    message: MESSAGES[reason],
  });
  if (job.format !== "pptx") return none("not_pptx");
  if (job.status !== "done" || !job.resultDocumentId) return none("no_file");
  // The job's own file, in its own workspace.
  const [doc] = await db
    .select({
      storagePath: documents.storagePath,
      title: documents.title,
      version: documents.version,
      sizeBytes: documents.sizeBytes,
      updatedAt: documents.updatedAt,
      deletedAt: documents.deletedAt,
    })
    .from(documents)
    .where(and(eq(documents.id, job.resultDocumentId), eq(documents.workspaceId, job.workspaceId)))
    .limit(1);
  if (!doc) return none("no_file");
  // A deleted deck is neither drawn nor served from the cache.
  if (doc.deletedAt) return none("deleted", doc.title);
  if (!doc.storagePath) return none("no_file", doc.title);
  const dir = dirFor(size, doc.storagePath);
  const stamp: Stamp = {
    version: doc.version,
    sizeBytes: doc.sizeBytes,
    updatedAt: doc.updatedAt.toISOString(),
  };

  // The cache beside the file, when it was drawn from this version of it.
  const index = await deps.getFile(`${dir}index.json`).catch(() => null);
  let stale = false;
  if (index) {
    try {
      const idx = JSON.parse(index.toString("utf8")) as CacheIndex;
      const same =
        idx.width === width &&
        idx.height === height &&
        idx.version === stamp.version &&
        idx.sizeBytes === stamp.sizeBytes &&
        idx.updatedAt === stamp.updatedAt &&
        idx.count > 0;
      stale = !same;
      if (same) {
        const pngs = await Promise.all(
          Array.from({ length: idx.count }, (_, i) => deps.getFile(`${dir}${i + 1}.png`))
        );
        if (pngs.every((p) => p))
          return {
            ...base,
            fileName: doc.title,
            stamp,
            available: true,
            cached: true,
            pngs: pngs as Buffer[],
          };
        stale = true;
      }
    } catch {
      stale = true;
    }
  }

  if (!deps.canRender()) return none("no_renderer", doc.title, stamp);
  const bytes = await deps.getFile(doc.storagePath);
  if (!bytes) return none("no_file", doc.title, stamp);
  const count = slideCount(bytes);
  if (count !== null && count > (deps.maxSlides ?? maxThumbnailSlides()))
    return none("too_many_slides", doc.title, stamp);
  let slides: SlideImage[];
  try {
    slides = await deps.render(job.workspaceId, bytes, { width, height });
  } catch (err) {
    if (err instanceof RenderBusyError) return none("busy", doc.title, stamp);
    log?.warn({ err, jobId, size }, "moe.bench.thumbnails: render failed");
    return none("render_failed", doc.title, stamp);
  }
  // Numbered 1..n in slide order, whatever the renderer called them.
  const ordered = slides.map((s, i) => ({ n: i + 1, png: s.png }));
  try {
    // A stale version's pictures go first, so a shorter deck leaves none behind.
    if (stale) await deps.deletePrefix(dir);
    await Promise.all(ordered.map((s) => deps.putFile(`${dir}${s.n}.png`, s.png, "image/png")));
    const idx: CacheIndex = { ...stamp, count: ordered.length, width, height };
    await deps.putFile(`${dir}index.json`, Buffer.from(JSON.stringify(idx)), "application/json");
    // The note the retention sweep reads to find the cache.
    const note: BenchThumbsNote = { dir, at: new Date().toISOString() };
    await db
      .update(fileJobs)
      .set({
        detail: sql`coalesce(${fileJobs.detail}, '{}'::jsonb) || jsonb_build_object(${sql.raw(`'${NOTE_KEY[size]}'`)}, ${JSON.stringify(note)}::jsonb)`,
      })
      .where(eq(fileJobs.id, jobId));
  } catch (err) {
    // Served anyway; the next ask renders again.
    log?.warn({ err, jobId, size }, "moe.bench.thumbnails: cache not written");
  }
  return {
    ...base,
    fileName: doc.title,
    stamp,
    available: true,
    pngs: ordered.map((s) => s.png),
  };
}
