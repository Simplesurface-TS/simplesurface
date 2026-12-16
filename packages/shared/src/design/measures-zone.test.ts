import { describe, expect, it } from "vitest";
import type { RectEl } from "./elements.js";
import { BODY_BOTTOM, BODY_TOP, FURNITURE } from "./geometry.js";
import type { SlideLayout } from "./layout.js";
import { pageMeasures } from "./measures.js";

const rect = (x: number, y: number, w: number, h: number): RectEl => ({
  kind: "rect",
  box: { x, y, w, h },
  fill: "#000",
});
const layout = (elements: RectEl[]): SlideLayout => ({
  elements,
  overflow: [],
  notes: [],
  keys: [],
  calcs: [],
});

/** The same body (one block over the top 200 pt of the body); a so-what slide adds its strip at the foot. */
const body = [rect(48, BODY_TOP, 864, 200)];
const strip = rect(FURNITURE.sowhat.x, FURNITURE.sowhat.y, FURNITURE.sowhat.w, FURNITURE.sowhat.h);

describe("pageMeasures body zone (DeckMeasures version 2)", () => {
  it("v2 'common': the same body gives the same coverage with and without a so-what line", () => {
    const without = pageMeasures(layout(body), false, "common");
    const withLine = pageMeasures(layout([...body, strip]), true, "common");
    expect(withLine.coverage).toBe(without.coverage);
    expect(withLine.emptyBelowPt).toBe(without.emptyBelowPt);
    expect(without.coverage).toBeGreaterThan(0.5);
  });
  it("v1 'legacy' (the default) scores the same body lower without a so-what: the 1.187 ratio", () => {
    const without = pageMeasures(layout(body), false);
    const withLine = pageMeasures(layout([...body, strip]), true);
    expect(without).toEqual(pageMeasures(layout(body), false, "legacy"));
    expect(withLine.coverage / without.coverage).toBeCloseTo(
      (BODY_BOTTOM.plain - BODY_TOP) / (BODY_BOTTOM.withSowhat - BODY_TOP),
      1
    );
  });
});
