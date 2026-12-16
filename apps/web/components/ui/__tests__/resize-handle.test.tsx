// @vitest-environment jsdom

/**
 * ResizeHandle — drag math + orientation coverage.
 *
 * 2026-05-15 — the component was extended from horizontal-only
 * ("left" / "right") to also support vertical ("top" / "bottom").
 * These tests pin the contract that:
 *   - horizontal handles compute delta from clientX and emit
 *     widths with the right sign per direction.
 *   - vertical handles compute delta from clientY and emit
 *     heights with the right sign per direction.
 *   - clamping to [minWidth, maxWidth] still applies on both axes.
 *   - aria-orientation reports "vertical" for horizontal handles
 *     (the SEPARATOR LINE is vertical) and "horizontal" for vertical
 *     handles (the line is horizontal). This matches what assistive
 *     tech reads back to the user.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

import { ResizeHandle } from "../resize-handle";

afterEach(() => {
  cleanup();
});

function setup(direction: "left" | "right" | "top" | "bottom", initial = 200) {
  const onResize = vi.fn<(size: number) => void>();
  const onResizeEnd = vi.fn<(size: number) => void>();
  const { container } = render(
    <ResizeHandle
      direction={direction}
      getInitialWidth={() => initial}
      minWidth={50}
      maxWidth={500}
      onResize={onResize}
      onResizeEnd={onResizeEnd}
    />
  );
  const handle = container.querySelector('[role="separator"]') as HTMLElement;
  return { handle, onResize, onResizeEnd };
}

describe("ResizeHandle — horizontal", () => {
  it("direction='right' grows width when dragging right", () => {
    const { handle, onResize } = setup("right", 200);
    fireEvent.pointerDown(handle, { clientX: 100, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 150, clientY: 0, pointerId: 1 });
    // delta +50 → startSize 200 + 50 = 250
    expect(onResize).toHaveBeenLastCalledWith(250);
  });

  it("direction='left' grows width when dragging left", () => {
    const { handle, onResize } = setup("left", 200);
    fireEvent.pointerDown(handle, { clientX: 100, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 60, clientY: 0, pointerId: 1 });
    // delta -40 → startSize 200 - (-40) = 240
    expect(onResize).toHaveBeenLastCalledWith(240);
  });

  it("aria-orientation is 'vertical' for horizontal handles", () => {
    const { handle } = setup("right");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
  });
});

describe("ResizeHandle — vertical", () => {
  it("direction='top' grows height when dragging UP (negative deltaY)", () => {
    const { handle, onResize } = setup("top", 200);
    fireEvent.pointerDown(handle, { clientX: 0, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 0, clientY: 60, pointerId: 1 });
    // deltaY -40 → startSize 200 - (-40) = 240
    expect(onResize).toHaveBeenLastCalledWith(240);
  });

  it("direction='top' shrinks height when dragging DOWN (positive deltaY)", () => {
    const { handle, onResize } = setup("top", 200);
    fireEvent.pointerDown(handle, { clientX: 0, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 0, clientY: 130, pointerId: 1 });
    // deltaY +30 → startSize 200 - 30 = 170
    expect(onResize).toHaveBeenLastCalledWith(170);
  });

  it("direction='bottom' grows height when dragging DOWN", () => {
    const { handle, onResize } = setup("bottom", 200);
    fireEvent.pointerDown(handle, { clientX: 0, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 0, clientY: 145, pointerId: 1 });
    // deltaY +45 → startSize 200 + 45 = 245
    expect(onResize).toHaveBeenLastCalledWith(245);
  });

  it("uses clientY, ignoring clientX, on vertical handles", () => {
    const { handle, onResize } = setup("top", 100);
    fireEvent.pointerDown(handle, { clientX: 100, clientY: 100, pointerId: 1 });
    // Move only horizontally — should be a no-op on a vertical handle.
    fireEvent.pointerMove(handle, { clientX: 999, clientY: 100, pointerId: 1 });
    expect(onResize).toHaveBeenLastCalledWith(100);
  });

  it("clamps the resulting height to [minWidth, maxWidth]", () => {
    const { handle, onResize } = setup("top", 100);
    fireEvent.pointerDown(handle, { clientX: 0, clientY: 100, pointerId: 1 });
    // Drag UP by 200 → would be 300 but clamps at maxWidth=500 (still fine)
    fireEvent.pointerMove(handle, { clientX: 0, clientY: -100, pointerId: 1 });
    expect(onResize).toHaveBeenLastCalledWith(300);
    // Drag UP by 1000 → would be 1100 but clamps at maxWidth=500
    fireEvent.pointerMove(handle, { clientX: 0, clientY: -900, pointerId: 1 });
    expect(onResize).toHaveBeenLastCalledWith(500);
    // Drag DOWN by 100 → would be 0 but clamps at minWidth=50
    fireEvent.pointerMove(handle, { clientX: 0, clientY: 200, pointerId: 1 });
    expect(onResize).toHaveBeenLastCalledWith(50);
  });

  it("aria-orientation is 'horizontal' for vertical handles", () => {
    const { handle } = setup("top");
    expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
  });
});

describe("ResizeHandle — commit semantics", () => {
  it("onResizeEnd fires once on pointerup with the final size", () => {
    const { handle, onResize, onResizeEnd } = setup("top", 100);
    fireEvent.pointerDown(handle, { clientX: 0, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 0, clientY: 80, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 0, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 0, clientY: 60, pointerId: 1 });
    // Intermediate frames hit onResize; only the final lands in onResizeEnd.
    expect(onResize).toHaveBeenCalledTimes(2);
    expect(onResizeEnd).toHaveBeenCalledTimes(1);
    expect(onResizeEnd).toHaveBeenCalledWith(140);
  });

  it("pointermove without a preceding pointerdown is a no-op", () => {
    const { handle, onResize } = setup("top", 100);
    fireEvent.pointerMove(handle, { clientX: 0, clientY: 50, pointerId: 1 });
    expect(onResize).not.toHaveBeenCalled();
  });
});
