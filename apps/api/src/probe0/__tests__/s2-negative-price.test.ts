// 2026-09-25 S2 (CTPO ruling): a price field never accepts a negative value. Fixtures S18-p42 /
// S18-p43 are short inline excerpts of the real IEA page (2026-09-24 run).
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { cutPage } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import type { Source } from "../types.js";

const plan = loadPlan();
const registry = loadRegistry();
const source: Source = {
  id: "S1",
  url: "https://example.com/p",
  title: "Test page",
  host: "example.com",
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

describe("S2: a price field never accepts a negative value", () => {
  it("S18-p42: 'Seasonal price spreads on TTF averaged EUR -1.3/MWh in Q2 2026' (a spread) is rejected", () => {
    const r = check(
      "In Europe, seasonal price spreads on TTF averaged EUR -1.3/MWh in Q2 2026 (with winter contracts trading at a discount to spot prices).",
      "-1.3",
      "market.energy:gas:Q2 2026"
    );
    expect(r.outcome).toBe("rejected");
    expect(r.reasons[0]).toContain("(S2)");
  });
  it("S18-p43: the '-13' of the range 'USD 11-13/MBtu' is not a price", () => {
    const r = check(
      "In Europe, TTF prices oscillated in an estimated range of USD 11-13/MBtu in Q2 2025.",
      "-13",
      "market.energy:gas:Q2 2025"
    );
    expect(r.outcome).toBe("rejected");
  });
  it("an OCC price too; a positive price is unaffected", () => {
    expect(
      check(
        "In Europe, OCC averaged EUR -5 per tonne in Q2 2025.",
        "-5",
        "market.energy:occ:Q2 2025"
      ).reasons[0]
    ).toContain("(S2)");
    expect(
      check(
        "In Europe, TTF averaged EUR 35.7 per MWh in Q2 2025.",
        "35.7",
        "market.energy:gas:Q2 2025"
      ).reasons.join(" ")
    ).not.toContain("(S2)");
  });
  it("a negative CHANGE is still allowed (not a price field)", () => {
    expect(
      check(
        "Europe's exports to Asia fell 3.5% in 2025.",
        "3.5",
        "market.trade:eu_asia:change"
      ).reasons.join(" ")
    ).not.toContain("(S2)");
  });
});
