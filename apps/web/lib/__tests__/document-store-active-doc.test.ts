// @vitest-environment jsdom

/**
 * document-store — which row becomes `activeDocumentId` after
 * `loadDocuments` (i.e. on a page reload) and after deleting the
 * active doc.
 *
 * Regression guard for the review finding: the selector used a
 * `format === "docx"` check, which
 *   - skipped *past* a leading simple.doc to open an older Word doc, and
 *   - fell through to `docOrder[0]` (a PDF / image preview) when the
 *     only editable doc was a simple.doc.
 * Both mount the wrong viewer on reload. The fix routes through
 * `isDocFormat` (docx | pptx | xlsx | simpledoc).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentApiShape } from "@/lib/api";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, opts?: RequestInit) => apiFetchImpl(path, opts),
  apiDownloadDocument: vi.fn(),
  apiReplaceDocumentContent: vi.fn(),
  apiUploadFile: vi.fn(),
  apiCreateDocumentFromUrl: vi.fn(),
}));

import { useDocumentStore } from "@/lib/document-store";

const ISO = "2026-05-14T00:00:00Z";

function apiDoc(
  id: string,
  format: DocumentApiShape["format"],
  position: number
): DocumentApiShape {
  return {
    id,
    workspaceId: "ws_test",
    title: id,
    format,
    mimeType: "x",
    sizeBytes: 0,
    storagePath: null,
    fileId: null,
    position,
    version: 1,
    createdAt: ISO,
    updatedAt: ISO,
  };
}

beforeEach(() => {
  apiFetchImpl.mockReset();
  useDocumentStore.setState({
    workspaceId: null,
    docsById: {},
    docOrder: [],
    activeDocumentId: null,
    defaultPickedForWorkspaceId: null,
    isLoaded: false,
  });
});

describe("document-store — active doc selection", () => {
  it("loadDocuments opens the simple.doc, not a leading PDF preview", async () => {
    apiFetchImpl.mockResolvedValueOnce([
      apiDoc("pdf_1", "pdf", 0),
      apiDoc("sdoc_1", "simpledoc", 1),
    ]);
    await useDocumentStore.getState().loadDocuments("ws_test");
    expect(useDocumentStore.getState().activeDocumentId).toBe("sdoc_1");
  });

  it("loadDocuments stops at a leading simple.doc instead of hunting for a Word doc", async () => {
    apiFetchImpl.mockResolvedValueOnce([
      apiDoc("sdoc_1", "simpledoc", 0),
      apiDoc("word_1", "docx", 1),
    ]);
    await useDocumentStore.getState().loadDocuments("ws_test");
    expect(useDocumentStore.getState().activeDocumentId).toBe("sdoc_1");
  });

  it("a RE-load of the same workspace keeps the analyst's active document", async () => {
    const docs = [apiDoc("sdoc_1", "simpledoc", 0), apiDoc("word_1", "docx", 1)];
    apiFetchImpl.mockResolvedValue(docs);
    await useDocumentStore.getState().loadDocuments("ws_test");
    useDocumentStore.getState().switchTo("word_1");
    await useDocumentStore.getState().loadDocuments("ws_test");
    // Re-selecting the first document here made DocPanel synthesize a
    // tab the analyst never opened.
    expect(useDocumentStore.getState().activeDocumentId).toBe("word_1");
  });

  it("a re-load keeps 'no document' (the new-document panel) too", async () => {
    apiFetchImpl.mockResolvedValue([apiDoc("sdoc_1", "simpledoc", 0)]);
    await useDocumentStore.getState().loadDocuments("ws_test");
    useDocumentStore.getState().showNewDocument();
    await useDocumentStore.getState().loadDocuments("ws_test");
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
  });

  it("two overlapping loads: the later one keeps what the page chose in between", async () => {
    const docs = [apiDoc("sdoc_1", "simpledoc", 0), apiDoc("word_1", "docx", 1)];
    let releaseSecond: (v: DocumentApiShape[]) => void = () => {};
    apiFetchImpl
      .mockResolvedValueOnce(docs)
      .mockReturnValueOnce(new Promise<DocumentApiShape[]>((r) => (releaseSecond = r)));
    const first = useDocumentStore.getState().loadDocuments("ws_test");
    const second = useDocumentStore.getState().loadDocuments("ws_test");
    await first;
    // The page restores a layout with no tabs → the new-document panel.
    useDocumentStore.getState().showNewDocument();
    releaseSecond(docs);
    await second;
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
  });

  it("a re-load picks a default again when the active document is gone", async () => {
    apiFetchImpl.mockResolvedValueOnce([
      apiDoc("sdoc_1", "simpledoc", 0),
      apiDoc("word_1", "docx", 1),
    ]);
    await useDocumentStore.getState().loadDocuments("ws_test");
    useDocumentStore.getState().switchTo("word_1");
    apiFetchImpl.mockResolvedValueOnce([apiDoc("sdoc_1", "simpledoc", 0)]);
    await useDocumentStore.getState().loadDocuments("ws_test");
    expect(useDocumentStore.getState().activeDocumentId).toBe("sdoc_1");
  });

  it("a different workspace always picks its own default", async () => {
    apiFetchImpl.mockResolvedValueOnce([apiDoc("word_1", "docx", 0)]);
    await useDocumentStore.getState().loadDocuments("ws_test");
    apiFetchImpl.mockResolvedValueOnce([apiDoc("sdoc_9", "simpledoc", 0)]);
    await useDocumentStore.getState().loadDocuments("ws_other");
    expect(useDocumentStore.getState().activeDocumentId).toBe("sdoc_9");
  });

  it("loadDocuments still falls back to docOrder[0] when nothing is editable", async () => {
    apiFetchImpl.mockResolvedValueOnce([apiDoc("img_1", "image", 0), apiDoc("pdf_1", "pdf", 1)]);
    await useDocumentStore.getState().loadDocuments("ws_test");
    expect(useDocumentStore.getState().activeDocumentId).toBe("img_1");
  });

  it("deleting the active doc falls to the next editable doc (a simple.doc), skipping a PDF", async () => {
    apiFetchImpl.mockResolvedValueOnce([
      apiDoc("word_1", "docx", 0),
      apiDoc("pdf_1", "pdf", 1),
      apiDoc("sdoc_1", "simpledoc", 2),
    ]);
    await useDocumentStore.getState().loadDocuments("ws_test");
    expect(useDocumentStore.getState().activeDocumentId).toBe("word_1");

    apiFetchImpl.mockResolvedValueOnce(undefined); // DELETE
    await useDocumentStore.getState().deleteDocument("word_1");
    expect(useDocumentStore.getState().activeDocumentId).toBe("sdoc_1");
  });
});

// A deck is made on the server, so the page that asked for it has never listed it. `switchTo` ignores an unlisted
// id, which is how a finished deck said "opened" and opened nothing (2026-09-18).
describe("openCreatedDocument", () => {
  it("lists a document the server made, then opens it", async () => {
    useDocumentStore.setState({ workspaceId: "ws_test" });
    apiFetchImpl.mockResolvedValue(apiDoc("deck-1", "pptx", 3));

    const isOpen = await useDocumentStore.getState().openCreatedDocument("deck-1");

    expect(isOpen).toBe(true);
    expect(apiFetchImpl).toHaveBeenCalledWith("/documents/deck-1", undefined);
    const s = useDocumentStore.getState();
    expect(s.docOrder).toContain("deck-1");
    expect(s.activeDocumentId).toBe("deck-1");
  });

  it("opens nothing, and says so, when the document cannot be fetched", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    apiFetchImpl.mockRejectedValue(new Error("not found"));

    const isOpen = await useDocumentStore.getState().openCreatedDocument("deck-2");

    expect(isOpen).toBe(false);
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
  });
});
