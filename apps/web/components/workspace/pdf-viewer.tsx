"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import "react-pdf/dist/Page/AnnotationLayer.css";
import { Loader2, AlertCircle, Lock } from "lucide-react";
import { apiDownloadDocument } from "@/lib/api";
import { useCitationFocusStore } from "@/lib/citation-focus";
import { PdfSelectionToolbar } from "./pdf-selection-toolbar";
import { PdfModeToolbar, type PdfMode } from "./pdf-mode-toolbar";
import { PdfRegionSelector } from "./pdf-region-selector";
import { PdfSnapshotPreview } from "./pdf-snapshot-preview";
import { PdfViewerFooter, ZOOM_DEFAULT, stepZoom } from "./pdf-viewer-footer";
import {
  computeWindow,
  estimatePageHeight,
  shouldMountPage,
  WINDOW_OVERSCAN,
  type PageWindow,
  type Rotation,
} from "@/lib/pdf-viewer-window";

/*
 * Tri-modal PDF viewer (Sprint 15.5) + perf re-architecture (PDF viewer
 * audit, 2026-05).
 *
 * Modes (PdfModeToolbar, top-center): cursor-text (native selection),
 * box-text (drag → native Range), snapshot (drag → canvas → PNG → canvas
 * block). Selection/snapshot read the live canvas + text layer of MOUNTED
 * pages, so they're unaffected by windowing.
 *
 * Performance + robustness (this file's design):
 *  - BYTE path: the file is downloaded once (apiDownloadDocument) into
 *    an in-memory blob that pdf.js reads from. WINDOWING — not
 *    streaming — is what keeps a large 10-K responsive (see below). An
 *    on-demand range/stream byte path was trialled (2026-05) and then
 *    removed: windowing alone solved the perceived-load problem, so the
 *    streaming token/CORS machinery was net complexity for no gain.
 *  - WINDOWED rendering: only viewport±overscan pages mount a canvas;
 *    off-screen pages render a sized placeholder → pdf.js frees their
 *    canvases. (Was: all N pages rasterized at once → ~1GB for 100pp.)
 *  - Cheap zoom (only ~5 mounted pages re-raster), DPR cap (≤2),
 *    self-hosted versioned worker, hidden background tabs mount zero
 *    canvases.
 *  - Trustworthy loading: document load %, per-page shimmer, password +
 *    corrupt handling, and a Retry on hard failure.
 */

// Self-hosted worker (same-origin), vendored on predev/prebuild +
// generated in the web Docker build. The `?v=` busts the browser cache
// when pdfjs-dist upgrades (the path is otherwise stable) so a stale
// cached worker can never mismatch the API version (which hard-fails).
pdfjs.GlobalWorkerOptions.workerSrc = `/pdf.worker.min.mjs?v=${pdfjs.version}`;

const PAGE_RENDER_WIDTH =
  typeof window !== "undefined" ? Math.min(700, window.innerWidth * 0.4) : 700;

// Cap canvas backing-store resolution (default = window.devicePixelRatio,
// 2–3 on modern displays = 4–9× the memory of DPR 1). 2 stays crisp.
const MAX_DEVICE_PIXEL_RATIO = 2;

export interface PdfViewerProps {
  /** Always the documents row id (prop kept `fileId` for legacy callers). */
  fileId: string;
  fileName: string;
  workspaceId: string;
  /**
   * Set by the doc-panel for inactive (backgrounded) live tabs parked
   * off-screen. When true the viewer mounts NO page canvases
   * (placeholders only) → a backgrounded PDF holds ~zero canvas memory;
   * state survives, so reactivation re-mounts the visible window
   * instantly. Defaults false (standalone full-page viewer).
   */
  isHidden?: boolean;
}

interface PendingSnapshot {
  blob: Blob;
  widthPx: number;
  heightPx: number;
  caption: string;
  anchor: { left: number; top: number } | null;
}

/**
 * Minimal structural type for react-pdf's `onLoadSuccess` argument (a
 * pdfjs `PDFDocumentProxy`). Typed structurally rather than imported
 * from `pdfjs-dist` (a transitive dep, not resolvable as a direct
 * import here). We only read numPages + page-1 viewport metadata.
 */
interface LoadedPdf {
  numPages: number;
  getPage: (pageNumber: number) => Promise<{
    getViewport: (params: { scale: number }) => { width: number; height: number };
  }>;
}

export function PdfViewer({ fileId, fileName, workspaceId, isHidden = false }: PdfViewerProps) {
  // ── Byte source ──────────────────────────────────────────────────
  // The file is downloaded once into an in-memory blob; pdf.js reads
  // from the resulting object URL. `blobUrl === null` ⇒ still loading.
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** pdf.js password callback fired → we don't prompt (security); we inform. */
  const [passwordProtected, setPasswordProtected] = useState(false);
  /** Document load progress 0..100 (null = indeterminate). */
  const [loadPct, setLoadPct] = useState<number | null>(null);
  /** Bump to force a fresh load attempt (Retry). */
  const [reloadKey, setReloadKey] = useState(0);

  const [numPages, setNumPages] = useState(0);
  /** Per-page rendered scale (CSS px / PDF point). */
  const [pageScales, setPageScales] = useState<Record<number, number>>({});
  /** Per-page aspect (height/width, rotation-independent), seeded from page 1. */
  const [aspects, setAspects] = useState<Record<number, number>>({});
  const lastAspectRef = useRef<number | null>(null);
  /** Windowed range of pages whose heavy <Page> is mounted. */
  const [pageWindow, setPageWindow] = useState<PageWindow>({ start: 1, end: 1 + WINDOW_OVERSCAN });
  const [mode, setMode] = useState<PdfMode>("cursor-text");
  const [pendingSnapshot, setPendingSnapshot] = useState<PendingSnapshot | null>(null);
  const [zoomScale, setZoomScale] = useState<number>(ZOOM_DEFAULT);
  const [currentPage, setCurrentPage] = useState(1);
  const [rotation, setRotation] = useState<Rotation>(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatches, setSearchMatches] = useState<HTMLElement[]>([]);
  const [searchActiveIdx, setSearchActiveIdx] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const pageCanvasRefs = useRef<Record<number, HTMLCanvasElement | null>>({});
  const pageWrapperRefs = useRef<Record<number, HTMLDivElement | null>>({});
  /** Object URL of the current blob (fallback path) — revoked on change/unmount. */
  const blobUrlRef = useRef<string | null>(null);
  /** Monotonic load sequence: guards against a stale fileId's async load resolving late. */
  const loadSeqRef = useRef(0);

  const searchActive = searchOpen && searchQuery.trim().length >= 2;

  const devicePixelRatio = useMemo(
    () =>
      typeof window !== "undefined"
        ? Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO)
        : 1,
    []
  );

  // For Download / Print (open in a tab).
  const sourceUrl = blobUrl;

  // Reset per-file UI state when the file changes.
  useEffect(() => {
    setPendingSnapshot(null);
    setMode("cursor-text");
    setZoomScale(ZOOM_DEFAULT);
    setCurrentPage(1);
    setRotation(0);
    setSearchOpen(false);
    setSearchQuery("");
    setSearchMatches([]);
    setSearchActiveIdx(0);
    setAspects({});
    setPageScales({});
    setPageWindow({ start: 1, end: 1 + WINDOW_OVERSCAN });
    lastAspectRef.current = null;
    pageWrapperRefs.current = {};
    pageCanvasRefs.current = {};
  }, [fileId]);

  // Download the document once into an in-memory blob. Seq-guarded so a
  // stale file's download can't clobber the current one.
  const loadBlob = useCallback(async () => {
    const seq = loadSeqRef.current;
    try {
      const buffer = await apiDownloadDocument(workspaceId, fileId);
      if (loadSeqRef.current !== seq) return;
      const blob = new Blob([buffer], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = url;
      setBlobUrl(url);
      setError(null);
    } catch {
      if (loadSeqRef.current === seq) {
        // Walk H9 — plain words, not the server's code ("document_download_requires_gcs").
        setError("Couldn't open this file.");
      }
    }
  }, [workspaceId, fileId]);

  // Load (or reload, via reloadKey) the document bytes.
  useEffect(() => {
    ++loadSeqRef.current;
    setBlobUrl(null);
    setError(null);
    setPasswordProtected(false);
    setLoadPct(null);
    void loadBlob();
    return () => {
      // Invalidate in-flight async work for the file we're leaving.
      loadSeqRef.current++;
    };
  }, [workspaceId, fileId, reloadKey, loadBlob]);

  // Revoke the last blob URL on unmount.
  useEffect(
    () => () => {
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
    },
    []
  );

  const onDocumentLoadSuccess = useCallback((pdf: LoadedPdf) => {
    setNumPages(pdf.numPages);
    // Seed the aspect estimate from page 1 so placeholders are correctly
    // sized before any page rasterizes (no scroll jump on first render).
    pdf
      .getPage(1)
      .then((page) => {
        const vp = page.getViewport({ scale: 1 });
        if (vp.width > 0) {
          const aspect = vp.height / vp.width;
          lastAspectRef.current = aspect;
          setAspects((prev) => (prev[1] === aspect ? prev : { ...prev, 1: aspect }));
        }
      })
      .catch(() => {
        /* non-fatal — fall back to the default aspect for placeholders. */
      });
  }, []);

  const onDocumentLoadError = useCallback((err: Error) => {
    if (/password/i.test(err?.message ?? "")) {
      setPasswordProtected(true);
      return;
    }
    setError(err.message || "Failed to render PDF");
  }, []);

  // pdf.js fires this for encrypted PDFs. We deliberately do NOT prompt
  // for a password (we don't want to handle user secrets); we inform.
  const onPassword = useCallback(() => {
    setPasswordProtected(true);
  }, []);

  const onLoadProgress = useCallback(({ loaded, total }: { loaded: number; total: number }) => {
    if (total > 0) setLoadPct(Math.min(100, Math.round((loaded / total) * 100)));
  }, []);

  const handlePageRenderScale = useCallback((pageNumber: number, scale: number) => {
    setPageScales((prev) => (prev[pageNumber] === scale ? prev : { ...prev, [pageNumber]: scale }));
  }, []);

  const handlePageAspect = useCallback((pageNumber: number, aspect: number) => {
    lastAspectRef.current = aspect;
    setAspects((prev) => (prev[pageNumber] === aspect ? prev : { ...prev, [pageNumber]: aspect }));
  }, []);

  const handleSnapshot = useCallback(
    (input: {
      blob: Blob;
      widthPx: number;
      heightPx: number;
      pageNumber: number;
      bboxCss: { x: number; y: number; w: number; h: number };
      caption: string;
    }) => {
      setPendingSnapshot({
        blob: input.blob,
        widthPx: input.widthPx,
        heightPx: input.heightPx,
        caption: input.caption,
        anchor: { left: input.bboxCss.x + input.bboxCss.w + 8, top: input.bboxCss.y },
      });
    },
    []
  );

  const dismissPendingSnapshot = useCallback(() => setPendingSnapshot(null), []);

  const scrollToPage = useCallback((page: number) => {
    const wrapper = pageWrapperRefs.current[page];
    if (!wrapper) return;
    wrapper.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const handlePrev = useCallback(() => {
    if (currentPage <= 1) return;
    scrollToPage(currentPage - 1);
  }, [currentPage, scrollToPage]);

  const handleNext = useCallback(() => {
    if (currentPage >= numPages) return;
    scrollToPage(currentPage + 1);
  }, [currentPage, numPages, scrollToPage]);

  // A citation opened this PDF at a page: land on it once the pages are laid out (item 16).
  const pdfJump = useCitationFocusStore((s) => s.pdfJump);
  const clearPdfJump = useCitationFocusStore((s) => s.clearPdfJump);
  useEffect(() => {
    if (!pdfJump || pdfJump.docId !== fileId || numPages === 0 || isHidden) return;
    const page = Math.min(Math.max(1, pdfJump.page), numPages);
    const raf = requestAnimationFrame(() => {
      const wrapper = pageWrapperRefs.current[page];
      if (wrapper) wrapper.scrollIntoView({ behavior: "auto", block: "start" });
      clearPdfJump(pdfJump.nonce);
    });
    return () => cancelAnimationFrame(raf);
  }, [pdfJump, fileId, numPages, isHidden, clearPdfJump]);

  const handleJumpToPage = useCallback(
    (page: number) => {
      if (page < 1 || page > numPages) return;
      scrollToPage(page);
    },
    [numPages, scrollToPage]
  );

  const handleZoomOut = useCallback(() => setZoomScale((z) => stepZoom(z, "out")), []);
  const handleZoomIn = useCallback(() => setZoomScale((z) => stepZoom(z, "in")), []);
  const handleFit = useCallback(() => setZoomScale(ZOOM_DEFAULT), []);

  const handleFitToWidth = useCallback(() => {
    const node = containerRef.current;
    if (!node) return;
    const containerWidth = node.clientWidth - 32;
    if (containerWidth <= 0) return;
    const targetZoom = containerWidth / PAGE_RENDER_WIDTH;
    setZoomScale(Math.min(2.0, Math.max(0.5, targetZoom)));
  }, []);

  const handleRotate = useCallback(() => {
    setRotation((prev) => ((prev + 90) % 360) as Rotation);
  }, []);

  const handleSearchOpen = useCallback(() => setSearchOpen(true), []);
  const handleSearchClose = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
  }, []);

  const handleDownload = useCallback(() => {
    if (!sourceUrl) return;
    const a = document.createElement("a");
    a.href = sourceUrl;
    a.download = fileName || "document.pdf";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }, [sourceUrl, fileName]);

  const handlePrint = useCallback(() => {
    if (!sourceUrl) return;
    const printWindow = window.open(sourceUrl, "_blank");
    if (!printWindow) return;
    printWindow.addEventListener("load", () => {
      printWindow.focus();
      printWindow.print();
    });
  }, [sourceUrl]);

  const registerPageWrapper = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) {
      pageWrapperRefs.current[pageNumber] = el;
    } else {
      delete pageWrapperRefs.current[pageNumber];
    }
  }, []);

  // One IntersectionObserver drives BOTH the current-page indicator AND
  // the mount window. Page wrappers always render (placeholders for
  // unmounted pages), so every page is observable + geometry is stable.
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
      {
        root,
        // Pre-load pages just before they scroll into view.
        rootMargin: "200px 0px",
        threshold: [0, 0.1, 0.25, 0.5, 0.75, 1],
      }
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

  // Keyboard: Ctrl/Cmd + =, -, 0, F — scoped to the viewer container.
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const handler = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        setZoomScale((z) => stepZoom(z, "in"));
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        setZoomScale((z) => stepZoom(z, "out"));
      } else if (e.key === "0") {
        e.preventDefault();
        setZoomScale(ZOOM_DEFAULT);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    node.addEventListener("keydown", handler);
    return () => node.removeEventListener("keydown", handler);
  }, []);

  // Text-layer search highlighter. An active query mounts ALL pages
  // (searchActive → shouldMountPage true) so every page's text layer
  // exists to search. NOT re-run on zoom (spans reposition via CSS).
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const HIGHLIGHT_CLASS = "pdf-search-match";
    const ACTIVE_CLASS = "pdf-search-match--active";

    const prior = root.querySelectorAll(`.${HIGHLIGHT_CLASS}`);
    prior.forEach((el) => {
      el.classList.remove(HIGHLIGHT_CLASS);
      el.classList.remove(ACTIVE_CLASS);
    });

    if (!searchOpen || !searchQuery.trim()) {
      setSearchMatches([]);
      setSearchActiveIdx(0);
      return;
    }
    const needle = searchQuery.trim().toLowerCase();
    if (needle.length < 2) {
      setSearchMatches([]);
      setSearchActiveIdx(0);
      return;
    }

    const spans = root.querySelectorAll<HTMLElement>(
      ".react-pdf__Page__textContent span, .textLayer span"
    );
    const hits: HTMLElement[] = [];
    spans.forEach((span) => {
      const text = span.textContent?.toLowerCase() ?? "";
      if (text && text.includes(needle)) {
        span.classList.add(HIGHLIGHT_CLASS);
        hits.push(span);
      }
    });

    setSearchMatches(hits);
    setSearchActiveIdx((prev) => (prev >= hits.length ? 0 : prev));
  }, [searchQuery, searchOpen, numPages, rotation, pageWindow]);

  useEffect(() => {
    if (searchMatches.length === 0) return;
    const ACTIVE_CLASS = "pdf-search-match--active";
    searchMatches.forEach((el) => el.classList.remove(ACTIVE_CLASS));
    const active = searchMatches[searchActiveIdx];
    if (active) {
      active.classList.add(ACTIVE_CLASS);
      active.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [searchActiveIdx, searchMatches]);

  const handleSearchNext = useCallback(() => {
    setSearchActiveIdx((prev) =>
      searchMatches.length === 0 ? 0 : (prev + 1) % searchMatches.length
    );
  }, [searchMatches.length]);

  const handleSearchPrev = useCallback(() => {
    setSearchActiveIdx((prev) =>
      searchMatches.length === 0 ? 0 : (prev - 1 + searchMatches.length) % searchMatches.length
    );
  }, [searchMatches.length]);

  // ── Terminal states ──────────────────────────────────────────────
  if (error) {
    return (
      <div
        data-testid="pdf-viewer"
        className="flex-1 flex flex-col items-center justify-center gap-3 bg-paper-cream"
      >
        <AlertCircle size={24} className="text-semantic-error" />
        <p className="text-[13px] text-ink-medium max-w-sm text-center px-4">{error}</p>
        <button
          type="button"
          onClick={() => setReloadKey((k) => k + 1)}
          className="rounded border border-ink-light px-3 py-1 text-[13px] text-ink-medium hover:bg-paper-sand"
        >
          Retry
        </button>
      </div>
    );
  }

  if (passwordProtected) {
    return (
      <div
        data-testid="pdf-viewer"
        className="flex-1 flex flex-col items-center justify-center gap-2 bg-paper-cream text-ink-medium"
      >
        <Lock size={22} className="text-ink-light" />
        <p className="text-[13px]">This PDF is password-protected and can&apos;t be opened here.</p>
        <p className="text-[12px] text-ink-light">Remove the password and re-upload to view it.</p>
      </div>
    );
  }

  // Mount the viewer chrome (mode toolbar + frame) immediately, even
  // before the bytes arrive — the surface never flashes a chrome-less
  // spinner and the toolbar is present the moment the doc opens. The
  // content area below shows download/parse progress until page 1
  // rasterizes.
  return (
    <div data-testid="pdf-viewer" className="flex-1 flex flex-col overflow-hidden bg-paper-cream">
      <style>{`
        [data-testid="pdf-viewer"] .pdf-search-match {
          background-color: rgba(251, 191, 36, 0.45);
        }
        [data-testid="pdf-viewer"] .pdf-search-match--active {
          background-color: rgba(245, 158, 11, 0.75);
          outline: 1px solid rgba(180, 83, 9, 0.7);
        }
      `}</style>
      <div
        ref={containerRef}
        tabIndex={-1}
        className="flex-1 overflow-auto relative outline-none"
        style={{ overscrollBehavior: "contain" }}
      >
        <PdfModeToolbar mode={mode} onChange={setMode} />
        <PdfSelectionToolbar containerRef={containerRef} fileName={fileName} />

        {pendingSnapshot && (
          <PdfSnapshotPreview
            blob={pendingSnapshot.blob}
            widthPx={pendingSnapshot.widthPx}
            heightPx={pendingSnapshot.heightPx}
            caption={pendingSnapshot.caption}
            anchor={pendingSnapshot.anchor}
            onDismiss={dismissPendingSnapshot}
          />
        )}

        {!blobUrl ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-ink-light">
            <Loader2 size={20} className="animate-spin" />
            <span className="text-[12px] font-mono">
              {loadPct !== null ? `Loading ${loadPct}%` : "Loading…"}
            </span>
          </div>
        ) : (
          <Document
            file={blobUrl}
            onLoadSuccess={onDocumentLoadSuccess}
            onLoadError={onDocumentLoadError}
            onLoadProgress={onLoadProgress}
            onPassword={onPassword}
            loading={
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-ink-light">
                <Loader2 size={20} className="animate-spin" />
                <span className="text-[12px] font-mono">
                  {loadPct !== null ? `Loading ${loadPct}%` : "Loading…"}
                </span>
              </div>
            }
          >
            {Array.from({ length: numPages }, (_, i) => {
              const pageNumber = i + 1;
              const mounted = shouldMountPage(pageNumber, {
                isHidden,
                searchActive,
                window: pageWindow,
              });
              const aspect = aspects[pageNumber] ?? lastAspectRef.current ?? undefined;
              return (
                <PdfPage
                  key={i}
                  pageNumber={pageNumber}
                  mounted={mounted}
                  aspect={aspect}
                  pageScale={pageScales[pageNumber]}
                  fileName={fileName}
                  pageCanvasRefs={pageCanvasRefs}
                  onRenderScale={handlePageRenderScale}
                  onAspect={handlePageAspect}
                  mode={mode}
                  onSnapshot={handleSnapshot}
                  zoomScale={zoomScale}
                  rotation={rotation}
                  devicePixelRatio={devicePixelRatio}
                  registerPageWrapper={registerPageWrapper}
                />
              );
            })}
          </Document>
        )}
      </div>

      {numPages > 0 && (
        <PdfViewerFooter
          currentPage={currentPage}
          numPages={numPages}
          zoomScale={zoomScale}
          onPrev={handlePrev}
          onNext={handleNext}
          onJumpToPage={handleJumpToPage}
          onZoomOut={handleZoomOut}
          onZoomIn={handleZoomIn}
          onFit={handleFit}
          onDownload={handleDownload}
          onPrint={handlePrint}
          onFitToWidth={handleFitToWidth}
          onRotate={handleRotate}
          onSearch={handleSearchOpen}
          searchBar={
            searchOpen
              ? {
                  query: searchQuery,
                  onChange: setSearchQuery,
                  onClose: handleSearchClose,
                  matchCount: searchMatches.length,
                  activeMatch: searchActiveIdx,
                  onNext: handleSearchNext,
                  onPrev: handleSearchPrev,
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

/**
 * Per-page wrapper. The OUTER wrapper always renders (ref +
 * data-page-number) so the IntersectionObserver + scroll-to-page work
 * for every page. The heavy <Page> only mounts when `mounted` (inside
 * the window, during search, and not in a hidden tab); otherwise a
 * placeholder holds the page's estimated height so scroll position is
 * stable as pages mount/unmount.
 */
function PdfPage({
  pageNumber,
  mounted,
  aspect,
  pageScale,
  fileName,
  pageCanvasRefs,
  onRenderScale,
  onAspect,
  mode,
  onSnapshot,
  zoomScale,
  rotation,
  devicePixelRatio,
  registerPageWrapper,
}: {
  pageNumber: number;
  mounted: boolean;
  aspect: number | undefined;
  pageScale: number | undefined;
  fileName: string;
  pageCanvasRefs: React.MutableRefObject<Record<number, HTMLCanvasElement | null>>;
  onRenderScale: (pageNumber: number, scale: number) => void;
  onAspect: (pageNumber: number, aspect: number) => void;
  mode: PdfMode;
  onSnapshot: (input: {
    blob: Blob;
    widthPx: number;
    heightPx: number;
    pageNumber: number;
    bboxCss: { x: number; y: number; w: number; h: number };
    caption: string;
  }) => void;
  zoomScale: number;
  rotation: Rotation;
  devicePixelRatio: number;
  registerPageWrapper: (pageNumber: number, el: HTMLDivElement | null) => void;
}) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [canvasDims, setCanvasDims] = useState<{ w: number; h: number } | null>(null);

  const setWrapperRef = useCallback(
    (el: HTMLDivElement | null) => {
      wrapperRef.current = el;
      registerPageWrapper(pageNumber, el);
    },
    [pageNumber, registerPageWrapper]
  );

  // When a page unmounts (scrolls out / tab hidden), drop its canvas ref
  // + dims so a stale canvas can't be read after pdf.js frees it.
  useEffect(() => {
    if (!mounted) {
      pageCanvasRefs.current[pageNumber] = null;
      canvasRef.current = null;
      setCanvasDims(null);
    }
  }, [mounted, pageNumber, pageCanvasRefs]);

  const displayWidth = PAGE_RENDER_WIDTH * zoomScale;
  const estimatedHeight = estimatePageHeight(displayWidth, aspect ?? Number.NaN, rotation);
  const boxHeight = canvasDims?.h ?? estimatedHeight;
  const boxWidth = canvasDims?.w ?? displayWidth;

  return (
    <div
      ref={setWrapperRef}
      data-testid={`pdf-page-wrapper-${pageNumber}`}
      data-page-number={pageNumber}
      className="relative flex justify-center py-2 min-w-fit"
    >
      <div className="relative" style={{ width: boxWidth, height: boxHeight }}>
        {mounted ? (
          <>
            <Page
              pageNumber={pageNumber}
              renderTextLayer={true}
              renderAnnotationLayer={false}
              className="shadow-elevation-1 border border-paper-parchment"
              width={displayWidth}
              rotate={rotation}
              devicePixelRatio={devicePixelRatio}
              loading={
                <div
                  className="h-full w-full animate-pulse bg-paper-parchment/40"
                  aria-hidden="true"
                />
              }
              onRenderSuccess={(page: {
                width: number;
                height: number;
                originalWidth: number;
                originalHeight: number;
              }) => {
                const scale = page.width / page.originalWidth;
                onRenderScale(pageNumber, scale);
                if (page.originalWidth > 0) {
                  onAspect(pageNumber, page.originalHeight / page.originalWidth);
                }
                setCanvasDims((prev) =>
                  prev && prev.w === page.width && prev.h === page.height
                    ? prev
                    : { w: page.width, h: page.height }
                );
                const canvas = wrapperRef.current?.querySelector(
                  "canvas.react-pdf__Page__canvas"
                ) as HTMLCanvasElement | null;
                canvasRef.current = canvas;
                pageCanvasRefs.current[pageNumber] = canvas;
              }}
            />
            {mode !== "cursor-text" && pageScale !== undefined && canvasDims && (
              <PdfRegionSelector
                pageNumber={pageNumber}
                pageScale={pageScale}
                canvasRef={canvasRef}
                wrapperRef={wrapperRef}
                mode={mode}
                fileName={fileName}
                onSnapshot={onSnapshot}
              />
            )}
          </>
        ) : (
          <div
            data-testid={`pdf-page-placeholder-${pageNumber}`}
            className="h-full w-full border border-paper-parchment bg-paper-white/40"
            aria-hidden="true"
          />
        )}
      </div>
    </div>
  );
}
