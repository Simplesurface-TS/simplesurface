/**
 * Sprint 37A — image-probe magic-byte parser tests.
 *
 * Pins the parser's output for the three formats we accept on the
 * canvas-image upload route (PNG / JPEG / WebP). Crafted-bytes
 * fixtures so the test stays hermetic; no PNG/JPEG fixture files
 * to ship.
 *
 * These three parsers are the load-bearing dimension source for
 * the upload route — if they ever drift, image blocks will spawn
 * with wrong sizes and the canvas footprint will be off.
 */
import { describe, expect, it } from "vitest";
import { probeImageDimensions } from "../image-probe.js";

/* ── PNG fixture builder ─────────────────────────────────────── */

function buildPng(widthPx: number, heightPx: number): Buffer {
  // Minimal PNG: 8-byte signature + IHDR chunk we read from. The
  // rest of the chunks (IDAT, IEND) aren't read by the prober and
  // are omitted to keep the fixture tiny.
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // IHDR: length(4) + type(4) + payload(13) + crc(4). The prober
  // reads bytes 16-23 (width / height) so we only need to fill
  // those correctly; CRC + chunk-type can be zero-filled.
  const ihdr = Buffer.alloc(25); // 4 + 4 + 13 + 4
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4, "ascii");
  ihdr.writeUInt32BE(widthPx, 8);
  ihdr.writeUInt32BE(heightPx, 12);
  return Buffer.concat([sig, ihdr]);
}

/* ── JPEG fixture builder ────────────────────────────────────── */

function buildJpeg(widthPx: number, heightPx: number): Buffer {
  // SOI(2) + SOF0 marker(2) + segment length(2) + precision(1) +
  // height(2) + width(2) + components(1) + EOI(2). The prober
  // walks segments looking for SOF; we put SOF0 first so the walk
  // hits it immediately.
  const buf = Buffer.alloc(2 + 2 + 8 + 2);
  let off = 0;
  // SOI
  buf[off++] = 0xff;
  buf[off++] = 0xd8;
  // SOF0 marker
  buf[off++] = 0xff;
  buf[off++] = 0xc0;
  // Segment length (8 bytes incl. self): precision + height + width + components
  buf.writeUInt16BE(8, off);
  off += 2;
  buf[off++] = 8; // precision
  buf.writeUInt16BE(heightPx, off);
  off += 2;
  buf.writeUInt16BE(widthPx, off);
  off += 2;
  buf[off++] = 3; // components
  // EOI
  buf[off++] = 0xff;
  buf[off++] = 0xd9;
  return buf;
}

/* ── WebP fixture builders ───────────────────────────────────── */

function buildWebpVp8(widthPx: number, heightPx: number): Buffer {
  // RIFF + size + WEBP + VP8 chunk + length + 10 bytes of frame
  // tag + bitstream. Prober reads bytes 26-29 (width / height
  // 14-bit-LE). We don't need a real bitstream — fill the rest
  // with zeros up to the read offsets.
  const buf = Buffer.alloc(30);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(22, 4); // file size minus 8
  buf.write("WEBP", 8, "ascii");
  buf.write("VP8 ", 12, "ascii");
  buf.writeUInt32LE(14, 16); // VP8 chunk length
  // Bytes 20-25 are frame-tag + start-code; prober skips them.
  // 26: width(2 LE), 28: height(2 LE) — high two bits unused.
  buf.writeUInt16LE(widthPx & 0x3fff, 26);
  buf.writeUInt16LE(heightPx & 0x3fff, 28);
  return buf;
}

describe("probeImageDimensions — Sprint 37A magic-byte parser", () => {
  describe("PNG", () => {
    it("reads width/height from the IHDR chunk", () => {
      const buf = buildPng(640, 480);
      const dims = probeImageDimensions(buf, "image/png");
      expect(dims).toEqual({ widthPx: 640, heightPx: 480 });
    });

    it("returns null for a malformed PNG (wrong signature)", () => {
      const buf = Buffer.alloc(24);
      buf[0] = 0x89; // partial sig — first byte right, rest wrong
      const dims = probeImageDimensions(buf, "image/png");
      expect(dims).toBeNull();
    });

    it("returns null for a truncated PNG", () => {
      const dims = probeImageDimensions(Buffer.alloc(10), "image/png");
      expect(dims).toBeNull();
    });
  });

  describe("JPEG", () => {
    it("reads width/height from the SOF0 marker", () => {
      const buf = buildJpeg(1024, 768);
      const dims = probeImageDimensions(buf, "image/jpeg");
      expect(dims).toEqual({ widthPx: 1024, heightPx: 768 });
    });

    it("returns null for a buffer that doesn't start with SOI", () => {
      const buf = Buffer.from([0x00, 0x00, 0x00, 0x00]);
      const dims = probeImageDimensions(buf, "image/jpeg");
      expect(dims).toBeNull();
    });
  });

  describe("WebP (VP8 lossy)", () => {
    it("reads width/height from the VP8 chunk", () => {
      const buf = buildWebpVp8(800, 600);
      const dims = probeImageDimensions(buf, "image/webp");
      expect(dims).toEqual({ widthPx: 800, heightPx: 600 });
    });

    it("returns null for a buffer missing the WEBP fourcc", () => {
      const buf = Buffer.alloc(30);
      buf.write("RIFF", 0, "ascii");
      buf.write("XXXX", 8, "ascii");
      const dims = probeImageDimensions(buf, "image/webp");
      expect(dims).toBeNull();
    });
  });
});
