// @vitest-environment jsdom

/**
 * Wave 1 — files in the composer. The paperclip uploads a file Moe can read to the workspace (chip: uploading →
 * ready / failed), the @-menu adds workspace documents (several), and the send carries the ready ones as
 * `documentIds` and shows their names on the user's message.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RunMoeOptions } from "@/lib/moe-run";

vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
}));

vi.mock("@/lib/moe-studio/use-connectors", () => ({
  useConnectors: () => ({ connectors: [] }),
}));

const runMoeMock = vi.hoisted(() => vi.fn<(options: RunMoeOptions) => () => void>(() => () => {}));
vi.mock("@/lib/moe-run", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/moe-run")>();
  return { ...actual, runMoe: runMoeMock };
});

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn().mockResolvedValue({}) };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useDocumentStore } from "@/lib/document-store";

/** A promise the test settles by hand, standing in for one upload. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const uploads: {
  file: File;
  options?: { open?: boolean };
  d: ReturnType<typeof deferred<string | null>>;
}[] = [];
const uploadFile = vi.fn((file: File, options?: { open?: boolean }) => {
  const d = deferred<string | null>();
  uploads.push({ file, options, d });
  return d.promise;
});

const file = (name: string, type = "") => new File(["x"], name, { type });

function pick(...files: File[]) {
  fireEvent.change(screen.getByTestId("moe-attachment-file-input"), { target: { files } });
}

function send(text: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
}

const chips = () => screen.queryByTestId("moe-file-chips");

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, activeContext: null });
  useDocumentStore.setState({ docsById: {}, activeDocumentId: null, uploadFile });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  uploads.length = 0;
  uploadFile.mockClear();
  runMoeMock.mockClear();
  useWorkspaceStore.setState({ moePanelOpen: false });
});

describe("MoePrompt — attached files", () => {
  it("uploads a readable file without opening it, shows its state, and sends only ready files", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    pick(file("Q3 memo.pdf", "application/pdf"), file("rows.tsv"));

    // Both upload; neither opens as the active document. The .tsv is stored under its proper type.
    expect(uploadFile).toHaveBeenCalledTimes(2);
    expect(uploads.map((u) => u.options)).toEqual([{ open: false }, { open: false }]);
    expect(uploads[1]!.file.type).toBe("text/tab-separated-values");
    expect(within(chips()!).getAllByText("Uploading…")).toHaveLength(2);

    // Sending while a file is still uploading waits.
    send("What does the memo say?");
    expect(runMoeMock).not.toHaveBeenCalled();

    await act(async () => {
      uploads[0]!.d.resolve("doc-memo");
      uploads[1]!.d.reject(new Error("file_type_not_allowed: text/tab-separated-values"));
    });
    expect(within(chips()!).queryByText("Uploading…")).toBeNull();
    expect(within(chips()!).getByText("Couldn't upload")).toBeTruthy();

    send("What does the memo say?");
    expect(runMoeMock).toHaveBeenCalledOnce();
    expect(runMoeMock.mock.calls[0]![0].documentIds).toEqual(["doc-memo"]);
    // No scope prefix: the prompt goes as typed.
    expect(runMoeMock.mock.calls[0]![0].prompt).toBe("What does the memo say?");

    // The chips clear on send; the user's message names the file it was sent with.
    expect(chips()).toBeNull();
    const files = screen.getByTestId("moe-user-message-files-0");
    expect(files.textContent).toContain("Q3 memo.pdf");
    expect(files.textContent).not.toContain("rows.tsv");
  });

  it("removing a chip removes the file from the request", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    pick(file("a.docx"), file("b.xlsx"));
    await act(async () => {
      uploads[0]!.d.resolve("doc-a");
      uploads[1]!.d.resolve("doc-b");
    });
    fireEvent.click(screen.getByLabelText("Remove a.docx"));
    send("Compare");
    expect(runMoeMock.mock.calls[0]![0].documentIds).toEqual(["doc-b"]);
  });

  it("refuses a file Moe can't read, and caps files at five", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    pick(file("archive.zip", "application/zip"));
    expect(uploadFile).not.toHaveBeenCalled();
    expect(chips()).toBeNull();

    pick(...["1", "2", "3", "4", "5", "6"].map((n) => file(`${n}.csv`, "text/csv")));
    expect(uploadFile).toHaveBeenCalledTimes(5);
  });

  it("@-mentions add several workspace documents, all sent as documentIds", () => {
    useDocumentStore.setState({
      docsById: {
        d1: { id: "d1", title: "Plan.pptx", format: "pptx", mimeType: "", fileId: "f1" },
        d2: { id: "d2", title: "Notes", format: "simpledoc", mimeType: "", fileId: null },
      } as never,
    });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    const input = screen.getByTestId("moe-prompt-input");

    fireEvent.keyDown(input, { key: "@" });
    fireEvent.click(
      within(screen.getByTestId("moe-mention-menu")).getByText("Plan.pptx").closest("button")!
    );
    fireEvent.keyDown(input, { key: "@" });
    fireEvent.click(
      within(screen.getByTestId("moe-mention-menu")).getByText("Notes").closest("button")!
    );
    // Picking the same document again doesn't add it twice.
    fireEvent.keyDown(input, { key: "@" });
    fireEvent.click(
      within(screen.getByTestId("moe-mention-menu")).getByText("Notes").closest("button")!
    );

    expect(within(chips()!).getAllByRole("listitem")).toHaveLength(2);
    send("Summarise both");
    expect(runMoeMock.mock.calls[0]![0].documentIds).toEqual(["d1", "d2"]);
    expect(uploadFile).not.toHaveBeenCalled();
  });
});

/**
 * Bug #45 — picking a file from the "@" menu used to leave focus on the page body, so the next keystrokes went
 * nowhere until the box was clicked again. Focus now goes back to the message box.
 */
describe("MoePrompt — focus after the @-menu", () => {
  const filterBox = () => screen.getByTestId("moe-mention-menu-input");
  const messageBox = () => screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement;

  // The composer keeps a draft per workspace; a draft left by one test would start the next one with text in the box.
  beforeEach(() => window.localStorage.clear());
  afterEach(() => window.localStorage.clear());

  function renderWithDocs() {
    useDocumentStore.setState({
      docsById: {
        d1: {
          id: "d1",
          title: "Harbor Freight Co annual summary.pdf",
          format: "pdf",
          mimeType: "application/pdf",
          fileId: "f1",
        },
        d2: { id: "d2", title: "Notes", format: "simpledoc", mimeType: "", fileId: null },
      } as never,
    });
    return render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  }

  // The panel focuses the message box 200ms after it opens; let that settle so it can't move focus mid-test.
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 250))));

  it("an Enter pick puts the cursor back in the message box, and typing lands there", async () => {
    renderWithDocs();
    await settle();
    const user = userEvent.setup();

    await user.click(messageBox());
    await user.keyboard("@");
    expect(document.activeElement).toBe(filterBox());
    await user.keyboard("Harb");
    await user.keyboard("{Enter}");

    expect(within(chips()!).getByText("Harbor Freight Co annual summary.pdf")).toBeTruthy();
    expect(screen.queryByTestId("moe-mention-menu")).toBeNull();
    expect(document.activeElement).toBe(messageBox());

    await user.keyboard("what changed?");
    expect(messageBox().value).toBe("what changed?");
  });

  it("a click pick puts the cursor back in the message box too", async () => {
    renderWithDocs();
    await settle();
    const user = userEvent.setup();

    await user.click(messageBox());
    await user.keyboard("@");
    await user.click(
      within(screen.getByTestId("moe-mention-menu")).getByText("Notes").closest("button")!
    );

    expect(document.activeElement).toBe(messageBox());
    await user.keyboard("hello");
    expect(messageBox().value).toBe("hello");
  });

  it("the caret is back where it was, and typing @ again opens the menu again", async () => {
    renderWithDocs();
    await settle();
    const user = userEvent.setup();

    fireEvent.change(messageBox(), { target: { value: "Compare with the memo" } });
    messageBox().focus();
    messageBox().setSelectionRange(13, 13); // right after "Compare with "
    await user.keyboard("@");
    await user.keyboard("Notes{Enter}");

    expect(messageBox().value).toBe("Compare with the memo");
    expect(messageBox().selectionStart).toBe(13);
    expect(messageBox().selectionEnd).toBe(13);

    await user.keyboard("@");
    expect(screen.getByTestId("moe-mention-menu")).toBeTruthy();
    expect(document.activeElement).toBe(filterBox());
  });

  it("Escape closes the menu and puts the cursor back in the message box", async () => {
    renderWithDocs();
    await settle();
    const user = userEvent.setup();

    await user.click(messageBox());
    await user.keyboard("@");
    await user.keyboard("{Escape}");

    expect(screen.queryByTestId("moe-mention-menu")).toBeNull();
    expect(chips()).toBeNull();
    expect(document.activeElement).toBe(messageBox());
    await user.keyboard("still here");
    expect(messageBox().value).toBe("still here");
  });

  it("clicking somewhere else closes the menu without pulling focus back", async () => {
    renderWithDocs();
    await settle();
    const user = userEvent.setup();

    await user.click(messageBox());
    await user.keyboard("@");
    await user.click(document.body);

    expect(screen.queryByTestId("moe-mention-menu")).toBeNull();
    expect(document.activeElement).not.toBe(messageBox());
  });
});
