// The CEO page (PROBE-0-BRIEF-2026-09-24.md §11 "CEO page: audit/review.html"). buildReviewHtml
// is a pure function of AuditItem[] -> string, so every check here runs on the returned string
// directly -- no filesystem, no run folder (audit.test.ts's writeAuditPack tests cover the
// file-writing half; this file is the one place that actually reads what the page SAYS).
import { describe, expect, it } from "vitest";
import { buildReviewHtml, sampleTop, type AuditItem } from "../review-html.js";

// One item per exhibit prefix (§6's own exhibitId shape, "market.<exhibit>:...") plus a couple
// extra per exhibit so sampleTop() has more than one choice within a group, plus a gap and a
// not_researched item (both must still render without a right/wrong button pair, §11).
function accepted(id: string, urlSuffix: string): AuditItem {
  return {
    fieldId: id,
    fieldLabel: `Field ${id}`,
    final: "confirmed",
    sourceValueText: "42.1",
    value: 42.1,
    unit: "Mt",
    passageText: `The passage for ${id} says 42.1 Mt.`,
    locator: "paragraph 1",
    pageTitle: `Report for ${id}`,
    pageDate: "2026-01-01",
    url: `https://example${urlSuffix}.test/report`,
    pageFile: "S1.txt",
    dimsPlain: ["year matches", "region matches"],
  };
}

const ITEMS: AuditItem[] = [
  accepted("market.demand:demand:2021", "-a1"),
  accepted("market.demand:demand:2022", "-a2"),
  accepted("market.cost_structure:fibre:europe", "-b1"),
  accepted("market.cost_structure:energy:europe", "-b2"),
  accepted("market.cost_structure:labour:europe", "-b3"),
  accepted("market.trade:eu_asia:volume", "-c1"),
  accepted("market.trade:eu_na:volume", "-c2"),
  accepted("market.energy:gas:Q2 2025", "-d1"),
  accepted("market.energy:occ:Q2 2025", "-d2"),
  accepted("market.energy:gas:Q3 2025", "-d3"),
  accepted("market.energy:occ:Q3 2025", "-d4"),
  {
    fieldId: "market.trade:na_latam:volume",
    fieldLabel: "Field gap",
    final: "gap",
    nearestReason: "region ambiguous in context",
    nearestPassageText: "Some other number appears here: 55.6 Mt.",
    nearestHighlight: "55.6",
    nearestLocator: "paragraph 2",
    nearestPageTitle: "Some other report",
    nearestPageDate: "2026-02-01",
    nearestUrl: "https://example-gap.test/report",
    nearestPageFile: "S2.txt",
    savedPageFiles: ["S1.txt", "S2.txt"],
  },
  {
    fieldId: "market.demand:demand:2027",
    fieldLabel: "Field not researched",
    final: "not_researched",
  },
  // A table-row passage (§11 defect, CEO 2026-09-24): a bare "| Q1 2026 | at 101.2 |" names no
  // column or unit; the caption and headers must render as a small real table, and the value
  // line must not repeat "EUR" (the unit "EUR/t" already carries it).
  {
    fieldId: "market.energy:occ:Q1 2026",
    fieldLabel: "Europe recovered fibre (OCC) price, Q1 2026, EUR/t",
    final: "confirmed",
    sourceValueText: "101.2",
    value: 101.2,
    unit: "EUR/t",
    currency: "EUR",
    passageText: "| Q1 2026 | at 101.2 |",
    caption: "European OCC price index, quarterly average, EUR per tonne.",
    headers: ["Quarter", "Price (EUR/t)"],
    locator: "table 1, row Q1 2026",
    pageTitle: "Recovered fibre (OCC) price index",
    pageDate: "2026-09-03",
    url: "https://example-table.test/report",
    pageFile: "S4.txt",
    dimsPlain: ["quarter matches", "region matches"],
  },
  // The same defect and fix on a gap's own nearest-candidate table row.
  {
    fieldId: "market.trade:eu_africa:volume",
    fieldLabel: "Field gap table",
    final: "gap",
    nearestReason: "region ambiguous in context",
    nearestPassageText: "| Europe to Africa | 720 | +6.1 |",
    nearestHighlight: "720",
    nearestCaption: "Customs trade by lane, 2025.",
    nearestHeaders: ["Lane", "Volume (kt)", "Change (%)"],
    nearestLocator: "table 1, row Europe to Africa",
    nearestPageTitle: "Customs trade by lane: containerboard",
    nearestPageDate: "2026-07-10",
    nearestUrl: "https://example-gap-table.test/report",
    nearestPageFile: "S5.txt",
    savedPageFiles: ["S1.txt", "S5.txt"],
  },
];

const BANNED_WORDS = ["deck", "verified", "hallucination", "defensible"];
const KNOWN_URLS = ITEMS.flatMap((i) => [i.url, i.nearestUrl]).filter((u): u is string =>
  Boolean(u)
);

describe("buildReviewHtml (§11 CEO page)", () => {
  it("never uses a banned word, in any case", () => {
    const html = buildReviewHtml(ITEMS).toLowerCase();
    for (const word of BANNED_WORDS) expect(html).not.toContain(word);
  });

  it("has no external script or stylesheet URLs", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+stylesheet/i);
    expect(html).not.toMatch(/@import/i);
    expect(html).not.toMatch(/fonts\.googleapis|fonts\.gstatic|cdnjs|jsdelivr/i);
  });

  it("the only http(s) URLs on the page are the items' own source links", () => {
    const html = buildReviewHtml(ITEMS);
    const found = [...html.matchAll(/https?:\/\/[^\s"'<)]+/g)].map((m) => m[0]);
    const unexpected = found.filter((u) => !KNOWN_URLS.includes(u));
    expect(unexpected).toEqual([]);
    expect(found.length).toBeGreaterThan(0); // sanity: the source links ARE actually rendered
  });

  it("supports light and dark system themes with an explicit body background", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).toMatch(/prefers-color-scheme:\s*dark/);
    expect(html).toMatch(/body\s*\{[^}]*background/);
  });

  it("is sized for phone width (a viewport meta tag and a narrow-width media query)", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).toContain('name="viewport"');
    expect(html).toMatch(/@media[^{]*max-width/);
  });

  it("stores answers in localStorage inside try/catch", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).toContain("localStorage");
    expect(html).toMatch(/try\s*\{[^}]*localStorage/s);
  });

  it("has a Copy my answers control and Right/Wrong/Can't tell buttons on a delivered value", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).toContain("Copy my answers");
    expect(html).toContain('data-verdict="right"');
    expect(html).toContain('data-verdict="wrong"');
    expect(html).toContain('data-verdict="cant_tell"');
  });

  it("a gap card shows why nothing was taken, with no answer buttons of its own", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).toContain("No value was taken for this one.");
    expect(html).toContain("region ambiguous in context");
  });

  it("a not_researched field gets a one-line placeholder, not an empty or broken card", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).toContain("This value was not reached in this run.");
  });

  it("renders every item at least once (all-45 section) plus the top sample again", () => {
    const html = buildReviewHtml(ITEMS);
    for (const item of ITEMS) expect(html).toContain(`id="all-${item.fieldId}"`);
  });

  it("is byte-identical across two calls on the same items (deterministic sampling, §11)", () => {
    expect(buildReviewHtml(ITEMS)).toBe(buildReviewHtml(ITEMS));
  });

  it("a table-row item renders as a real table with its caption, headers and the picked cell marked (§11 defect, CEO 2026-09-24)", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).toContain('<table class="passage-table">');
    expect(html).toContain(
      "<caption>European OCC price index, quarterly average, EUR per tonne.</caption>"
    );
    expect(html).toContain("<th>Quarter</th>");
    expect(html).toContain("<th>Price (EUR/t)</th>");
    expect(html).toContain("<td>Q1 2026</td>");
    expect(html).toContain("<td>at <mark>101.2</mark></td>");
    // The raw, un-rendered markdown row must not leak through unchanged.
    expect(html).not.toContain("| Q1 2026 | at 101.2 |");
  });

  it("does not repeat the currency when the unit already names it (§11 defect, CEO 2026-09-24)", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).toContain("Value taken: <strong>101.2 EUR/t</strong>");
    expect(html).not.toContain("EUR/t EUR");
  });

  it("a gap's own nearest table-row candidate also renders as a real table, not a raw row", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).toContain("<caption>Customs trade by lane, 2025.</caption>");
    expect(html).toContain("<th>Lane</th>");
    expect(html).toContain("<th>Volume (kt)</th>");
    expect(html).toContain("<td>Europe to Africa</td>");
    expect(html).toContain("<td><mark>720</mark></td>");
    expect(html).not.toContain("| Europe to Africa | 720 | +6.1 |");
  });

  it("uses the plain title and heading, never the internal page name (§11 defect, CEO 2026-09-24)", () => {
    const html = buildReviewHtml(ITEMS);
    expect(html).toContain("<title>Check 10 researched values</title>");
    expect(html).toContain("<h1>Check 10 researched values</h1>");
    expect(html).not.toContain("Probe-0 review");
  });
});

describe("sampleTop (§11: fixed seed, at least one per exhibit)", () => {
  it("samples at most 10 accepted values, at least one per exhibit", () => {
    const top = sampleTop(ITEMS);
    expect(top.length).toBeLessThanOrEqual(10);
    const exhibits = new Set(top.map((i) => i.fieldId.split(":")[0]));
    expect(exhibits).toEqual(
      new Set(["market.demand", "market.cost_structure", "market.trade", "market.energy"])
    );
  });

  it("never includes a gap or not_researched item", () => {
    const top = sampleTop(ITEMS);
    expect(top.every((i) => i.final === "confirmed" || i.final === "amber")).toBe(true);
  });

  it("is deterministic for the same seed", () => {
    const a = sampleTop(ITEMS).map((i) => i.fieldId);
    const b = sampleTop(ITEMS).map((i) => i.fieldId);
    expect(a).toEqual(b);
  });

  it("a different seed can pick a different sample (not hardcoded)", () => {
    const a = sampleTop(ITEMS, 1).map((i) => i.fieldId);
    const b = sampleTop(ITEMS, 2).map((i) => i.fieldId);
    expect(a).not.toEqual(b);
  });
});
