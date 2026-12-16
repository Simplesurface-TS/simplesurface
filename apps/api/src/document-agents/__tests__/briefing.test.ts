/** The report snapshot and the briefing a document sub-agent reads (DOC-ENGINE.md §3). */
import { describe, expect, it } from "vitest";
import { briefingOf } from "../briefing.js";
import { snapshotOf } from "./helpers.js";

describe("takeSnapshot", () => {
  const s = snapshotOf();

  it("reads the title, the aim line, the parts and the Sources", () => {
    expect(s.title).toBe("Coffee pods, Germany");
    expect(s.aim).toBe("For the category director. Should we launch, and with whom.");
    expect(s.parts.map((p) => p.where)).toEqual([
      "1 · Market size",
      "2 · Suppliers",
      "3 · Pricing",
    ]);
    expect(s.sources).toEqual([
      {
        n: 1,
        title: "Euromonitor: coffee pods in Germany 2025",
        url: "https://example.com/euromonitor",
      },
      { n: 2, title: "Retail price check, May 2025", url: "https://example.com/prices" },
    ]);
    // Saved as JSON with the job and read back the same.
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });

  it("tells a part with material from one that still says To come", () => {
    expect(s.parts.map((p) => p.hasMaterial)).toEqual([true, false, true]);
    expect(s.parts[1]!.words).toBe(0);
    expect(s.parts[0]!.tables).toBe(1);
  });

  it("keeps each part's block ids, so a chart still finds its table", () => {
    expect(s.parts.every((p) => p.sid.length > 0)).toBe(true);
    expect(s.parts[0]!.markdown).toContain("<!-- ss {");
  });

  it("keeps the Sources section out of the parts", () => {
    expect(s.parts.some((p) => /Sources/.test(p.markdown))).toBe(false);
    expect(s.sourcesMarkdown).toMatch(/^## Sources/);
  });

  it("reads an empty report as no parts and no aim", () => {
    const empty = snapshotOf("");
    expect(empty.parts).toEqual([]);
    expect(empty.aim).toBeNull();
    expect(empty.title).toBe("Coffee pods");
  });
});

describe("briefingOf", () => {
  const s = snapshotOf();

  it("leaves out the parts that say To come when the format asks, and says so", () => {
    const b = briefingOf(s, { skipEmptyParts: true });
    expect(b.parts.map((p) => p.where)).toEqual(["1 · Market size", "3 · Pricing"]);
    expect(b.leftOut).toEqual(["2 · Suppliers"]);
    expect(b.markdown).not.toContain("To come");
    expect(b.text).toContain("NOT WRITTEN YET (left out): 2 · Suppliers");
  });

  it("keeps the whole report otherwise", () => {
    const b = briefingOf(s, { skipEmptyParts: false });
    expect(b.parts).toHaveLength(3);
    expect(b.markdown).toContain("To come");
    expect(b.markdown).toContain("## Sources");
  });

  it("gives every figure a ref with its value, sentence and citations; uncited figures are not confirmed", () => {
    const b = briefingOf(s, { skipEmptyParts: true });
    expect(b.figures.map((f) => f.ref)).toEqual(["F1", "F2", "F3", "F4", "F5"]);
    expect(b.figures[0]).toMatchObject({
      where: "1 · Market size",
      text: "€1.9B",
      value: 1.9e9,
      period: "2025",
      citations: [1],
      confirmed: true,
    });
    expect(b.figures[1]).toMatchObject({ text: "21%", confirmed: false });
    expect(b.text).toContain(
      'F1 · 1 · Market size · €1.9B · 2025 · [1] — "The German coffee pod market'
    );
  });

  it("counts the words of what goes in, aim included, and strips block ids for the model", () => {
    const b = briefingOf(s, { skipEmptyParts: true });
    expect(b.words).toBe(10 + 30 + 16);
    expect(b.tables).toBe(1);
    expect(b.plainMarkdown).not.toContain("<!-- ss");
  });
});
