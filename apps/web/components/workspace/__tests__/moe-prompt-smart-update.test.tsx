// @vitest-environment jsdom

/**
 * Smart update in the Moe chat: the "/" menu, /update and /docx, "Add to simpledoc" on the byline and the placeholder.
 * (/update itself is covered in moe-prompt-filing.test.tsx.) Mounts the whole MoePrompt with `runMoe` and the
 * smart-update API mocked (the idiom moe-byline.test.tsx explains).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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

const api = vi.hoisted(() => ({
  apiGetUpdate: vi.fn(),
  apiApplyUpdate: vi.fn(),
  apiRestoreDocVersion: vi.fn(),
  apiExportDocx: vi.fn(),
}));
vi.mock("@/lib/api-smart-update", () => api);

const toast = vi.hoisted(() => vi.fn());
vi.mock("@simplesurface/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplesurface/ui")>()),
  toast,
}));

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useDocumentStore } from "@/lib/document-store";
import { useSessionsStore } from "@/lib/sessions-store";

const DOC = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const RUN_COMPLETED = { runId: "r1", stopReason: null, sources: [], fallbackUsed: false };

function seedDocs(open: boolean) {
  useDocumentStore.setState({
    docsById: {
      [DOC]: { id: DOC, title: "Market report", format: "simpledoc" } as never,
      [OTHER]: { id: OTHER, title: "Pricing notes", format: "simpledoc" } as never,
    },
    activeDocumentId: open ? DOC : null,
  });
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: open });
}

const input = () => screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement;

function optsAt(n: number): RunMoeOptions {
  const call = runMoeMock.mock.calls[n];
  if (!call) throw new Error(`runMoe was not called a ${n + 1}th time`);
  return call[0];
}

/** One finished answer in thread r1. */
function finishAnAnswer() {
  fireEvent.change(input(), { target: { value: "How big is the market?" } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
  act(() => {
    optsAt(0).onRunStarted?.("r1");
    optsAt(0).onText?.("The market grew 14% last year.");
    optsAt(0).onRunCompleted?.(RUN_COMPLETED);
  });
}

// The whole chat is mounted and the machine may be busy: give async finds room.
configure({ asyncUtilTimeout: 5000 });

beforeEach(() => {
  // The composer keeps a draft per workspace; a draft left by one test must not open the next one.
  window.localStorage.clear();
  for (const f of Object.values(api)) f.mockReset();
  toast.mockReset();
  runMoeMock.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  seedDocs(false);
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false, docPanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

describe("MoePrompt — the / suggestions", () => {
  it("shows while the whole message is one /token, never takes focus, and a pick fills the box", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    input().focus();
    fireEvent.keyDown(input(), { key: "/" });
    // The keystroke is not swallowed: "/" is just a character.
    expect(input().value).toBe("");
    fireEvent.change(input(), { target: { value: "/" } });
    const list = screen.getByTestId("moe-slash-suggestions");
    expect(list).toBeTruthy();
    expect(document.activeElement).toBe(input());
    // No answer yet: only the commands that need nothing.
    expect(
      screen.getAllByTestId("moe-slash-suggestion-row").map((r) => r.getAttribute("data-command"))
    ).toEqual(["update", "export_docx", "picture"]);

    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Tab" });
    expect(input().value).toBe("/docx ");
    expect(screen.queryByTestId("moe-slash-suggestions")).toBeNull();
    expect(runMoeMock).not.toHaveBeenCalled();
  });

  it("offers the deck, simpledoc and spreadsheet asks once there is an answer, and a pick only fills the box", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnAnswer();
    fireEvent.change(input(), { target: { value: "/dec" } });
    const row = screen.getByTestId("moe-slash-suggestion-row");
    expect(row.getAttribute("data-command")).toBe("deck");
    fireEvent.click(row);
    expect(input().value).toBe("Make a deck from this chat. Show me the outline first.");
    expect(runMoeMock).toHaveBeenCalledTimes(1); // the answer's own run; the command sent nothing
  });

  it("Enter on a typed /deck fills the box instead of sending it", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnAnswer();
    fireEvent.change(input(), { target: { value: "/deck" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    expect(input().value).toContain("Make a deck from this chat");
    expect(runMoeMock).toHaveBeenCalledTimes(1);
  });

  it("does not show for a slash in the middle of a message, and types it literally", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "see https:/" } });
    expect(screen.queryByTestId("moe-slash-suggestions")).toBeNull();
    fireEvent.change(input(), { target: { value: "/update now" } });
    expect(screen.queryByTestId("moe-slash-suggestions")).toBeNull();
    fireEvent.change(input(), { target: { value: "/usr" } });
    expect(screen.queryByTestId("moe-slash-suggestions")).toBeNull();
  });

  it("a message that is only /usr (no command) is sent to Moe as typed", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "/usr" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    expect(optsAt(0).prompt).toBe("/usr");
  });
});

describe("MoePrompt — /update and the answer actions", () => {
  it("in a chat with no run yet says to ask Moe something first and sends nothing", () => {
    seedDocs(true);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(input(), { target: { value: "/update" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("Ask Moe something first"));
    expect(runMoeMock).not.toHaveBeenCalled();
    expect(input().value).toBe("/update");
  });

  it("/update with words is one normal Moe turn that carries the words", () => {
    seedDocs(true);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnAnswer();
    fireEvent.change(input(), { target: { value: "/update focus on pricing" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    expect(runMoeMock).toHaveBeenCalledTimes(2);
    expect(optsAt(1).prompt).toBe("Add to the simpledoc: focus on pricing");
  });

  it("Add to report is a plain link on the byline whether or not a simple.doc is open", () => {
    seedDocs(true);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnAnswer();
    const add = screen.getByTestId("moe-add-to-report");
    expect(screen.getByTestId("moe-byline-links").contains(add)).toBe(true);
    expect(add.className).not.toContain("bg-accent-amber");
    expect(screen.queryByTestId("moe-create-report")).toBeNull();
  });
});

describe("MoePrompt — /docx", () => {
  it("makes the DOCX file from the open simple.doc and shows its file card", async () => {
    seedDocs(true);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnAnswer();
    api.apiExportDocx.mockResolvedValue({ documentId: "w1", fileName: "Market report.docx" });
    fireEvent.change(input(), { target: { value: "/docx" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    expect(api.apiExportDocx).toHaveBeenCalledTimes(1);
    expect(api.apiExportDocx).toHaveBeenCalledWith(DOC);
    const card = await screen.findByTestId("moe-document-card");
    expect(card.textContent).toContain("Market report.docx");
    expect(card.getAttribute("data-document-id")).toBe("w1");
  });
});

describe("MoePrompt — placeholder", () => {
  it("names the open simple.doc in the placeholder", () => {
    seedDocs(true);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    expect(input().placeholder).toBe("Ask about Market report…");
  });
});
