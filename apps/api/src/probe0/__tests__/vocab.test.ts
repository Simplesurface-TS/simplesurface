// Topic-independent check layer (2026-09-25): section A's vocabulary now lives in its registry and
// the English pack (lang.ts), not in bind.ts/check.ts. These tests pin that the move changed
// nothing: the unit and currency words code derives from the registry are exactly the lists bind.ts
// carried before, concepts resolve to the same registry entries, and a registry that does not
// list French never applies a French word.
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { conceptOf, conceptWordsFor, unitFamilyFor, vocabOf } from "../vocab.js";
import { extractCandidates } from "../numbers.js";
import { bindCandidate } from "../bind.js";
import type { Passage } from "../types.js";

const registry = loadRegistry();
const plan = loadPlan();

// bind.ts's ALL_UNIT_WORDS and ALL_CURRENCY_WORDS before the move, verbatim.
const OLD_UNIT_WORDS = [
  "t",
  "kt",
  "Mt",
  "million tonnes",
  "metric tons",
  "million metric tons",
  "thousand tonnes",
  "Mio. t",
  "Mio t",
  "tons",
  "ton",
  "%",
  "per cent",
  "percent",
  "percentage points",
  "pp",
  "index",
  "EUR/MWh",
  "USD/MMBtu",
  "EUR/t",
  "USD/t",
  "per MWh",
  "MWh",
  "per MMBtu",
  "MMBtu",
  "USD/MBtu",
  "per MBtu",
  "MBtu",
  "per tonne",
  "per ton",
  "/tonne",
  "/tonnes",
  "/ton",
  "/tons",
  "/t",
  "tonne",
  "tonnes",
];
const OLD_CURRENCY_WORDS = ["EUR", "€", "USD", "US$", "$"];

describe("section A vocabulary, derived from its registry", () => {
  const vocab = vocabOf(registry);

  it("reads English only", () => {
    expect(vocab.packs.map((p) => p.id)).toEqual(["en"]);
  });

  it("scans exactly the unit words bind.ts hard-wired before", () => {
    expect([...vocab.unitWords].sort()).toEqual([...OLD_UNIT_WORDS].sort());
    expect(vocab.unitExactCase.size).toBe(0);
    expect(vocab.gluedScale).toEqual([]);
  });

  it("scans exactly the currency words bind.ts hard-wired before, with the same codes", () => {
    expect([...vocab.currencyWords].sort()).toEqual([...OLD_CURRENCY_WORDS].sort());
    expect(OLD_CURRENCY_WORDS.map((w) => vocab.currencyCode(w))).toEqual([
      "EUR",
      "EUR",
      "USD",
      "USD",
      "USD",
    ]);
  });

  it("scales the same bare mass units as before ((?:metric\\s+)?(?:tonnes?|tons?|t|MT))", () => {
    for (const t of ["t", "ton", "tons", "tonne", "tonnes", "metric tons", "MT"])
      expect(vocab.scalable.has(t)).toBe(true);
    for (const t of ["Mt", "kt", "million tonnes", "Mio. t", "%"])
      expect(vocab.scalable.has(t)).toBe(false);
  });

  it("resolves every section-A concept to the registry entry code used to hard-wire", () => {
    const resolved = Object.fromEntries(
      plan.fields.map((f) => [f.concept, conceptOf(f.concept, registry)])
    );
    expect(resolved["demand"]).toMatchObject({ key: "demand" });
    expect(resolved["cost_share_fibre"]).toMatchObject({
      key: "cost_share",
      component: { name: "fibre" },
    });
    expect(resolved["cost_share_other"]?.component?.entry.residual?.rowLabels).toContain(
      "others costs"
    );
    expect(resolved["trade_volume"]).toMatchObject({ key: "trade" });
    expect(resolved["trade_volume_change"]?.key).toBe("trade");
    expect(resolved["trade_volume_change"]?.component).toBeUndefined();
    expect(resolved["gas_price"]).toMatchObject({ key: "gas" });
    expect(resolved["occ_price"]).toMatchObject({ key: "occ" });
    for (const f of plan.fields) expect(conceptWordsFor(f, registry).cue.length).toBeGreaterThan(0);
  });

  it("serves every section-A field from a unit family", () => {
    const kinds = Object.fromEntries(
      plan.fields.map((f) => [f.concept, unitFamilyFor(f, registry)?.kind])
    );
    expect(kinds).toMatchObject({
      demand: "mass",
      trade_volume: "mass",
      trade_volume_change: "percent",
      cost_share_fibre: "percent",
      gas_price: "price",
      occ_price: "price",
    });
  });
});

describe("a registry that does not list French never applies a French word", () => {
  const passage = (text: string): Passage => ({
    id: "S1-p1",
    sourceId: "S1",
    kind: "sentence",
    text,
    start: 0,
    end: text.length,
    locator: "paragraph 1",
  });
  const bindOf = (text: string, value: number) => {
    const p = passage(text);
    const c = extractCandidates(text, "comma-decimal", vocabOf(registry).packs).find(
      (x) => Math.abs(x.value - value) < 1e-9
    )!;
    return bindCandidate(c, p, registry);
  };

  it("'recule de 2,1 %' has no sign and no growth pattern under section A's English-only registry", () => {
    const b = bindOf("Le marché recule de 2,1 % en 2025.", 2.1);
    expect(b.sign.state).toBe("absent");
    expect(b.measure.state).toBe("absent");
    expect(b.period).toMatchObject({ state: "bound", token: "2025", via: "clause" }); // the clause's one year, not the French "en P" pattern
  });

  it("'plus de 40' is not a lower bound in English-only extraction", () => {
    expect(
      extractCandidates("plus de 40 Mt", "unknown", vocabOf(registry).packs)[0]!.qualifier
    ).toBe("none");
  });
});
