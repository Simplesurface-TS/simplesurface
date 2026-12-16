// Section B (French pharmaceutical market) with no network and no topic code: fixture sentences in
// English and French, written in the style of the pages section B reads (Leem's annual economic
// report, DREES health accounts, customs trade results, national accounts). The numbers are
// illustrative, not research values. Each case runs the real numbers -> bind -> check path
// against section B's own plan and registry.
import { describe, expect, it } from "vitest";
import { loadPlanById, loadRegistryById } from "../plan.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import { detectConvention } from "../numbers.js";
import type { Passage, Source } from "../types.js";

const plan = loadPlanById("section-b");
const registry = loadRegistryById("section-b");
const NNBSP = " "; // narrow no-break space: French typography's thousands separator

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
  pageDate: string | null = null,
  over: Partial<Passage> = {}
) {
  const passage: Passage = {
    id: "S1-p1",
    sourceId: "S1",
    kind: "sentence",
    text,
    start: 0,
    end: text.length,
    locator: "paragraph 1",
    ...over,
  };
  const candidates = assembleCandidates(passage, detectConvention(text), registry, { title: "" });
  const candidate = candidates.find((c) => Math.abs(c.value - value) < 1e-9);
  if (!candidate)
    throw new Error(
      `no candidate ${value} in ${JSON.stringify(text)} (found ${candidates.map((c) => c.value)})`
    );
  const field = plan.fields.find((f) => f.id === fieldId)!;
  const result = checkCandidate(
    field,
    candidate,
    candidate.bind,
    passage,
    source(pageDate),
    registry,
    text
  );
  const dims = Object.fromEntries(Object.entries(result.dims).map(([d, c]) => [d, c.state]));
  return { bind: candidate.bind, result, dims, candidate };
}
const ALL_OK_LEVEL = {
  period: "ok",
  region: "ok",
  entity: "n/a",
  measure: "ok",
  sign: "n/a",
  unit: "ok",
  currency: "ok",
};
const ALL_OK_PERCENT = {
  period: "ok",
  region: "ok",
  entity: "n/a",
  measure: "ok",
  sign: "n/a",
  unit: "ok",
  currency: "n/a",
};

describe("section B: a level in EUR bn", () => {
  it("EN, Leem style: 'reached EUR 31.2 billion' (currency before, scale word after)", () => {
    const { bind, result, dims } = run(
      "In 2025, sales on the French medicines market reached EUR 31.2 billion at ex-factory prices.",
      "market.sales:sales:2025",
      31.2
    );
    expect(bind.unit).toMatchObject({ state: "bound", token: "billion" });
    expect(bind.currency).toMatchObject({ state: "bound", token: "EUR" });
    expect(bind.measure).toMatchObject({ state: "bound", subType: "level" });
    expect(dims).toEqual(ALL_OK_LEVEL);
    expect(result).toMatchObject({
      outcome: "confirmed",
      convertedValue: 31.2,
      valueUnit: "EUR bn",
      valueCurrency: "EUR",
    });
  });

  it("EN: '€31.2bn' glued to the number", () => {
    const { bind, result } = run(
      "The French pharmaceutical market totalled €31.2bn in 2025.",
      "market.sales:sales:2025",
      31.2
    );
    expect(bind.unit).toMatchObject({ state: "bound", token: "bn" });
    expect(bind.currency).toMatchObject({ state: "bound", token: "€" });
    expect(bind.period).toMatchObject({ state: "bound", token: "2025", via: "pattern" });
    expect(result).toMatchObject({
      outcome: "confirmed",
      convertedValue: 31.2,
      valueUnit: "EUR bn",
    });
  });

  it("FR, decimal comma: 's'élève à 31,2 milliards d'euros'", () => {
    const { bind, result, dims } = run(
      "En 2025, le chiffre d'affaires du marché français du médicament s'élève à 31,2 milliards d'euros.",
      "market.sales:sales:2025",
      31.2
    );
    expect(detectConvention("31,2 milliards")).toBe("comma-decimal");
    expect(bind.unit).toMatchObject({ state: "bound", token: "milliards" });
    expect(bind.currency).toMatchObject({ state: "bound", token: "euros" });
    expect(bind.region).toMatchObject({ state: "bound", token: "français" });
    expect(bind.measure).toMatchObject({ state: "bound", subType: "level" });
    expect(dims).toEqual(ALL_OK_LEVEL);
    expect(result).toMatchObject({
      outcome: "confirmed",
      convertedValue: 31.2,
      valueUnit: "EUR bn",
      valueCurrency: "EUR",
    });
  });

  it("FR, national accounts: '23 400 M€' with a narrow no-break space converts to 23.4 EUR bn", () => {
    const { bind, result, dims } = run(
      `En 2024, la consommation de médicaments en ville atteint 23${NNBSP}400 M€ en France.`,
      "market.financing:consumption:2024",
      23400
    );
    expect(bind.unit).toMatchObject({ state: "bound", token: "M" });
    expect(dims).toEqual(ALL_OK_LEVEL);
    expect(result).toMatchObject({
      outcome: "confirmed",
      convertedValue: 23.4,
      conversionText: "23400 M = 23.4 EUR bn, converted by code",
    });
  });

  it("FR, DREES style: '23 412,6 millions d'euros' -- space thousands and a decimal comma in one number", () => {
    const text = `En 2024, la consommation de médicaments en ville s'élève à 23${NNBSP}412,6 millions d'euros en France.`;
    expect(detectConvention(text)).toBe("comma-decimal"); // the page vote agrees with the number's own reading
    const { bind, result, dims } = run(text, "market.financing:consumption:2024", 23412.6);
    expect(bind.unit).toMatchObject({ state: "bound", token: "millions" });
    expect(bind.currency).toMatchObject({ state: "bound", token: "euros" });
    expect(dims).toEqual(ALL_OK_LEVEL);
    expect(result).toMatchObject({
      outcome: "confirmed",
      convertedValue: 23.4126,
      conversionText: "23412.6 millions = 23.4126 EUR bn, converted by code",
    });
  });

  it("FR, customs: 'atteignent 38 450 M€' for exports, and 'Md€'", () => {
    const text = `En 2025, les exportations françaises de produits pharmaceutiques atteignent 38${NNBSP}450 M€, en hausse de 2,1 % sur l'année.`;
    expect(run(text, "market.trade:exports:2025", 38450).result).toMatchObject({
      outcome: "confirmed",
      convertedValue: 38.45,
      valueUnit: "EUR bn",
    });
    const md = run(
      "Le marché français du médicament atteint 31,2 Md€ en 2025, contre 30,4 Md€ l'année précédente.",
      "market.sales:sales:2025",
      31.2
    );
    expect(md.bind.unit).toMatchObject({ state: "bound", token: "Md" });
    expect(md.result).toMatchObject({ outcome: "confirmed", convertedValue: 31.2 });
  });

  it("'sur l'année 2025' binds the year", () => {
    const { bind, result } = run(
      "Les importations françaises de produits pharmaceutiques atteignent 30,2 milliards d'euros sur l'année 2025.",
      "market.trade:imports:2025",
      30.2
    );
    expect(bind.period).toMatchObject({ state: "bound", token: "2025", via: "pattern" });
    expect(result.outcome).toBe("confirmed");
  });

  it("a Leem-style table: decimal comma, unit and currency from the caption '(Md€)'; no level phrase in a table, so amber", () => {
    const row = "| 2025 | 21,9 | 10,3 |";
    const { bind, result, dims } = run(row, "market.segments:hospital:sales_2025", 10.3, null, {
      kind: "table_row",
      caption: "Chiffre d'affaires des médicaments en France (Md€)",
      headers: ["Année", "Ville", "Hôpital"],
      rowLabel: "2025",
    });
    expect(bind.period).toMatchObject({ state: "bound", token: "2025", via: "cell" });
    expect(bind.unit).toMatchObject({ state: "bound", token: "Md", via: "caption" });
    expect(bind.currency).toMatchObject({ state: "bound", token: "€", via: "caption" });
    expect(dims).toMatchObject({
      period: "ok",
      region: "ok",
      unit: "ok",
      currency: "ok",
      measure: "absent",
    });
    expect(result).toMatchObject({ outcome: "amber", convertedValue: 10.3 });
  });

  it("refuses a USD amount for a EUR field", () => {
    const { result, dims } = run(
      "French pharmaceutical exports reached USD 41.2 billion in 2025.",
      "market.trade:exports:2025",
      41.2
    );
    expect(dims.currency).toBe("mismatch");
    expect(result.outcome).toBe("rejected");
  });
});

describe("section B: a share in %", () => {
  it("FR, DREES style: 'la Sécurité sociale finance 73,4 % de la consommation'", () => {
    const { bind, result, dims } = run(
      "En 2024, en France, la Sécurité sociale finance 73,4 % de la consommation de médicaments en ville.",
      "market.financing:social_security:2024",
      73.4
    );
    expect(bind.measure).toMatchObject({ state: "bound", subType: "share" });
    expect(bind.unit).toMatchObject({ state: "bound", token: "%" }); // not the clipped "m" of "médicaments"
    expect(dims).toEqual(ALL_OK_PERCENT);
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: 73.4, valueUnit: "%" });
  });

  it("EN: 'a 40.2% share of the reimbursable market by volume'", () => {
    const { result, dims } = run(
      "Generics accounted for a 40.2% share of the reimbursable market by volume in France in 2024.",
      "market.generics:volume:2024",
      40.2
    );
    expect(dims).toEqual(ALL_OK_PERCENT);
    expect(result.outcome).toBe("confirmed");
  });

  it("refuses percentage points: 'progresse de 1,5 point' is a change in a share, not a share", () => {
    const { result, dims } = run(
      "La part des génériques en volume progresse de 1,5 point en 2024.",
      "market.generics:volume:2024",
      1.5
    );
    expect(dims).toMatchObject({ unit: "mismatch", measure: "mismatch" });
    expect(result.outcome).toBe("rejected");
  });
});

// A growth field is signed. The direction a word gives is bind.sign; check.ts's sign dimension
// compares it with the number's own written sign ("-2,3"), and a bound down word makes the stored
// value negative (fix 1, gap1-down-direction.test.ts).
const GROWTH_OK = {
  period: "ok",
  region: "ok",
  entity: "n/a",
  measure: "ok",
  sign: "ok",
  unit: "ok",
  currency: "n/a",
};

describe("section B: growth with a sign", () => {
  it("EN: 'fell 1.8% in 2025' is a growth rate with a bound down word", () => {
    const { bind, result, dims } = run(
      "Retail sales of medicines in France fell 1.8% in 2025.",
      "market.segments:retail:change_2025",
      1.8
    );
    expect(bind.measure).toMatchObject({ state: "bound", subType: "growth" });
    expect(bind.sign).toMatchObject({ state: "bound", dir: -1 });
    expect(bind.period).toMatchObject({ state: "bound", token: "2025", via: "pattern" });
    expect(dims).toEqual(GROWTH_OK);
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: -1.8, valueUnit: "%" });
  });

  it("EN: 'grew by 6.1%' -- 'by A' is a change, and the up word binds", () => {
    const { bind, result, dims } = run(
      "Hospital sales in France grew by 6.1% in 2024.",
      "market.segments:hospital:change_2024",
      6.1
    );
    expect(bind.measure).toMatchObject({ state: "bound", subType: "growth" });
    expect(bind.sign).toMatchObject({ state: "bound", dir: 1 });
    expect(dims).toEqual(GROWTH_OK);
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: 6.1 });
  });

  it("EN: 'rose 2.1% to EUR 38.4 billion' -- the change and the level each bind to their own number", () => {
    const text = "French pharmaceutical exports rose 2.1% to EUR 38.4 billion in 2025.";
    const change = run(text, "market.trade:exports:change_2025", 2.1);
    expect(change.bind.measure.subType).toBe("growth");
    expect(change.bind.sign).toMatchObject({ state: "bound", dir: 1 });
    expect(change.result).toMatchObject({
      outcome: "confirmed",
      convertedValue: 2.1,
      valueUnit: "%",
    });
    const level = run(text, "market.trade:exports:2025", 38.4);
    expect(level.bind.measure.subType).toBe("level");
    expect(level.bind.sign.state).toBe("absent"); // "rose" has a number (2.1) between it and 38.4
    expect(level.result).toMatchObject({
      outcome: "confirmed",
      convertedValue: 38.4,
      valueUnit: "EUR bn",
    });
    // Crossed: the change is not the level, the level is not the change.
    expect(run(text, "market.trade:exports:2025", 2.1).dims).toMatchObject({
      unit: "mismatch",
      measure: "mismatch",
    });
    expect(run(text, "market.trade:exports:change_2025", 38.4).dims).toMatchObject({
      unit: "mismatch",
      measure: "mismatch",
    });
  });

  it("FR: an explicit '+' with an up verb ('progresse de +6,1 %')", () => {
    const { bind, result, dims } = run(
      "En France, le chiffre d'affaires hospitalier progresse de +6,1 % en 2024.",
      "market.segments:hospital:change_2024",
      6.1
    );
    expect(bind.sign).toMatchObject({ state: "bound", dir: 1 });
    expect(dims).toEqual(GROWTH_OK);
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: 6.1 });
  });

  it("FR: an explicit '-' with a down verb agrees ('recule de -1,8 %') and keeps its sign", () => {
    const { candidate, bind, result, dims } = run(
      "En France, le chiffre d'affaires en ville recule de -1,8 % en 2025.",
      "market.segments:retail:change_2025",
      -1.8
    );
    expect(candidate.raw).toBe("-1,8");
    expect(bind.sign).toMatchObject({ state: "bound", dir: -1 });
    expect(dims).toEqual(GROWTH_OK);
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: -1.8 });
  });

  it("FR: a sign verb that contradicts the number's own sign is refused ('progresse de -2,3 %')", () => {
    const { result, dims } = run(
      "En France, le chiffre d'affaires hospitalier progresse de -2,3 % en 2023.",
      "market.segments:hospital:change_2023",
      -2.3
    );
    expect(dims.sign).toBe("mismatch");
    expect(result.outcome).toBe("rejected");
    expect(result.reasons).toContain(
      "sign: the bound sign word disagrees with the number's own sign"
    );
  });

  it("FR table: signed cells under an 'Évolution ... (en %)' caption are growth rates (fix 5) and keep their sign", () => {
    const over = {
      kind: "table_row" as const,
      caption: "Évolution du chiffre d'affaires des médicaments en France (en %)",
      headers: ["Année", "Ville", "Hôpital"],
      rowLabel: "2025",
    };
    const retail = run(
      "| 2025 | -1,8 | +4,6 |",
      "market.segments:retail:change_2025",
      -1.8,
      null,
      over
    );
    expect(retail.bind.unit).toMatchObject({ state: "bound", token: "%", via: "caption" });
    expect(retail.bind.measure).toMatchObject({
      state: "bound",
      subType: "growth",
      via: "caption",
    });
    expect(retail.dims).toMatchObject({
      period: "ok",
      region: "ok",
      unit: "ok",
      sign: "ok",
      measure: "ok",
    });
    expect(retail.result).toMatchObject({ outcome: "confirmed", convertedValue: -1.8 });
    const hospital = run(
      "| 2025 | -1,8 | +4,6 |",
      "market.segments:hospital:change_2025",
      4.6,
      null,
      over
    );
    expect(hospital.result).toMatchObject({ outcome: "confirmed", convertedValue: 4.6 });
    // Each cell is its own column's: the hospital cell is not the retail change.
    expect(
      run("| 2025 | -1,8 | +4,6 |", "market.segments:retail:change_2025", 4.6, null, over).result
        .outcome
    ).toBe("rejected");
  });

  it("a trade balance's direction comes from the registry's sign words: 'excédent' up, 'déficit' down", () => {
    const surplus = run(
      "En 2024, la balance commerciale pharmaceutique de la France affiche un excédent de 7,6 milliards d'euros.",
      "market.trade:balance:2024",
      7.6
    );
    expect(surplus.bind.sign).toMatchObject({ state: "bound", dir: 1 });
    expect(surplus.dims).toEqual({ ...ALL_OK_LEVEL, sign: "ok" });
    expect(surplus.result).toMatchObject({
      outcome: "confirmed",
      convertedValue: 7.6,
      valueUnit: "EUR bn",
    });
    const deficit = run(
      "En 2024, la balance commerciale pharmaceutique de la France affiche un déficit de 1,2 milliard d'euros.",
      "market.trade:balance:2024",
      1.2
    );
    expect(deficit.bind.sign).toMatchObject({ state: "bound", dir: -1 });
    expect(deficit.bind.unit).toMatchObject({ state: "bound", token: "milliard" });
    expect(deficit.result).toMatchObject({ outcome: "confirmed", convertedValue: -1.2 });
  });
});

describe("section B: French sign verbs", () => {
  it.each<[string, string, number, 1 | -1]>([
    [
      "En 2025, en France, le chiffre d'affaires des médicaments en ville recule de 1,8 %.",
      "market.segments:retail:change_2025",
      1.8,
      -1,
    ],
    [
      "En France, les ventes de médicaments à l'hôpital progressent de 6,1 % en 2024.",
      "market.segments:hospital:change_2024",
      6.1,
      1,
    ],
    [
      "En France, le marché de ville est en baisse de 0,9 % en 2023.",
      "market.segments:retail:change_2023",
      0.9,
      -1,
    ],
    [
      "En 2025, les importations françaises de produits pharmaceutiques sont en hausse de 5,2 %.",
      "market.trade:imports:change_2025",
      5.2,
      1,
    ],
    [
      "En 2025, les exportations françaises de médicaments sont en repli de 3,1 %.",
      "market.trade:exports:change_2025",
      3.1,
      -1,
    ],
    [
      "En France, le chiffre d'affaires hospitalier augmente de 4,5 % en 2022.",
      "market.segments:hospital:change_2022",
      4.5,
      1,
    ],
    [
      "En France, le chiffre d'affaires des officines diminue de 2,0 % en 2021.",
      "market.segments:retail:change_2021",
      2,
      -1,
    ],
  ])("%s", (text, fieldId, value, dir) => {
    const { bind, result, dims } = run(text, fieldId, value);
    expect(bind.measure).toMatchObject({ state: "bound", subType: "growth" });
    expect(bind.sign).toMatchObject({ state: "bound", dir });
    expect(bind.unit).toMatchObject({ state: "bound", token: "%" });
    expect(dims).toEqual(GROWTH_OK);
    expect(result).toMatchObject({
      outcome: "confirmed",
      convertedValue: dir * value,
      valueUnit: "%",
    });
  });

  it("each number takes the nearest sign verb before it in its own clause ('progressent ..., tandis que ... reculent')", () => {
    const text =
      "En 2025, les exportations françaises de produits pharmaceutiques progressent de 4,2 %, tandis que les importations reculent de 1,1 %.";
    const exports = run(text, "market.trade:exports:change_2025", 4.2);
    expect(exports.bind.sign).toMatchObject({ state: "bound", dir: 1 });
    expect(exports.result.outcome).toBe("confirmed");
    const imports = run(text, "market.trade:imports:change_2025", 1.1);
    expect(imports.bind.sign).toMatchObject({ state: "bound", dir: -1 });
    expect(imports.result).toMatchObject({ outcome: "confirmed", convertedValue: -1.1 });
  });
});

describe("section B: a forecast phrase on an actual field", () => {
  // Every section B field is an actual (notes: public French sources publish a year after it ends).
  it("FR: 'selon les prévisions ... devrait atteindre', on a page dated before 2025 ends, is a period mismatch", () => {
    const text =
      "Selon les prévisions du Leem, le marché français du médicament devrait atteindre 32,5 milliards d'euros en 2025.";
    const { bind, result, dims } = run(text, "market.sales:sales:2025", 32.5, "2025-03-15");
    expect(bind.forecast).toBe("forecast");
    expect(bind.measure).toMatchObject({ state: "bound", subType: "level" }); // "atteindre"
    expect(dims).toEqual({ ...ALL_OK_LEVEL, period: "mismatch" }); // only the forecast fails it
    expect(result.outcome).toBe("rejected");
    expect(result.reasons[0]).toContain(
      "forecast wording bound on an actual field, page dated 2025-03-15"
    );
  });

  it("FR: 'sont attendues à' for exports", () => {
    const text =
      "Les exportations françaises de produits pharmaceutiques sont attendues à 39,0 milliards d'euros en 2025.";
    const { bind, result } = run(text, "market.trade:exports:2025", 39, "2025-05-02");
    expect(bind.forecast).toBe("forecast");
    expect(result.outcome).toBe("rejected");
    expect(result.dims.period.state).toBe("mismatch");
  });

  it("EN: 'is expected to reach EUR 32.5 billion in 2025'", () => {
    const { result } = run(
      "The French medicines market is expected to reach EUR 32.5 billion in 2025.",
      "market.sales:sales:2025",
      32.5,
      "2025-02-01"
    );
    expect(result.outcome).toBe("rejected");
    expect(result.dims.period.state).toBe("mismatch");
  });

  it("the same French forecast with no page date is amber, never confirmed", () => {
    const text =
      "Selon les prévisions du Leem, le marché français du médicament devrait atteindre 32,5 milliards d'euros en 2025.";
    const { result } = run(text, "market.sales:sales:2025", 32.5);
    expect(result.outcome).toBe("amber");
    expect(result.reasons.join(" ")).toContain(
      "forecast wording bound and the page date is unknown"
    );
  });

  it("forecast wording on a page dated after the year ended does not reject the realised value (F5a)", () => {
    const text =
      "En 2025, le marché français du médicament atteint 31,2 milliards d'euros, conformément aux prévisions.";
    const { bind, result } = run(text, "market.sales:sales:2025", 31.2, "2026-06-30");
    expect(bind.forecast).toBe("forecast");
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: 31.2 });
  });
});

describe("section B: period traps", () => {
  it.each<[string, number, string, string]>([
    [
      "Au premier semestre 2025, les exportations françaises de produits pharmaceutiques atteignent 19,6 milliards d'euros.",
      19.6,
      "premier semestre 2025",
      "is not a year period",
    ],
    [
      "En S1 2025, les exportations françaises de produits pharmaceutiques atteignent 19,6 milliards d'euros.",
      19.6,
      "S1 2025",
      "is not a year period",
    ],
    [
      "De janvier à août 2025, les exportations françaises de produits pharmaceutiques atteignent 25,3 milliards d'euros.",
      25.3,
      "août 2025",
      "is not a year period",
    ],
    [
      "Au troisième trimestre 2025, les exportations françaises de produits pharmaceutiques atteignent 9,8 milliards d'euros.",
      9.8,
      "troisième trimestre 2025",
      "is a quarter, field wants a year",
    ],
    [
      "Au T3 2025, les exportations françaises de produits pharmaceutiques atteignent 9,8 milliards d'euros.",
      9.8,
      "T3 2025",
      "is a quarter, field wants a year",
    ],
  ])("a year field refuses a half, a month or a quarter: %s", (text, value, token, reason) => {
    const { bind, result, dims } = run(text, "market.trade:exports:2025", value);
    expect(bind.period).toMatchObject({ state: "bound", token });
    expect(dims).toEqual({ ...ALL_OK_LEVEL, period: "mismatch" });
    expect(result.outcome).toBe("rejected");
    expect(result.reasons[0]).toContain(reason);
  });

  it("'contre ... l'année précédente' resolves against the sentence's one year: 30,4 is 2024's, not 2025's", () => {
    const text =
      "En 2025, le marché français du médicament atteint 31,2 milliards d'euros, contre 30,4 milliards d'euros l'année précédente.";
    const prior = run(text, "market.sales:sales:2024", 30.4);
    expect(prior.bind.period).toMatchObject({ state: "bound", token: "2024", via: "relative" });
    expect(prior.dims.period).toBe("ok");
    expect(prior.result.outcome).toBe("amber"); // "contre A" is no level phrase: measure sub-type absent
    expect(prior.result.reasons).toContain(
      "measure: concept cue bound, but no measure sub-type pattern"
    );
    expect(run(text, "market.sales:sales:2025", 30.4).result.outcome).toBe("rejected");
    expect(run(text, "market.sales:sales:2025", 31.2).result.outcome).toBe("confirmed");
  });

  it("two years in the sentence and none in the number's own clause: ambiguous, never guessed", () => {
    const text =
      "Entre 2024 et 2025, les exportations françaises de produits pharmaceutiques passent de 36,1 à 38,4 milliards d'euros.";
    const { bind, result } = run(text, "market.trade:exports:2025", 38.4);
    expect(bind.period.state).toBe("ambiguous");
    expect(result.outcome).toBe("rejected");
  });

  it("an actual year on a page dated before that year ends (D33)", () => {
    const { result } = run(
      "Le marché français du médicament atteint 31,2 milliards d'euros en 2025.",
      "market.sales:sales:2025",
      31.2,
      "2025-06-30"
    );
    expect(result.outcome).toBe("rejected");
    expect(result.reasons[0]).toContain("page dated 2025-06-30, before 2025 ended");
  });

  it("the number's own year is not the field's year", () => {
    const { result } = run(
      "Le marché français du médicament atteint 31,2 milliards d'euros en 2025.",
      "market.sales:sales:2024",
      31.2
    );
    expect(result.outcome).toBe("rejected");
    expect(result.reasons[0]).toContain("period '2025' != field period '2024'");
  });
});
