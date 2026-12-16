// 2026-09-25 R5b (CTPO ruling): no concept word AND no region -> rejected (was amber). Fixture
// S18-p58 is a short inline excerpt of the real IEA page (2026-09-24 run).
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

describe("R5b: no concept word and no region -> rejected", () => {
  it("S18-p58 '(or 22%)' of LNG loadings from Malaysia is not a cost share (was amber for every cost-share field)", () => {
    const r = check(
      "Following a heavy maintenance schedule at the Bintulu complex in 2025, loadings from Malaysia were up by about 4 bcm (or 22%) y-o-y.",
      "22",
      "market.cost_structure:fibre:europe"
    );
    expect(r.outcome).toBe("rejected");
    expect(r.reasons.join(" ")).toContain("(R5b)");
  });
  it("gas: no cue word, no region -> rejected", () => {
    const r = check(
      "Prices averaged EUR 35.7 per MWh in Q2 2025.",
      "35.7",
      "market.energy:gas:Q2 2025"
    );
    expect(r.reasons).toEqual([expect.stringContaining("(R5b)")]);
  });
  it("region stated, no cue -> still amber", () => {
    expect(
      check(
        "In Europe, prices averaged EUR 35.7 per MWh in Q2 2025.",
        "35.7",
        "market.energy:gas:Q2 2025"
      ).outcome
    ).toBe("amber");
  });
  it("cue stated, no region -> still amber", () => {
    expect(
      check("TTF averaged EUR 35.7 per MWh in Q2 2025.", "35.7", "market.energy:gas:Q2 2025")
        .outcome
    ).toBe("amber");
  });
});
