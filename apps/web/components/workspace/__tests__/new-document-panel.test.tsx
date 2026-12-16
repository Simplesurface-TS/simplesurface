// @vitest-environment jsdom

/**
 * WX-2 — the workspace's empty document panel, Home v3 round 2: Ask Moe (Home's chips, from the suggestion
 * engine for this workspace, falling back to the fixed sets), Start from scratch (four blank documents), and
 * Import from your computer (a drop area that also opens the picker; the whole panel takes dropped files).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type * as SimplesurfaceUi from "@simplesurface/ui";
import type * as BlankFileGenerators from "@/lib/blank-file-generators";

const { apiFetchImpl, toastMock } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  toastMock: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
}));
vi.mock("@simplesurface/ui", async () => {
  const actual = await vi.importActual<typeof SimplesurfaceUi>("@simplesurface/ui");
  return { ...actual, toast: toastMock };
});
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
// The generators build real OOXML (covered by blank-file-generators.test.ts); here only the names matter.
vi.mock("@/lib/blank-file-generators", async () => {
  const actual = await vi.importActual<typeof BlankFileGenerators>("@/lib/blank-file-generators");
  return {
    ...actual,
    createBlankPptxFile: vi.fn(async (name: string) => new File(["pptx"], name)),
    createBlankXlsxFile: vi.fn(async (name: string) => new File(["xlsx"], name)),
  };
});

import {
  NewDocumentPanel,
  PANEL_COPY,
  SUGGESTIONS_REFETCH_DEBOUNCE_MS,
} from "../new-document-panel";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { forgetSuggestionRequests } from "@/lib/home/suggestions";
import { HOME_COPY, PROMPT_SETS } from "@/lib/home/home-copy";
import { UPLOAD_COPY } from "@/lib/workspace-upload";

const MODEL = [
  {
    kind: "explore",
    text: "Which port grew fastest?",
    fill: "Which Indian port grew fastest since 2022?",
  },
  { kind: "slides", text: "Port volumes, 2026", fill: "Slides on Indian port volumes in 2026." },
  { kind: "document", text: "A port brief", fill: "A brief on Indian ports for a shipping line." },
];

const doc = {
  createSimpleDoc: vi.fn(async (_t?: string) => "sd-1"),
  createDocument: vi.fn(async (_t?: string) => "docx-1"),
  uploadFile: vi.fn(async (_file: File) => "file-1" as string | null),
  openCreatedDocument: vi.fn(async (_id: string) => true),
};
const ws = {
  startFreshMoeThread: vi.fn(),
  openMoeWithPrompt: vi.fn(),
  setMoePanelTab: vi.fn(),
  setDocPanelOpen: vi.fn(),
};

function suggestionsAre(answer: "fixed" | "model") {
  apiFetchImpl.mockImplementation(async (path: string) => {
    if (path.startsWith("/moe/suggestions")) {
      if (answer === "fixed") throw Object.assign(new Error("HTTP 404"), { status: 404 });
      return { chips: MODEL, source: "model" };
    }
    throw new Error(`Unexpected apiFetch path in test: ${path}`);
  });
}
const suggestionGets = () =>
  apiFetchImpl.mock.calls.filter(
    ([p, i]) => String(p).startsWith("/moe/suggestions?") && !i?.method
  );

beforeEach(() => {
  forgetSuggestionRequests();
  vi.clearAllMocks();
  suggestionsAre("fixed");
  doc.uploadFile.mockImplementation(async () => "file-1");
  doc.openCreatedDocument.mockImplementation(async () => true);
  useDocumentStore.setState({
    workspaceId: "w1",
    docsById: { a: { title: "Untitled Presentation.pptx" } } as never,
    docOrder: [],
    ...doc,
  } as never);
  useWorkspaceStore.setState({
    activeWorkspace: { id: "w1", name: "Kerala ports" },
    ...ws,
  } as never);
  useSessionsStore.setState({
    currentRunId: null,
    currentRunWorkspaceId: null,
    sessionsByWorkspace: {},
  } as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const chips = () => screen.findAllByTestId("home-prompt-chip");
const fileInput = () => document.querySelector("input[type='file']") as HTMLInputElement;
const filesDrag = (files: File[], types = ["Files"]) => ({ dataTransfer: { types, files } });

describe("NewDocumentPanel — layout", () => {
  it("has Ask Moe, Start from scratch and Import from your computer, in that order, and no 'Create a report'", async () => {
    render(<NewDocumentPanel />);
    await chips();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      PANEL_COPY.askMoe,
      PANEL_COPY.fromScratch,
      PANEL_COPY.importTitle,
    ]);
    expect(screen.queryByText("Create a report")).toBeNull();
    const drop = screen.getByTestId("new-document-upload");
    expect(drop.textContent).toContain(PANEL_COPY.dropOrChoose);
    expect(drop.textContent).toContain(UPLOAD_COPY.acceptedTypes);
  });
});

describe("NewDocumentPanel — Ask Moe", () => {
  it("asks the engine for this workspace; on a 404 shows the fixed set exactly as Home does, plus refresh", async () => {
    render(<NewDocumentPanel />);
    const shown = await chips();
    expect(shown).toHaveLength(3);
    expect(shown.map((c) => c.textContent)).toEqual(
      PROMPT_SETS[0]!.map((c) => expect.stringContaining(c.text))
    );
    expect(suggestionGets()[0]![0]).toBe("/moe/suggestions?where=workspace&workspaceId=w1");
    // No Home "Recent" chips inside a workspace.
    expect(screen.queryAllByTestId("home-state-chip")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.morePrompts }));
    expect((await chips())[0]!.textContent).toContain(PROMPT_SETS[1]![0]!.text);
  });

  it("shows the engine's chips when it answers from the model", async () => {
    suggestionsAre("model");
    render(<NewDocumentPanel />);
    await waitFor(async () => expect((await chips())[0]!.textContent).toContain(MODEL[0]!.text));
  });

  it("a chip with no chat open starts a fresh thread with the text in the box; nothing is sent", async () => {
    render(<NewDocumentPanel />);
    fireEvent.click((await chips())[0]!);
    expect(ws.startFreshMoeThread).toHaveBeenCalledWith(PROMPT_SETS[0]![0]!.fill);
    expect(ws.openMoeWithPrompt).not.toHaveBeenCalled();
    expect(apiFetchImpl.mock.calls.some(([p]) => String(p).includes("/moe/run"))).toBe(false);
  });

  it("a chip with a chat open fills that chat's box on the Chat tab; nothing is sent", async () => {
    useSessionsStore.setState({ currentRunId: "run-1", currentRunWorkspaceId: "w1" } as never);
    render(<NewDocumentPanel />);
    fireEvent.click((await chips())[1]!);
    expect(ws.setMoePanelTab).toHaveBeenCalledWith("chat");
    expect(ws.openMoeWithPrompt).toHaveBeenCalledWith({
      prompt: PROMPT_SETS[0]![1]!.fill,
      append: true,
    });
    expect(ws.startFreshMoeThread).not.toHaveBeenCalled();
  });

  it("one GET per open: the chats and documents loading after the panel mounts don't ask again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useDocumentStore.setState({ fetchStatus: "loading", docOrder: [] } as never);
    render(<NewDocumentPanel />);
    await chips();
    act(() => {
      useDocumentStore.setState({
        fetchStatus: "ok",
        docOrder: ["d1"],
        docsById: { d1: { title: "Ports.docx", version: 1, lastSavedAt: null } } as never,
      } as never);
      useSessionsStore.setState({
        sessionsByWorkspace: {
          w1: {
            runs: [{ id: "r0", status: "completed", ended_at: "2026-10-20T10:00:00Z" }],
            loadedAt: 1,
          },
        },
      } as never);
    });
    await act(async () => {
      vi.advanceTimersByTime(SUGGESTIONS_REFETCH_DEBOUNCE_MS * 3);
    });
    expect(suggestionGets()).toHaveLength(1);
  });

  it("asks again when the workspace changes: a document made or uploaded, an answer finished", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useDocumentStore.setState({ fetchStatus: "ok" } as never);
    useSessionsStore.setState({
      sessionsByWorkspace: { w1: { runs: [], loadedAt: 1 } },
    } as never);
    render(<NewDocumentPanel />);
    await chips();
    expect(suggestionGets()).toHaveLength(1);
    act(() => {
      useDocumentStore.setState({
        docOrder: ["d1"],
        docsById: { d1: { title: "Ports.docx", version: 1, lastSavedAt: null } } as never,
      } as never);
    });
    await act(async () => {
      vi.advanceTimersByTime(SUGGESTIONS_REFETCH_DEBOUNCE_MS + 10);
    });
    await waitFor(() => expect(suggestionGets()).toHaveLength(2));
    act(() => {
      useSessionsStore.setState({
        sessionsByWorkspace: {
          w1: {
            runs: [{ id: "r1", status: "completed", ended_at: "2026-10-21T10:00:00Z" }],
            loadedAt: 2,
          },
        },
      } as never);
    });
    await act(async () => {
      vi.advanceTimersByTime(SUGGESTIONS_REFETCH_DEBOUNCE_MS + 10);
    });
    await waitFor(() => expect(suggestionGets()).toHaveLength(3));
  });

  it("shows placeholder chips (refresh waiting) until the first answer", async () => {
    let answer: (v: unknown) => void = () => {};
    apiFetchImpl.mockImplementation((path: string) =>
      path.startsWith("/moe/suggestions") ? new Promise((r) => (answer = r)) : Promise.resolve([])
    );
    render(<NewDocumentPanel />);
    expect(screen.getAllByTestId("home-prompt-chip-placeholder")).toHaveLength(3);
    expect(
      screen.getByRole("button", { name: HOME_COPY.morePrompts }).getAttribute("aria-busy")
    ).toBe("true");
    await act(async () => {
      answer({ chips: MODEL, source: "model" });
    });
    expect((await chips())[0]!.textContent).toContain(MODEL[0]!.text);
  });
});

describe("NewDocumentPanel — Start from scratch", () => {
  // S4 (D19) — both used to be the literal "Untitled", so a workspace of new documents read as identical rows.
  it("gives a blank simple.doc and a blank Word document a name of their own", async () => {
    render(<NewDocumentPanel />);
    fireEvent.click(screen.getByTestId("new-document-simpledoc"));
    await waitFor(() => expect(doc.createSimpleDoc).toHaveBeenCalledWith("Untitled simpledoc"));
    await waitFor(() => expect(ws.setDocPanelOpen).toHaveBeenCalledWith(true));
    fireEvent.click(screen.getByTestId("new-document-word"));
    await waitFor(() => expect(doc.createDocument).toHaveBeenCalledWith("Untitled Document.docx"));
  });

  it("numbers the next one rather than repeating a name already in the workspace", async () => {
    useDocumentStore.setState({
      docsById: { a: { title: "Untitled Document.docx" }, b: { title: "Untitled simpledoc" } },
    } as never);
    render(<NewDocumentPanel />);
    fireEvent.click(screen.getByTestId("new-document-word"));
    await waitFor(() =>
      expect(doc.createDocument).toHaveBeenCalledWith("Untitled Document 2.docx")
    );
    await waitFor(() =>
      expect((screen.getByTestId("new-document-simpledoc") as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    fireEvent.click(screen.getByTestId("new-document-simpledoc"));
    await waitFor(() => expect(doc.createSimpleDoc).toHaveBeenCalledWith("Untitled simpledoc 2"));
  });

  it("uploads a blank PowerPoint and a blank Excel file under names not already taken", async () => {
    render(<NewDocumentPanel />);
    fireEvent.click(screen.getByTestId("new-document-powerpoint"));
    await waitFor(() => expect(doc.uploadFile).toHaveBeenCalledTimes(1));
    const pptx = doc.uploadFile.mock.calls[0]![0];
    expect(pptx.name).toMatch(/^Untitled Presentation.+\.pptx$/);
    expect(pptx.name).not.toBe("Untitled Presentation.pptx");
    await waitFor(() =>
      expect((screen.getByTestId("new-document-excel") as HTMLButtonElement).disabled).toBe(false)
    );
    fireEvent.click(screen.getByTestId("new-document-excel"));
    await waitFor(() => expect(doc.uploadFile).toHaveBeenCalledTimes(2));
    expect(doc.uploadFile.mock.calls[1]![0].name).toBe("Untitled Spreadsheet.xlsx");
  });

  it("has exactly the four blank documents (upload moved to Import)", () => {
    render(<NewDocumentPanel />);
    const scratch = screen.getByRole("heading", { name: PANEL_COPY.fromScratch }).parentElement!;
    // Each tile's text is its format icon's letter, then its label.
    const labels = within(scratch)
      .getAllByRole("button")
      .map((b) => b.lastElementChild?.textContent);
    expect(labels).toEqual(["simpledoc", "DOCX", "XLSX", "PPTX"]);
  });
});

describe("NewDocumentPanel — Import from your computer", () => {
  it("the drop area opens the file picker", () => {
    render(<NewDocumentPanel />);
    const click = vi.spyOn(fileInput(), "click");
    fireEvent.click(screen.getByTestId("new-document-upload"));
    expect(click).toHaveBeenCalled();
  });

  // S4 (D12) — an upload used to land as a sidebar row and nothing else.
  it("opens an uploaded file in a tab and says it uploaded", async () => {
    render(<NewDocumentPanel />);
    fireEvent.change(fileInput(), { target: { files: [new File(["pdf"], "Ledger 2026.pdf")] } });
    await waitFor(() => expect(doc.openCreatedDocument).toHaveBeenCalledWith("file-1"));
    expect(ws.setDocPanelOpen).toHaveBeenCalledWith(true);
    expect(toastMock).toHaveBeenCalledWith("Ledger 2026.pdf uploaded");
  });

  it("counts several uploads, and says which ones didn't make it", async () => {
    doc.uploadFile
      .mockImplementationOnce(async () => "file-1")
      .mockImplementationOnce(async () => {
        throw new Error("too big");
      })
      .mockImplementationOnce(async () => "file-3");
    render(<NewDocumentPanel />);
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["a"], "a.pdf"), new File(["b"], "b.pdf"), new File(["c"], "c.pdf")],
      },
    });
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith("1 of 3 files didn't upload."));
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith("2 files uploaded"));
    expect(doc.openCreatedDocument).toHaveBeenCalledWith("file-3");
  });

  it("files dragged over ANY part of the panel show the overlay, without flicker over children, and upload on drop", async () => {
    render(<NewDocumentPanel />);
    const panel = screen.getByTestId("new-document-panel");
    const child = screen.getByTestId("new-document-word");
    const file = new File(["x"], "Rates.xlsx");
    fireEvent.dragEnter(panel, filesDrag([file]));
    expect(screen.getByTestId("new-document-drop-overlay").textContent).toBe(
      "Drop to add to Kerala ports"
    );
    // Crossing into a child fires enter on the child, then leave on the parent: still dragging.
    fireEvent.dragEnter(child, filesDrag([file]));
    fireEvent.dragLeave(panel, filesDrag([file]));
    expect(screen.getByTestId("new-document-drop-overlay")).toBeDefined();
    fireEvent.drop(child, filesDrag([file]));
    expect(screen.queryByTestId("new-document-drop-overlay")).toBeNull();
    await waitFor(() => expect(doc.uploadFile).toHaveBeenCalledWith(file));
  });

  it("leaving the panel hides the overlay", () => {
    render(<NewDocumentPanel />);
    const panel = screen.getByTestId("new-document-panel");
    fireEvent.dragEnter(panel, filesDrag([]));
    fireEvent.dragLeave(panel, filesDrag([]));
    expect(screen.queryByTestId("new-document-drop-overlay")).toBeNull();
  });

  it("a drag with no files (text, a link) is not a file drop", () => {
    render(<NewDocumentPanel />);
    const panel = screen.getByTestId("new-document-panel");
    const drag = filesDrag([], ["text/plain"]);
    fireEvent.dragEnter(panel, drag);
    expect(screen.queryByTestId("new-document-drop-overlay")).toBeNull();
    fireEvent.drop(panel, drag);
    expect(doc.uploadFile).not.toHaveBeenCalled();
  });

  it("a dropped file of a kind the workspace can't take is named and not uploaded", async () => {
    render(<NewDocumentPanel />);
    const panel = screen.getByTestId("new-document-panel");
    fireEvent.drop(panel, filesDrag([new File(["x"], "archive.zip")]));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(UPLOAD_COPY.wrongKind("archive.zip"))
    );
    expect(doc.uploadFile).not.toHaveBeenCalled();
  });

  it("files dropped during an upload are queued, named, and uploaded after it (review S-5)", async () => {
    let finishFirst: () => void = () => {};
    doc.uploadFile.mockImplementationOnce(
      () => new Promise<string>((resolve) => (finishFirst = () => resolve("file-1")))
    );
    render(<NewDocumentPanel />);
    const panel = screen.getByTestId("new-document-panel");
    fireEvent.drop(panel, filesDrag([new File(["a"], "a.pdf")]));
    await waitFor(() => expect(doc.uploadFile).toHaveBeenCalledTimes(1));
    fireEvent.drop(panel, filesDrag([new File(["b"], "b.pdf")]));
    expect(toastMock).toHaveBeenCalledWith(UPLOAD_COPY.queued(["b.pdf"]));
    expect(doc.uploadFile).toHaveBeenCalledTimes(1);
    finishFirst();
    await waitFor(() => expect(doc.uploadFile).toHaveBeenCalledTimes(2));
    expect(doc.uploadFile.mock.calls[1]![0].name).toBe("b.pdf");
  });

  it("files dropped while a new document is being made wait for it, named, then upload", async () => {
    let finishCreate: () => void = () => {};
    doc.createDocument.mockImplementationOnce(
      () => new Promise<string>((resolve) => (finishCreate = () => resolve("docx-1")))
    );
    render(<NewDocumentPanel />);
    fireEvent.click(screen.getByTestId("new-document-word"));
    await waitFor(() => expect(doc.createDocument).toHaveBeenCalled());
    fireEvent.drop(screen.getByTestId("new-document-panel"), filesDrag([new File(["c"], "c.pdf")]));
    expect(toastMock).toHaveBeenCalledWith(UPLOAD_COPY.queued(["c.pdf"]));
    expect(doc.uploadFile).not.toHaveBeenCalled();
    finishCreate();
    await waitFor(() => expect(doc.uploadFile).toHaveBeenCalledTimes(1));
    expect(doc.uploadFile.mock.calls[0]![0].name).toBe("c.pdf");
  });

  it("a document that can't be made says so in plain words, not the server's code (review N-10)", async () => {
    doc.createDocument.mockImplementationOnce(async () => {
      throw new Error("HTTP 500");
    });
    render(<NewDocumentPanel />);
    fireEvent.click(screen.getByTestId("new-document-word"));
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith(PANEL_COPY.createFailed));
    expect(toastMock.mock.calls.some(([m]) => String(m).includes("HTTP"))).toBe(false);
  });
});
