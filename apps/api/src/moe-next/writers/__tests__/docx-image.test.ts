import { deflateSync } from "node:zlib";
import { strFromU8, unzipSync } from "fflate";
import mammoth from "mammoth";
import { describe, expect, it } from "vitest";
import { writeDocx } from "../docx.js";
import { fitEmu, MAX_CX, MAX_CY, MAX_TOTAL_IMAGE_BYTES } from "../docx-image.js";
import type { ReportImage } from "../types.js";

/** A real PNG of w×h grey pixels. */
function png(w: number, h: number): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const raw = Buffer.alloc((w + 1) * h, 0x80);
  for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", Buffer.alloc(0)),
    ])
  );
}

/** The head of a JPEG (SOI, APP0, SOF0) with the given size: enough for the size to be read. */
function jpeg(w: number, h: number): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sof = [0xff, 0xc0, 0x00, 0x11, 8, h >> 8, h & 0xff, w >> 8, w & 0xff, 3];
  sof.push(1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9]);
}

const PNG_SRC = "https://api.example.test/api/images/11111111-1111-4111-8111-111111111111";
const JPG_SRC = "https://api.example.test/api/images/22222222-2222-4222-8222-222222222222";
const GONE_SRC = "https://api.example.test/api/images/33333333-3333-4333-8333-333333333333";

async function make(markdown: string, readImage?: (src: string) => Promise<ReportImage | null>) {
  const r = await writeDocx({ title: "Pictures", markdown, readImage });
  if (!r.ok) throw new Error(r.reason);
  const files = unzipSync(r.bytes);
  const text = (p: string) => strFromU8(files[p]!);
  return { r, files, text, doc: text("word/document.xml") };
}

const extents = (doc: string) =>
  [...doc.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)].map((m) => ({
    cx: Number(m[1]),
    cy: Number(m[2]),
  }));

describe("pictures in the Word file", () => {
  it("left every picture out before (no reader): a line in its place, never silent", async () => {
    const { files, doc, r } = await make(`# T\n\nBefore.\n\n![Chart](${PNG_SRC})\n\nAfter.`);
    expect(Object.keys(files).some((p) => p.startsWith("word/media/"))).toBe(false);
    expect(doc).not.toContain("<w:drawing>");
    expect(doc).toContain("Image could not be included.");
    expect(doc).toContain("After.");
    expect(r.ok && r.note).toBe("1 image could not be included.");
  });

  it("embeds a png and a jpeg: media parts, relationships, content types, drawings at the right shape", async () => {
    const reads: string[] = [];
    const readImage = async (src: string): Promise<ReportImage | null> => {
      reads.push(src);
      if (src === PNG_SRC) return { bytes: png(400, 200), mimeType: "image/png" };
      if (src === JPG_SRC)
        return { bytes: jpeg(3000, 1000), mimeType: "image/jpeg", widthPx: 3000, heightPx: 1000 };
      return null;
    };
    const md = `# T\n\nIntro.\n\n![Sales by region](${PNG_SRC})\n\n![A drawn harbour](${JPG_SRC})\n\nAgain: ![Sales by region](${PNG_SRC})`;
    const { files, text, doc, r } = await make(md, readImage);

    // Each picture is read once and stored once, however often it appears.
    expect(reads.sort()).toEqual([PNG_SRC, JPG_SRC].sort());
    const media = Object.keys(files).filter((p) => p.startsWith("word/media/"));
    expect(media.sort()).toEqual(["word/media/image1.png", "word/media/image2.jpeg"]);
    expect(files["word/media/image1.png"]).toEqual(png(400, 200));

    const rels = text("word/_rels/document.xml.rels");
    const imageRels = [
      ...rels.matchAll(/Id="(rId\d+)" Type="[^"]*\/relationships\/image" Target="([^"]+)"/g),
    ];
    expect(imageRels.map((m) => m[2]).sort()).toEqual(["media/image1.png", "media/image2.jpeg"]);

    const types = text("[Content_Types].xml");
    expect(types).toContain(`<Default Extension="png" ContentType="image/png"/>`);
    expect(types).toContain(`<Default Extension="jpeg" ContentType="image/jpeg"/>`);

    // Three drawings (the png twice), each embedding a relationship that exists.
    const embeds = [...doc.matchAll(/r:embed="(rId\d+)"/g)].map((m) => m[1]);
    expect(embeds).toHaveLength(3);
    for (const id of embeds) expect(imageRels.map((m) => m[1])).toContain(id);

    const [a, b] = extents(doc);
    // 400×200 px at 96 dpi: small enough to keep its own size.
    expect(a).toEqual({ cx: 400 * 9525, cy: 200 * 9525 });
    // 3000×1000 px: made to fit the text width, still 3:1.
    expect(b!.cx).toBe(MAX_CX);
    expect(Math.abs(b!.cx / b!.cy - 3)).toBeLessThan(0.001);

    // Alt text rides as the picture's description; drawing ids are unique.
    expect(doc).toContain(`descr="Sales by region"`);
    expect(doc).toContain(`descr="A drawn harbour"`);
    const ids = [...doc.matchAll(/<wp:docPr id="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(doc).not.toContain("Image could not be included.");
    expect(r.ok && r.note).toBeUndefined();
    // A real Word reader finds the pictures through the relationships.
    const html = (await mammoth.convertToHtml({ buffer: Buffer.from(r.ok ? r.bytes : []) })).value;
    expect(html.match(/<img /g)).toHaveLength(3);
  });

  it("puts a line in place of a picture that cannot be read and keeps the rest", async () => {
    const readImage = async (src: string) =>
      src === PNG_SRC ? { bytes: png(10, 10), mimeType: "image/png" } : null;
    const { files, doc, r } = await make(
      `# T\n\n![ok](${PNG_SRC})\n\n![gone](${GONE_SRC})\n\nThe end.`,
      readImage
    );
    expect(Object.keys(files).filter((p) => p.startsWith("word/media/"))).toEqual([
      "word/media/image1.png",
    ]);
    expect(doc.match(/<w:drawing>/g)).toHaveLength(1);
    expect(doc).toMatch(
      /<w:i\/><w:iCs\/><\/w:rPr><w:t xml:space="preserve">Image could not be included\./
    );
    expect(doc).toContain("The end.");
    expect(r.ok && r.note).toBe("1 image could not be included.");
  });

  it("never fails the file when the reader throws, and never reads a src it was not given a reader for", async () => {
    const { doc } = await make(`# T\n\n![x](${PNG_SRC})`, async () => {
      throw new Error("storage down");
    });
    expect(doc).toContain("Image could not be included.");
  });

  it("decodes a data: picture itself and leaves out one it cannot decode", async () => {
    const b64 = Buffer.from(png(8, 4)).toString("base64");
    const { files, doc } = await make(
      `# T\n\n![inline](data:image/png;base64,${b64})\n\n![broken](data:image/gif;base64,%%%)`
    );
    expect(Object.keys(files).filter((p) => p.startsWith("word/media/"))).toEqual([
      "word/media/image1.png",
    ]);
    expect(extents(doc)[0]).toEqual({ cx: 8 * 9525, cy: 4 * 9525 });
    expect(doc).toContain("Image could not be included.");
  });

  it("leaves out a picture over 10 MB, and pictures past the total limit", async () => {
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(png(1, 1));
    const half = new Uint8Array(Math.floor(MAX_TOTAL_IMAGE_BYTES / 2) + 1);
    half.set(png(1, 1));
    const srcs = [1, 2, 3].map((i) => `${PNG_SRC.slice(0, -1)}${i}`);
    const readImage = async (src: string) => ({
      bytes: src === srcs[0] ? big : half,
      mimeType: "image/png",
    });
    const { files, doc, r } = await make(
      `# T\n\n${srcs.map((s) => `![p](${s})`).join("\n\n")}`,
      readImage
    );
    // The first is too big alone; the second fits; the third would take the total over the limit.
    expect(Object.keys(files).filter((p) => p.startsWith("word/media/"))).toHaveLength(1);
    expect(doc.match(/Image could not be included\./g)).toHaveLength(2);
    expect(r.ok && r.note).toBe("2 images could not be included.");
  });

  it("fits a tall picture to the height limit and an unknown size to the text width at 4:3", () => {
    const tall = fitEmu({ w: 500, h: 5000 });
    expect(tall.cy).toBe(MAX_CY);
    expect(Math.abs(tall.cx / tall.cy - 0.1)).toBeLessThan(0.001);
    expect(fitEmu(null)).toEqual({ cx: MAX_CX, cy: Math.round((MAX_CX * 3) / 4) });
  });

  it("draws a picture that sits inside a paragraph or a table cell", async () => {
    const readImage = async () => ({ bytes: png(20, 10), mimeType: "image/png" });
    const { doc } = await make(
      `# T\n\nSee ![a](${PNG_SRC}) here.\n\n| A | B |\n| - | - |\n| ![b](${JPG_SRC}) | 2 |`,
      readImage
    );
    expect(doc.match(/<w:drawing>/g)).toHaveLength(2);
    expect(doc).toContain("here.");
  });
});

describe("a picture resized in the simpledoc (live, 17 Nov)", () => {
  it("is drawn at the width it was shown, its height in proportion, never wider than the page", () => {
    // 320 CSS px at 96 dpi; the picture is 1000 × 500, so half as tall.
    expect(fitEmu({ w: 1000, h: 500 }, 320)).toEqual({ cx: 320 * 9525, cy: 160 * 9525 });
    // Wider than the page: the text width.
    expect(fitEmu({ w: 1000, h: 500 }, 5000).cx).toBe(MAX_CX);
    // Not resized: its own size, as before.
    expect(fitEmu({ w: 200, h: 100 })).toEqual({ cx: 200 * 9525, cy: 100 * 9525 });
  });

  it("the Word file draws it at that width", async () => {
    const readImage = async (): Promise<ReportImage> => ({
      bytes: png(1000, 500),
      mimeType: "image/png",
      displayWidthPx: 320,
    });
    const r = await writeDocx({ title: "T", markdown: "![a](https://x.test/a.png)", readImage });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const doc = strFromU8(unzipSync(r.bytes)["word/document.xml"]!);
    expect(doc).toContain(`<wp:extent cx="${320 * 9525}" cy="${160 * 9525}"/>`);
  });
});
