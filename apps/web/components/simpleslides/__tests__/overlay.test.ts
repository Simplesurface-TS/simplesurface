/**
 * Editing on the slide: the overlay's positioning maths (overlay.ts), at the widths the large slide is drawn at: the
 * page's own 1280, a 900px viewer's stage (~688), a docs panel of 400 (~220). Boxes the server measured, in page px,
 * land on the picture at its scale; the editor sits over the words, or larger and kept inside the picture when the
 * picture is too small to read.
 */
import { describe, expect, it } from "vitest";
import type { SlideBoxes, SlideRunBox } from "@simplesurface/shared";
import {
  MIN_EDITOR_FONT,
  MIN_EDITOR_WIDTH,
  TARGET_PAD,
  boxesMatch,
  editorFamily,
  editorPlace,
  mapMarks,
  markPieces,
  marksFromTags,
  markStyle,
  placeRect,
  targetsOf,
  type DrawnMark,
} from "../overlay";

const run = (o: Partial<SlideRunBox> = {}): SlideRunBox => ({
  k: 0,
  title: true,
  segs: ["Costs keep falling"],
  figs: [],
  box: { x: 64, y: 80, w: 640, h: 48 },
  lines: [{ x: 64, y: 80, w: 640, h: 48 }],
  segLines: [[{ x: 64, y: 80, w: 640, h: 48 }]],
  font: {
    size: 40,
    lineHeight: 48,
    align: "left",
    color: "rgb(20, 30, 40)",
    bg: null,
    family: '"Geist", Arial, sans-serif',
    weight: 500,
    italic: false,
    letterSpacing: 0,
    transform: "none",
  },
  ...o,
});

const WIDTHS = [1280, 688, 220];

describe("placeRect", () => {
  it.each(WIDTHS)("puts a page box at the picture's scale (%ipx wide)", (w) => {
    const s = w / 1280;
    const r = placeRect({ x: 640, y: 360, w: 128, h: 72 }, s);
    expect(r.left).toBeCloseTo(w / 2);
    expect(r.top).toBeCloseTo((720 * s) / 2);
    expect(r.width).toBeCloseTo(w / 10);
    expect(r.height).toBeCloseTo((72 * w) / 1280);
  });
});

describe("targetsOf", () => {
  const boxes: SlideBoxes = {
    runs: [
      run(),
      run({
        k: 1,
        title: false,
        segs: ["Costs fell ", " a year, and wrap"],
        figs: ["12%"],
        segLines: [
          [{ x: 64, y: 200, w: 100, h: 20 }],
          [
            { x: 210, y: 200, w: 300, h: 20 },
            { x: 64, y: 224, w: 120, h: 20 },
          ],
        ],
      }),
      // A run drawn nowhere (hidden): no target.
      run({ k: 2, segLines: [[]] }),
    ],
    figs: [],
    charts: [],
  };

  it("gives every line of every stretch a target, padded, in reading order, with its run and stretch", () => {
    const t = targetsOf(boxes, 0.5);
    expect(t.map((x) => [x.k, x.i])).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
      [1, 1],
    ]);
    expect(t[3]!.rect).toEqual({
      left: 32 - TARGET_PAD,
      top: 112 - TARGET_PAD,
      width: 60 + 2 * TARGET_PAD,
      height: 10 + 2 * TARGET_PAD,
    });
  });
});

describe("editorPlace", () => {
  it("at full size: exactly over the words, in their size", () => {
    const p = editorPlace(run(), 1, 1278);
    expect(p).toMatchObject({ left: 64, top: 80, width: 640, minHeight: 48, fontSize: 40 });
    expect(p.lineHeight).toBe(48);
    expect(p.enlarged).toBe(false);
  });

  it("at a 900px viewer's stage: still over the words, scaled", () => {
    const s = 688 / 1280;
    const p = editorPlace(run(), s, 686);
    expect(p.left).toBeCloseTo(64 * s);
    expect(p.top).toBeCloseTo(80 * s);
    expect(p.width).toBeCloseTo(640 * s);
    expect(p.fontSize).toBeCloseTo(40 * s);
    expect(p.enlarged).toBe(false);
  });

  it("too small to read (a 400px panel, or body words at 900px): larger, never narrower than the minimum, inside the picture", () => {
    const s = 220 / 1280;
    const body = run({ font: { ...run().font, size: 16, lineHeight: 23 } });
    const p = editorPlace(body, s, 218);
    expect(p.enlarged).toBe(true);
    expect(p.fontSize).toBe(MIN_EDITOR_FONT);
    expect(p.lineHeight).toBeCloseTo((23 * MIN_EDITOR_FONT) / 16);
    expect(p.width).toBeGreaterThanOrEqual(MIN_EDITOR_WIDTH);
    expect(p.left + p.width).toBeLessThanOrEqual(218);
    expect(p.top).toBeCloseTo(80 * s);
    // A run near the right edge is pulled back in.
    const right = editorPlace(run({ ...body, box: { x: 1100, y: 80, w: 150, h: 20 } }), s, 218);
    expect(right.left + right.width).toBeLessThanOrEqual(218);
    expect(right.left).toBeGreaterThanOrEqual(0);
    // Never wider than the picture.
    expect(editorPlace(run({ ...body, box: { x: 0, y: 0, w: 1280, h: 20 } }), s, 218).width).toBe(
      218
    );
  });
});

describe("boxesMatch", () => {
  const boxes = { runs: [run()], figs: [], charts: [] };
  it("holds only when every run reads the same words and figures as the editor's own reading", () => {
    expect(boxesMatch(boxes, [{ k: 0, segs: ["Costs keep falling"], figs: [] }])).toBe(true);
    expect(boxesMatch(boxes, [{ k: 0, segs: ["Costs keep  falling"], figs: [] }])).toBe(false);
    expect(boxesMatch(boxes, [])).toBe(false);
    expect(boxesMatch(boxes, [{ k: 0, segs: ["Costs keep falling", ""], figs: ["1"] }])).toBe(
      false
    );
  });

  it("holds for the first runs only (a renderer from before the cover's sentence was measured), never for more", () => {
    const runs = [
      { k: 0, segs: ["Costs keep falling"], figs: [] },
      { k: 1, segs: ["A sentence."], figs: [] },
    ];
    expect(boxesMatch(boxes, runs)).toBe(true);
    expect(boxesMatch({ ...boxes, runs: [] }, runs)).toBe(false);
    expect(boxesMatch({ ...boxes, runs: [run(), run({ k: 1 })] }, runs.slice(0, 1))).toBe(false);
  });
});

describe("editorFamily", () => {
  it("draws the deck's Geist and mono with the app's own faces first", () => {
    expect(editorFamily('"Geist", Arial, sans-serif')).toBe(
      'var(--ff-display), "Geist", Arial, sans-serif'
    );
    expect(editorFamily('"IBM Plex Mono", "Courier New", monospace')).toMatch(/^var\(--ff-mono\)/);
    expect(editorFamily("Georgia, serif")).toBe("Georgia, serif");
  });
});

describe("marks: a run's bold and emphasised words carried through what is typed", () => {
  const m = (from: number, to: number): DrawnMark => ({
    from,
    to,
    weight: 700,
    italic: false,
    color: null,
  });
  const was = "Storage grew fast while prices fell";
  const marks = [m(8, 17), m(24, 30)];
  const texts = (now: string) => mapMarks(marks, was, now).map((x) => now.slice(x.from, x.to));

  it("words typed before or after a mark move it, and leave it whole", () => {
    expect(texts("Battery storage grew fast while prices fell")).toEqual(["grew fast", "prices"]);
    expect(texts("Storage grew fast while prices fell sharply")).toEqual(["grew fast", "prices"]);
    expect(texts("Storage grew fast as prices fell")).toEqual(["grew fast", "prices"]);
  });

  it("a word typed over inside a mark keeps it; a mark typed into from its edge takes what is typed", () => {
    expect(texts("Storage grew quickly while prices fell")).toEqual(["grew quickly", "prices"]);
    expect(texts("Storage grew fast while costs fell")).toEqual(["grew fast", "costs"]);
    expect(texts("Storage grew fast while pricesx fell")).toEqual(["grew fast", "pricesx"]);
  });

  it("a mark whose words are all typed away is gone", () => {
    expect(texts("Storage grew fast while  fell")).toEqual(["grew fast"]);
  });

  it("the page's tags stand in for a renderer from before marks", () => {
    const font = { weight: 500, italic: false };
    const tags = [
      { from: 0, to: 3, tag: "b" },
      { from: 4, to: 6, tag: "em" },
      { from: 7, to: 9, tag: "small" },
    ];
    expect(marksFromTags(tags, font, true)).toEqual([
      { from: 0, to: 3, weight: 700, italic: false, color: null },
      { from: 4, to: 6, weight: 600, italic: false, color: null },
    ]);
    expect(marksFromTags(tags, font, false)[1]).toEqual({
      from: 4,
      to: 6,
      weight: 500,
      italic: true,
      color: null,
    });
  });

  it("pieces cover the words in order; weight is a stroke that keeps every glyph's width", () => {
    expect(markPieces(was, marks).map((p) => [p.text, !!p.mark])).toEqual([
      ["Storage ", false],
      ["grew fast", true],
      [" while ", false],
      ["prices", true],
      [" fell", false],
    ]);
    const font = { weight: 400, italic: false, color: "rgb(1, 2, 3)" };
    expect(markStyle(m(0, 1), font)).toMatchObject({ color: "rgb(1, 2, 3)", fontStyle: "normal" });
    expect(markStyle(m(0, 1), font).WebkitTextStroke).toMatch(/^0\.\d+em currentColor$/);
    expect(markStyle({ ...m(0, 1), weight: 400, italic: true }, font)).toEqual({
      color: "rgb(1, 2, 3)",
      fontStyle: "italic",
    });
  });
});
