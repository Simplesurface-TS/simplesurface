// @vitest-environment jsdom

/**
 * simple.doc — opening a long document and switching away from it (#71, #72).
 *
 * #71: until the document arrives (from this device's cache or the server) the editor is read-only and says it is
 * loading: no placeholder, no "0 words", and the provider's sync handshake is not shown as "Saving…".
 * #72: hiding the tab (switching to another document) and closing it must not rebuild the whole document. Every
 * editor plugin change makes the collaboration binding re-render the document from Yjs, and unmounting the editor's
 * view before destroying it re-renders every block — each O(document) on the main thread.
 *
 * The provider is an event emitter the test drives; the offline cache hands its Y.Doc to the test.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import * as Y from "yjs";
import type { Editor } from "@tiptap/react";
import type * as apiModule from "@/lib/api";
import { applyMarkdownEdit, emptyStateUpdate } from "@simplesurface/simpledoc";
import { OFFLINE_AFTER_MS } from "../simpledoc/use-collab-save-state";

beforeAll(() => {
  // jsdom implements neither; the drag handle and floating menus touch them.
  if (!document.elementFromPoint) {
    (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

const harness = vi.hoisted(() => ({
  provider: null as null | {
    synced: boolean;
    emit: (event: string, payload?: unknown) => void;
  },
  ydoc: null as null | Y.Doc,
}));

vi.mock("@hocuspocus/provider", () => {
  class FakeProvider {
    awareness = {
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
    };
    synced = false;
    /** The server has said this person may edit (the editor stays closed until it has). */
    isAuthenticated = true;
    authorizedScope = "read-write";
    private handlers = new Map<string, Set<(payload: unknown) => void>>();
    constructor() {
      harness.provider = this;
    }
    on(event: string, fn: (payload: unknown) => void) {
      if (!this.handlers.has(event)) this.handlers.set(event, new Set());
      this.handlers.get(event)!.add(fn);
    }
    off(event: string, fn: (payload: unknown) => void) {
      this.handlers.get(event)?.delete(fn);
    }
    emit(event: string, payload?: unknown) {
      if (event === "synced") this.synced = true;
      this.handlers.get(event)?.forEach((fn) => fn(payload ?? {}));
    }
    disconnect() {}
    destroy() {}
  }
  return { HocuspocusProvider: FakeProvider };
});

vi.mock("y-indexeddb", () => ({
  IndexeddbPersistence: class {
    constructor(_name: string, ydoc: Y.Doc) {
      harness.ydoc = ydoc;
    }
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

import { SimpleDocEditor } from "../simpledoc/simpledoc-editor";

const props = { documentId: "doc-1", workspaceId: "ws-1" };

/** A document of `n` short sections, as the server or the offline cache would hold it. */
function documentState(sections: number): Uint8Array {
  const md = Array.from(
    { length: sections },
    (_, i) => `## Part ${i + 1}\n\nThe analyst reads revenue and margin for part ${i + 1}.`
  ).join("\n\n");
  return applyMarkdownEdit(emptyStateUpdate(), "replace", md);
}

const prose = () => document.querySelector(".simpledoc-prose") as HTMLElement & { editor: Editor };
const saveState = () => screen.getByTestId("simpledoc-save-state");

async function mountWithContent(sections: number) {
  const view = render(<SimpleDocEditor {...props} isHidden={false} />);
  await act(async () => {});
  await act(async () => {
    Y.applyUpdate(harness.ydoc!, documentState(sections));
  });
  return view;
}

describe("SimpleDocEditor — #71 loading", () => {
  afterEach(cleanup);

  it("is read-only and says it is loading until the document arrives", async () => {
    render(<SimpleDocEditor {...props} isHidden={false} />);
    await act(async () => {});
    // The socket connects and starts its sync handshake: the provider counts that as an unsynced change.
    await act(async () => {
      harness.provider!.emit("status", { status: "connecting" });
      harness.provider!.emit("unsyncedChanges", { number: 1 });
    });

    expect(prose().getAttribute("contenteditable")).toBe("false");
    expect(document.querySelector(".simpledoc-prose [data-placeholder]")).toBeNull();
    expect(screen.getByTestId("simpledoc-loading")).toBeTruthy();
    expect(saveState().dataset.state).toBe("loading");
    expect(saveState().textContent).toBe("Loading…");
    expect(document.body.textContent).not.toMatch(/0 words|Saving…/);
  });

  it("opens for editing once the document arrives from the offline cache", async () => {
    render(<SimpleDocEditor {...props} isHidden={false} />);
    await act(async () => {});
    await act(async () => {
      Y.applyUpdate(harness.ydoc!, documentState(3));
    });

    expect(prose().getAttribute("contenteditable")).toBe("true");
    expect(screen.queryByTestId("simpledoc-loading")).toBeNull();
    expect(document.body.textContent).toMatch(/\d+ words/);
    expect(prose().textContent).toContain("Part 3");
  });

  it("opens an empty new document once the server has synced, with its placeholder", async () => {
    render(<SimpleDocEditor {...props} isHidden={false} />);
    await act(async () => {});
    await act(async () => {
      harness.provider!.emit("synced");
    });

    expect(prose().getAttribute("contenteditable")).toBe("true");
    expect(document.querySelector(".simpledoc-prose [data-placeholder]")).not.toBeNull();
    expect(document.body.textContent).toMatch(/0 words/);
    expect(saveState().dataset.state).toBe("saved");
  });

  it("still says Offline when the server cannot be reached while loading, and not before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    render(<SimpleDocEditor {...props} isHidden={false} />);
    await act(async () => {});
    await act(async () => {
      harness.provider!.emit("status", { status: "disconnected" });
    });
    // A closed socket comes back on its own: not "Offline" yet.
    expect(saveState().dataset.state).toBe("loading");
    await act(async () => {
      vi.advanceTimersByTime(OFFLINE_AFTER_MS);
    });
    vi.useRealTimers();

    expect(saveState().dataset.state).toBe("offline");
    expect(prose().getAttribute("contenteditable")).toBe("false");
  });
});

describe("SimpleDocEditor — #72 switching away and closing", () => {
  afterEach(cleanup);

  it("hides and shows the tab without rebuilding the document", async () => {
    const view = await mountWithContent(40);
    const editor = prose().editor;
    const doc = editor.state.doc;

    await act(async () => {
      view.rerender(<SimpleDocEditor {...props} isHidden />);
    });
    expect(editor.state.doc).toBe(doc);
    expect(prose().getAttribute("contenteditable")).toBe("false");

    await act(async () => {
      view.rerender(<SimpleDocEditor {...props} isHidden={false} />);
    });
    expect(editor.state.doc).toBe(doc);
    expect(prose().getAttribute("contenteditable")).toBe("true");
  });

  it("closes without re-rendering the document's blocks", async () => {
    const view = await mountWithContent(40);
    const editor = prose().editor;
    let added = 0;
    const observer = new MutationObserver((records) => {
      for (const r of records) added += r.addedNodes.length;
    });
    observer.observe(prose(), { childList: true, subtree: true });

    await act(async () => {
      view.unmount();
    });
    await new Promise((r) => setTimeout(r, 0));
    observer.disconnect();

    expect(added).toBe(0);
    expect(editor.isDestroyed).toBe(true);
  });
});
