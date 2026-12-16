"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import "react-pdf/dist/Page/AnnotationLayer.css";
import {
  Loader2,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Share2,
  Download,
} from "lucide-react";
import {
  computeWindow,
  estimatePageHeight,
  shouldMountPage,
  WINDOW_OVERSCAN,
  type PageWindow,
} from "@/lib/pdf-viewer-window";
import { ZOOM_DEFAULT, stepZoom } from "@/components/workspace/pdf-viewer-footer";

/**
 * The reader — PR C (doc-reader-preview), §3 of the sprinter brief.
 *
 * ONE component, mounted from two entry routes: `/preview/[documentId]`
 * (signed-in, in-app) and `/r/[token]` (PR D, anonymous or signed-in
 * via a share link). It does not know which route it's mounted from —
 * the caller resolves the PDF byte source and the primary CTA and
 * passes them in as props. See the sprinter brief §2 ("The model —
 * read this first") for why that split matters: this component must
 * stay ignorant of auth/ownership so the same "for everyone" reader
 * genuinely is the same component both places.
 *
 * Deliberately NOT `components/workspace/pdf-viewer.tsx` — that's a
 * workspace EDITING tool (selection toolbars, region selectors,
 * snapshot→canvas-block spawning, `apiDownloadDocument`). Dragging
 * that onto a public surface pulls authenticated calls and canvas
 * machinery with it. This component reuses only the pure windowing
 * math from `lib/pdf-viewer-window.ts` (what stops a 100-page
 * document rasterizing ~1GB of canvas) and renders react-pdf directly:
 * paging, zoom, a title, a primary-action slot, Share, and an optional
 * download link. Nothing else.
 *
 * Reader-polish brief (2026-07-29), §1.1: the download link used to
 * live OUTSIDE this component as a viewport-`fixed` element in the
 * caller (`app/r/[token]/shared-document-client.tsx`) — that ruling
 * (mine) was wrong: unanchored, collides with the subline, sits on
 * top of the PDF as the user scrolls. It's a header action like Share,
 * so it lives in the header now. No element in this component uses
 * `position: fixed`.
 */

pdfjs.GlobalWorkerOptions.workerSrc = `/pdf.worker.min.mjs?v=${pdfjs.version}`;

const PAGE_RENDER_WIDTH =
  typeof window !== "undefined" ? Math.min(700, window.innerWidth * 0.6) : 700;
const MAX_DEVICE_PIXEL_RATIO = 2;

/**
 * UI hygiene — the footer's paging and zoom controls were bare icons
 * with no hit area beyond the glyph, no hover state and no focus ring.
 * One shared class gives all four a 28px target, the standard
 * paper-sand hover and the design system's focus ring, while keeping
 * the existing disabled treatment.
 */
const READER_ICON_BUTTON =
  "h-7 w-7 inline-flex items-center justify-center rounded-md hover:bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 disabled:opacity-30";

export interface DocumentReaderPrimaryAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

export interface DocumentReaderDownloadAction {
  /** Absolute URL to the original, editable-format file. Rendered as a native `<a>` — the server sets Content-Disposition, so this must not become a fetch+blob handler. */
  href: string;
  label?: string;
}

export interface DocumentReaderProps {
  title: string;
  /** Absolute URL streaming the PDF rendition. */
  pdfUrl: string;
  /** Bearer token for authenticated fetches (owner /preview context). Omit for the anonymous public route. */
  authToken?: string;
  primaryAction: DocumentReaderPrimaryAction;
  onShare: () => void;
  /** Omit entirely when there's nothing to link to (e.g. allowOriginalDownload is false) — the caller decides, this component just renders the slot. */
  download?: DocumentReaderDownloadAction;
  /** Quiet copy under the CTA — used by /r/[token] per §2's "You'll get your own copy" line. */
  subline?: string;
}

interface LoadedPdf {
  numPages: number;
}

export function DocumentReader({
  title,
  pdfUrl,
  authToken,
  primaryAction,
  onShare,
  download,
  subline,
}: DocumentReaderProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadPct, setLoadPct] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [numPages, setNumPages] = useState(0);
  const [pageWindow, setPageWindow] = useState<PageWindow>({ start: 1, end: 1 + WINDOW_OVERSCAN });
  const [aspects, setAspects] = useState<Record<number, number>>({});
  const [zoomScale, setZoomScale] = useState<number>(ZOOM_DEFAULT);
  const [currentPage, setCurrentPage] = useState(1);
  const lastAspectRef = useRef<number | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const pageWrapperRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const blobUrlRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);

  const devicePixelRatio =
    typeof window !== "undefined"
      ? Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO)
      : 1;

  const loadBlob = useCallback(async () => {
    const seq = loadSeqRef.current;
    try {
      const res = await fetch(pdfUrl, {
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}) as Record<string, unknown>);
        throw new Error(typeof body.error === "string" ? body.error : `HTTP ${res.status}`);
      }
      const buffer = await res.arrayBuffer();
      if (loadSeqRef.current !== seq) return;
      const blob = new Blob([buffer], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = url;
      setBlobUrl(url);
      setError(null);
    } catch (err) {
      if (loadSeqRef.current === seq) {
        setError(err instanceof Error ? err.message : "Failed to load document");
      }
    }
  }, [pdfUrl, authToken]);

  useEffect(() => {
    ++loadSeqRef.current;
    setBlobUrl(null);
    setError(null);
    setLoadPct(null);
    setNumPages(0);
    setAspects({});
    setCurrentPage(1);
    setPageWindow({ start: 1, end: 1 + WINDOW_OVERSCAN });
    lastAspectRef.current = null;
    pageWrapperRefs.current = {};
    void loadBlob();
    return () => {
      loadSeqRef.current++;
    };
  }, [pdfUrl, reloadKey, loadBlob]);

  useEffect(
    () => () => {
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
    },
    []
  );

  const onDocumentLoadSuccess = useCallback((pdf: LoadedPdf) => {
    setNumPages(pdf.numPages);
  }, []);

  const onDocumentLoadError = useCallback((err: Error) => {
    setError(err.message || "Failed to render document");
  }, []);

  const onLoadProgress = useCallback(({ loaded, total }: { loaded: number; total: number }) => {
    if (total > 0) setLoadPct(Math.min(100, Math.round((loaded / total) * 100)));
  }, []);

  const handlePageAspect = useCallback((pageNumber: number, aspect: number) => {
    lastAspectRef.current = aspect;
    setAspects((prev) => (prev[pageNumber] === aspect ? prev : { ...prev, [pageNumber]: aspect }));
  }, []);

  const registerPageWrapper = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) pageWrapperRefs.current[pageNumber] = el;
    else delete pageWrapperRefs.current[pageNumber];
  }, []);

  const scrollToPage = useCallback((page: number) => {
    pageWrapperRefs.current[page]?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  useEffect(() => {
    if (numPages === 0) return;
    if (typeof IntersectionObserver === "undefined") return;
    const root = containerRef.current;
    if (!root) return;

    const ratios = new Map<number, number>();
    const recompute = () => {
      let bestPage = -1;
      let bestRatio = -1;
      const visible: number[] = [];
      for (const [page, ratio] of ratios) {
        if (ratio > 0) visible.push(page);
        if (ratio > bestRatio) {
          bestRatio = ratio;
          bestPage = page;
        }
      }
      if (bestPage > 0 && bestRatio > 0) {
        setCurrentPage((prev) => (prev === bestPage ? prev : bestPage));
      }
      const next = computeWindow(visible, numPages);
      setPageWindow((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.pageNumber;
          if (!id) continue;
          const n = Number.parseInt(id, 10);
          if (!Number.isFinite(n)) continue;
          ratios.set(n, entry.intersectionRatio);
        }
        recompute();
      },
      { root, rootMargin: "200px 0px", threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] }
    );

    for (let i = 1; i <= numPages; i++) {
      const el = pageWrapperRefs.current[i];
      if (el) observer.observe(el);
    }
    return () => {
      observer.disconnect();
      ratios.clear();
    };
  }, [numPages]);

  const handlePrev = useCallback(() => {
    if (currentPage > 1) scrollToPage(currentPage - 1);
  }, [currentPage, scrollToPage]);
  const handleNext = useCallback(() => {
    if (currentPage < numPages) scrollToPage(currentPage + 1);
  }, [currentPage, numPages, scrollToPage]);
  const handleZoomOut = useCallback(() => setZoomScale((z) => stepZoom(z, "out")), []);
  const handleZoomIn = useCallback(() => setZoomScale((z) => stepZoom(z, "in")), []);

  return (
    <div data-testid="document-reader" className="flex h-full flex-col bg-paper-cream">
      <header className="flex flex-shrink-0 flex-col gap-1 border-b border-paper-parchment bg-paper-white px-4 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <span
            className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink-dark"
            title={title}
          >
            {title}
          </span>
          {/* One right-aligned action group — Download, Share, primary
              CTA — kept on one row so the title stays the only thing
              that truncates. `overflow-x-auto` is the narrow-viewport
              escape hatch: if all three ever get too tight to fit, this
              strip scrolls internally instead of wrapping into the
              document area or forcing the whole page to scroll
              horizontally. */}
          <div className="flex flex-shrink-0 items-center gap-2 overflow-x-auto">
            {download && (
              <a
                href={download.href}
                data-testid="reader-download-original"
                className="flex flex-shrink-0 items-center gap-1.5 rounded-md border border-paper-parchment px-2.5 py-1.5 text-[12px] text-ink-medium hover:bg-paper-sand"
              >
                <Download size={13} />
                {download.label ?? "Download"}
              </a>
            )}
            <button
              type="button"
              onClick={onShare}
              data-testid="reader-share-button"
              className="flex flex-shrink-0 items-center gap-1.5 rounded-md border border-paper-parchment px-2.5 py-1.5 text-[12px] text-ink-medium hover:bg-paper-sand"
            >
              <Share2 size={13} />
              Share
            </button>
            <button
              type="button"
              onClick={primaryAction.onClick}
              disabled={primaryAction.disabled}
              data-testid="reader-primary-action"
              className="flex-shrink-0 rounded-md bg-accent-amber px-3 py-1.5 text-[12px] font-medium text-on-accent hover:brightness-95 disabled:opacity-50"
            >
              {primaryAction.label}
            </button>
          </div>
        </div>
        {subline && (
          <div className="flex justify-end">
            <span className="text-[11px] text-ink-medium">{subline}</span>
          </div>
        )}
      </header>

      {error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3">
          <AlertCircle size={22} className="text-semantic-error" />
          <p className="max-w-sm px-4 text-center text-[13px] text-ink-medium">{error}</p>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="rounded border border-ink-light px-3 py-1 text-[13px] text-ink-medium hover:bg-paper-sand"
          >
            Retry
          </button>
        </div>
      ) : (
        <div
          ref={containerRef}
          className="relative flex-1 overflow-auto"
          style={{ overscrollBehavior: "contain" }}
        >
          {!blobUrl ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-ink-light">
              <Loader2 size={20} className="animate-spin" />
              <span className="font-mono text-[12px]">
                {loadPct !== null ? `Loading ${loadPct}%` : "Loading…"}
              </span>
            </div>
          ) : (
            <Document
              file={blobUrl}
              onLoadSuccess={onDocumentLoadSuccess}
              onLoadError={onDocumentLoadError}
              onLoadProgress={onLoadProgress}
              loading={
                <div className="flex flex-col items-center justify-center gap-2 py-16 text-ink-light">
                  <Loader2 size={20} className="animate-spin" />
                </div>
              }
            >
              {Array.from({ length: numPages }, (_, i) => {
                const pageNumber = i + 1;
                const mounted = shouldMountPage(pageNumber, {
                  isHidden: false,
                  searchActive: false,
                  window: pageWindow,
                });
                const aspect = aspects[pageNumber] ?? lastAspectRef.current ?? undefined;
                const displayWidth = PAGE_RENDER_WIDTH * zoomScale;
                const estimatedHeight = estimatePageHeight(displayWidth, aspect ?? Number.NaN, 0);
                return (
                  <div
                    key={pageNumber}
                    ref={(el) => registerPageWrapper(pageNumber, el)}
                    data-page-number={pageNumber}
                    data-testid={`reader-page-wrapper-${pageNumber}`}
                    className="flex justify-center py-2"
                  >
                    {mounted ? (
                      <Page
                        pageNumber={pageNumber}
                        renderTextLayer={true}
                        renderAnnotationLayer={false}
                        className="border border-paper-parchment shadow-elevation-1"
                        width={displayWidth}
                        devicePixelRatio={devicePixelRatio}
                        loading={
                          <div
                            style={{ width: displayWidth, height: estimatedHeight }}
                            className="animate-pulse bg-paper-parchment/40"
                          />
                        }
                        onRenderSuccess={(page: {
                          originalWidth: number;
                          originalHeight: number;
                        }) => {
                          if (page.originalWidth > 0) {
                            handlePageAspect(pageNumber, page.originalHeight / page.originalWidth);
                          }
                        }}
                      />
                    ) : (
                      <div
                        style={{ width: displayWidth, height: estimatedHeight }}
                        className="border border-paper-parchment bg-paper-white/40"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                );
              })}
            </Document>
          )}
        </div>
      )}

      {numPages > 0 && (
        <footer className="flex flex-shrink-0 items-center justify-center gap-4 border-t border-paper-parchment bg-paper-white px-4 py-2 text-[12px] text-ink-medium">
          <button
            type="button"
            onClick={handlePrev}
            disabled={currentPage <= 1}
            aria-label="Previous page"
            className={READER_ICON_BUTTON}
          >
            <ChevronLeft size={16} />
          </button>
          <span data-testid="reader-page-indicator">
            {currentPage} / {numPages}
          </span>
          <button
            type="button"
            onClick={handleNext}
            disabled={currentPage >= numPages}
            aria-label="Next page"
            className={READER_ICON_BUTTON}
          >
            <ChevronRight size={16} />
          </button>
          <span className="mx-1 h-4 w-px bg-paper-parchment" />
          <button
            type="button"
            onClick={handleZoomOut}
            aria-label="Zoom out"
            className={READER_ICON_BUTTON}
          >
            <ZoomOut size={14} />
          </button>
          <span className="w-10 text-center font-mono">{Math.round(zoomScale * 100)}%</span>
          <button
            type="button"
            onClick={handleZoomIn}
            aria-label="Zoom in"
            className={READER_ICON_BUTTON}
          >
            <ZoomIn size={14} />
          </button>
        </footer>
      )}
    </div>
  );
}
