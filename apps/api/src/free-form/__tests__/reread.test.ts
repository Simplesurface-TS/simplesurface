import { describe, expect, it } from "vitest";
import { extractNumbers } from "../extract.js";
import { rereadNumber, type PageText } from "../reread.js";

const URL = "https://example.org/p";
const page = (text: string): PageText => ({ url: URL, text });
const one = (sentence: string) => extractNumbers(`${sentence} ([S](${URL}))`)[0]!;

describe("free-form reread: find the number on the cited page", () => {
  it("finds the number as written and returns its sentence and span", () => {
    const n = one("E2W sales were 11.5 lakh units in FY25.");
    const r = rereadNumber(
      n,
      page(
        "Intro line.\n\nIndia's electric two-wheeler sales stood at 11.5 lakh units in FY25, per Vahan. Other text follows here."
      )
    );
    expect(r.hit?.match).toBe("exact");
    expect(r.hit?.valueText).toBe("11.5 lakh");
    expect(r.hit?.period).toBe("FY2025");
    const { text } = r.hit!.passage;
    expect(text.slice(r.hit!.span.start, r.hit!.span.end)).toBe("11.5 lakh");
    expect(text).toMatch(/^India's electric two-wheeler sales stood at/);
  });

  it("finds an equivalent form: 1.2 million = 12 lakh = 1,200,000", () => {
    const n = one("Electric two-wheeler sales reached 1.2 million in FY25.");
    expect(
      rereadNumber(n, page("Electric two-wheeler sales reached 12 lakh in FY25.")).hit?.match
    ).toBe("equivalent");
    expect(
      rereadNumber(n, page("Electric two-wheeler sales reached 1,200,000 in FY25.")).hit?.match
    ).toBe("equivalent");
  });

  it("finds a rescale within tolerance (Indian digit grouping on the page)", () => {
    // 11,50,790 units against "11.5 lakh" (1,150,000) is 0.07% off: within the 0.5% a scale-word
    // rescale is allowed (fixed 2026-09-27) -- "equivalent", not the looser "rounded" this used to
    // fall back to before that tolerance existed.
    const n = one("Electric two-wheeler sales were 11.5 lakh units in FY25.");
    const r = rereadNumber(
      n,
      page("Electric two-wheeler sales in FY25 were 11,50,790 units, Vahan data show.")
    );
    expect(r.hit?.match).toBe("equivalent");
    expect(r.hit?.valueText).toBe("11,50,790");
  });

  it("12% = 12 per cent", () => {
    const n = one("Ola's share of electric two-wheeler sales fell to 12% in FY26.");
    const r = rereadNumber(n, page("Ola's share of electric two-wheeler sales was 12 per cent."));
    expect(r.hit?.match).toBe("exact");
    expect(r.hit?.percent).toBe("%");
  });

  it("a table cell takes its header's scale and period", () => {
    const n = one("Electric two-wheeler sales were 11.5 lakh in FY25.");
    const r = rereadNumber(
      n,
      page(
        "Electric two-wheeler sales (lakh units)\n\n| Segment | FY24 | FY25 |\n|---|---|---|\n| Electric two-wheeler sales | 9.5 | 11.5 |"
      )
    );
    expect(r.hit?.match).toBe("exact");
    expect(r.hit?.period).toBe("FY2025");
    expect(r.hit?.passage.kind).toBe("table_row");
  });

  it("same numeral, other scale word: reported as other_scale", () => {
    const n = one("Electric two-wheeler sales were 11.5 million in FY25.");
    const r = rereadNumber(n, page("Electric two-wheeler sales were 11.5 lakh in FY25."));
    expect(r.hit?.match).toBe("other_scale");
  });

  describe("a rescale within 0.5% is equivalent, not a doubt (fixed 2026-09-27)", () => {
    it("Indian digit grouping vs. a scale word, exact once scaled", () => {
      const n = one("The market reached 1,149.7 thousand units in FY25.");
      const r = rereadNumber(n, page("Sales were 11,49,700 units in FY25."));
      expect(r.hit?.match).toBe("equivalent");
    });

    it("crore vs. billion, a genuine but small rounding difference (0.44%)", () => {
      // 11,44,900 units = 1.1449 million: close to "1.15 million" but not exact, and not a
      // round-number headline either -- the old code matched neither "equivalent" (1e-9) nor
      // "rounded" (an exact round-to-precision test, which a boundary like this one misses).
      const n = one("Sales reached 1.15 million units in FY25.");
      const r = rereadNumber(n, page("Sales reached 11,44,900 units in FY25."));
      expect(r.hit?.match).toBe("equivalent");
    });

    it("a real scale mismatch still flags: 10x apart is far outside the tolerance", () => {
      const n = one("Electric two-wheeler sales were 11.5 million in FY25.");
      const r = rereadNumber(n, page("Electric two-wheeler sales were 11.5 lakh in FY25."));
      expect(r.hit?.match).toBe("other_scale");
    });

    it("two bare numbers (no scale word) that are merely close are not widened: a real miss stays a miss", () => {
      // The section-c fixture's actual false positive (2026-09-27): the model's "Others: 14.16%"
      // OEM-share row is not the same number as an unrelated 3-wheeler table's "-14.11%" just
      // because they're 0.4% apart -- neither side has a scale word, so this was never a units
      // question, and widening the tolerance here turned a real miss into a false "found" (the
      // full case, word overlap and all, is pinned end to end in fixtures.test.ts).
      const n = one("Others held 14.16% of electric two-wheeler sales in FY25.");
      const r = rereadNumber(n, page("Tata Motors' change in market share was -14.11% in FY25."));
      expect(r.hit).toBeNull();
    });
  });

  it("no hit: gives the nearest figure within 25%", () => {
    const n = one("Electric two-wheeler sales were 12 lakh in FY25.");
    const r = rereadNumber(n, page("Electric two-wheeler sales were 11.1 lakh in FY25."));
    expect(r.hit).toBeNull();
    expect(r.nearest?.valueText).toBe("11.1 lakh");
  });

  it("a bare small count needs its words beside it", () => {
    const n = one("Five makers -- 5 OEMs -- hold most of the market.");
    expect(rereadNumber(n, page("The report has 5 chapters.")).hit).toBeNull();
    expect(rereadNumber(n, page("The top 5 OEMs hold most of the market.")).hit?.match).toBe(
      "exact"
    );
  });
});
