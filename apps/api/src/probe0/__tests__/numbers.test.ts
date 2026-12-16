// Step 5 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 5, §7 P4 numbers.ts).
import { describe, expect, it } from "vitest";
import { extractCandidates, detectConvention } from "../numbers.js";

const values = (
  text: string,
  convention: "dot-decimal" | "comma-decimal" | "unknown" = "unknown"
) => extractCandidates(text, convention).map((c) => c.value);

describe("probe0 numbers: years skipped", () => {
  it("a bare year in range with no unit is not a candidate", () => {
    expect(values("Demand grew in 2024 across the region.")).toEqual([]);
  });

  it("a year followed by a unit is still a candidate (conservative: only bare years are skipped)", () => {
    const c = extractCandidates("The mill opened in 2024 kt of new capacity.", "unknown");
    expect(c.map((x) => x.value)).toContain(2024);
  });

  it("numbers outside 1990-2035 are not treated as years", () => {
    expect(values("The index reads 2040 points this quarter.")).toEqual([2040]);
    expect(values("Membership reached 1980 in the region.")).toEqual([1980]);
  });

  it("both endpoints of the range are skipped", () => {
    expect(values("Coverage started in 1990 and runs to 2035.")).toEqual([]);
  });
});

describe("probe0 numbers: quarter/half tokens skipped", () => {
  it("skips Q3, 3Q26 and H1 (§7 P4's own examples)", () => {
    expect(values("Prices firmed in Q3, unlike 3Q26 guidance or the H1 outlook.")).toEqual([]);
  });

  it("a real number elsewhere on the same line still counts", () => {
    expect(values("Demand grew 2.0% in Q3 2026.")).toEqual([2.0]);
  });
});

describe("probe0 numbers: footnote superscripts", () => {
  it("'184.3¹' extracts 184.3, the superscript is simply not part of any digit match", () => {
    const c = extractCandidates("Utilisation stood at 184.3¹ per cent.", "unknown");
    expect(c).toHaveLength(1);
    expect(c[0]!.value).toBe(184.3);
    expect(c[0]!.raw).toBe("184.3");
  });
});

describe("probe0 numbers: accounting negatives", () => {
  it("'(12.3)' is -12.3", () => {
    const c = extractCandidates("The change was (12.3) year on year.", "unknown");
    expect(c[0]!.value).toBe(-12.3);
    expect(c[0]!.raw).toBe("(12.3)");
  });

  it("a plain minus sign is also negative", () => {
    const c = extractCandidates("The change was -12.3 year on year.", "unknown");
    expect(c[0]!.value).toBe(-12.3);
  });
});

describe("probe0 numbers: qualifiers (§7 P4)", () => {
  it("'more than' / 'over' / 'above' -> lower", () => {
    expect(extractCandidates("more than 40 Mt", "unknown")[0]).toMatchObject({
      qualifier: "lower",
      value: 40,
    });
    expect(extractCandidates("over 40 Mt", "unknown")[0]).toMatchObject({
      qualifier: "lower",
      value: 40,
    });
    expect(extractCandidates("above 40 Mt", "unknown")[0]).toMatchObject({
      qualifier: "lower",
      value: 40,
    });
  });

  it("'less than' / 'under' / 'up to' -> upper", () => {
    expect(extractCandidates("less than 5%", "unknown")[0]).toMatchObject({
      qualifier: "upper",
      value: 5,
    });
    expect(extractCandidates("under 5%", "unknown")[0]).toMatchObject({
      qualifier: "upper",
      value: 5,
    });
    expect(extractCandidates("up to 5%", "unknown")[0]).toMatchObject({
      qualifier: "upper",
      value: 5,
    });
  });

  it("'about' / 'around' / 'c.' / 'approx.' -> approx", () => {
    expect(extractCandidates("about 42.1 Mt", "unknown")[0]).toMatchObject({ qualifier: "approx" });
    expect(extractCandidates("around 42.1 Mt", "unknown")[0]).toMatchObject({
      qualifier: "approx",
    });
    expect(extractCandidates("approx. 42.1 Mt", "unknown")[0]).toMatchObject({
      qualifier: "approx",
    });
  });

  it("'estimated' / 'est.' -> estimate", () => {
    expect(extractCandidates("estimated 635", "unknown")[0]).toMatchObject({
      qualifier: "estimate",
    });
    expect(extractCandidates("est. 635", "unknown")[0]).toMatchObject({ qualifier: "estimate" });
  });

  it("no qualifier word -> none", () => {
    expect(extractCandidates("demand reached 42.1 Mt", "unknown")[0]).toMatchObject({
      qualifier: "none",
    });
  });

  it("the qualifier phrase is folded into raw (§6 Candidate.raw's own example)", () => {
    const c = extractCandidates("more than 42.1 Mt", "unknown")[0]!;
    expect(c.raw).toBe("more than 42.1");
  });
});

describe("probe0 numbers: decimal convention and ambiguity", () => {
  it("detects dot-decimal from decisive numbers (a non-3-digit fractional part)", () => {
    expect(
      detectConvention("Demand was 42.1 Mt, up from 3.5% last year, reaching 635.0 overall.")
    ).toBe("dot-decimal");
  });

  it("detects comma-decimal from decisive numbers", () => {
    expect(
      detectConvention("Demand was 42,1 Mt, up 3,5 % last year, reaching 635,0 overall.")
    ).toBe("comma-decimal");
  });

  it("a number with two different separators votes for its last one as the decimal", () => {
    // Each is the only decisive number on its page; resolveNumeric reads it the same way.
    expect(detectConvention("Sales were 12,345.6 million.")).toBe("dot-decimal");
    expect(detectConvention("La consommation s'élève à 23 412,6 millions d'euros.")).toBe(
      "comma-decimal"
    );
    expect(detectConvention("Le total atteint 1.234.567,8 euros.")).toBe("comma-decimal");
    expect(extractCandidates("23 412,6 millions", "comma-decimal")[0]).toMatchObject({
      value: 23412.6,
      ambiguousNumber: false,
    });
    // A repeated separator is still thousands: the decimal is the other symbol.
    expect(detectConvention("Volumes reached 12,345,678 tonnes.")).toBe("dot-decimal");
    expect(detectConvention("Le volume atteint 1.234.567 tonnes.")).toBe("comma-decimal");
  });

  it("a page with no decisive numbers is unknown", () => {
    expect(detectConvention("Volumes were flat this quarter across the region.")).toBe("unknown");
  });

  it("'1.234 kt' and '1,234 Mio. t' on a comma-decimal page resolve unambiguously (§8 trap)", () => {
    const dot = extractCandidates("Exports were 1.234 kt in the period.", "comma-decimal")[0]!;
    expect(dot).toMatchObject({ value: 1234, ambiguousNumber: false }); // dot = thousands under comma-decimal
    const comma = extractCandidates("Volume reached 1,234 Mio. t overall.", "comma-decimal")[0]!;
    expect(comma).toMatchObject({ value: 1.234, ambiguousNumber: false }); // comma = decimal under comma-decimal
  });

  it("the same two forms resolve the other way on a dot-decimal page", () => {
    const dot = extractCandidates("Exports were 1.234 kt in the period.", "dot-decimal")[0]!;
    expect(dot).toMatchObject({ value: 1.234, ambiguousNumber: false });
    const comma = extractCandidates("Volume reached 1,234 Mio. t overall.", "dot-decimal")[0]!;
    expect(comma).toMatchObject({ value: 1234, ambiguousNumber: false });
  });

  it("a single 3-digit group is ambiguousNumber on a page with no clear convention (§7 P4)", () => {
    const c = extractCandidates("Volume reached 1,234 units overall.", "unknown")[0]!;
    expect(c.ambiguousNumber).toBe(true);
  });

  it("'1 234' (space-separated) is never ambiguous -- no convention writes a decimal with a space", () => {
    const c = extractCandidates("Volume reached 1 234 units overall.", "unknown")[0]!;
    expect(c).toMatchObject({ value: 1234, ambiguousNumber: false });
  });

  it("'3,5 %' is unambiguous regardless of convention (a fractional part is never 3 digits here)", () => {
    expect(extractCandidates("Prices fell 3,5 % on the year.", "unknown")[0]).toMatchObject({
      value: 3.5,
      ambiguousNumber: false,
    });
  });

  it("two or more thousands groups are unambiguous ('12,345,678')", () => {
    expect(extractCandidates("Total reached 12,345,678 units.", "unknown")[0]).toMatchObject({
      value: 12_345_678,
      ambiguousNumber: false,
    });
  });

  it("a grouped number with a distinct final decimal is unambiguous ('1,234.567')", () => {
    expect(extractCandidates("Total reached 1,234.567 units.", "dot-decimal")[0]).toMatchObject({
      value: 1234.567,
      ambiguousNumber: false,
    });
  });
});

describe("probe0 numbers: offsets", () => {
  it("start/end index the candidate's own raw text within the source text", () => {
    const text = "Demand reached more than 42.1 Mt in the period.";
    const c = extractCandidates(text, "unknown")[0]!;
    expect(text.slice(c.start, c.end)).toBe(c.raw);
  });
});
