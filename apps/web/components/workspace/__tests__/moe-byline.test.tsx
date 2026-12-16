// @vitest-environment jsdom

/**
 * Release #73 — Moe's byline (contract §2 "Byline"). The row of boxed buttons under answers and "Create simple.doc"
 * are gone; "Copy · Put on canvas · Add to simpledoc" sit under the answer's body (14 Oct; before, on Moe's name line),
 * shown on hover or focus of the answer and always at ≤640px and on touch. Also the Ack (`run:ack`, the working strip's line until the answer arrives), the
 * workspace facts sent with every run, and the opening line of an idle new chat.
 *
 * Mounts the whole MoePrompt with `runMoe` mocked, driving the SSE handlers against the options object it was
 * called with — the idiom moe-prompt-cancel-and-scroll.test.tsx explains.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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
import { useWorkspaceStore, type OpenTab } from "@/lib/workspace-store";
import { useDocumentStore } from "@/lib/document-store";
import { useSessionsStore } from "@/lib/sessions-store";

const RUN_COMPLETED = { runId: "r1", stopReason: null, sources: [], fallbackUsed: false };
const DOC_A = "11111111-1111-4111-8111-111111111111";
const DOC_B = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
  // Each test starts with no chat open: a run left by an earlier test would make the panel load that thread.
  useSessionsStore.setState({
    currentRunId: null,
    currentRunWorkspaceId: null,
    sessionsByWorkspace: {},
  });
});

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false });
});

function ask(text: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
}

function optsAt(n: number): RunMoeOptions {
  const call = runMoeMock.mock.calls[n];
  if (!call) throw new Error(`runMoe was not called a ${n + 1}th time`);
  return call[0];
}

function finishedAnswer(text = "The market grew 14% last year.") {
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  ask("How big is the market?");
  act(() => {
    optsAt(0).onText?.(text);
    optsAt(0).onRunCompleted?.(RUN_COMPLETED);
  });
}

describe("MoePrompt — the byline on a finished answer", () => {
  it("puts Copy · Put on canvas · Add to report under the answer's body, not on Moe's name line", () => {
    finishedAnswer();
    const byline = screen.getByTestId("moe-byline");
    const links = screen.getByTestId("moe-byline-links");
    expect(byline.contains(links)).toBe(false);
    expect(byline.textContent).toBe("Moe");
    // After the answer's body.
    expect(
      screen.getByTestId("moe-answer").compareDocumentPosition(links) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(links.textContent).toBe("Copy·Put on canvas·Add to simpledoc");
    expect(links.contains(screen.getByTestId("moe-copy-answer"))).toBe(true);
    expect(links.contains(screen.getByTestId("moe-put-on-canvas"))).toBe(true);
    expect(links.contains(screen.getByTestId("moe-add-to-report"))).toBe(true);
    // The old row and "Create simple.doc" are gone.
    expect(screen.queryByTestId("moe-answer-actions")).toBeNull();
    expect(screen.queryByTestId("moe-create-report")).toBeNull();
    expect(document.body.textContent).not.toContain("Create simple.doc");
  });

  it("shows the links on hover or focus of the answer, and always at ≤640px and on touch", () => {
    finishedAnswer();
    const cls = screen.getByTestId("moe-byline-links").className;
    expect(cls).toContain("opacity-0");
    expect(cls).toContain("group-hover/answer:opacity-100");
    expect(cls).toContain("group-focus-within/answer:opacity-100");
    expect(cls).toContain("max-[640px]:opacity-100");
    expect(cls).toContain("[@media(hover:none)]:opacity-100");
    // The answer is the hover/focus group, and can be reached by keyboard.
    const answer = screen.getByTestId("moe-byline").parentElement!;
    expect(answer.className).toContain("group/answer");
    expect(answer.getAttribute("tabindex")).toBe("0");
  });

  it("never lets the thread scroll sideways; a wide table scrolls inside its own box", () => {
    finishedAnswer(
      ["| a | b | c | d | e | f |", "|---|---|---|---|---|---|", "| 1 | 2 | 3 | 4 | 5 | 6 |"].join(
        "\n"
      )
    );
    const thread = screen.getByTestId("moe-prompt-thread");
    expect(thread.className).toContain("overflow-y-auto");
    expect(thread.className).toContain("overflow-x-hidden");
    // The table's own box scrolls; its Copy button sits above that box, so it never scrolls away or covers a heading.
    const box = screen.getByTestId("markdown-table-scroll");
    expect(box.className).toContain("overflow-x-auto");
    expect(box.className).toContain("max-w-full");
    expect(screen.getByTestId("markdown-table-wrapper").className).toContain("max-w-full");
  });

  it("offers no links while the answer is still streaming", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the market?");
    act(() => {
      optsAt(0).onText?.("The market grew");
    });
    expect(screen.getByTestId("moe-byline")).toBeTruthy();
    expect(screen.queryByTestId("moe-byline-links")).toBeNull();
    expect(screen.queryByTestId("moe-copy-answer")).toBeNull();
  });

  it("offers no links on a run that stopped before it said anything", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the market?");
    act(() => optsAt(0).onRunStarted?.("r1"));
    fireEvent.click(screen.getByLabelText("Cancel Moe run"));
    expect(screen.getByTestId("moe-cancelled-marker")).toBeTruthy();
    expect(screen.queryByTestId("moe-byline-links")).toBeNull();
  });
});

describe("MoePrompt — the Ack", () => {
  it("is the working strip's line until the answer arrives, and is never kept as the answer", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the market?");
    act(() => {
      optsAt(0).onAck?.({ text: "Looking up the market size in two industry reports." });
    });
    expect(screen.getByTestId("moe-working-line").textContent).toContain(
      "Looking up the market size in two industry reports."
    );
    act(() => {
      optsAt(0).onText?.("The market grew 14% last year.");
    });
    expect(screen.queryByTestId("moe-working-line")).toBeNull();
    act(() => {
      optsAt(0).onRunCompleted?.(RUN_COMPLETED);
    });
    expect(document.body.textContent).not.toContain("Looking up the market size");
  });
});

describe("MoePrompt — workspace facts", () => {
  it("sends the open tabs (most recent first), the document panel and the canvas with every run", () => {
    const tabs: OpenTab[] = [
      {
        docId: DOC_A,
        format: "docx",
        openedAt: 1,
        lastActiveAt: Date.parse("2026-10-08T10:00:00Z"),
        live: true,
      },
      {
        docId: DOC_B,
        format: "pdf",
        openedAt: 2,
        lastActiveAt: Date.parse("2026-10-08T10:05:00Z"),
        live: true,
      },
      // Not a stored document: nothing for the briefing.
      { docId: "draft-1", format: "docx", openedAt: 3, lastActiveAt: 5, live: true },
    ];
    useWorkspaceStore.setState({ openTabs: tabs, docPanelOpen: true, canvasVisible: false });
    finishedAnswer();
    expect(optsAt(0).workspace).toEqual({
      openTabs: [
        { documentId: DOC_B, lastActiveAt: "2026-10-08T10:05:00.000Z" },
        { documentId: DOC_A, lastActiveAt: "2026-10-08T10:00:00.000Z" },
      ],
      docPanelOpen: true,
      canvasOpen: false,
    });
    ask("And next year?");
    expect(optsAt(1).workspace?.openTabs).toHaveLength(2);
  });
});

describe("MoePrompt — idle, new thread", () => {
  it("opens with one line naming the workspace files, and no starter chips", async () => {
    useDocumentStore.setState({
      docOrder: ["a", "b", "c"],
      docsById: {
        a: { id: "a", title: "Euromonitor coffee pods DE 2025.xlsx" },
        b: { id: "b", title: "Supplier RFI responses.docx" },
        c: { id: "c", title: "Nestlé annual report 2025.pdf" },
      },
    } as unknown as Partial<ReturnType<typeof useDocumentStore.getState>>);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    // Home v3 walk S7: while the workspace's chat list is on its way the panel says so; the line follows once it is in.
    expect((await screen.findByTestId("moe-opening-line")).textContent).toBe(
      "Three files here: Euromonitor coffee pods DE 2025.xlsx, Supplier RFI responses.docx, Nestlé annual report 2025.pdf. Ask about them, or anything."
    );
    expect(screen.queryByTestId("moe-welcome")).toBeNull();
    expect(screen.queryByTestId("moe-welcome-chip")).toBeNull();
    expect(document.body.textContent).not.toContain("Research assistant for market");
    useDocumentStore.setState({ docOrder: [], docsById: {} } as unknown as Partial<
      ReturnType<typeof useDocumentStore.getState>
    >);
  });
});
