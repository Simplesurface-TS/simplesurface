import {
  FRED_COPYRIGHT_TAG,
  FRED_DISCONTINUED_TAG,
  FRED_MISSING_VALUE,
  FRED_PREAPPROVAL_TAG,
  FRED_PUBLIC_DOMAIN_TAG,
  type FredFrequency,
  type FredSeriesRow,
  type FredTagRow,
} from "./types.js";

/**
 * Turns a raw FRED observation value into a number or an explicit null.
 *
 * FRED encodes a missing observation as the single character `"."` inside a
 * string field. `Number(".")` is NaN, and NaN reaching a chart or an average
 * is how a genuine data gap turns into a wrong figure rather than a visible
 * hole. Anything not parseable as a finite number becomes null, so the gap
 * stays a gap.
 */
export function parseObservationValue(raw: string): number | null {
  if (raw === FRED_MISSING_VALUE) return null;
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === FRED_MISSING_VALUE) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/**
 * Collapses FRED's period-qualified frequency codes onto the seven native
 * frequencies. "WEF" (Weekly, Ending Friday) and "WEM" (Weekly, Ending
 * Monday) are both weekly data — the suffix says which weekday closes the
 * period, which matters for aligning two series but not for deciding how the
 * series is stored or charted.
 *
 * Returns null for anything unrecognised rather than guessing, so a new FRED
 * frequency code surfaces as an explicit skip in the sync rather than being
 * silently filed as annual.
 *
 * Sampling on 2026-08-20 saw only the plain codes in `frequency_short`
 * (M, Q, A, D, SA, W), even for series whose long-form `frequency` DOES
 * carry a qualifier — ICSA reports `frequency: "Weekly, Ending Saturday"`
 * alongside `frequency_short: "W"`. So the qualified handling below is a
 * guard against FRED changing that, not a path known to be exercised.
 */
export function normalizeFrequency(frequencyShort: string): FredFrequency | null {
  const code = frequencyShort.trim().toUpperCase();
  if (code === "D") return "D";
  if (code === "M") return "M";
  if (code === "Q") return "Q";
  if (code === "SA") return "SA";
  if (code === "A") return "A";
  // Biweekly must be tested before weekly: every biweekly code starts "BW",
  // and a plain `startsWith("W")` check ordered the other way would still
  // miss it, but a naive `includes("W")` would classify BWEW as weekly.
  if (code === "BW" || /^BWE[A-Z]{1,2}$/.test(code)) return "BW";
  if (code === "W" || /^WE[A-Z]{1,3}$/.test(code)) return "W";
  return null;
}

/**
 * Human-readable provenance URL for a series.
 *
 * Deliberately the FRED web page, not the API endpoint. The World Bank path
 * records `api.worldbank.org/v2/country/.../indicator/...` as its source URL,
 * which is a machine endpoint an analyst cannot put in front of a reader —
 * this is the same field done properly.
 */
export function fredSeriesUrl(seriesId: string): string {
  return `https://fred.stlouisfed.org/series/${encodeURIComponent(seriesId)}`;
}

/**
 * FRED redistributes third-party data under terms set by the original
 * publisher, so attribution names both FRED and the series.
 */
export function fredAttributionText(seriesId: string, title: string): string {
  return `${title} (${seriesId}) — retrieved from FRED, Federal Reserve Bank of St. Louis, ${fredSeriesUrl(seriesId)}`;
}

export interface CorpusEligibility {
  eligible: boolean;
  reasons: string[];
}

export interface CorpusRules {
  /** Series below this FRED popularity score are excluded. */
  minPopularity: number;
  /**
   * Exclude `copyrighted: citation required` series.
   *
   * Defaults to FALSE, which reverses the cautious first guess, because the
   * measurement contradicted it. That tag covers 208,382 series and sits on
   * high-value financial-markets series FRED carries: T10Y2Y, MORTGAGE30US,
   * SOFR, VIXCLS, UMCSENT, NFCI, and the breakeven inflation rates. Excluding
   * them does not trim the corpus at the edges — it removes a meaningful
   * slice of the top of it.
   *
   * The obligation this tag states is CITATION, not non-redistribution, and
   * carrying a citation is the one thing this product structurally does:
   * every series admitted here gets `fredAttributionText` attached and it is
   * not strippable downstream. Flipping this to true is a one-line change if
   * a stricter reading is wanted.
   *
   * CORRECTION (Gate 5 review, 2026-08-23): this comment previously named
   * `BAMLH0A0HYM2` as the flagship example of a citation-required series
   * admitted under this reasoning — that was wrong. Checked directly against
   * `/series/tags`, `BAMLH0A0HYM2` carries `copyrighted: pre-approval
   * required`, a distinct and more restrictive tag this rule has never
   * evaluated (see `FRED_PREAPPROVAL_TAG`, types.ts). It and the rest of the
   * ICE BofA spread family, plus `SP500`, `DJIA`, `NASDAQCOM`, and
   * `CSUSHPINSA`, were admitted with that obligation entirely unaccounted
   * for. Resolved by Joshua's ruling 2026-08-24: excluded, see
   * `excludePreApprovalRequired` below — that field, not this one, is what
   * now gates them.
   */
  excludeCopyrighted: boolean;
  /** Exclude series FRED has stopped updating. */
  excludeDiscontinued: boolean;
  /**
   * Exclude `copyrighted: pre-approval required` series.
   *
   * Joshua's ruling, 2026-08-24: exclude. Distinct from `excludeCopyrighted`
   * above — citation is an obligation code can discharge (`fredAttributionText`
   * is attached to every admitted series and not strippable downstream);
   * pre-approval cannot be, since it requires a person obtaining written
   * permission from the publisher (S&P, ICE, Nasdaq for the series this tag
   * covers). 174 series carried this tag in the admitted corpus as of
   * 2026-08-23, including SP500, DJIA, NASDAQCOM, CSUSHPINSA, and the ICE
   * BofA spread family — 2.7% of the corpus, an accepted cost rather than a
   * gap.
   */
  excludePreApprovalRequired: boolean;
}

export const DEFAULT_CORPUS_RULES: CorpusRules = {
  /**
   * Measured live 2026-08-20 against the actual candidate corpus
   * (`tag_names=nation`, `exclude_tag_names=discontinued`, 246,140 series),
   * by ordering on popularity and reading the row at successive offsets —
   * which gives the cumulative distribution exactly rather than by sampling:
   *
   *   popularity >= 60 : ~318      >= 30 : ~1,765     >= 15 : ~4,322
   *   popularity >= 50 : ~588      >= 20 : ~3,092     >= 10 : ~6,402
   *   popularity >= 40 : ~1,046
   *
   * 10 is the point where series are still recognisable concepts rather than
   * deep industry breakdowns — at popularity 12 the boundary is "Motor
   * Vehicle Retail Sales: Domestic Autos"; by popularity 3 it is
   * "Contributions to Percent Change in Real GDP by Industry". It yields a
   * corpus roughly twice the size of the existing World Bank one (2,898),
   * which is a deliberate ceiling: the local index is FTS + trigram, and the
   * long tail is reachable through live search instead.
   *
   * The first draft of this value was 50, which would have admitted 588
   * series — an order of magnitude too few, and a good argument for
   * measuring a threshold rather than picking one that sounds cautious.
   */
  minPopularity: 10,
  excludeCopyrighted: false,
  excludeDiscontinued: true,
  excludePreApprovalRequired: true,
};

/**
 * Licence status carried on every admitted series, for display and export.
 *
 * Four states, not two — verified live 2026-08-23 against
 * `/tags?tag_group_id=cc`, FRED's licence tag group: exactly three tags
 * (`FRED_PUBLIC_DOMAIN_TAG`, `FRED_COPYRIGHT_TAG`, `FRED_PREAPPROVAL_TAG`),
 * mutually exclusive (their series counts sum to ~99.5% of the catalog), so
 * `unrestricted` is the small remainder carrying none of them — not, as the
 * pre-Gate-5 version of this function had it, everything that isn't
 * `citation-required`. That collapsed `public-domain-citation-requested`
 * (618,060 series — the largest tier, and still a real citation obligation)
 * and every `pre-approval-required` series into "no obligation at all."
 */
export type FredLicence =
  | "unrestricted"
  | "public-domain-citation-requested"
  | "citation-required"
  | "pre-approval-required";

/**
 * Series carrying a `cc`-group tag oblige us to cite them (or, for
 * `pre-approval-required`, something stricter than citation) wherever the
 * number is shown. Recorded per series rather than inferred at render time,
 * so an export can carry the right attribution without re-querying FRED.
 */
export function fredLicence(tags: readonly FredTagRow[]): FredLicence {
  const tagNames = new Set(tags.map((tag) => tag.name.toLowerCase()));
  if (tagNames.has(FRED_PREAPPROVAL_TAG)) return "pre-approval-required";
  if (tagNames.has(FRED_COPYRIGHT_TAG)) return "citation-required";
  if (tagNames.has(FRED_PUBLIC_DOMAIN_TAG)) return "public-domain-citation-requested";
  return "unrestricted";
}

/**
 * Decides whether a series may enter the cached default corpus, and says why
 * not when it may not. Returning reasons rather than a bare boolean is what
 * makes a corpus cut auditable — "why is CPI missing" has to be answerable
 * without re-running the sync.
 */
export function evaluateCorpusEligibility(
  series: FredSeriesRow,
  tags: readonly FredTagRow[],
  rules: CorpusRules = DEFAULT_CORPUS_RULES
): CorpusEligibility {
  const reasons: string[] = [];
  const tagNames = new Set(tags.map((tag) => tag.name.toLowerCase()));

  if (rules.excludeCopyrighted && tagNames.has(FRED_COPYRIGHT_TAG)) {
    reasons.push("copyrighted");
  }
  if (rules.excludeDiscontinued && tagNames.has(FRED_DISCONTINUED_TAG)) {
    reasons.push("discontinued");
  }
  if (rules.excludePreApprovalRequired && tagNames.has(FRED_PREAPPROVAL_TAG)) {
    reasons.push("pre-approval required");
  }
  if (series.popularity < rules.minPopularity) {
    reasons.push(`popularity ${series.popularity} < ${rules.minPopularity}`);
  }
  if (normalizeFrequency(series.frequency_short) === null) {
    reasons.push(`unrecognised frequency ${series.frequency_short}`);
  }

  return { eligible: reasons.length === 0, reasons };
}
