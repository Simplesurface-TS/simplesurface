/**
 * The figure check after Make (error analysis 28 Nov: type T5, a wrong, stale or misattached figure; type T4, a figure
 * credited to a page that only quotes it). Each cited figure a finished page shows is looked up in the text stored for
 * the source it cites; what does not match is named in one plain line, and nothing on the page changes. Fixtures are
 * shaped on the ledger rows: L95 (the typed 23% where EHPA's figure is 22%), L99 (22% (2023) on the market-size row,
 * EHPA's 22% being 2024's fall) and B1 (McKinsey's 88% credited to a paper that quotes it). No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { readFacts, type Facts, type FactsInput } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import type { SessionSourceRow } from "../../moe-next/update/material.js";
import { assemblePage, citedSource, type Envelope } from "../assemble.js";
import {
  checkDeckFigures,
  creditedIn,
  creditsSomeone,
  deckSourceOf,
  figureCheckLine,
  figureCheckRecord,
  typedTitleText,
  type CheckedPage,
} from "../figure-source-check.js";

const EHPA_URL = "https://www.ehpa.org/news-and-resources/news/heat-pump-sales-fall-2024/";
const EHPA_TITLE = "Heat pump sales fall for a second year (EHPA 2025)";

/** EHPA's page as Moe stored it (moe_sources.body_text): the 2024 fall, its units and the stock. */
const EHPA_BODY = [
  "# Heat pump sales fall for a second year",
  "",
  "Brussels, 4 March 2025.",
  "",
  "EHPA's final figure for 19 countries was a 22% drop to 2.31 million units in 2024.",
  "",
  "The installed stock reached 26 million heat pumps at the end of 2024.",
].join("\n");

const row = (
  sourceId: string,
  url: string,
  title: string,
  bodyText: string | null
): SessionSourceRow => ({
  sourceId,
  url,
  title,
  bodyText,
  readStatus: bodyText ? "full" : null,
});

/** A deck's facts: Moe's answer A1 citing [1] (EHPA) and, when given, [2]. */
function factsOf(answer: string, citations: FactsInput["citations"]): Facts {
  return readFacts({
    title: "European heat pumps",
    sources: [{ id: "A1", title: "The market", publisher: "", text: answer }],
    citations,
  });
}

const keyOf = (f: Facts, written: string): string => {
  const hit = [...f.figures.values()].find((x) => x.written === written);
  if (!hit)
    throw new Error(
      `no figure written ${written}: ${[...f.figures.values()].map((x) => x.written)}`
    );
  return hit.key;
};

/** One page as the deck draws it, read as the check reads it. */
function pageOf(f: Facts, slide: number, env: Partial<Envelope>, typed?: string[]): CheckedPage {
  const p = assemblePage(
    { title: "A title", label: "Label", html: "", ...env },
    {
      facts: f,
      palette: paletteOf("classic"),
      rowTitle: env.title ?? "A title",
      sources: ["A1"],
      ...(typed ? { typed } : {}),
    }
  );
  return { slide, refs: p.refs, typedTitle: typedTitleText(p.titleHtml) };
}

const EHPA_CITE = { n: 1, title: EHPA_TITLE, url: EHPA_URL };

function check(f: Facts, pages: CheckedPage[], rows: SessionSourceRow[], citations = [EHPA_CITE]) {
  return checkDeckFigures({
    facts: f,
    pages,
    sourceOf: deckSourceOf(citations, rows, (n) => citedSource(n, f)),
  });
}

describe("a figure is in the text of the source it cites", () => {
  const answer =
    "EHPA's final figure for 19 countries was a 22% drop to 2.31 million units in 2024 [1].";

  it("L95: the analyst's typed 23% is named; EHPA's 22% and 2.31 million pass", () => {
    const f = factsOf(answer, [EHPA_CITE]);
    const page = pageOf(
      f,
      3,
      {
        title: "Heat pump sales fell 23% in 2024",
        html: `<p>Sales fell to {${keyOf(f, "2.31 million")}} units, down {${keyOf(f, "22%")}}.</p>`,
      },
      ["23%"]
    );
    expect(page.typedTitle).toContain("23%");
    const got = check(f, [page], [row("s1", EHPA_URL, EHPA_TITLE, EHPA_BODY)]);
    expect(got.notes).toEqual([
      expect.objectContaining({ slide: 3, kind: "absent", figure: "23%" }),
    ]);
    expect(got.checked).toBe(3);
    expect(got.held).toBe(2);
    const line = figureCheckLine(got);
    expect(line).toMatch(/^Slide 3: 23% isn't in the cited source \(.*EHPA.*\)\.$/);
    // Plain words only: no ref, no id, no internal term.
    expect(line).not.toMatch(/A1|n\d|\[|ledger|record|ref/);
  });

  it("a cited 23% the answer wrote, where EHPA says 22%, is named on its slide; the page is not changed", () => {
    const wrong =
      "EHPA's final figure for 19 countries was a 23% drop to 2.31 million units in 2024 [1].";
    const f = factsOf(wrong, [EHPA_CITE]);
    const env = { title: "Sales fell in 2024", html: `<p>Down {${keyOf(f, "23%")}}.</p>` };
    const before = assemblePage(
      { label: "Label", ...env },
      { facts: f, palette: paletteOf("classic"), rowTitle: env.title, sources: ["A1"] }
    );
    const got = check(f, [pageOf(f, 3, env)], [row("s1", EHPA_URL, EHPA_TITLE, EHPA_BODY)]);
    expect(got.notes.map((x) => [x.slide, x.kind, x.figure])).toEqual([[3, "absent", "23%"]]);
    // The check reads; the page draws exactly as it did.
    const after = assemblePage(
      { label: "Label", ...env },
      { facts: f, palette: paletteOf("classic"), rowTitle: env.title, sources: ["A1"] }
    );
    expect(after.body).toBe(before.body);
  });

  it("a figure code works out in a title (a growth) is code's, not typed; a count of countries is no figure", () => {
    const f = factsOf(
      "Sales were 2.31 million units in 2023 [1] and 2.97 million units in 2024 [1].",
      [EHPA_CITE]
    );
    const a = keyOf(f, "2.31 million");
    const b = keyOf(f, "2.97 million");
    const env = {
      title: `Sales grew {growth ${a} ${b}} in 2024`,
      html: `<p>{${b}}</p>`,
    };
    const drawn = assemblePage(
      { label: "Label", ...env },
      { facts: f, palette: paletteOf("classic"), rowTitle: env.title, sources: ["A1"] }
    );
    expect(drawn.titleHtml).toContain("29%");
    const page = pageOf(f, 3, env);
    expect(page.typedTitle).toBe("Sales grew in 2024");
    const body = "Sales were 2.31 million units in 2023 and 2.97 million units in 2024.";
    expect(check(f, [page], [row("s1", EHPA_URL, EHPA_TITLE, body)]).notes).toEqual([]);
    // An analyst's typed title: "19 countries" is a count, not a figure; its 22% is EHPA's 2024 figure.
    const typed = { ...page, typedTitle: "Sales in 19 countries fell 22% in 2024" };
    expect(
      check(f, [typed], [row("s1", EHPA_URL, EHPA_TITLE, `${body}\n\n${EHPA_BODY}`)]).notes
    ).toEqual([]);
  });

  it("reads formats alike: 23 per cent, 0.23 and 23%; 2,310,000 and 2.31 million; bn and billion", () => {
    const body = [
      "Sales fell 23 per cent in 2024.",
      "Units sold in 2024: 2,310,000.",
      "| Measure | 2024 |",
      "| --- | --- |",
      "| Share of new homes | 0.41 |",
      "",
      "The market was worth EUR 11.2bn in 2024.",
    ].join("\n");
    const f = factsOf(
      "Sales fell 23% to 2.31 million units in 2024 [1]. Heat pumps were in 41% of new homes in 2024 [1]. The market was worth EUR 11.2 billion in 2024 [1].",
      [EHPA_CITE]
    );
    const page = pageOf(f, 2, {
      title: "Sales fell in 2024",
      html: `<p>{${keyOf(f, "23%")}} · {${keyOf(f, "2.31 million")}} · {${keyOf(f, "41%")}} · {${keyOf(f, "EUR 11.2 billion")}}</p>`,
    });
    const got = check(f, [page], [row("s1", EHPA_URL, EHPA_TITLE, body)]);
    expect(got.notes).toEqual([]);
    expect(got.held).toBe(4);
  });

  it("a slide more precise than its source is not backed by it (2.31 million against a source's 2.3 million)", () => {
    const f = factsOf("Sales were 2.31 million units in 2024 [1].", [EHPA_CITE]);
    const page = pageOf(f, 2, { title: "Sales", html: `<p>{${keyOf(f, "2.31 million")}}</p>` });
    const got = check(
      f,
      [page],
      [row("s1", EHPA_URL, EHPA_TITLE, "Sales were 2.3 million units in 2024.")]
    );
    expect(got.notes.map((x) => x.kind)).toEqual(["absent"]);
  });
});

describe("the year the source gives a figure", () => {
  it("L99: 22% (2023) on the market-size row is named, as EHPA's 22% is 2024's fall", () => {
    const f = factsOf("The European heat pump market shrank 22% in 2023 [1].", [EHPA_CITE]);
    expect(f.figures.get(keyOf(f, "22%"))!.period).toBe("2023");
    const page = pageOf(f, 4, {
      title: "The market shrank in 2023",
      html: `<p>The market shrank {${keyOf(f, "22%")}}.</p>`,
    });
    const got = check(f, [page], [row("s1", EHPA_URL, EHPA_TITLE, EHPA_BODY)]);
    expect(got.notes).toEqual([
      expect.objectContaining({
        slide: 4,
        kind: "year",
        figure: "22%",
        year: 2023,
        sourceYears: [2024],
      }),
    ]);
    expect(figureCheckLine(got)).toMatch(
      /^Slide 4: 22% is for 2024 in the cited source \(.*EHPA.*\), not 2023\.$/
    );
  });

  it("the same figure for the year the source gives it passes; an undated one is never called the wrong year", () => {
    const f = factsOf("EHPA reported a 22% fall in 2024 [1].", [EHPA_CITE]);
    const page = pageOf(f, 2, { title: "Sales fell", html: `<p>{${keyOf(f, "22%")}}</p>` });
    expect(check(f, [page], [row("s1", EHPA_URL, EHPA_TITLE, EHPA_BODY)]).notes).toEqual([]);
    const undated = "EHPA's final figure for 19 countries was a 22% drop to 2.31 million units.";
    const f2 = factsOf("The market shrank 22% in 2023 [1].", [EHPA_CITE]);
    const page2 = pageOf(f2, 2, { title: "Shrank", html: `<p>{${keyOf(f2, "22%")}}</p>` });
    expect(check(f2, [page2], [row("s1", EHPA_URL, EHPA_TITLE, undated)]).notes).toEqual([]);
  });
});

describe("a figure credited to a page that only quotes it (T4)", () => {
  const PAPER_URL = "https://journals.example.org/ai-adoption-review";
  const PAPER_TITLE = "Artificial intelligence adoption in enterprises: a review";
  const PAPER_CITE = { n: 2, title: PAPER_TITLE, url: PAPER_URL };
  const PAPER_BODY = [
    "# Artificial intelligence adoption in enterprises: a review",
    "",
    "According to McKinsey, 88% of organisations now use AI in at least one business function.",
    "",
    "Our own panel of 412 firms found that 54% had a named owner for AI.",
  ].join("\n");

  it("B1: McKinsey's 88%, cited to a review that quotes it, names McKinsey as its origin", () => {
    const f = factsOf("88% of organisations use AI in at least one function [2].", [PAPER_CITE]);
    const page = pageOf(f, 2, {
      title: "AI is now widespread",
      html: `<p>{${keyOf(f, "88%")}}</p>`,
    });
    const got = check(f, [page], [row("s2", PAPER_URL, PAPER_TITLE, PAPER_BODY)], [PAPER_CITE]);
    expect(got.notes).toEqual([
      expect.objectContaining({ slide: 2, kind: "quoted", figure: "88%", origin: "McKinsey" }),
    ]);
    // It is in the cited text, so it counts as held; the line says who originates it.
    expect(got.held).toBe(1);
    expect(figureCheckLine(got)).toMatch(
      /^Slide 2: 88% is McKinsey's figure, quoted by .+; cite McKinsey itself\.$/
    );
  });

  it("a figure the page states in its own words is its own; a page that credits itself is its own too", () => {
    const f = factsOf("54% of firms had a named owner for AI [2].", [PAPER_CITE]);
    const page = pageOf(f, 2, { title: "Owners", html: `<p>{${keyOf(f, "54%")}}</p>` });
    expect(
      check(f, [page], [row("s2", PAPER_URL, PAPER_TITLE, PAPER_BODY)], [PAPER_CITE]).notes
    ).toEqual([]);
    const f2 = factsOf("Sales fell 22% in 2024 [1].", [EHPA_CITE]);
    const self = "According to EHPA, sales fell 22% in 2024 across 19 countries.";
    const page2 = pageOf(f2, 2, { title: "Fell", html: `<p>{${keyOf(f2, "22%")}}</p>` });
    expect(check(f2, [page2], [row("s1", EHPA_URL, EHPA_TITLE, self)]).notes).toEqual([]);
  });

  it("reads who a sentence credits, and names nobody for a sentence that credits no one", () => {
    expect(creditedIn("According to McKinsey, 88% of organisations use AI.")).toBe("McKinsey");
    expect(
      creditedIn("According to the International Energy Agency, heat pumps met 10% of demand.")
    ).toBe("International Energy Agency");
    expect(creditedIn("Data from Eurostat show 1.2 million installs.")).toBe("Eurostat");
    expect(creditedIn("IDC's latest forecast puts spending at USD 337 billion.")).toBe("IDC");
    expect(creditedIn("Source: Gartner, 2025")).toBe("Gartner");
    expect(creditedIn("The survey found 54% of firms had an owner.")).toBeNull();
    expect(creditedIn("Sales fell 22% in 2024 to 2.31 million units.")).toBeNull();
    expect(creditedIn("In March, sales fell 22%.")).toBeNull();
    expect(creditsSomeone("According to McKinsey, 88% [S2:n1] of organisations use AI.")).toBe(
      true
    );
  });
});

describe("what the check cannot read, and what it leaves alone", () => {
  it("a cited source with no stored text is named, never passed", () => {
    const f = factsOf("Sales fell 22% in 2024 [1].", [EHPA_CITE]);
    const page = pageOf(f, 5, { title: "Fell", html: `<p>{${keyOf(f, "22%")}}</p>` });
    const got = check(f, [page], [row("s1", EHPA_URL, EHPA_TITLE, null)]);
    expect(got.notes.map((x) => [x.kind, x.figure])).toEqual([["no_text", "22%"]]);
    expect(got.held).toBe(0);
    expect(figureCheckLine(got)).toMatch(
      /^Slide 5: 22% couldn't be checked; no text is stored for its source \(.*\)\.$/
    );
    // Never stored at all (a simpledoc's source the chat never read) reads the same.
    expect(check(f, [page], []).notes.map((x) => x.kind)).toEqual(["no_text"]);
  });

  it("a figure of an analyst's own file names itself and is not checked; nor is a page with no citation", () => {
    const f = readFacts({
      title: "t",
      sources: [
        {
          id: "F1",
          title: "Our sales.xlsx",
          publisher: "Our sales",
          text: "Sales were 125,000 units in 2025.",
          primary: true,
        },
      ],
    });
    const k = [...f.figures.values()][0]!.key;
    const p = assemblePage(
      { title: "Sales of 99%", label: "L", html: `<p>{${k}}</p>` },
      {
        facts: f,
        palette: paletteOf("classic"),
        rowTitle: "Sales",
        sources: ["F1"],
        typed: ["99%"],
      }
    );
    const got = checkDeckFigures({
      facts: f,
      pages: [{ slide: 2, refs: p.refs, typedTitle: typedTitleText(p.titleHtml) }],
      sourceOf: () => null,
    });
    expect(got).toEqual({ checked: 0, held: 0, notes: [] });
  });

  it("the result line names three, then counts the rest; the record counts each kind", () => {
    const notes = [2, 3, 4, 5, 6].map((slide) => ({
      slide,
      kind: "absent" as const,
      figure: "23%",
      sources: ["EHPA 2025"],
    }));
    const line = figureCheckLine({ notes });
    expect(line.match(/Slide \d/g)).toHaveLength(3);
    expect(line).toContain("2 more figures to check against their sources.");
    expect(figureCheckLine({ notes: notes.slice(0, 4) })).toContain(
      "1 more figure to check against its source."
    );
    expect(figureCheckLine({ notes: [] })).toBe("");
    expect(figureCheckRecord({ checked: 7, held: 2, notes })).toEqual({
      checked: 7,
      held: 2,
      absent: 5,
      year: 0,
      quoted: 0,
      no_text: 0,
    });
  });
});
