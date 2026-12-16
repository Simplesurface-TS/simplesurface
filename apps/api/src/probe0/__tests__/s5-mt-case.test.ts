// 2026-09-25 S5 (CTPO ruling): "MT" in capitals means metric tonnes, never megatonnes; "Mt" means
// megatonnes; any other casing is ambiguous and rejected rather than guessed.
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

describe("S5: MT vs Mt", () => {
  it("'Mt' is megatonnes: 43.0 Mt is 43 Mt", () => {
    const { c, r } = pick(
      "Global containerboard demand reached 43.0 Mt in 2025.",
      "43.0",
      "market.demand:demand:2025"
    );
    expect(c.bind.unit.token).toBe("Mt");
    expect(r.convertedValue).toBe(43);
  });
  it("'MT' is metric tonnes: 500 MT is 0.0005 Mt, and 0.5 kt for a trade-volume field", () => {
    const { c, r } = pick(
      "Global containerboard demand reached 500 MT in 2025.",
      "500",
      "market.demand:demand:2025"
    );
    expect(c.bind.unit.token).toBe("MT");
    expect(r.convertedValue).toBe(0.0005);
    expect(
      pick("Europe's exports to Asia reached 500 MT in 2025.", "500", "market.trade:eu_asia:volume")
        .r.convertedValue
    ).toBe(0.5);
  });
  it("'40 mn MT' (S21's 'Over 40 mn MT growth') is 40 million metric tonnes = 40 Mt", () => {
    expect(
      pick(
        "Global containerboard demand grew by 40 mn MT in 2025.",
        "40",
        "market.demand:demand:2025"
      ).r.convertedValue
    ).toBe(40);
  });
  it("'mt' (case unclear) is rejected, not guessed", () => {
    const { r } = pick(
      "Global containerboard demand reached 43 mt in 2025.",
      "43",
      "market.demand:demand:2025"
    );
    expect(r.dims.unit.state).toBe("ambiguous");
    expect(r.outcome).toBe("rejected");
  });
});
