// @vitest-environment jsdom
/**
 * Q16 — openSourceInPane mint-on-click branch logic.
 *
 * Flag OFF (default): any by-url miss opens a new tab, no mint, no toast
 * (byte-for-byte today's behaviour). Flag ON: a 404 mints the row and opens
 * it in-pane; a failed mint or a non-404 error toasts and falls back to a new
 * tab (never silent).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiFetch = vi.fn();
const setActiveSourceId = vi.fn();
const replaceCachedSource = vi.fn();
const toastError = vi.fn();
const openTab = vi.fn();
const switchTo = vi.fn();
const setDocPanelOpen = vi.fn();
let docsById: Record<string, { id: string; format: string; title?: string; mimeType?: string }> =
  {};
let activeWorkspaceId: string | null = "ws-1";

vi.mock("../../../lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
vi.mock("../../../lib/workspace-store", () => ({
  useWorkspaceStore: {
    getState: () => ({
      activeWorkspace: activeWorkspaceId ? { id: activeWorkspaceId } : null,
      setActiveSourceId,
      openTab,
      setDocPanelOpen,
    }),
  },
}));
vi.mock("../../../lib/document-store", () => ({
  useDocumentStore: { getState: () => ({ docsById, switchTo }) },
}));
vi.mock("../hooks/useSourceById", () => ({
  replaceCachedSource: (...a: unknown[]) => replaceCachedSource(...a),
}));
vi.mock("@simplesurface/ui", () => ({ toast: { error: (...a: unknown[]) => toastError(...a) } }));

// Sprint 3 (Work Item A) — the shared PDF-interception choke point. Returns
// true when it handled a PDF url (caller must early-return), false otherwise.
const maybeInterceptPdfLink = vi.fn();
vi.mock("../../../lib/pdf-link-intercept", () => ({
  maybeInterceptPdfLink: (...a: unknown[]) => maybeInterceptPdfLink(...a),
}));

import { openSourceInPane } from "../open-source";

const ROW = { id: "src-uuid", reference: { url: "https://x.test" } };
function notFound() {
  const e = new Error("HTTP 404") as Error & { status: number };
  e.status = 404;
  return e;
}

describe("openSourceInPane", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    activeWorkspaceId = "ws-1";
    delete process.env.NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK;
    // Default: not a PDF → fall through to the normal source-pane flow.
    maybeInterceptPdfLink.mockResolvedValue(false);
    vi.stubGlobal("open", vi.fn());
  });
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK;
    vi.unstubAllGlobals();
  });

  it("an attached workspace file opens as its document tab, never the pane or a new tab", async () => {
    docsById = {
      "doc-1": { id: "doc-1", format: "pdf" },
      "doc-2": { id: "doc-2", format: "other" },
    };
    await openSourceInPane("document://doc-1");
    expect(openTab).toHaveBeenCalledWith("doc-1", "pdf");
    await openSourceInPane("document://doc-2");
    expect(switchTo).toHaveBeenCalledWith("doc-2");
    expect(setDocPanelOpen).toHaveBeenCalledWith(true);
    expect(apiFetch).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it("an attached CSV or text file opens as its own tab, like a PDF", async () => {
    docsById = {
      "doc-csv": { id: "doc-csv", format: "other", title: "Orbit price list.csv" },
      "doc-md": { id: "doc-md", format: "other", title: "Notes", mimeType: "text/markdown" },
      "doc-zip": {
        id: "doc-zip",
        format: "other",
        title: "bundle.zip",
        mimeType: "application/zip",
      },
    };
    await openSourceInPane("document://doc-csv");
    expect(openTab).toHaveBeenCalledWith("doc-csv", "other");
    await openSourceInPane("document://doc-md");
    expect(openTab).toHaveBeenCalledWith("doc-md", "other");
    expect(switchTo).not.toHaveBeenCalled();

    // A file with no plain view keeps opening in the document panel.
    await openSourceInPane("document://doc-zip");
    expect(openTab).toHaveBeenCalledTimes(2);
    expect(switchTo).toHaveBeenCalledWith("doc-zip");
    expect(setDocPanelOpen).toHaveBeenCalledWith(true);
  });

  it("an attached file no longer in the workspace says so", async () => {
    docsById = {};
    await openSourceInPane("document://gone");
    expect(toastError).toHaveBeenCalledWith("That file is no longer in this workspace.");
    expect(openTab).not.toHaveBeenCalled();
  });

  it("a PDF url is intercepted (viewer flow) — never hits the source-pane path", async () => {
    maybeInterceptPdfLink.mockResolvedValueOnce(true);
    await openSourceInPane("https://x.test/report.pdf");
    expect(maybeInterceptPdfLink).toHaveBeenCalledWith("https://x.test/report.pdf", {});
    // Early return: no by-url resolve, no pane open, no new tab from THIS helper
    // (maybeInterceptPdfLink owns the viewer open + any fallback).
    expect(apiFetch).not.toHaveBeenCalled();
    expect(setActiveSourceId).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it("a non-PDF url falls through to the normal source-pane flow", async () => {
    // maybeInterceptPdfLink resolves false (default) → pane flow runs.
    apiFetch.mockResolvedValueOnce(ROW);
    await openSourceInPane("https://x.test");
    expect(maybeInterceptPdfLink).toHaveBeenCalledWith("https://x.test", {});
    expect(setActiveSourceId).toHaveBeenCalledWith("src-uuid");
  });

  it("an attached image opens in-pane from its mint, even with the flag off, never in a new tab", async () => {
    const url = "attachment://run-1/msg-1/1";
    apiFetch.mockResolvedValueOnce({
      id: "img-row",
      reference: { note: "Bar chart.", url, kind: "image" },
    });
    await openSourceInPane(url);
    expect(maybeInterceptPdfLink).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith(
      "/workspaces/ws-1/sources",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ url }) })
    );
    expect(setActiveSourceId).toHaveBeenCalledWith("img-row");
    expect(window.open).not.toHaveBeenCalled();
  });

  it("an attached image that cannot be opened toasts instead of opening a tab", async () => {
    apiFetch.mockRejectedValueOnce(notFound());
    await openSourceInPane("attachment://run-1/msg-1/2");
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(window.open).not.toHaveBeenCalled();
  });

  it("opens in-pane when by-url resolves (flag off)", async () => {
    apiFetch.mockResolvedValueOnce(ROW);
    await openSourceInPane("https://x.test");
    expect(setActiveSourceId).toHaveBeenCalledWith("src-uuid");
    expect(window.open).not.toHaveBeenCalled();
  });

  it("flag OFF: a by-url 404 opens a new tab, no mint, no toast", async () => {
    apiFetch.mockRejectedValueOnce(notFound());
    await openSourceInPane("https://x.test");
    expect(apiFetch).toHaveBeenCalledTimes(1); // no mint POST
    expect(setActiveSourceId).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(window.open).toHaveBeenCalledWith("https://x.test", "_blank", "noopener,noreferrer");
  });

  it("flag ON: a 404 mints the row and opens it in-pane", async () => {
    process.env.NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK = "1";
    apiFetch.mockRejectedValueOnce(notFound()).mockResolvedValueOnce(ROW);
    await openSourceInPane("https://x.test");
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(apiFetch.mock.calls[1][0]).toBe("/workspaces/ws-1/sources");
    expect(apiFetch.mock.calls[1][1]).toMatchObject({ method: "POST" });
    expect(setActiveSourceId).toHaveBeenCalledWith("src-uuid");
    expect(window.open).not.toHaveBeenCalled();
  });

  it("flag ON: a failed mint toasts and falls back to a new tab", async () => {
    process.env.NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK = "1";
    apiFetch.mockRejectedValueOnce(notFound()).mockRejectedValueOnce(new Error("403"));
    await openSourceInPane("https://x.test");
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(window.open).toHaveBeenCalledWith("https://x.test", "_blank", "noopener,noreferrer");
  });

  it("flag ON: a non-404 error toasts and falls back to a new tab (no mint)", async () => {
    process.env.NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK = "1";
    const e = new Error("HTTP 500") as Error & { status: number };
    e.status = 500;
    apiFetch.mockRejectedValueOnce(e);
    await openSourceInPane("https://x.test");
    expect(apiFetch).toHaveBeenCalledTimes(1); // no mint POST on non-404
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(window.open).toHaveBeenCalledWith("https://x.test", "_blank", "noopener,noreferrer");
  });
});
