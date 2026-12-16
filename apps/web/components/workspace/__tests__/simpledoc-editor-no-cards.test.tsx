// @vitest-environment jsdom

/**
 * simple.doc inside the real editor (provider, storage and Clerk mocked as in simpledoc-editor.test.tsx): the
 * Cards view is retired, so the simpledoc shows on its own, with no "Simpledoc | Cards" switch.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type * as apiModule from "@/lib/api";

beforeAll(() => {
  if (!document.elementFromPoint) {
    (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
  }
  // Typing into the editor makes ProseMirror measure the caret; jsdom has no layout.
  const rangeProto = Range.prototype as unknown as Record<string, unknown>;
  rangeProto.getClientRects ??= () => [];
  rangeProto.getBoundingClientRect ??= () => ({
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
  });
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

vi.mock("@hocuspocus/provider", () => {
  const makeAwareness = () => ({
    states: new Map(),
    meta: new Map(),
    clientID: 1,
    getStates: () => new Map(),
    getLocalState: () => ({}),
    setLocalState: () => {},
    setLocalStateField: () => {},
    on: () => {},
    off: () => {},
    destroy: () => {},
  });
  class FakeProvider {
    awareness = makeAwareness();
    /** The server has synced (an empty document), so the editor counts as loaded and is editable. */
    synced = true;
    /** The server has said this person may edit (the editor stays closed until it has). */
    isAuthenticated = true;
    authorizedScope = "read-write";
    on() {}
    off() {}
    destroy() {}
  }
  return { HocuspocusProvider: FakeProvider };
});
vi.mock("@tiptap/extension-drag-handle-react", () => ({ DragHandle: () => null }));
vi.mock("y-indexeddb", () => ({
  IndexeddbPersistence: class {
    destroy() {
      return Promise.resolve();
    }
  },
}));
vi.mock("@clerk/nextjs", () => ({
  useUser: () => ({ user: { id: "u_test", fullName: "Test User" } }),
}));
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof apiModule>();
  return { ...actual, getActiveClerkToken: async () => "t", API_URL: "http://localhost:8080" };
});

import { useDocumentStore } from "@/lib/document-store";
import { SimpleDocEditor } from "../simpledoc/simpledoc-editor";

const DOC_ID = "11111111-1111-1111-1111-111111111111";
const WS_ID = "22222222-2222-2222-2222-222222222222";

function seedStore() {
  useDocumentStore.setState({
    workspaceId: WS_ID,
    docsById: {
      [DOC_ID]: {
        id: DOC_ID,
        workspaceId: WS_ID,
        title: "My research doc",
        format: "simpledoc",
        mimeType: "application/vnd.simplesurface.simpledoc+json",
        sizeBytes: 0,
        fileId: null,
        storagePath: null,
        version: 1,
        position: 0,
        isDirty: false,
        isSaving: false,
        lastSavedAt: null,
        saveError: null,
        lastSaveError: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    },
    docOrder: [DOC_ID],
    activeDocumentId: DOC_ID,
  });
}

beforeEach(() => {
  window.localStorage.clear();
  seedStore();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mountEditor = () =>
  render(<SimpleDocEditor documentId={DOC_ID} workspaceId={WS_ID} isHidden={false} />);

describe("SimpleDocEditor — the simpledoc on its own (Cards retired)", () => {
  it("shows the document with no view switch, even where a Cards choice was remembered", async () => {
    // A choice stored before Cards was retired is ignored (and left alone).
    window.localStorage.setItem(`simpledoc:view:${DOC_ID}`, JSON.stringify({ view: "cards" }));
    mountEditor();
    await waitFor(() => expect(document.querySelector(".simpledoc-prose")).toBeTruthy());
    expect(screen.getByTestId("simpledoc-document-view").hasAttribute("hidden")).toBe(false);
    expect(screen.queryByTestId("simpledoc-view-switch")).toBeNull();
    expect(screen.queryByTestId("simpledoc-cards-view")).toBeNull();
    expect(screen.queryByText("Cards")).toBeNull();
  });
});
