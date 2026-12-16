// 2026-09-25 F1 (CTPO: critical bug): a stored value carries the unit and currency the check
// actually matched, in the source's own terms -- never the field's first unit. The paid replay
// recorded FocusEconomics' US$/MMBtu row (S17-p4) as "EUR/MWh". Fixture: that row, inline.
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { cutPage } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import { applyPick, newFieldState, fieldResultOf } from "../run.js";
import { buildReviewHtml, type AuditItem } from "../review-html.js";
import type { Source } from "../types.js";

const plan = loadPlan();
const registry = loadRegistry();
const field = (id: string) => plan.fields.find((f) => f.id === id)!;
function mkSource(title: string): Source {
  return {
    id: "S1",
    url: "https://example.com/p",
    title,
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
}
function inputsOf(text: string, title = "Test page") {
  const source = mkSource(title);
  return cutPage("S1", text).map((passage) => ({
    passage,
    source,
    candidates: assembleCandidates(passage, "dot-decimal", registry, { title }),
  }));
}
const idOf = (inputs: ReturnType<typeof inputsOf>, raw: string) =>
  inputs.flatMap((i) => i.candidates).find((c) => c.raw === raw)!.id;

const S17 = [
  "## European TTF Natural Gas (prices in US$/MMBtu, aop)",
  "",
  "| | Q1 2024 | Q2 2024 | Q3 2024 | Q4 2024 | Q1 2025 | Q2 2025 | Q3 2025 | Q4 2025 | Q1 2026 | Q2 2026 | Q3 2026 | Q4 2026 |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  "| European TTF Natural Gas | - | - | 11.49 | 13.55 | 14.42 | 11.87 | 11.31 | 10.26 | 13.67 | 15.60 | - | - |",
].join("\n");

describe("F1: a value is stored with the unit it is actually in", () => {
  it("S17-p4: 11.87 is recorded as USD/MMBtu, USD -- not EUR/MWh, EUR (the field's first unit)", () => {
    const inputs = inputsOf(S17, "Natural Gas EU: Charts, Forecasts & News - FocusEconomics");
    const fs = newFieldState(field("market.energy:gas:Q2 2025"));
    expect(applyPick(fs, idOf(inputs, "11.87"), inputs, registry, "lap1")).toBe(true);
    const r = fieldResultOf(fs);
    expect(r).toMatchObject({
      final: "amber",
      value: 11.87,
      unit: "USD/MMBtu",
      currency: "USD",
      sourceValueText: "11.87",
      sourceUnit: "MMBtu",
    });
    expect(r.conversion).toBeUndefined(); // never converted across currencies
  });
  it("a euro price stays EUR/MWh", () => {
    const inputs = inputsOf("In Europe, TTF averaged EUR 35.7 per MWh in Q2 2025.");
    const fs = newFieldState(field("market.energy:gas:Q2 2025"));
    applyPick(fs, idOf(inputs, "35.7"), inputs, registry, "lap2a");
    expect(fieldResultOf(fs)).toMatchObject({ value: 35.7, unit: "EUR/MWh", currency: "EUR" });
  });
  it("mass converts within its family only, and keeps what the source said: '2,140 kt' -> 2.14 Mt", () => {
    const inputs = inputsOf("Global containerboard demand reached 2,140 kt in 2024.");
    const fs = newFieldState(field("market.demand:demand:2024"));
    applyPick(fs, idOf(inputs, "2,140"), inputs, registry, "lap1");
    expect(fieldResultOf(fs)).toMatchObject({
      value: 2.14,
      unit: "Mt",
      sourceValueText: "2,140",
      sourceUnit: "kt",
    });
    expect(fieldResultOf(fs).currency).toBeUndefined();
  });
  it("OCC: the matched currency, per tonne", () => {
    const inputs = inputsOf("In Europe, OCC averaged USD 140 per tonne in Q2 2025.");
    const r = checkCandidate(
      field("market.energy:occ:Q2 2025"),
      inputs[0]!.candidates[0]!,
      inputs[0]!.candidates[0]!.bind,
      inputs[0]!.passage,
      inputs[0]!.source,
      registry,
      inputs[0]!.passage.text
    );
    expect([r.valueUnit, r.valueCurrency]).toEqual(["USD/t", "USD"]);
  });
});

describe("F1: review.html shows each value with its own unit", () => {
  const base: AuditItem = {
    fieldId: "f",
    fieldLabel: "Europe natural gas price, Q2 2025, EUR/MWh",
    final: "amber",
  };
  it("an unconverted price: '11.87 USD/MMBtu'", () => {
    expect(
      buildReviewHtml([
        {
          ...base,
          sourceValueText: "11.87",
          value: 11.87,
          unit: "USD/MMBtu",
          currency: "USD",
          sourceUnit: "MMBtu",
        },
      ])
    ).toContain("11.87 USD/MMBtu");
  });
  it("a converted mass: '2,140 kt (= 2.14 Mt)'", () => {
    const html = buildReviewHtml([
      {
        ...base,
        sourceValueText: "2,140",
        value: 2.14,
        unit: "Mt",
        sourceUnit: "kt",
        conversion: "2140 kt = 2.14 Mt, converted by code",
      },
    ]);
    expect(html).toContain("2,140 kt (= 2.14 Mt)");
  });
});
