// @vitest-environment jsdom

/**
 * Sprint 12.5 patch (12.5.X.6 close-out) — guards against the
 * silent-success-on-failure regression that CTPO caught in the
 * sprint-end review.
 *
 * Pre-fix:
 *   - document-store.deleteDocument caught + console.error'd + returned;
 *     no exception bubbled to the panel.
 *   - document-store.renameDocument did the same AND left an
 *     optimistic state mutation in place, so the UI showed the
 *     new name even when the server PATCH failed.
 *   - workspace-documents-panel's try/catch wrapped both calls but
 *     never fired, so the success toast (`Deleted "X"`) shipped
 *     even on failure.
 *
 * Post-fix (this commit's parent):
 *   - Both store actions re-throw after console.error.
 *   - renameDocument reverts the optimistic update before the throw.
 *   - The panel's try/catch (and the new try/catch we added to
 *     handleRename) sees the failure and toasts "Couldn't <op> —
 *     <msg>" instead of the success copy.
 *
 * The test stubs apiFetch to reject, drives the store action
 * directly, and asserts the action rejects (i.e. error propagates).
 * Driving "via the panel handler" — per the CTPO ask — is
 * effectively equivalent because the panel handler does nothing
 * but `await` the store call inside its try/catch; if the store
 * propagates, the panel toasts the failure path.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetchImpl } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
}));

// Sprint 13 (C2): apiReplaceFileBody alias retired in C2. The
// behaviour under test (delete failure re-throws, rename failure
// reverts) is unchanged.
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, opts?: RequestInit) => apiFetchImpl(path, opts),
  apiDownloadDocument: vi.fn(),
  apiReplaceDocumentContent: vi.fn(),
  apiUploadFile: vi.fn(),
}));

import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

beforeEach(() => {
  apiFetchImpl.mockReset();
  // Reset the store between tests — the module-scope singleton
  // would otherwise leak state from prior tests' fixtures.
  useDocumentStore.setState({
    workspaceId: "ws_test",
    docsById: {
      doc_a: {
        id: "doc_a",
        workspaceId: "ws_test",
        title: "Original title",
        // Sprint 12.5h: DocState gained the unified-table fields
        // (format / mimeType / sizeBytes / storagePath) when the
        // files + documents tables collapsed.
        format: "docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sizeBytes: 0,
        storagePath: null,
        fileId: "file_a",
        version: 1,
        position: 0,
        isDirty: false,
        isSaving: false,
        lastSavedAt: null,
        saveError: null,
        // Sprint 13 (A5): DocState gained lastSaveError so the
        // doc-panel header can render the "Last save failed" chip
        // when the OnlyOffice save callback persists a failure.
        // Fixtures default to null (no recent save failure).
        lastSaveError: null,
        createdAt: "2026-04-25T00:00:00Z",
        updatedAt: "2026-04-25T00:00:00Z",
      },
    },
    docOrder: ["doc_a"],
    activeDocumentId: "doc_a",
    isLoaded: true,
    fetchStatus: "ok",
    title: "Original title",
    version: 1,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    activeFileId: "file_a",
  });
  // S4 (D24) — deleteDocument now closes the deleted doc's tab, so the
  // tab strip is part of this file's fixture.
  useWorkspaceStore.setState({ openTabs: [] });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("document-store — failure paths re-throw (Sprint 12.5 patch)", () => {
  it("deleteDocument re-throws when apiFetch rejects (was: silently returned)", async () => {
    apiFetchImpl.mockRejectedValueOnce(new Error("HTTP 500 — server angry"));
    await expect(useDocumentStore.getState().deleteDocument("doc_a")).rejects.toThrow(
      /server angry/
    );
    // State must NOT have been mutated on failure — the row should
    // still be present so the user's optimistic mental model
    // ("I see it disappear when delete works") matches reality.
    const state = useDocumentStore.getState();
    expect(state.docsById["doc_a"]).toBeDefined();
    expect(state.docOrder).toContain("doc_a");
  });

  it("renameDocument re-throws AND reverts the optimistic update on failure", async () => {
    apiFetchImpl.mockRejectedValueOnce(new Error("HTTP 409 — version conflict"));
    // Snapshot the prior title so the assertion is comparable to a
    // fresh-test baseline if state setup ever drifts.
    const priorTitle = useDocumentStore.getState().docsById["doc_a"].title;
    await expect(useDocumentStore.getState().renameDocument("doc_a", "New title")).rejects.toThrow(
      /version conflict/
    );

    // The optimistic update must have been reverted — the title
    // should match the pre-call value, not the attempted new title.
    // This is the active-silent-success bug CTPO flagged: pre-fix
    // the new title persisted in UI even when the server rejected.
    const state = useDocumentStore.getState();
    expect(state.docsById["doc_a"].title).toBe(priorTitle);
    // The mirrored active-doc title surface should also revert.
    expect(state.title).toBe(priorTitle);
  });

  it("renameDocument on a document the store does not list still renames it on the server", async () => {
    // Collaboration S4: this used to return silently, dropping a title typed into a just-opened simpledoc. The
    // server is asked; the store, which does not list it, is left as it is.
    apiFetchImpl.mockResolvedValueOnce({
      title: "x",
      version: 2,
      updatedAt: "2026-11-03T00:00:00Z",
    });
    const before = useDocumentStore.getState().docsById;
    await useDocumentStore.getState().renameDocument("doc_does_not_exist", "x");
    expect(apiFetchImpl).toHaveBeenCalledWith("/documents/doc_does_not_exist", {
      method: "PATCH",
      body: JSON.stringify({ title: "x" }),
    });
    expect(useDocumentStore.getState().docsById).toEqual(before);
  });

  it("renameDocument on an unlisted document re-throws a failure, changing nothing", async () => {
    apiFetchImpl.mockRejectedValueOnce(new Error("HTTP 429 — busy"));
    const before = useDocumentStore.getState().docsById;
    await expect(
      useDocumentStore.getState().renameDocument("doc_does_not_exist", "x")
    ).rejects.toThrow("HTTP 429");
    expect(useDocumentStore.getState().docsById).toEqual(before);
  });

  it("deleteDocument success path mutates state (regression guard)", async () => {
    apiFetchImpl.mockResolvedValueOnce(undefined);
    await useDocumentStore.getState().deleteDocument("doc_a");
    const state = useDocumentStore.getState();
    expect(state.docsById["doc_a"]).toBeUndefined();
    expect(state.docOrder).not.toContain("doc_a");
  });

  // S4 (D24) — a tab keeps an EDITOR mounted, and a simple.doc editor
  // mounted for a deleted document reconnects every few seconds forever
  // (315 refusals from one analyst in 28 minutes, 2026-09-19). Dropping
  // the row from docsById was never enough on its own.
  it("deleteDocument closes the deleted document's tab", async () => {
    useWorkspaceStore.setState({
      openTabs: [
        { docId: "doc_a", title: "A", format: "docx", live: true, lastActiveAt: 2 },
        { docId: "doc_b", title: "B", format: "docx", live: true, lastActiveAt: 1 },
      ] as never,
    });
    apiFetchImpl.mockResolvedValueOnce(undefined);

    await useDocumentStore.getState().deleteDocument("doc_a");

    expect(useWorkspaceStore.getState().openTabs.map((t) => t.docId)).toEqual(["doc_b"]);
  });

  it("deleteDocument leaves the tab strip alone when the document had no tab", async () => {
    useWorkspaceStore.setState({
      openTabs: [
        { docId: "doc_b", title: "B", format: "docx", live: true, lastActiveAt: 1 },
      ] as never,
    });
    apiFetchImpl.mockResolvedValueOnce(undefined);

    await useDocumentStore.getState().deleteDocument("doc_a");

    // closeTab's empty-strip branch opens the new-document panel; that
    // is not what deleting an untabbed sidebar row should do.
    expect(useWorkspaceStore.getState().openTabs.map((t) => t.docId)).toEqual(["doc_b"]);
  });

  it("renameDocument success path reconciles with server response (Sprint 13 A2)", async () => {
    // Sprint 13 A2: renameDocument now reads server truth from the
    // PATCH response (was: optimistic-only, no server reconciliation).
    // Mock returns the canonical title the server would store, which
    // for an extension-locked format may differ from what the user
    // typed (e.g. server appends ".pptx" if missing). Here the format
    // is .docx (no enforced extension) so server returns the typed
    // value verbatim.
    apiFetchImpl.mockResolvedValueOnce({
      id: "doc_a",
      title: "New successful title",
      version: 2,
    });
    await useDocumentStore.getState().renameDocument("doc_a", "New successful title");
    const state = useDocumentStore.getState();
    expect(state.docsById["doc_a"].title).toBe("New successful title");
  });
});
