import { describe, expect, it } from "vitest";
import { cellText, deckReader, slideParts } from "../reader.js";

const slide = (id: string, html: string, hidden = false) => ({
  id,
  html,
  ...(hidden ? { hidden: true } : {}),
});

describe("slideParts — a slide's title and figures as printed", () => {
  it("reads the title and every figure once, in page order", () => {
    const html =
      '<section><h1 class="ss-title">Rents rose <em>faster</em> than pay</h1>' +
      '<p>Rents rose <span class="fig" data-fig="S2:n7" data-src="S2">8.7<span class="fig-u">%</span></span> ' +
      'against pay of <span class="fig" data-fig="S3:n1" data-src="S3">5.2%</span>.</p></section>';
    expect(slideParts(html)).toEqual({
      title: "Rents rose faster than pay",
      figs: [
        ["S2:n7", "8.7%"],
        ["S3:n1", "5.2%"],
      ],
    });
  });

  it("a page with no title or figures has none", () => {
    expect(slideParts("<p>Just words</p>")).toEqual({ title: "", figs: [] });
  });
});

describe("deckReader", () => {
  it("lists shown slides only, and each figure once, with no source detail when the deck has no kit", () => {
    const deck = {
      slides: [
        slide("a", '<h1>Cover</h1><span data-fig="S1:n1">1.2m</span>'),
        slide("b", '<h1>Hidden</h1><span data-fig="S1:n2">9</span>', true),
        slide("c", '<h1>Again</h1><span data-fig="S1:n1">1.2m</span>'),
      ],
    } as Parameters<typeof deckReader>[0];
    const r = deckReader(deck, null);
    expect(r.slides).toEqual([
      { id: "a", title: "Cover", figs: ["S1:n1"] },
      { id: "c", title: "Again", figs: ["S1:n1"] },
    ]);
    expect(r.figures).toEqual({
      "S1:n1": { value: "1.2m", context: "", period: null, sources: [] },
    });
  });
});

describe("cellText — a workbook cell as its number format shows it", () => {
  it.each([
    [{ v: 0.087, fmt: "0.0%" }, "8.7%"],
    [{ v: 0.5, fmt: "0%" }, "50%"],
    [{ v: 1234567.891, fmt: "#,##0" }, "1,234,568"],
    [{ v: 1234.5, fmt: "#,##0.00" }, "1,234.50"],
    [{ v: 1234.5 }, "1234.5"],
    [{ v: 1 / 3 }, "0.3333333333"],
    [{ v: 45000, fmt: "yyyy-mm-dd" }, "2023-03-15"],
    [{ v: "Rent" }, "Rent"],
    [{ v: true }, "TRUE"],
    [{ v: { error: "#DIV/0!" } }, "#DIV/0!"],
    [{}, ""],
  ] as const)("%j → %s", (cell, expected) => {
    expect(cellText(cell as Parameters<typeof cellText>[0])).toBe(expected);
  });
});
