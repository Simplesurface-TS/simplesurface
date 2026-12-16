// @vitest-environment jsdom

/**
 * Move and resize on a slide (3.5.13, slide-arrange.tsx): "Move and resize" outlines the slide's parts in the layer over
 * its picture; dragging a part saves where it snapped to (PATCH op "place", the shift from where it is drawn), its
 * corner sets its width, the arrow keys nudge it (saved once they pause) without moving to another slide, Put back
 * sends null, and a refusal is said.
 */

import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  SLIDES_CHANGE_LINES_DEFAULT,
  type SimpleSlide,
  type SlideBoxes,
  type SlideRunBox,
} from "@simplesurface/shared";

const api = vi.hoisted(() => ({ op: vi.fn(), boxes: vi.fn() }));
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  apiSlidesOp: api.op,
  apiSlideBoxes: api.boxes,
}));

import { SlideArrange } from "../slide-arrange";

const L = SLIDES_CHANGE_LINES_DEFAULT;
const t = (id: keyof typeof L, vars: Record<string, string | number> = {}) =>
  L[id].replace(/\{\{(\w+)\}\}/g, (m, n: string) => (n in vars ? String(vars[n]) : m));

const font: SlideRunBox["font"] = {
  size: 20,
  lineHeight: 24,
  align: "left",
  color: "rgb(0, 0, 0)",
  bg: null,
  family: "Geist",
  weight: 400,
  italic: false,
  letterSpacing: 0,
  transform: "none",
};
const run = (k: number, title: boolean, word: string, box: SlideRunBox["box"]): SlideRunBox => ({
  k,
  title,
  segs: [word],
  figs: [],
  box,
  lines: [box],
  segLines: [[box]],
  font,
});
const SLIDE: SimpleSlide = {
  id: "s_aaaa",
  html:
    `<section class="ss-slide"><header class="ss-head"><h1 class="ss-title">Costs keep falling</h1></header>` +
    `<main class="ss-body"><p data-part="b1">First block.</p><p data-part="b2">Second block.</p></main></section>`,
  refs: [],
  charts: [],
  env: { title: "Costs keep falling", html: "<p>First block.</p><p>Second block.</p>" },
  row: { title: "Costs", settled: "Costs", sources: [] },
};
const BOXES: SlideBoxes = {
  runs: [
    run(0, true, "Costs keep falling", { x: 64, y: 80, w: 640, h: 48 }),
    run(1, false, "First block.", { x: 64, y: 200, w: 400, h: 24 }),
    run(2, false, "Second block.", { x: 64, y: 400, w: 300, h: 24 }),
  ],
  figs: [],
  charts: [],
};

/** The viewer's own keys (its arrows move between slides): a part's arrow keys never reach them. */
const viewerKeys = vi.fn();

function Harness({ slide = SLIDE }: { slide?: SimpleSlide }) {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [line, setLine] = useState<string | null>(null);
  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div onKeyDown={viewerKeys}>
      <div ref={setLayer} data-testid="layer" style={{ position: "relative" }} />
      <span data-testid="line">{line ?? ""}</span>
      <SlideArrange
        documentId="d1"
        slide={slide}
        layer={layer}
        width={1280}
        version={() => 7}
        t={t}
        onSaved={vi.fn()}
        onLine={setLine}
        refusalText={() => ({ text: "refused" })}
      />
    </div>
  );
}

async function arrange(slide?: SimpleSlide) {
  api.boxes.mockResolvedValue({ slide: "s_aaaa", boxes: BOXES });
  render(<Harness {...(slide ? { slide } : {})} />);
  fireEvent.click(screen.getByTestId("simpleslides-arrange-toggle"));
  await waitFor(() => expect(screen.getAllByTestId("simpleslides-arrange-part")).toHaveLength(3));
  return (key: string) =>
    screen.getAllByTestId("simpleslides-arrange-part").find((p) => p.dataset.part === key)!;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("SlideArrange", () => {
  it("outlines the parts only while arranging, over the slide's layer", async () => {
    const part = await arrange();
    expect(screen.getByTestId("layer").contains(part("b1"))).toBe(true);
    expect(part("b1").style.left).toBe("64px");
    expect(part("b1").getAttribute("aria-label")).toBe("Move or resize: block 1");
    fireEvent.click(screen.getByTestId("simpleslides-arrange-toggle"));
    expect(screen.queryByTestId("simpleslides-arrange-layer")).toBeNull();
  });

  it("a drag saves the part where it snapped: its shift, at the version read", async () => {
    api.op.mockResolvedValue({ version: 8, n: 3, line: "Slide 2: a part moved." });
    const part = await arrange();
    const b1 = part("b1");
    fireEvent.pointerDown(b1, { button: 0, clientX: 100, clientY: 210, pointerId: 1 });
    // Dragged to x 216, y 242: its left edge 2px off the other block's centre (214) snaps there, and a guide is drawn;
    // no guide near its top, middle or bottom, so its top comes to the grid (240).
    fireEvent.pointerMove(b1, { clientX: 252, clientY: 252, pointerId: 1 });
    expect(screen.getAllByTestId("simpleslides-arrange-guide")).toHaveLength(1);
    expect(b1.style.left).toBe("214px");
    fireEvent.pointerUp(b1, { clientX: 252, clientY: 252, pointerId: 1 });
    await waitFor(() => expect(api.op).toHaveBeenCalledTimes(1));
    expect(api.op).toHaveBeenCalledWith("d1", {
      op: "place",
      slide: "s_aaaa",
      part: "b1",
      place: { dx: 150, dy: 40 },
      version: 7,
    });
    await waitFor(() =>
      expect(screen.getByTestId("line").textContent).toBe("Slide 2: a part moved.")
    );
  });

  it("the corner sets the part's width; Alt takes no snap", async () => {
    api.op.mockResolvedValue({ version: 8, n: 3, line: "Slide 2: a part resized." });
    const part = await arrange();
    fireEvent.pointerDown(part("b2"), { button: 0, clientX: 100, clientY: 410, pointerId: 1 });
    fireEvent.pointerUp(part("b2"), { clientX: 100, clientY: 410, pointerId: 1 });
    const handle = screen.getByTestId("simpleslides-arrange-resize");
    fireEvent.pointerDown(handle, { button: 0, clientX: 364, clientY: 424, pointerId: 2 });
    fireEvent.pointerMove(handle, { clientX: 415, clientY: 424, pointerId: 2, altKey: true });
    fireEvent.pointerUp(handle, { clientX: 415, clientY: 424, pointerId: 2 });
    await waitFor(() => expect(api.op).toHaveBeenCalledTimes(1));
    expect(api.op.mock.calls[0]![1]).toMatchObject({ part: "b2", place: { dx: 0, dy: 0, w: 351 } });
  });

  it("arrow keys nudge the part and save once they pause; they never move to another slide", async () => {
    api.op.mockResolvedValue({ version: 8, n: 3, line: "Slide 2: a part moved." });
    const part = await arrange();
    const t1 = part("t");
    vi.useFakeTimers();
    fireEvent.keyDown(t1, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(t1, { key: "ArrowRight" });
    expect(api.op).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    vi.useRealTimers();
    await waitFor(() => expect(api.op).toHaveBeenCalledTimes(1));
    expect(api.op.mock.calls[0]![1]).toMatchObject({ part: "t", place: { dx: 1, dy: 8 } });
    // The viewer around it never saw the keys (its arrows move between slides).
    expect(viewerKeys).not.toHaveBeenCalled();
  });

  it("Put back sends no placement; a refusal is said", async () => {
    api.op.mockRejectedValue(new Error("409"));
    const part = await arrange({
      ...SLIDE,
      place: { sig: "p,p", parts: { b1: { dx: 8, dy: 0 } } },
    });
    fireEvent.pointerDown(part("b1"), { button: 0, clientX: 80, clientY: 210, pointerId: 1 });
    fireEvent.pointerUp(part("b1"), { clientX: 80, clientY: 210, pointerId: 1 });
    expect(api.op).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("simpleslides-arrange-reset"));
    await waitFor(() => expect(api.op).toHaveBeenCalledTimes(1));
    expect(api.op.mock.calls[0]![1]).toMatchObject({ part: "b1", place: null });
    await waitFor(() => expect(screen.getByTestId("line").textContent).toBe("refused"));
  });
});
