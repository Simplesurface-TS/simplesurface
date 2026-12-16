// @vitest-environment jsdom

/**
 * simple.doc — typing only where the server takes it (live, 17 Nov).
 *
 * In a workspace of two or more, a simpledoc is read-only to anyone without its check-out. The editor used to open
 * writable from the offline cache and turn read-only a moment later; the keystrokes in between were refused by the
 * server and the bar said "Saving…" for ever. Now:
 *  - the editor stays closed until the server says what this person may do;
 *  - it closes again whenever the server re-opens the document because the rights moved (a check-out ran out);
 *  - an edit the server refused says "Not saved. Check out to edit", and the words can be discarded (our own dialog),
 *    which drops the offline cache and opens the document afresh from the server.
 *
 * The provider is an event emitter the test drives; the offline cache hands its Y.Doc to the test.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as Y from "yjs";
import type * as apiModule from "@/lib/api";
import { applyMarkdownEdit, emptyStateUpdate } from "@simplesurface/simpledoc";

beforeAll(() => {
  if (!document.elementFromPoint) {
    (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

type Emitter = {
  isAuthenticated: boolean;
  authorizedScope: string | undefined;
  configuration: { websocketProvider: { webSocket: { readyState: number } | null } };
  emit: (event: string, payload?: unknown) => void;
};

const harness = vi.hoisted(() => ({
  providers: [] as Emitter[],
  ydoc: null as null | Y.Doc,
  cleared: 0,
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
    /** Not yet: the server has not said what this person may do. */
    isAuthenticated = false;
    authorizedScope: string | undefined = undefined;
    configuration = {
      websocketProvider: { webSocket: { readyState: 1 } as { readyState: number } | null },
    };
    private handlers = new Map<string, Set<(payload: unknown) => void>>();
    constructor() {
      harness.providers.push(this as unknown as Emitter);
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
      if (event === "authenticated") {
        this.isAuthenticated = true;
        this.authorizedScope = (payload as { scope: string }).scope;
      }
      this.handlers.get(event)?.forEach((fn) => fn(payload ?? {}));
    }
    detach() {}
    attach() {}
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
    clearData() {
      harness.cleared += 1;
      return Promise.resolve();
    }
  },
}));

vi.mock("@tiptap/extension-drag-handle-react", () => ({ DragHandle: () => null }));

vi.mock("@clerk/nextjs", () => ({
  useUser: () => ({ user: { id: "u_test", fullName: "Test User" } }),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof apiModule>();
  return { ...actual, getActiveClerkToken: async () => "t", API_URL: "http://localhost:8080" };
});

import { SimpleDocEditor } from "../simpledoc/simpledoc-editor";

const props = { documentId: "doc-1", workspaceId: "ws-1" };
const provider = () => harness.providers[harness.providers.length - 1]!;
const prose = () => document.querySelector(".simpledoc-prose") as HTMLElement;
const editable = () => prose().getAttribute("contenteditable") === "true";
const saveState = () => screen.getByTestId("simpledoc-save-state");
/** The server's "not applied" answer, as the provider's "message" event hands it over. */
const notApplied = () => {
  const fields = [8, 0];
  return {
    message: { readVarString: () => "doc-1", readVarUint: () => fields.shift() ?? 0 },
  };
};

async function mountFromCache() {
  render(<SimpleDocEditor {...props} isHidden={false} />);
  await act(async () => {});
  // The document arrives from this device's offline cache before the server has answered.
  await act(async () => {
    Y.applyUpdate(
      harness.ydoc!,
      applyMarkdownEdit(emptyStateUpdate(), "replace", "## Plan\n\nText.")
    );
  });
}

const emit = async (event: string, payload?: unknown) => {
  await act(async () => {
    provider().emit(event, payload);
  });
};

describe("SimpleDocEditor — typing only where the server takes it", () => {
  afterEach(() => {
    cleanup();
    harness.providers.length = 0;
    harness.cleared = 0;
  });

  it("stays closed until the server has said what this person may do, without saying View only", async () => {
    await mountFromCache();
    expect(editable()).toBe(false);
    expect(document.body.textContent).not.toMatch(/View only/);

    await emit("authenticated", { scope: "read-write" });
    expect(editable()).toBe(true);
  });

  it("someone without the check-out never gets to type", async () => {
    await mountFromCache();
    await emit("authenticated", { scope: "readonly" });
    expect(editable()).toBe(false);
    expect(document.body.textContent).toMatch(/View only/);
  });

  it("a check-out that runs out mid-edit closes the editor, and a refused edit says Not saved", async () => {
    await mountFromCache();
    await emit("authenticated", { scope: "read-write" });
    expect(editable()).toBe(true);

    // The lease ran out: the server let go of the document on a socket that is still up, and opens it again.
    await emit("close", { event: { code: 1000 } });
    expect(editable()).toBe(false);
    await emit("authenticated", { scope: "readonly" });
    // The last keystrokes before the close reach the server on the re-open, which will not take them.
    await emit("unsyncedChanges", { number: 1 });
    await emit("message", notApplied());
    await emit("synced");

    expect(editable()).toBe(false);
    expect(saveState().dataset.state).toBe("refused");
    expect(saveState().textContent).toBe("Not saved");
    expect(screen.getByTestId("simpledoc-not-saved").textContent).toMatch(
      /Not saved\. Check out to edit/
    );
    expect(document.body.textContent).not.toMatch(/Saving…/);
  });

  it("a dropped socket keeps the rights it had, so typing goes on offline", async () => {
    await mountFromCache();
    await emit("authenticated", { scope: "read-write" });
    provider().configuration.websocketProvider.webSocket = { readyState: 3 };
    await emit("close", { event: { code: 1006 } });
    expect(editable()).toBe(true);
  });

  it("discarding the refused words asks first, then opens the document afresh from the server", async () => {
    await mountFromCache();
    await emit("authenticated", { scope: "readonly" });
    await emit("message", notApplied());
    const before = harness.providers.length;

    fireEvent.click(screen.getByTestId("simpledoc-discard-unsaved"));
    // Our own dialog, not the browser's; nothing is thrown away until it is confirmed.
    expect(harness.cleared).toBe(0);
    const dialog = await screen.findByTestId("simpledoc-discard-confirm");
    const confirm = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent === "Discard"
    )!;
    await act(async () => {
      fireEvent.click(confirm);
    });
    await act(async () => {});

    expect(harness.cleared).toBe(1);
    expect(harness.providers.length).toBe(before + 1);
    expect(screen.queryByTestId("simpledoc-not-saved")).toBeNull();
  });
});
