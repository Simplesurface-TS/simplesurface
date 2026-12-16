// @vitest-environment jsdom

/**
 * A simpledoc's Download (walk 23 Nov: a simpledoc could not leave the workspace): on its toolbar, PDF or Word, saved
 * under its title; a view-only simpledoc downloads too; a file that can't be made is never saved and says why. The
 * request is GET /documents/:id/download/pdf|docx, and only a real file of that kind is saved.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tiptap/react", () => ({
  useEditorState: ({
    editor,
    selector,
  }: {
    editor: unknown;
    selector: (a: { editor: unknown }) => unknown;
  }) => selector({ editor }),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  API_URL: "https://api.test",
  getActiveClerkToken: vi.fn(async () => "tok"),
}));
vi.mock("@/lib/document-store", () => ({
  useDocumentStore: (sel: (s: unknown) => unknown) =>
    sel({ docsById: { d1: { title: "Harbor: 2025" } } }),
}));

import type { Editor } from "@tiptap/react";
import { SimpleDocToolbar } from "../simpledoc-toolbar";
import { apiDownloadSimpledoc, simpledocFileName } from "@/lib/api-simpledoc-download";

const fakeEditor = {
  can: () => ({ undo: () => true, redo: () => true }),
  isActive: () => false,
  chain: () => ({ focus: () => ({}) }),
  getAttributes: () => ({}),
} as unknown as Editor;

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const fetchMock = vi.fn();
const saved: { href: string; download: string }[] = [];

beforeEach(() => {
  fetchMock.mockReset();
  saved.length = 0;
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = vi.fn(() => "blob:file");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    saved.push({ href: this.href, download: this.download });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const file = (type: string) =>
  new Response(new Uint8Array([37, 80, 68, 70, 45]), {
    status: 200,
    headers: { "content-type": type },
  });

describe("Download on the simpledoc's toolbar", () => {
  it("PDF and Word, each fetched from its own route and saved under the simpledoc's title", async () => {
    render(
      <SimpleDocToolbar editor={fakeEditor} onImageRequest={() => {}} disabled documentId="d1" />
    );
    // A view-only simpledoc (disabled tools) still downloads.
    fireEvent.click(screen.getByTestId("simpledoc-download"));
    fetchMock.mockResolvedValueOnce(file("application/pdf"));
    fireEvent.click(screen.getByTestId("simpledoc-download-pdf"));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.test/documents/d1/download/pdf");
    expect(fetchMock.mock.calls[0]![1]).toEqual({ headers: { Authorization: "Bearer tok" } });
    expect(saved[0]!.download).toBe("Harbor 2025.pdf");

    fireEvent.click(screen.getByTestId("simpledoc-download"));
    fetchMock.mockResolvedValueOnce(file(DOCX));
    fireEvent.click(screen.getByTestId("simpledoc-download-docx"));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(fetchMock.mock.calls[1]![0]).toBe("https://api.test/documents/d1/download/docx");
    expect(saved[1]!.download).toBe("Harbor 2025.docx");
  });

  it("a file that can't be made is never saved: the server's line shows under the menu", async () => {
    render(
      <SimpleDocToolbar
        editor={fakeEditor}
        onImageRequest={() => {}}
        disabled={false}
        documentId="d1"
      />
    );
    fireEvent.click(screen.getByTestId("simpledoc-download"));
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "export_unavailable", message: "Not now." }), {
        status: 503,
        headers: { "content-type": "application/json" },
      })
    );
    fireEvent.click(screen.getByTestId("simpledoc-download-pdf"));
    expect((await screen.findByTestId("simpledoc-download-line")).textContent).toBe("Not now.");
    expect(saved).toHaveLength(0);
  });

  it("no document, no Download (the toolbar outside an open simpledoc)", () => {
    render(<SimpleDocToolbar editor={fakeEditor} onImageRequest={() => {}} disabled={false} />);
    expect(screen.queryByTestId("simpledoc-download")).toBeNull();
  });
});

describe("apiDownloadSimpledoc", () => {
  it("only a real file of the kind asked for: a wrong type or an empty body is refused in our words", async () => {
    fetchMock.mockResolvedValueOnce(file("text/html"));
    await expect(apiDownloadSimpledoc("d1", "pdf")).rejects.toThrow("The PDF couldn't be made");
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([]), { status: 200, headers: { "content-type": DOCX } })
    );
    await expect(apiDownloadSimpledoc("d1", "docx")).rejects.toThrow("The DOCX couldn't");
    // A rate limit's words are not ours: the plain line instead.
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Rate limit exceeded" }), { status: 429 })
    );
    await expect(apiDownloadSimpledoc("d1", "pdf")).rejects.toThrow("The PDF couldn't be made");
  });

  it("names the file for the simpledoc, without characters a file name can't hold", () => {
    expect(simpledocFileName("Harbor: 2025", "pdf")).toBe("Harbor 2025.pdf");
    expect(simpledocFileName("  ", "docx")).toBe("Simpledoc.docx");
  });
});
