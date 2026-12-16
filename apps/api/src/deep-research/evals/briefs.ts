// The deep-research stress set (engine-launch-scope.md §10.1): six briefs across industries, countries, currencies and
// source kinds. Questions only: there is no fixed outline type (CEO, 22 Oct), so each brief is the analyst's words and
// scope, and the outline helper builds the rest. `why` says what each one stresses; `h2h` marks the head-to-head three.
export type StressBrief = {
  id: string;
  question: string;
  region?: string;
  period?: string;
  currency?: string;
  mustHaves: string[];
  why: string;
  h2h?: true;
};

export const STRESS_BRIEFS: readonly StressBrief[] = [
  {
    id: "india-e2w",
    question:
      "Size and outlook of India's electric two-wheeler market: sales, makers' shares, subsidies and charging.",
    region: "India",
    period: "FY2021-FY2027",
    currency: "INR",
    mustHaves: ["Electric two-wheeler sales, units, FY2025", "Top five makers' shares, FY2025"],
    why: "The old engine's run; lakh and crore, fiscal years",
    h2h: true,
  },
  {
    id: "uk-qsr",
    question:
      "The UK quick-service restaurant market: size, growth, the leading chains and delivery's share.",
    region: "United Kingdom",
    period: "2019-2026",
    currency: "GBP",
    mustHaves: ["UK QSR market value, 2024"],
    why: "Recorded pages exist (fixtures pages-uk-qsr)",
    h2h: true,
  },
  {
    id: "vn-containerboard",
    question:
      "Containerboard supply and demand in Vietnam and Southeast Asia: capacity, prices, imports and the main mills.",
    region: "Vietnam and Southeast Asia",
    period: "2020-2027",
    currency: "USD",
    mustHaves: ["Vietnam containerboard capacity, tonnes, latest year"],
    why: "Thin, trade-press sources",
  },
  {
    id: "de-heat-pumps",
    question:
      "Heat pumps in Germany: sales, subsidies under the building energy law, installers and prices.",
    region: "Germany",
    period: "2020-2027",
    currency: "EUR",
    mustHaves: ["Heat pump sales in Germany, units, 2024"],
    why: "Non-English sources, euros",
    h2h: true,
  },
  {
    id: "id-packaged-food",
    question:
      "Indonesia as a market for packaged food: household spending, retail channels, regulation and the main brands.",
    region: "Indonesia",
    currency: "IDR",
    mustHaves: [],
    why: "Official statistics; a country question, not a market size",
  },
  {
    id: "cdmo-us-jp",
    question:
      "Contract drug manufacturing (CDMO) in the US and Japan: market size, capacity, the leading firms and their recent deals.",
    region: "United States and Japan",
    period: "2021-2028",
    mustHaves: ["Global CDMO market value, latest year"],
    why: "Filings, two currencies",
  },
];
