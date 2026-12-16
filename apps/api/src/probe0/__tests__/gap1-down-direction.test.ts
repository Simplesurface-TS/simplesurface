// Fix 1 (CTPO 2026-09-25): on a signed field (a growth rate, a trade balance) a bound down verb or
// noun makes the stored value negative. "recule de 1,8 %" was stored as +1.8 and "un déficit de 1,2
// milliard" as +1.2. A number that carries its own minus is never negated twice, and a number whose
// own written sign disagrees with the word stays rejected. The real numbers -> bind -> check path,
// section B's plan and registry (and section A's for the English trade change).
import { describe, expect, it } from "vitest";
import { loadPlanById, loadRegistryById } from "../plan.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import { detectConvention } from "../numbers.js";
import type { Passage, Source } from "../types.js";

const SOURCE: Source = {
  id: "S1",
  url: "https://example.fr/1",
  title: "",
  host: "example.fr",
  tier: 3,
  format: "html",
  exaPublished: null,
  textDate: null,
  pageDate: null,
  pageDateFrom: "none",
  chars: 0,
  readInFull: true,
  convention: "unknown",
  contentSha256: "",
  via: "lap1",
  readMs: 0,
  fetchedAt: "",
};
function run(text: string, fieldId: string, value: number, planId = "section-b") {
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
  };
  const candidate = assembleCandidates(passage, detectConvention(text), registry, {
    title: "",
  }).find((c) => Math.abs(c.value - value) < 1e-9);
  if (!candidate) throw new Error(`no candidate ${value} in ${JSON.stringify(text)}`);
  const field = plan.fields.find((f) => f.id === fieldId)!;
  return {
    candidate,
    result: checkCandidate(field, candidate, candidate.bind, passage, SOURCE, registry, text),
  };
}

describe("fix 1: a down word makes a signed field's stored value negative", () => {
  it.each<[string, string, number, number]>([
    [
      "En 2025, en France, le chiffre d'affaires des médicaments en ville recule de 1,8 %.",
      "market.segments:retail:change_2025",
      1.8,
      -1.8,
    ],
    [
      "En France, le marché de ville est en baisse de 0,9 % en 2023.",
      "market.segments:retail:change_2023",
      0.9,
      -0.9,
    ],
    [
      "En 2025, les exportations françaises de médicaments sont en repli de 3,1 %.",
      "market.trade:exports:change_2025",
      3.1,
      -3.1,
    ],
    [
      "Retail sales of medicines in France fell 1.8% in 2025.",
      "market.segments:retail:change_2025",
      1.8,
      -1.8,
    ],
  ])("a growth rate: %s", (text, fieldId, value, stored) => {
    const { result } = run(text, fieldId, value);
    expect(result.dims.sign.state).toBe("ok");
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: stored, valueUnit: "%" });
    expect(result.conversionText).toBe(`sign from the down word: ${stored}`); // the audit page shows "(= -1.8 %)"
  });

  it("a trade balance: 'un déficit de 1,2 milliard d'euros' is -1.2 EUR bn", () => {
    const { result } = run(
      "En 2024, la balance commerciale pharmaceutique de la France affiche un déficit de 1,2 milliard d'euros.",
      "market.trade:balance:2024",
      1.2
    );
    expect(result).toMatchObject({
      outcome: "confirmed",
      convertedValue: -1.2,
      valueUnit: "EUR bn",
    });
  });

  it("a converted amount keeps its conversion line and gains the sign: 'un déficit de 1 200 M€' is -1.2 EUR bn", () => {
    const { result } = run(
      "En 2024, la balance commerciale pharmaceutique de la France affiche un déficit de 1 200 M€.",
      "market.trade:balance:2024",
      1200
    );
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: -1.2 });
    expect(result.conversionText).toBe(
      "1200 M = 1.2 EUR bn, converted by code; sign from the down word: -1.2"
    );
  });

  it("section A, English: 'Europe's exports to Asia fell 3.5%' stores -3.5 for the lane's change field", () => {
    const { result } = run(
      "Europe's exports to Asia fell 3.5% in 2025.",
      "market.trade:eu_asia:change",
      3.5,
      "section-a"
    );
    expect(result.dims).toMatchObject({
      sign: { state: "ok" },
      unit: { state: "ok" },
      measure: { state: "ok" },
      entity: { state: "ok" },
    });
    expect(result.convertedValue).toBe(-3.5);
  });
});

describe("fix 1: what stays as written", () => {
  it("an up word or a surplus keeps the value positive", () => {
    expect(
      run(
        "En France, le chiffre d'affaires hospitalier augmente de 4,5 % en 2022.",
        "market.segments:hospital:change_2022",
        4.5
      ).result
    ).toMatchObject({ outcome: "confirmed", convertedValue: 4.5 });
    expect(
      run(
        "En 2024, la balance commerciale pharmaceutique de la France affiche un excédent de 7,6 milliards d'euros.",
        "market.trade:balance:2024",
        7.6
      ).result
    ).toMatchObject({ outcome: "confirmed", convertedValue: 7.6 });
  });

  it("no double negation: 'recule de -1,8 %' stays -1.8", () => {
    const { result } = run(
      "En France, le chiffre d'affaires en ville recule de -1,8 % en 2025.",
      "market.segments:retail:change_2025",
      -1.8
    );
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: -1.8 });
    expect(result.conversionText).toBeUndefined();
  });

  it("an unsigned field is never negated: 'reculent à 36,1 milliards' is a level of 36.1", () => {
    const { candidate, result } = run(
      "En 2025, les exportations françaises de produits pharmaceutiques reculent à 36,1 milliards d'euros.",
      "market.trade:exports:2025",
      36.1
    );
    expect(candidate.bind.sign).toMatchObject({ state: "bound", dir: -1 });
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: 36.1 });
  });

  it("a verb that disagrees with the number's own sign stays rejected, never flipped", () => {
    const minus = run(
      "En France, le chiffre d'affaires hospitalier progresse de -2,3 % en 2023.",
      "market.segments:hospital:change_2023",
      -2.3
    ).result;
    expect(minus.dims.sign.state).toBe("mismatch");
    expect(minus.outcome).toBe("rejected");
    // An explicit "+" is the number's own sign too: a down verb on "+1,8" is a contradiction.
    const plus = run(
      "En France, le chiffre d'affaires en ville recule de +1,8 % en 2025.",
      "market.segments:retail:change_2025",
      1.8
    ).result;
    expect(plus.dims.sign.state).toBe("mismatch");
    expect(plus.outcome).toBe("rejected");
    expect(plus.reasons).toContain(
      "sign: the bound sign word disagrees with the number's own sign"
    );
  });

  it("an explicit '+' with an up verb is fine ('progresse de +6,1 %')", () => {
    const { result } = run(
      "En France, le chiffre d'affaires hospitalier progresse de +6,1 % en 2024.",
      "market.segments:hospital:change_2024",
      6.1
    );
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: 6.1 });
  });
});
