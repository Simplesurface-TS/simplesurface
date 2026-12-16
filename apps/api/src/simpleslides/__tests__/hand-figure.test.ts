/**
 * 3.5.13: a figure on a slide changed by hand only by picking another sourced figure (hand-figure.ts), on the first real
 * deck's pages (fixtures/battery-2026-11-15.ts). Code only, no model call.
 *   - The choices are the deck's facts from the slide's own sources, the same kind first; never another source's.
 *   - A pick swaps that one figure's token in the slide's written form; the deck drawn again shows the new figure with
 *     its own source on the slide's foot and on the Sources slide, and passes the checks it passed.
 *   - A figure from another source, one the facts don't hold, a worked-out figure, the same figure, a place the slide
 *     doesn't have, and the Sources slide are refused, the deck unchanged.
 */
import { describe, expect, it } from "vitest";
import { simpleDeckPages, type SimpleDeck } from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import { sourceNamesOf } from "../assemble.js";
import { rebuildDeck } from "../deck.js";
import { applyFigure, figureChoices, MAX_FIGURE_CHOICES } from "../hand-figure.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

/** The battery deck ending on a Sources slide, drawn. */
function drawnDeck(): SimpleDeck {
  const w = batteryWritten();
  return rebuildDeck(
    {
      ...w,
      slides: [...w.slides, { id: "s_sources0", html: "", refs: [], charts: [], end: "sources" }],
    },
    KIT
  ).deck;
}

/** Slide s_00000012: pack and system costs, drawn from S4 and S5. */
const COSTS = "s_00000012";
const facts = () => readFacts(KIT.input, KIT.look);
const figsOn = (html: string) => [...html.matchAll(/data-fig="([^"]*)"/g)].map((m) => m[1]);

describe("pick another sourced figure (3.5.13)", () => {
  it("lists the facts of the slide's own sources only, the same kind first, never a heading's", () => {
    const deck = drawnDeck();
    const slide = deck.slides.find((s) => s.id === COSTS)!;
    expect(slide.row!.sources).toEqual(["S4", "S5"]);
    const choices = figureChoices(deck, KIT, COSTS, "S4:n1")!;
    expect(choices.length).toBeGreaterThan(0);
    expect(choices.length).toBeLessThanOrEqual(MAX_FIGURE_CHOICES);
    expect(choices.map((c) => c.ref)).not.toContain("S4:n1");
    for (const c of choices) {
      expect(["S4", "S5"]).toContain(c.ref.split(":")[0]);
      expect(c.source).toBeTruthy();
      expect(c.written).toBeTruthy();
    }
    // Same kind first: once a choice of another kind is listed, no same-kind one follows.
    const firstOther = choices.findIndex((c) => !c.same);
    if (firstOther >= 0) expect(choices.slice(firstOther).some((c) => c.same)).toBe(false);
    // USD 52 is a cost in the same unit as USD 150: offered, and of the same kind.
    expect(choices.find((c) => c.written === "USD 52")?.same).toBe(true);
    // A slide that takes no figure (the Sources slide) lists none.
    expect(figureChoices(deck, KIT, "s_sources0", "S4:n1")).toBeNull();
  });

  it("swaps that one figure: the slide shows the new figure, its source on the foot and the Sources slide", () => {
    const deck = drawnDeck();
    const before = deck.slides.find((s) => s.id === COSTS)!;
    expect(figsOn(before.html)).toEqual(["S4:n1", "S4:n2", "S5:n2", "S5:n1"]);
    const picked = applyFigure(deck, KIT, { slide: COSTS, from: "S4:n2", nth: 0, to: "S5:n2" });
    if ("refused" in picked) throw new Error(picked.refused);
    expect(picked.fig).toBe("USD 70");
    expect(picked.source).toBe(sourceNamesOf(["S5:n2"], facts())[0]);

    const env = picked.deck.slides.find((s) => s.id === COSTS)!.env!;
    expect(env.html).toContain("{S5:n2}");
    // Only that token changed: the written form is the one before with it swapped.
    const was = before.env!;
    expect(env.title).toBe(was.title);
    expect(env.html).toBe(was.html.replace("{S4:n2}", "{S5:n2}"));
    // Every other slide's written form is as it was.
    for (const s of simpleDeckPages(deck).filter((p) => p.id !== COSTS))
      expect(picked.deck.slides.find((x) => x.id === s.id)!.env).toEqual(s.env);

    const drawn = rebuildDeck(picked.deck, KIT);
    const page = drawn.deck.slides.find((s) => s.id === COSTS)!;
    expect(figsOn(page.html)).toEqual(["S4:n1", "S5:n2", "S5:n2", "S5:n1"]);
    expect(page.html).toContain('data-src="S5"');
    expect(page.by).toBe("hand");
    // No check it passed fails now.
    const hard = (r: ReturnType<typeof rebuildDeck>, id: string) =>
      r.checked.get(id)!.failures.filter((f) => !f.soft).length;
    expect(hard(drawn, COSTS)).toBeLessThanOrEqual(hard(rebuildDeck(deck, KIT), COSTS));
    // The slide's foot and the Sources slide name the new figure's source.
    const name = picked.source;
    expect(drawn.pages.get(COSTS)!.sourceList.map((s) => s.name)).toContain(name);
    const sources = drawn.deck.slides.find((s) => s.end === "sources")!;
    expect(sources.html).toContain(name.slice(0, 30).replace(/&/g, "&amp;"));
  });

  it("the second place of a figure shown twice is swapped, not the first", () => {
    const deck = drawnDeck();
    const SIZE = "s_00000010";
    expect(figsOn(deck.slides.find((s) => s.id === SIZE)!.html)).toEqual([
      "S2:n1",
      "S2:n2",
      "S2:n3",
      "S2:n2",
      "S2:n3",
    ]);
    const picked = applyFigure(deck, KIT, { slide: SIZE, from: "S2:n2", nth: 1, to: "S2:n3" });
    if ("refused" in picked) throw new Error(picked.refused);
    const page = rebuildDeck(picked.deck, KIT).deck.slides.find((s) => s.id === SIZE)!;
    expect(figsOn(page.html)).toEqual(["S2:n1", "S2:n2", "S2:n3", "S2:n3", "S2:n3"]);
  });

  it("refuses what would bring in a number without the slide's source, and changes nothing", () => {
    const deck = drawnDeck();
    const json = JSON.stringify(deck);
    const refused = (input: { slide: string; from: string; nth: number; to: string }) => {
      const r = applyFigure(deck, KIT, input);
      return "refused" in r ? r.refused : null;
    };
    // Another slide's source (S2 is not one of this slide's), a ref the facts don't hold.
    expect(refused({ slide: COSTS, from: "S4:n1", nth: 0, to: "S2:n1" })).toBe("figure_unsourced");
    expect(refused({ slide: COSTS, from: "S4:n1", nth: 0, to: "S4:n999" })).toBe(
      "figure_unsourced"
    );
    expect(refused({ slide: COSTS, from: "S4:n1", nth: 0, to: "40%" })).toBe("figure_unsourced");
    // A worked-out figure is Moe's; the same figure; a place the slide doesn't have.
    expect(refused({ slide: COSTS, from: "cagr S4:n1 S4:n2", nth: 0, to: "S5:n1" })).toBe(
      "figure_worked"
    );
    expect(refused({ slide: COSTS, from: "S4:n1", nth: 0, to: "S4:n1" })).toBe("figure_same");
    expect(refused({ slide: COSTS, from: "S4:n1", nth: 3, to: "S4:n2" })).toBe("figure_gone");
    // The Sources slide, a slide not in the deck.
    expect(refused({ slide: "s_sources0", from: "S4:n1", nth: 0, to: "S4:n2" })).toBe(
      "sources_slide"
    );
    expect(refused({ slide: "s_gone0000", from: "S4:n1", nth: 0, to: "S4:n2" })).toBe("not_found");
    expect(JSON.stringify(deck)).toBe(json);
  });
});
