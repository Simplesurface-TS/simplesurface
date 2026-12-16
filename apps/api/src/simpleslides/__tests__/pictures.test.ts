/**
 * Slides with pictures (23 Nov): the slot's security model, the bytes taken in, a picture placed by hand, the deck's
 * downloads and copies, and the money. No network, no paid call: pictures are made here with sharp, the store is a
 * temporary folder, the renderer a stub.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { unzipSync } from "fflate";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  pictureIdsIn,
  readSimpleDeck,
  simpleSlideDoc,
  type DrawnPage,
  type SimpleDeck,
  type SimplePicture,
} from "@simplesurface/shared";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { getFile, putFile } from "../../lib/file-store.js";
import { assemblePage } from "../assemble.js";
import { rebuildDeck } from "../deck.js";
import { placePicture } from "../hand-picture.js";
import {
  carryPictures,
  encodePicture,
  forRenderer,
  MAX_PICTURE_IN_BYTES,
  PictureRefused,
  picturePath,
  pictureRecord,
  picturesAllowed,
  storePictures,
  withPictureSrcs,
} from "../pictures.js";
import { deckPptx } from "../export-pptx.js";
import { deckPdf } from "../export-pdf.js";
import { checkPlan, planMessages, hasPictureSlot } from "../plan.js";
import { exampleNamed, examplesFor } from "../examples.js";
import { estimateSimpleSlidesUsd, picturesWorstUsd } from "../switch.js";
import { slidePictureWorstUsd } from "../picture-draw.js";
import { deckBytes } from "../store.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const WS = "00000000-0000-0000-0000-00000000aa01";
const DOC = "00000000-0000-0000-0000-00000000aad1";
const COPY = "00000000-0000-0000-0000-00000000aad2";

const settings = (on: [string, unknown][]) => {
  const snap: Snapshot = {
    version: 7,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
};
afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

const FACTS = readFacts({
  title: "T",
  sources: [{ id: "A1", title: "Review", text: "Sales were 120 units in 2024." }],
  citations: [],
} as never);
const page = (html: string, pictures?: string[]) =>
  assemblePage(
    { title: "A title", label: "", html: `${html}<div style="height:300px"></div>` },
    {
      facts: FACTS,
      palette: paletteOf("classic"),
      rowTitle: "A title",
      sources: ["A1"],
      ...(pictures ? { pictures: new Set(pictures) } : {}),
    }
  );

/** A real photo-like JPEG with metadata, a PNG with see-through parts, a WebP. */
const jpegWithExif = () =>
  sharp({ create: { width: 2400, height: 1800, channels: 3, background: "#3a6" } })
    .withMetadata({ exif: { IFD0: { Copyright: "secret-owner", Artist: "someone" } } })
    .jpeg()
    .toBuffer();
const pngAlpha = () =>
  sharp({
    create: { width: 300, height: 120, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .png()
    .toBuffer();
const webp = () =>
  sharp({ create: { width: 800, height: 600, channels: 3, background: "#28c" } })
    .webp()
    .toBuffer();

describe("the picture slot: the sanitiser's model", () => {
  it("keeps a slot only for a picture of this deck, empty, sized; refuses an id not of this deck", () => {
    const ok = page(
      '<figure class="ss-picture" data-picture="p_0000aaaa"><img src="https://x"></figure>',
      ["p_0000aaaa"]
    );
    expect(ok.body).toContain(
      '<figure class="ss-picture" data-picture="p_0000aaaa" style="height:320px"></figure>'
    );
    expect(ok.pictures).toEqual(["p_0000aaaa"]);
    const other = page('<figure class="ss-picture" data-picture="p_0000bbbb"></figure>', [
      "p_0000aaaa",
    ]);
    expect(other.body).not.toContain("data-picture");
    expect(other.failures.map((f) => f.soft)).toContain("hint");
    // No pictures at all for the deck: no slot stands.
    expect(
      page('<figure class="ss-picture" data-picture="p_0000aaaa"></figure>').body
    ).not.toContain("data-picture");
  });

  it("strips every image the model writes: img, svg, picture, a src or a data-picture anywhere but the slot", () => {
    const s = page(
      '<p>Words</p><img src="data:image/png;base64,AAAA"><svg><image href="x"/></svg>' +
        '<picture><source srcset="x"></picture><div class="ss-picture" data-picture="p_0000aaaa">x</div>' +
        '<figure data-picture="javascript:alert(1)"></figure><p style="background:url(x)">y</p>',
      ["p_0000aaaa"]
    );
    expect(s.body).not.toMatch(/<img|<svg|<picture|src=|srcset|url\(|javascript|data-picture/);
    expect(s.body).not.toContain('class="ss-picture"');
    expect(s.body).toContain("Words");
  });

  it("the frame fills only code's slot, and only from the deck's own data: picture", () => {
    const s = page('<figure class="ss-picture" data-picture="p_0000aaaa"></figure>', [
      "p_0000aaaa",
    ]);
    const src = "data:image/jpeg;base64,/9j/AA==";
    const pic: SimplePicture = {
      sha: "a".repeat(64),
      mime: "image/jpeg",
      w: 1,
      h: 1,
      by: "moe",
      alt: "A site",
      src,
    };
    const doc = simpleSlideDoc({ css: "", pictures: { p_0000aaaa: pic } }, { html: s.body });
    expect(doc).toContain(`<img class="ss-picture-img" src="${src}" alt="A site">`);
    expect(doc).toContain("img-src data:;");
    expect(doc).not.toMatch(/img-src[^;]*https?:/);
  });
});

describe("the bytes taken in", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "ss-pics-"));
    process.env.LOCAL_FILE_STORE_DIR = dir;
    delete process.env.GCS_BUCKET_NAME;
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("re-encodes a JPEG: at most 1600 a side, no metadata left (EXIF, its words), named by its bytes", async () => {
    const input = await jpegWithExif();
    expect(input.includes(Buffer.from("secret-owner"))).toBe(true);
    const out = await encodePicture(input);
    expect(out.mime).toBe("image/jpeg");
    expect(Math.max(out.w, out.h)).toBe(1600);
    expect(out.bytes.includes(Buffer.from("secret-owner"))).toBe(false);
    const meta = await sharp(out.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(out.sha).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps see-through parts as PNG (a logo), takes WebP as JPEG, never enlarges", async () => {
    const logo = await encodePicture(await pngAlpha());
    expect(logo).toMatchObject({ mime: "image/png", w: 300, h: 120 });
    const w = await encodePicture(await webp());
    expect(w).toMatchObject({ mime: "image/jpeg", w: 800, h: 600 });
  });

  it("refuses what is not a PNG, JPEG or WebP, an empty or oversize file, and junk", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'
    );
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#000" } })
      .gif()
      .toBuffer();
    for (const bad of [
      svg,
      gif,
      Buffer.alloc(0),
      Buffer.from("not a picture"),
      Buffer.alloc(MAX_PICTURE_IN_BYTES + 1),
    ])
      await expect(encodePicture(bad)).rejects.toBeInstanceOf(PictureRefused);
  });

  it("stores once beside the deck, hands it out as data: and carries it to a copy; a changed object is no picture", async () => {
    const enc = await encodePicture(await webp());
    await storePictures(WS, DOC, [enc]);
    const at = picturePath(WS, DOC, enc)!;
    expect(at).toBe(`workspaces/${WS}/file-versions/${DOC}/pic-${enc.sha}.jpg`);
    expect(picturePath(WS, "../x", enc)).toBeNull();
    const deck = {
      ...rebuildDeck(batteryWritten({ pages: 1 }), KIT).deck,
    } as SimpleDeck;
    const cover = deck.slides[0]!;
    const withPic: SimpleDeck = {
      ...deck,
      pictures: { p_0000cccc: pictureRecord(enc, "hand", "A site") },
      slides: [
        { ...cover, cover: { ...cover.cover!, picture: "p_0000cccc" } },
        ...deck.slides.slice(1),
      ],
    };
    const shown = await withPictureSrcs(WS, DOC, withPic);
    expect(shown.pictures!.p_0000cccc!.src).toBe(
      `data:image/jpeg;base64,${enc.bytes.toString("base64")}`
    );
    // Never stored with its bytes.
    expect(deckBytes(shown).toString()).not.toContain('"src"');
    expect(
      readSimpleDeck(JSON.parse(deckBytes(shown).toString()))!.pictures!.p_0000cccc!.src
    ).toBeUndefined();
    // A copy carries it.
    expect(
      await carryPictures(
        withPic,
        { workspaceId: WS, documentId: DOC },
        { workspaceId: WS, documentId: COPY }
      )
    ).toBe(1);
    expect(await getFile(picturePath(WS, COPY, enc)!)).toEqual(enc.bytes);
    // Bytes that are not the picture named are none.
    await putFile(at, Buffer.from("changed"), "image/jpeg");
    expect((await withPictureSrcs(WS, DOC, withPic)).pictures!.p_0000cccc!.src).toBeUndefined();
  });
});

describe("a picture placed by hand, and the deck drawn again", () => {
  const pic = (sha: string): SimplePicture => ({
    sha: sha.repeat(64),
    mime: "image/jpeg",
    w: 10,
    h: 10,
    by: "hand",
    alt: "",
  });
  const deck = rebuildDeck(batteryWritten({ pages: 2 }), KIT).deck;
  const slide = deck.slides[1]!.id;

  it("Add puts it beside the body; Replace swaps the id in place; Remove takes the slot and keeps the body", () => {
    const added = placePicture(deck, slide, null, { id: "p_000000a1", pic: pic("a") });
    expect("deck" in added).toBe(true);
    const a = rebuildDeck((added as { deck: SimpleDeck }).deck, KIT).deck;
    expect(pictureIdsIn(a.slides[1]!.html)).toEqual(["p_000000a1"]);
    expect(a.slides[1]!.by).toBe("hand");
    const replaced = placePicture(a, slide, "p_000000a1", { id: "p_000000b2", pic: pic("b") }) as {
      deck: SimpleDeck;
    };
    const b = rebuildDeck(replaced.deck, KIT).deck;
    expect(pictureIdsIn(b.slides[1]!.html)).toEqual(["p_000000b2"]);
    // The deck keeps only the pictures it places.
    expect(Object.keys(b.pictures!)).toEqual(["p_000000b2"]);
    const removed = placePicture(b, slide, "p_000000b2", null) as { deck: SimpleDeck };
    expect(removed.deck.slides[1]!.env!.html).toBe(deck.slides[1]!.env!.html);
    const c = rebuildDeck(removed.deck, KIT).deck;
    expect(c.pictures).toBeUndefined();
    expect(c.slides[1]!.html).toBe(deck.slides[1]!.html);
  });

  it("on the cover, the picture goes behind its words; a slot the slide does not show, or the Sources slide, is refused", () => {
    const covered = placePicture(deck, deck.slides[0]!.id, null, {
      id: "p_000000c3",
      pic: pic("c"),
    }) as { deck: SimpleDeck };
    const d = rebuildDeck(covered.deck, KIT).deck;
    expect(d.slides[0]!.html).toContain(
      '<figure class="ss-picture ss-picture-cover" data-picture="p_000000c3">'
    );
    expect(d.slides[0]!.html).toContain("ss-cover-main ss-pictured");
    expect(placePicture(deck, slide, "p_000000ff", null)).toEqual({ refused: "picture_slot" });
    const ended: SimpleDeck = {
      ...deck,
      slides: [
        ...deck.slides,
        { id: "s_e0000001", html: "", refs: [], charts: [], end: "sources" },
      ],
    };
    expect(placePicture(ended, "s_e0000001", null, { id: "p_000000d4", pic: pic("d") })).toEqual({
      refused: "sources_slide",
    });
  });
});

describe("the downloads", () => {
  const JPEG = async (w = 1600, h = 1200) =>
    `data:image/jpeg;base64,${(
      await sharp({
        create: { width: w, height: h, channels: 3, background: "#2a7" },
        noise: { type: "gaussian", mean: 128, sigma: 60 },
      } as never)
        .jpeg({ quality: 95 })
        .toBuffer()
    ).toString("base64")}`;

  async function pictured(): Promise<SimpleDeck> {
    const deck = rebuildDeck(batteryWritten({ pages: 2 }), KIT).deck;
    const p = placePicture(deck, deck.slides[1]!.id, null, {
      id: "p_000000e5",
      pic: { sha: "e".repeat(64), mime: "image/jpeg", w: 1600, h: 1200, by: "hand", alt: "A site" },
    }) as { deck: SimpleDeck };
    const drawn = rebuildDeck(p.deck, KIT).deck;
    return {
      ...drawn,
      pictures: { p_000000e5: { ...drawn.pictures!.p_000000e5!, src: await JPEG() } },
    };
  }

  it("the PPTX holds the picture as a real picture shape, its bytes in the file", async () => {
    const deck = await pictured();
    const bytes = await deckPptx(deck, {
      render: vi.fn(async () => null) as never,
      measure: vi.fn(async () => null) as never,
    });
    const files = unzipSync(new Uint8Array(bytes));
    const media = Object.keys(files).filter((k) => /^ppt\/media\/.+\.(jpe?g)$/.test(k));
    expect(media.length).toBeGreaterThan(0);
    const slide2 = new TextDecoder().decode(files["ppt/slides/slide2.xml"]!);
    expect(slide2).toContain("<p:pic>");
    expect(slide2).toContain('descr="A site"');
  });

  it("placed from the browser's layout (#1215), a slide with a picture still holds it; the others are placed", async () => {
    const deck = await pictured();
    // The layout reports no picture (a photo's slot is only its tint box), so the pictured slide is drawn from its HTML.
    const page = (cover: boolean): DrawnPage => ({
      ground: "#ffffff",
      groundGradient: null,
      cover,
      dark: false,
      items: [
        {
          k: "box",
          box: { x: 100, y: 100, w: 400, h: 300 },
          fill: "#eeeeee",
          gradient: null,
          edges: { t: null, r: null, b: null, l: null },
          radius: 0,
          cls: "ss-picture",
        },
      ],
    });
    const bytes = await deckPptx(deck, {
      layout: vi.fn(async () => deck.slides.map((_, i) => page(i === 0))) as never,
      render: vi.fn(async () => null) as never,
      measure: vi.fn(async () => null) as never,
    });
    const files = unzipSync(new Uint8Array(bytes));
    const slides = Object.keys(files).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k));
    expect(slides).toHaveLength(deck.slides.length);
    const slide2 = new TextDecoder().decode(files["ppt/slides/slide2.xml"]!);
    expect(slide2).toContain("<p:pic>");
    expect(slide2).toContain('descr="A site"');
    // The cover, with no picture, is placed on its master as on staging.
    const rels = new TextDecoder().decode(files["ppt/slides/_rels/slide1.xml.rels"]!);
    expect(rels).toMatch(/slideLayout\d+\.xml/);
    const slide1 = new TextDecoder().decode(files["ppt/slides/slide1.xml"]!);
    expect(slide1).not.toContain("<p:pic>");
  });

  it("the PDF's pages carry the picture inline, each page under the renderer's limit (the renderer is unchanged)", async () => {
    const deck = await pictured();
    const sent: { html: string }[][] = [];
    await deckPdf(await forRenderer(deck), {
      print: vi.fn(async (d: { slides: { html: string }[] }) => {
        sent.push(d.slides);
        return null;
      }) as never,
    });
    const html = sent[0]![1]!.html;
    expect(html).toMatch(/<img class="ss-picture-img" src="data:image\/jpeg;base64,/);
    for (const s of sent[0]!) expect(s.html.length).toBeLessThan(400_000);
  });
});

describe("money, and pictures off", () => {
  it("off (the default): no picture allowed, the estimate as it was, the planner offered no slot and its asks ignored", () => {
    expect(picturesAllowed()).toBe(0);
    expect(picturesWorstUsd()).toBe(0);
    const rows = [{ title: "Row", sources: [] as string[] }];
    const user = String(planMessages(FACTS, null, null, rows)[1]!.content);
    expect(user).not.toContain("PICTURES:");
    const { plan, problems } = checkPlan(
      {
        cover: "",
        cover_picture: "x",
        rows: [
          {
            row: 1,
            job: "j",
            claim: "c",
            refs: [],
            example: "example-text-picture",
            exhibit: "e",
            picture: "a site",
          },
        ],
      },
      rows,
      FACTS
    );
    expect(problems).toEqual([]);
    expect(plan.rows[0]!.picture).toBeUndefined();
    expect(plan.coverPicture).toBeUndefined();
  });

  it("on: the cap counts every picture at its most; the plan may ask only on a row whose example has a slot, at most the Bench's count", () => {
    const off = estimateSimpleSlidesUsd(8);
    settings([
      ["setting:slides.pictures.enabled", 1],
      ["setting:slides.pictures.max_per_deck", 2],
    ]);
    expect(picturesAllowed()).toBe(2);
    expect(slidePictureWorstUsd()).toBeGreaterThan(0);
    expect(estimateSimpleSlidesUsd(8)).toBeCloseTo(off + 2 * slidePictureWorstUsd(), 9);
    expect(hasPictureSlot(exampleNamed("text-picture")!)).toBe(true);
    expect(hasPictureSlot(exampleNamed("kpi-band")!)).toBe(false);
    const rows = [
      { title: "One", sources: [] as string[] },
      { title: "Two", sources: [] as string[] },
    ];
    expect(String(planMessages(FACTS, null, null, rows)[1]!.content)).toContain(
      "example-text-picture"
    );
    const row = (n: number, example: string, picture?: string) => ({
      row: n,
      job: "j",
      claim: "c",
      refs: [],
      example,
      exhibit: "e",
      ...(picture ? { picture } : {}),
    });
    const good = checkPlan(
      { cover: "", rows: [row(1, "example-text-picture", "A site"), row(2, "example-kpi-band")] },
      rows,
      FACTS,
      examplesFor(null)
    );
    expect(good.problems).toEqual([]);
    expect(good.plan.rows[0]!.picture).toBe("A site");
    const noSlot = checkPlan(
      { cover: "", rows: [row(1, "example-kpi-band", "A site"), row(2, "example-kpi-band")] },
      rows,
      FACTS,
      examplesFor(null)
    );
    expect(noSlot.problems.join(" ")).toMatch(/no picture slot/);
    const many = checkPlan(
      {
        cover: "",
        cover_picture: "x",
        rows: [row(1, "example-text-picture", "A"), row(2, "example-text-picture", "B")],
      },
      rows,
      FACTS,
      examplesFor(null)
    );
    expect(many.problems.join(" ")).toMatch(/at most 2/);
  });
});

describe("the share link", () => {
  it("hands the reader each page with its picture in its slot, and nothing else of the picture's record", async () => {
    const { publicDeck } = await import("../../lib/document-shares/deck-share.js");
    const deck = rebuildDeck(batteryWritten({ pages: 1 }), KIT).deck;
    const p = placePicture(deck, deck.slides[1]!.id, null, {
      id: "p_000000f6",
      pic: { sha: "f".repeat(64), mime: "image/png", w: 1, h: 1, by: "file", alt: "Logo" },
    }) as { deck: SimpleDeck };
    const drawn = rebuildDeck(p.deck, KIT).deck;
    const src = "data:image/png;base64,iVBORw0KGgo=";
    const out = publicDeck("T", {
      ...drawn,
      pictures: { p_000000f6: { ...drawn.pictures!.p_000000f6!, src } },
    });
    expect(out.slides[1]!.html).toContain(`<img class="ss-picture-img" src="${src}" alt="Logo">`);
    expect(Object.keys(out).sort()).toEqual(["css", "slides", "title"]);
  });
});
