import { describe, expect, it, vi } from "vitest";
import { formatChartValue } from "../chart-format";
import { chartFileName, copyChartImage, sourceLine } from "../chart-export";
import { pieSlices, prefersHorizontal, legendItems } from "../chart-figure";
import { suggestKind } from "../chart-commands";
import { EXPORT_PALETTE } from "../chart-palette";
import type { ChartSpec } from "@simplesurface/simpledoc";

const spec = (over: Partial<ChartSpec> = {}): ChartSpec => ({
  kind: "bar",
  title: "Revenue by year",
  categories: ["2023", "2024"],
  series: [{ name: "Revenue", values: [10, 20] }],
  labelCol: 0,
  valueCols: [1],
  unit: null,
  sourceNs: [],
  ...over,
});

describe("formatChartValue", () => {
  it("scales and puts the unit where it reads", () => {
    expect(formatChartValue(16.1e9, "$")).toBe("$16.1B");
    expect(formatChartValue(340e6, null)).toBe("340M");
    expect(formatChartValue(12000, null)).toBe("12K");
    expect(formatChartValue(12.5, "%")).toBe("12.5%");
    expect(formatChartValue(-3.4, "$")).toBe("-$3.4");
    expect(formatChartValue(120, "$M")).toBe("$120M");
    expect(formatChartValue(1500, "units")).toBe("1,500 units");
  });
});

describe("chart export helpers", () => {
  it("builds the source line and file name", () => {
    expect(sourceLine(spec({ sourceNs: [1, 3] }))).toBe("Source: [1], [3]");
    expect(sourceLine(spec())).toBe("");
    expect(chartFileName(spec())).toBe("revenue-by-year.png");
    expect(chartFileName(spec({ title: "" }))).toBe("chart.png");
  });

  const blob = new Blob(["x"], { type: "image/png" });
  it("copies to the clipboard when the browser allows it", async () => {
    const writeImage = vi.fn().mockResolvedValue(undefined);
    const download = vi.fn();
    const out = await copyChartImage(spec(), { writeImage, download }, async () => blob);
    expect(out).toBe("copied");
    expect(download).not.toHaveBeenCalled();
  });
  it("downloads the PNG when the clipboard refuses images", async () => {
    const writeImage = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
    const download = vi.fn();
    const out = await copyChartImage(spec(), { writeImage, download }, async () => blob);
    expect(out).toBe("downloaded");
    expect(download).toHaveBeenCalledWith(blob, "revenue-by-year.png");
  });
  it("throws when the picture itself cannot be made", async () => {
    const writeImage = vi.fn().mockRejectedValue(new Error("no"));
    await expect(
      copyChartImage(spec(), { writeImage, download: vi.fn() }, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
  });
});

describe("figure helpers", () => {
  it("keeps positive pie slices of the first series only", () => {
    const s = spec({
      kind: "pie",
      categories: ["A", "B", "C"],
      series: [{ name: "S", values: [5, -1, null] }],
    });
    expect(pieSlices(s)).toEqual([{ name: "A", value: 5, index: 0 }]);
  });
  it("goes horizontal for many or long category names", () => {
    expect(prefersHorizontal(spec())).toBe(false);
    expect(
      prefersHorizontal(spec({ categories: Array.from({ length: 11 }, (_, i) => `c${i}`) }))
    ).toBe(true);
    expect(
      prefersHorizontal(
        spec({ categories: Array.from({ length: 6 }, () => "A very long category name") })
      )
    ).toBe(true);
  });
  it("shows a legend only for two or more series", () => {
    expect(legendItems(spec(), EXPORT_PALETTE)).toEqual([]);
    const two = spec({
      series: [
        { name: "A", values: [1, 2] },
        { name: "B", values: [3, 4] },
      ],
    });
    expect(legendItems(two, EXPORT_PALETTE).map((l) => l.name)).toEqual(["A", "B"]);
  });
});

describe("suggestKind", () => {
  it("picks line for years and quarters, pie for shares of 100, else bar", () => {
    expect(suggestKind(["2022", "2023", "2024E"], [[1, 2, 3]], null)).toBe("line");
    expect(suggestKind(["Q1 24", "Q2 24", "Q3 24"], [[1, 2, 3]], null)).toBe("line");
    expect(suggestKind(["A", "B", "C"], [[50, 30, 20]], "%")).toBe("pie");
    expect(suggestKind(["A", "B", "C"], [[50, 30, 30]], "%")).toBe("bar");
    expect(suggestKind(["North", "South"], [[1, 2]], null)).toBe("bar");
  });
});
