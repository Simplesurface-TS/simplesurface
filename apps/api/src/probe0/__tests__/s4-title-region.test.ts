// 2026-09-25 S4 (CTPO ruling): the page-title region fallback applies only when the number's own
// sentence or cell names no region or region-like entity; "CEPI countries" maps to Europe.
// Fixture S8-p34 is a short inline excerpt of the real kenresearch.com page (2026-09-24 run).
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { cutPage } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import type { Source } from "../types.js";

const plan = loadPlan();
const registry = loadRegistry();
const GLOBAL_TITLE = "Global Packaging Paper Market Share, Companies & Trends Report 2025-2032";
const source: Source = {
  id: "S1",
  url: "https://example.com/p",
  title: GLOBAL_TITLE,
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

describe("S4: the page title supplies a region only when the number's own context names none", () => {
  it("S8-p34 '49.5 Mn tonnes (2025, CEPI countries)' is Europe, not the title's 'Global'", () => {
    const { c, r } = pick(
      "49.5 Mn tonnes (2025, CEPI countries) provides meaningful conversion scale.",
      "49.5",
      "market.demand:demand:2025"
    );
    expect(c.bind.region).toMatchObject({ state: "bound", token: "CEPI countries" });
    expect(r.dims.region.state).toBe("mismatch");
    expect(r.outcome).toBe("rejected");
  });
  it("an unlisted group of countries blocks the title fallback (region absent, not 'Global')", () => {
    const { c } = pick(
      "Containerboard demand reached 49.5 Mt in 2025 across OECD countries.",
      "49.5",
      "market.demand:demand:2025"
    );
    expect(c.bind.region.state).toBe("absent");
  });
  it("with no region-like entity the title still applies", () => {
    const { c, r } = pick(
      "Containerboard demand reached 210.3 Mt in 2025.",
      "210.3",
      "market.demand:demand:2025"
    );
    expect(c.bind.region).toMatchObject({ state: "bound", via: "page" });
    expect(r.dims.region.state).toBe("ok");
  });
  it("a table cell's own row label naming member states blocks it too", () => {
    const t =
      "Volume table, 2025\n\n| Area | Containerboard demand (Mt) |\n| --- | --- |\n| EU member states | 44.0 |";
    expect(pick(t, "44.0", "market.demand:demand:2025").c.bind.region.via).not.toBe("page");
  });
});
