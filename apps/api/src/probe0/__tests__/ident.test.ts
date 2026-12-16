// 2026-09-25 IDENT (CTPO ruling): the dimension that tells a target's fields apart must be stated --
// the lane for trade fields, the component's own word for cost shares ("other" needs "other costs"
// or equivalent; "other European countries" does not count). S9-p13 is a short inline excerpt of
// the real Cepi page (2026-09-24 run).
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

describe("IDENT: cost shares need their own component word", () => {
  it("S9-p13: 'other European countries ... 33.5% of total European exports' is not the 'other' cost share", () => {
    const r = check(
      "In terms of market share, other European countries remain the main markets for exports in 2025 with 33.5% of total European exports.",
      "33.5",
      "market.cost_structure:other:europe"
    );
    expect(r.outcome).toBe("rejected");
    // Since fix 3 the nearer 'exports' (another concept's cue) rejects it first; without it, IDENT does.
    expect(r.reasons.join(" ")).toContain("'exports' is a cue for a different concept");
    const noCue = check(
      "In terms of market share, other European countries remain the main markets in 2025 with 33.5% of the total.",
      "33.5",
      "market.cost_structure:other:europe"
    );
    expect(noCue.outcome).toBe("rejected");
    expect(noCue.reasons.join(" ")).toContain("(IDENT)");
  });
  it("'Other costs made up 12% of production costs' IS the 'other' share", () => {
    expect(
      check(
        "In Europe, other costs made up 12% of production costs in 2025.",
        "12",
        "market.cost_structure:other:europe"
      ).outcome
    ).toBe("confirmed");
  });
  it("a cost-breakdown table row labelled 'Other' counts", () => {
    const table =
      "Cost breakdown, Europe 2025\n\n| Component | Share of cost (%) |\n| --- | --- |\n| Other | 12 |";
    expect(check(table, "12", "market.cost_structure:other:europe").outcome).not.toBe("rejected");
  });
  it("equivalents of 'other costs': a list item in a cost breakdown, and a row labelled 'other' with no cost word in the caption", () => {
    const list =
      "Asia's converting cost breakdown, 2025: fibre was 41.0% share; energy was 17.5% share; other was 9.0% share.";
    expect(check(list, "9.0", "market.cost_structure:other:asia").outcome).not.toBe("rejected");
    const table =
      "Share by component, per cent, 2025.\n\n| Component | Europe | North America |\n|---|---|---|\n| fibre | 38.0 | 36.5 |\n| other | 8.0 | 10.0 |";
    expect(check(table, "8.0", "market.cost_structure:other:europe").outcome).toBe("confirmed");
  });

  it("a fibre share is not an energy share: generic 'cost' plus another component's word is rejected", () => {
    const text = "In Europe, fibre made up 24.5% of production cost in 2025.";
    expect(check(text, "24.5", "market.cost_structure:fibre:europe").outcome).toBe("confirmed");
    const energy = check(text, "24.5", "market.cost_structure:energy:europe");
    expect(energy.outcome).toBe("rejected");
    // Since fix 3 the sibling's nearer word rejects it first; with no component word at all, IDENT does.
    expect(energy.reasons.join(" ")).toContain("'fibre' is a cue for a different concept");
    const generic = check(
      "In Europe, one item made up 24.5% of production cost in 2025.",
      "24.5",
      "market.cost_structure:energy:europe"
    );
    expect(generic.outcome).toBe("rejected");
    expect(generic.reasons.join(" ")).toContain("no 'energy' component word");
  });
});

describe("IDENT: trade fields need their lane", () => {
  it("'Containerboard exports grew 9% in 2025' names no lane -> rejected (was amber for every lane)", () => {
    const r = check("Containerboard exports grew 9% in 2025.", "9", "market.trade:eu_asia:change");
    expect(r.outcome).toBe("rejected");
    expect(r.reasons.join(" ")).toContain("no lane stated");
  });
  it("with the lane stated IDENT has no objection (the lane's two regions still make 'region' ambiguous -- a separate, older issue)", () => {
    const r = check(
      "Europe's exports to Asia grew 9% in 2025.",
      "9",
      "market.trade:eu_asia:change"
    );
    expect(r.dims.entity.state).toBe("ok");
    expect(r.reasons.join(" ")).not.toContain("(IDENT)");
  });
});
