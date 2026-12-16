import { describe, expect, it } from "vitest";
import { extractNumbers } from "../extract.js";

const A = "https://example.org/a";
const B = "https://example.org/b";

describe("free-form extract: numbers, sentences, citations", () => {
  it("reads scale, per cent, currency and period from the sentence", () => {
    const md = [
      `Electric two-wheeler sales reached 11.5 lakh units in FY25, up 21% on FY24 ([Mercom](${A})).`,
      `The PM E-DRIVE scheme has an outlay of ₹10,900 crore ([PIB](${B})).`,
    ].join(" ");
    const ns = extractNumbers(md);
    expect(ns.map((n) => n.written)).toEqual(["11.5 lakh", "21%", "₹10,900 crore"]);
    const [sales, growth, outlay] = ns;
    expect(sales!.value).toBe(1_150_000);
    expect(sales!.unit).toBe("units");
    expect(sales!.period).toBe("FY2025");
    expect(sales!.citations.map((c) => c.url)).toEqual([A]);
    expect(growth!.percent).toBe("%");
    expect(outlay!.value).toBe(109_000_000_000);
    expect(outlay!.currency).toBe("INR");
    expect(outlay!.citations).toEqual([{ url: B, title: "PIB", from: "sentence" }]);
    expect(md.slice(outlay!.start, outlay!.end)).toBe("₹10,900 crore");
  });

  it("skips years, fiscal-year codes, names and dates; never numbers in links or headings", () => {
    const md = [
      "## 2. Market size in 2024",
      "",
      `On 31 March 2025 the Ola S1 Pro and E2W makers sold 1.2 million units in FY2024-25 ([SMEV 2025 report 7](${A})).`,
    ].join("\n");
    expect(extractNumbers(md).map((n) => n.written)).toEqual(["1.2 million"]);
  });

  it("a citation after the full stop belongs to the sentence before it", () => {
    const md = `Sales rose 40% in 2023. ([Vahan](${A})) Prices fell 5% in 2024. ([Mercom](${B}))`;
    const ns = extractNumbers(md);
    expect(ns.map((n) => n.citations[0]?.url)).toEqual([A, B]);
  });

  it("an uncited sentence borrows the paragraph's next citation, then the previous one", () => {
    const md = `Sales were 9.5 lakh in FY24. They rose to 11.5 lakh in FY25 ([A](${A})).\n\nOla held 30% share. TVS held 21%.`;
    const ns = extractNumbers(md);
    expect(ns[0]!.citations).toEqual([{ url: A, title: "A", from: "paragraph" }]);
    expect(ns[1]!.citations[0]!.from).toBe("sentence");
    expect(ns[2]!.citations).toEqual([]);
  });

  it("maps numbered references through the sources list", () => {
    const md = "Penetration reached 6.1% in FY25 [2]. Charging stations numbered 29,277 [1, 2].";
    const ns = extractNumbers(md, [{ url: A, title: "a" }, { url: B }]);
    expect(ns[0]!.citations.map((c) => c.url)).toEqual([B]);
    expect(ns[1]!.citations.map((c) => c.url)).toEqual([A, B]);
    expect(ns[1]!.value).toBe(29277);
  });

  it("table cells take their column header's period and scale, and the table's citation", () => {
    const md = [
      "E2W sales (lakh units)",
      "",
      "| Year | FY2024 | FY2025 |",
      "|---|---|---|",
      "| Sales | 9.5 | 11.5 |",
      "| Share (%) | 5.1 | 6.1 |",
      "",
      `Source: [Vahan](${A})`,
      "",
      "## References",
      `- [Vahan 2025](${A}) 12 pages`,
    ].join("\n");
    const ns = extractNumbers(md);
    expect(ns.map((n) => [n.numeral, n.period, n.value])).toEqual([
      ["9.5", "FY2024", 950_000],
      ["11.5", "FY2025", 1_150_000],
      ["5.1", "FY2024", 5.1],
      ["6.1", "FY2025", 6.1],
    ]);
    expect(ns[3]!.percent).toBe("%");
    expect(ns[0]!.inTable).toBe(true);
    expect(ns[0]!.citations).toEqual([{ url: A, title: "Vahan", from: "table" }]);
  });

  it("keeps ranges, negatives and qualifiers", () => {
    const md = `Margins were about -3.5% while growth of 10–12% is expected ([A](${A})).`;
    const ns = extractNumbers(md);
    expect(ns.map((n) => [n.numeral, n.magnitude, n.qualifier])).toEqual([
      ["3.5", -3.5, "approx"],
      ["10", 10, "none"],
      ["12", 12, "none"],
    ]);
  });

  it("a date is not the period; a month is never compared", () => {
    const md = `Sales grew to 1.35 million units in FY26 as of March 29, 2026 ([A](${A})).`;
    expect(extractNumbers(md)[0]!.period).toBe("FY2026");
    const m = `Ola sold 344,009 units between April 2024 and March 2025 ([A](${A})).`;
    expect(extractNumbers(m)[0]!.period).toBeUndefined();
  });

  it("a period joined by 'in' after the figure wins a tie", () => {
    const md = `Share rose from 6.1% in FY2025 to 6.5% in FY2026 ([A](${A})).`;
    expect(extractNumbers(md).map((n) => n.period)).toEqual(["FY2025", "FY2026"]);
  });

  it("a hyphenated scale word counts: Rs 11,500-crore", () => {
    const n = extractNumbers(`FAME II had a Rs 11,500-crore outlay ([A](${A})).`)[0]!;
    expect([n.written, n.value, n.currency]).toEqual(["Rs 11,500-crore", 115_000_000_000, "INR"]);
  });

  it("a long paragraph above a table is not its caption; a units header decides", () => {
    const md = [
      "Penetration rose to 6.6% in FY2026 while sales grew by more than a fifth on the year before, according to the industry data we read.",
      "",
      "| Fiscal year | E2W sales (units) | Penetration (%) |",
      "|---|---|---|",
      `| FY2022 | 2,79,943 | 1.78% | [J](${A}) |`,
    ].join("\n");
    const ns = extractNumbers(md).filter((n) => n.inTable);
    expect(ns.map((n) => [n.numeral, n.percent ?? null, n.factor])).toEqual([
      ["2,79,943", null, 1],
      ["1.78", "%", 1],
    ]);
    expect(ns[0]!.context).toContain("E2W sales (units)");
  });

  it("keeps a number with any glued unit or scale; skips only ordinals and names", () => {
    const md = `The market was $34.07b in 2024, 40pc chained, 5GW of solar, 2B visits ([A](${A})). The 3rd-largest 2W maker sells 5G phones ([A](${A})).`;
    expect(extractNumbers(md).map((n) => n.written)).toEqual(["$34.07b", "40pc", "5", "2B"]);
    expect(extractNumbers(md)[0]!.value).toBeCloseTo(34.07e9, 0);
  });
});
