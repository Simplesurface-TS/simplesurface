/**
 * The deck viewer's sizes (layout.ts), against the bug the founder saw on staging (17 Nov): thumbnails wider than their
 * column, a sideways scroll under the column's own, and the large slide pushed off to the right in a narrow docs panel.
 */
import { describe, expect, it } from "vitest";
import {
  NUM_GAP,
  NUM_W,
  STAGE_PAD,
  SCROLLBAR_ROOM,
  STRIP_BORDER,
  STRIP_PAD,
  slideWidth,
  stripThumbWidth,
  stripWidth,
  thumbWidth,
} from "../layout";

/** What a thumbnail's row needs inside the column: padding, number, gap, thumbnail. */
const row = (thumb: number) => 2 * STRIP_PAD + NUM_W + NUM_GAP + thumb;

describe("the thumbnail column", () => {
  it("follows the viewer's width, between 112 and 196px", () => {
    expect(stripWidth(400)).toBe(112);
    expect(stripWidth(700)).toBe(140);
    expect(stripWidth(1600)).toBe(196);
  });

  it("a thumbnail always fits its column, with or without a 17px scrollbar, at every width", () => {
    for (let viewer = 300; viewer <= 2000; viewer += 25) {
      const col = stripWidth(viewer);
      for (const bar of [0, 15, 17]) {
        const inner = col - 1 - bar; // the column's right border, and its scrollbar when the deck is long
        expect(row(thumbWidth(inner)), `${viewer}px, bar ${bar}`).toBeLessThanOrEqual(inner);
      }
    }
  });

  it("a thumbnail's width never depends on whether the column's scrollbar is shown (the Windows flicker loop)", () => {
    for (let viewer = 300; viewer <= 2000; viewer += 5) {
      const col = stripWidth(viewer);
      const w = stripThumbWidth(col);
      // Whatever the column measures inside (no bar, an overlay bar, a 15px or a 17px one), the width is the same,
      // and its row fits beside the widest of them.
      for (const bar of [0, 15, SCROLLBAR_ROOM]) {
        const inner = col - STRIP_BORDER - bar;
        expect(row(w), `${viewer}px, bar ${bar}`).toBeLessThanOrEqual(inner);
      }
      expect(w).toBe(thumbWidth(col - STRIP_BORDER - SCROLLBAR_ROOM));
    }
  });

  it("the old sizing looped: a scrollbar's 17px changed the thumbnail it was sized from", () => {
    const col = stripWidth(900);
    expect(thumbWidth(col - 1)).not.toBe(thumbWidth(col - 1 - 17));
  });

  it("the old sizes overflowed: 184px less padding held 160px, a row needed 174", () => {
    expect(16 + 6 + 152).toBeGreaterThan(184 - 24);
  });
});

describe("the large slide", () => {
  it("is never wider or taller than its stage, at any size; 16:9 kept", () => {
    for (const [w, h] of [
      [216, 700],
      [120, 400],
      [900, 300],
      [1400, 900],
      [20, 20],
    ] as const) {
      const sw = slideWidth(w, h);
      expect(sw + 2 * STAGE_PAD).toBeLessThanOrEqual(Math.max(w, 2 * STAGE_PAD));
      expect((sw * 9) / 16 + 2 * STAGE_PAD).toBeLessThanOrEqual(Math.max(h, 2 * STAGE_PAD) + 1);
      expect(sw).toBeGreaterThanOrEqual(0);
    }
  });

  it("a ~400px docs panel's stage (216px) gets a 184px slide, not the old 240px floor", () => {
    expect(slideWidth(216, 760)).toBe(184);
  });
});
