// @vitest-environment jsdom

/**
 * simple.docs editor — jsdom mount smoke test.
 *
 * The Hocuspocus provider, IndexedDB persistence and Clerk hook are all
 * mocked; this pins that the editor mounts, shows the title, opens the
 * slash menu on "/", applies a basic formatting command, and routes a
 * click on a link to a source this workspace holds into the Source
 * reader rather than a browser tab.
 */
import { StrictMode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as apiModule from "@/lib/api";

// jsdom implements neither of these; floating-ui / drag-handle touch them.
beforeAll(() => {
  if (!document.elementFromPoint) {
    (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

// Offline stand-ins. The provider is a no-op whose `awareness` carries
// the small surface CollaborationCaret and the editor's presence
// handler actually touch (`states`, `setLocalStateField`, `on`,
// `getStates`). The React drag handle is stubbed so its ProseMirror
// plugin doesn't run headless.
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
  // Every provider is a live socket against the server's per-user cap, so the tests count them.
  const live = { count: 0 };
  class FakeProvider {
    awareness = makeAwareness();
    /** The server has synced (an empty document), so the editor counts as loaded and is editable. */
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

vi.mock("@tiptap/extension-drag-handle-react", () => ({
  DragHandle: () => null,
}));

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

const SOURCE_URL = "https://example.com/report";
const openSourceInPane = vi.fn();
vi.mock("@/components/citation/open-source", () => ({
  openSourceInPane: (...a: unknown[]) => openSourceInPane(...a),
}));

import * as providerModule from "@hocuspocus/provider";
import { useDocumentStore } from "@/lib/document-store";
import { SimpleDocEditor } from "../simpledoc/simpledoc-editor";

const liveProviders = (providerModule as unknown as { __liveProviders: { count: number } })
  .__liveProviders;

const DOC_ID = "11111111-1111-1111-1111-111111111111";
const WS_ID = "22222222-2222-2222-2222-222222222222";

function seedStore(title = "My research doc") {
  useDocumentStore.setState({
    workspaceId: WS_ID,
    docsById: {
      [DOC_ID]: {
        id: DOC_ID,
        workspaceId: WS_ID,
        title,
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

describe("SimpleDocEditor (jsdom)", () => {
  afterEach(() => {
    cleanup();
    openSourceInPane.mockClear();
    vi.restoreAllMocks();
  });

  it("mounts and shows the document title", async () => {
    seedStore("My research doc");
    render(<SimpleDocEditor documentId={DOC_ID} workspaceId={WS_ID} isHidden={false} />);

    await waitFor(() => expect(screen.getByTestId("simpledoc-editor")).toBeTruthy());
    const title = screen.getByTestId("simpledoc-title") as HTMLInputElement;
    expect(title.value).toBe("My research doc");
    expect(screen.getByTestId("simpledoc-toolbar")).toBeTruthy();
    expect(screen.getByTestId("simpledoc-save-state")).toBeTruthy();
  });

  // StrictMode renders twice and replays effects — the closest a test gets to React discarding a render. A provider
  // built during render leaked a socket per discarded render (three per document on staging, 2026-09-18).
  it("holds exactly one collaboration socket while open, and none after it closes", async () => {
    seedStore();
    const before = liveProviders.count;
    const view = render(
      <StrictMode>
        <SimpleDocEditor documentId={DOC_ID} workspaceId={WS_ID} isHidden={false} />
      </StrictMode>
    );

    await waitFor(() => expect(screen.getByTestId("simpledoc-editor")).toBeTruthy());
    expect(liveProviders.count - before).toBe(1);

    view.unmount();
    expect(liveProviders.count - before).toBe(0);
  });

  it("opens the slash menu when '/' is typed", async () => {
    seedStore();
    const user = userEvent.setup();
    render(<SimpleDocEditor documentId={DOC_ID} workspaceId={WS_ID} isHidden={false} />);

    const editable = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".simpledoc-prose");
      if (!el) throw new Error("editor not ready");
      return el;
    });

    await user.click(editable);
    await user.keyboard("/");

    const menu = await waitFor(() => screen.getByTestId("simpledoc-slash-menu"), { timeout: 3000 });
    expect(within(menu).getByText("Heading 1")).toBeTruthy();
    expect(within(menu).getByText("To-do list")).toBeTruthy();
  });

  it("applies a formatting command from the toolbar", async () => {
    seedStore();
    render(<SimpleDocEditor documentId={DOC_ID} workspaceId={WS_ID} isHidden={false} />);

    await waitFor(() => expect(document.querySelector(".simpledoc-prose")).toBeTruthy());
    const styleSelect = screen.getByLabelText("Text style") as HTMLSelectElement;
    fireEvent.change(styleSelect, { target: { value: "h2" } });

    await waitFor(() => expect(document.querySelector(".simpledoc-prose h2")).toBeTruthy());
  });

  /** A link inside the mounted editor, and a click on it. */
  async function clickLinkInEditor(href: string, init: MouseEventInit = {}): Promise<MouseEvent> {
    seedStore();
    render(<SimpleDocEditor documentId={DOC_ID} workspaceId={WS_ID} isHidden={false} />);
    const prose = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".simpledoc-prose");
      if (!el) throw new Error("editor not ready");
      return el;
    });
    const link = document.createElement("a");
    link.setAttribute("href", href);
    link.textContent = "1";
    prose.firstElementChild!.append(link);
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
    link.dispatchEvent(event);
    return event;
  }

  // A report's footnotes and its Sources entries are ordinary links carrying the source's url. Inside the app every
  // one of them reaches the app's source opener — the editor never swallows the click.
  it("sends a click on a web link to the app's source opener", async () => {
    const event = await clickLinkInEditor(SOURCE_URL);
    expect(openSourceInPane).toHaveBeenCalledWith(SOURCE_URL);
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves a link that can never be a source to the browser", async () => {
    const event = await clickLinkInEditor("mailto:someone@example.com");
    expect(openSourceInPane).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});
