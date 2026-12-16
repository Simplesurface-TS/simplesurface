/** Pictures Moe drew ride the saved answer as `image` segments: taken out before the text check, never shown as text. */
import { describe, expect, it } from "vitest";
import { chatImageOf, coerceMessageSegments, splitImageSegments } from "../message-segments";

const IMG = {
  type: "image",
  imageId: "00000000-0000-4000-8000-0000000000a1",
  alt: "A lighthouse at dusk",
  widthPx: 1536,
  heightPx: 1024,
};

describe("splitImageSegments", () => {
  it("takes the pictures out of a saved answer, keeping the rest in order", () => {
    const saved = [
      { type: "text", text: "Here is a lighthouse." },
      IMG,
      { ...IMG, imageId: "00000000-0000-4000-8000-0000000000a2", onCanvas: true },
      { type: "file_offer", offerId: "o1" },
    ];
    const { rest, images } = splitImageSegments(saved);
    expect(images).toEqual([
      { imageId: IMG.imageId, alt: IMG.alt, widthPx: 1536, heightPx: 1024 },
      {
        imageId: "00000000-0000-4000-8000-0000000000a2",
        alt: IMG.alt,
        widthPx: 1536,
        heightPx: 1024,
        onCanvas: true,
      },
    ]);
    expect(rest).toEqual([saved[0], saved[3]]);
  });

  it("drops a malformed picture instead of printing it, and keeps one copy of a repeated one", () => {
    const { rest, images } = splitImageSegments([
      { type: "image", imageId: "", widthPx: 1, heightPx: 1 },
      { type: "image", imageId: "x", widthPx: "big", heightPx: 1 },
      IMG,
      IMG,
    ]);
    expect(images).toHaveLength(1);
    expect(rest).toEqual([]);
    // Left in, the segment would have been salvaged as its own JSON under the prose.
    expect(coerceMessageSegments(rest, "test").segments).toEqual([]);
  });

  it("passes a non-array through", () => {
    expect(splitImageSegments(null)).toEqual({ rest: null, images: [] });
  });
});

describe("chatImageOf", () => {
  it("reads the live tool output (no type) and a saved segment alike", () => {
    const { type: _t, ...live } = IMG;
    expect(chatImageOf(live)).toEqual(chatImageOf(IMG));
    expect(chatImageOf({ ...IMG, type: "text" })).toBeNull();
    expect(chatImageOf({ offerId: "o1" })).toBeNull();
  });
});
