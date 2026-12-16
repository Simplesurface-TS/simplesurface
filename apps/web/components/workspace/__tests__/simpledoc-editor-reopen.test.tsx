// @vitest-environment jsdom

/**
 * K7 — the simpledoc editor reopens under its new rights. The server lets go of the document while the socket stays
 * up whenever its rights change (someone checked it out, a role changed): Hocuspocus v4's provider does not ask again
 * by itself, so the editor detaches and attaches, the server authenticates it afresh, and the editor follows the scope
 * it is given (read-only now: someone else holds the check-out).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type * as apiModule from "@/lib/api";

beforeAll(() => {
  if (!document.elementFromPoint) {
    (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

type Handler = (payload: unknown) => void;
const providers: FakeProviderShape[] = [];
interface FakeProviderShape {
  config: { onClose?: () => void };
  isAuthenticated: boolean;
  detach: ReturnType<typeof vi.fn>;
  attach: ReturnType<typeof vi.fn>;
  configuration: { websocketProvider: { webSocket: { readyState: number } | null } };
  emit: (event: string, payload: unknown) => void;
}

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
    synced = true;
    isAuthenticated = true;
    authorizedScope = "read-write";
    detach = vi.fn();
    attach = vi.fn();
    configuration = { websocketProvider: { webSocket: { readyState: 1 } } };
    handlers = new Map<string, Set<Handler>>();
    constructor(public config: { onClose?: () => void }) {
      providers.push(this as unknown as FakeProviderShape);
    }
    on(event: string, h: Handler) {
      if (!this.handlers.has(event)) this.handlers.set(event, new Set());
      this.handlers.get(event)!.add(h);
    }
    off(event: string, h: Handler) {
      this.handlers.get(event)?.delete(h);
    }
    emit(event: string, payload: unknown) {
      for (const h of this.handlers.get(event) ?? []) h(payload);
    }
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
  return {
    ...actual,
    getActiveClerkToken: async () => "test-token",
    API_URL: "http://localhost:8080",
  };
});

import { SimpleDocEditor } from "../simpledoc/simpledoc-editor";

const DOC_ID = "11111111-1111-1111-1111-111111111111";
const WS_ID = "22222222-2222-2222-2222-222222222222";

afterEach(() => {
  cleanup();
  providers.length = 0;
});

describe("SimpleDocEditor — reopens under its new rights (K7)", () => {
  it("a document the server let go of on a live socket is opened again, and turns read-only", async () => {
    render(<SimpleDocEditor documentId={DOC_ID} workspaceId={WS_ID} isHidden={false} />);
    await waitFor(() => expect(screen.getByTestId("simpledoc-editor")).toBeTruthy());
    const p = providers.at(-1)!;
    act(() => p.emit("authenticated", { scope: "read-write" }));
    expect(screen.queryByText("View only")).toBeNull();

    // Someone else checked it out: the server closes this document (reset) while the socket stays up.
    p.isAuthenticated = false;
    await act(async () => {
      p.config.onClose?.();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(p.detach).toHaveBeenCalledTimes(1);
    expect(p.attach).toHaveBeenCalledTimes(1);

    // The server authenticates it afresh, read-only.
    act(() => p.emit("authenticated", { scope: "readonly" }));
    await waitFor(() => expect(screen.getByText("View only")).toBeTruthy());
  });

  it("a socket that closed is left to reconnect by itself", async () => {
    render(<SimpleDocEditor documentId={DOC_ID} workspaceId={WS_ID} isHidden={false} />);
    await waitFor(() => expect(screen.getByTestId("simpledoc-editor")).toBeTruthy());
    const p = providers.at(-1)!;
    p.isAuthenticated = false;
    p.configuration.websocketProvider.webSocket = { readyState: 3 };
    await act(async () => {
      p.config.onClose?.();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(p.attach).not.toHaveBeenCalled();
  });
});
