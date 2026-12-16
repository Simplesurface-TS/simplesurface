// @vitest-environment jsdom

/**
 * Click-a-PDF-link intercept tests (Sprint 3, Work Item A).
 *
 * Covers: extension-based PDF detection (`looksLikePdfUrl`), the
 * happy path (fetch → store → open the new doc's tab), and every
 * honest-failure path (not-a-PDF, oversize, SSRF-blocked, network
 * error) falling back to `window.open` with a SPECIFIC toast — never
 * a generic message, never a silent no-op.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toastMock = vi.hoisted(() => ({
  loading: vi.fn(() => "toast-id"),
  dismiss: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@simplesurface/ui", () => ({ toast: toastMock }));

const { createDocumentFromUrlMock, openTabMock, activeWorkspaceId } = vi.hoisted(() => ({
  createDocumentFromUrlMock: vi.fn(),
  openTabMock: vi.fn(),
  activeWorkspaceId: { current: "ws_test" as string | undefined },
}));

vi.mock("@/lib/document-store", () => ({
  useDocumentStore: {
    getState: () => ({ createDocumentFromUrl: createDocumentFromUrlMock }),
  },
}));

vi.mock("@/lib/workspace-store", () => ({
  useWorkspaceStore: {
    getState: () => ({
      activeWorkspace: activeWorkspaceId.current ? { id: activeWorkspaceId.current } : null,
      openTab: openTabMock,
    }),
  },
}));

import { looksLikePdfUrl, maybeInterceptPdfLink } from "../pdf-link-intercept";
import { PdfFromUrlError } from "../api";

describe("looksLikePdfUrl", () => {
  it("matches a .pdf path (case-insensitive)", () => {
    expect(looksLikePdfUrl("https://example.com/report.pdf")).toBe(true);
    expect(looksLikePdfUrl("https://example.com/REPORT.PDF")).toBe(true);
  });

  it("matches a .pdf path with a query string", () => {
    expect(looksLikePdfUrl("https://example.com/files/report.pdf?ref=email")).toBe(true);
  });

  it("does not match a non-.pdf path when the query string merely mentions 'pdf'", () => {
    // "pdf" appears in the value but not as a `.pdf`-suffixed filename —
    // stays a heuristic miss, same as before M3-C.
    expect(looksLikePdfUrl("https://example.com/view?topic=pdf-readers")).toBe(false);
  });

  it("does not match a bare webpage URL", () => {
    expect(looksLikePdfUrl("https://example.com/report")).toBe(false);
  });

  // Sprint M3-C (Bundle B) — query-string PDF detection. A download
  // proxy that carries the real filename in a query param, not the
  // pathname, previously fell through to a raw new-tab open.
  it("matches a .pdf filename carried in a query parameter", () => {
    expect(looksLikePdfUrl("https://example.com/download?file=report.pdf")).toBe(true);
  });

  it("matches a .pdf filename in a query parameter regardless of param name", () => {
    expect(looksLikePdfUrl("https://example.com/download?attachment=Annual+Report.pdf")).toBe(true);
  });

  it("matches a nested absolute URL carried in a query parameter", () => {
    expect(
      looksLikePdfUrl(
        "https://cdn.example.com/proxy?url=" +
          encodeURIComponent("https://origin.example.com/files/report.pdf") +
          "&sig=abc"
      )
    ).toBe(true);
  });

  it("still returns false when no query value ends in .pdf", () => {
    expect(looksLikePdfUrl("https://example.com/view?file=report.docx&ref=email")).toBe(false);
  });

  it("returns false (never throws) for an unparseable URL", () => {
    expect(looksLikePdfUrl("not a url at all")).toBe(false);
  });
});

describe("maybeInterceptPdfLink", () => {
  const openSpy = vi.fn();

  beforeEach(() => {
    createDocumentFromUrlMock.mockReset();
    openTabMock.mockReset();
    toastMock.loading.mockClear();
    toastMock.dismiss.mockClear();
    toastMock.success.mockClear();
    toastMock.error.mockClear();
    activeWorkspaceId.current = "ws_test";
    openSpy.mockReset();
    vi.stubGlobal("open", openSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns false and does nothing for a non-PDF URL", async () => {
    const handled = await maybeInterceptPdfLink("https://example.com/report");
    expect(handled).toBe(false);
    expect(createDocumentFromUrlMock).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("returns false when there's no active workspace (falls back to normal nav)", async () => {
    activeWorkspaceId.current = undefined;
    const handled = await maybeInterceptPdfLink("https://example.com/report.pdf");
    expect(handled).toBe(false);
    expect(createDocumentFromUrlMock).not.toHaveBeenCalled();
  });

  it("happy path: creates the doc, opens its tab, and shows a success toast", async () => {
    createDocumentFromUrlMock.mockResolvedValue("new-doc-id");
    const handled = await maybeInterceptPdfLink("https://example.com/report.pdf");

    expect(handled).toBe(true);
    expect(createDocumentFromUrlMock).toHaveBeenCalledWith("https://example.com/report.pdf");
    expect(openTabMock).toHaveBeenCalledWith("new-doc-id", "pdf");
    expect(toastMock.success).toHaveBeenCalledWith("PDF added to this workspace");
    expect(toastMock.dismiss).toHaveBeenCalledWith("toast-id");
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("not_a_pdf failure: specific toast + falls back to opening the URL", async () => {
    createDocumentFromUrlMock.mockRejectedValue(
      new PdfFromUrlError("not_a_pdf", "nope", "text/html")
    );
    const handled = await maybeInterceptPdfLink("https://example.com/report.pdf");

    expect(handled).toBe(true);
    expect(openTabMock).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    const message = toastMock.error.mock.calls[0][0] as string;
    expect(message).toContain("isn't a PDF");
    expect(message).toContain("text/html");
    expect(openSpy).toHaveBeenCalledWith(
      "https://example.com/report.pdf",
      "_blank",
      "noopener,noreferrer"
    );
  });

  it("oversize failure: specific toast + falls back", async () => {
    createDocumentFromUrlMock.mockRejectedValue(
      new PdfFromUrlError("file_exceeds_upload_limit", "too big")
    );
    await maybeInterceptPdfLink("https://example.com/report.pdf");

    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("30 MB"));
    expect(openSpy).toHaveBeenCalled();
  });

  it("SSRF-blocked failure: specific toast + falls back", async () => {
    createDocumentFromUrlMock.mockRejectedValue(new PdfFromUrlError("ssrf_blocked", "blocked"));
    await maybeInterceptPdfLink("https://example.com/report.pdf");

    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("can't safely fetch"));
    expect(openSpy).toHaveBeenCalled();
  });

  it("rate-limit failure: specific toast + falls back", async () => {
    createDocumentFromUrlMock.mockRejectedValue(
      new PdfFromUrlError("pdf_fetch_rate_limit_exceeded", "too many")
    );
    await maybeInterceptPdfLink("https://example.com/report.pdf");

    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("Too many PDF fetches"));
    expect(openSpy).toHaveBeenCalled();
  });

  it("generic network error: specific (non-generic-looking) toast + falls back", async () => {
    createDocumentFromUrlMock.mockRejectedValue(new Error("Failed to fetch"));
    await maybeInterceptPdfLink("https://example.com/report.pdf");

    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("Failed to fetch"));
    expect(openSpy).toHaveBeenCalled();
  });

  it("never leaves the user stuck: every failure path calls window.open as a fallback", async () => {
    const codes = [
      "not_a_pdf",
      "file_exceeds_upload_limit",
      "ssrf_blocked",
      "egress_blocked",
      "pdf_fetch_rate_limit_exceeded",
      "too_many_redirects",
      "timeout",
      "fetch_failed",
    ];
    for (const code of codes) {
      openSpy.mockClear();
      toastMock.error.mockClear();
      createDocumentFromUrlMock.mockRejectedValue(new PdfFromUrlError(code, "x"));
      await maybeInterceptPdfLink("https://example.com/report.pdf");
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(toastMock.error).toHaveBeenCalledTimes(1);
    }
  });
});
