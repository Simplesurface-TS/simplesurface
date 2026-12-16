import { describe, expect, it } from "vitest";
import { asksTheAnalyst } from "./asks-the-analyst.js";

/** Moe asking first (14 Oct, live). */
const ASKS = `Before I start researching and building this, two quick things so the slides land right:

1. Who is the audience — internal team, investors, a client, or something else?
2. What decision or question should the deck serve — e.g. sizing the market, evaluating an entry, or just an overview?

And one on scope: is the focus Germany only, or do you want European context (e.g. EU policy, cross-border comparison) as a backdrop?`;

describe("asksTheAnalyst", () => {
  it("Moe's questions before it starts: true", () => {
    expect(asksTheAnalyst(ASKS)).toBe(true);
    expect(asksTheAnalyst("Which year should I use, 2024 or 2025?")).toBe(true);
    expect(asksTheAnalyst("Do you mean **Germany only?**\nOr Europe?")).toBe(true);
  });

  it("a researched answer that closes on a question: false", () => {
    expect(
      asksTheAnalyst(
        "The German pod market was worth €1.3 billion in 2024 [S1.1].\n\nShall I break it down by brand?"
      )
    ).toBe(false);
  });

  it("a calculation tag, or a tag in another form: false", () => {
    expect(asksTheAnalyst("45 + 43 = 88 [C1]")).toBe(false);
    expect(asksTheAnalyst("Sales rose 4% 【S3】. Want more?")).toBe(false);
    expect(asksTheAnalyst("Sales rose 4% (S3.1). Want more?")).toBe(false);
    expect(asksTheAnalyst("Three firms lead [S11–S13]. Which one first?")).toBe(false);
    expect(asksTheAnalyst("From your file [F2.1]: shall I go on?")).toBe(false);
  });

  it("a plain statement, or a ? inside a word or link: false", () => {
    expect(asksTheAnalyst("The market grew in 2024.")).toBe(false);
    expect(asksTheAnalyst("See https://example.com/?q=pods for more.")).toBe(false);
    expect(asksTheAnalyst("")).toBe(false);
  });
});
