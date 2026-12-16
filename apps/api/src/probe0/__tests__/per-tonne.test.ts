// 2026-09-25 fix B (CTPO: bug): "/tonne", "/t", "per tonne" and "per ton" mark a price per tonne,
// never a mass. Fixture S18-p49 is a short inline excerpt of the real IEA page (2026-09-24 run).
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

describe("B: a per-tonne figure is a price, never a mass", () => {
  it("S18-p49 'USD 800/tonne' is not 800 t (= 0.0008 Mt) of containerboard demand", () => {
    const { c, r } = pick(
      "Globally, prices doubled during the March-May 2026 period compared with last year, to an average of near USD 800/tonne in 2022.",
      "800",
      "market.demand:demand:2022"
    );
    expect(c.bind.unit).toMatchObject({ state: "bound", token: "/tonne" });
    expect(r.dims.unit.state).toBe("mismatch");
    expect(r.outcome).toBe("rejected");
  });
  for (const [unitText, fieldId] of [
    ["/t", "market.demand:demand:2024"],
    ["per ton", "market.demand:demand:2024"],
    ["per tonne", "market.trade:eu_asia:volume"],
    ["/tons", "market.trade:eu_asia:volume"],
  ] as const) {
    it(`'${unitText}' never converts to a mass for ${fieldId.split(":").slice(-2).join(":")}`, () => {
      const { r } = pick(
        `Europe's exports to Asia of containerboard averaged USD 640${unitText.startsWith("/") ? "" : " "}${unitText} globally in 2024 and 2025.`,
        "640",
        fieldId
      );
      expect(r.dims.unit.state).toBe("mismatch");
    });
  }
  it("the same forms are the OCC price unit: 'EUR 120/tonne', 'EUR 120 per ton'", () => {
    for (const t of [
      "In Europe, OCC prices averaged EUR 120/tonne in Q2 2025.",
      "In Europe, OCC prices averaged EUR 120 per ton in Q2 2025.",
    ]) {
      const { r } = pick(t, "120", "market.energy:occ:Q2 2025");
      expect(r.dims.unit.state).toBe("ok");
    }
  });
  it("'USD/t' is still read as one token, not as '/t'", () => {
    const { c } = pick(
      "In Europe, OCC averaged 120 USD/t in Q2 2025.",
      "120",
      "market.energy:occ:Q2 2025"
    );
    expect(c.bind.unit).toMatchObject({ state: "bound", token: "USD/t" });
  });
});
