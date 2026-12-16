/**
 * fix-walk-1205 (defect 3, citation smearing): a figure cites the source(s) it comes from, never every mark of its
 * sentence. The 5 Dec staging walk printed "13,14,15,16" on each figure of a sentence that cited each figure on its own.
 * The figure reader (slide-maker/facts.ts citesNear) gave every figure all of its sentence's marks; it now gives a figure
 * the first marks after it in its sentence, and the sentence's only when none follows it. The deck-wide numbers (W1-D)
 * hold: every superscript is a foot entry on its slide, and every foot entry is cited there.
 */
import { describe, expect, it } from "vitest";
import { readFacts } from "../../slide-maker/facts.js";
import { sampleDecks } from "../bench/sample-decks.js";
import { rebuildDeck } from "../deck.js";

const facts = (text: string) =>
  readFacts({
    title: "Test",
    sources: [{ id: "S1", title: "Answer", text, publisher: "" }],
    citations: [1, 2, 3, 4, 5].map((n) => ({ n, title: `Source ${n}` })),
  });
const citesOf = (text: string, written: string) =>
  [...facts(text).figures.values()].find((f) => f.written.startsWith(written))!.cites;

describe("each figure cites its own source", () => {
  it("two figures of one sentence, each with its mark, cite one each", () => {
    const t =
      "The industry's turnover was EUR 41 billion in 2020 [2], and it supports 170,000 direct jobs [3].";
    expect(citesOf(t, "EUR 41")).toEqual([2]);
    expect(citesOf(t, "170,000")).toEqual([3]);
  });

  it("marks side by side are one group; a figure before them cites the group", () => {
    const t = "Option A costs GBP 12 million [1][2], and option B costs GBP 30 million [3], [4].";
    expect(citesOf(t, "GBP 12")).toEqual([1, 2]);
    expect(citesOf(t, "GBP 30")).toEqual([3, 4]);
    expect(citesOf("A grew 12% and B grew 30% [1, 2].", "12")).toEqual([1, 2]);
  });

  it("with another figure or a clause break before the next mark, a figure keeps every mark of its sentence", () => {
    const t = "Per IEA [1], solar hit 890 GW, while BNEF [2] puts wind at 1,000 GW [2].";
    expect(citesOf(t, "890")).toEqual([1, 2]);
    // The sentence opens on its source ("Per IEA [1], …"): that mark stays with every figure of it (review-1392).
    expect(citesOf(t, "1,000")).toEqual([1, 2]);
    const u = "Germany holds 45% [1], France 30% and Italy 25% [2].";
    expect(citesOf(u, "45")).toEqual([1]);
    expect(citesOf(u, "30")).toEqual([1, 2]);
    expect(citesOf(u, "25")).toEqual([2]);
  });

  it("marks joined by a short conjunction, with no figure between, are one group (review-1392)", () => {
    expect(
      citesOf("Solar reached 890 GW in 2024 according to IEA [1] and BNEF [2].", "890")
    ).toEqual([1, 2]);
    expect(citesOf("Solar reached 890 GW [1] and [2].", "890")).toEqual([1, 2]);
    // A figure between, or more than a short name, ends the group.
    const u = "Solar reached 890 GW [1] and wind 1,000 GW [2] in 2024.";
    expect(citesOf(u, "890")).toEqual([1]);
    expect(citesOf(u, "1,000")).toEqual([2]);
    expect(
      citesOf("Solar reached 890 GW [1], as BNEF also finds in its own survey [2].", "890")
    ).toEqual([1]);
  });

  it("a sentence-opening attribution stays with every figure of the sentence, with the marks after it (review-1392)", () => {
    const t = "According to [4], the share reached 18% and costs rose 5% [5].";
    expect(citesOf(t, "5%")).toEqual([4, 5]);
    expect(citesOf(t, "18")).toEqual([4, 5]);
    // A mark that follows a figure (a source's title with a year) opens nothing: the figure's own mark is its source.
    expect(citesOf("IEA World Energy Outlook 2024 [1] puts solar at 890 GW [2].", "890")).toEqual([
      2,
    ]);
  });

  it("in a table, each figure of a cell takes the marks after it, as in a sentence (review-1392)", () => {
    const t =
      "| Option | Cost |\n|---|---|\n| A | GBP 12 million [1] to GBP 15 million [2] |\n| B | 12% [3] and 15% [4] |";
    expect(citesOf(t, "GBP 12")).toEqual([1]);
    expect(citesOf(t, "GBP 15")).toEqual([2]);
    expect(citesOf(t, "12%")).toEqual([3]);
    expect(citesOf(t, "15%")).toEqual([4]);
  });

  it("a figure no mark follows in its sentence keeps the sentence's marks; a sentence with none, its paragraph's", () => {
    expect(citesOf("According to [4], the share reached 18% in 2024.", "18")).toEqual([4]);
    expect(citesOf("The share reached 18% in 2024. The target is met [1].", "18")).toEqual([1]);
  });

  it("the heat-pumps sample deck's tiles each print their own number, and the marks agree deck-wide", () => {
    const s = sampleDecks().find((d) => d.name === "heat-pumps")!;
    const re = rebuildDeck(s.deck, s.kit);
    expect(re.sourceFaults).toEqual([]);
    const page = re.deck.slides.find((x) => x.html.includes("Direct employment"))!;
    const sups = [...page.html.matchAll(/<sup class="ss-cite">([^<]*)<\/sup>/g)].map((m) => m[1]);
    // Turnover cites [2] and jobs cite [3]: each tile prints one number, never both.
    expect(sups.every((x) => !x!.includes(","))).toBe(true);
    expect(new Set(sups).size).toBeGreaterThan(1);
  });
});
