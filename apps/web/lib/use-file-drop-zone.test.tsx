// @vitest-environment jsdom

/**
 * Review S-4 — the drop highlight must not stick. A file dragged from the desktop gives the page no `dragend`, a
 * drop outside the window gives nothing, and a child removed mid-drag never gets its `dragleave`. These tests
 * use desktop-style event sequences: enter and dragover only, then silence.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { DRAG_IDLE_MS, useFileDropZone } from "./use-file-drop-zone";

const onFiles = vi.fn();

function Zone() {
  const drop = useFileDropZone({ onFiles });
  const [child, setChild] = useState(true);
  return (
    <div data-testid="zone" {...drop.handlers}>
      {drop.dragging ? <span data-testid="lit" /> : null}
      {child ? (
        <button type="button" data-testid="child" onClick={() => setChild(false)}>
          child
        </button>
      ) : null}
    </div>
  );
}

const desktopDrag = (files: File[] = []) => ({ dataTransfer: { types: ["Files"], files } });
const lit = () => screen.queryByTestId("lit") !== null;

beforeEach(() => {
  vi.useFakeTimers();
  onFiles.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useFileDropZone", () => {
  it("a desktop drag that leaves without any dragleave or dragend clears once the dragovers stop", () => {
    render(<Zone />);
    fireEvent.dragEnter(screen.getByTestId("zone"), desktopDrag());
    fireEvent.dragOver(screen.getByTestId("zone"), desktopDrag());
    expect(lit()).toBe(true);
    act(() => {
      vi.advanceTimersByTime(DRAG_IDLE_MS + 1);
    });
    expect(lit()).toBe(false);
  });

  it("stays lit through a still hover (dragover repeating every ~350 ms)", () => {
    render(<Zone />);
    fireEvent.dragEnter(screen.getByTestId("zone"), desktopDrag());
    for (let i = 0; i < 6; i++) {
      act(() => {
        vi.advanceTimersByTime(350);
      });
      fireEvent.dragOver(screen.getByTestId("zone"), desktopDrag());
      expect(lit()).toBe(true);
    }
  });

  it("a child removed mid-drag (its dragleave never comes) can't leave it stuck", () => {
    render(<Zone />);
    fireEvent.dragEnter(screen.getByTestId("zone"), desktopDrag());
    fireEvent.dragEnter(screen.getByTestId("child"), desktopDrag());
    fireEvent.click(screen.getByTestId("child")); // the child goes; the counter is now 2 with no way down
    fireEvent.dragLeave(screen.getByTestId("zone"), desktopDrag());
    expect(lit()).toBe(true);
    act(() => {
      vi.advanceTimersByTime(DRAG_IDLE_MS + 1);
    });
    expect(lit()).toBe(false);
  });

  it("dragleave back to zero clears at once, without flicker over children", () => {
    render(<Zone />);
    fireEvent.dragEnter(screen.getByTestId("zone"), desktopDrag());
    fireEvent.dragEnter(screen.getByTestId("child"), desktopDrag());
    fireEvent.dragLeave(screen.getByTestId("zone"), desktopDrag());
    expect(lit()).toBe(true);
    fireEvent.dragLeave(screen.getByTestId("child"), desktopDrag());
    expect(lit()).toBe(false);
  });

  it("Escape clears it", () => {
    render(<Zone />);
    fireEvent.dragEnter(screen.getByTestId("zone"), desktopDrag());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(lit()).toBe(false);
  });

  it("the window losing focus clears it", () => {
    render(<Zone />);
    fireEvent.dragEnter(screen.getByTestId("zone"), desktopDrag());
    fireEvent(window, new Event("blur"));
    expect(lit()).toBe(false);
  });

  it("a drop clears it and hands over the files", () => {
    render(<Zone />);
    const file = new File(["x"], "a.pdf");
    fireEvent.dragEnter(screen.getByTestId("zone"), desktopDrag([file]));
    fireEvent.drop(screen.getByTestId("zone"), desktopDrag([file]));
    expect(lit()).toBe(false);
    expect(onFiles).toHaveBeenCalledWith([file]);
  });

  it("a drag with no files (text, a link) is not a file drop", () => {
    render(<Zone />);
    fireEvent.dragEnter(screen.getByTestId("zone"), {
      dataTransfer: { types: ["text/plain"], files: [] },
    });
    expect(lit()).toBe(false);
  });
});
