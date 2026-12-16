/**
 * Slide headlines carry only true figures (sprint B, 10 Nov; round 2 read §3, slice C4). From the real records:
 *   - a figure typed in a title binds only to a fact of its row's own material that prints as that same figure
 *     (c-dd01/3 bound "85" to another row's "potatoes 85–90%"; c-dd06/5 bound "120.1" to the Netherlands' range);
 *   - a declared quote must give its figure (c-dd10/3: 1,569 declared with "its best post-midterm day in 44 years");
 *   - the one headline rewrite takes the failing figure out and keeps every other word; a ref it puts in a typed
 *     figure's place is refused (c-dd10/3, c-dd07/3, c-dd05/5; tester trace 10 Nov, steps a2983aca seq 9 and 12).
 * Fake model, no network.
 */
import { describe, expect, it } from "vitest";
import { verifyFacts } from "../claims.js";
import { readFacts, type FactFigure, type Facts, type FactsInput } from "../facts.js";
import { makeSlides } from "../make.js";
import { rewriteKeeps, substituteTypedFigures } from "../repair.js";
import { fakeModel, outlineFor, sampleFacts } from "./fake-model.js";

const input = (sources: Record<string, string>): FactsInput => ({
  title: "Facts",
  sources: Object.entries(sources).map(([id, text]) => ({
    id,
    title: `Source ${id}`,
    url: `https://example.com/${id}`,
    text,
  })),
});
const keyOf = (facts: Facts, written: string) =>
  [...facts.figures.values()].find((f) => f.written === written)!.key;
const itemsOf = (facts: Facts, ...sources: string[]) =>
  new Set(facts.items.filter((i) => sources.includes(i.sourceId)).map((i) => i.id));
const headlineOf = (r: { slide: unknown } | null) =>
  r ? (r.slide as { headline: string }).headline : null;

describe("a typed figure binds only to its own row's fact that prints as the same figure", () => {
  // Run f3771b34 (dd01): row 3 draws on P2, row 4 on P4. The fact sentences as the job's plan prompt printed them.
  const dd01 = readFacts(
    input({
      P2: "## Market structure\n\nThe market is highly fragmented: 3,500+ companies, with organized players contributing only 8–10% [5] and the unorganized sector holding 80–85% of capacity [1].",
      P4: "## Infrastructure gap\n\nCapacity is also lopsided: about 68% sits in West Bengal, Uttar Pradesh and Bihar, with potatoes taking 85–90% of it [1].",
    })
  );
  const title = "A handful of organized players lead a market that is 80–85% unorganized";

  it("c-dd01/3: '80–85%' is the row's own range, never 80 of it and 85 of another row's '85–90%'", () => {
    const r = substituteTypedFigures(
      { headline: title, from: ["P2.p1"] },
      dd01,
      itemsOf(dd01, "P2")
    );
    expect(headlineOf(r)).toBe(
      `A handful of organized players lead a market that is {${keyOf(dd01, "80–85%")}} unorganized`
    );
    // With no row named, the slide's own sources stand in: still never P4.
    expect(headlineOf(substituteTypedFigures({ headline: title, from: ["P2.p1"] }, dd01))).toBe(
      headlineOf(r)
    );
  });

  it("c-dd01/3: row 3's title never takes row 4's '85–90%', the figure the binder reached for across rows", () => {
    // Row 3 draws on P2 only: P4's "potatoes 85–90%" is another row's, so it does not bind even typed exactly.
    const r = substituteTypedFigures(
      { headline: "A market that is 85–90% unorganized", from: ["P2.p1"] },
      dd01,
      itemsOf(dd01, "P2")
    );
    expect(r).toBeNull();
    // The same title in row 4, whose material it is, binds.
    expect(
      headlineOf(
        substituteTypedFigures(
          { headline: "A market that is 85–90% unorganized", from: ["P4.p1"] },
          dd01,
          itemsOf(dd01, "P4")
        )
      )
    ).toBe(`A market that is {${keyOf(dd01, "85–90%")}} unorganized`);
  });

  it("job 5b46ad24: a cell with no unit of its own does not take the unit its table's heading states", () => {
    // PR #1071's heading-unit rule was dropped before merge: the cell is a bare 285.9, not US$285.9 billion.
    const table = readFacts(
      input({
        A1: "## Private AI investment by country, 2024 vs 2025 (US$ billions)\n\n| Country | 2024 | 2025 |\n|---|---|---|\n| United States | 109.1 | 285.9 |\n| China | 9.3 | 12.4 |",
      })
    );
    const cell = [...table.figures.values()].find((f) => f.context === "United States · 2025")!;
    expect([cell.unit, cell.scale]).toEqual([null, 1]);
    for (const headline of [
      "The US invested US$285.9 billion in 2025",
      "The US invested ₹285.9 billion",
    ])
      expect(
        substituteTypedFigures({ headline, from: ["A1.t1"] }, table, itemsOf(table, "A1"))
      ).toBeNull();
  });

  it("the same value in another row's material does not bind", () => {
    const r = substituteTypedFigures(
      { headline: "Potatoes take 68% of the capacity", from: ["P2.p1"] },
      dd01,
      itemsOf(dd01, "P2")
    );
    expect(r).toBeNull();
  });

  it("one end of a range never binds to a fact that is a range ('85' is not '85–90%')", () => {
    const r = substituteTypedFigures(
      { headline: "Potatoes take 85% of it", from: ["P4.p1"] },
      dd01,
      itemsOf(dd01, "P4")
    );
    expect(r).toBeNull();
  });

  // Run 32e4837a (dd06): one row, one answer; A1:n5 is the Netherlands' range, A1:n7 Australia's move.
  const dd06 = readFacts(
    input({
      A1: "## Stress\n\nThe Netherlands, the next most stressed among those with 2010 data, rose only from 120.1 to 130.5 (2024) and 135.3 (2025) [4]. Australia moved from 94.2 to 120.1 [5, 6].",
    })
  );

  it("c-dd06/5: Australia's typed 94.2 and 120.1 are not bound to a range (the Netherlands' 120.1 to 130.5)", () => {
    const r = substituteTypedFigures(
      {
        headline: "Australia is the one market stressed on both: income 94.2 → 120.1",
        from: ["A1.p1"],
      },
      dd06,
      itemsOf(dd06, "A1")
    );
    // Sprint A1: both sentences are changes, so each end is its own fact. 94.2 is only Australia's ("Australia moved
    // from 94.2 …") and binds to that fact; 120.1 is both the Netherlands' 2010 and Australia's 2024, two things, so
    // it stays typed. No fact of the Netherlands' sentence stands behind Australia's figures.
    const australia = [...dd06.figures.values()].find(
      (f) => f.written === "94.2" && f.context.startsWith("Australia")
    )!;
    const netherlands = [...dd06.figures.values()]
      .filter((f) => f.context.startsWith("The Netherlands"))
      .map((f) => f.key);
    expect(headlineOf(r)).toBe(
      `Australia is the one market stressed on both: income {${australia.key}} → 120.1`
    );
    for (const k of netherlands) expect(headlineOf(r)).not.toContain(k);
  });

  it("a typed range that a fact states as that range still binds to it", () => {
    // Sprint A1: "rose only from 120.1 to 130.5" is a change (two figures, 2010 and 2024), no longer a range, so the
    // range here is one the source states as a range.
    const ranged = readFacts(
      input({
        A1: "## Stress\n\nThe Netherlands' index ranged from 120.1 to 130.5 over the period [4].",
      })
    );
    const r = substituteTypedFigures(
      { headline: "The Netherlands' index ranged from 120.1 to 130.5", from: ["A1.p1"] },
      ranged,
      itemsOf(ranged, "A1")
    );
    expect(headlineOf(r)).toBe(
      `The Netherlands' index ranged from {${keyOf(ranged, "120.1 to 130.5")}}`
    );
  });

  it("a typed figure equal to one end of another row's change is not bound to it (sprint A1, c-dd06/5)", () => {
    const rows = readFacts(
      input({
        P2: "## Australia\n\nAustralia's price-to-income index was 94.2 in 2010 [5].",
        P4: "## Netherlands\n\nThe Netherlands rose only from 120.1 to 130.5 (2024) [4].",
      })
    );
    // 120.1 is an end of the Netherlands' change, in row 4's material: row 2's title does not take it.
    expect(
      substituteTypedFigures(
        { headline: "Australia's index rose to 120.1", from: ["P2.p1"] },
        rows,
        itemsOf(rows, "P2")
      )
    ).toBeNull();
    // Within one row, the two changes' equal ends are two things: neither is code's to choose.
    expect(
      substituteTypedFigures(
        { headline: "The Netherlands started at 120.1", from: ["A1.p1"] },
        dd06,
        itemsOf(dd06, "A1")
      )
    ).toBeNull();
  });

  it("c-dd06/5 (replay): 120.1 is both 'Netherlands · 2010' and 'Australia · 2024' in the row's table: code binds neither", () => {
    const table = readFacts(
      input({
        A1: "## Stress\n\nPrice-to-income index [4]:\n\n| Country | 2010 | 2024 |\n|---|---|---|\n| Netherlands | 120.1 | 130.5 |\n| Australia | 94.2 | 120.1 |",
      })
    );
    const r = substituteTypedFigures(
      { headline: "Australia is stressed: income 94.2 → 120.1", from: ["A1.t1"] },
      table,
      itemsOf(table, "A1")
    );
    const australia2010 = [...table.figures.values()].find(
      (f) => f.context === "Australia · 2010"
    )!;
    // 94.2 is one fact; 120.1 is two things, so it stays for the rewrite (which may name one, held to its value).
    expect(headlineOf(r)).toBe(`Australia is stressed: income {${australia2010.key}} → 120.1`);
  });

  const units = readFacts(
    input({
      S1: "## Trade\n\nExports reached 85 million tonnes in 2025 [1]. The share of imports rose 2.5 pp in 2025 [1].",
    })
  );

  it("the same value with a different unit does not bind", () => {
    const own = itemsOf(units, "S1");
    expect(
      substituteTypedFigures({ headline: "Exports were worth $85 million" }, units, own)
    ).toBeNull();
    expect(
      substituteTypedFigures({ headline: "Imports rose 2.5% in 2025" }, units, own)
    ).toBeNull();
  });

  it("the same value with the same unit, in the row's own material, still binds", () => {
    const own = itemsOf(units, "S1");
    expect(
      headlineOf(
        substituteTypedFigures({ headline: "Exports reached 85 million tonnes" }, units, own)
      )
    ).toBe(`Exports reached {${keyOf(units, "85 million")}} tonnes`);
  });
});

describe("a declared quote gives its figure", () => {
  // Job 6653fbfc seq 9 (dd10): the fill declared P2:n1 = 1,569 with the quote "its best post-midterm day in 44 years".
  const facts = readFacts(
    input({
      P2: "## Markets\n\nOn November 4 the Dow rose 1,569 points (+3%), its best post-midterm day in 44 years, the S&P 500 rose 1.6% to 7,688.62, and the Nasdaq climbed 1.4% [6, 7].",
    })
  );
  const ref = keyOf(facts, "1,569");
  const slide = (quote: string) => ({
    headline: `Markets first read the result as gridlock: the Dow's best post-midterm day in {${ref}} years`,
    facts: [{ ref, label: "Years since Dow's best post-midterm day", unit: "years", quote }],
  });

  it("c-dd10/3: a quote that does not give 1,569 is rejected like any figure with no source", () => {
    const r = verifyFacts(slide("its best post-midterm day in 44 years"), facts);
    expect(r.failures).toEqual([
      `The fact for ${ref} (1,569) is rejected: its quote does not give 1,569`,
    ]);
  });

  it("a quote may give the figure at another scale, as the reader reads it; another value still fails", () => {
    const tonnes = readFacts(input({ R1: "## R\n\nOutput hit 16.43 million tonnes in 2025 [1]." }));
    const k = keyOf(tonnes, "16.43 million");
    const quoted = (quote: string) =>
      verifyFacts({ headline: `x {${k}}`, facts: [{ ref: k, label: "Output", quote }] }, tonnes)
        .failures;
    expect(quoted("Output hit 16,430,000 tonnes")).toEqual([]);
    expect(quoted("Output hit 16.43m tonnes")).toEqual([]);
    expect(quoted("Output hit 16,400,000 tonnes")).toEqual([
      `The fact for ${k} (16.43 million) is rejected: its quote does not give 16.43 million`,
    ]);
  });

  it("a quote that gives it, as written or with only its formatting changed, passes", () => {
    expect(
      verifyFacts(slide("On November 4 the Dow rose 1,569 points (+3%)"), facts).failures
    ).toEqual([]);
    expect(verifyFacts(slide("the Dow rose 1569 points"), facts).failures).toEqual([]);
  });

  it("a table cell's quote may be its own row and column, as the facts give it", () => {
    const table = readFacts(
      input({
        A1: "## Investment\n\nPrivate AI investment, US$ billions [1]:\n\n| Country | 2025 |\n|---|---|\n| United States | 285.9 |\n| China | 12.4 |",
      })
    );
    const cell = [...table.figures.values()].find((f) =>
      f.written.startsWith("285.9")
    ) as FactFigure;
    const r = verifyFacts(
      {
        headline: `The US leads at {${cell.key}}`,
        facts: [{ ref: cell.key, label: "US private AI investment", quote: cell.context }],
      },
      table
    );
    expect(r.failures).toEqual([]);
  });
});

describe("the headline rewrite takes the failing figure out and keeps every other word", () => {
  /** Facts holding the refs a recorded line already carried (only their keys matter to the rewrite's hold). */
  const holding = (...keys: string[]): Facts => {
    const facts = readFacts(input({ X1: "## X\n\nNothing here." }));
    for (const key of keys)
      facts.figures.set(key, { key, written: "1", value: 1 } as unknown as FactFigure);
    return facts;
  };

  it("refuses a fact put in a typed figure's place (round 2: c-dd10/3, c-dd07/3, c-dd05/5)", () => {
    // c2303d6a seq 9
    expect(
      rewriteKeeps(
        "Markets first read the result as gridlock: the Dow's best post-midterm day in 44 years",
        "Markets first read the result as gridlock: the Dow's best post-midterm day in {P2:n1} years",
        holding("P2:n1")
      )
    ).toBe(false);
    // 1d94c0e5 seq 8
    expect(
      rewriteKeeps(
        "The US now invests 23× more than China and 48× more than the UK",
        "The US now invests {A1:n14} more than China and {A1:n2} more than the UK",
        holding("A1:n14", "A1:n2")
      )
    ).toBe(false);
    // bf58e614 seq 7
    expect(
      rewriteKeeps(
        "By partner, China's realized rate hit 40.4%, while Canada (3.0%) and Mexico ({A1:n23}) slid through almost untouched.",
        "By partner, China's realized rate hit {A1:n16}, while Canada ({A1:n24}) and Mexico ({A1:n23}) slid through almost untouched.",
        holding("A1:n16", "A1:n23", "A1:n24")
      )
    ).toBe(false);
  });

  // Job a7d33ab8 (run bf58e614): A1.p3 as the job's plan prompt printed it.
  const dd05 = readFacts(
    input({
      A1: "## Partners\n\nThe NY Fed also reports the share of imports subject to duty: China 93.9%, Japan 84.9%, EU 61.7%, but Canada only 10.4% and Mexico 18.9% — which is why their realized rates are so low despite high headline rates [10]. PIIE's July figures agree on the direction: Japan 14.3%, EU 8.9%, Mexico about 4.7%, Canada 2.9% [11].",
    })
  );
  const china = keyOf(dd05, "93.9%");
  const mexico = keyOf(dd05, "4.7%");
  const canada = keyOf(dd05, "2.9%");
  const c05 = `By partner, China's realized rate hit 40.4%, while Canada (3.0%) and Mexico ({${mexico}}) slid through almost untouched.`;

  it("c-dd05/5 on job a7d33ab8's real facts: the recorded rewrite (93.9% for 40.4%) is refused", () => {
    expect(
      rewriteKeeps(
        c05,
        `By partner, China's realized rate hit {${china}}, while Canada ({${canada}}) and Mexico ({${mexico}}) slid through almost untouched.`,
        dd05
      )
    ).toBe(false);
  });

  it("c-dd05/5 (review of #1072): a ref the line had may not be doubled into the figure's place, moved, or dropped", () => {
    // Mexico's 4.7% printed as China's rate.
    expect(
      rewriteKeeps(
        c05,
        `By partner, China's realized rate hit {${mexico}}, while Canada and Mexico ({${mexico}}) slid through almost untouched.`,
        dd05
      )
    ).toBe(false);
    // Moved into the figure's place.
    expect(
      rewriteKeeps(
        c05,
        `By partner, China's realized rate hit {${mexico}}, while Canada and Mexico slid through almost untouched.`,
        dd05
      )
    ).toBe(false);
    // Dropped.
    expect(
      rewriteKeeps(
        c05,
        "By partner, China's realized rate rose, while Canada and Mexico slid through almost untouched.",
        dd05
      )
    ).toBe(false);
  });

  it("c-dd05/5: a rewrite that takes out only the two failing figures, Mexico's ref kept in place, is kept", () => {
    expect(
      rewriteKeeps(
        c05,
        `By partner, China's realized rate rose, while Canada and Mexico ({${mexico}}) slid through almost untouched.`,
        dd05
      )
    ).toBe(true);
  });

  it("keeps a ref put in for a figure only when it prints exactly that figure", () => {
    const facts = readFacts(
      input({
        A1: "## Size\n\nIndia's cold-chain market was worth US$ 26 billion in 2024 [1]. It grew 9.7% [1].",
      })
    );
    const ref = keyOf(facts, "US$ 26 billion");
    // A different figure is no stand-in for it (the pattern of c-dd01/2: "~2.4%" became 2.35%).
    expect(
      rewriteKeeps(
        "India's cold-chain market is worth about $26 billion in 2024",
        `India's cold-chain market is worth about {${keyOf(facts, "9.7%")}} in 2024`,
        facts
      )
    ).toBe(false);
    expect(
      rewriteKeeps(
        "India's cold-chain market is worth about $26 billion in 2024",
        `India's cold-chain market is worth about {${ref}} in 2024`,
        facts
      )
    ).toBe(true);
  });

  it("c-dd07/3 (job 5b46ad24) with its real facts: 285.9, a US$-billion level, never stands for '48×'", () => {
    // A1's table as the job printed it (US$ billions under a heading), and the sentence that holds 23.1×.
    const dd07 = readFacts(
      input({
        A1: "## Investment\n\nPrivate AI investment, US$ billions [1]:\n\n| Country | 2024 | 2025 |\n|---|---|---|\n| United States | 109.1 | 285.9 |\n| China | 9.3 | 12.4 |\n| United Kingdom | 4.5 | 5.9 |\n\nThe US figure is the story: nearly $285.9 billion, 23.1× China's [1].",
      })
    );
    const level = [...dd07.figures.values()].find((f) => f.context === "United States · 2025")!;
    const times = keyOf(dd07, "23.1×");
    // The recorded rewrite: both refs hold other figures than the ones they replace (23× is not 23.1×; 48× is not 285.9).
    expect(
      rewriteKeeps(
        "The US now invests 23× more than China and 48× more than the UK",
        `The US now invests {${times}} more than China and {${level.key}} more than the UK`,
        dd07
      )
    ).toBe(false);
    // Only the UK clause's figure swapped for the level is refused just the same.
    expect(
      rewriteKeeps(
        "The US now invests 23× more than China and 48× more than the UK",
        `The US now invests 23× more than China and {${level.key}} more than the UK`,
        dd07
      )
    ).toBe(false);
    // Its declared quote does hold 285.9 ("nearly 285.9"), so the quote check alone would pass it: the rewrite's hold
    // is what stops it.
    const quoted = verifyFacts(
      {
        headline: `The US invests {${level.key}}`,
        facts: [{ ref: level.key, label: "US private AI investment", quote: "nearly 285.9" }],
      },
      dd07
    );
    expect(quoted.failures).toEqual([]);
  });

  it("refuses a rewrite that drops words that are not the figure (tester trace, a2983aca seq 9 and 12)", () => {
    expect(
      rewriteKeeps(
        "Six months to May 2027: consolidation is the base case after an 8.6% rally.",
        "Consolidation is the base case after a rally.",
        holding()
      )
    ).toBe(false);
    expect(
      rewriteKeeps(
        "History offers no midterm trade: Nifty returned 10.1% in the six months after 2018 and -0.8% after 2022.",
        "History offers no midterm trade: subsequent Nifty returns were {P6:n1} and {P6:n2}.",
        holding("P6:n1", "P6:n2")
      )
    ).toBe(false);
  });

  it("keeps a rewrite that takes out only the figure (c2303d6a seq 8; a2983aca seq 8)", () => {
    // Sprint A1: "December 11" is a date, not a typed figure, so this line has no figure to take out. The line stands
    // as it is, and a rewrite may not drop the day: it is a word of the line, not the figure.
    const dated =
      "A divided Washington is a less predictable partner: vetoes, oversight and a December 11 funding deadline";
    expect(rewriteKeeps(dated, dated, holding())).toBe(true);
    expect(
      rewriteKeeps(
        dated,
        "A divided Washington is a less predictable partner: vetoes, oversight and a December funding deadline",
        holding()
      )
    ).toBe(false);
    expect(
      rewriteKeeps(
        "Six months to May 2027: consolidation is the base case after an 8.6% rally.",
        "Six months to May 2027: consolidation is the base case after a rally.",
        holding()
      )
    ).toBe(true);
    expect(
      rewriteKeeps(
        "Indian IT is squeezed: global IT spending heads to $7.35 trillion",
        "Indian IT is squeezed as global IT spending heads higher",
        holding()
      )
    ).toBe(true);
  });

  it("in a build, a rewrite that swaps in a fact is refused: the figure's clause goes instead, never a wrong figure", async () => {
    const facts = sampleFacts();
    const outline = outlineFor(facts, 8);
    outline[1] = { ...outline[1]!, title: `${outline[1]!.title}, now USD 9.9 billion` };
    const fake = fakeModel({ rewriteWith: (line) => line.replace("USD 9.9 billion", "{S1:n1}") });
    const r = await makeSlides(
      facts,
      { outline, date: "10 November 2026" },
      {
        model: fake.model,
        signal: new AbortController().signal,
      }
    );
    expect(fake.log.filter((l) => l.purpose === "rewrite")).toHaveLength(1);
    expect((r.plan.slides[1]!.slide as { headline: string }).headline).toBe(
      "Point b shows where the money moved"
    );
  });
});
