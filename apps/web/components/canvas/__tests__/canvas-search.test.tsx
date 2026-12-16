// @vitest-environment jsdom

/**
 * Search blocks (register 8): finds titles and every kind of block, and selects the match it moves to.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CanvasBlock } from "@simplesurface/shared";
import { CanvasSearch, getBlockText } from "../canvas-search";
import { useCanvasStore } from "@/lib/canvas-store";

function block(id: string, type: string, data: Record<string, unknown>): CanvasBlock {
  return {
    id,
    type,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    data: { type, ...data },
  } as unknown as CanvasBlock;
}

const blocks = [
  block("t1", "text", { content: "<p>Market overview</p>" }),
  block("c1", "chart", {
    kind: "line",
    title: "Inflation, India",
    series: [{ name: "CPI annual", values: [] }],
  }),
  block("i1", "image", { alt: "Charging station map" }),
  block("k1", "code", { content: "const total = 1", language: "ts" }),
];

beforeEach(() => {
  useCanvasStore.setState({ blocks, pendingFocusBlockId: null });
});
afterEach(() => cleanup());

describe("getBlockText", () => {
  it("reads titles, series names, picture alt and code", () => {
    expect(getBlockText(blocks[1]!)).toContain("Inflation, India");
    expect(getBlockText(blocks[1]!)).toContain("CPI annual");
    expect(getBlockText(blocks[2]!)).toContain("Charging station map");
    expect(getBlockText(blocks[3]!)).toContain("const total");
  });
});

describe("<CanvasSearch>", () => {
  it("finds a chart by its title and selects it", () => {
    render(<CanvasSearch open onClose={() => {}} />);
    const input = screen.getByPlaceholderText("Search blocks...");
    fireEvent.change(input, { target: { value: "inflation" } });
    expect(screen.getByText("1/1")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useCanvasStore.getState().pendingFocusBlockId).toBe("c1");
  });

  it("finds a picture by its alt text", () => {
    render(<CanvasSearch open onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText("Search blocks..."), {
      target: { value: "station" },
    });
    expect(screen.getByText("1/1")).toBeTruthy();
  });
});
