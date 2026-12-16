/**
 * before-live-1 (M1, review-1410): a body block in the placed PPTX wraps in a box a little wider than the browser's.
 * At exactly the browser's width a line set with under a pixel to spare (Ledger: 373.0px of words in a 373.8px box)
 * wrapped in LibreOffice and ran into the line under it. The spare is on the side away from the alignment, at most
 * 6px; titles (balanced) and words that never wrap keep their own rules. No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import type { LayoutText } from "@simplesurface/shared";
import { cellPad, textFrame } from "../pptx-placed.js";

const block = (over: Partial<LayoutText> = {}): LayoutText => ({
  k: "text",
  box: { x: 100, y: 200, w: 373.8, h: 24 },
  lines: [{ x: 100, y: 200, w: 373, h: 24 }],
  align: "left",
  lineHeight: 24,
  nowrap: false,
  balanced: false,
  clipped: false,
  runs: [{ text: "Drivers are arriving faster than chargers." } as LayoutText["runs"][number]],
  role: null,
  cls: "",
  ...over,
});

describe("a body block's text box has a little spare width (M1)", () => {
  it("left: wider on the right by a fiftieth, at most 6px; it still wraps and never shrinks", () => {
    const f = textFrame(block());
    // The browser's box and the pixel the file always added, then the spare.
    expect(f.box.x).toBe(100);
    expect(f.box.w).toBeCloseTo(374.8 + 6, 5);
    expect(f.box.y).toBe(200);
    expect(f.box.h).toBe(24);
    expect(f).toMatchObject({ wrap: true, shrink: false });
  });

  it("a narrow block gains a fiftieth of its width", () => {
    const f = textFrame(block({ box: { x: 10, y: 0, w: 100, h: 20 }, lines: [] }));
    expect(f.box.w).toBeCloseTo(101 + 101 * 0.02, 5);
  });

  it("right: the spare is on the left; centre: half on each side", () => {
    const r = textFrame(block({ align: "right" }));
    expect(r.box.x).toBeCloseTo(94, 5);
    expect(r.box.x + r.box.w).toBeCloseTo(474.8, 5);
    const c = textFrame(block({ align: "center" }));
    expect(c.box.x).toBeCloseTo(97, 5);
    expect(c.box.x + c.box.w).toBeCloseTo(477.8, 5);
  });

  it("words that never wrap and balanced titles keep their own boxes", () => {
    const nowrap = textFrame(block({ nowrap: true }));
    expect(nowrap.wrap).toBe(false);
    // A nowrap block's room is textRect's quarter (at least 8px), not the body spare.
    expect(nowrap.box.w).toBeCloseTo(373.8 + 373.8 * 0.25, 5);
    const title = textFrame(block({ balanced: true, role: "title" }));
    expect(title).toMatchObject({ wrap: false, shrink: true });
    expect(title.box.w).toBeCloseTo((373.8 + 1) * 1.05, 5);
  });
});

describe("justified words (review of before-live-1)", () => {
  it("keep the browser's width: every full line would stretch to a wider box", () => {
    const f = textFrame(block({ align: "justify" }));
    expect(f.box.x).toBe(100);
    expect(f.box.w).toBeCloseTo(374.8, 5);
    expect(f).toMatchObject({ wrap: true, shrink: false });
  });
});

describe("a table cell's words take their room from its padding (M1)", () => {
  const cell = (align: "left" | "right" | "center" | "justify", pad = 8) => ({
    pad: [6, pad, 6, pad] as [number, number, number, number],
    align,
    box: { x: 0, y: 0, w: 300, h: 30 },
  });
  it("left: the right padding gives up to 4px; right: the left; centre: half each", () => {
    expect(cellPad(cell("left"))).toEqual([6, 4, 6, 8]);
    expect(cellPad(cell("right"))).toEqual([6, 8, 6, 4]);
    expect(cellPad(cell("center"))).toEqual([6, 6, 6, 6]);
  });
  it("never more than the padding there; justified and narrow cells as fits", () => {
    expect(cellPad(cell("left", 2))).toEqual([6, 0, 6, 2]);
    expect(cellPad(cell("justify"))).toEqual([6, 8, 6, 8]);
    expect(cellPad({ ...cell("left"), box: { x: 0, y: 0, w: 100, h: 30 } })).toEqual([6, 6, 6, 8]);
  });
});
