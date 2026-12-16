/**
 * A table's source comes only from the paragraph directly above it (Phase 1 S3's rule, made exact). A cited sentence
 * right above a table sources it; one two paragraphs up, under another heading, or with another table or a list in
 * between does not, and the table is unsourced: the gate leaves it out of an answer's or a simpledoc part's material,
 * its cells carry no citation, and code never charts it. An analyst's file is its own source, so the rule never hands
 * one of its tables a chat citation. The same reader backs filing (figure-check) and decks (citedOnly, citesNear).
 *
 * Code only: no model, no database.
 */
import { describe, expect, it } from "vitest";
import type { ThreadMessage } from "../../moe-next/update/material.js";
import { tableCitations, tableSpans } from "../../moe-next/update/guards.js";
import { checkFigures } from "../../moe-next/filing/figure-check.js";
import { documentUrl } from "../../moe-next/evidence.js";
import { citeNumbersIn } from "@simplesurface/shared/figures";
import { readFacts, type FactsInput } from "../../slide-maker/facts.js";
import { sourcedTable } from "../../slide-maker/table-chart.js";
import { citedOnly, deckMaterial, type DeckSources } from "../deck-material.js";
import { chatOf, DECK_SOURCES, snapshotOf } from "./helpers.js";

const TABLE = "| Brand | Share 2025 |\n| --- | --- |\n| Nespresso | 38% |\n| Private label | 21% |";
const OTHER = "| Year | Market |\n| --- | --- |\n| 2024 | €1.8B |\n| 2025 | €1.9B |";
const CITED = "Nespresso leads the pod market [1].";

/** Where the cited sentence stands against the table, each case its own markdown (the table last). */
const CASES = {
  "directly above": `${CITED}\n\n${TABLE}`,
  "directly above, no blank line": `${CITED}\n${TABLE}`,
  "two paragraphs up": `${CITED}\n\nPods sell mostly online.\n\n${TABLE}`,
  "under another heading": `### Market\n\n${CITED}\n\n### Brands\n\n${TABLE}`,
  "another table in between": `${CITED}\n\n${OTHER}\n\n${TABLE}`,
  "a list in between": `${CITED}\n\n- Capsules\n- Pads\n\n${TABLE}`,
  "a list item's continuation in between": `${CITED}\n\n- Capsules,\n  sold online\n\n${TABLE}`,
  "a code block in between": `${CITED}\n\n\`\`\`\nnotes\n\`\`\`\n\n${TABLE}`,
  // A cited list item right above the table: its citation is the item's, not a caption's.
  "a cited list item directly above": `- ${CITED}\n\n${TABLE}`,
  "a heading directly above, the cited sentence over it": `${CITED}\n\n### Brands\n\n${TABLE}`,
  "the sentence above uncited": `Nespresso leads the pod market.\n\n${TABLE}`,
} as const;
type Case = keyof typeof CASES;
const SOURCED: Case[] = ["directly above", "directly above, no blank line"];
const UNSOURCED = (Object.keys(CASES) as Case[]).filter((c) => !SOURCED.includes(c));

/** The citations behind the last table of a text, as the gate counts them. */
const lastTable = (md: string) => tableCitations(md, citeNumbersIn).at(-1);

describe("the gate's count (guards.ts tableCitations): only the paragraph directly above", () => {
  it.each(SOURCED)("%s: the table takes the sentence's citation", (c) => {
    expect(lastTable(CASES[c])).toEqual([1]);
  });

  it.each(UNSOURCED)("%s: nothing from above", (c) => {
    expect(lastTable(CASES[c])).toEqual([]);
  });

  it("the whole caption paragraph counts, every sentence of it, when nothing stands between", () => {
    expect(lastTable(`Shares of pod sales [1]. Figures are for 2025.\n\n${TABLE}`)).toEqual([1]);
  });

  it("a simpledoc chart block between the caption and its table stands between nothing (it holds no words)", () => {
    expect(lastTable(`${CITED}\n\n\`\`\`chart\n{"tableId":"t1"}\n\`\`\`\n\n${TABLE}`)).toEqual([1]);
  });

  it("the table above keeps its own caption; a line of citations right under a table is still the table's", () => {
    expect(tableCitations(CASES["another table in between"], citeNumbersIn)).toEqual([[1], []]);
    expect(lastTable(`Pods sell mostly online.\n\n${TABLE}\n\n[2], [3]`)).toEqual([2, 3]);
  });

  it("a row's own citation still sources it, whatever is above the table", () => {
    const md = `### Brands\n\n| Brand | Share 2025 |\n| --- | --- |\n| Nespresso | 38% [2] |`;
    expect(lastTable(`${CITED}\n\n${md}`)).toEqual([2]);
  });

  it("each table's span is where it stands in the text", () => {
    const md = CASES["another table in between"];
    const [a, b] = tableSpans(md, citeNumbersIn);
    expect(md.slice(a!.start, a!.end)).toBe(OTHER);
    expect(md.slice(b!.start, b!.end)).toBe(TABLE);
  });
});

/** An answer whose text is `md`, its [1] a citation of s1 (Euromonitor). */
const answer = (md: string): ThreadMessage[] => {
  const parts = md.split("[1]");
  return chatOf([
    {
      q: "Who sells pods?",
      a: parts.flatMap((text, i) => [
        { type: "text" as const, text },
        ...(i < parts.length - 1 ? [{ type: "cite" as const, sourceIds: ["s1"] }] : []),
      ]),
    },
  ]);
};

/** A simpledoc with one part, "Brands", whose body is `md`; its [1] is Euromonitor. */
const simpledoc = (md: string) =>
  snapshotOf(`# Coffee pods, Germany

For the category director.

## 1 · Brands

${md}

## Sources

1. [Euromonitor: coffee pods in Germany 2025](https://example.com/euromonitor)
`);

const XLSX = "00000000-0000-4000-8000-0000000001b2";
/** An analyst's spreadsheet Moe read, whose own text puts `md` (marks and all) after a line of its own. */
const fileSources = (md: string): Partial<DeckSources> => ({
  sessionSources: [
    ...DECK_SOURCES,
    {
      sourceId: "s-sheet",
      url: documentUrl(XLSX),
      title: "Pod sales by brand.xlsx",
      bodyText: `Sheet 1: Pod sales by brand\n\n${md}`,
      readStatus: "excerpt",
    },
  ],
  files: [{ documentId: XLSX, name: "Pod sales by brand.xlsx" }],
});

const ORIGINS = {
  answer: (md: string) =>
    deckMaterial(
      { messages: answer(md), sessionSources: DECK_SOURCES, report: null, files: [] },
      [{ title: "Brands", from: { answers: [1] } }],
      "Pods"
    ),
  "simpledoc part": (md: string) =>
    deckMaterial(
      { messages: [], sessionSources: DECK_SOURCES, report: simpledoc(md), files: [] },
      [{ title: "Brands", from: { parts: ["Brands"] } }],
      "Pods"
    ),
  file: (md: string) =>
    deckMaterial(
      { messages: [], sessionSources: [], report: null, files: [], ...fileSources(md) },
      [{ title: "Brands", from: { files: ["Pod sales by brand.xlsx"] } }],
      "Pods"
    ),
};

/** The table of the material (the one with the Nespresso row), its cells' citations, and whether code may chart it. */
function tableOf(read: ReturnType<typeof deckMaterial>) {
  const facts = readFacts(read.facts);
  const item = facts.items.find(
    (i) => /\.t\d+$/.test(i.id) && i.text.includes("Nespresso") && i.text.includes("38%")
  );
  if (!item) return null;
  return {
    sourced: sourcedTable(facts, item.id),
    cites: item.refs.map((r) => facts.figures.get(r)!.cites),
  };
}

describe("the same rule, wherever the table is written", () => {
  for (const origin of ["answer", "simpledoc part"] as const) {
    describe(`in an ${origin === "answer" ? "answer" : "simpledoc part"}`, () => {
      it.each(SOURCED)("%s: kept by the gate, every cell cites the sentence, sourced", (c) => {
        const t = tableOf(ORIGINS[origin](CASES[c]));
        expect(t).not.toBeNull();
        expect(t!.sourced).toBe(true);
        expect(t!.cites.every((x) => x.length === 1)).toBe(true);
      });

      it.each(UNSOURCED)(
        "%s: the gate leaves the table out (unsourced: no chart, no source line)",
        (c) => {
          const read = ORIGINS[origin](CASES[c]);
          expect(read.facts.sources.map((s) => s.text).join("\n")).not.toContain("| Nespresso |");
          expect(tableOf(read)).toBeNull();
        }
      );
    });
  }

  describe("in an analyst's file (F<k>): the file is its own source", () => {
    it.each(Object.keys(CASES) as Case[])(
      "%s: sourced by the file, and no chat citation from above, ever",
      (c) => {
        const read = ORIGINS.file(CASES[c]);
        expect(read.facts.sources[0]).toMatchObject({ id: "F1", primary: true });
        const t = tableOf(read);
        expect(t!.sourced).toBe(true);
        expect(t!.cites.every((x) => x.length === 0)).toBe(true);
      }
    );
  });
});

describe("the slide maker's reading (facts.ts citesNear) never cites past what the gate counts", () => {
  /** A text read as facts with no gate before it: its table's cells take only what stands directly above. */
  const cellsOf = (md: string) => {
    const input: FactsInput = {
      title: "Pods",
      sources: [{ id: "A1", title: "x", publisher: "", text: md }],
      citations: [{ n: 1, title: "Euromonitor" }],
    };
    return tableOf({ facts: input } as ReturnType<typeof deckMaterial>);
  };

  it.each(SOURCED)("%s: cited", (c) => {
    expect(cellsOf(CASES[c])!.sourced).toBe(true);
  });

  it.each(UNSOURCED)("%s: uncited, never charted", (c) => {
    const t = cellsOf(CASES[c])!;
    expect(t.cites.every((x) => x.length === 0)).toBe(true);
    expect(t.sourced).toBe(false);
  });

  it("a heading with no blank line around it still stands between (one block of text, two sections)", () => {
    const t = cellsOf(`### Market\n${CITED}\n### Brands\n${TABLE}`)!;
    expect(t.sourced).toBe(false);
  });

  it('a "Source: …" line right under the table still sources it', () => {
    expect(cellsOf(`### Brands\n\n${TABLE}\nSource: Euromonitor [1].`)!.sourced).toBe(true);
    expect(cellsOf(`### Brands\n\n${TABLE}\n\nSources: Euromonitor [1].`)!.sourced).toBe(true);
  });
});

describe("filing (figure-check) and the cited-only gate read the same count", () => {
  const ledger = () => null;

  it("filing: a row under a separated cited sentence is left out, never filed as sourced", () => {
    const out = checkFigures(CASES["under another heading"], ledger);
    expect(out.markdown).not.toContain("38%");
    expect(out.noSource).toBeGreaterThan(0);
  });

  it("filing: a row directly under its cited caption is kept", () => {
    const out = checkFigures(CASES["directly above"], ledger);
    expect(out.markdown).toContain("| Nespresso | 38% |");
  });

  it("citedOnly: the separated table goes whole, header included; the adjacent one stays", () => {
    expect(citedOnly(CASES["two paragraphs up"])).not.toContain("| Brand |");
    expect(citedOnly(CASES["directly above"])).toContain("| Private label | 21% |");
  });
});
