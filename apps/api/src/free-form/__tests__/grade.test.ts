import { describe, expect, it } from "vitest";
import { extractNumbers } from "../extract.js";
import { gradeNumbers, summarise } from "../grade.js";
import type { PageText } from "../reread.js";

const A = "https://www.vahan.example/a";
const B = "https://mercom.example/b";
const pages = (entries: [string, string | null][]) =>
  new Map<string, PageText | null>(
    entries.map(([url, text]) => [url, text === null ? null : { url, text, title: `T ${url}` }])
  );

describe("free-form grade: found or check_this, never dropped", () => {
  it("found: the cited page holds the number, nothing disagrees", () => {
    const md = `Electric two-wheeler sales were 11.5 lakh units in FY25 ([Vahan](${A})).`;
    const [g] = gradeNumbers(
      extractNumbers(md),
      pages([[A, "India's electric two-wheeler sales were 11,50,790 units in FY2024-25."]])
    );
    expect(g).toMatchObject({
      state: "found",
      value: 1_150_000,
      unit: "units",
      sourceValueText: "11,50,790",
      // 11,50,790 vs 11.5 lakh (1,150,000) is 0.07% off -- within the scale-rescale tolerance
      // (fixed 2026-09-27), so "equivalent" rather than the looser "rounded" it used to fall back to.
      match: "equivalent",
      doubts: [],
      source: { url: A, host: "vahan.example" },
    });
    expect(g!.passage?.text).toContain("11,50,790");
  });

  it("check_this with plain reasons: period, scale, per cent, currency", () => {
    const md = [
      `Electric two-wheeler sales were 11.5 lakh units in FY25 ([Vahan](${A})).`,
      `The market was worth 1.5 million in 2024 ([Mercom](${B})).`,
      `Penetration of electric two-wheelers reached 6.1% ([Mercom](${B})).`,
      `The scheme outlay for electric two-wheelers is ₹500 crore ([Mercom](${B})).`,
    ].join(" ");
    const graded = gradeNumbers(
      extractNumbers(md),
      pages([
        [A, "Electric two-wheeler sales were 11.5 lakh units in FY24."],
        [
          B,
          [
            "The electric two-wheeler market was worth 1.5 lakh in 2024.",
            "Penetration of electric two-wheelers reached 6.1 in the latest data.",
            "The scheme outlay for electric two-wheelers is $500 crore.",
          ].join(" "),
        ],
      ])
    );
    expect(graded.map((g) => g.state)).toEqual([
      "check_this",
      "check_this",
      "check_this",
      "check_this",
    ]);
    expect(graded[0]!.doubts).toEqual(["The page gives FY2024; the sentence says FY2025."]);
    expect(graded[1]!.doubts).toEqual([
      "The page gives the figure in lakh, the sentence in million.",
    ]);
    expect(graded[2]!.doubts).toEqual([
      "The page gives 6.1 with no per cent sign; the sentence says 6.1%.",
    ]);
    expect(graded[3]!.doubts).toEqual(["The page gives the figure in USD; the sentence in INR."]);
  });

  it("not on the page: says so, with the closest figure as evidence", () => {
    const md = `Electric two-wheeler sales were 12 lakh units in FY25 ([Vahan](${A})).`;
    const [g] = gradeNumbers(
      extractNumbers(md),
      pages([[A, "Electric two-wheeler sales were 11.1 lakh units in FY25."]])
    );
    expect(g!.state).toBe("check_this");
    expect(g!.doubts).toEqual([
      "The cited page does not contain this number.",
      "The closest figure on the page is 11.1 lakh (FY2025).",
    ]);
    expect(g!.sourceValueText).toBe("11.1 lakh");
  });

  it("no citation, unreadable page, found on another source -- each flagged, none dropped", () => {
    const md = [
      "Ola held 30% of electric two-wheeler sales.",
      "",
      `TVS held 21% of electric two-wheeler sales ([Vahan](${A})).`,
      "",
      `Bajaj held 19% of electric two-wheeler sales ([Mercom](${B})).`,
    ].join("\n");
    const numbers = extractNumbers(md);
    const graded = gradeNumbers(
      numbers,
      pages([
        [A, null],
        [B, "Bajaj held 18% of electric two-wheeler sales. Ola held 30% of the sales."],
      ])
    );
    expect(graded).toHaveLength(numbers.length);
    expect(graded[0]!.codes).toEqual(["no_citation", "found_elsewhere"]);
    expect(graded[0]!.doubts[1]).toBe("Another source of this section, mercom.example, gives 30%.");
    expect(graded[1]!.doubts).toEqual(["The cited page could not be read."]);
    expect(graded[2]!.codes).toEqual(["not_on_page"]);
    expect(summarise(graded)).toEqual({
      numbers: 3,
      found: 0,
      checkThis: 3,
      reasons: [
        { code: "no_citation", count: 1 },
        { code: "found_elsewhere", count: 1 },
        { code: "page_unreadable", count: 1 },
        { code: "not_on_page", count: 1 },
      ],
    });
  });

  describe("period doubt: only when the sentence does not also name the page's period", () => {
    it("no doubt: the sentence names both periods, the nearest one just is not the page's", () => {
      const md = `FY2026 retail registrations climbed to 14,01,818 units, a year-on-year increase of 21.81% from 11,50,790 units in FY2025 ([Vahan](${A})).`;
      const [g] = gradeNumbers(
        extractNumbers(md),
        pages([
          [
            A,
            "In FY2026, retail registrations climbed to 14,01,818 units, a year-on-year increase of 21.81%.",
          ],
        ])
      );
      expect(g!.state).toBe("found");
      expect(g!.doubts).toEqual([]);
    });

    it("doubt kept: the sentence's only period differs from the page's, same wording as today", () => {
      const md = `Retail registrations climbed to 14,01,818 units, a year-on-year increase of 21.81% in FY2025 ([Vahan](${A})).`;
      const [g] = gradeNumbers(
        extractNumbers(md),
        pages([
          [
            A,
            "In FY2026, retail registrations climbed to 14,01,818 units, a year-on-year increase of 21.81%.",
          ],
        ])
      );
      expect(g!.state).toBe("check_this");
      expect(g!.doubts).toEqual(["The page gives FY2026; the sentence says FY2025."]);
    });
  });
});
