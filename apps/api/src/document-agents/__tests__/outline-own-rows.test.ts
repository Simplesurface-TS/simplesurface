/**
 * Walk 23 Nov, 3.5.3: on the deck outline card every row showed the same key figure and the same note, and one row drew
 * from the answer's "What I could not find" part.
 *   - A row naming a whole answer with a heading per part is shown by the part it maps to: its key figure and its note
 *     are that part's own (deck-material.ts DeckRow.focus, row-material.ts rowsMaterial).
 *   - A key figure one row shows is never another row's: a row with none of its own shows none.
 *   - A "What I could not find" part is never slide material, in an answer, a part of one or a simpledoc part.
 */
import { describe, expect, it } from "vitest";
import {
  deckMaterial,
  notFoundHeading,
  withoutNotFound,
  type DeckSources,
} from "../deck-material.js";
import { rowsMaterial } from "../row-material.js";
import type { FactsInput } from "../../slide-maker/facts.js";
import { DECK_SOURCES, chatOf, snapshotOf } from "./helpers.js";

/** One research answer, a heading per part, each part cited; the last part says what Moe could not find. */
const ANSWER = chatOf([
  {
    q: "Brief me on German coffee pods for a deck",
    a: [
      { type: "text", text: "## The market\n\nThe German coffee pod market reached €1.9B in 2025" },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: ".\n\n## Private label\n\nPrivate label holds 21% of pod sales" },
      { type: "cite", sourceIds: ["s1"] },
      {
        type: "text",
        text: ".\n\n## Prices\n\nDiscounters sell private-label pods at €2.49 for ten",
      },
      { type: "cite", sourceIds: ["s2"] },
      { type: "text", text: ", against €4.20 for the leading brand" },
      { type: "cite", sourceIds: ["s2"] },
      {
        type: "text",
        text: ".\n\n## What I could not find\n\nNo source gives Nespresso's revenue; Nespresso holds 38% of the market",
      },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: "." },
    ],
  },
]);

const src = (over: Partial<DeckSources> = {}): DeckSources => ({
  messages: ANSWER,
  sessionSources: DECK_SOURCES,
  report: null,
  ...over,
});

const ROWS = [
  { title: "The pod market is worth almost two billion euros", from: { answers: [1] } },
  { title: "Private label keeps gaining share of sales", from: { answers: [1] } },
  { title: "Discounters undercut the leading brand on price", from: { answers: [1] } },
  { title: "Nespresso still leads the market", from: { answers: [1] } },
];

describe("3.5.3: each row of the outline card shows its own key figure and note", () => {
  const read = deckMaterial(src(), ROWS, "Coffee pods");
  const card = rowsMaterial(read.facts, read.rows, read.focus);
  const keys = card.map((r) => r.material?.key?.written ?? null);

  it("each row maps to its own headed part, and the slides still draw on the whole answer", () => {
    expect(read.rows.map((r) => r.sources)).toEqual([["A1"], ["A1"], ["A1"], ["A1"]]);
    const parts = read.rows.map((r) => read.focus.find((s) => s.id === r.focus)?.title ?? null);
    expect(parts).toEqual([
      "answer 1’s “The market”",
      "answer 1’s “Private label”",
      "answer 1’s “Prices”",
      // "market" is the only word it shares with a part: The market's (never "What I could not find").
      "answer 1’s “The market”",
    ]);
    // The focus parts are the card's only: no slide is made from them.
    expect(read.facts.sources.map((s) => s.id)).toEqual(["A1"]);
  });

  it("each key figure comes from the row's own part, and no two rows show the same one", () => {
    expect(keys[0]).toContain("1.9");
    expect(keys[1]).toContain("21");
    expect(keys[2]).toMatch(/2\.49|4\.20/);
    const shown = keys.filter((k): k is string => k !== null);
    expect(new Set(shown).size).toBe(shown.length);
  });

  it("a row whose part has no figure but one another row shows shows none (was: the same figure on every row)", () => {
    // Row 4 maps to The market, whose one figure row 1 already shows.
    expect(keys[3]).toBeNull();
    expect(card[3]!.material?.figures).toBe(1);
  });

  it("each row's figures are its part's, not the whole answer's", () => {
    expect(card.map((r) => r.material?.figures)).toEqual([1, 1, 2, 1]);
  });

  it("the notes are each row's own (was: one note on every row)", () => {
    const notes = card.map((r) => r.note ?? null);
    // Row 3 names none of its part's 2 figures: said of its part, not of the whole answer.
    expect(notes[2]).toBe("Its title states none of the figures its sources give.");
    // Rows with one figure behind them get no "names none" note.
    expect(notes[0]).toBeNull();
    expect(notes[1]).toBeNull();
  });

  it("a title figure is still checked against everything the slide draws on (the whole answer)", () => {
    // Shown by its Prices part, the title names the market's €1.9B, which the answer (and so the slide) does state.
    const r = deckMaterial(
      src(),
      [{ title: "Discounters sell pods while sales reach €1.9B", from: { answers: [1] } }],
      "t"
    );
    expect(r.focus.find((s) => s.id === r.rows[0]!.focus)?.title).toBe("answer 1’s “Prices”");
    const c = rowsMaterial(r.facts, r.rows, r.focus);
    expect(c[0]!.note ?? null).toBeNull();
  });

  it("a row naming the whole answer alongside something else is shown by all it draws on", () => {
    const r = deckMaterial(
      src({ report: snapshotOf() }),
      [{ title: "Prices at the discounters", from: { answers: [1], parts: ["Pricing"] } }],
      "t"
    );
    expect(r.rows[0]!.sources).toEqual(["A1", "R1"]);
    expect(r.rows[0]!.focus).toBeUndefined();
  });
});

describe("3.5.3: a key figure is never repeated across rows", () => {
  it("two rows on the same source: the second shows another figure of it, or none", () => {
    const facts: FactsInput = {
      title: "t",
      sources: [
        {
          id: "R1",
          title: "part",
          text: "Sales reached €4.2B in 2025 [1]. Margins were 12% in 2025 [1]. Margins were 9% in 2023 [1].",
          publisher: "",
        },
        { id: "R2", title: "part", text: "Exports reached €1.1B in 2024 [1].", publisher: "" },
      ],
      citations: [{ n: 1, title: "Source", url: "https://example.com/a" }],
    };
    const card = rowsMaterial(facts, [
      { title: "One", sources: ["R1"] },
      { title: "Two", sources: ["R1"] },
      { title: "Three", sources: ["R1"] },
      { title: "Four", sources: ["R1"] },
      { title: "Five", sources: ["R2"] },
    ]);
    const keys = card.map((r) => r.material?.key?.written ?? null);
    const shown = keys.filter((k): k is string => k !== null);
    expect(new Set(shown).size).toBe(shown.length);
    // Three figures in R1: the fourth row on it has none left of its own.
    expect(keys[3]).toBeNull();
    expect(keys[4]).toBe("€1.1B");
  });
});

describe('3.5.3: a "What I could not find" part is never a slide\'s source', () => {
  it("reads the heading in its usual forms, and no other", () => {
    for (const h of [
      "What I could not find",
      "What I couldn't find",
      "What we could not find yet",
      "4. What I did not find",
      "**What I could not find** [2]",
      "Not found",
    ])
      expect(notFoundHeading(h), h).toBe(true);
    for (const h of ["What I found", "The market", "Findings", "Could not find a buyer: why"])
      expect(notFoundHeading(h), h).toBe(false);
  });

  it("drops the part and everything under it, up to the next heading of its level", () => {
    const md = [
      "## Prices",
      "Pods cost €2.49 [1].",
      "## What I could not find",
      "Nespresso holds 38% [1].",
      "### A detail under it",
      "Revenue is €9B [1].",
      "## Next steps",
      "Launch first [1].",
    ].join("\n");
    const out = withoutNotFound(md);
    expect(out).toContain("€2.49");
    expect(out).toContain("## Next steps");
    expect(out).not.toMatch(/38%|€9B|could not find|A detail/);
  });

  it("an answer's could-not-find part is not material, and no row maps to it", () => {
    const read = deckMaterial(src(), ROWS, "Coffee pods");
    const a1 = read.facts.sources.find((s) => s.id === "A1")!;
    expect(a1.text).not.toMatch(/38%|could not find/i);
    expect(read.rows.map((r) => r.fromLabel).join(" ")).not.toMatch(/could not find/i);
    expect(read.focus.map((s) => s.title).join(" ")).not.toMatch(/could not find/i);
  });

  it("a row naming that part of an answer is flagged, never drawn from it", () => {
    const read = deckMaterial(
      src(),
      [
        {
          title: "What is still missing",
          from: { answerParts: [{ answer: 1, part: "What I could not find" }] },
        },
      ],
      "t"
    );
    expect(read.rows[0]!.sources).toEqual([]);
    expect(read.rows[0]!.flag).toMatch(/^No sources behind/);
    expect(read.facts.sources).toEqual([]);
  });

  it("a simpledoc part with that title is flagged, and one nested in a part is left out of it", () => {
    const md = `# Coffee pods, Germany

For the category director.

## 1 · Market size

The German coffee pod market reached €1.9B in 2025 [1].

### What I could not find

Nespresso holds 38% of pod sales [1].

## 2 · What I could not find

Private label holds 21% of pod sales [1].

## Sources

1. [Euromonitor: coffee pods in Germany 2025](https://example.com/euromonitor)
`;
    const read = deckMaterial(
      src({ messages: [], report: snapshotOf(md) }),
      [
        { title: "The market", from: { parts: ["Market size"] } },
        { title: "Gaps", from: { parts: ["What I could not find"] } },
      ],
      "t"
    );
    expect(read.rows[0]!.sources).toEqual(["R1"]);
    const r1 = read.facts.sources.find((s) => s.id === "R1")!;
    expect(r1.text).toContain("€1.9B");
    expect(r1.text).not.toMatch(/38%/);
    expect(read.rows[1]!.sources).toEqual([]);
    expect(read.rows[1]!.flag).toMatch(/^No sources behind simpledoc part “What I could not find”/);
    expect(read.facts.sources.map((s) => s.text).join(" ")).not.toMatch(/21%|38%/);
  });
});
