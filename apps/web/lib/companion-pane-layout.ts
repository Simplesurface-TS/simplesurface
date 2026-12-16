/**
 * S4 (C) — how wide a right-hand companion pane may be.
 *
 * Two panes live on the workspace's right edge: the Source reader
 * (components/citation/SourcePane.tsx) and simple.data
 * (components/data/simple-data-pane.tsx). Both are COMPANIONS: they
 * sit BESIDE the visible work surface — canvas or document panel —
 * and never in place of it. A canvas block's citation chip opens the
 * reader, so canvas + reader is a required state, not a conflict.
 *
 * They are real flex columns in the workspace row (see
 * app/(app)/workspace/[id]/page.tsx), which is what keeps everything
 * flush during a drag: the layout engine reflows the work surface as
 * Moe, the sidebar or the companion itself is resized, with no widths
 * mirrored between components. An earlier revision made them
 * `position: fixed` drawers with a computed gutter; every panel's live
 * drag width then had to be published to the store or the seam
 * desynced, and Moe's drag (local state until pointer-up) left a blank
 * band or covered its own Send button.
 *
 * Arithmetic is still needed for three things, and this module is all
 * of it:
 *
 *   1. the resize ceiling — how wide the companion may go before the
 *      work surface drops under `MIN_WORK_SURFACE_PX`;
 *   2. the sidebar loan — "it doesn't fit with the rail expanded but
 *      would with it collapsed", which the store acts on;
 *   3. the narrow-window fallback — when it cannot fit even with the
 *      rail collapsed, the pane goes back to being a fixed overlay.
 *      That is the ONLY case where `fixed` remains.
 *
 * The store keeps the two companions mutually exclusive (opening one
 * closes the other), so at most one column is ever added to the row.
 */

/**
 * What the canvas / document panel must keep for a companion to sit
 * beside it rather than over it. Matches the 480px floor DocPanel's
 * own ResizeHandle enforces (components/workspace/doc-panel.tsx).
 */
export const MIN_WORK_SURFACE_PX = 480;

/**
 * Chrome widths to the LEFT of the work-surface slot. These mirror the
 * literals in components/shell/app-sidebar.tsx (48 collapsed / 256
 * default) and components/workspace/moe-panel.tsx (380 default); those
 * components own the real geometry, we only need it to answer "does it
 * fit". Nothing visual hangs on these any more — CSS holds the seam —
 * so a few px of drift costs a slightly early or late fallback, never
 * a gap on screen.
 */
export const SIDEBAR_COLLAPSED_PX = 48;
export const SIDEBAR_DEFAULT_PX = 256;
export const MOE_PANEL_DEFAULT_PX = 380;

/**
 * Moe's own floor and its share of the viewport, mirroring the
 * ResizeHandle in components/workspace/moe-panel.tsx. They live here
 * because Moe's rendered width is not an INPUT to this calculation any
 * more — it is an OUTPUT of it. See `computeCompanionPaneLayout`.
 */
export const MOE_PANEL_MIN_PX = 320;
const MOE_VIEWPORT_SHARE = 0.7;

/**
 * Moe's requested width, clamped to its share of the viewport — the
 * one derivation. The mode decision and the sidebar loan both start
 * here, so they can never be arguing about different Moes.
 */
function moeRequestedWidthPx(moeWidth: number, viewportWidth: number): number {
  if (moeWidth <= 0) return 0;
  return Math.min(
    moeWidth,
    Math.max(MOE_PANEL_MIN_PX, Math.floor(viewportWidth * MOE_VIEWPORT_SHARE))
  );
}

/**
 * Does the row seat a usable work surface AND the companion, with Moe
 * at `moeWidth`? The single inequality behind every decision in this
 * module: the mode, Moe's ceiling, and whether the sidebar should lend
 * its width.
 */
function seatsCompanionWithMoeAt(
  viewportWidth: number,
  sidebarWidth: number,
  moeWidth: number,
  companionMinWidth: number
): boolean {
  const rowWidth = Math.max(0, viewportWidth - sidebarWidth);
  return rowWidth - moeWidth - MIN_WORK_SURFACE_PX >= companionMinWidth;
}

export type CompanionKind = "source" | "data";

interface CompanionPaneSpec {
  /** Width when the analyst has never resized this pane. */
  defaultWidth: number;
  /** Below this the pane stops being usable — its resize floor. */
  minWidth: number;
  /** Share of the viewport the covering fallback may take. */
  overlayMaxFraction: number;
}

/** The Source reader. Widths as shipped in Sources Phase 1.6. */
export const SOURCE_PANE_SPEC: CompanionPaneSpec = {
  defaultWidth: 360,
  minWidth: 320,
  overlayMaxFraction: 0.7,
};

/** simple.data. Widths as shipped in the simple.data UX sprint. */
export const DATA_PANE_SPEC: CompanionPaneSpec = {
  defaultWidth: 520,
  minWidth: 400,
  overlayMaxFraction: 0.78,
};

export const COMPANION_SPECS: Record<CompanionKind, CompanionPaneSpec> = {
  source: SOURCE_PANE_SPEC,
  data: DATA_PANE_SPEC,
};

/**
 *   - "hidden"  — this companion isn't showing.
 *   - "beside"  — a real column in the workspace row, the ordinary case.
 *   - "overlay" — the row cannot seat it beside a usable work surface
 *                 even with the sidebar collapsed (or full-screen has
 *                 the row): the pane goes back to a fixed drawer over
 *                 the surface. On a narrow window one readable pane
 *                 over another beats two unusable slivers.
 */
type CompanionPaneLayoutMode = "hidden" | "beside" | "overlay";

interface CompanionPaneLayoutInput {
  spec: CompanionPaneSpec;
  /** Is this companion on screen? */
  showing: boolean;
  /** The companion's dragged width, else persisted, else null for its default. */
  requestedWidth: number | null;
  viewportWidth: number;
  /** Rendered sidebar width (48 when collapsed). */
  sidebarWidth: number;
  moePanelOpen: boolean;
  /** Moe's dragged width, else persisted, else null for its default. */
  moeRequestedWidth: number | null;
  /** Full-screen editor owns the whole row; the pane goes back to a drawer. */
  fullScreenEditor?: boolean;
}

export interface CompanionPaneLayout {
  mode: CompanionPaneLayoutMode;
  /** Width the pane renders at. */
  paneWidth: number;
  /** Floor for the pane's resize handle. */
  minWidth: number;
  /** Ceiling for the pane's resize handle. */
  maxWidth: number;
  /**
   * Width MOE renders at. A ceiling on display only, exactly like the
   * existing co-presence clamp: `moePanelWidth` in the store keeps the
   * analyst's number, and Moe springs back to it when the companion
   * closes.
   */
  moeWidth: number;
  /** Ceiling for Moe's resize handle. */
  moeMaxWidth: number;
}

export function computeCompanionPaneLayout({
  spec,
  showing,
  requestedWidth,
  viewportWidth,
  sidebarWidth,
  moePanelOpen,
  moeRequestedWidth,
  fullScreenEditor = false,
}: CompanionPaneLayoutInput): CompanionPaneLayout {
  const requested = requestedWidth ?? spec.defaultWidth;
  // The row Moe shares with the work surface and the companion.
  const rowWidth = Math.max(0, viewportWidth - sidebarWidth);
  const moeShareMax = Math.max(MOE_PANEL_MIN_PX, Math.floor(viewportWidth * MOE_VIEWPORT_SHARE));
  const moeRequested = moePanelOpen
    ? moeRequestedWidthPx(moeRequestedWidth ?? MOE_PANEL_DEFAULT_PX, viewportWidth)
    : 0;
  const overlayMax = Math.max(spec.minWidth, Math.floor(viewportWidth * spec.overlayMaxFraction));

  if (!showing || fullScreenEditor) {
    // Nothing to seat: Moe keeps whatever the analyst set, and a
    // full-screen editor owns the row outright.
    const besideMax = Math.max(0, rowWidth - moeRequested) - MIN_WORK_SURFACE_PX;
    return {
      mode: showing ? "overlay" : "hidden",
      paneWidth: showing ? Math.min(requested, overlayMax) : requested,
      minWidth: spec.minWidth,
      maxWidth: showing ? overlayMax : Math.max(spec.minWidth, besideMax),
      moeWidth: moeRequested,
      moeMaxWidth: moeShareMax,
    };
  }

  // MOE YIELDS — but only after the sidebar has. The row has three
  // claims on it: the work surface's floor, the companion's minimum,
  // and Moe. The navigation rail gives up its width first (the store's
  // sidebar loan, which runs before this and is why `sidebarWidth` may
  // already be 48); while an analyst is reading a source the
  // conversation is worth more than the rail. Only if the row STILL
  // does not add up does Moe give way, and then as a ceiling on what
  // it DISPLAYS, never on what it stores.
  //
  // Computing Moe's width here, beside the mode, is the whole point.
  // Before, Moe's rendered width was an INPUT to the mode decision
  // while its drag ceiling was worked out separately, so the two could
  // disagree: a 683px Moe on a 1440px screen left the reader 229px —
  // seated as a column, 91px under its own 320px minimum.
  const moeCeiling = rowWidth - MIN_WORK_SURFACE_PX - spec.minWidth;

  if (
    moePanelOpen &&
    !seatsCompanionWithMoeAt(viewportWidth, sidebarWidth, MOE_PANEL_MIN_PX, spec.minWidth)
  ) {
    // Even Moe at its floor cannot make room: this window is genuinely
    // too narrow for three columns. Cover, as the drawer always did —
    // one readable pane over another beats three unusable slivers.
    return {
      mode: "overlay",
      paneWidth: Math.min(requested, overlayMax),
      minWidth: spec.minWidth,
      maxWidth: overlayMax,
      moeWidth: moeRequested,
      moeMaxWidth: moeShareMax,
    };
  }

  const moeWidth = moePanelOpen ? Math.min(moeRequested, moeCeiling) : 0;
  const besideMax = rowWidth - moeWidth - MIN_WORK_SURFACE_PX;

  if (besideMax < spec.minWidth) {
    // Moe is closed and the row still cannot seat the companion beside
    // a usable surface.
    return {
      mode: "overlay",
      paneWidth: Math.min(requested, overlayMax),
      minWidth: spec.minWidth,
      maxWidth: overlayMax,
      moeWidth: moeRequested,
      moeMaxWidth: moeShareMax,
    };
  }

  // A column in the row. The pane also carries a
  // `max-w-[calc(100%-480px)]` so the browser holds the work surface's
  // floor live through any drag; with Moe capped at `moeCeiling` that
  // CSS cap can no longer bite below the companion's own minimum.
  const paneWidth = Math.round(
    Math.max(spec.minWidth, Math.min(besideMax, Math.max(requested, 0)))
  );
  return {
    mode: "beside",
    paneWidth,
    minWidth: spec.minWidth,
    maxWidth: besideMax,
    moeWidth,
    // Moe's drag stops where its display stops, so dragging past the
    // ceiling cannot set a width that snaps back under the cursor.
    moeMaxWidth: moePanelOpen ? Math.min(moeShareMax, moeCeiling) : moeShareMax,
  };
}

/**
 * Should the sidebar lend its width so a companion can be seated?
 *
 * Order of yielding, CEO-agreed: the NAVIGATION RAIL gives way first,
 * Moe second. While an analyst is reading a source the conversation is
 * worth more than the rail, so we take the rail's 208px before we take
 * Moe's. Both conditions have to hold:
 *
 *   (a) with the rail expanded, Moe at its requested width does not fit
 *       beside the surface floor and the companion — i.e. something
 *       would have to yield; and
 *   (b) with the rail collapsed the row CAN seat the companion, with
 *       Moe yielding no further than its own floor.
 *
 * (b) is what keeps the loan honest: on a window too narrow to seat the
 * companion even then, the drawer is the answer and the analyst keeps
 * their rail.
 *
 * At 1440 with the rail expanded and Moe at its 380 default, a 320px
 * reader already fits (1184 − 480 − 320 = 384), so no loan is taken.
 * Stretch Moe to 683 and (a) bites: the rail goes, and Moe then yields
 * to 592 — in that order.
 */
export function collapsingSidebarSeatsCompanion(
  viewportWidth: number,
  expandedSidebarWidth: number,
  moeWidth: number,
  companionMinWidth: number
): boolean {
  const moeRequested = moeRequestedWidthPx(moeWidth, viewportWidth);
  const moeFloor = moeRequested > 0 ? MOE_PANEL_MIN_PX : 0;
  return (
    !seatsCompanionWithMoeAt(
      viewportWidth,
      expandedSidebarWidth,
      moeRequested,
      companionMinWidth
    ) && seatsCompanionWithMoeAt(viewportWidth, SIDEBAR_COLLAPSED_PX, moeFloor, companionMinWidth)
  );
}

/**
 * The one place the viewport width is read.
 *
 * `documentElement.clientWidth` rather than `window.innerWidth`: the
 * latter includes a classic scrollbar. Returns 0 under SSR (and in a
 * test with no DOM), which every caller reads as "no room" — i.e. the
 * covering fallback, and no sidebar collapse.
 */
export function readViewportWidth(): number {
  if (typeof window === "undefined" || typeof document === "undefined") return 0;
  return document.documentElement?.clientWidth || window.innerWidth || 0;
}
