/**
 * Live 23 Nov: Present's counter pill sat on the slide's foot, over its sources line, and the deck editor's slide menu
 * (Move, Duplicate, Delete) was cut off at the pane's left edge. Where each goes is worked out by code; these check it.
 * jsdom draws nothing, so the pixels themselves are for a browser walk.
 */
import { describe, expect, it } from "vitest";
import { COUNTER_ROOM, counterBand, presentWidth } from "../present-mode";
import { menuPlace } from "../simpleslides-viewer";

describe("Present's counter sits under the slide, never on it", () => {
  it("a 4:3 screen leaves a band under the 16:9 slide: the counter goes in it", () => {
    const band = counterBand(1024, 768);
    expect(band).toBe((768 - (presentWidth(1024, 768) * 9) / 16) / 2);
    expect(band).toBeGreaterThanOrEqual(COUNTER_ROOM);
  });

  it("a 16:9 screen leaves no band: no counter over the slide's foot (its page mark says where the deck is)", () => {
    expect(counterBand(1920, 1080)).toBeLessThan(COUNTER_ROOM);
    // A screen wider than 16:9 fills the height: no band under it either.
    expect(counterBand(2560, 1080)).toBe(0);
  });
});

describe("the slide menu is drawn whole on the screen", () => {
  it("under its button, its right edge on the button's", () => {
    expect(menuPlace({ bottom: 120, right: 400 }, 1440)).toEqual({ top: 124, left: 256 });
  });

  it("a button near the pane's left edge: the menu moves right to stay whole (it hung off the left before)", () => {
    const at = menuPlace({ bottom: 80, right: 60 }, 1440);
    expect(at.left).toBe(8);
    expect(at.left + 144).toBeGreaterThan(60);
  });

  it("a button near the bottom: the menu opens upward so Delete… stays on the screen (it ran to y=938 in 900)", () => {
    const at = menuPlace({ top: 770, bottom: 790, right: 400 }, 1440, 900);
    expect(at.top).toBe(770 - 4 - 152);
    expect(at.top + 152).toBeLessThanOrEqual(770);
  });

  it("a short window with no room either way: held inside the screen's bottom edge", () => {
    const at = menuPlace({ top: 100, bottom: 120, right: 400 }, 1440, 200);
    expect(at.top + 152).toBeLessThanOrEqual(200);
    expect(at.top).toBeGreaterThanOrEqual(8);
  });

  it("never past the screen's right edge either", () => {
    expect(menuPlace({ bottom: 80, right: 2000 }, 1000).left).toBe(1000 - 144 - 8);
  });
});
