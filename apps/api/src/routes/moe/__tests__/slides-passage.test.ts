/**
 * 3.5.12, select a slide (or something on it) and ask: a quote whose place is a slide of a deck reaches Moe naming the
 * deck by its document:// address, the slide by its number as the deck shows it, and the part selected, so "make this a
 * chart" is make_file's edit of that deck naming that slide.
 */
import { describe, expect, it } from "vitest";
import { moeQuotesSchema, type MoeQuotePlace } from "@simplesurface/shared";
import { historyFromMessages, questionWithQuotes, quotesOf } from "../harness-turn.js";

const DECK = "00000000-0000-4000-8000-00000000d0c1";

const slidePlace = (part?: NonNullable<MoeQuotePlace["slide"]>["part"]): MoeQuotePlace => ({
  documentId: DECK,
  kind: "simpleslides",
  name: "UAE market entry",
  paragraphs: [],
  slide: { n: 4, id: "s_8f2c01ab", ...(part ? { part } : {}) },
});

describe("a slide selected in a deck", () => {
  it("names the deck, the slide as the deck shows it, and that “this” means it", () => {
    const q = questionWithQuotes("Make this a chart", [
      { text: "Demand doubled since 2021", place: slidePlace() },
    ]);
    expect(q).toContain(`from="slide 4 of the deck “UAE market entry” (document://${DECK})"`);
    expect(q).toContain("Demand doubled since 2021");
    expect(q).toContain(
      `The analyst selected slide 4 of this deck (1 is the cover). In their message “this”, “it” and “here” mean slide 4 of document://${DECK}; every slide they do not name stays as it is.`
    );
    expect(q.trim().endsWith("Their message: Make this a chart")).toBe(true);
  });

  it("names the part selected: the title, words, a figure by its ref, a chart", () => {
    const of = (part: NonNullable<MoeQuotePlace["slide"]>["part"]) =>
      questionWithQuotes("Shorter", [{ text: "x", place: slidePlace(part) }]);
    expect(of({ kind: "title" })).toContain("mean the title of slide 4 of document://");
    expect(of({ kind: "words" })).toContain("mean these words on slide 4 of document://");
    expect(of({ kind: "figure", ref: "A2:n7" })).toContain(
      "mean the figure A2:n7 on slide 4 of document://"
    );
    expect(of({ kind: "chart", ref: "c1" })).toContain("mean the chart on slide 4 of document://");
  });

  it("keeps the slide's place through the schema, the stored segments and history", () => {
    const place = slidePlace({ kind: "figure", ref: "A2:n7" });
    const parsed = moeQuotesSchema.parse([{ text: "40%", place }]);
    expect(parsed[0]!.place).toEqual(place);
    expect(quotesOf([{ type: "quote", text: "40%", place } as never])).toEqual([
      { text: "40%", place },
    ]);
    const history = historyFromMessages([
      {
        role: "user",
        segments: [
          { type: "quote", text: "40%", place },
          { type: "text", text: "Use the 2024 figure" },
        ],
      },
      { role: "assistant", segments: [{ type: "text", text: "Done." }] },
    ] as never);
    expect(JSON.stringify(history)).toContain("slide 4 of the deck");
  });

  it("refuses a slide place that is not a slide", () => {
    const bad = { ...slidePlace(), slide: { n: 0, id: "s_1" } };
    expect(moeQuotesSchema.safeParse([{ text: "x", place: bad }]).success).toBe(false);
    const part = { ...slidePlace(), slide: { n: 2, id: "s_1", part: { kind: "picture" } } };
    expect(moeQuotesSchema.safeParse([{ text: "x", place: part }]).success).toBe(false);
  });
});
