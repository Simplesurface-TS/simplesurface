// Fix 5 (CTPO 2026-09-25): (a) a table whose caption or column header marks growth ("Évolution
// (en %)", "variation (%)", "change (%)", "growth (%)", "% y/y") binds its cells as a growth measure,
// each signed as the cell writes it; (b) English "expected to reach X" and "set to reach X" bind as a
// level with forecast wording, and the existing forecast rule (F5a) then applies. The S8 row is the
// 2026-09-25 live run's own Ken Research table.
import { describe, expect, it } from "vitest";
import { loadPlanById, loadRegistryById } from "../plan.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import { detectConvention } from "../numbers.js";
import type { Passage, Source } from "../types.js";

function source(pageDate: string | null): Source {
  return {
    id: "S1",
    url: "https://example.fr/1",
    title: "",
    host: "example.fr",
    tier: 3,
    format: "html",
    exaPublished: null,
    textDate: null,
    pageDate,
    pageDateFrom: pageDate ? "text" : "none",
    chars: 0,
    readInFull: true,
    convention: "unknown",
    contentSha256: "",
    via: "lap1",
    readMs: 0,
    fetchedAt: "",
  };
}
function run(
  text: string,
  fieldId: string,
  value: number,
  opts: { over?: Partial<Passage>; pageDate?: string; planId?: string } = {}
) {
  const planId = opts.planId ?? "section-b";
  const plan = loadPlanById(planId);
  const registry = loadRegistryById(planId);
  const passage: Passage = {
    id: "S1-p1",
    sourceId: "S1",
    kind: "sentence",
    text,
    start: 0,
    end: text.length,
    locator: "paragraph 1",
    ...opts.over,
  };
  const candidate = assembleCandidates(passage, detectConvention(text), registry, {
    title: "",
  }).find((c) => Math.abs(c.value - value) < 1e-9);
  if (!candidate) throw new Error(`no candidate ${value} in ${JSON.stringify(text)}`);
  const field = plan.fields.find((f) => f.id === fieldId)!;
  const result = checkCandidate(
    field,
    candidate,
    candidate.bind,
    passage,
    source(opts.pageDate ?? null),
    registry,
    text
  );
  return {
    bind: candidate.bind,
    result,
    dims: Object.fromEntries(Object.entries(result.dims).map(([d, c]) => [d, c.state])),
  };
}
const table = (caption: string, headers: string[], rowLabel: string): Partial<Passage> => ({
  kind: "table_row",
  caption,
  headers,
  rowLabel,
});

describe("fix 5a: a growth caption or column header makes its cells growth rates", () => {
  it("FR, Leem style: an 'Évolution ... (en %)' caption; each cell keeps its own sign", () => {
    const over = table(
      "Évolution du chiffre d'affaires des médicaments en France (en %)",
      ["Année", "Ville", "Hôpital"],
      "2025"
    );
    const retail = run("| 2025 | -1,8 | +4,6 |", "market.segments:retail:change_2025", -1.8, {
      over,
    });
    expect(retail.bind.measure).toEqual({ state: "bound", subType: "growth", via: "caption" });
    expect(retail.result).toMatchObject({ outcome: "confirmed", convertedValue: -1.8 });
    expect(
      run("| 2025 | -1,8 | +4,6 |", "market.segments:hospital:change_2025", 4.6, { over }).result
    ).toMatchObject({ outcome: "confirmed", convertedValue: 4.6 });
  });

  it("FR customs style: only the 'Variation (%)' column is growth; the Md€ column beside it is not", () => {
    const over = table(
      "Commerce extérieur de produits pharmaceutiques de la France en 2025",
      ["Flux", "Md€", "Variation (%)"],
      "Exportations"
    );
    const change = run("| Exportations | 38,4 | 2,1 |", "market.trade:exports:change_2025", 2.1, {
      over,
    });
    expect(change.bind.measure).toEqual({ state: "bound", subType: "growth", via: "header" });
    expect(change.result).toMatchObject({
      outcome: "confirmed",
      convertedValue: 2.1,
      valueUnit: "%",
    });
    const level = run("| Exportations | 38,4 | 2,1 |", "market.trade:exports:2025", 38.4, { over });
    expect(level.bind.measure.subType).toBeUndefined();
    expect(level.dims.measure).toBe("absent"); // a level column: no level phrase in a table, as before
  });

  it("EN: a '% y/y' column and a 'Change (%)' column; a negative cell stays negative", () => {
    const yy = table("French pharmaceutical trade, 2025", ["Flow", "EUR bn", "% y/y"], "Imports");
    expect(
      run("| Imports | 30.2 | -1.4 |", "market.trade:imports:change_2025", -1.4, { over: yy })
        .result
    ).toMatchObject({ outcome: "confirmed", convertedValue: -1.4 });
    const ch = table(
      "French pharmaceutical trade, 2025",
      ["Flow", "EUR bn", "Change (%)"],
      "Exports"
    );
    expect(
      run("| Exports | 38.4 | 2.1 |", "market.trade:exports:change_2025", 2.1, { over: ch }).bind
        .measure
    ).toMatchObject({ subType: "growth", via: "header" });
  });

  it("S8 (section A, live): the 'YoY Growth (%)' column is growth; the volume column beside it is untouched", () => {
    const over = table(
      "Market Breakdown Historical Data (2020-2024) • Base Data (2025) • Forecast Data (2026-2032)",
      [
        "Year",
        "Market Size (USD Mn)",
        "YoY Growth (%)",
        "Containerboard Volume (Mn Tonnes)",
        "Sack & Other Kraft Volume (Mn Tonnes)",
        "Blended ASP (USD/Tonne)",
        "Period",
      ],
      "2025"
    );
    const row = "| 2025 | $137,100 Mn | +3.5% | 210.3 | 13.0 | $#% | Forecast |";
    expect(
      run(row, "market.demand:demand:2025", 3.5, { over, planId: "section-a" }).bind.measure
    ).toMatchObject({ subType: "growth", via: "header" });
    expect(
      run(row, "market.demand:demand:2025", 210.3, { over, planId: "section-a" }).bind.measure
    ).toEqual({ state: "absent" });
  });

  it("a growth table is not a level: its cells are refused for a level field", () => {
    const over = table(
      "Évolution du chiffre d'affaires des médicaments en France (en %)",
      ["Année", "Ville", "Hôpital"],
      "2025"
    );
    expect(
      run("| 2025 | 21,9 | 10,3 |", "market.segments:hospital:sales_2025", 10.3, { over }).result
        .outcome
    ).toBe("rejected");
  });

  it("a share caption keeps its cells shares, even when it starts 'Évolution de la part ... (en %)'", () => {
    const over = table(
      "Évolution de la part des génériques dans le marché remboursable en France (en %)",
      ["Année", "En volume", "En valeur"],
      "2024"
    );
    const r = run("| 2024 | 40,2 | 58,1 |", "market.generics:volume:2024", 40.2, { over });
    expect(r.bind.measure).toEqual({ state: "bound", subType: "share", via: "caption" });
    expect(r.result.outcome).toBe("confirmed");
  });

  it("a row whose cells do not line up with its headers takes no growth from a header", () => {
    const over = table("French pharmaceutical trade, 2025", ["Flow", "EUR bn", "% y/y"], "Imports");
    expect(
      run("| Imports | -1.4 |", "market.trade:imports:change_2025", -1.4, { over }).bind.measure
    ).toEqual({ state: "absent" });
  });
});

describe("fix 5b: 'expected to reach' and 'set to reach' are a level with forecast wording", () => {
  it("'is expected to reach EUR 32.5 billion' binds a level; on a page dated before 2025 ends, F5a rejects it", () => {
    const { bind, result, dims } = run(
      "The French medicines market is expected to reach EUR 32.5 billion in 2025.",
      "market.sales:sales:2025",
      32.5,
      { pageDate: "2025-02-01" }
    );
    expect(bind.measure).toEqual({ state: "bound", subType: "level", via: "pattern" });
    expect(bind.forecast).toBe("forecast");
    expect(dims).toMatchObject({ measure: "ok", period: "mismatch" });
    expect(result.reasons[0]).toContain(
      "forecast wording bound on an actual field, page dated 2025-02-01"
    );
  });

  it("'are set to reach EUR 39.0 billion' is forecast wording too (it was read as an actual)", () => {
    const { bind, result } = run(
      "French pharmaceutical exports are set to reach EUR 39.0 billion in 2025.",
      "market.trade:exports:2025",
      39,
      { pageDate: "2025-05-02" }
    );
    expect(bind.measure).toMatchObject({ state: "bound", subType: "level" });
    expect(bind.forecast).toBe("forecast");
    expect(result.outcome).toBe("rejected");
  });

  it("with no page date the forecast is amber, never confirmed; after the year ended F5a lets the value through", () => {
    expect(
      run(
        "The French medicines market is expected to reach EUR 32.5 billion in 2025.",
        "market.sales:sales:2025",
        32.5
      ).result.outcome
    ).toBe("amber");
    expect(
      run(
        "French pharmaceutical exports are set to reach EUR 39.0 billion in 2025.",
        "market.trade:exports:2025",
        39,
        { pageDate: "2026-05-02" }
      ).result.outcome
    ).toBe("confirmed");
  });

  it("section A: 'is set to reach 244 million tons' is a forecast level", () => {
    const { bind } = run(
      "Global containerboard demand is set to reach 244 million tons in 2027.",
      "market.demand:demand:2027",
      244,
      { planId: "section-a" }
    );
    expect(bind.measure).toMatchObject({ state: "bound", subType: "level" });
    expect(bind.forecast).toBe("forecast");
  });
});
