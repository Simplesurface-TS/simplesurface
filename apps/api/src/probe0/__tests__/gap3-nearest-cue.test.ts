// Fix 3 (CTPO 2026-09-25): sibling-field confusion. A field's concept word used to need only to
// appear somewhere in the sentence, so "exportations ... 4,2 %, tandis que les importations ...
// 1,1 %" confirmed 4.2 for imports, and "fibre ... 40% share ..., while energy ... 25%" confirmed 40
// for energy. Now the concept cue nearest the number within its clause must be the field's own; a
// nearer cue for a different concept is a measure mismatch. Tables keep the row label / column
// header rule. S27-p13 and S7-p3 are the 2026-09-25 live run's own sentences.
import { describe, expect, it } from "vitest";
import { loadPlanById, loadRegistryById } from "../plan.js";
import { assembleCandidates, conceptClauseAt } from "../bind.js";
import { checkCandidate } from "../check.js";
import { detectConvention } from "../numbers.js";
import { EN, FR } from "../lang.js";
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
function run(
  text: string,
  fieldId: string,
  value: number,
  planId = "section-b",
  over: Partial<Passage> = {}
) {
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
    ...over,
  };
  const candidate = assembleCandidates(passage, detectConvention(text), registry, {
    title: "",
  }).find((c) => Math.abs(c.value - value) < 1e-9);
  if (!candidate) throw new Error(`no candidate ${value} in ${JSON.stringify(text)}`);
  const field = plan.fields.find((f) => f.id === fieldId)!;
  return checkCandidate(field, candidate, candidate.bind, passage, SOURCE, registry, text);
}
const clauseOf = (text: string, at: string, packs = [EN, FR]) =>
  conceptClauseAt(
    {
      id: "S1-p1",
      sourceId: "S1",
      kind: "sentence",
      text,
      start: 0,
      end: text.length,
      locator: "",
    },
    text.indexOf(at),
    packs
  ).text;

describe("fix 3: the concept clause", () => {
  it("cuts at ';', 'while', 'whereas', 'but', and ', and' before a new subject -- not inside a list of numbers", () => {
    expect(clauseOf("Fibre was 40% of costs; energy was 25%.", "25")).toBe(" energy was 25%.");
    expect(clauseOf("Fibre was 40% of costs, while energy was 25%.", "25")).toBe(
      "while energy was 25%."
    );
    expect(clauseOf("Fibre was 40% of costs, and energy was 25%.", "25")).toBe(
      ", and energy was 25%."
    );
    expect(clauseOf("Fibre, energy and labour were 40%, 25%, and 15% of costs.", "15")).toBe(
      "Fibre, energy and labour were 40%, 25%, and 15% of costs."
    );
  });
  it("French: 'tandis que', 'alors que', 'contre', 'mais', and ', et' before a new subject", () => {
    expect(
      clauseOf(
        "Les exportations progressent de 4,2 %, tandis que les importations reculent de 1,1 %.",
        "1,1"
      )
    ).toBe("tandis que les importations reculent de 1,1 %.");
    expect(
      clauseOf("Le marché de ville recule de 1,8 %, alors que l'hôpital progresse de 4,6 %.", "4,6")
    ).toBe("alors que l'hôpital progresse de 4,6 %.");
    expect(
      clauseOf("Les exportations atteignent 38,4 Md€, et les importations 30,2 Md€.", "30,2")
    ).toBe(", et les importations 30,2 Md€.");
  });
});

describe("fix 3: a nearer sibling cue is a measure mismatch", () => {
  const trade =
    "En 2025, les exportations françaises de produits pharmaceutiques progressent de 4,2 %, tandis que les importations reculent de 1,1 %.";
  it("FR customs style: 4.2 is the exports' change, not the imports'; 1.1 the other way round", () => {
    expect(run(trade, "market.trade:exports:change_2025", 4.2).outcome).toBe("confirmed");
    const crossed = run(trade, "market.trade:imports:change_2025", 4.2);
    expect(crossed.outcome).toBe("rejected");
    expect(crossed.dims.measure).toEqual({
      state: "mismatch",
      reason:
        "'exportations' is a cue for a different concept, nearer the number than the field's own (fix 3)",
    });
    expect(run(trade, "market.trade:imports:change_2025", 1.1).outcome).toBe("confirmed");
    expect(run(trade, "market.trade:exports:change_2025", 1.1).dims.measure.state).toBe("mismatch");
  });

  const costs =
    "In Europe in 2025, fibre accounted for a 40% share of production costs, while energy accounted for a 25% share.";
  it("section A: 40 is fibre's and 25 is energy's -- never the other way round", () => {
    expect(run(costs, "market.cost_structure:fibre:europe", 40, "section-a").outcome).toBe(
      "confirmed"
    );
    expect(run(costs, "market.cost_structure:energy:europe", 25, "section-a").outcome).toBe(
      "confirmed"
    );
    expect(
      run(costs, "market.cost_structure:energy:europe", 40, "section-a").dims.measure.reason
    ).toContain("'fibre' is a cue for a different concept");
    expect(
      run(costs, "market.cost_structure:fibre:europe", 25, "section-a").dims.measure.reason
    ).toContain("'energy' is a cue for a different concept");
  });

  it("FR segments with 'alors que': 1.8 is the retail change, not the hospital one", () => {
    const text =
      "En 2025, le chiffre d'affaires des médicaments en ville recule de 1,8 % en France, alors que celui de l'hôpital progresse de 4,6 %.";
    expect(run(text, "market.segments:hospital:change_2025", 1.8).dims.measure.reason).toContain(
      "'ville'"
    );
    expect(run(text, "market.segments:hospital:change_2025", 4.6).outcome).toBe("confirmed");
  });

  it("FR financing list: each share takes the payer named right before it", () => {
    const text =
      "En 2024, en France, la Sécurité sociale finance 73,4 % de la consommation de médicaments en ville, les organismes complémentaires 14,2 % et les ménages 12,4 %.";
    expect(run(text, "market.financing:social_security:2024", 73.4).outcome).toBe("confirmed");
    expect(run(text, "market.financing:social_security:2024", 14.2).dims.measure.reason).toContain(
      "'organismes complémentaires'"
    );
    expect(run(text, "market.financing:complementary:2024", 12.4).dims.measure.reason).toContain(
      "'ménages'"
    );
  });

  it("another concept's cue counts too: S27-p13 '1.3% demand increase' is not a fibre cost share (was amber)", () => {
    const text =
      "Packaging paper: The West-European recycled containerboard market consumed around 20 million tonnes in 2025, with a 1.3% demand increase.";
    const r = run(text, "market.cost_structure:fibre:europe", 1.3, "section-a");
    expect(r.outcome).toBe("rejected");
    expect(r.dims.measure.reason).toContain("'demand' is a cue for a different concept");
  });

  it("EN share: 'by volume' is the volume share's word, so the value share is refused", () => {
    const text =
      "Generics accounted for a 40.2% share of the reimbursable market by volume in France in 2024.";
    expect(run(text, "market.generics:volume:2024", 40.2).outcome).toBe("confirmed");
    expect(run(text, "market.generics:value:2024", 40.2).dims.measure.reason).toContain(
      "'by volume'"
    );
  });
});

describe("fix 3: what the nearest-cue rule leaves alone", () => {
  it("S7-p3 (a right value): 'Global containerboard consumption stood at 185 million tons in 2023' -- the product word is neutral", () => {
    expect(
      run(
        "Global containerboard consumption stood at 185 million tons in 2023.",
        "market.demand:demand:2023",
        185,
        "section-a"
      ).outcome
    ).toBe("confirmed");
  });

  it("the whole a share is taken of, after the number, never outranks the payer before it", () => {
    const text =
      "L'assurance maladie obligatoire prend en charge 73,4 % de la consommation de médicaments en ville en France en 2024.";
    expect(run(text, "market.financing:social_security:2024", 73.4).outcome).toBe("confirmed");
  });

  it("the subject before the number outranks the next list item's subject after it ('exports rose 4.2% and imports fell 1.1%')", () => {
    const text = "In 2025, French pharmaceutical exports rose 4.2% and imports fell 1.1%.";
    expect(run(text, "market.trade:exports:change_2025", 4.2).outcome).toBe("confirmed");
    expect(run(text, "market.trade:imports:change_2025", 4.2).outcome).toBe("rejected");
    expect(run(text, "market.trade:imports:change_2025", 1.1)).toMatchObject({
      outcome: "confirmed",
      convertedValue: -1.1,
    });
  });

  it("a cue in the number's own comma clause is nearer than one a comma away ('25% for energy, 40% for fibre')", () => {
    const text = "In Europe, production costs in 2025 split 25% for energy, 40% for fibre.";
    expect(
      run(text, "market.cost_structure:energy:europe", 40, "section-a").dims.measure.reason
    ).toContain("'fibre'");
    expect(
      run(text, "market.cost_structure:fibre:europe", 40, "section-a").dims.measure.state
    ).not.toBe("mismatch");
  });

  it("a family word ('market', 'marché', 'costs') tells no sibling apart", () => {
    const text =
      "En France, les génériques représentent 40,2 % du marché remboursable en volume en 2024.";
    expect(run(text, "market.generics:volume:2024", 40.2).outcome).toBe("confirmed");
  });

  it("tables are unaffected: a row's own label decides, whatever the caption names", () => {
    const over = {
      kind: "table_row" as const,
      caption: "Fibre and energy shares of production costs, Europe 2025 (%)",
      headers: ["Component", "Share"],
      rowLabel: "Energy",
    };
    const r = run("| Energy | 25 |", "market.cost_structure:energy:europe", 25, "section-a", over);
    expect(r.dims.measure.reason ?? "").not.toContain("fix 3");
    expect(r.outcome).not.toBe("rejected");
  });
});
