/**
 * Live 23 Nov: a deck listed itself as a source. A figure no citation names was traced to `facts.title`, which in a
 * deck's facts is the deck's own title. It is traced to the simpledoc the rows draw on instead, else the part's own
 * title, and never to a name that is the deck's title. No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, documentSource, sourcesPages } from "../assemble.js";

const DECK = "European heat pump market";

function pageOf(docTitle: string | undefined, partTitle: string) {
  const f = readFacts({
    title: DECK,
    ...(docTitle ? { docTitle } : {}),
    sources: [{ id: "A1", title: partTitle, publisher: "", text: "Sales were 2.6 million units." }],
  });
  const refs = [...f.figures.values()].map((x) => x.key);
  const p = assemblePage(
    { title: "Sales", label: "2024", html: `<p>${refs.map((r) => `{${r}}`).join(", ")}.</p>` },
    { facts: f, palette: paletteOf("classic"), rowTitle: "Sales", sources: ["A1"] }
  );
  return { f, p };
}

describe("a deck never cites itself", () => {
  it("traces an uncited figure to the simpledoc by its own title, not the deck's", () => {
    const { p } = pageOf("Heat pump research notes", "Market size");
    const names = p.sourceList.map((s) => s.name);
    expect(names).toContain("Heat pump research notes");
    expect(names.join(" ")).not.toContain(DECK);
  });

  it("passes over a simpledoc titled as the deck, and names the part instead", () => {
    const { p } = pageOf(DECK, "Market size");
    expect(p.sourceList.map((s) => s.name)).toEqual(["Market size"]);
  });

  it("names no source when every name left is the deck's own title", () => {
    const { f, p } = pageOf(undefined, `${DECK}.`);
    expect(documentSource("A1", f).name).toBe("");
    expect(p.sourceList).toHaveLength(0);
    const body = sourcesPages([p.sourceList], paletteOf("classic"))
      .map((s) => s.body)
      .join("");
    expect(body).not.toContain(DECK);
  });
});
