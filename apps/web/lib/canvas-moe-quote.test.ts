import { describe, expect, it } from "vitest";
import { CANVAS_QUOTE_CHARS, canvasAskPrompt, canvasQuoteText } from "./canvas-moe-quote";

describe("canvas quote card", () => {
  it("keeps a short block as the quote", () => {
    expect(canvasQuoteText("hello world")).toBe("hello world");
  });

  it("cuts a long block to a short quote instead of pasting the whole block", () => {
    const block = "Market size. ".repeat(80);
    const quote = canvasQuoteText(block);
    expect(quote.length).toBeLessThanOrEqual(CANVAS_QUOTE_CHARS);
    expect(quote.endsWith("…")).toBe(true);
    expect(quote).not.toContain("Context from canvas block");
    expect(block.length).toBeGreaterThan(quote.length);
  });

  it("offers a short Summarize or Expand ask", () => {
    expect(canvasAskPrompt("summarize")).toBe("Summarize this.");
    expect(canvasAskPrompt("expand")).toBe("Expand on this.");
  });
});
