// @vitest-environment jsdom

/**
 * C3 — a question asked from the canvas is saved with the blocks it was about; the thread says so above it. Who asked
 * is stored for a shared board and never shown.
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { CanvasAskLine, canvasAskWords, splitCanvasAskSegments } from "../canvas-ask-line";

describe("the canvas ask in the thread", () => {
  it("takes the canvas_ask segment out of a saved question, leaving its text", () => {
    const { rest, canvasAsk } = splitCanvasAskSegments([
      {
        type: "canvas_ask",
        blocks: [
          { id: "a", ref: "B1", title: "Pricing" },
          { id: "c", ref: "B3", title: "Hiring" },
        ],
        askedBy: "user-7",
      },
      { type: "text", text: "compare these" },
    ]);
    expect(rest).toEqual([{ type: "text", text: "compare these" }]);
    expect(canvasAsk).toEqual({
      blocks: [
        { id: "a", title: "Pricing" },
        { id: "c", title: "Hiring" },
      ],
    });
  });

  it("names the blocks by title and counts the untitled ones", () => {
    const words = (titles: string[]) =>
      canvasAskWords({ blocks: titles.map((title, i) => ({ id: String(i), title })) });
    expect(words(["Pricing"])).toBe("Asked on the canvas about “Pricing”");
    expect(words(["Pricing", "Risks", "Hiring"])).toBe(
      "Asked on the canvas about “Pricing”, “Risks” and “Hiring”"
    );
    expect(words(["Pricing", ""])).toBe("Asked on the canvas about “Pricing” and 1 more block");
    expect(words(["", ""])).toBe("Asked on the canvas about 2 blocks");
  });

  it("shows the line and not who asked", () => {
    render(
      <CanvasAskLine ask={{ blocks: [{ id: "a", title: "Pricing" }] }} testId="canvas-ask-line" />
    );
    expect(screen.getByTestId("canvas-ask-line").textContent).toBe(
      "Asked on the canvas about “Pricing”"
    );
  });
});
