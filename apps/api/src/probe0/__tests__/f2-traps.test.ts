// 2026-09-25 F2 (CTPO): the last three traps -- the heading feeds the confusable check (S1-p1
// 422.2, which the paid replay accepted), a range endpoint is not a value (S7-p24 "25–30"), and
// the other-product check covers the number's own sentence ("packaging paper", S8-p2 223.3).
// Fixtures: short inline excerpts of the real pages from the 2026-09-24 live run.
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

describe("F2: the heading feeds the confusable check", () => {
  it("S1-p1: '#### Global paper & board' over '422.2 million tonnes in 2022' is not containerboard demand", () => {
    const { r } = pick(
      "-1.4% in 2023\n\n#### Global paper & board\n\n422.2 million tonnes in 2022, down 1.5% from 2021",
      "422.2",
      "market.demand:demand:2022"
    );
    expect(r.dims.measure.state).toBe("mismatch");
    expect(r.outcome).toBe("rejected");
  });
  it("a cue word in the number's own sentence still wins over a confusable heading", () => {
    const { r } = pick(
      "#### Global paper & board\n\nGlobal containerboard demand reached 188.3 million tonnes in 2022.",
      "188.3",
      "market.demand:demand:2022"
    );
    expect(r.dims.measure.state).not.toBe("mismatch");
  });
});

describe("F2: one end of a range is not a value", () => {
  it("S7-p24: 'typically 25–30 percent of total volume' -- neither 25 nor 30", () => {
    const text =
      "Consumer goods packaging accounted for tens of millions of tons in 2023 globally, typically 25–30 percent of total volume.";
    for (const raw of ["25", "30"]) {
      const { c, r } = pick(text, raw, "market.demand:demand:2023");
      expect(c.bind.range).toBe(true);
      expect(r.outcome).toBe("rejected");
    }
  });
  it("S18-p43: 'USD 11-13/MBtu' -- neither 11 nor -13", () => {
    const text =
      "In Europe, TTF prices oscillated in an estimated range of USD 11-13/MBtu in Q2 2025.";
    expect(pick(text, "11", "market.energy:gas:Q2 2025").c.bind.range).toBe(true);
    expect(pick(text, "-13", "market.energy:gas:Q2 2025").c.bind.range).toBe(true);
  });
  it("not ranges: 'from 42.1 Mt in 2024 to 43.0 Mt', 'rose 5% to 110 Mt', 'by USD 30/t to USD 635/t'", () => {
    expect(
      pick(
        "Global containerboard demand rose from 42.1 Mt in 2024 to 43.0 Mt in 2025.",
        "43.0",
        "market.demand:demand:2025"
      ).c.bind.range
    ).toBeUndefined();
    expect(
      pick(
        "Global containerboard demand rose 5% to 110 Mt in 2025.",
        "5",
        "market.demand:demand:2025"
      ).c.bind.range
    ).toBeUndefined();
    expect(
      pick(
        "In Europe OCC prices rose by USD 30/t to USD 635/t in Q2 2025.",
        "30",
        "market.energy:occ:Q2 2025"
      ).c.bind.range
    ).toBeUndefined();
  });
});

describe("F2: another product in the number's own sentence", () => {
  it("S8-p2: 'global in-scope packaging-paper volume ... 223.3 Mn tonnes in 2025' is not containerboard demand", () => {
    const { r } = pick(
      "Demand ties to physical goods movement: global in-scope packaging-paper volume reached approximately 223.3 Mn tonnes in 2025.",
      "223.3",
      "market.demand:demand:2025"
    );
    expect(r.reasons.join(" ")).toContain("different product");
    expect(r.outcome).toBe("rejected");
  });
  it("a containerboard figure in its own clause survives another product in a different clause", () => {
    const { r } = pick(
      "Global containerboard demand reached 210 Mt in 2025, while cartonboard demand grew 2%.",
      "210",
      "market.demand:demand:2025"
    );
    expect(r.reasons.join(" ")).not.toContain("different product");
  });
});
