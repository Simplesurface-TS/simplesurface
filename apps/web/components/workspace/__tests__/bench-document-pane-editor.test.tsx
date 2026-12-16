// @vitest-environment jsdom

/**
 * The Moe bench's Document tab on the REAL simple.doc editor (not a stub): it mounts in the bench pane, reads its
 * title from the store the pane fills, is editable, holds one collaboration socket while the tab is hidden and shown
 * again, and gives it back when the bench goes. Only what jsdom cannot run is stood in for, as in
 * simpledoc-editor.test.tsx: the Hocuspocus socket, IndexedDB, Clerk and the drag handle. The lazy wrapper is
 * bypassed (next/dynamic does not resolve in vitest); the component it loads is the same.
 *
 * Highlights and Show on a report with real content are left to the Chrome walk: the stand-in socket brings no
 * document, so the editor holds an empty one here.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as apiModule from "@/lib/api";

beforeAll(() => {
  if (!document.elementFromPoint) {
    (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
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
  const live = { count: 0 };
  class FakeProvider {
    awareness = makeAwareness();
    synced = true;
    /** The server has said this person may edit (the editor stays closed until it has). */
    isAuthenticated = true;
    authorizedScope = "read-write";
    constructor() {
      live.count += 1;
    }
    on() {}
    off() {}
    destroy() {
      live.count -= 1;
    }
  }
  return { HocuspocusProvider: FakeProvider, __liveProviders: live };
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

const REPORT = {
  id: "33333333-3333-4333-8333-333333333333",
  workspaceId: "ws-bench",
  title: "Maternity hospitals in Bangalore",
  format: "simpledoc",
  mimeType: "application/vnd.simplesurface.simpledoc+json",
  sizeBytes: 0,
  storagePath: null,
  fileId: null,
  position: 0,
  version: 1,
  createdAt: "2026-10-21T10:00:00.000Z",
  updatedAt: "2026-10-21T10:00:00.000Z",
};

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof apiModule>();
  return {
    ...actual,
    getActiveClerkToken: async () => "test-token",
    API_URL: "http://localhost:8080",
    apiFetch: async (path: string) => {
      if (path === "/workspaces/ws-bench/documents") return [REPORT];
      throw Object.assign(new Error("not found"), { status: 404 });
    },
  };
});

// The lazy wrapper's own component, without next/dynamic.
vi.mock("@/components/workspace/simpledoc/simpledoc-editor-lazy", async () => {
  const { SimpleDocEditor } = await import("../simpledoc/simpledoc-editor");
  return { SimpleDocEditorLazy: SimpleDocEditor };
});

import * as providerModule from "@hocuspocus/provider";
import { DocumentPane } from "../../../app/(admin)/admin/moe/bench/document-pane";

const live = (providerModule as unknown as { __liveProviders: { count: number } }).__liveProviders;

afterEach(() => cleanup());

describe("the bench's Document tab on the real simple.doc editor", () => {
  it("mounts the app's editor, editable, with its title, on one socket kept across tab switches", async () => {
    const pane = (visible: boolean) => (
      <DocumentPane
        workspaceId="ws-bench"
        workspaceName="bench dock"
        visible={visible}
        highlight={null}
        show={null}
      />
    );
    const { rerender, unmount } = render(pane(true));
    // Nothing opens until the admin picks a report.
    const pick = await screen.findByTestId("report-pick");
    await waitFor(() => expect(pick.querySelectorAll("option").length).toBe(2));
    expect(screen.queryByTestId("simpledoc-editor")).toBeNull();
    fireEvent.change(pick, { target: { value: REPORT.id } });
    const editor = await screen.findByTestId("simpledoc-editor");
    expect(editor.getAttribute("data-document-id")).toBe(REPORT.id);
    // The title comes from the store the pane filled (addKnownDocuments), as the app's title does.
    await waitFor(() =>
      expect((screen.getByRole("textbox", { name: /title/i }) as HTMLTextAreaElement).value).toBe(
        REPORT.title
      )
    );
    await waitFor(() =>
      expect(editor.querySelector(".simpledoc-prose")?.getAttribute("contenteditable")).toBe("true")
    );
    expect(live.count).toBe(1);
    // Another tab, then back: hidden and read-only meanwhile, never a second socket.
    rerender(pane(false));
    await waitFor(() =>
      expect(editor.querySelector(".simpledoc-prose")?.getAttribute("contenteditable")).toBe(
        "false"
      )
    );
    rerender(pane(true));
    expect(live.count).toBe(1);
    unmount();
    expect(live.count).toBe(0);
  });
});
