import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "canvas-artifacts.tsx"),
  "utf8"
);

describe("CanvasArtifacts", () => {
  it("uses one canonical trend-line drawing for the remaining line-chart slot", () => {
    expect(source).toContain("function TrendLineDrawing");
    expect(source.match(/<TrendLineDrawing \/>/g)).toHaveLength(1);
  });

  it("does not reintroduce the removed stacked bar drawing", () => {
    expect(source).not.toMatch(/Stacked bar chart|stacked bar|bar chart/i);
  });

  it("uses semantic vignette ids instead of positional slot names", () => {
    expect(source).toContain('id="boxWhisker"');
    expect(source).toContain('id="trendLine"');
    expect(source).not.toMatch(/leftMiddle|rightMiddle|VignetteSlot|VIGNETTE_SLOT_STYLES/);
  });
});
