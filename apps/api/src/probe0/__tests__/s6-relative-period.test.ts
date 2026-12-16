// 2026-09-25 S6 (CTPO ruling): a period stated as "the previous year" / "last year" relative to a
// date is the number's period only if it resolves exactly; otherwise rejected. Fixture S9-p5 is a
// short inline excerpt of the real Cepi page (2026-09-24 run).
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
function pick(text: string, raw: string, fieldId: string) {
  for (const p of cutPage("S1", text)) {
    const c = assembleCandidates(p, "dot-decimal", registry, { title: source.title }).find(
      (x) => x.raw === raw
    );
    if (c)
      return {
        c,
        r: checkCandidate(
          plan.fields.find((f) => f.id === fieldId)!,
          c,
          c.bind,
          p,
          source,
          registry,
          p.text
        ),
      };
  }
  throw new Error(`no candidate "${raw}"`);
}
const S9_P5 =
  "Remaining close to the average level observed during the last 5 years and benefiting from more stable operating conditions, European market pulp production increased by 2.1% in 2025, in contrast with the decline observed during the previous year (-1.0%).";

describe("S6: relative periods", () => {
  it("S9-p5: '(-1.0%)' of 'the previous year' resolves to 2024 -- not the fibre share of 2025", () => {
    const { c, r } = pick(S9_P5, "-1.0", "market.cost_structure:fibre:europe");
    expect(c.bind.period).toMatchObject({ state: "bound", token: "2024", via: "relative" });
    expect(r.dims.period.state).toBe("mismatch");
    expect(r.outcome).toBe("rejected");
  });
  it("the same sentence's '2.1% in 2025' keeps 2025", () => {
    expect(pick(S9_P5, "2.1", "market.cost_structure:fibre:europe").c.bind.period).toMatchObject({
      token: "2025",
      via: "pattern",
    });
  });
  it("'last year' with no anchor in the sentence does not resolve -> rejected", () => {
    const { c, r } = pick(
      "Global containerboard demand fell 3% last year.",
      "3",
      "market.trade:eu_asia:change"
    );
    expect(c.bind.period.state).toBe("ambiguous");
    expect(r.outcome).toBe("rejected");
  });
  it("a comparison base is not the number's period: 'up 3% on last year' in a 2025 sentence stays 2025", () => {
    expect(
      pick(
        "In 2025 global containerboard demand was up 3% on last year.",
        "3",
        "market.demand:demand:2025"
      ).c.bind.period
    ).toMatchObject({ token: "2025" });
  });
  it("quarters: 'EUR 35/MWh the previous quarter' next to Q3 2025 resolves to Q2 2025", () => {
    const { c } = pick(
      "In Q3 2025 TTF averaged EUR 33/MWh after EUR 35/MWh the previous quarter.",
      "35",
      "market.energy:gas:Q2 2025"
    );
    expect(c.bind.period).toMatchObject({ state: "bound", token: "Q2 2025", via: "relative" });
  });
  it("'year-on-year' is not a relative period", () => {
    expect(
      pick(
        "Europe's exports to Asia grew 9% year-on-year in 2025.",
        "9",
        "market.trade:eu_asia:change"
      ).c.bind.period.via
    ).not.toBe("relative");
  });
});
