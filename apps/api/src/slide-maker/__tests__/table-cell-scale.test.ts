/**
 * A table cell or a chart value is only rescaled into a column's (or a chart's) unit when it is that unit (staging,
 * 10 Nov, a deck made from a chat answer on Indian legal spend):
 *  1. "₹52,568 crore" printed as "525.68" under "Reported value (USD billion)", beside USD 2.5 billion and USD 2.49
 *     billion: a rupee figure divided by a dollar column's billion, with no currency check.
 *  2. "₹1,000+ crore" printed as "0.0001" under "Reported revenue (INR crore)": the reader stopped at the "+" and lost
 *     the scale word after it, so the figure read as ₹1,000, then was divided by crore.
 * A number on a slide is literally what its fact says: a figure that does not fit the shared unit prints as written.
 */
import { describe, expect, it } from "vitest";
import { readFigures } from "@simplesurface/shared/figures";
import { checkSlide } from "../checks.js";
import { readFacts, type Facts } from "../facts.js";

const facts = readFacts({
  title: "Legal services in India",
  sources: [
    {
      id: "S1",
      title: "Legal spend",
      publisher: "",
      text:
        "India Inc's legal expenses rose to ₹52,568 crore (~$6.3 billion) in FY24, up 17% from ₹44,920 crore in FY23 [1].\n\n" +
        "Mordor Intelligence sizes the Indian legal services market at USD 2.5 billion [2].\n\n" +
        "Chambers puts it at USD 2.49 billion [3].\n\n" +
        "Top firm revenues:\n\n" +
        "- Khaitan & Co: revenues north of **₹1,100 crore** [4]\n" +
        "- Shardul Amarchand Mangaldas & Co: **₹1,000+ crore** [5]\n" +
        "- Trilegal: from **₹400 crore (2020)** to **approaching ₹1,600 crore (2025)** [6]\n\n" +
        "A junior associate bills ₹7,500 an hour [7].\n\n" +
        "Filing fees run to ₹1,000+ a case [8].\n",
    },
  ],
});

const refOf = (f: Facts, written: string) => {
  const hit = [...f.figures.values()].find((x) => x.written === written);
  if (!hit)
    throw new Error(
      `no figure written "${written}": ${[...f.figures.values()].map((x) => x.written).join(" | ")}`
    );
  return hit.key;
};

function drawn(block: Record<string, unknown>) {
  const res = checkSlide({ skeleton: "full", headline: "Legal spend", blocks: [block] }, facts, {
    section: "x",
    page: null,
    summary: false,
  });
  expect(res.check?.layout, JSON.stringify(res.check?.failures)).toBeTruthy();
  const els = res.check!.layout!.elements as {
    kind: string;
    runs?: { text: string }[];
    marks?: { kind: string; runs?: { text: string }[] }[];
    spec?: { data: { values: number[] }[] };
  }[];
  const text = (e: { runs?: { text: string }[] }) =>
    (e.runs ?? [])
      .map((r) => r.text)
      .join("")
      .replace(/\s/g, " ");
  const chart = els.find((e) => e.kind === "chart");
  return {
    all: JSON.stringify(els).replace(/\u00a0/g, " "),
    labels: (chart?.marks ?? []).filter((m) => m.kind === "text").map(text),
    values: chart?.spec?.data.map((d) => d.values) ?? [],
  };
}

describe("the number reader keeps a scale word after a '+'", () => {
  it("'₹1,000+ crore' is ₹1,000 crore and more, not ₹1,000", () => {
    for (const written of ["₹1,000+ crore", "₹1,000 + crore", "₹1,000-plus crore"]) {
      const [f] = readFigures(written, { every: true });
      expect(f, written).toBeDefined();
      expect(f!.value, written).toBe(1e10);
      expect(f!.qualifier, written).toBe("over");
      expect(f!.raw, written).toBe(written);
    }
  });

  it("a '+' with no scale word after it reads as before", () => {
    const [a] = readFigures("₹1,000+ in fees", { every: true });
    expect(a!.value).toBe(1000);
    expect(a!.raw).toBe("₹1,000+");
    const [b] = readFigures("₹1,000 crore+", { every: true });
    expect(b!.value).toBe(1e10);
    expect(b!.qualifier).toBe("over");
  });
});

describe("a table column rescales only the cells that are its unit", () => {
  it("₹52,568 crore is never printed as 525.68 under 'USD billion'", () => {
    const d = drawn({
      type: "table",
      title: "Legal services estimates versus corporate legal spend",
      columns: ["Reported value"],
      rows: [
        { label: "Mordor", cells: [{ ref: refOf(facts, "USD 2.5 billion") }] },
        { label: "Chambers", cells: [{ ref: refOf(facts, "USD 2.49 billion") }] },
        { label: "Corporate legal spend", cells: [{ ref: refOf(facts, "₹52,568 crore") }] },
      ],
    });
    expect(d.all).not.toContain("525.68");
    expect(d.all).not.toContain("(USD billion)");
    expect(d.all).toContain("₹52,568 crore");
    expect(d.all).toContain("USD 2.5 billion");
    expect(d.all).toContain("USD 2.49 billion");
  });

  it("₹1,000+ crore is never printed as 0.0001 under 'INR crore'", () => {
    const d = drawn({
      type: "table",
      title: "Reported firm revenue indications",
      columns: ["Reported revenue"],
      rows: [
        { label: "Trilegal", cells: [{ ref: refOf(facts, "₹1,600 crore") }] },
        { label: "Khaitan", cells: [{ ref: refOf(facts, "₹1,100 crore") }] },
        { label: "Shardul", cells: [{ ref: refOf(facts, "₹1,000+ crore") }] },
      ],
    });
    expect(d.all).not.toContain("0.0001");
    // The "+" is part of the figure: the cell keeps it, as written.
    expect(d.all).toContain("₹1,000+ crore");
  });

  it("a '₹1,000+' with no scale is never printed as 0.0001 under 'INR crore' (the 10 Nov cell, reader aside)", () => {
    const d = drawn({
      type: "table",
      title: "Reported firm revenue indications",
      columns: ["Reported revenue"],
      rows: [
        { label: "Trilegal", cells: [{ ref: refOf(facts, "₹1,600 crore") }] },
        { label: "Khaitan", cells: [{ ref: refOf(facts, "₹1,100 crore") }] },
        { label: "Filing fee", cells: [{ ref: refOf(facts, "₹1,000+") }] },
      ],
    });
    expect(d.all).not.toContain("0.0001");
    expect(d.all).toContain("₹1,000+");
  });

  it("a figure with no scale word is never divided by the column's crore", () => {
    const d = drawn({
      type: "table",
      title: "Fees",
      columns: ["Reported"],
      rows: [
        { label: "Trilegal", cells: [{ ref: refOf(facts, "₹1,600 crore") }] },
        { label: "Khaitan", cells: [{ ref: refOf(facts, "₹1,100 crore") }] },
        { label: "Associate, an hour", cells: [{ ref: refOf(facts, "₹7,500") }] },
      ],
    });
    expect(d.all).not.toContain("0.00000075");
    expect(d.all).not.toContain("(INR crore)");
    expect(d.all).toContain("₹7,500");
    expect(d.all).toContain("₹1,600 crore");
  });

  it("a column of one currency and scale still takes its unit into the header (unchanged)", () => {
    const d = drawn({
      type: "table",
      title: "Firm revenue",
      columns: ["Reported revenue"],
      rows: [
        { label: "Trilegal", cells: [{ ref: refOf(facts, "₹1,600 crore") }] },
        { label: "Khaitan", cells: [{ ref: refOf(facts, "₹1,100 crore") }] },
        { label: "FY23 spend", cells: [{ ref: refOf(facts, "₹44,920 crore") }] },
      ],
    });
    expect(d.all).toContain("Reported revenue (INR crore)");
    expect(d.all).toContain('"text":"1,600"');
    expect(d.all).toContain('"text":"44,920"');
  });
});

describe("a chart never plots a figure in another currency on its axis (unchanged: V5 already refuses it)", () => {
  it("₹52,568 crore beside USD billions is refused, never drawn as 525.68", () => {
    const res = checkSlide(
      {
        skeleton: "full",
        headline: "Legal spend",
        blocks: [
          {
            type: "bar_ranked",
            title: "Legal market",
            items: [
              { label: "Mordor", value: { ref: refOf(facts, "USD 2.5 billion") } },
              { label: "Chambers", value: { ref: refOf(facts, "USD 2.49 billion") } },
              { label: "Corporate legal spend", value: { ref: refOf(facts, "₹52,568 crore") } },
            ],
          },
        ],
      },
      facts,
      { section: "x", page: null, summary: false }
    );
    expect(res.ok).toBe(false);
    expect(res.failures.join(" ")).toMatch(/mixes measures/);
  });

  it("₹1,000+ crore beside ₹ crores is refused, never drawn as 0.0001", () => {
    // A figure written with a "+" carries no measure of its own on the drawing side (report-numbers readCell takes the
    // "+" for words after the figure), so V5 refuses it beside ₹ crores; it is never plotted.
    for (const written of ["₹1,000+ crore", "₹1,000+"]) {
      const res = checkSlide(
        {
          skeleton: "full",
          headline: "Firm revenue",
          blocks: [
            {
              type: "bar_ranked",
              title: "Firm revenue",
              items: [
                { label: "Trilegal", value: { ref: refOf(facts, "₹1,600 crore") } },
                { label: "Khaitan", value: { ref: refOf(facts, "₹1,100 crore") } },
                { label: "Shardul", value: { ref: refOf(facts, written) } },
              ],
            },
          ],
        },
        facts,
        { section: "x", page: null, summary: false }
      );
      expect(res.ok, written).toBe(false);
      expect(res.failures.join(" "), written).toMatch(/mixes measures/);
      expect(JSON.stringify(res.check?.layout ?? null), written).not.toContain("0.0001");
    }
  });
});
