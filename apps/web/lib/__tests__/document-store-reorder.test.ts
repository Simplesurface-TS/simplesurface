// @vitest-environment jsdom

/**
 * Sprint 38c — document-store.reorderDocuments behaviour.
 *
 * Guards the contract the workspace documents panel relies on:
 *   1. Happy path: nextOrder writes through to docOrder, each row's
 *      `position` mirrors its new index, and PATCH /workspaces/:wsid/
 *      documents/reorder fires with the right payload.
 *   2. Failure path: server rejects → store reverts docOrder +
 *      positions to the prior state and re-throws so the panel's
 *      try/catch surfaces "Couldn't reorder — <msg>".
 *   3. Invariant guards: payloads that aren't permutations of the
 *      current order throw before hitting the network. A stale
 *      drag handler that forgets a row (length mismatch) or
 *      references an unknown id is a client-side bug; failing fast
 *      is cheaper than discovering it via a 400 round-trip.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetchImpl } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, opts?: RequestInit) => apiFetchImpl(path, opts),
  apiDownloadDocument: vi.fn(),
  apiReplaceDocumentContent: vi.fn(),
  apiUploadFile: vi.fn(),
}));

import { useDocumentStore } from "@/lib/document-store";

const ISO = "2026-05-14T00:00:00Z";

function seedDoc(id: string, position: number, title: string) {
  return {
    id,
    workspaceId: "ws_test",
    title,
    format: "docx" as const,
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    sizeBytes: 0,
    storagePath: null,
    fileId: null,
    version: 1,
    position,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    lastSaveError: null,
    createdAt: ISO,
    updatedAt: ISO,
  };
}

beforeEach(() => {
  apiFetchImpl.mockReset();
  useDocumentStore.setState({
    workspaceId: "ws_test",
    docsById: {
      doc_a: seedDoc("doc_a", 0, "Alpha"),
      doc_b: seedDoc("doc_b", 1, "Beta"),
      doc_c: seedDoc("doc_c", 2, "Gamma"),
    },
    docOrder: ["doc_a", "doc_b", "doc_c"],
    activeDocumentId: "doc_a",
    isLoaded: true,
    fetchStatus: "ok",
    title: "Alpha",
    version: 1,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    activeFileId: null,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("document-store.reorderDocuments — Sprint 38c", () => {
  it("writes the new order + positions + fires PATCH on success", async () => {
    apiFetchImpl.mockResolvedValueOnce({ workspaceId: "ws_test", count: 3 });

    const nextOrder = ["doc_c", "doc_a", "doc_b"];
    await useDocumentStore.getState().reorderDocuments(nextOrder);

    const state = useDocumentStore.getState();
    expect(state.docOrder).toEqual(nextOrder);
    expect(state.docsById["doc_c"].position).toBe(0);
    expect(state.docsById["doc_a"].position).toBe(1);
    expect(state.docsById["doc_b"].position).toBe(2);

    expect(apiFetchImpl).toHaveBeenCalledTimes(1);
    const [path, opts] = apiFetchImpl.mock.calls[0];
    expect(path).toBe("/workspaces/ws_test/documents/reorder");
    expect(opts.method).toBe("PATCH");
    expect(JSON.parse(opts.body as string)).toEqual({ documentIds: nextOrder });
  });

  it("reverts docOrder + positions when the server rejects", async () => {
    apiFetchImpl.mockRejectedValueOnce(new Error("HTTP 500 — server angry"));

    const nextOrder = ["doc_c", "doc_b", "doc_a"];
    await expect(useDocumentStore.getState().reorderDocuments(nextOrder)).rejects.toThrow(
      /server angry/
    );

    // State must match the original seed — every row at its original
    // position, docOrder unchanged.
    const state = useDocumentStore.getState();
    expect(state.docOrder).toEqual(["doc_a", "doc_b", "doc_c"]);
    expect(state.docsById["doc_a"].position).toBe(0);
    expect(state.docsById["doc_b"].position).toBe(1);
    expect(state.docsById["doc_c"].position).toBe(2);
  });

  it("rejects without hitting the network when nextOrder length mismatches", async () => {
    await expect(useDocumentStore.getState().reorderDocuments(["doc_a", "doc_b"])).rejects.toThrow(
      /length_mismatch/
    );
    expect(apiFetchImpl).not.toHaveBeenCalled();
  });

  it("rejects without hitting the network when nextOrder references an unknown id", async () => {
    await expect(
      useDocumentStore.getState().reorderDocuments(["doc_a", "doc_b", "doc_zzz"])
    ).rejects.toThrow(/unknown_id/);
    expect(apiFetchImpl).not.toHaveBeenCalled();
  });
});
