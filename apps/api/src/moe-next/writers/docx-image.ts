// Pictures in a Word file. One picture is a media part (word/media/imageN.png), a relationship to it, its extension in
// the content types, and an inline drawing sized to fit the page. The writer never reads storage: a picture stored by
// the app comes from the caller's `readImage` (types.ts); a `data:` picture is decoded here; anything else is left out
// with a line in its place.
import { probeImageDimensions, type ImageMimeType } from "../../lib/image-probe.js";
import { NS, esc } from "./docx-xml.js";
import type { ReportImage } from "./types.js";

/** The kinds of picture Word opens, with the extension each media part gets. */
export const IMAGE_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** One picture over this is left out (the app's own upload limit is 10 MB). */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** All pictures together stay under this, so the file stays under the writer's size limit. */
export const MAX_TOTAL_IMAGE_BYTES = 15 * 1024 * 1024;
/** Pictures read at the same time, and how long one read may take. */
const READ_AT_ONCE = 4;
const READ_TIMEOUT_MS = 10_000;

/** 1 px at 96 dpi in EMU. */
const EMU_PER_PX = 9525;
/** The text width of an A4 page with 2.54 cm margins (as docx-chart.ts), and a height that leaves room for a line. */
export const MAX_CX = 5731510;
export const MAX_CY = 6858000;

export const IMAGE_LEFT_OUT = "Image could not be included.";

/** A `data:image/…;base64,…` picture of a kind Word opens, else null. */
function decodeDataUri(src: string): ReportImage | null {
  const m = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src.trim());
  if (!m) return null;
  const mimeType = m[1]!.toLowerCase().replace("image/jpg", "image/jpeg");
  if (!IMAGE_EXT[mimeType]) return null;
  const bytes = new Uint8Array(Buffer.from(m[2]!.replace(/\s+/g, ""), "base64"));
  return bytes.length ? { bytes, mimeType } : null;
}

/** Width and height in pixels: the caller's when given, else read from the file's header, else null. */
export function pixelSize(img: ReportImage): { w: number; h: number } | null {
  if (img.widthPx && img.heightPx && img.widthPx > 0 && img.heightPx > 0) {
    return { w: img.widthPx, h: img.heightPx };
  }
  if (img.mimeType === "image/gif") {
    const b = img.bytes;
    if (b.length < 10 || String.fromCharCode(b[0]!, b[1]!, b[2]!) !== "GIF") return null;
    const w = b[6]! | (b[7]! << 8);
    const h = b[8]! | (b[9]! << 8);
    return w && h ? { w, h } : null;
  }
  const probed = probeImageDimensions(Buffer.from(img.bytes), img.mimeType as ImageMimeType);
  return probed ? { w: probed.widthPx, h: probed.heightPx } : null;
}

/**
 * The drawing's size in EMU: the picture's own size, made smaller (never larger) to fit the page; 4:3 when unknown.
 * `displayWidthPx` — the width it was given in the simpledoc: the drawing takes that width, its height in proportion.
 */
export function fitEmu(
  size: { w: number; h: number } | null,
  displayWidthPx?: number
): { cx: number; cy: number } {
  const shown = displayWidthPx && displayWidthPx > 0 ? displayWidthPx * EMU_PER_PX : null;
  if (!size) {
    const cx = Math.min(MAX_CX, shown ?? MAX_CX);
    return { cx: Math.round(cx), cy: Math.round((cx * 3) / 4) };
  }
  const cx = shown ?? size.w * EMU_PER_PX;
  const cy = shown ? (shown * size.h) / size.w : size.h * EMU_PER_PX;
  const scale = Math.min(1, MAX_CX / cx, MAX_CY / cy);
  return { cx: Math.max(1, Math.round(cx * scale)), cy: Math.max(1, Math.round(cy * scale)) };
}

/** The inline picture for a paragraph run. `rid` is the document relationship to the media part. */
export function imageDrawingXml(
  rid: string,
  docPrId: number,
  name: string,
  descr: string,
  { cx, cy }: { cx: number; cy: number }
): string {
  const pic = NS.pic;
  return (
    `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${docPrId}" name="${esc(name)}" descr="${esc(descr)}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="${NS.a}" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="${NS.a}"><a:graphicData uri="${pic}"><pic:pic xmlns:pic="${pic}">` +
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${esc(name)}" descr="${esc(descr)}"/><pic:cNvPicPr><a:picLocks noChangeAspect="1" noChangeArrowheads="1"/></pic:cNvPicPr></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
  );
}

/** Every distinct picture address in the report, in reading order. */
export function imageSrcsOf(node: {
  type: string;
  attrs?: Record<string, unknown>;
  content?: unknown[];
}): string[] {
  const out: string[] = [];
  const walk = (n: { type: string; attrs?: Record<string, unknown>; content?: unknown[] }) => {
    const src = n.type === "image" ? n.attrs?.src : null;
    if (typeof src === "string" && src.trim() && !out.includes(src)) out.push(src);
    for (const c of n.content ?? []) walk(c as typeof n);
  };
  walk(node);
  return out;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    t.unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(null);
      }
    );
  });
}

/**
 * Reads every picture once: `data:` ones here, the rest through `readImage` (a few at a time, each with a time limit).
 * A picture that cannot be read, is not a kind Word opens, is over MAX_IMAGE_BYTES, or would take all of them over
 * MAX_TOTAL_IMAGE_BYTES (counted in reading order) maps to null.
 */
export async function resolveImages(
  srcs: string[],
  readImage: ((src: string) => Promise<ReportImage | null>) | undefined
): Promise<Map<string, ReportImage | null>> {
  const read = new Map<string, ReportImage | null>();
  const queue = [...srcs];
  const worker = async () => {
    for (let src = queue.shift(); src !== undefined; src = queue.shift()) {
      const s = src;
      let img: ReportImage | null = null;
      if (/^data:/i.test(s.trim())) img = decodeDataUri(s);
      else if (readImage) img = await withTimeout(readImage(s), READ_TIMEOUT_MS);
      read.set(s, img);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_AT_ONCE, srcs.length) }, worker));

  const out = new Map<string, ReportImage | null>();
  let total = 0;
  for (const src of srcs) {
    const img = read.get(src) ?? null;
    const ok =
      !!img &&
      !!IMAGE_EXT[img.mimeType] &&
      img.bytes.length > 0 &&
      img.bytes.length <= MAX_IMAGE_BYTES &&
      total + img.bytes.length <= MAX_TOTAL_IMAGE_BYTES;
    if (ok) total += img!.bytes.length;
    out.set(src, ok ? img : null);
  }
  return out;
}
