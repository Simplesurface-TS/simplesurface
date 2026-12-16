import { describe, expect, it } from "vitest";
import {
  DEFAULT_CORPUS_RULES,
  evaluateCorpusEligibility,
  fredAttributionText,
  fredLicence,
  fredSeriesUrl,
  normalizeFrequency,
  parseObservationValue,
} from "../src/fred/normalize.js";
import {
  FRED_COPYRIGHT_TAG,
  FRED_DISCONTINUED_TAG,
  FRED_PREAPPROVAL_TAG,
  FRED_PUBLIC_DOMAIN_TAG,
  type FredSeriesRow,
  type FredTagRow,
} from "../src/fred/types.js";

function series(overrides: Partial<FredSeriesRow> = {}): FredSeriesRow {
  return {
    id: "GDPC1",
    realtime_start: "2026-08-20",
    realtime_end: "2026-08-20",
    title: "Real Gross Domestic Product",
    observation_start: "1947-01-01",
    observation_end: "2026-04-01",
    frequency: "Quarterly",
    frequency_short: "Q",
    units: "Billions of Chained 2017 Dollars",
    units_short: "Bil. of Chn. 2017 $",
    seasonal_adjustment: "Seasonally Adjusted Annual Rate",
    seasonal_adjustment_short: "SAAR",
    last_updated: "2026-07-30 07:52:03-05",
    popularity: 92,
    ...overrides,
  };
}

function tag(name: string): FredTagRow {
  return { name, group_id: "gen", popularity: 0, series_count: 0 };
}

describe("parseObservationValue", () => {
  it("parses ordinary numbers", () => {
    expect(parseObservationValue("1065.9")).toBe(1065.9);
    expect(parseObservationValue("-3.2")).toBe(-3.2);
    expect(parseObservationValue("0")).toBe(0);
  });

  it('treats FRED\'s "." sentinel as a genuine gap, not zero and not NaN', () => {
    // The defect this prevents: Number(".") is NaN, and a NaN that reaches a
    // chart or an average turns a missing observation into a wrong figure.
    expect(parseObservationValue(".")).toBeNull();
    expect(parseObservationValue(" . ")).toBeNull();
  });

  it("returns null rather than NaN for anything unparseable", () => {
    expect(parseObservationValue("")).toBeNull();
    expect(parseObservationValue("n/a")).toBeNull();
    expect(parseObservationValue("Infinity")).toBeNull();
  });
});

describe("normalizeFrequency", () => {
  it("passes through the plain native frequencies", () => {
    expect(normalizeFrequency("D")).toBe("D");
    expect(normalizeFrequency("W")).toBe("W");
    expect(normalizeFrequency("BW")).toBe("BW");
    expect(normalizeFrequency("M")).toBe("M");
    expect(normalizeFrequency("Q")).toBe("Q");
    expect(normalizeFrequency("SA")).toBe("SA");
    expect(normalizeFrequency("A")).toBe("A");
  });

  it("collapses period-qualified weekly codes onto W", () => {
    for (const code of ["WEF", "WETH", "WEW", "WETU", "WEM", "WESU", "WESA"]) {
      expect(normalizeFrequency(code)).toBe("W");
    }
  });

  it("collapses period-qualified biweekly codes onto BW, not W", () => {
    // BWEW and BWEM both contain a W; classifying either as weekly would
    // halve the period length of every biweekly series.
    expect(normalizeFrequency("BWEW")).toBe("BW");
    expect(normalizeFrequency("BWEM")).toBe("BW");
  });

  it("is case- and whitespace-insensitive", () => {
    expect(normalizeFrequency(" q ")).toBe("Q");
    expect(normalizeFrequency("wef")).toBe("W");
  });

  it("returns null for an unknown code instead of guessing", () => {
    expect(normalizeFrequency("XYZ")).toBeNull();
    expect(normalizeFrequency("")).toBeNull();
  });
});

describe("provenance strings", () => {
  it("points at the human FRED page, not the API endpoint", () => {
    expect(fredSeriesUrl("GDPC1")).toBe("https://fred.stlouisfed.org/series/GDPC1");
    expect(fredSeriesUrl("GDPC1")).not.toContain("api.stlouisfed.org");
  });

  it("escapes ids so an odd series id cannot break the URL", () => {
    expect(fredSeriesUrl("A B")).toBe("https://fred.stlouisfed.org/series/A%20B");
  });

  it("names both the series and FRED in the attribution", () => {
    const text = fredAttributionText("GDPC1", "Real Gross Domestic Product");
    expect(text).toContain("GDPC1");
    expect(text).toContain("Real Gross Domestic Product");
    expect(text).toContain("Federal Reserve Bank of St. Louis");
  });
});

describe("evaluateCorpusEligibility", () => {
  it("admits a popular, uncopyrighted, current series", () => {
    const result = evaluateCorpusEligibility(series(), [tag("usa"), tag("nation")]);
    expect(result).toEqual({ eligible: true, reasons: [] });
  });

  it("ADMITS copyrighted (citation-required) series by default", () => {
    // Measured 2026-08-20: the copyright tag sits on high-value nation-level
    // series including T10Y2Y, SOFR, MORTGAGE30US, VIXCLS, UMCSENT. Excluding
    // them removes real value from the corpus, not its edges. The tag's
    // obligation is citation, which is satisfied structurally by
    // fredAttributionText. (BAMLH0A0HYM2, once cited here as an example, is
    // actually pre-approval-required — see the test below.)
    const result = evaluateCorpusEligibility(series(), [tag(FRED_COPYRIGHT_TAG)]);
    expect(result.eligible).toBe(true);
  });

  it("excludes copyrighted series when the stricter rule is chosen", () => {
    const result = evaluateCorpusEligibility(series(), [tag(FRED_COPYRIGHT_TAG)], {
      ...DEFAULT_CORPUS_RULES,
      excludeCopyrighted: true,
    });
    expect(result.eligible).toBe(false);
    expect(result.reasons).toContain("copyrighted");
  });

  it("excludes discontinued series", () => {
    const result = evaluateCorpusEligibility(series(), [tag(FRED_DISCONTINUED_TAG)]);
    expect(result.eligible).toBe(false);
    expect(result.reasons).toContain("discontinued");
  });

  it("excludes pre-approval-required series by default (Joshua's ruling, 2026-08-24)", () => {
    // The distinct, more restrictive tag BAMLH0A0HYM2 actually carries —
    // unlike citation, pre-approval cannot be discharged by software.
    const result = evaluateCorpusEligibility(series(), [tag(FRED_PREAPPROVAL_TAG)]);
    expect(result.eligible).toBe(false);
    expect(result.reasons).toContain("pre-approval required");
  });

  it("still admits a pre-approval-required series if the rule is explicitly relaxed", () => {
    const result = evaluateCorpusEligibility(series(), [tag(FRED_PREAPPROVAL_TAG)], {
      ...DEFAULT_CORPUS_RULES,
      excludePreApprovalRequired: false,
    });
    expect(result.eligible).toBe(true);
  });

  it("excludes series below the popularity floor", () => {
    const result = evaluateCorpusEligibility(series({ popularity: 3 }), []);
    expect(result.eligible).toBe(false);
    expect(result.reasons.some((r) => r.startsWith("popularity 3"))).toBe(true);
  });

  it("admits a series sitting exactly on the floor", () => {
    expect(evaluateCorpusEligibility(series({ popularity: 10 }), []).eligible).toBe(true);
    expect(evaluateCorpusEligibility(series({ popularity: 9 }), []).eligible).toBe(false);
  });

  it("excludes a series whose frequency we cannot store", () => {
    const result = evaluateCorpusEligibility(series({ frequency_short: "ZZ" }), []);
    expect(result.eligible).toBe(false);
    expect(result.reasons).toContain("unrecognised frequency ZZ");
  });

  it("reports every reason, not just the first", () => {
    // "Why is this series missing from the corpus" has to be answerable
    // without re-running the sync, so the cut records all its grounds.
    const result = evaluateCorpusEligibility(
      series({ popularity: 1, frequency_short: "ZZ" }),
      [tag(FRED_COPYRIGHT_TAG), tag(FRED_DISCONTINUED_TAG), tag(FRED_PREAPPROVAL_TAG)],
      { ...DEFAULT_CORPUS_RULES, excludeCopyrighted: true }
    );
    expect(result.reasons).toHaveLength(5);
  });

  it("honours relaxed rules", () => {
    const result = evaluateCorpusEligibility(series({ popularity: 1 }), [tag(FRED_COPYRIGHT_TAG)], {
      minPopularity: 0,
      excludeCopyrighted: false,
      excludeDiscontinued: true,
      excludePreApprovalRequired: false,
    });
    expect(result.eligible).toBe(true);
  });

  it("pins the popularity floor to the measured value", () => {
    // Measured live 2026-08-20 across tag_names=nation, -discontinued
    // (246,140 series), by reading popularity at successive offsets of a
    // popularity-ordered listing:
    //   >=50 -> ~588   >=20 -> ~3,092   >=10 -> ~6,402
    // 10 yields ~6,400 series, about 2x the World Bank corpus. If this number
    // changes, the measurement behind it has to change with it.
    expect(DEFAULT_CORPUS_RULES.minPopularity).toBe(10);
    expect(DEFAULT_CORPUS_RULES.excludeCopyrighted).toBe(false);
    expect(DEFAULT_CORPUS_RULES.excludeDiscontinued).toBe(true);
    // Joshua's ruling, 2026-08-24: pre-approval-required content is excluded
    // by default — distinct from excludeCopyrighted above (see CorpusRules).
    expect(DEFAULT_CORPUS_RULES.excludePreApprovalRequired).toBe(true);
  });
});

describe("fredLicence (Gate 5, CPO review, 2026-08-23 — four states, not two)", () => {
  it("marks a copyright-tagged series citation-required", () => {
    expect(fredLicence([tag("usa"), tag(FRED_COPYRIGHT_TAG)])).toBe("citation-required");
  });

  it("marks an untagged series unrestricted", () => {
    expect(fredLicence([tag("usa"), tag("nation")])).toBe("unrestricted");
  });

  it("matches the tag case-insensitively", () => {
    expect(fredLicence([tag("Copyrighted: Citation Required")])).toBe("citation-required");
  });

  // The regression this whole review found: before Gate 5, anything that
  // wasn't citation-required collapsed into "unrestricted" — including the
  // largest licence tier on FRED (618,060 series) and the most restrictive
  // one (pre-approval-required, on SP500/DJIA/BAMLH0A0HYM2/...).
  it("marks a public-domain-citation-requested series distinctly from unrestricted", () => {
    expect(fredLicence([tag("usa"), tag(FRED_PUBLIC_DOMAIN_TAG)])).toBe(
      "public-domain-citation-requested"
    );
  });

  it("marks a pre-approval-required series distinctly from citation-required", () => {
    expect(fredLicence([tag("usa"), tag(FRED_PREAPPROVAL_TAG)])).toBe("pre-approval-required");
  });

  it("prefers pre-approval-required over citation-required if a series somehow carries both (the tags are verified mutually exclusive live, but the function stays defensive)", () => {
    expect(fredLicence([tag(FRED_PREAPPROVAL_TAG), tag(FRED_COPYRIGHT_TAG)])).toBe(
      "pre-approval-required"
    );
  });
});
