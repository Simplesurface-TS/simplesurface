// @vitest-environment jsdom

/**
 * Wave 2.6 — PdfViewerFooter tests.
 *
 * The footer is a pure presentational component (state lives in
 * the parent PdfViewer). Tests cover the chrome's behavior in
 * isolation:
 *
 *  - Zoom step math (ZOOM_STEPS sequence + endpoint clamps)
 *  - Fit callback fires onFit
 *  - Prev/Next button disabled states at page 1 / numPages
 *  - Page-jump input validates the 1..numPages range
 *  - Page-jump commits on Enter, commits on blur, reverts on
 *    invalid input
 *  - Display label tracks zoomScale (50% / 100% / 200%)
 *
 * IntersectionObserver-driven currentPage updates live in the
 * parent PdfViewer; jsdom doesn't ship IntersectionObserver, and
 * mocking it cleanly inside a render of the parent (which also
 * loads a PDF over the network) wasn't worth fighting for this
 * wave. The footer exercises the same `setCurrentPage` path on
 * every page-jump call, so all the user-facing transitions are
 * covered here.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import {
  PdfViewerFooter,
  ZOOM_STEPS,
  ZOOM_MIN,
  ZOOM_MAX,
  ZOOM_DEFAULT,
  stepZoom,
} from "../pdf-viewer-footer";

afterEach(() => {
  cleanup();
});

function noop() {}

function renderFooter(overrides: Partial<React.ComponentProps<typeof PdfViewerFooter>> = {}) {
  const callbacks = {
    onPrev: vi.fn(),
    onNext: vi.fn(),
    onJumpToPage: vi.fn(),
    onZoomOut: vi.fn(),
    onZoomIn: vi.fn(),
    onFit: vi.fn(),
    onDownload: vi.fn(),
    onPrint: vi.fn(),
  };
  const props: React.ComponentProps<typeof PdfViewerFooter> = {
    currentPage: 1,
    numPages: 10,
    zoomScale: ZOOM_DEFAULT,
    ...callbacks,
    ...overrides,
  };
  const utils = render(<PdfViewerFooter {...props} />);
  return { ...utils, ...callbacks };
}

describe("stepZoom — zoom math", () => {
  it("steps through ZOOM_STEPS sequence on zoom in", () => {
    let z = ZOOM_MIN;
    const path: number[] = [z];
    for (let i = 0; i < ZOOM_STEPS.length + 2; i++) {
      z = stepZoom(z, "in");
      path.push(z);
    }
    // Should reach ZOOM_MAX and clamp there (extra steps no-op).
    expect(path[ZOOM_STEPS.length - 1]).toBe(ZOOM_MAX);
    expect(path[path.length - 1]).toBe(ZOOM_MAX);
  });

  it("steps through ZOOM_STEPS sequence on zoom out", () => {
    let z = ZOOM_MAX;
    const path: number[] = [z];
    for (let i = 0; i < ZOOM_STEPS.length + 2; i++) {
      z = stepZoom(z, "out");
      path.push(z);
    }
    expect(path[ZOOM_STEPS.length - 1]).toBe(ZOOM_MIN);
    expect(path[path.length - 1]).toBe(ZOOM_MIN);
  });

  it("no-ops on zoom-out at the floor (0.5)", () => {
    expect(stepZoom(ZOOM_MIN, "out")).toBe(ZOOM_MIN);
  });

  it("no-ops on zoom-in at the ceiling (2.0)", () => {
    expect(stepZoom(ZOOM_MAX, "in")).toBe(ZOOM_MAX);
  });

  it("steps 1.0 → 1.25 on zoom in", () => {
    expect(stepZoom(1.0, "in")).toBe(1.25);
  });

  it("steps 1.0 → 0.75 on zoom out", () => {
    expect(stepZoom(1.0, "out")).toBe(0.75);
  });
});

describe("PdfViewerFooter — render + initial state", () => {
  it("renders the footer chrome with prev/next, page input, fit, and zoom controls", () => {
    renderFooter();
    expect(screen.getByTestId("pdf-viewer-footer")).toBeTruthy();
    expect(screen.getByTestId("pdf-page-prev")).toBeTruthy();
    expect(screen.getByTestId("pdf-page-next")).toBeTruthy();
    expect(screen.getByTestId("pdf-page-input")).toBeTruthy();
    expect(screen.getByTestId("pdf-zoom-fit")).toBeTruthy();
    expect(screen.getByTestId("pdf-zoom-out")).toBeTruthy();
    expect(screen.getByTestId("pdf-zoom-in")).toBeTruthy();
    expect(screen.getByTestId("pdf-zoom-label").textContent).toBe("100%");
  });

  it("renders zoom label at 50% / 100% / 200% reflecting zoomScale", () => {
    const { rerender } = renderFooter({ zoomScale: 0.5 });
    expect(screen.getByTestId("pdf-zoom-label").textContent).toBe("50%");
    rerender(
      <PdfViewerFooter
        currentPage={1}
        numPages={10}
        zoomScale={2.0}
        onPrev={noop}
        onNext={noop}
        onJumpToPage={noop}
        onZoomOut={noop}
        onZoomIn={noop}
        onFit={noop}
      />
    );
    expect(screen.getByTestId("pdf-zoom-label").textContent).toBe("200%");
  });

  it("renders '… of {numPages}'", () => {
    renderFooter({ numPages: 42 });
    expect(screen.getByText(/of 42/)).toBeTruthy();
  });
});

describe("PdfViewerFooter — page navigation", () => {
  it("disables Prev at page 1, enables Next", () => {
    renderFooter({ currentPage: 1, numPages: 10 });
    expect((screen.getByTestId("pdf-page-prev") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("pdf-page-next") as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables Next at numPages, enables Prev", () => {
    renderFooter({ currentPage: 10, numPages: 10 });
    expect((screen.getByTestId("pdf-page-prev") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("pdf-page-next") as HTMLButtonElement).disabled).toBe(true);
  });

  it("fires onPrev / onNext on click", () => {
    const { onPrev, onNext } = renderFooter({ currentPage: 5, numPages: 10 });
    fireEvent.click(screen.getByTestId("pdf-page-prev"));
    fireEvent.click(screen.getByTestId("pdf-page-next"));
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("a disabled prev/next button does not fire its callback", () => {
    const { onPrev } = renderFooter({ currentPage: 1, numPages: 10 });
    fireEvent.click(screen.getByTestId("pdf-page-prev"));
    expect(onPrev).not.toHaveBeenCalled();
  });
});

describe("PdfViewerFooter — zoom controls", () => {
  it("fires onFit on click", () => {
    const { onFit } = renderFooter({ zoomScale: 1.5 });
    fireEvent.click(screen.getByTestId("pdf-zoom-fit"));
    expect(onFit).toHaveBeenCalledTimes(1);
  });

  it("fires onZoomIn / onZoomOut on click", () => {
    const { onZoomIn, onZoomOut } = renderFooter({ zoomScale: 1.0 });
    fireEvent.click(screen.getByTestId("pdf-zoom-in"));
    fireEvent.click(screen.getByTestId("pdf-zoom-out"));
    expect(onZoomIn).toHaveBeenCalledTimes(1);
    expect(onZoomOut).toHaveBeenCalledTimes(1);
  });

  it("disables zoom-out at ZOOM_MIN (0.5)", () => {
    renderFooter({ zoomScale: ZOOM_MIN });
    expect((screen.getByTestId("pdf-zoom-out") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("pdf-zoom-in") as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables zoom-in at ZOOM_MAX (2.0)", () => {
    renderFooter({ zoomScale: ZOOM_MAX });
    expect((screen.getByTestId("pdf-zoom-in") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("pdf-zoom-out") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("PdfViewerFooter — download / print", () => {
  it("renders Download + Print buttons with correct aria-label + title", () => {
    renderFooter();
    const download = screen.getByTestId("pdf-download") as HTMLButtonElement;
    const print = screen.getByTestId("pdf-print") as HTMLButtonElement;
    expect(download.getAttribute("aria-label")).toBe("Download PDF");
    expect(download.getAttribute("title")).toBe("Download");
    expect(print.getAttribute("aria-label")).toBe("Print PDF");
    expect(print.getAttribute("title")).toBe("Print");
  });

  it("fires onDownload on click", () => {
    const { onDownload } = renderFooter();
    fireEvent.click(screen.getByTestId("pdf-download"));
    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it("fires onPrint on click", () => {
    const { onPrint } = renderFooter();
    fireEvent.click(screen.getByTestId("pdf-print"));
    expect(onPrint).toHaveBeenCalledTimes(1);
  });

  it("omits Download + Print buttons when callbacks not supplied", () => {
    render(
      <PdfViewerFooter
        currentPage={1}
        numPages={10}
        zoomScale={ZOOM_DEFAULT}
        onPrev={noop}
        onNext={noop}
        onJumpToPage={noop}
        onZoomOut={noop}
        onZoomIn={noop}
        onFit={noop}
      />
    );
    expect(screen.queryByTestId("pdf-download")).toBeNull();
    expect(screen.queryByTestId("pdf-print")).toBeNull();
  });
});

describe("PdfViewerFooter — page-jump input", () => {
  it("commits on Enter with a valid page number", () => {
    const { onJumpToPage } = renderFooter({ currentPage: 1, numPages: 10 });
    const input = screen.getByTestId("pdf-page-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onJumpToPage).toHaveBeenCalledWith(5);
  });

  it("commits on blur with a valid page number", () => {
    const { onJumpToPage } = renderFooter({ currentPage: 1, numPages: 10 });
    const input = screen.getByTestId("pdf-page-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "7" } });
    fireEvent.blur(input);
    expect(onJumpToPage).toHaveBeenCalledWith(7);
  });

  it("rejects 0 (out of range) and reverts to currentPage", () => {
    const { onJumpToPage } = renderFooter({ currentPage: 3, numPages: 10 });
    const input = screen.getByTestId("pdf-page-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.blur(input);
    expect(onJumpToPage).not.toHaveBeenCalled();
    expect(input.value).toBe("3");
  });

  it("rejects numPages+1 (out of range) and reverts to currentPage", () => {
    const { onJumpToPage } = renderFooter({ currentPage: 3, numPages: 10 });
    const input = screen.getByTestId("pdf-page-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "11" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onJumpToPage).not.toHaveBeenCalled();
    expect(input.value).toBe("3");
  });

  it("rejects non-numeric input and reverts to currentPage", () => {
    const { onJumpToPage } = renderFooter({ currentPage: 4, numPages: 10 });
    const input = screen.getByTestId("pdf-page-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.blur(input);
    expect(onJumpToPage).not.toHaveBeenCalled();
    expect(input.value).toBe("4");
  });

  it("syncs input value when currentPage changes externally", () => {
    const { rerender } = renderFooter({ currentPage: 1, numPages: 10 });
    const input = screen.getByTestId("pdf-page-input") as HTMLInputElement;
    expect(input.value).toBe("1");
    rerender(
      <PdfViewerFooter
        currentPage={6}
        numPages={10}
        zoomScale={ZOOM_DEFAULT}
        onPrev={noop}
        onNext={noop}
        onJumpToPage={noop}
        onZoomOut={noop}
        onZoomIn={noop}
        onFit={noop}
      />
    );
    expect((screen.getByTestId("pdf-page-input") as HTMLInputElement).value).toBe("6");
  });

  it("Escape reverts the editing buffer without commit", () => {
    const { onJumpToPage } = renderFooter({ currentPage: 2, numPages: 10 });
    const input = screen.getByTestId("pdf-page-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "9" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onJumpToPage).not.toHaveBeenCalled();
    expect(input.value).toBe("2");
  });
});

describe("PdfViewerFooter — rotate / fit-to-width / search (Sprint 38c)", () => {
  it("omits the new buttons when their callbacks aren't supplied (backwards-compat)", () => {
    renderFooter();
    expect(screen.queryByTestId("pdf-rotate")).toBeNull();
    expect(screen.queryByTestId("pdf-fit-width")).toBeNull();
    expect(screen.queryByTestId("pdf-search")).toBeNull();
  });

  it("renders Rotate when onRotate is supplied + fires the callback", () => {
    const onRotate = vi.fn();
    renderFooter({ onRotate });
    const btn = screen.getByTestId("pdf-rotate") as HTMLButtonElement;
    expect(btn.getAttribute("aria-label")).toBe("Rotate 90 degrees clockwise");
    fireEvent.click(btn);
    expect(onRotate).toHaveBeenCalledTimes(1);
  });

  it("renders Fit-to-width when onFitToWidth is supplied + fires the callback", () => {
    const onFitToWidth = vi.fn();
    renderFooter({ onFitToWidth });
    const btn = screen.getByTestId("pdf-fit-width") as HTMLButtonElement;
    expect(btn.getAttribute("aria-label")).toBe("Fit to width");
    fireEvent.click(btn);
    expect(onFitToWidth).toHaveBeenCalledTimes(1);
  });

  it("renders Search button + fires the open callback", () => {
    const onSearch = vi.fn();
    renderFooter({ onSearch });
    const btn = screen.getByTestId("pdf-search") as HTMLButtonElement;
    expect(btn.getAttribute("title")).toBe("Search (Ctrl+F)");
    fireEvent.click(btn);
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  it("renders the search bar when `searchBar` prop is supplied", () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    const onNext = vi.fn();
    const onPrev = vi.fn();
    renderFooter({
      searchBar: {
        query: "alpha",
        onChange,
        onClose,
        matchCount: 3,
        activeMatch: 0,
        onNext,
        onPrev,
      },
    });
    const bar = screen.getByTestId("pdf-search-bar");
    expect(bar).not.toBeNull();
    const input = screen.getByTestId("pdf-search-input") as HTMLInputElement;
    expect(input.value).toBe("alpha");
    const count = screen.getByTestId("pdf-search-count");
    expect(count.textContent).toBe("1 of 3");
  });

  it("search bar: typing fires onChange + Enter fires onNext + Esc fires onClose", () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    const onNext = vi.fn();
    const onPrev = vi.fn();
    renderFooter({
      searchBar: {
        query: "",
        onChange,
        onClose,
        matchCount: 0,
        activeMatch: 0,
        onNext,
        onPrev,
      },
    });
    const input = screen.getByTestId("pdf-search-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "hello" } });
    expect(onChange).toHaveBeenCalledWith("hello");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onNext).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onPrev).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("search bar: shows '0 results' when query has no matches", () => {
    renderFooter({
      searchBar: {
        query: "nope",
        onChange: noop,
        onClose: noop,
        matchCount: 0,
        activeMatch: 0,
        onNext: noop,
        onPrev: noop,
      },
    });
    expect(screen.getByTestId("pdf-search-count").textContent).toBe("0 results");
  });
});
