"use client";

/**
 * Wave 2.6 — PDF viewer footer chrome.
 *
 * Pre-2.6 the PDF viewer's footer was bare — it showed only
 * "{N} pages" with no zoom controls and no current-page indicator.
 * This footer fills that strip with proper navigation + zoom chrome:
 *
 *   Left:  < Prev    Page [N] of M    Next >
 *   Right: ⊟ Fit                       − 100% +
 *
 * State (`zoomScale`, `currentPage`) lives in the parent PdfViewer;
 * this component is purely presentational + emits callbacks. That
 * keeps the IntersectionObserver wiring + page-wrapper refs in one
 * place (the parent) while the chrome stays unit-testable in
 * isolation.
 */

import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  Minus,
  MoveHorizontal,
  Plus,
  Printer,
  RotateCw,
  Search,
  X,
} from "lucide-react";

/** Discrete zoom steps. 100% (1.0) sits in the middle. */
export const ZOOM_STEPS: readonly number[] = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
export const ZOOM_MIN = ZOOM_STEPS[0];
export const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];
export const ZOOM_DEFAULT = 1.0;

/**
 * Step `current` one notch in `direction`. Returns `current`
 * unchanged at the floor (zoom-out at 0.5) or ceiling (zoom-in at
 * 2.0). Picks the nearest existing step if `current` happens to
 * fall between steps (defensive — shouldn't happen with the
 * canonical setters but we don't trust caller state).
 */
export function stepZoom(current: number, direction: "in" | "out"): number {
  // Find the closest index in ZOOM_STEPS to `current`.
  let idx = 0;
  let best = Math.abs(ZOOM_STEPS[0] - current);
  for (let i = 1; i < ZOOM_STEPS.length; i++) {
    const d = Math.abs(ZOOM_STEPS[i] - current);
    if (d < best) {
      best = d;
      idx = i;
    }
  }
  const next = direction === "in" ? idx + 1 : idx - 1;
  if (next < 0 || next >= ZOOM_STEPS.length) return current;
  return ZOOM_STEPS[next];
}

export interface PdfViewerFooterProps {
  currentPage: number;
  numPages: number;
  zoomScale: number;
  onPrev: () => void;
  onNext: () => void;
  onJumpToPage: (page: number) => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFit: () => void;
  /** Sprint 18.x — Save the rendered PDF blob to disk. Optional so
   * existing test renders without download/print wired still pass. */
  onDownload?: () => void;
  /** Sprint 18.x — Open the rendered PDF blob in a new tab and
   * trigger the OS print dialog. */
  onPrint?: () => void;
  /**
   * Sprint 38c — Fit-to-width. Computes a zoom level so the page
   * fills the viewer's available width. Optional so the existing
   * footer renders unchanged when the parent hasn't wired it.
   */
  onFitToWidth?: () => void;
  /**
   * Sprint 38c — Rotate 90° clockwise. Per-doc per-session state
   * lives in the parent.
   */
  onRotate?: () => void;
  /**
   * Sprint 38c — Trigger a search. The parent owns the search UX
   * (toggling the find bar above the footer); the footer just emits
   * the click. Pairs with the Ctrl+F shortcut wired in the parent.
   */
  onSearch?: () => void;
  /**
   * Sprint 38c — Optional search-bar surface above the footer.
   * Parent passes the query state + setters when open; footer
   * renders the input + Close. Decoupled from the Search button so
   * the bar can also be opened via the Ctrl+F shortcut.
   */
  searchBar?: {
    query: string;
    onChange: (next: string) => void;
    onClose: () => void;
    matchCount: number;
    activeMatch: number;
    onNext: () => void;
    onPrev: () => void;
  };
}

export function PdfViewerFooter({
  currentPage,
  numPages,
  zoomScale,
  onPrev,
  onNext,
  onJumpToPage,
  onZoomOut,
  onZoomIn,
  onFit,
  onDownload,
  onPrint,
  onFitToWidth,
  onRotate,
  onSearch,
  searchBar,
}: PdfViewerFooterProps) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  // Sprint 38c — auto-focus the search input when the bar opens so
  // the user can type immediately after pressing Ctrl+F or clicking
  // the Search button. requestAnimationFrame avoids a focus race
  // with the bar's mount transition. We use the open/closed flag
  // (not searchBar identity) to avoid re-focusing on every keystroke.
  const searchBarOpen = searchBar !== undefined;
  useEffect(() => {
    if (!searchBarOpen) return;
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, [searchBarOpen]);
  // Local string state for the editable page input so the user can
  // type freely (e.g. clear it and re-type) before commit. Synced
  // back to `currentPage` on every external change.
  const [pageInput, setPageInput] = useState(String(currentPage));
  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  const atFirst = currentPage <= 1;
  const atLast = currentPage >= numPages;
  const atZoomMin = zoomScale <= ZOOM_MIN;
  const atZoomMax = zoomScale >= ZOOM_MAX;

  const commitPageInput = () => {
    const parsed = Number.parseInt(pageInput, 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= numPages) {
      onJumpToPage(parsed);
    } else {
      // Invalid → revert to current page.
      setPageInput(String(currentPage));
    }
  };

  const btnBase =
    "flex items-center justify-center rounded-md px-1.5 py-0.5 text-ink-medium transition-colors duration-fast hover:bg-paper-parchment hover:text-ink-dark disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink-medium disabled:cursor-not-allowed";

  return (
    <>
      {searchBar && (
        <div
          data-testid="pdf-search-bar"
          className="flex items-center gap-2 px-3 py-1.5 bg-paper-white border-t border-paper-parchment flex-shrink-0"
        >
          <Search size={12} aria-hidden="true" className="text-ink-light" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchBar.query}
            onChange={(e) => searchBar.onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (e.shiftKey) searchBar.onPrev();
                else searchBar.onNext();
              } else if (e.key === "Escape") {
                e.preventDefault();
                searchBar.onClose();
              }
            }}
            placeholder="Find in PDF"
            data-testid="pdf-search-input"
            aria-label="Search in PDF"
            className="flex-1 min-w-0 text-[12px] text-ink-dark bg-transparent border-b border-paper-parchment focus:border-ink-medium outline-none px-1 py-0.5"
          />
          <span
            data-testid="pdf-search-count"
            className="text-[11px] text-ink-light tabular-nums whitespace-nowrap"
          >
            {searchBar.query
              ? searchBar.matchCount === 0
                ? "0 results"
                : `${searchBar.activeMatch + 1} of ${searchBar.matchCount}`
              : ""}
          </span>
          <button
            type="button"
            data-testid="pdf-search-prev"
            onClick={searchBar.onPrev}
            disabled={searchBar.matchCount === 0}
            title="Previous match (Shift+Enter)"
            aria-label="Previous match"
            className={btnBase}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            data-testid="pdf-search-next"
            onClick={searchBar.onNext}
            disabled={searchBar.matchCount === 0}
            title="Next match (Enter)"
            aria-label="Next match"
            className={btnBase}
          >
            <ChevronRight size={14} />
          </button>
          <button
            type="button"
            data-testid="pdf-search-close"
            onClick={searchBar.onClose}
            title="Close (Esc)"
            aria-label="Close search"
            className={btnBase}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <div
        data-testid="pdf-viewer-footer"
        className="flex items-center justify-between gap-3 px-3 py-1.5 bg-paper-white border-t border-paper-parchment flex-shrink-0"
      >
        {/* LEFT — page navigation */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="pdf-page-prev"
            onClick={onPrev}
            disabled={atFirst}
            title="Previous page"
            aria-label="Previous page"
            className={btnBase}
          >
            <ChevronLeft size={14} />
          </button>
          <span className="text-[11px] text-ink-medium flex items-center gap-1">
            <span>Page</span>
            <input
              type="number"
              data-testid="pdf-page-input"
              min={1}
              max={numPages}
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={commitPageInput}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitPageInput();
                  (e.target as HTMLInputElement).blur();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setPageInput(String(currentPage));
                  (e.target as HTMLInputElement).blur();
                }
              }}
              aria-label="Current page"
              className="w-8 text-[11px] text-ink-dark text-center bg-transparent border border-paper-parchment rounded focus:outline-none focus:border-ink-medium focus:bg-paper-white tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
            <span>of {numPages}</span>
          </span>
          <button
            type="button"
            data-testid="pdf-page-next"
            onClick={onNext}
            disabled={atLast}
            title="Next page"
            aria-label="Next page"
            className={btnBase}
          >
            <ChevronRight size={14} />
          </button>
        </div>

        {/* RIGHT — search / download / print / rotate / fit / zoom */}
        <div className="flex items-center gap-1">
          {onSearch && (
            <button
              type="button"
              data-testid="pdf-search"
              onClick={onSearch}
              title="Search (Ctrl+F)"
              aria-label="Search in PDF"
              className={btnBase}
            >
              <Search size={14} />
            </button>
          )}
          {onDownload && (
            <button
              type="button"
              data-testid="pdf-download"
              onClick={onDownload}
              title="Download"
              aria-label="Download PDF"
              className={btnBase}
            >
              <Download size={14} />
            </button>
          )}
          {onPrint && (
            <button
              type="button"
              data-testid="pdf-print"
              onClick={onPrint}
              title="Print"
              aria-label="Print PDF"
              className={btnBase}
            >
              <Printer size={14} />
            </button>
          )}
          {(onSearch || onDownload || onPrint) && (
            <span aria-hidden="true" className="mx-1 h-4 w-px bg-paper-parchment" />
          )}
          {onRotate && (
            <button
              type="button"
              data-testid="pdf-rotate"
              onClick={onRotate}
              title="Rotate 90°"
              aria-label="Rotate 90 degrees clockwise"
              className={btnBase}
            >
              <RotateCw size={14} />
            </button>
          )}
          {onFitToWidth && (
            <button
              type="button"
              data-testid="pdf-fit-width"
              onClick={onFitToWidth}
              title="Fit to width"
              aria-label="Fit to width"
              className={btnBase}
            >
              <MoveHorizontal size={14} />
            </button>
          )}
          <button
            type="button"
            data-testid="pdf-zoom-fit"
            onClick={onFit}
            title="Fit (reset to 100%)"
            aria-label="Fit to 100%"
            className={btnBase}
          >
            <Maximize2 size={14} />
          </button>
          <div className="flex items-center gap-0.5 ml-2">
            <button
              type="button"
              data-testid="pdf-zoom-out"
              onClick={onZoomOut}
              disabled={atZoomMin}
              title="Zoom out"
              aria-label="Zoom out"
              className={btnBase}
            >
              <Minus size={14} />
            </button>
            <span
              data-testid="pdf-zoom-label"
              className="text-[11px] text-ink-medium tabular-nums px-1 min-w-[3em] text-center"
            >
              {Math.round(zoomScale * 100)}%
            </span>
            <button
              type="button"
              data-testid="pdf-zoom-in"
              onClick={onZoomIn}
              disabled={atZoomMax}
              title="Zoom in"
              aria-label="Zoom in"
              className={btnBase}
            >
              <Plus size={14} />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
