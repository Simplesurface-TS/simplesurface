/**
 * Image dimension probing from magic bytes.
 *
 * Sprint 37A — the image-as-canvas-primitive path needs to know
 * width/height at upload time so the canvas block can size itself
 * before the bytes load. The full options were:
 *
 *   1. `sharp` — adds a native-binary dep (~30MB across linux/arm)
 *      and we're not using it for anything else yet. Overkill for
 *      "read 4 bytes from the header."
 *   2. `image-size` — a pure-JS package; would work, but adds a
 *      dep + lockfile churn for a problem the standard library
 *      can solve in ~50 lines.
 *   3. Magic-byte parsing — handle the three MIME types we accept
 *      (PNG / JPEG / WebP) with a hand-rolled reader. This file.
 *
 * We picked option 3. The parsers below cover the format-specific
 * dimension fields:
 *
 *   - PNG: 16-byte fixed-offset IHDR chunk. width @ byte 16,
 *     height @ byte 20, both 4-byte big-endian unsigned ints.
 *   - JPEG: SOF0/SOF2 marker scan. Walk segments from byte 2
 *     (skipping the SOI), find the first `0xFFC?` start-of-frame,
 *     read height@5 / width@7 (each 2-byte big-endian).
 *   - WebP: VP8 / VP8L / VP8X variant per WebP spec.
 *
 * Returns null if parsing fails — the upload route then rejects
 * with 400 rather than store an unrenderable row. We never return
 * a partially-trusted dimension value.
 */

export type ImageMimeType = "image/png" | "image/jpeg" | "image/webp";

export interface ProbedDimensions {
  widthPx: number;
  heightPx: number;
}

/**
 * Probe width/height from a buffer assumed to match `mime`. Returns
 * null on any structural failure (truncation, missing markers,
 * unrecognised variant). Caller maps null → 400.
 */
export function probeImageDimensions(buffer: Buffer, mime: ImageMimeType): ProbedDimensions | null {
  switch (mime) {
    case "image/png":
      return probePng(buffer);
    case "image/jpeg":
      return probeJpeg(buffer);
    case "image/webp":
      return probeWebp(buffer);
    default:
      return null;
  }
}

/* ── PNG ─────────────────────────────────────────────────────────── */

// PNG layout: 8-byte signature (89 50 4E 47 0D 0A 1A 0A) + IHDR
// chunk. IHDR is always the first chunk. width starts at byte 16,
// height at byte 20.
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function probePng(buf: Buffer): ProbedDimensions | null {
  if (buf.length < 24) return null;
  if (buf.compare(PNG_SIG, 0, 8, 0, 8) !== 0) return null;
  const widthPx = buf.readUInt32BE(16);
  const heightPx = buf.readUInt32BE(20);
  if (!widthPx || !heightPx) return null;
  return { widthPx, heightPx };
}

/* ── JPEG ────────────────────────────────────────────────────────── */

// JPEG: 0xFFD8 SOI, then a series of marker segments. Start-of-Frame
// markers carry width/height. We accept any SOF marker in the
// 0xFFC0-0xFFCF range EXCEPT 0xFFC4 (DHT), 0xFFC8 (reserved),
// 0xFFCC (DAC) — those aren't SOF.
const JPEG_NON_SOF = new Set([0xc4, 0xc8, 0xcc]);

function probeJpeg(buf: Buffer): ProbedDimensions | null {
  if (buf.length < 4) return null;
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;

  let offset = 2;
  while (offset < buf.length - 1) {
    // Each segment starts with 0xFF then a marker byte. Some encoders
    // emit padding 0xFF bytes between segments — skip them.
    if (buf[offset] !== 0xff) return null;
    let marker = buf[offset + 1];
    while (marker === 0xff && offset + 2 < buf.length) {
      offset += 1;
      marker = buf[offset + 1];
    }
    offset += 2;

    // Standalone markers (no length): SOI/EOI/RSTn/TEM. We've
    // skipped SOI already; the rest can't appear before SOF in
    // a well-formed JPEG, so treat them as parse failure.
    if (marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) return null;

    if (offset + 2 > buf.length) return null;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2) return null;

    // SOF? Read dimensions.
    if (marker >= 0xc0 && marker <= 0xcf && !JPEG_NON_SOF.has(marker)) {
      // SOF segment payload: precision(1) + height(2) + width(2) + …
      if (offset + 7 > buf.length) return null;
      const heightPx = buf.readUInt16BE(offset + 3);
      const widthPx = buf.readUInt16BE(offset + 5);
      if (!widthPx || !heightPx) return null;
      return { widthPx, heightPx };
    }

    offset += segLen;
  }
  return null;
}

/* ── WebP ────────────────────────────────────────────────────────── */

// WebP container: "RIFF" (4) + filesize (4) + "WEBP" (4) + chunk.
// Three sub-formats:
//   - VP8  (lossy):     dim @ chunk-payload byte 6 / 8 (16-bit LE,
//                       low 14 bits)
//   - VP8L (lossless):  dim @ chunk-payload byte 1..4 packed
//                       (14-bit-1 each, low-to-high bit)
//   - VP8X (extended):  dim @ chunk-payload byte 4..9 (24-bit LE
//                       width-1 / height-1)
function probeWebp(buf: Buffer): ProbedDimensions | null {
  if (buf.length < 30) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF") return null;
  if (buf.toString("ascii", 8, 12) !== "WEBP") return null;

  const chunkType = buf.toString("ascii", 12, 16);

  if (chunkType === "VP8 ") {
    // Lossy. Frame tag starts at byte 20; dimensions @ 26-29.
    if (buf.length < 30) return null;
    const widthPx = buf.readUInt16LE(26) & 0x3fff;
    const heightPx = buf.readUInt16LE(28) & 0x3fff;
    if (!widthPx || !heightPx) return null;
    return { widthPx, heightPx };
  }
  if (chunkType === "VP8L") {
    // Lossless. Signature @ 20 (0x2f). Dim packed across bytes 21-24:
    //   bits 0-13:  width - 1
    //   bits 14-27: height - 1
    if (buf.length < 25) return null;
    if (buf[20] !== 0x2f) return null;
    const b0 = buf[21];
    const b1 = buf[22];
    const b2 = buf[23];
    const b3 = buf[24];
    const widthPx = 1 + (((b1 & 0x3f) << 8) | b0);
    const heightPx = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    if (!widthPx || !heightPx) return null;
    return { widthPx, heightPx };
  }
  if (chunkType === "VP8X") {
    // Extended. Width-1 / height-1 stored as 24-bit LE @ bytes 24-29.
    if (buf.length < 30) return null;
    const widthMinus1 = buf[24] | (buf[25] << 8) | (buf[26] << 16);
    const heightMinus1 = buf[27] | (buf[28] << 8) | (buf[29] << 16);
    const widthPx = widthMinus1 + 1;
    const heightPx = heightMinus1 + 1;
    if (!widthPx || !heightPx) return null;
    return { widthPx, heightPx };
  }
  return null;
}
