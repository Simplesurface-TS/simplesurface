// @vitest-environment jsdom

/**
 * Item 5 — the page starved with several ONLYOFFICE tabs open.
 *
 * The doc panel mounts one viewer per live tab and parks the inactive
 * ones off-screen (doc-panel.tsx). Each OnlyOfficeEditor used to run its
 * whole editor there regardless — config fetch, DocsAPI script, a
 * DocEditor and its iframe, an office suite on the page's main thread —
 * so four open office tabs left the page with 2 timer ticks in 22 s
 * (80 in 12 s once they were closed). Tabs restored on page load all
 * booted their editors at once, too.
 *
 * Now a hidden OnlyOfficeEditor runs no editor (a placeholder holds its
 * slot), a shown one mounts it, and one that was shown and is hidden
 * lets go of it after HIDDEN_EDITOR_RELEASE_MS. These tests pin that,
 * on the component alone and through the doc panel with restored tabs.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: (...args: unknown[]) => apiFetchMock(...args),
  };
});

// The doc panel's chrome and the non-office viewers aren't under test.
vi.mock("../doc-tabs", () => ({ DocTabs: () => <div data-testid="doc-tabs-mock" /> }));
vi.mock("../new-document-panel", () => ({
  NewDocumentPanel: () => <div data-testid="new-document-panel-mock" />,
}));
vi.mock("@/components/collab/checkout-bar", () => ({ CollabCheckoutBar: () => null }));
// The lazy PPTX wrapper is a next/dynamic shell; the test wants the
// real viewer (and with it the real OnlyOfficeEditor) underneath.
vi.mock("../pptx-viewer-lazy", async () => ({
  PptxViewer: (await import("../pptx-viewer")).PptxViewer,
}));

import { HIDDEN_EDITOR_RELEASE_MS, OnlyOfficeEditor } from "../onlyoffice-editor";
import { DocPanel } from "../doc-panel";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore, type OpenTab } from "@/lib/workspace-store";

const DOCS_API_SCRIPT = 'script[src*="/web-apps/apps/api/documents/api.js"]';

/* ── DocsAPI fake: one record per DocEditor the page builds ────── */

interface BuiltEditor {
  docKey: string;
  destroyEditor: ReturnType<typeof vi.fn>;
}
let built: BuiltEditor[] = [];

function installDocsApi() {
  function DocEditorMock(this: BuiltEditor, containerId: string, config: Record<string, unknown>) {
    const iframe = document.createElement("iframe");
    document.getElementById(containerId)?.appendChild(iframe);
    this.docKey = String((config.document as { key?: string } | undefined)?.key ?? "");
    this.destroyEditor = vi.fn();
    built.push(this);
  }
  window.DocsAPI = { DocEditor: DocEditorMock } as unknown as Window["DocsAPI"];
}

/** The ids of the documents whose editor config was fetched, in order. */
function configFetches(): string[] {
  return apiFetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.endsWith("/onlyoffice-config"))
    .map((url) => url.split("/documents/")[1]!.split("/")[0]!);
}

/** Let pending promises (config fetch, script load) settle. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  built = [];
  apiFetchMock.mockReset();
  apiFetchMock.mockImplementation((url: string) => {
    const docId = url.split("/documents/")[1]?.split("/")[0] ?? "unknown";
    return Promise.resolve({
      documentServerUrl: "https://oo.test",
      config: { document: { key: `${docId}_v1` } },
    });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (window as { DocsAPI?: unknown }).DocsAPI;
  document.head.querySelectorAll(DOCS_API_SCRIPT).forEach((s) => s.remove());
});

/* ── The component ─────────────────────────────────────────────── */

describe("OnlyOfficeEditor — only the shown tab runs an editor", () => {
  it("a tab that starts hidden fetches no config, loads no DocsAPI script and mounts no iframe", async () => {
    // No window.DocsAPI: a booting editor would have to append the script.
    render(<OnlyOfficeEditor fileId="doc-1" fileName="A.docx" workspaceId="ws-1" isHidden />);
    await settle();

    expect(configFetches()).toEqual([]);
    expect(document.querySelectorAll(DOCS_API_SCRIPT)).toHaveLength(0);
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.getByTestId("onlyoffice-editor-unmounted").dataset.fileId).toBe("doc-1");
  });

  it("showing the tab mounts its editor", async () => {
    installDocsApi();
    const { rerender } = render(
      <OnlyOfficeEditor fileId="doc-1" fileName="A.docx" workspaceId="ws-1" isHidden />
    );
    await settle();
    expect(built).toHaveLength(0);

    rerender(
      <OnlyOfficeEditor fileId="doc-1" fileName="A.docx" workspaceId="ws-1" isHidden={false} />
    );

    await waitFor(() => expect(built).toHaveLength(1));
    expect(built[0]!.docKey).toBe("doc-1_v1");
    expect(configFetches()).toEqual(["doc-1"]);
    expect(document.querySelector("iframe")).not.toBeNull();
    expect(screen.queryByTestId("onlyoffice-editor-unmounted")).toBeNull();
  });

  it("a hidden tab lets go of its editor after the release window, and keeps it through a quick flip", async () => {
    installDocsApi();
    const { rerender } = render(
      <OnlyOfficeEditor fileId="doc-1" fileName="A.docx" workspaceId="ws-1" isHidden={false} />
    );
    await waitFor(() => expect(built).toHaveLength(1));
    const editor = built[0]!;

    vi.useFakeTimers();
    // Hidden, then back before the window closes: the same editor, no reopen.
    rerender(<OnlyOfficeEditor fileId="doc-1" fileName="A.docx" workspaceId="ws-1" isHidden />);
    act(() => {
      vi.advanceTimersByTime(HIDDEN_EDITOR_RELEASE_MS - 1);
    });
    expect(document.querySelector("iframe")).not.toBeNull();
    rerender(
      <OnlyOfficeEditor fileId="doc-1" fileName="A.docx" workspaceId="ws-1" isHidden={false} />
    );
    act(() => {
      vi.advanceTimersByTime(HIDDEN_EDITOR_RELEASE_MS * 2);
    });
    expect(document.querySelector("iframe")).not.toBeNull();

    // Hidden for the whole window: the editor and its iframe go.
    rerender(<OnlyOfficeEditor fileId="doc-1" fileName="A.docx" workspaceId="ws-1" isHidden />);
    act(() => {
      vi.advanceTimersByTime(HIDDEN_EDITOR_RELEASE_MS);
    });
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.getByTestId("onlyoffice-editor-unmounted")).toBeTruthy();
    // ...and the DocEditor is destroyed through the SDK, as on any unmount.
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(editor.destroyEditor).toHaveBeenCalledTimes(1);
    expect(built).toHaveLength(1);
    expect(configFetches()).toEqual(["doc-1"]);
  });
});

/* ── Through the doc panel, with tabs restored on page load ────── */

function seedDoc(id: string, format: "docx" | "xlsx" | "pptx", title: string) {
  useDocumentStore.setState((s) => ({
    docsById: {
      ...s.docsById,
      [id]: {
        id,
        workspaceId: "ws-test",
        title,
        format,
        mimeType: "application/octet-stream",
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
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
      } as never,
    },
    docOrder: [...s.docOrder, id],
  }));
}

describe("DocPanel — restored ONLYOFFICE tabs boot only when shown", () => {
  beforeEach(() => {
    installDocsApi();
    useWorkspaceStore.setState({
      openTabs: [] as OpenTab[],
      docPanelOpen: true,
      docReloadKeys: {},
    });
    useDocumentStore.setState({ docsById: {}, docOrder: [], activeDocumentId: null });
    seedDoc("memo", "docx", "Memo.docx");
    seedDoc("model", "xlsx", "Model.xlsx");
    seedDoc("deck", "pptx", "Deck.pptx");
    seedDoc("brief", "docx", "Brief.docx");
    // What the workspace page does on load (app/(app)/workspace/[id]/page.tsx):
    // restore the saved strip, then make the most recently active tab the
    // active document. Every tab is saved as live — the worst case.
    const tab = (docId: string, format: OpenTab["format"], lastActiveAt: number): OpenTab => ({
      docId,
      format,
      openedAt: 1,
      lastActiveAt,
      live: true,
    });
    useWorkspaceStore.getState().restoreWorkspaceLayout({
      openTabs: [
        tab("memo", "docx", 10),
        tab("model", "xlsx", 20),
        tab("deck", "pptx", 30),
        tab("brief", "docx", 40),
      ],
    });
    useDocumentStore.getState().switchTo("brief");
  });

  it("on page load with four restored tabs, only the active one boots an editor", async () => {
    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    await waitFor(() => expect(built).toHaveLength(1));
    await settle();

    expect(built).toHaveLength(1);
    expect(built[0]!.docKey).toBe("brief_v1");
    expect(configFetches()).toEqual(["brief"]);
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    const idle = screen
      .getAllByTestId("onlyoffice-editor-unmounted")
      .map((el) => el.dataset.fileId);
    expect(idle.sort()).toEqual(["deck", "memo", "model"]);
  });

  it("switching to a tab mounts its editor, and the tab left behind lets go of its own", async () => {
    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);
    await waitFor(() => expect(built).toHaveLength(1));
    const brief = built[0]!;

    // Fake timers from here, so the left-behind tab's release timer is
    // ours to run. Promises stay real: settle() lets the new tab boot.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => {
      useWorkspaceStore.getState().activateTab("model");
    });
    await settle();
    expect(built).toHaveLength(2);
    expect(built[1]!.docKey).toBe("model_v1");
    expect(configFetches()).toEqual(["brief", "model"]);
    // Inside the release window both are still up.
    expect(document.querySelectorAll("iframe")).toHaveLength(2);

    act(() => {
      vi.advanceTimersByTime(HIDDEN_EDITOR_RELEASE_MS);
    });
    // Only the shown tab's iframe is left on the page.
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    // The unmount schedules the SDK's destroyEditor; run it.
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(
      document.querySelector('[data-tab-doc-id="model"] iframe'),
      "the shown tab keeps its editor"
    ).not.toBeNull();
    expect(brief.destroyEditor).toHaveBeenCalledTimes(1);
    expect(built).toHaveLength(2);
  });
});
