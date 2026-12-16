// 2026-09-25 S1 (CTPO ruling): "paper & board" / "paper and board" / "paper & paperboard" and
// "export(s)", "shipping/shipments" are demand confusables; "U.S." / "US" / "USA" / "United States"
// are one region. Fixtures: short inline excerpts of real pages from the 2026-09-24 live run.
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { cutPage } from "../cut.js";
import { assembleCandidates, findRegionTokens, regionCanonical } from "../bind.js";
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
const regionWords = [...Object.values(registry.regions).flat(), ...registry.otherRegions];

describe("S1: confusable words", () => {
  it("S1-p1 'Global paper & board 422.2 million tonnes in 2022' is not containerboard demand", () => {
    const { r } = pick(
      "Global paper & board 422.2 million tonnes in 2022, down 1.5% from 2021.",
      "422.2",
      "market.demand:demand:2022"
    );
    expect(r.dims.measure).toMatchObject({ state: "mismatch" });
    expect(r.outcome).toBe("rejected");
  });
  it("'paper & paperboard' and 'paper and paperboard' too", () => {
    for (const w of ["paper & paperboard", "paper and paperboard"]) {
      expect(
        pick(`Global ${w} reached 420 million tonnes in 2022.`, "420", "market.demand:demand:2022")
          .r.outcome
      ).toBe("rejected");
    }
  });
  it("S7-p4: US exports and producers 'shipping' 2.6 million tons are not demand", () => {
    const text =
      "U.S. export of containerboard was nearly 5.1 million metric tons in 2023, making the U.S. the world’s largest exporter of corrugated case material, with leading producers shipping 2.6 million tons in 2023.";
    expect(pick(text, "5.1", "market.demand:demand:2023").r.outcome).toBe("rejected");
    const shipping = pick(
      "Globally, leading producers were shipping 2.6 million tons in 2023.",
      "2.6",
      "market.demand:demand:2023"
    ).r;
    expect(shipping.dims.measure.state).toBe("mismatch");
  });
});

describe("S1: US spellings are one region", () => {
  it("'U.S.', 'US', 'USA', 'United States' all map to one region, not a listed field region", () => {
    const keys = new Set(
      ["U.S.", "US", "USA", "United States", "U.S.A."].map((w) => regionCanonical(w, registry))
    );
    expect([...keys]).toEqual(["united_states"]);
  });
  it("two spellings in one clause are one region, not an ambiguity", () => {
    const { c } = pick(
      "In the United States (US), demand reached 36 Mt in 2025.",
      "36",
      "market.demand:demand:2025"
    );
    expect(c.bind.region).toMatchObject({ state: "bound" });
  });
  it("the pronoun 'us' and the currency 'US$' are not the United States", () => {
    expect(findRegionTokens("Contact us for the global figures.", regionWords)).toEqual(["global"]);
    expect(findRegionTokens("European TTF averaged US$ 16/MMBtu.", regionWords)).toEqual([
      "European",
    ]);
  });
});
