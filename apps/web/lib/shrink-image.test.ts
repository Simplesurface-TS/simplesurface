import { describe, expect, it, vi } from "vitest";
import {
  SHRINK_ABOVE_BYTES,
  SHRINK_JPEG_QUALITY,
  SHRINK_MAX_EDGE,
  shrinkCanvasImage,
  shrinkImage,
  type ShrinkCanvas,
  type ShrinkDeps,
} from "./shrink-image";

function imageFile(name: string, type: string, bytes: number): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

/** A fake browser: the decoded image is `width` x `height`; the canvas encodes to `outBytes`; `alpha` says if any pixel is clear. */
function fakeDeps(opts: { width: number; height: number; outBytes?: number; alpha?: boolean }) {
  const canvases: { canvas: ShrinkCanvas; encodedAs: { type: string; quality?: number }[] }[] = [];
  const close = vi.fn();
  const deps: ShrinkDeps = {
    decode: async () => ({ width: opts.width, height: opts.height, close }),
    createCanvas: (width, height) => {
      const encodedAs: { type: string; quality?: number }[] = [];
      const pixels = new Uint8ClampedArray(16).fill(255);
      if (opts.alpha) pixels[7] = 0;
      const canvas: ShrinkCanvas = {
        width,
        height,
        getContext: () => ({
          drawImage: vi.fn(),
          getImageData: () => ({ data: pixels }),
        }),
        toBlob: (done, type, quality) => {
          encodedAs.push({ type, quality });
          done(new Blob([new Uint8Array(opts.outBytes ?? 500_000)], { type }));
        },
      };
      canvases.push({ canvas, encodedAs });
      return canvas;
    },
  };
  return { deps, canvases, close };
}

describe("shrinkCanvasImage", () => {
  it("shrinks a large canvas photo the way the composer does", async () => {
    const blob = new Blob([new Uint8Array(5 * 1024 * 1024)], { type: "image/jpeg" });
    const { deps, canvases } = fakeDeps({ width: 4032, height: 3024 });
    const out = await shrinkCanvasImage(blob, deps);
    expect(canvases[0].canvas.width).toBe(SHRINK_MAX_EDGE);
    expect(out.type).toBe("image/jpeg");
    expect(out.size).toBeLessThan(blob.size);
  });
});

describe("shrinkImage", () => {
  it("a small image passes through untouched (the same file, nothing drawn)", async () => {
    const file = imageFile("small.jpg", "image/jpeg", 300_000);
    const { deps, canvases, close } = fakeDeps({ width: 1200, height: 800 });
    const out = await shrinkImage(file, deps);
    expect(out).toBe(file);
    expect(canvases).toHaveLength(0);
    expect(close).toHaveBeenCalled();
  });

  it("a phone photo over 2048 px is scaled to a long edge of 2048 and sent as a JPEG at 0.85", async () => {
    const file = imageFile("IMG_0042.HEIC.jpeg", "image/jpeg", 9 * 1024 * 1024);
    const { deps, canvases } = fakeDeps({ width: 4032, height: 3024 });
    const out = await shrinkImage(file, deps);
    expect(out).not.toBe(file);
    expect(canvases[0].canvas.width).toBe(SHRINK_MAX_EDGE);
    expect(canvases[0].canvas.height).toBe(1536);
    expect(canvases[0].encodedAs[0]).toEqual({ type: "image/jpeg", quality: SHRINK_JPEG_QUALITY });
    expect(out.type).toBe("image/jpeg");
    expect(out.name).toBe("IMG_0042.HEIC.jpg");
    expect(out.size).toBeLessThan(file.size);
  });

  it("a portrait photo is limited on its height", async () => {
    const file = imageFile("tall.jpg", "image/jpeg", 5 * 1024 * 1024);
    const { deps, canvases } = fakeDeps({ width: 3000, height: 6000 });
    await shrinkImage(file, deps);
    expect(canvases[0].canvas.height).toBe(SHRINK_MAX_EDGE);
    expect(canvases[0].canvas.width).toBe(1024);
  });

  it("a file over 2 MB with a small long edge is re-encoded at the same size", async () => {
    const file = imageFile("scan.png", "image/png", SHRINK_ABOVE_BYTES + 1);
    const { deps, canvases } = fakeDeps({ width: 1600, height: 1000, outBytes: 400_000 });
    const out = await shrinkImage(file, deps);
    expect(canvases[0].canvas.width).toBe(1600);
    expect(out.type).toBe("image/jpeg");
    expect(out.name).toBe("scan.jpg");
  });

  it("a PNG with transparency stays a PNG", async () => {
    const file = imageFile("logo.png", "image/png", 3 * 1024 * 1024);
    const { deps, canvases } = fakeDeps({ width: 3000, height: 3000, alpha: true });
    const out = await shrinkImage(file, deps);
    expect(canvases[0].encodedAs[0].type).toBe("image/png");
    expect(out.type).toBe("image/png");
    expect(out.name).toBe("logo.png");
  });

  it("an image that would not get smaller and was not resized is sent as it was", async () => {
    const file = imageFile("dense.jpg", "image/jpeg", SHRINK_ABOVE_BYTES + 10);
    const { deps } = fakeDeps({ width: 1000, height: 1000, outBytes: SHRINK_ABOVE_BYTES + 500 });
    expect(await shrinkImage(file, deps)).toBe(file);
  });

  it("an image the browser cannot decode comes back as it was", async () => {
    const file = imageFile("odd.png", "image/png", 5 * 1024 * 1024);
    const deps: ShrinkDeps = {
      decode: async () => {
        throw new Error("decode failed");
      },
      createCanvas: () => {
        throw new Error("not reached");
      },
    };
    expect(await shrinkImage(file, deps)).toBe(file);
  });
});
