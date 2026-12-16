// 2026-09-25 S3 (CTPO ruling): a table cell's own column header counts as that candidate's concept
// text; a header that names a different product or a confusable rejects the value. Fixture: the
// real S8 (kenresearch.com) table from the 2026-09-24 run, inline.
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { cutPage } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import type { Source } from "../types.js";

const plan = loadPlan();
const registry = loadRegistry();
const S8_TITLE = "Global Packaging Paper Market Share, Companies & Trends Report 2025-2032";
const source: Source = {
  id: "S1",
  url: "https://example.com/p",
  title: S8_TITLE,
  host: "www.kenresearch.com",
  tier: 4,
  format: "html",
  exaPublished: null,
  textDate: null,
  pageDate: null,
  pageDateFrom: "none",
  chars: 0,
  readInFull: true,
  convention: "dot-decimal",
  contentSha256: "",
  via: "lap1",
  readMs: 0,
  fetchedAt: "2026-09-24T00:00:00Z",
};
function check(text: string, raw: string, fieldId: string) {
  for (const p of cutPage("S1", text)) {
    const c = assembleCandidates(p, "dot-decimal", registry, { title: source.title }).find(
      (x) => x.raw === raw
    );
    if (c)
      return checkCandidate(
        plan.fields.find((f) => f.id === fieldId)!,
        c,
        c.bind,
        p,
        source,
        registry,
        p.text
      );
  }
  throw new Error(`no candidate "${raw}"`);
}
const S8_TABLE = [
  "Market Breakdown Historical Data (2020-2024) • Base Data (2025) • Forecast Data (2026-2032)",
  "",
  "| Year | Market Size (USD Mn) | YoY Growth (%) | Containerboard Volume (Mn Tonnes) | Sack & Other Kraft Volume (Mn Tonnes) | Blended ASP (USD/Tonne) | Period |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  "| 2021 | $122,100 Mn | +5.3% | 198.4 | 11.6 | $#% | Forecast |",
  "| 2022 | $128,800 Mn | +5.5% | 204.4 | 12.1 | $#% | Forecast |",
  "| 2025 | $137,100 Mn | +3.5% | 210.3 | 13.0 | $#% | Forecast |",
].join("\n");

describe("S3: a column header naming a different product or a confusable rejects the cell", () => {
  for (const [year, raw] of [
    ["2021", "11.6"],
    ["2022", "12.1"],
    ["2025", "13.0"],
  ] as const) {
    it(`S8 ${year}: ${raw} under 'Sack & Other Kraft Volume (Mn Tonnes)' is not containerboard demand`, () => {
      const r = check(S8_TABLE, raw, `market.demand:demand:${year}`);
      expect(r.dims.measure.state).toBe("mismatch");
      expect(r.reasons.join(" ")).toContain("(S3)");
      expect(r.outcome).toBe("rejected");
    });
  }
  it("the same rows' 'Containerboard Volume (Mn Tonnes)' cells are unaffected (amber)", () => {
    expect(check(S8_TABLE, "204.4", "market.demand:demand:2022").outcome).toBe("amber");
    expect(check(S8_TABLE, "198.4", "market.demand:demand:2021").outcome).toBe("amber");
  });
  it("a confusable in the header ('Production') rejects a demand value", () => {
    const t =
      "Global containerboard, Mt\n\n| Year | Production (Mt) |\n| --- | --- |\n| 2024 | 205.0 |";
    expect(check(t, "205.0", "market.demand:demand:2024").reasons.join(" ")).toContain("(S3)");
  });
  it("a cue word in the header still counts as the concept ('Containerboard demand (Mt)' -> confirmed)", () => {
    const t =
      "Global market\n\n| Year | Containerboard demand (Mt) |\n| --- | --- |\n| 2024 | 205.0 |";
    expect(check(t, "205.0", "market.demand:demand:2024").dims.measure.state).not.toBe("mismatch");
  });
});
