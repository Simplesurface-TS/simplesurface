// @vitest-environment jsdom

/**
 * Wave 1, point 67 — the dashboard's Send starts ONE run (React strict mode runs the auto-run effect twice before the
 * pending run is cleared), and an assistant turn with nothing in it (the empty "Moe" label seen after a reload) is
 * not drawn.
 */

import { StrictMode } from "react";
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

beforeEach(() => {
  window.localStorage.clear();
  runMoeMock.mockClear();
  fetchSessionDetailMock.mockReset();
  Element.prototype.scrollIntoView = vi.fn();
  useWorkspaceStore.setState({
    moePanelOpen: true,
    docPanelOpen: false,
    pendingMoeAutoRun: null,
  });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false, pendingMoeAutoRun: null });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

describe("MoePrompt — the dashboard's Send", () => {
  it("starts one run, even when strict mode runs the effect twice", () => {
    useWorkspaceStore.setState({
      pendingMoeAutoRun: { prompt: "Size the German pod market", nonce: "ws-1:1" },
    });
    render(
      <StrictMode>
        <MoePrompt workspaceName="ws-1" workspaceId="ws-1" />
      </StrictMode>
    );
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    expect(runMoeMock.mock.calls[0]![0].prompt).toBe("Size the German pod market");
    expect(useWorkspaceStore.getState().pendingMoeAutoRun).toBeNull();
    // One user message on screen, not two.
    expect(screen.getAllByTestId(/^moe-user-message-/)).toHaveLength(1);
  });

  it("strict mode's remount does not stop the run it sent: the turn streams to the end", async () => {
    useWorkspaceStore.setState({
      pendingMoeAutoRun: { prompt: "Size the German pod market", nonce: "ws-1:1" },
    });
    render(
      <StrictMode>
        <MoePrompt workspaceName="ws-1" workspaceId="ws-1" />
      </StrictMode>
    );
    // The unmount's stop waits a tick; let it pass.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    expect(stopOf(0)).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Cancel Moe run")).toBeTruthy();
    const opts = runMoeMock.mock.calls[0]![0];
    act(() => {
      opts.onRunStarted?.("r1");
      opts.onText?.("About 40 billion.");
      opts.onRunCompleted?.({ runId: "r1", stopReason: null, sources: [], fallbackUsed: false });
    });
    expect(screen.getByText("About 40 billion.")).toBeTruthy();
    expect(screen.queryByLabelText("Cancel Moe run")).toBeNull();
    expect(stopOf(0)).not.toHaveBeenCalled();
  });

  it("a real unmount still stops the live run", async () => {
    useWorkspaceStore.setState({ pendingMoeAutoRun: { prompt: "Size it", nonce: "ws-1:1" } });
    const { unmount } = render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(stopOf(0)).toHaveBeenCalledTimes(1);
  });

  it("a run stopped before its request went out says so and offers to send again", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() =>
      useWorkspaceStore.setState({ pendingMoeAutoRun: { prompt: "Size it", nonce: "ws-1:1" } })
    );
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    act(() => runMoeMock.mock.calls[0]![0].onNotStarted?.());
    expect(screen.getByText("Didn't start.")).toBeTruthy();
    expect(screen.queryByText("Send again.")).toBeNull();
    expect(screen.getByTestId("moe-retry-button").textContent).toBe("Resend");
    expect(screen.queryByLabelText("Cancel Moe run")).toBeNull();
  });

  it("a later Send (a new nonce) starts its own run", () => {
    useWorkspaceStore.setState({ pendingMoeAutoRun: { prompt: "First", nonce: "ws-1:1" } });
    render(
      <StrictMode>
        <MoePrompt workspaceName="ws-1" workspaceId="ws-1" />
      </StrictMode>
    );
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    act(() => {
      runMoeMock.mock.calls[0]![0].onRunStarted?.("r1");
      runMoeMock.mock.calls[0]![0].onRunCompleted?.({
        runId: "r1",
        stopReason: null,
        sources: [],
        fallbackUsed: false,
      });
    });
    act(() =>
      useWorkspaceStore.setState({ pendingMoeAutoRun: { prompt: "Second", nonce: "ws-1:2" } })
    );
    expect(runMoeMock).toHaveBeenCalledTimes(2);
    expect(runMoeMock.mock.calls[1]![0].prompt).toBe("Second");
  });
});

describe("MoePrompt — a turn with nothing in it", () => {
  const savedThread = (): SessionDetail => {
    const now = new Date().toISOString();
    const base = { tool_calls: [], created_at: now, round_id: "x" };
    return {
      run: {
        id: "r1",
        title: "Pods",
        status: "completed",
        started_at: now,
        last_message_at: now,
        ended_at: now,
        total_credits_billed: 0,
        spent_usd: 0,
        fallback_used: false,
        stop_reason: null,
        last_persisted_frame_id: null,
      },
      messages: [
        {
          ...base,
          id: "m1",
          role: "user",
          segments: [{ type: "text", text: "Hi" }],
          sequence_num: 1,
        },
        { ...base, id: "m2", role: "assistant", segments: [], sequence_num: 2 },
        {
          ...base,
          id: "m3",
          role: "user",
          segments: [{ type: "text", text: "Size it" }],
          sequence_num: 3,
        },
        {
          ...base,
          id: "m4",
          role: "assistant",
          segments: [{ type: "text", text: "About 40 billion." }],
          sequence_num: 4,
        },
      ],
      plans: [],
    } as unknown as SessionDetail;
  };

  it("is not drawn after a reload: no lone Moe label above blank space", async () => {
    fetchSessionDetailMock.mockResolvedValue(savedThread());
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => useSessionsStore.getState().setCurrentRunId("r1"));
    await screen.findByText("About 40 billion.");
    // Two assistant rows were saved, one has words: one byline.
    expect(screen.getAllByTestId("moe-byline")).toHaveLength(1);
  });
});
