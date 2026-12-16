// Fix 4 (CTPO 2026-09-25): rolling and part-year wording is a period mismatch for a full-year
// field, in English and French -- "sur les douze derniers mois", "les N premiers mois", "cumul à fin
// <mois>", "en glissement annuel sur <période>", "last/first/past N months", "year to date", "YTD",
// "12-month rolling" -- even when "en 2025" / "in 2025" follows the number (which binds the year).
// Customs and Leem-style sentences, section B's plan and registry.
import { describe, expect, it } from "vitest";
import { loadPlanById, loadRegistryById } from "../plan.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import { detectConvention } from "../numbers.js";
import type { Passage, Source } from "../types.js";

const plan = loadPlanById("section-b");
const registry = loadRegistryById("section-b");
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
function run(text: string, fieldId: string, value: number, over: Partial<Passage> = {}) {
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
  const candidate = assembleCandidates(passage, detectConvention(text), registry, {
    title: "",
  }).find((c) => Math.abs(c.value - value) < 1e-9);
  if (!candidate) throw new Error(`no candidate ${value} in ${JSON.stringify(text)}`);
  const field = plan.fields.find((f) => f.id === fieldId)!;
  return {
    bind: candidate.bind,
    result: checkCandidate(field, candidate, candidate.bind, passage, SOURCE, registry, text),
  };
}

describe("fix 4: rolling or part-year wording is not a full year", () => {
  it.each<[string, string, number, string]>([
    [
      "Sur les douze derniers mois, les exportations françaises de produits pharmaceutiques atteignent 38,9 milliards d'euros en 2025.",
      "market.trade:exports:2025",
      38.9,
      "douze derniers mois",
    ],
    [
      "Sur les huit premiers mois de 2025, les exportations françaises de produits pharmaceutiques atteignent 25,3 milliards d'euros.",
      "market.trade:exports:2025",
      25.3,
      "huit premiers mois",
    ],
    [
      "Les importations françaises de produits pharmaceutiques atteignent 20,1 milliards d'euros sur les 8 premiers mois de 2025.",
      "market.trade:imports:2025",
      20.1,
      "8 premiers mois",
    ],
    [
      "En cumul à fin août 2025, les importations françaises de produits pharmaceutiques atteignent 20,1 milliards d'euros.",
      "market.trade:imports:2025",
      20.1,
      "cumul à fin août",
    ],
    [
      "En France, le chiffre d'affaires des médicaments en ville progresse de 2,4 % en glissement annuel sur les trois derniers mois de 2025.",
      "market.segments:retail:change_2025",
      2.4,
      "en glissement annuel sur",
    ],
    [
      "Over the last 12 months, French pharmaceutical exports reached EUR 38.9 billion in 2025.",
      "market.trade:exports:2025",
      38.9,
      "last 12 months",
    ],
    [
      "In the first eight months of 2025, French pharmaceutical exports reached EUR 25.3 billion.",
      "market.trade:exports:2025",
      25.3,
      "first eight months",
    ],
    [
      "Over the past six months, French pharmaceutical imports rose 2.2% in 2025.",
      "market.trade:imports:change_2025",
      2.2,
      "past six months",
    ],
    [
      "French pharmaceutical exports rose 3.1% year to date in 2025.",
      "market.trade:exports:change_2025",
      3.1,
      "year to date",
    ],
    [
      "French pharmaceutical exports rose 3.1% YTD in 2025.",
      "market.trade:exports:change_2025",
      3.1,
      "YTD",
    ],
    [
      "On a 12-month rolling basis, French pharmaceutical exports reached EUR 38.9 billion in 2025.",
      "market.trade:exports:2025",
      38.9,
      "12-month rolling",
    ],
  ])("%s", (text, fieldId, value, phrase) => {
    const { bind, result } = run(text, fieldId, value);
    expect(bind.partYear).toBe(phrase);
    expect(result.dims.period).toEqual({
      state: "mismatch",
      reason: `'${phrase}' is rolling or part-year wording, not a full year (fix 4)`,
    });
    expect(result.outcome).toBe("rejected");
  });

  it("'en 2025' after the number still binds the year -- the wording alone decides", () => {
    const { bind } = run(
      "Sur les douze derniers mois, les exportations françaises de produits pharmaceutiques atteignent 38,9 milliards d'euros en 2025.",
      "market.trade:exports:2025",
      38.9
    );
    expect(bind.period).toMatchObject({ state: "bound", token: "2025", via: "pattern" });
  });

  it("a table: '12 mois glissants' in the caption", () => {
    const over = {
      kind: "table_row" as const,
      caption:
        "Commerce extérieur pharmaceutique de la France, 12 mois glissants à fin décembre 2025 (Md€)",
      headers: ["Flux", "2025"],
      rowLabel: "Exportations",
    };
    const { bind, result } = run(
      "| Exportations | 38,9 |",
      "market.trade:exports:2025",
      38.9,
      over
    );
    expect(bind.partYear).toBe("12 mois glissants");
    expect(result.dims.period.state).toBe("mismatch");
  });
});

describe("fix 4: what stays a full year", () => {
  it("the same sentences without the wording are confirmed", () => {
    expect(
      run(
        "En 2025, les exportations françaises de produits pharmaceutiques atteignent 38,9 milliards d'euros.",
        "market.trade:exports:2025",
        38.9
      ).result.outcome
    ).toBe("confirmed");
    expect(
      run(
        "French pharmaceutical exports rose 3.1% in 2025.",
        "market.trade:exports:change_2025",
        3.1
      ).result.outcome
    ).toBe("confirmed");
  });

  it("'en glissement annuel sur l'année 2025' is the full year", () => {
    const { bind, result } = run(
      "En France, les exportations de produits pharmaceutiques progressent de 4,2 % en glissement annuel sur l'année 2025.",
      "market.trade:exports:change_2025",
      4.2
    );
    expect(bind.partYear).toBeUndefined();
    expect(result.outcome).toBe("confirmed");
  });

  it("wording in another clause (after ';') does not reach the number", () => {
    const text =
      "Les exportations françaises de produits pharmaceutiques atteignent 38,4 milliards d'euros en 2025 ; sur les huit premiers mois de 2026, elles progressent de 2,0 %.";
    const { bind, result } = run(text, "market.trade:exports:2025", 38.4);
    expect(bind.partYear).toBeUndefined();
    expect(result.outcome).toBe("confirmed");
  });

  it("a quarter field is not a full-year field: the rule does not apply to it (section A)", () => {
    const planA = loadPlanById("section-a");
    const registryA = loadRegistryById("section-a");
    const text =
      "In Europe, TTF prices averaged EUR 35.7 per MWh in Q2 2025, the lowest level in the past six months.";
    const passage: Passage = {
      id: "S1-p1",
      sourceId: "S1",
      kind: "sentence",
      text,
      start: 0,
      end: text.length,
      locator: "paragraph 1",
    };
    const c = assembleCandidates(passage, "dot-decimal", registryA, { title: "" }).find(
      (x) => x.value === 35.7
    )!;
    expect(c.bind.partYear).toBe("past six months");
    const r = checkCandidate(
      planA.fields.find((f) => f.id === "market.energy:gas:Q2 2025")!,
      c,
      c.bind,
      passage,
      SOURCE,
      registryA,
      text
    );
    expect(r.dims.period.state).toBe("ok");
  });
});
