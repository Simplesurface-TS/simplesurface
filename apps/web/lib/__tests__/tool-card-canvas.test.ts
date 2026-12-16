/**
 * PR-B2 unit tests — promoting a chat tool-result to the canvas.
 *
 * The canvas store is mocked so we assert the block we'd append (shape,
 * content, collision-avoided position) without a real store.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../canvas-store", () => ({ useCanvasStore: { getState: vi.fn() } }));

import { useCanvasStore } from "../canvas-store";
import { buildToolCanvasHtml, sendToolOutputToCanvas } from "../tool-card-canvas";

const mockGetState = vi.mocked(useCanvasStore.getState);

describe("buildToolCanvasHtml", () => {
  it("renders a bold title line + a paragraph per blank-line-separated block", () => {
    const html = buildToolCanvasHtml("Weather API", "Para one\n\nPara two");
    expect(html).toContain("<p><strong>Weather API</strong></p>");
    expect(html).toContain("<p>Para one</p>");
    expect(html).toContain("<p>Para two</p>");
  });

  it("escapes HTML in both title and body (no raw tags survive)", () => {
    const html = buildToolCanvasHtml("<script>", "a & b <c>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("a &amp; b &lt;c&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<c>");
  });

  it("converts single newlines within a paragraph to <br>", () => {
    expect(buildToolCanvasHtml("", "line1\nline2")).toContain("line1<br>line2");
  });

  it("falls back to an empty paragraph when the body is blank", () => {
    expect(buildToolCanvasHtml("", "   ")).toContain("<p></p>");
  });
});

describe("sendToolOutputToCanvas", () => {
  const addBlock = vi.fn();

  beforeEach(() => {
    addBlock.mockReset();
    mockGetState.mockReturnValue({ blocks: [], addBlock } as never);
  });

  it("appends a text block carrying the output and returns its id", () => {
    const id = sendToolOutputToCanvas("Weather API", "Sunny, 22C");
    expect(typeof id).toBe("string");
    expect(id.length).toBeGreaterThan(0);
    expect(addBlock).toHaveBeenCalledTimes(1);
    const block = addBlock.mock.calls[0][0];
    expect(block.id).toBe(id);
    expect(block.type).toBe("text");
    expect(block.data.type).toBe("text");
    expect(block.data.content).toContain("Sunny, 22C");
    expect(block.data.content).toContain("<strong>Weather API</strong>");
    expect(typeof block.x).toBe("number");
    expect(typeof block.y).toBe("number");
    expect(block.width).toBeGreaterThan(0);
  });

  it("offsets the spawn position to avoid an existing block at the origin", () => {
    mockGetState.mockReturnValue({
      blocks: [{ x: 200, y: 200, width: 380, height: 220 }],
      addBlock,
    } as never);
    sendToolOutputToCanvas("X", "y");
    const block = addBlock.mock.calls[0][0];
    // The default slot (200,200) collides, so it must have stepped away.
    expect(block.x).toBeGreaterThan(200);
    expect(block.y).toBeGreaterThan(200);
  });
});
