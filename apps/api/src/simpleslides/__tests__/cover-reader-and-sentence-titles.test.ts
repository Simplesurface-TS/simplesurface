/**
 * Two faults in code's own drawing, seen in the 19 Nov staging deck. No model, no spend.
 *
 *   cover    the kicker read "For The board": the reader phrase the analyst typed was set after "For" with its
 *            sentence capital. The phrase's opening article or determiner now takes no capital; a name keeps its own
 *            casing ("For Ofgem's pricing team").
 *   sources  one source in the foot and on the Sources slide read as a quoted sentence: a sentence from the page had
 *            been captured as the title. A sentence-shaped or quoted title now gives way to the cited file's name, the
 *            publisher or the domain, at store time (shared sourceLabels) and in the deck (assemble.ts sourceName);
 *            a good title is never rewritten.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanSourceTitle,
  isSentenceTitle,
  readerPhrase,
  sourceLabels,
} from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../moe-content/store.js";
import { assemblePage, isJunkName, sourceName, sourcesPages } from "../assemble.js";
import { drawnCover } from "../deck.js";

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

describe("the cover's reader phrase, mid-sentence", () => {
  it("lower-cases an opening article or determiner typed with a sentence capital", () => {
    expect(readerPhrase("The board")).toBe("the board");
    expect(readerPhrase("The Board of SSE plc")).toBe("the Board of SSE plc");
    expect(readerPhrase("Our investment committee")).toBe("our investment committee");
    expect(readerPhrase("A non-specialist audience")).toBe("a non-specialist audience");
    expect(readerPhrase("  The   executive team ")).toBe("the executive team");
  });

  it("keeps a name's casing, and every other word as typed", () => {
    expect(readerPhrase("Ofgem")).toBe("Ofgem");
    expect(readerPhrase("Ofgem's pricing team")).toBe("Ofgem's pricing team");
    expect(readerPhrase("National Grid ESO")).toBe("National Grid ESO");
    expect(readerPhrase("CFO and finance team")).toBe("CFO and finance team");
    expect(readerPhrase("Board members")).toBe("Board members");
    expect(readerPhrase("the board")).toBe("the board");
    // All capitals is the analyst's own emphasis; a word that only starts like an article is no article.
    expect(readerPhrase("THE BOARD")).toBe("THE BOARD");
    expect(readerPhrase("Anglian Water's board")).toBe("Anglian Water's board");
    expect(readerPhrase("Theresa's team")).toBe("Theresa's team");
  });

  const cover = (reader: string | null) =>
    drawnCover({
      id: "c1",
      title: "Heat pumps are Europe's cheapest route to clean heat",
      facts: readFacts({ title: "t", sources: [] }),
      sub: null,
      reader,
      date: "19 November 2026",
      total: 8,
      cited: 5,
    }).html;

  it("the drawn cover reads 'For the board', never 'For The board'", () => {
    const html = cover("The board");
    expect(html).toContain("For the board");
    expect(html).not.toContain("For The board");
  });

  it("the 'For' row is the reader as the analyst wrote it; with no reader there is no 'For' row", () => {
    // 19 Nov decks: the cover read "For Client" for this reader, and "For: General" with none.
    const named = cover("A client evaluating the UK market");
    expect(named).toContain("<dt>For</dt> <dd>A client evaluating the UK market</dd>");
    const none = cover(null);
    expect(none).not.toContain("<dt>For</dt>");
    expect(none).not.toContain("General");
    // The other rows stay.
    expect(none).toContain("<dt>");
  });

  it("the drawn cover keeps a name as typed", () => {
    expect(cover("Ofgem's pricing team")).toContain("For Ofgem's pricing team");
    expect(cover("Ofgem's pricing team")).not.toContain("For ofgem");
  });
});

/** A sentence from the page captured as the title (the 19 Nov fault), in the shapes search providers hand back. */
const SENTENCES = [
  "“Heat pump sales across Europe fell by 5% in 2024 as subsidies were cut in Germany and France.”",
  '"Heat pumps can cut a typical household\'s heating bill by up to 40% compared with a gas boiler,"',
  "“We expect installations to recover in 2025 once policy certainty returns,” said Paul Kenny",
  "“Heat pump sales across Europe fell by 5% in 2024,” says EHPA - European Heat Pump Association",
  "Heat pump sales across Europe fell by 5% in 2024 as subsidies were cut.",
  "The market contracted in 2024. Installers blame the cut in subsidies across Germany",
];

/** Good titles that must stay as they are, including ones that end on an abbreviation or hold a quote. */
const TITLES = [
  "Pump it down: why heat pump sales dropped in 2024_EHPA 2025",
  "Cost Projections for Utility-Scale Battery Storage: 2025 Update",
  "Heat pump sales up 9% in 2025 so far - European Heat Pump Association",
  "Why did heat pump sales fall in Europe in 2024?",
  "Annual Report 2024.",
  "Grid connection queue reform: a consultation by Ofgem and NESO Ltd.",
  "Electricity generation capacity by technology in the U.S.",
  "Heat pumps in Europe… a market in transition",
  '"Net zero" and the cost of heat in British homes',
  "Global EV Outlook 2025",
  "Status of Power System Transformation 2024 vol. 2 Advanced Power Plant Flexibility",
];

describe("a source title that is a sentence from the page", () => {
  it("is read as a sentence or a quote by its shape", () => {
    for (const t of SENTENCES) expect(isSentenceTitle(t), t).toBe(true);
    for (const t of TITLES) expect(isSentenceTitle(t), t).toBe(false);
  });

  it("gives way to the publisher in the deck, and at store time alike", () => {
    for (const t of SENTENCES) {
      expect(isJunkName(t), t).toBe(true);
      expect(sourceName(t, "European Heat Pump Association"), t).toBe(
        "European Heat Pump Association"
      );
      expect(cleanSourceTitle(t, "European Heat Pump Association"), t).toBe(
        "European Heat Pump Association"
      );
    }
  });

  it("never rewrites a good title", () => {
    for (const t of TITLES) {
      expect(isJunkName(t), t).toBe(false);
      expect(sourceName(t, "Someone Else"), t).toBe(cleanSourceTitle(t, "Someone Else"));
      expect(sourceName(t, "Someone Else"), t).not.toBe("Someone Else");
    }
    expect(sourceName("Annual Report 2024.", "EHPA")).toBe("Annual Report 2024.");
  });

  it("store time: the sentence's clean title is the cited file's name, else the publisher, else the domain", () => {
    const labels = sourceLabels([
      {
        title: "Heat pump sales up 9% in 2025 so far - European Heat Pump Association",
        url: "https://www.ehpa.org/news/sales-up",
      },
      { title: SENTENCES[0]!, url: "https://www.ehpa.org/news/market-2024" },
      {
        title: "Planned investments - European Heat Pump Association",
        url: "https://www.ehpa.org/news/planned",
      },
      {
        title: SENTENCES[4]!,
        url: "https://www.ehpa.org/wp-content/uploads/European-heat-pump-market-report-2025.pdf",
      },
      { title: SENTENCES[5]!, url: "https://www.modoenergy.com/research/heat" },
    ]);
    expect(labels.map((l) => l.cleanTitle)).toEqual([
      "Heat pump sales up 9% in 2025 so far - European Heat Pump Association",
      "European Heat Pump Association",
      "Planned investments - European Heat Pump Association",
      "European heat pump market report 2025",
      "modoenergy.com",
    ]);
  });

  it("the drawn foot and the Sources slide name the publisher, never the quoted sentence", () => {
    const facts = readFacts({
      title: "t",
      sources: [
        {
          id: "A1",
          title: "Heat pump market",
          publisher: "",
          text: "Heat pump sales in Europe fell 5% to 2.6 million units in 2024 [1]. Sales rose 9% in 2025 [2].",
        },
      ],
      citations: [
        { n: 1, title: SENTENCES[0]!, url: "https://www.ehpa.org/news/market-2024" },
        {
          n: 2,
          title: "Heat pump sales up 9% in 2025 so far - European Heat Pump Association",
          url: "https://www.ehpa.org/news/sales-up",
        },
        {
          n: 3,
          title: "Planned investments - European Heat Pump Association",
          url: "https://www.ehpa.org/news/planned",
        },
      ],
    });
    const refs = [...facts.figures.values()].map((x) => x.key);
    const page = assemblePage(
      {
        title: "Sales fell in 2024",
        label: "Market",
        html: `<p>${refs.map((r) => `{${r}}`).join(" ")}</p>`,
      },
      { facts, palette: paletteOf("classic"), rowTitle: "Sales fell in 2024", sources: ["A1"] }
    );
    const names = page.sourceNames;
    expect(names).toContain("European Heat Pump Association");
    expect(
      names.some((n) => /“|”|subsidies were cut/.test(n)),
      names.join(" / ")
    ).toBe(false);
    expect(page.source).not.toContain("subsidies were cut");
    const html = sourcesPages([page.sourceList], paletteOf("classic"))
      .map((s) => s.body)
      .join("");
    expect(html).toContain("European Heat Pump Association");
    expect(html).not.toContain("subsidies were cut");
  });
});
