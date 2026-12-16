/**
 * Shrink a photo before it is attached to a Moe message (FX-2a follow-up, 22 Oct).
 *
 * The server takes 8 MB of images per request, and a phone photo is often 4–12 MB, so a photo is scaled down here:
 * any image whose long edge is over 2048 px, or whose file is over 2 MB, is redrawn at a long edge of at most
 * 2048 px. It leaves as a JPEG (quality 0.85), except an image with transparency, which stays a PNG. The file keeps
 * its name with the extension that matches what it now is. Anything smaller goes through untouched, and so does
 * an image the browser cannot decode (the caller's size check then says if it is still too big).
 */

/** The long edge no attached image goes over. */
export const SHRINK_MAX_EDGE = 2048;
/** A file over this size is re-encoded even when its long edge is within SHRINK_MAX_EDGE. */
export const SHRINK_ABOVE_BYTES = 2 * 1024 * 1024;
/** JPEG quality of a shrunk photo. */
export const SHRINK_JPEG_QUALITY = 0.85;

/** The part of a decoded image the shrinker uses (an `ImageBitmap` fits). */
export interface DecodedImage {
  width: number;
  height: number;
  close?: () => void;
}

/** The part of a 2D context the shrinker uses. */
export interface ShrinkContext {
  drawImage: (image: never, dx: number, dy: number, dw: number, dh: number) => void;
  getImageData: (sx: number, sy: number, sw: number, sh: number) => { data: ArrayLike<number> };
}

/** The part of a canvas the shrinker uses. */
export interface ShrinkCanvas {
  width: number;
  height: number;
  getContext: (kind: "2d") => ShrinkContext | null;
  toBlob: (done: (blob: Blob | null) => void, type: string, quality?: number) => void;
}

/** The browser calls, replaceable in a test. */
export interface ShrinkDeps {
  decode: (file: File) => Promise<DecodedImage>;
  createCanvas: (width: number, height: number) => ShrinkCanvas;
}

const browserDeps: ShrinkDeps = {
  decode: (file) => createImageBitmap(file, { imageOrientation: "from-image" }),
  createCanvas: (width, height) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas as unknown as ShrinkCanvas;
  },
};

/** True when any pixel is not fully opaque. */
function hasTransparency(ctx: ShrinkContext, width: number, height: number): boolean {
  const { data } = ctx.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 255) return true;
  }
  return false;
}

/** The file's name with the extension that matches its new type. */
function renamed(name: string, ext: "jpg" | "png"): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name || "image";
  return `${stem}.${ext}`;
}

/**
 * The image to attach: the file itself when it is small enough, else a shrunk copy. Never throws: a file that can
 * not be decoded or redrawn comes back as it was.
 */
/** A canvas image, shrunk the same way a photo pasted into the composer is. */
export async function shrinkCanvasImage(blob: Blob, deps: ShrinkDeps = browserDeps): Promise<File> {
  const type = blob.type.startsWith("image/") ? blob.type : "image/png";
  return shrinkImage(new File([blob], "canvas-image", { type }), deps);
}

export async function shrinkImage(file: File, deps: ShrinkDeps = browserDeps): Promise<File> {
  if (!file.type.startsWith("image/")) return file;
  let image: DecodedImage | null = null;
  try {
    image = await deps.decode(file);
    const longEdge = Math.max(image.width, image.height);
    if (longEdge <= SHRINK_MAX_EDGE && file.size <= SHRINK_ABOVE_BYTES) return file;
    if (!longEdge) return file;

    const scale = Math.min(1, SHRINK_MAX_EDGE / longEdge);
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = deps.createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(image as never, 0, 0, width, height);

    // Only a format that can carry transparency is checked for it.
    const mayHaveAlpha = file.type !== "image/jpeg";
    const keepPng = mayHaveAlpha && hasTransparency(ctx, width, height);
    const type = keepPng ? "image/png" : "image/jpeg";
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, type, keepPng ? undefined : SHRINK_JPEG_QUALITY)
    );
    if (!blob || blob.size === 0) return file;
    // A file that re-encodes larger and was not resized is no better off: send the original.
    if (scale === 1 && blob.size >= file.size) return file;
    return new File([blob], renamed(file.name, keepPng ? "png" : "jpg"), {
      type,
      lastModified: file.lastModified,
    });
  } catch {
    return file;
  } finally {
    try {
      image?.close?.();
    } catch {
      // best effort
    }
  }
}
