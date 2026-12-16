/**
 * Every chart in a written .pptx stays inside the chart schema's ranges, or PowerPoint won't open the file without
 * "Open and Repair" (14 Nov: a 2-bar ranked bar on a slide with no so-what wrote <c:gapWidth val="558"/>; the schema's
 * ST_GapAmount is 0–500%, ST_Overlap −100–100%).
 */
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { SlideLayout } from "@simplesurface/shared/design";
import { checkSlide } from "../checks.js";
import { readFacts } from "../facts.js";
import { schemaOptions } from "../../simpleslides/pptx-draw.js";
import { buildPptx } from "../pptx.js";
import { chartFromTable } from "../table-chart.js";

/** Each chart part's gap width and overlap, as written. */
function chartRanges(pptx: Buffer): { gap: number[]; overlap: number[] } {
  const out = { gap: [] as number[], overlap: [] as number[] };
  for (const [name, bytes] of Object.entries(unzipSync(new Uint8Array(pptx)))) {
    if (!/^ppt\/charts\/chart\d+\.xml$/.test(name)) continue;
    const xml = Buffer.from(bytes).toString("utf8");
    for (const m of xml.matchAll(/<c:gapWidth val="(-?\d+)"\/>/g)) out.gap.push(Number(m[1]));
    for (const m of xml.matchAll(/<c:overlap val="(-?\d+)"\/>/g)) out.overlap.push(Number(m[1]));
  }
  return out;
}

describe("charts PowerPoint opens", () => {
  it("a 2-bar ranked bar on a full-width slide with no so-what writes a gap of at most 500", async () => {
    const two = readFacts({
      title: "Lithium-ion",
      sources: [
        {
          id: "R1",
          title: "1 · Shipments",
          publisher: "Battery report",
          text:
            "## Shipments\n\nLithium-ion battery shipments by region, 2024\n\n" +
            "| Region | Shipments (GWh) |\n| --- | --- |\n| China | 1,215 |\n| Rest of world | 330 |\n",
        },
      ],
    });
    const made = chartFromTable(two, "R1.t1", { title: "Shipments" });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect((made.block as { items: unknown[] }).items).toHaveLength(2);
    const slide = {
      skeleton: "full",
      headline: "China ships most of the world's cells",
      blocks: [made.block],
      facts: made.facts,
      from: ["R1.t1"],
    };
    const res = checkSlide(slide, two, { section: "Shipments", page: null, summary: false });
    const layout = res.check!.layout!;
    // The block itself asks for at most 500 (charts.ts barRanked; it asked 558 before), and the file holds to it.
    for (const e of layout.elements)
      if (e.kind === "chart")
        expect(
          (e.spec.options as { barGapWidthPct?: number }).barGapWidthPct ?? 0
        ).toBeLessThanOrEqual(500);
    const r = chartRanges(await buildPptx([{ layout }], { title: "t" }));
    expect(r.gap.length).toBeGreaterThan(0);
    for (const g of r.gap) expect(g).toBeLessThanOrEqual(500);
    for (const g of r.gap) expect(g).toBeGreaterThanOrEqual(0);
    for (const o of r.overlap) expect(Math.abs(o)).toBeLessThanOrEqual(100);
  });

  it("whatever a block asks for, the file's gap is 0–500 and its overlap −100–100", async () => {
    expect(schemaOptions({ barGapWidthPct: 558, barOverlapPct: -150, x: 1 })).toEqual({
      barGapWidthPct: 500,
      barOverlapPct: -100,
      x: 1,
    });
    expect(schemaOptions({ barGapWidthPct: -5, barOverlapPct: 120 })).toEqual({
      barGapWidthPct: 0,
      barOverlapPct: 100,
    });
    expect(schemaOptions({ showLegend: true })).toEqual({ showLegend: true });
    const layout = {
      elements: [
        {
          kind: "chart",
          box: { x: 40, y: 100, w: 400, h: 300 },
          plot: { x: 60, y: 120, w: 360, h: 260 },
          spec: {
            type: "bar",
            data: [{ name: "A", labels: ["x", "y"], values: [1, 2] }],
            options: { barDir: "bar", barGapWidthPct: 900, barOverlapPct: -150 },
          },
          marks: [],
        },
      ],
    } as unknown as SlideLayout;
    const r = chartRanges(await buildPptx([{ layout }], { title: "t" }));
    expect(r.gap).toEqual([500]);
    expect(r.overlap).toEqual([-100]);
  });
});
