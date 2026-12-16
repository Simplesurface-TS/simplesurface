import { describe, expect, it } from "vitest";
import { imageIdFromSrc, imageReader, imageWidthsOf, withDisplayWidths } from "../report-images.js";

const ID = "11111111-1111-4111-8111-111111111111";

describe("report pictures", () => {
  it("takes the image id from our picture address on any host, or a bare path", () => {
    expect(imageIdFromSrc(`https://api.simplesurface.ai/api/images/${ID}`)).toBe(ID);
    expect(imageIdFromSrc(`http://localhost:4000/api/images/${ID.toUpperCase()}`)).toBe(ID);
    expect(imageIdFromSrc(`/api/images/${ID}`)).toBe(ID);
  });

  it("refuses every other address", () => {
    expect(imageIdFromSrc("https://example.com/cat.png")).toBeNull();
    expect(imageIdFromSrc(`https://example.com/api/images/${ID}/../x`)).toBeNull();
    expect(imageIdFromSrc(`https://example.com/api/images/not-a-uuid`)).toBeNull();
    expect(imageIdFromSrc("data:image/png;base64,AAAA")).toBeNull();
  });

  it("reads the row, then the bytes; nothing for an address that is not ours, a missing row or a big file", async () => {
    const rows: string[] = [];
    const paths: string[] = [];
    const read = imageReader({
      loadRow: async (id) => {
        rows.push(id);
        if (id !== ID) return null;
        return {
          gcsPath: `images/w/${id}.png`,
          mimeType: "image/png",
          sizeBytes: 3,
          widthPx: 4,
          heightPx: 2,
        };
      },
      readBytes: async (p) => {
        paths.push(p);
        return Buffer.from([1, 2, 3]);
      },
    });
    expect(await read(`https://x.test/api/images/${ID}`)).toEqual({
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "image/png",
      widthPx: 4,
      heightPx: 2,
    });
    expect(await read("https://example.com/cat.png")).toBeNull();
    expect(await read(`/api/images/22222222-2222-4222-8222-222222222222`)).toBeNull();
    expect(rows).toEqual([ID, "22222222-2222-4222-8222-222222222222"]);
    expect(paths).toEqual([`images/w/${ID}.png`]);

    const big = imageReader({
      loadRow: async () => ({
        gcsPath: "p",
        mimeType: "image/png",
        sizeBytes: 11 * 1024 * 1024,
        widthPx: 1,
        heightPx: 1,
      }),
      readBytes: async () => {
        throw new Error("must not read");
      },
    });
    expect(await big(`/api/images/${ID}`)).toBeNull();
  });
});

describe("the width a picture was shown at (live, 17 Nov)", () => {
  const doc = {
    type: "doc",
    content: [
      { type: "image", attrs: { src: "/api/images/a", width: 320.4 } },
      { type: "image", attrs: { src: "/api/images/b", width: null } },
      { type: "image", attrs: { src: "/api/images/a", width: 100 } },
    ],
  };

  it("is read from the simpledoc by address, the first one winning", () => {
    expect([...imageWidthsOf(doc as never)]).toEqual([["/api/images/a", 320]]);
  });

  it("is added to what the reader found, and only there", async () => {
    const read = withDisplayWidths(
      async (src) =>
        src === "missing" ? null : { bytes: new Uint8Array([1]), mimeType: "image/png" },
      imageWidthsOf(doc as never)
    );
    expect((await read("/api/images/a"))?.displayWidthPx).toBe(320);
    expect((await read("/api/images/b"))?.displayWidthPx).toBeUndefined();
    expect(await read("missing")).toBeNull();
  });
});
