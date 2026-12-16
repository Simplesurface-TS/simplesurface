// @vitest-environment jsdom

/**
 * Home v3 walk B1 — after a workspace with a Moe chat, going Home and sending
 * (or switcher → New workspace) opened the new workspace's panel on the OLD
 * workspace's run: two 404s, no user message, then a crash in onText. The run
 * pointer is now scoped to its workspace (sessions-store) and every Moe write
 * is stamped with it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import type { SessionDetail } from "@/lib/sessions-api";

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
vi.mock("@/lib/moe-studio/use-visible-models", () => ({
  useVisibleModels: () => ({ models: [], isLoading: false, error: null }),
}));
vi.mock("@/lib/sources-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sources-api")>();
  return {
    ...actual,
    fetchSessionSources: vi.fn().mockResolvedValue([]),
    fetchSessionCitations: vi.fn().mockResolvedValue([]),
  };
});

/** Each mocked run hands back its own stop spy: a strict-mode remount must never call it (point 67). */
const runMoeMock = vi.hoisted(() => vi.fn<(options: RunMoeOptions) => () => void>(() => vi.fn()));
/** The stop the nth run (0-based) handed back. */
const stopOf = (n: number) => runMoeMock.mock.results[n]!.value as ReturnType<typeof vi.fn>;
vi.mock("@/lib/moe-run", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/moe-run")>();
  return { ...actual, runMoe: runMoeMock };
});
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn().mockResolvedValue({}) };
});

const fetchSessionsMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 })
);
const fetchSessionDetailMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: fetchSessionsMock,
    fetchSessionDetail: fetchSessionDetailMock,
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});
vi.mock("@/lib/api-filing", () => ({
  apiFileThread: vi.fn().mockResolvedValue(null),
  apiGetThreadReportState: vi.fn().mockResolvedValue({ documentId: null, exploring: false }),
  apiAnswerFiling: vi.fn(),
  apiUndoFiling: vi.fn(),
}));

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { writeWorkspaceLaunchIntent } from "@/lib/workspace-launch-intent";

beforeEach(() => {
  window.localStorage.clear();
  runMoeMock.mockClear();
  fetchSessionDetailMock.mockReset();
  fetchSessionsMock.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, pendingMoeAutoRun: null });
  // Workspace A's chat was on screen before the analyst went Home.
  useSessionsStore.setState({
    currentRunId: "run-A",
    currentRunWorkspaceId: "ws-A",
    sessionsByWorkspace: {},
  });
});

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false, pendingMoeAutoRun: null });
  useSessionsStore.setState({
    currentRunId: null,
    currentRunWorkspaceId: null,
    sessionsByWorkspace: {},
  });
});

const fetchedForB = () =>
  fetchSessionDetailMock.mock.calls.filter(([ws]) => ws === "ws-B").map(([, run]) => run);

describe("Home v3 walk B1 — Moe state never crosses workspaces", () => {
  it("workspace with a chat → Home → send: the new workspace shows the message and never fetches the old run", async () => {
    useWorkspaceStore.setState({
      pendingMoeAutoRun: { prompt: "What is the population of Pune?", nonce: "ws-B:1" },
    });
    render(<MoePrompt workspaceName="ws-B" workspaceId="ws-B" />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });

    expect(fetchSessionDetailMock.mock.calls.some(([, run]) => run === "run-A")).toBe(false);
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    const opts = runMoeMock.mock.calls[0]![0];
    expect(opts.prompt).toBe("What is the population of Pune?");
    // A new chat in workspace B, not a continuation of A's.
    expect(opts.sessionId).toBeUndefined();
    expect(screen.getAllByTestId(/^moe-user-message-/)).toHaveLength(1);

    // The answer streams in without a crash.
    act(() => {
      opts.onRunStarted?.("run-B");
      opts.onText?.("About 7 million.");
      opts.onRunCompleted?.({ runId: "run-B", stopReason: null, sources: [], fallbackUsed: false });
    });
    expect(screen.getByText("About 7 million.")).toBeTruthy();
    expect(useSessionsStore.getState()).toMatchObject({
      currentRunId: "run-B",
      currentRunWorkspaceId: "ws-B",
    });
  });

  it("switcher → New workspace (the chat stays mounted, the workspace changes): no fetch of the old run", async () => {
    const { rerender } = render(<MoePrompt workspaceName="ws-A" workspaceId="ws-A" />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    fetchSessionDetailMock.mockClear();
    rerender(<MoePrompt workspaceName="Untitled" workspaceId="ws-B" />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(fetchedForB()).toEqual([]);
    expect(useSessionsStore.getState().currentRunIdIn("ws-B")).toBeNull();
  });

  it("a run picked without a workspace (palette, canvas, bench) is adopted by the open chat", async () => {
    fetchSessionDetailMock.mockResolvedValue(null);
    useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null });
    render(<MoePrompt workspaceName="ws-B" workspaceId="ws-B" />);
    act(() => useSessionsStore.getState().setCurrentRunId("run-B2"));
    expect(useSessionsStore.getState()).toMatchObject({
      currentRunId: "run-B2",
      currentRunWorkspaceId: "ws-B",
    });
  });
});

describe("Home v3 walk S7 — a reload shows that the chat is loading", () => {
  it("says 'Loading your chat…' until the workspace's chat list arrives, then shows the chat or the opening line", async () => {
    useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null });
    let resolveList: (v: unknown) => void = () => {};
    fetchSessionsMock.mockImplementationOnce(() => new Promise((r) => (resolveList = r)));
    render(<MoePrompt workspaceName="ws-C" workspaceId="ws-C" />);
    expect(screen.getByTestId("moe-thread-loading").textContent).toBe("Loading your chat…");
    await act(async () => {
      resolveList({ runs: [], limit: 20, offset: 0 });
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(screen.queryByTestId("moe-thread-loading")).toBeNull();
  });
});

describe("Home v3 re-walk N2 — a workspace just made has no chat to load", () => {
  it("never says 'Loading your chat…' while a brand-new workspace's (empty) chat list is on its way", () => {
    useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null });
    fetchSessionsMock.mockImplementationOnce(() => new Promise(() => {}));
    writeWorkspaceLaunchIntent("ws-new", { kind: "new-workspace" });
    render(<MoePrompt workspaceName="Untitled" workspaceId="ws-new" />);
    expect(screen.queryByTestId("moe-thread-loading")).toBeNull();
  });
});
