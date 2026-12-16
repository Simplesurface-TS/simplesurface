import { describe, expect, it } from "vitest";
import {
  dropUnsupportedNumbers,
  fixHeadings,
  keepConflicts,
  leftOutLine,
  linkCitations,
  numbersIn,
} from "../guards.js";

describe("dropUnsupportedNumbers", () => {
  const material = "The global EV market reached $18.2B in 2025 [1]. BYD sold 4,300,000 cars.";
  it("drops a sentence whose figure is in neither the material nor the section", () => {
    const md = "The market reached $18.2B in 2025 [1]. It will reach $40B by 2030.";
    const out = dropUnsupportedNumbers(md, [material]);
    expect(out.markdown).toBe("The market reached $18.2B in 2025 [1].");
    expect(out.removed).toBe(1);
  });

  it("matches numbers whatever their thousands separators, and ignores citation numbers and single digits", () => {
    const md = "BYD sold 4300000 cars [[12]](https://x.com/1999). Three of 5 makers grew.";
    expect(dropUnsupportedNumbers(md, [material]).removed).toBe(0);
  });

  it("compares figures by value with scale and unit, however they are written", () => {
    const src = "Spend was $16.1B in 2024 and 12% of it went to inference.";
    for (const ok of [
      "$16.1 billion",
      "16,100 million dollars",
      "US$16.1bn",
      "16.1bn",
      "USD 16,100m",
    ])
      expect(dropUnsupportedNumbers(`It reached ${ok}.`, [src]).removed, ok).toBe(0);
    expect(dropUnsupportedNumbers("It reached $16.2B.", [src]).removed).toBe(1);
    expect(dropUnsupportedNumbers("It reached 16.1%.", [src]).removed).toBe(1); // a share is not dollars
    expect(dropUnsupportedNumbers("Twelve percent: 12 percent.", [src]).removed).toBe(0);
    expect(dropUnsupportedNumbers("The H100 and Q3 results.", [src]).removed).toBe(0); // names, not figures
  });

  it("says what was left out", () => {
    const out = dropUnsupportedNumbers("Known $16.1B [1]. Made up $99B [[2]](https://x.com).", [
      "$16.1B",
    ]);
    expect(out.removedTexts).toEqual(["Made up $99B [[2]](https://x.com)."]);
    expect(leftOutLine(out.removedTexts[0]!)).toBe(
      "Left out: Made up $99B [2]. (this figure isn't in the sources)"
    );
  });

  it("drops a table row with an invented figure, keeping header and separator", () => {
    const md = "| Year | Size |\n|---|---|\n| 2025 | $18.2B |\n| 2026 | $21B |";
    expect(dropUnsupportedNumbers(md, [material]).markdown).toBe(
      "| Year | Size |\n|---|---|\n| 2025 | $18.2B |"
    );
  });

  it("reads numbers without markup", () => {
    expect(numbersIn("x [3] [1, 2] \\[[4](https://a.com/55)\\] 16.10 and 4,200")).toEqual([
      "16.1",
      "4200",
    ]);
  });
});

describe("fixHeadings", () => {
  it("never repeats the document title and drops the leading heading of a section body", () => {
    const md = "# EV Market Report\n\n## Market size\n\nText.\n\n# Detail\n\nMore.";
    expect(fixHeadings(md, { docTitle: "EV Market Report", dropLeadingHeading: true })).toBe(
      "Text.\n\n## Detail\n\nMore."
    );
  });
});

describe("linkCitations", () => {
  const urls = new Map([
    [1, "https://a.com/x"],
    [2, "https://b.com/y (2)"],
  ]);
  it("turns every marker into [n] links to the incoming urls and drops unknown numbers", () => {
    const out = linkCitations("A [1]. B [1, 2]. C [7]. D [[2]](https://old.example).", urls);
    expect(out.markdown).toBe(
      "A [[1]](https://a.com/x). B [[1]](https://a.com/x), [[2]](https://b.com/y%20%282%29). C. D [[2]](https://b.com/y%20%282%29)."
    );
    expect(out.cited).toEqual([1, 2]);
  });

  it("leaves years in brackets alone when they are not a source", () => {
    expect(linkCitations("In [2024] sales grew [1].", urls).markdown).toBe(
      "In [2024] sales grew [[1]](https://a.com/x)."
    );
  });
});

describe("keepConflicts", () => {
  const section = "The global EV market was worth $16.1B in 2025 \\[[1](https://iea.org)\\].";
  const material = "The global EV market reached $18.2B in 2025 [3].";
  it("keeps a conflict whose values are literally in the section and the material, with their citations", () => {
    expect(keepConflicts([{ existing: "$16.1B", incoming: "$18.2B" }], section, material)).toEqual({
      existing: { value: "$16.1B", cite: 1 },
      incoming: { value: "$18.2B", cite: 3 },
    });
  });

  it("drops conflicts the model made up", () => {
    expect(keepConflicts([{ existing: "$15B", incoming: "$18.2B" }], section, material)).toBeNull();
    expect(keepConflicts([{ existing: "$16.1B", incoming: "$19B" }], section, material)).toBeNull();
    expect(
      keepConflicts([{ existing: "$16.1B", incoming: "$16.1B" }], section, material)
    ).toBeNull();
  });
});

describe("report sentences on the shared reader (wave 1 batch 1, C8)", () => {
  const keeps = (sentence: string, material: string) =>
    dropUnsupportedNumbers(sentence, [material]).removed === 0;

  it("a signed figure is backed only by its sign: -5% is not 5%", () => {
    expect(keeps("Profit fell −5% on the year [1].", "Profit moved −5% last year.")).toBe(true);
    expect(keeps("Profit rose 5% on the year [1].", "Profit moved −5% last year.")).toBe(false);
  });

  it("percentage points are their own unit", () => {
    expect(keeps("Margins rose by 2.5 pp [1].", "Margins rose by 2.5 percentage points.")).toBe(
      true
    );
    expect(keeps("Margins rose by 2.5% [1].", "Margins rose by 2.5 percentage points.")).toBe(
      false
    );
  });

  it("Indian grouping is the same number: Rs 11,49,307 crore is 1,149,307 crore", () => {
    expect(keeps("Sales were Rs 11,49,307 crore in FY25 [1].", "Sales: Rs 1,149,307 crore.")).toBe(
      true
    );
    expect(keeps("Sales were Rs 11,59,307 crore in FY25 [1].", "Sales: Rs 1,149,307 crore.")).toBe(
      false
    );
  });

  it("a conflict needs both values for the same period, read from their records", () => {
    const section = "Revenue was $16.1B in FY2025.";
    expect(
      keepConflicts(
        [{ existing: "$16.1B", incoming: "$18.2B" }],
        section,
        "Revenue was $18.2B in FY2025."
      )
    ).not.toBeNull();
    expect(
      keepConflicts(
        [{ existing: "$16.1B", incoming: "$18.2B" }],
        section,
        "Revenue was $18.2B in FY2026."
      )
    ).toBeNull();
  });
});

describe("sourceable: a forecast year label is a label, never a figure that needs a source", () => {
  it("2030E, 2030F and FY2030 in a table's first column are kept", async () => {
    const { readFigures } = await import("../../numbers.js");
    const { sourceable } = await import("../guards.js");
    for (const cell of ["2030", "2030E", "2030F", "2030P", "FY2030", "FY2030E"]) {
      const f = readFigures(cell, { every: true });
      for (const x of f) expect(sourceable(x), cell).toBe(false);
    }
    // A scaled number that looks like a year stays a figure.
    for (const x of readFigures("2030 million", { every: true })) expect(sourceable(x)).toBe(true);
  });
});
