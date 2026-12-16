/** Wave 1 batch 1, C2: figures are extracted at the evidence boundary. */
import { describe, expect, it } from "vitest";
import { addPassage, calcSource, fileSource, newEvidence, webSource } from "../evidence.js";
import { EXTRACTOR_VERSION } from "../numbers.js";

const page = [
  "# Annual report",
  "",
  "Net sales grew to $193.7 billion in fiscal 2026, up 114% on the year.",
  "",
  "Operating cost was Rs 11,49,307 crore in the same period.",
  "",
  "| Segment | FY2026 (USD billion) |",
  "|---|---|",
  "| Data Center | 130.5 |",
].join("\n");

describe("a shown passage", () => {
  it("is read the moment it is added, from its raw text, under the id S3.2#offset", () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/a" });
    addPassage(ev, src, "Intro line.");
    const p = addPassage(ev, src, "Revenue reached $193.7 billion in 2025.\nCosts were 12% lower.");
    expect(p.id).toBe("S1.2");
    expect(ev.figures.map((f) => f.id)).toEqual([
      `S1.2#${ev.figures[0]!.at}`,
      `S1.2#${ev.figures[1]!.at}`,
    ]);
    expect(ev.figures[0]).toMatchObject({
      value: 193.7e9,
      unit: "$",
      passage: "S1.2",
      sourceId: "S1",
      how: "read",
    });
    // The newline is still there when the second sentence is read.
    expect(ev.figures[1]).toMatchObject({ value: 12, unit: "%" });
    expect(ev.index.find(193.7e9, 1e6)).toHaveLength(1);
  });

  it("keeps a markdown table a table when the passage keeps its lines", () => {
    const ev = newEvidence();
    const src = fileSource(ev, "f1", "report.xlsx");
    addPassage(ev, src, "| Region | Sales (INR crore) |\n|---|---|\n| North | 1,200 |", {
      keepLines: true,
    });
    expect(ev.figures).toHaveLength(1);
    expect(ev.figures[0]).toMatchObject({ value: 1200 * 1e7, unit: "₹", how: "file" });
    expect(ev.figures[0]!.cell).toMatchObject({ row: "North" });
  });

  it("a search highlight is how: search", () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/a" });
    addPassage(ev, src, "Sales were $5 million in 2024.", { how: "search" });
    expect(ev.figures[0]!.how).toBe("search");
  });

  it("a passage added twice is read once", () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/a" });
    addPassage(ev, src, "Sales were $5 million in 2024.");
    addPassage(ev, src, "Sales  were $5 million\nin 2024.");
    expect(ev.figures).toHaveLength(1);
  });
});

describe("a whole page", () => {
  it("is kept, read in the background, and in the record once settled", async () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/report", title: "Annual report" });
    ev.setPage(src.id, page, { state: "full" });
    expect(ev.pages[src.id]).toMatchObject({ state: "full" });
    await ev.settled();
    const vals = ev.figures.map((f) => f.value);
    expect(vals).toContain(193.7e9);
    expect(vals).toContain(11_49_307 * 1e7);
    expect(ev.figures.every((f) => f.id.startsWith(`${src.id}@`))).toBe(true);
    const cell = ev.figures.find((f) => f.cell)!;
    expect(cell).toMatchObject({ value: 130.5e9, unit: "$" });
    expect(ev.index.find(130.5e9, 1e6)).toHaveLength(1);
    const ledger = ev.ledger(src.id)!;
    expect(ledger).toMatchObject({
      sourceId: src.id,
      state: "full",
      chars: page.length,
      extractor: EXTRACTOR_VERSION,
    });
    expect(ledger.head).toMatchObject({ title: "Annual report", h1: "Annual report" });
  });

  it("replaces the passages' own figures with the page's, tagged with the passage", async () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/report" });
    const p = addPassage(
      ev,
      src,
      "Net sales grew to $193.7 billion in fiscal 2026, up 114% on the year."
    );
    expect(ev.figures.every((f) => f.id.startsWith("S1.1#"))).toBe(true);
    ev.setPage(src.id, page, { state: "full" });
    await ev.settled();
    expect(ev.figures.some((f) => f.id.includes("#"))).toBe(false);
    const sales = ev.figures.find((f) => f.value === 193.7e9)!;
    expect(sales.passage).toBe(p.id);
    // Nothing is duplicated.
    expect(ev.figures.filter((f) => f.value === 193.7e9)).toHaveLength(1);
  });

  it("tags the page's figures when a passage is added after the page is read", async () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/report" });
    ev.setPage(src.id, page, { state: "full" });
    await ev.settled();
    const before = ev.figures.length;
    const p = addPassage(ev, src, "Operating cost was Rs 11,49,307 crore in the same period.");
    expect(ev.figures).toHaveLength(before);
    expect(ev.figures.find((f) => f.value === 11_49_307 * 1e7)!.passage).toBe(p.id);
  });

  it("a fuller page replaces a shorter one and a shorter never replaces a fuller", async () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/report" });
    ev.setPage(src.id, "Sales were $5 million.", { state: "cut" });
    ev.setPage(src.id, page, { state: "full" });
    await ev.settled();
    expect(ev.figures.find((f) => f.value === 5e6)).toBeUndefined();
    expect(ev.pages[src.id]!.state).toBe("full");
    ev.setPage(src.id, "Sales were $5 million.", { state: "cut" });
    await ev.settled();
    expect(ev.pages[src.id]!.state).toBe("full");
  });

  it("does not block: setPage returns at once and a long page yields to the loop", async () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/long" });
    const long = Array.from(
      { length: 700 },
      (_, i) => `Sales were $${i + 100} million. ${"words ".repeat(50)}`
    ).join("\n\n");
    let ticks = 0;
    const t = setInterval(() => ticks++, 0);
    ev.setPage(src.id, long, { state: "full" });
    expect(ev.figures).toHaveLength(0);
    await ev.settled();
    clearInterval(t);
    expect(ev.figures).toHaveLength(700);
    expect(ticks).toBeGreaterThan(0);
  });
});

describe("a long passage read in slices", () => {
  // Over the 1,400-character limit a passage is read in the background, so it can land after the page that holds it.
  const long = `Net sales grew to $193.7 billion in fiscal 2026. ${"Filler words about the year. ".repeat(60)}Profit was $41.25 billion.`;

  it("leaves no duplicate figures when the page was reconciled first", async () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/long-passage" });
    ev.setPage(
      src.id,
      `# Report

${long}

Costs were $4 billion.`,
      { state: "full" }
    );
    const p = addPassage(ev, src, long);
    expect(long.length).toBeGreaterThan(1_400);
    await ev.settled();
    expect(ev.figures.filter((f) => f.value === 193.7e9)).toHaveLength(1);
    expect(ev.figures.filter((f) => f.value === 41.25e9)).toHaveLength(1);
    // The page's own figures, tagged with the passage they sit in.
    expect(ev.figures.find((f) => f.value === 193.7e9)).toMatchObject({ passage: p.id });
    expect(ev.figures.some((f) => f.id.includes("#"))).toBe(false);
    expect(new Set(ev.figures.map((f) => f.id)).size).toBe(ev.figures.length);
  });

  it("a record that arrives twice is in the store once", () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/twice" });
    addPassage(ev, src, "Revenue reached $193.7 billion in 2025.");
    const again = ev.figures.map((f) => ({ ...f }));
    ev.addFigures(again);
    expect(ev.figures).toHaveLength(1);
  });
});

describe("a calculation", () => {
  it("is a figure with its operands found by lookup", () => {
    const ev = newEvidence();
    const src = webSource(ev, { url: "https://example.com/a" });
    addPassage(ev, src, "Revenue was Rs 11,49,307 crore; the rate was 83.5 INR per USD.");
    const c = calcSource(ev, {
      expression: "11,49,307 / 83.5",
      result: "13,764.1",
      label: "revenue in USD crore",
      unit: "USD crore",
    });
    const f = ev.figures.find((x) => x.id === c.id)!;
    expect(f).toMatchObject({ how: "calculate", sourceId: "C1", value: 13_764.1e7, unit: "$" });
    expect(f.derived!.expression).toBe("11,49,307 / 83.5");
    expect(f.derived!.operands).toHaveLength(2);
    expect(f.derived!.operands.every((id) => id.startsWith("S1.1#"))).toBe(true);
  });
});
