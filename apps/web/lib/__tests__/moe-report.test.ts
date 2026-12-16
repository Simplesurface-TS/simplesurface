import { describe, expect, it } from "vitest";
import { reportTitle } from "../moe-report";

// Release #73 — "Create simple.doc" under answers is gone, and with it the answer-to-simple.doc writer
// (reportMarkdown / createReport). The name an answer goes by stays: "Put on canvas" uses it.
describe("reportTitle", () => {
  const text = (t: string) => ({ type: "text" as const, text: t });

  it("uses the question as the report's name when the answer has no heading", () => {
    expect(reportTitle("  How big is the Indian pet food market?  ")).toBe(
      "How big is the Indian pet food market?"
    );
    expect(reportTitle("How big is it?", [text("About 4 billion dollars.")])).toBe(
      "How big is it?"
    );
  });

  it("is named after the answer's first heading when it has one", () => {
    const answer = [
      text(
        "# Sourcing Market Intelligence Report for Inference - 2027-2031\n\nIntro.\n\n## Scope\n"
      ),
    ];
    expect(
      reportTitle(
        "Sourcing intelligence report. Needs to be 70-100 slides in the style of a consulting deck",
        answer
      )
    ).toBe("Sourcing Market Intelligence Report for Inference - 2027-2031");
  });

  it("finds the heading past leading prose and strips its markdown, but ignores code fences", () => {
    const answer = [
      text(
        "Here you go.\n\n```\n# not a heading\n```\n\n## **Pet food** [market](https://x.y) ##\n"
      ),
    ];
    expect(reportTitle("q", answer)).toBe("Pet food market");
  });

  it("never stores an ellipsis or a run of dots, however long or dotted the question", () => {
    const long = `How big is the Indian pet food market ${"and its neighbours ".repeat(12)}?`;
    const dotted =
      "Sourcing intelligence report. Needs to be 70-100 slides in... the style of a consulting deck and a lot more words to make it long enough to cut somewhere";
    const longHeading = [
      text(`# ${"Market intelligence ".repeat(12)}
`),
    ];
    for (const title of [
      reportTitle(long),
      reportTitle(dotted),
      reportTitle("x", longHeading),
      reportTitle("A question that ends in an ellipsis..."),
    ]) {
      expect(title).not.toMatch(/…|\.\./);
      expect(title).not.toContain("  ");
      expect(title.length).toBeLessThanOrEqual(120);
      expect(title.trim()).toBe(title);
    }
  });

  it("takes the first sentence of a multi-sentence question", () => {
    expect(
      reportTitle("Sourcing intelligence report. Needs to be 70-100 slides in a consulting style.")
    ).toBe("Sourcing intelligence report");
  });

  it("names an empty question something", () => {
    expect(reportTitle("   ")).toBe("Report");
  });
});
