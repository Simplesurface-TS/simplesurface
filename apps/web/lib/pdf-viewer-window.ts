/**
 * Pure windowing math for the PDF viewer's virtualized page list.
 *
 * The viewer renders a lightweight, always-present wrapper per page
 * (so the scrollbar height, scroll-to-page, and the IntersectionObserver
 * targets are stable) but only mounts the heavy <Page> (canvas + text
 * layer) for pages inside a window around the viewport. Off-screen pages
 * unmount so pdf.js frees their canvases — this is the core fix for the
 * "all N pages rasterized at once" memory/CPU blowup.
 *
 * Kept as a standalone, side-effect-free module so the layout math is
 * unit-testable without mounting react-pdf / a DOM.
 */

/** Vertical gap (px) between page wrappers — matches the `py-2` wrapper padding (8px × 2). */
export const PAGE_GAP_PX = 16;

/** Fallback page aspect (height / width) before any page has been measured — US Letter portrait. */
export const DEFAULT_PAGE_ASPECT = 11 / 8.5;

/** Pages to mount above and below the visible range so scrolling doesn't reveal blank gaps. */
export const WINDOW_OVERSCAN = 2;

export type Rotation = 0 | 90 | 180 | 270;

export interface PageWindow {
  /** First page (1-based, inclusive) whose canvas should be mounted. */
  start: number;
  /** Last page (1-based, inclusive) whose canvas should be mounted. */
  end: number;
}

/**
 * Aspect (height / width) as the page will actually lay out, accounting
 * for rotation: 90°/270° swaps width and height, inverting the ratio.
 */
export function effectiveAspect(aspect: number, rotation: Rotation): number {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : DEFAULT_PAGE_ASPECT;
  return rotation === 90 || rotation === 270 ? 1 / a : a;
}

/**
 * Estimated rendered page-box height (px) for a given display width.
 * Used to size placeholders so mounting/unmounting a page doesn't shift
 * scroll position. The measured aspect (once a page has rendered)
 * produces a placeholder height that matches the eventual canvas.
 */
export function estimatePageHeight(
  displayWidth: number,
  aspect: number,
  rotation: Rotation
): number {
  if (!(displayWidth > 0)) return 0;
  return Math.round(displayWidth * effectiveAspect(aspect, rotation));
}

/**
 * Compute the mount window from the set of currently-intersecting page
 * numbers, expanded by `overscan` and clamped to [1, numPages]. When no
 * page is intersecting yet (initial mount before the observer fires),
 * default to a window anchored at page 1.
 */
export function computeWindow(
  visiblePages: Iterable<number>,
  numPages: number,
  overscan: number = WINDOW_OVERSCAN
): PageWindow {
  if (numPages <= 0) return { start: 1, end: 0 };
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const p of visiblePages) {
    if (p < min) min = p;
    if (p > max) max = p;
  }
  if (!Number.isFinite(min)) {
    return { start: 1, end: Math.min(numPages, 1 + overscan) };
  }
  return {
    start: Math.max(1, min - overscan),
    end: Math.min(numPages, max + overscan),
  };
}

/**
 * Whether a page should mount its heavy <Page> (canvas + text layer).
 *
 *  - Hidden tab (parked off-screen by the doc-panel): never mount — a
 *    backgrounded PDF holds ~zero canvas memory and re-mounts its window
 *    on reactivation.
 *  - Active search: mount everything so the doc-wide text search finds
 *    matches on every page (an explicit, temporary, user-initiated cost).
 *  - Otherwise: only pages inside the viewport window.
 */
export function shouldMountPage(
  page: number,
  opts: { isHidden: boolean; searchActive: boolean; window: PageWindow }
): boolean {
  if (opts.isHidden) return false;
  if (opts.searchActive) return true;
  return page >= opts.window.start && page <= opts.window.end;
}
