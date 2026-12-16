/**
 * simpleslides pass 2, item 7: the outline card after research (16 Nov, both decks' outline-card-after-research.jpg),
 * rebuilt as fixtures: a false warning on a rounded figure, lead figures with no unit, and the From line's words. The
 * card's chips are the web's (apps/web/components/moe/files/outline-words.ts, tested there).
 */
import { describe, expect, it } from "vitest";
import { readFacts, type FactsInput } from "../../slide-maker/facts.js";
import { substituteTypedFigures, titleProblems } from "../../slide-maker/repair.js";
import { outlineFrom } from "../deck-material.js";
import { rowMaterial, rowNote } from "../row-material.js";

const factsOf = (text: string) =>
  readFacts({
    title: "T",
    sources: [{ id: "P1", title: "Market size", publisher: "", text }],
    citations: [{ n: 1, title: "A market report" }],
  } as FactsInput);
const own = (f: ReturnType<typeof factsOf>) => new Set(f.items.map((i) => i.id));

describe("pass 2, item 7: a figure written rounded is the figure its source states", () => {
  // Deck A's row 2: the title said "$12.8bn"; its answer said "$12.78 billion"; the card warned the answer doesn't state it.
  const f = factsOf(
    "The global grid-scale battery market was worth $12.78 billion in 2024 and is projected to reach $48.71 billion by 2032 [1]."
  );
  const title =
    "The grid-scale battery market grows from $12.8bn in 2024 to nearly quadruple by 2032";

  it("the card no longer says the answer doesn't state $12.8bn (was: 'For this slide, answer 2 doesn't state …')", () => {
    expect(titleProblems(title, f, own(f)).figures).toEqual([]);
    const note = rowNote(title, rowMaterial(f, ["P1"]), f, own(f));
    expect(note ?? "").not.toContain("doesn't state");
  });

  it("the build binds it to that fact, so the slide writes the source's own figure", () => {
    const bound = substituteTypedFigures({ headline: title }, f, own(f), "first");
    const ref = [...f.figures.values()].find((x) => x.written === "$12.78 billion")!.key;
    expect((bound!.slide as { headline: string }).headline).toContain(`{${ref}}`);
  });

  it("only within the rounding its digits show, and only when one figure rounds to it", () => {
    // "$12.7bn" is not $12.78 billion (12.7 shows ±0.05).
    expect(titleProblems("A market of $12.7bn in 2024", f, own(f)).figures).toEqual(["$12.7bn"]);
    // "$13bn" rounds to $12.78 billion and to $13.2 billion: not code's to choose.
    const two = factsOf("Estimates run from $12.78 billion [1] to $13.2 billion in 2024 [1].");
    expect(titleProblems("A market of about $13bn", two, own(two)).figures).toEqual(["$13bn"]);
    // An exact figure still wins over a rounded one.
    const exact = factsOf("It was $13 billion in 2024, against $12.78 billion a year before [1].");
    const bound = substituteTypedFigures(
      { headline: "A $13bn market" },
      exact,
      own(exact),
      "first"
    );
    const ref = [...exact.figures.values()].find((x) => x.written === "$13 billion")!.key;
    expect((bound!.slide as { headline: string }).headline).toBe(`A {${ref}} market`);
  });
});

describe("review of #1141 (H1, M1): a rounded title figure binds only to a fact of the same thing", () => {
  // The review's probes: each bound with no card warning before the fix.
  const cases: [string, string, string][] = [
    // A different measure: margins against a revenue CAGR (no content word in common).
    [
      "Margins fall to 12% as competition bites",
      "Revenue grew at an 11.6% CAGR to 2030 [1]. Margins were thin [1].",
      "12%",
    ],
    // A different unit: GW typed, TWh stated.
    ["India adds 126 GW of solar by 2030", "Generation reached 126.3 TWh in 2024 [1].", "126"],
    // A different thing: a market against capex.
    ["A $13bn market", "Capex was $12.6 billion in 2024 [1].", "$13bn"],
    // A different period and thing: 2015 levels against a 2024 share.
    [
      "Prices fell to 40% of 2015 levels",
      "Solar's share of new capacity reached 39.7% in 2024 [1].",
      "40%",
    ],
  ];
  it.each(cases)(
    "%s: not bound, and the card says the answer doesn't state it",
    (title, text, typed) => {
      const f = factsOf(text);
      expect(substituteTypedFigures({ headline: title }, f, own(f), "first")).toBeNull();
      expect(titleProblems(title, f, own(f)).figures).toEqual([typed]);
    }
  );

  it("M1: a rounded figure for another period is not bound ('$24.9bn for 2025–26' against 2026's $24.85bn)", () => {
    const f = factsOf("The market reached $24.85bn in 2026 [1].");
    const title = "The market reaches $24.9bn for 2025–26";
    expect(substituteTypedFigures({ headline: title }, f, own(f), "first")).toBeNull();
    expect(titleProblems(title, f, own(f)).figures).toEqual(["$24.9bn"]);
    // The same figure for its own period still binds.
    expect(titleProblems("The market reaches $24.9bn in 2026", f, own(f)).figures).toEqual([]);
  });

  it("the same unit binds ('126 GW' for 126.3 GW of capacity); one fact told twice is not one candidate", () => {
    const gw = factsOf("Solar capacity reached 126.3 GW in 2024 [1].");
    expect(titleProblems("India's solar capacity is 126 GW in 2024", gw, own(gw)).figures).toEqual(
      []
    );
    const twice = factsOf(
      "Solar capacity reached 126.3 GW in 2024 [1]. Installed solar capacity stood at 126.4 GW in 2024 [1]."
    );
    expect(titleProblems("Solar capacity is 126 GW in 2024", twice, own(twice)).figures).toEqual([
      "126",
    ]);
  });
});

describe("pass 2, item 7: the card's lead figure says what it counts", () => {
  it("a unit its source writes after the figure comes with it ('1,215 (2024)' was shown bare)", () => {
    const f = factsOf("Storage reached 1,215 GWh in 2024 [1].");
    expect(rowMaterial(f, ["P1"]).key).toEqual({
      written: "1,215 GWh",
      unit: null,
      period: "2024",
    });
    const per = factsOf("Costs were USD 334/kWh in 2024 [1].");
    expect(rowMaterial(per, ["P1"]).key?.written).toBe("USD 334/kWh");
  });

  it("a plain count is not a lead figure ('4,000' was shown alone); the card shows its counts instead", () => {
    const f = factsOf("The downturn cost at least 4,000 jobs [1].");
    const m = rowMaterial(f, ["P1"]);
    expect(m.key).toBeUndefined();
    expect(m.figures).toBe(1);
  });

  it("review of #1141: a capitalised word is no unit ('4,000 US jobs'), nor a 'Value' or 'Total' header", () => {
    const us = factsOf("The sector has 4,000 US jobs [1].");
    expect(rowMaterial(us, ["P1"]).key).toBeUndefined();
    const table = factsOf(
      "Chargers by region in 2024 [1].\n\n| Region | Value | Total | Chargers |\n|---|---|---|---|\n| North | 12 | 30 | 25,000 |"
    );
    const key = rowMaterial(table, ["P1"]).key?.written ?? "";
    expect(key).not.toMatch(/value|total/i);
    expect(key).toBe("25,000 chargers");
  });

  it("a range's first end that lost its scale is passed over ('2.0 (2024)' for '2.0–2.2 million')", () => {
    const f = factsOf(
      "Tracked sales fell from 2.8 million in 2023 to 2.0–2.2 million in 2024 [1]. The downturn cost at least 4,000 jobs [1]."
    );
    expect(rowMaterial(f, ["P1"]).key?.written).toBe("2.2 million");
  });
});

describe("pass 2, item 7: the From line in the analyst's words (copy:slides.OUTLINE_FROM)", () => {
  it("a part of an answer is named by its heading (was 'answer 2, part “…”'); the answer's number stays for Moe", () => {
    const w = outlineFrom();
    expect(w.answer_part).toBe("answer {{n}}’s “{{part}}”");
    expect(w.answer_part_this).toBe("this answer’s “{{part}}”");
    expect(`${w.answer_part} ${w.answer_part_this}`).not.toMatch(/\bpart “/);
  });
});
