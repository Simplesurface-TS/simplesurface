// 2026-09-25 fix A (CTPO: bug): a unit binds only to its OWN number -- never to a unit word that
// belongs to another number in the same clause or sentence. Fixtures: short inline excerpts of
// real pages from the 2026-09-24 live run.
import { describe, expect, it } from "vitest";
import { loadRegistry } from "../plan.js";
import { cutPage } from "../cut.js";
import { assembleCandidates } from "../bind.js";

const registry = loadRegistry();
const unitOf = (text: string, raw: string) => {
  for (const p of cutPage("S1", text)) {
    const c = assembleCandidates(p, "dot-decimal", registry).find((x) => x.raw === raw);
    if (c) return c.bind.unit;
  }
  throw new Error(`no candidate "${raw}"`);
};

// S7.txt (industryresearch.biz), passage S7-p30.
const S7_P30 =
  "Other applications total about USD 15,325 million in 2025 (~8 percent share), with CAGR 4.24 percent.";
// S7.txt, passage S7-p9.
const S7_P9 =
  "U.S. shipments dropped prompting closures of four production facilities and about 1 percent workforce layoffs at a major company (~674 jobs) in early 2025.";

describe("A: a unit binds only to its own number", () => {
  it("S7-p30: 15,325 does not take '8 percent''s unit (it was accepted as a 15,325% cost share)", () => {
    expect(unitOf(S7_P30, "15,325").state).toBe("absent");
    expect(unitOf(S7_P30, "8")).toMatchObject({ state: "bound", token: "percent" });
    expect(unitOf(S7_P30, "4.24")).toMatchObject({ state: "bound", token: "percent" });
  });
  it("S7-p9: '~674 jobs' does not take '1 percent''s unit from earlier in the clause", () => {
    expect(unitOf(S7_P9, "674").state).toBe("absent");
    expect(unitOf(S7_P9, "about 1")).toMatchObject({ state: "bound", token: "percent" });
  });
  it("a range's first number gets no unit of its own ('USD 11-13/MBtu', S18-p43)", () => {
    expect(
      unitOf(
        "Oil-indexed LNG prices oscillated in an estimated range of USD 11-13/MBtu, averaging around 10% above their Q2 2025 levels.",
        "11"
      ).state
    ).toBe("absent");
  });
  it("its own unit is still found: '16/MBtu in Q2 2026' (S18-p40), '192 million tons' (S78)", () => {
    expect(
      unitOf(
        "In Europe, TTF spot prices rose by 32% y-o-y to an average close to USD 16/MBtu in Q2 2026.",
        "16"
      )
    ).toMatchObject({ state: "bound", token: "MBtu" });
    expect(
      unitOf(
        "It reached 192 million tons, with Asia accounting for over half that figure (95 million tons).",
        "192"
      )
    ).toMatchObject({ state: "bound", token: "tons" });
  });
  it("a unit named once for the whole clause, not glued to another number, still binds ('measured in tonnes')", () => {
    expect(unitOf("Volumes, measured in tonnes, were 42 across the region.", "42")).toMatchObject({
      state: "bound",
      token: "tonnes",
    });
  });
});
