import { describe, expect, it } from "vitest";
import { answerTitle, answerTitles, insertPhrase } from "../mention-targets";
import { partsOf } from "../simpledoc/open-parts";

describe("answer titles", () => {
  it("uses the first heading, else the first line cut to 60 characters", () => {
    expect(answerTitle("Intro line\n\n## Market size and growth\nText")).toBe(
      "Market size and growth"
    );
    expect(answerTitle("The market grew 14% last year.\nMore")).toBe(
      "The market grew 14% last year."
    );
    const long = answerTitle("x".repeat(100));
    expect(long.length).toBe(60);
    expect(long.endsWith("…")).toBe(true);
  });

  it("lists finished answers newest first, without errors, cards or the one still streaming", () => {
    const messages = [
      { role: "user", content: "q" },
      { role: "assistant", content: "First answer" },
      { role: "assistant", content: "", updateCard: {} },
      { role: "assistant", content: "Broken", isError: true },
      { role: "assistant", content: "Second answer" },
    ];
    expect(answerTitles(messages, false)).toEqual(["Second answer", "First answer"]);
    expect(answerTitles(messages, true)).toEqual(["First answer"]);
  });
});

describe("insertPhrase", () => {
  it("puts the phrase at the caret, spaced from its neighbours", () => {
    expect(insertPhrase("Use  now", { start: 4, end: 4 }, 'the answer "A"')).toEqual({
      text: 'Use the answer "A" now',
      caret: 4 + 'the answer "A"'.length,
    });
    expect(insertPhrase("See", null, "X").text).toBe("See X ");
  });
});

describe("simpledoc parts", () => {
  it("reads the top-level headings, once each", () => {
    const doc = {
      content: [
        { type: "heading", content: [{ type: "text", text: "Pricing" }] },
        { type: "paragraph", content: [{ type: "text", text: "body" }] },
        { type: "heading", content: [{ type: "text", text: "Pricing" }] },
        { type: "heading", content: [] },
        { type: "heading", content: [{ type: "text", text: "Risks" }] },
      ],
    };
    expect(partsOf(doc)).toEqual(["Pricing", "Risks"]);
  });
});
