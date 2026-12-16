// @vitest-environment jsdom

/**
 * S4 (C) — how wide a right-hand companion pane may be.
 *
 * The companions (the Source reader and simple.data) are flex columns
 * in the workspace row now, so the browser holds the seam and there is
 * no gutter to keep in step. What is left to compute is the resize
 * ceiling — the point past which the canvas or document would drop
 * under its 480px floor — and the narrow-window fallback, where the
 * pane goes back to being a fixed drawer over the surface.
 *
 * Both panes read these numbers from `computeCompanionPaneLayout`, so
 * the tests below are the contract for both.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import {
  DATA_PANE_SPEC,
  MIN_WORK_SURFACE_PX,
  SOURCE_PANE_SPEC,
  collapsingSidebarSeatsCompanion,
  computeCompanionPaneLayout,
} from "./companion-pane-layout";
import { useCompanionPaneLayout } from "./use-companion-pane-layout";
import { useWorkspaceStore } from "./workspace-store";

/** A roomy desktop row: 1440 viewport, collapsed rail, Moe open. */
const WIDE = {
  spec: SOURCE_PANE_SPEC,
  showing: true,
  requestedWidth: null as number | null,
  viewportWidth: 1440,
  sidebarWidth: 48,
  moePanelOpen: true,
  moeRequestedWidth: 380 as number | null,
};

describe("computeCompanionPaneLayout — the clamp", () => {
  it("seats the reader as a column in the row at its saved width", () => {
    const layout = computeCompanionPaneLayout({ ...WIDE, requestedWidth: 480 });

    expect(layout.mode).toBe("beside");
    expect(layout.paneWidth).toBe(480);
  });

  it("uses the 360 default when the analyst has never resized it", () => {
    const layout = computeCompanionPaneLayout(WIDE);
    expect(layout.paneWidth).toBe(SOURCE_PANE_SPEC.defaultWidth);
  });

  it("clamps a too-wide saved width so the work surface keeps 480px", () => {
    // Slot = 1440 − 48 − 380 = 1012; the surface floor leaves 532.
    // 583 is the width measured on the machine that reported the
    // covering defect — at this row it is already 51px too wide.
    const layout = computeCompanionPaneLayout({ ...WIDE, requestedWidth: 583 });

    expect(layout.paneWidth).toBe(1012 - MIN_WORK_SURFACE_PX);
    expect(layout.maxWidth).toBe(1012 - MIN_WORK_SURFACE_PX);
    expect(layout.paneWidth).toBeLessThanOrEqual(layout.maxWidth);
  });

  it("never goes below the pane's own readable floor", () => {
    const layout = computeCompanionPaneLayout({ ...WIDE, requestedWidth: 100 });
    expect(layout.paneWidth).toBe(SOURCE_PANE_SPEC.minWidth);
    expect(layout.minWidth).toBe(SOURCE_PANE_SPEC.minWidth);
  });

  it("gives the companion more room once Moe closes", () => {
    const withMoe = computeCompanionPaneLayout({ ...WIDE, requestedWidth: 2000 });
    const withoutMoe = computeCompanionPaneLayout({
      ...WIDE,
      moePanelOpen: false,
      requestedWidth: 2000,
    });

    expect(withoutMoe.maxWidth - withMoe.maxWidth).toBe(380);
  });

  it("falls back to a covering drawer on a window too narrow to seat both", () => {
    // 1100 − 256 − 380 = 464 of slot; a 480px surface plus a 320px
    // reader needs 800. Two slivers would be worse than one readable
    // pane over another.
    const layout = computeCompanionPaneLayout({
      ...WIDE,
      viewportWidth: 1100,
      sidebarWidth: 256,
      requestedWidth: 583,
    });

    expect(layout.mode).toBe("overlay");
  });

  it("falls back to a covering drawer in full-screen editor", () => {
    // Full-screen is doc-only by design; a column beside it would
    // contradict the mode.
    const layout = computeCompanionPaneLayout({ ...WIDE, fullScreenEditor: true });
    expect(layout.mode).toBe("overlay");
  });

  it("reports hidden when the companion isn't showing", () => {
    const layout = computeCompanionPaneLayout({ ...WIDE, showing: false });
    expect(layout.mode).toBe("hidden");
  });

  it("treats a pre-measurement (zero) viewport as the covering fallback", () => {
    // First client frame, before the resize effect has measured.
    const layout = computeCompanionPaneLayout({ ...WIDE, viewportWidth: 0 });
    expect(layout.mode).toBe("overlay");
  });
});

/**
 * simple.data is the second companion. Same seat, same clamp, its own
 * floors — and, since the S4 (C) rework, exactly the same rule as the
 * reader: both sit beside the work surface, neither replaces it.
 */
const WIDE_DATA = { ...WIDE, spec: DATA_PANE_SPEC };

describe("computeCompanionPaneLayout — simple.data", () => {
  it("seats beside the work surface at its own 520 default", () => {
    const layout = computeCompanionPaneLayout(WIDE_DATA);

    expect(layout.mode).toBe("beside");
    expect(layout.paneWidth).toBe(DATA_PANE_SPEC.defaultWidth);
  });

  it("clamps a too-wide saved width so the work surface keeps 480px", () => {
    const layout = computeCompanionPaneLayout({ ...WIDE_DATA, requestedWidth: 900 });
    expect(layout.paneWidth).toBe(1012 - MIN_WORK_SURFACE_PX);
  });

  it("holds its own 400px floor, wider than the reader's 320", () => {
    const layout = computeCompanionPaneLayout({ ...WIDE_DATA, requestedWidth: 100 });
    expect(layout.paneWidth).toBe(DATA_PANE_SPEC.minWidth);
    expect(DATA_PANE_SPEC.minWidth).toBeGreaterThan(SOURCE_PANE_SPEC.minWidth);
  });

  it("falls back to covering on a window too narrow to seat both", () => {
    // 1100 − 48 − 388 = 664 of slot; 664 − 480 = 184, short of its 400.
    const layout = computeCompanionPaneLayout({
      ...WIDE_DATA,
      viewportWidth: 1100,
      moeRequestedWidth: 388,
      requestedWidth: 520,
    });

    expect(layout.mode).toBe("overlay");
  });
});

/**
 * The hook is what both panes call. It reads the row from the store,
 * so the mode and the resize bounds follow Moe, the sidebar and the
 * window without anyone publishing a width.
 */
function LayoutProbe({ dragWidth }: { dragWidth?: number | null }) {
  const layout = useCompanionPaneLayout("source", dragWidth ?? null);
  return <div data-testid="probe" data-mode={layout.mode} data-width={String(layout.paneWidth)} />;
}

function probe(): { mode: string | null; width: string | null } {
  const el = screen.getByTestId("probe");
  return { mode: el.getAttribute("data-mode"), width: el.getAttribute("data-width") };
}

describe("useCompanionPaneLayout", () => {
  beforeEach(() => {
    // jsdom leaves documentElement.clientWidth at 0 (it does no
    // layout), so the hook's `clientWidth || innerWidth` fallback
    // reads this.
    window.innerWidth = 1440;
    useWorkspaceStore.setState({
      sourcePaneOpen: false,
      activeSourceId: null,
      dataPanelOpen: false,
      sourcePaneWidth: null,
      canvasVisible: true,
      docPanelOpen: false,
      fullScreenEditor: false,
      moePanelOpen: true,
      moePanelWidth: 380,
      sidebarCollapsed: true,
      sidebarWidth: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("is hidden while the reader is closed", () => {
    render(<LayoutProbe />);
    expect(probe().mode).toBe("hidden");
  });

  it("becomes a column as soon as the reader shows", () => {
    useWorkspaceStore.setState({ sourcePaneOpen: true, sourcePaneWidth: 480 });
    render(<LayoutProbe />);
    expect(probe()).toEqual({ mode: "beside", width: "480" });
  });

  it("counts a citation-opened reader (activeSourceId, pane flag not yet read) as showing", () => {
    useWorkspaceStore.setState({ activeSourceId: "src-1" });
    render(<LayoutProbe />);
    expect(probe().mode).toBe("beside");
  });

  it("takes the pane's own live drag width without it touching the store", () => {
    useWorkspaceStore.setState({ sourcePaneOpen: true, sourcePaneWidth: 400 });
    render(<LayoutProbe dragWidth={520} />);
    expect(probe().width).toBe("520");
    // The drag is the pane's business until pointer-up.
    expect(useWorkspaceStore.getState().sourcePaneWidth).toBe(400);
  });

  it("stays a column when the canvas is the visible surface", () => {
    // A canvas block's citation chip is what opened it — canvas +
    // reader is a required state, not a conflict.
    useWorkspaceStore.setState({
      sourcePaneOpen: true,
      canvasVisible: true,
      docPanelOpen: false,
    });
    render(<LayoutProbe />);
    expect(probe().mode).toBe("beside");
    expect(useWorkspaceStore.getState().canvasVisible).toBe(true);
  });
});

/**
 * S4 (C) — MOE YIELDS.
 *
 * Seen on screen at 1440px: a Moe stored at 683 (dragged wide in a row
 * that had no companion in it) left the Source reader 229px, seated as
 * a column, 91px under its own 320px minimum. Moe's rendered width and
 * the companion's mode were computed apart, so each was right about its
 * own half and the row was wrong. One computation now answers both, and
 * Moe is the claim that gives way — on DISPLAY only.
 */
describe("computeCompanionPaneLayout — Moe yields to a seated companion", () => {
  const STORED_MOE = 683;

  // WIDE already has the rail at 48: by the time this runs the store's
  // sidebar loan has taken it (see collapsingSidebarSeatsCompanion).
  // Moe is the SECOND thing to yield, never the first.
  it("narrows a too-wide Moe instead of dropping the reader to a drawer", () => {
    const layout = computeCompanionPaneLayout({ ...WIDE, moeRequestedWidth: STORED_MOE });

    // 1392 row − 480 surface − 320 reader = 592.
    expect(layout.mode).toBe("beside");
    expect(layout.moeWidth).toBeLessThanOrEqual(592);
    expect(layout.paneWidth).toBeGreaterThanOrEqual(SOURCE_PANE_SPEC.minWidth);
    // And the row still adds up: Moe + surface + reader fits 1392.
    expect(layout.moeWidth + MIN_WORK_SURFACE_PX + layout.paneWidth).toBeLessThanOrEqual(1392);
  });

  it("yields further for simple.data, whose minimum is wider", () => {
    const layout = computeCompanionPaneLayout({
      ...WIDE,
      spec: DATA_PANE_SPEC,
      moeRequestedWidth: STORED_MOE,
    });

    // 1392 − 480 − 400 = 512.
    expect(layout.mode).toBe("beside");
    expect(layout.moeWidth).toBeLessThanOrEqual(512);
    expect(layout.paneWidth).toBeGreaterThanOrEqual(DATA_PANE_SPEC.minWidth);
  });

  it("gives Moe its stored width back when the companion closes", () => {
    const layout = computeCompanionPaneLayout({
      ...WIDE,
      showing: false,
      moeRequestedWidth: STORED_MOE,
    });

    // The ceiling was display-only; nothing was written down.
    expect(layout.moeWidth).toBe(STORED_MOE);
  });

  it("stops Moe's DRAG where its display stops, so it cannot snap back", () => {
    const layout = computeCompanionPaneLayout({ ...WIDE, moeRequestedWidth: STORED_MOE });
    expect(layout.moeMaxWidth).toBe(592);
  });

  it("covers instead when even Moe at its floor cannot seat the reader", () => {
    // 1000 − 48 = 952 row; 952 − 480 − 320 = 152, under Moe's 320 floor.
    const layout = computeCompanionPaneLayout({
      ...WIDE,
      viewportWidth: 1000,
      moeRequestedWidth: STORED_MOE,
    });

    expect(layout.mode).toBe("overlay");
  });

  it("leaves Moe alone when it already fits", () => {
    const layout = computeCompanionPaneLayout({ ...WIDE, moeRequestedWidth: 380 });
    expect(layout.moeWidth).toBe(380);
  });

  it("leaves Moe alone at its default even with the rail still open", () => {
    // The row the loan declines to touch: 1184 − 480 − 320 = 384 ≥ 380.
    const layout = computeCompanionPaneLayout({
      ...WIDE,
      sidebarWidth: 256,
      moeRequestedWidth: 380,
    });

    expect(layout.mode).toBe("beside");
    expect(layout.moeWidth).toBe(380);
    expect(layout.paneWidth).toBeGreaterThanOrEqual(SOURCE_PANE_SPEC.minWidth);
  });
});

/**
 * S4 (C) — the order of yielding, CEO-agreed: the navigation rail
 * gives way FIRST, Moe second. While an analyst is reading a source the
 * conversation is worth more than the rail.
 */
describe("collapsingSidebarSeatsCompanion — the rail yields first", () => {
  const READER = SOURCE_PANE_SPEC.minWidth;
  const DATA = DATA_PANE_SPEC.minWidth;

  it("declines the rail when Moe at its default already leaves room", () => {
    // 1440 − 256 = 1184; 1184 − 480 − 320 = 384, and Moe wants 380.
    expect(collapsingSidebarSeatsCompanion(1440, 256, 380, READER)).toBe(false);
  });

  it("takes the rail before asking Moe to give anything up", () => {
    // Same row, Moe stretched to 683: something must yield, and the
    // rail is what yields.
    expect(collapsingSidebarSeatsCompanion(1440, 256, 683, READER)).toBe(true);
    expect(collapsingSidebarSeatsCompanion(1440, 256, 683, DATA)).toBe(true);
  });

  it("takes the rail on a 13\" row even at Moe's default", () => {
    expect(collapsingSidebarSeatsCompanion(1280, 256, 388, READER)).toBe(true);
  });

  it("leaves the rail alone when even a floor-width Moe cannot seat it", () => {
    // 1000 − 48 = 952; 952 − 480 − 320 = 152, under Moe's 320 floor.
    // The drawer is the honest answer and the analyst keeps their rail.
    expect(collapsingSidebarSeatsCompanion(1000, 256, 683, READER)).toBe(false);
  });

  it("leaves the rail alone when Moe is closed and the row is roomy", () => {
    expect(collapsingSidebarSeatsCompanion(1440, 256, 0, READER)).toBe(false);
  });
});

/**
 * Live bug 10-06 (#8) — Sources beside Moe + a document on a laptop
 * row. These pin which branch the reader takes there; the "opens, then
 * disappears" itself was the document panel refusing to shrink (see
 * components/workspace/__tests__/doc-panel.test.tsx), not the mode.
 */
describe("computeCompanionPaneLayout — Moe at 440 beside a document", () => {
  const LAPTOP = {
    spec: SOURCE_PANE_SPEC,
    showing: true,
    requestedWidth: null as number | null,
    sidebarWidth: 48,
    moePanelOpen: true,
    moeRequestedWidth: 440 as number | null,
  };

  it("covers as a drawer at 1000px — three columns cannot fit", () => {
    const layout = computeCompanionPaneLayout({ ...LAPTOP, viewportWidth: 1000 });
    expect(layout.mode).toBe("overlay");
    expect(layout.paneWidth).toBe(SOURCE_PANE_SPEC.defaultWidth);
    expect(layout.moeWidth).toBe(440);
  });

  it("seats a column at 1333px and leaves the document exactly its floor or more", () => {
    const layout = computeCompanionPaneLayout({ ...LAPTOP, viewportWidth: 1333 });
    expect(layout.mode).toBe("beside");
    const surface = 1333 - 48 - layout.moeWidth - layout.paneWidth;
    expect(layout.paneWidth).toBeGreaterThanOrEqual(SOURCE_PANE_SPEC.minWidth);
    expect(surface).toBeGreaterThanOrEqual(MIN_WORK_SURFACE_PX);
  });
});
