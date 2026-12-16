/**
 * The pictures in a report, for the Word writer (moe-next/writers/docx.ts `readImage`).
 *
 * A picture pasted or dropped into a report is uploaded to the workspace's images (routes/images) and the report
 * keeps its address, `${API_URL}/api/images/<imageId>`; the host differs by environment. This reads only those: the
 * image id is taken from the address's path, its `images` row is read under the person's own access (row-level
 * security: a picture of a workspace they cannot open is not found), and the bytes come from the file store. No
 * address is ever fetched over the network, so a picture from another site is left out (the writer puts a line in its
 * place).
 */
import { eq } from "drizzle-orm";
import type { SimpleDocJSON } from "@simplesurface/simpledoc";
import { images } from "../db/schema.js";
import type { Database } from "../db/index.js";
import { withRLS, type RlsContext } from "../db/with-rls.js";
import { getFile } from "./file-store.js";
import type { ReportImage } from "../moe-next/writers/index.js";
import { MAX_IMAGE_BYTES } from "../moe-next/writers/docx-image.js";

const IMAGE_PATH =
  /\/api\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

/** The image id in one of our picture addresses (absolute on any host, or a bare path), else null. */
export function imageIdFromSrc(src: string): string | null {
  let path: string;
  try {
    path = new URL(src.trim(), "http://local.invalid").pathname;
  } catch {
    return null;
  }
  const m = IMAGE_PATH.exec(path);
  return m ? m[1]!.toLowerCase() : null;
}

type ImageRow = Pick<
  typeof images.$inferSelect,
  "gcsPath" | "mimeType" | "sizeBytes" | "widthPx" | "heightPx"
>;

/** Reads pictures by address for one person; `loadRow` and `readBytes` are swapped in tests. */
export function imageReader(deps: {
  loadRow: (imageId: string) => Promise<ImageRow | null>;
  readBytes?: (storagePath: string) => Promise<Buffer | null>;
}): (src: string) => Promise<ReportImage | null> {
  const readBytes = deps.readBytes ?? ((path: string) => getFile(path));
  return async (src) => {
    const id = imageIdFromSrc(src);
    if (!id) return null;
    const row = await deps.loadRow(id);
    // Too big to include: not read at all.
    if (!row || row.sizeBytes > MAX_IMAGE_BYTES) return null;
    const bytes = await readBytes(row.gcsPath);
    if (!bytes) return null;
    return {
      bytes: new Uint8Array(bytes),
      mimeType: row.mimeType,
      widthPx: row.widthPx,
      heightPx: row.heightPx,
    };
  };
}

/** The reader for a person: their access decides which pictures are found. */
export function reportImageReader(
  db: Database,
  ctx: RlsContext
): (src: string) => Promise<ReportImage | null> {
  return imageReader({
    loadRow: (imageId) =>
      withRLS(db, ctx, async (tx) => {
        const [row] = await tx
          .select({
            gcsPath: images.gcsPath,
            mimeType: images.mimeType,
            sizeBytes: images.sizeBytes,
            widthPx: images.widthPx,
            heightPx: images.heightPx,
          })
          .from(images)
          .where(eq(images.id, imageId))
          .limit(1);
        return row ?? null;
      }),
  });
}

/**
 * The width each picture was given in the simpledoc (the image node's `width`, CSS pixels), by address. Markdown has
 * no place for it, so it travels beside the text: the Word file draws a resized picture at the width it was shown.
 * The first width an address has wins (the same picture twice is rare, and drawn the same).
 */
export function imageWidthsOf(doc: SimpleDocJSON): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (n: { type?: string; attrs?: Record<string, unknown>; content?: unknown[] }) => {
    if (n.type === "image" && typeof n.attrs?.src === "string" && !out.has(n.attrs.src)) {
      const w = Number(n.attrs.width);
      if (Number.isFinite(w) && w > 0) out.set(n.attrs.src, Math.round(w));
    }
    for (const c of n.content ?? []) walk(c as typeof n);
  };
  walk(doc as unknown as Parameters<typeof walk>[0]);
  return out;
}

/** A picture reader that adds the width the picture was shown at. */
export function withDisplayWidths(
  read: (src: string) => Promise<ReportImage | null>,
  widths: ReadonlyMap<string, number>
): (src: string) => Promise<ReportImage | null> {
  return async (src) => {
    const img = await read(src);
    const w = widths.get(src);
    return img && w ? { ...img, displayWidthPx: w } : img;
  };
}
