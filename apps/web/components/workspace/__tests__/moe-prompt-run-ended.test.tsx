// @vitest-environment jsdom

/**
 * Wave 1.2 R — closing the panel mid-run never loses the answer.
 *
 * When a re-attached stream gives up, `runMoe` now asks the run itself before anything is declared (moe-run.ts):
 *   - still running → it keeps re-attaching; no callback fires, so the chat stays in its streaming state with no
 *     "dropped output" line;
 *   - ended → `onRunEnded`: the chat re-reads the thread, so the saved answer and the real "Worked" time (from the
 *     run's saved summary) replace the partial bubble — never a "Worked 4s" fold at give-up time, never the banner;
 *   - unknown → `onResumeUncertain`: today's honest "reload" line, and the composer is always freed.
 *
 * And an explicit open of the thread already on screen (a History pick, `openThread`) re-reads it.
 *
 * Mounts the whole MoePrompt with `runMoe` mocked and drives the handlers of the options it was called with.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import type { SessionDetail } from "@/lib/sessions-api";
import type { MoeRunSummary } from "@/lib/chat-shapes";

vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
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

const runMoeMock = vi.hoisted(() => vi.fn<(options: RunMoeOptions) => () => void>(() => () => {}));
vi.mock("@/lib/moe-run", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/moe-run")>();
  return { ...actual, runMoe: runMoeMock };
});

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: vi.fn().mockResolvedValue({}),
    getActiveClerkToken: vi.fn().mockResolvedValue(null),
  };
});

const fetchSessionDetailMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 }),
    fetchSessionDetail: fetchSessionDetailMock,
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

const RUN_ID = "run-r2";
const NOW = new Date().toISOString();

/** The run as History shows it: still working, nothing saved past the question yet. */
const RUNNING: SessionDetail = {
  run: {
    id: RUN_ID,
    title: "Market size",
    status: "running",
    started_at: NOW,
    last_message_at: NOW,
    ended_at: null,
    total_credits_billed: 0,
    spent_usd: 0,
    fallback_used: false,
    stop_reason: null,
    last_persisted_frame_id: null,
  },
  messages: [
    {
      id: "m1",
      role: "user",
      segments: [{ type: "text", text: "How big is the capsule market?" }],
      tool_calls: [],
      sequence_num: 1,
      created_at: NOW,
      round_id: null,
    },
  ],
  plans: [],
};

/** The run's real summary: 2m 24s of work. */
const SAVED_SUMMARY: MoeRunSummary = {
  elapsedMs: 144_000,
  searches: 12,
  reads: 5,
  sources: 22,
  claims: 9,
  priceUsd: 0.21,
  charged: true,
  steps: [],
};

/** The same run once it finished on the server: the answer and its summary are saved. */
const COMPLETED: SessionDetail = {
  ...RUNNING,
  run: { ...RUNNING.run, status: "completed", ended_at: NOW, last_persisted_frame_id: 40 },
  messages: [
    ...RUNNING.messages,
    {
      id: "m2",
      role: "assistant",
      segments: [{ type: "text", text: "The saved answer: the market grew 14%." }],
      tool_calls: [],
      sequence_num: 2,
      created_at: NOW,
      round_id: "round-1",
      summary: SAVED_SUMMARY,
    } as SessionDetail["messages"][number],
  ],
};

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
  fetchSessionDetailMock.mockReset();
});

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

const streaming = () => screen.queryByLabelText("Cancel Moe run") !== null;

/** Open the running thread (as a panel reopen does) and return the cold-resume's runMoe options. */
async function reopenRunningThread(): Promise<RunMoeOptions> {
  fetchSessionDetailMock.mockResolvedValue(RUNNING);
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  act(() => {
    useSessionsStore.getState().setCurrentRunId(RUN_ID);
  });
  await waitFor(() =>
    expect(runMoeMock.mock.calls.some(([o]) => o.resumeFromFrameId !== undefined)).toBe(true)
  );
  const call = runMoeMock.mock.calls.find(([o]) => o.resumeFromFrameId !== undefined);
  if (!call) throw new Error("cold-resume runMoe call not found");
  return call[0];
}

describe("MoePrompt — a re-attached run that ended while its stream was lost", () => {
  it("re-reads the thread: the saved answer and its real Worked time, no dropped-output line, composer free", async () => {
    const opts = await reopenRunningThread();
    // The resume opened and replayed part of the answer; the composer is frozen while it streams.
    act(() => {
      opts.onReconnecting?.(1);
      opts.onText?.("Partial answ");
    });
    expect(streaming()).toBe(true);
    expect(screen.getByText("Partial answ")).toBeTruthy();

    fetchSessionDetailMock.mockResolvedValue(COMPLETED);
    act(() => {
      opts.onRunEnded?.();
    });

    await waitFor(() =>
      expect(screen.getByText("The saved answer: the market grew 14%.")).toBeTruthy()
    );
    expect(fetchSessionDetailMock).toHaveBeenCalledTimes(2);
    expect(fetchSessionDetailMock).toHaveBeenLastCalledWith("ws-1", RUN_ID);
    expect(screen.queryByText("Partial answ")).toBeNull();
    expect(screen.getByTestId("moe-working-done").textContent).toMatch(/^Worked 2m 24s/);
    expect(screen.queryByTestId("moe-incomplete-stream-marker")).toBeNull();
    expect(streaming()).toBe(false);
  });

  it("while the run is still working (runMoe keeps re-attaching): composer stays frozen, no line, no re-read", async () => {
    const opts = await reopenRunningThread();
    act(() => {
      opts.onReconnecting?.(1);
      opts.onText?.("Partial answ");
      // Zero new frames, the run said "running": runMoe re-attaches instead of giving up.
      opts.onReconnecting?.(2);
      opts.onReconnecting?.(3);
    });
    expect(streaming()).toBe(true);
    expect(screen.queryByTestId("moe-incomplete-stream-marker")).toBeNull();
    expect(fetchSessionDetailMock).toHaveBeenCalledTimes(1);
  });

  it("when the run could not be asked: the honest reload line, and the composer is freed", async () => {
    const opts = await reopenRunningThread();
    act(() => {
      opts.onReconnecting?.(1);
      opts.onText?.("Partial answ");
    });
    act(() => {
      opts.onResumeUncertain?.();
    });
    expect(screen.getByTestId("moe-incomplete-stream-marker")).toBeTruthy();
    expect(streaming()).toBe(false);
  });

  it("after a reload mid-run, Stop shows before the first content frame, and never Paused (walk 11 Nov)", async () => {
    const opts = await reopenRunningThread();
    // Stop is wired from the hydrated run id, not from a mocked onReconnecting.
    await waitFor(() => expect(streaming()).toBe(true));
    // The run is live: its thread ends on the question only because the answer is not saved yet.
    expect(screen.queryByTestId("moe-paused-resume")).toBeNull();
    act(() => {
      opts.onText?.("The market");
    });
    expect(streaming()).toBe(true);
    expect(screen.queryByTestId("moe-paused-resume")).toBeNull();
  });

  it("a remount mid-run shows Stop and POSTs cancel for the hydrated run id (no mocked reconnect)", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 202 }));
    try {
      fetchSessionDetailMock.mockResolvedValue(RUNNING);
      useSessionsStore.setState({
        currentRunId: RUN_ID,
        currentRunWorkspaceId: "ws-1",
        sessionsByWorkspace: {},
      });
      render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
      await waitFor(() => expect(screen.getByText("How big is the capsule market?")).toBeTruthy());

      cleanup();
      render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
      const stop = await waitFor(() => screen.getByLabelText("Cancel Moe run"));
      fireEvent.click(stop);

      await waitFor(() =>
        expect(fetchSpy).toHaveBeenCalledWith(
          expect.stringMatching(/\/workspaces\/ws-1\/moe\/run\/run-r2\/cancel$/),
          expect.objectContaining({ method: "POST" })
        )
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("a remount of a still-running turn with a done-line does not say Couldn't complete", async () => {
    const inFlight: SessionDetail = {
      ...RUNNING,
      messages: [
        ...RUNNING.messages,
        {
          id: "m2",
          role: "assistant",
          segments: [],
          tool_calls: [],
          sequence_num: 2,
          created_at: NOW,
          round_id: "round-1",
          summary: {
            elapsedMs: 12_000,
            searches: 2,
            reads: 0,
            sources: 4,
            claims: 0,
            priceUsd: 0.03,
            charged: false,
            steps: [],
          },
        } as SessionDetail["messages"][number],
      ],
    };
    fetchSessionDetailMock.mockResolvedValue(inFlight);
    useSessionsStore.setState({
      currentRunId: RUN_ID,
      currentRunWorkspaceId: "ws-1",
      sessionsByWorkspace: {},
    });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    await waitFor(() => expect(screen.getByText("How big is the capsule market?")).toBeTruthy());

    cleanup();
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    await waitFor(() => expect(screen.getByLabelText("Cancel Moe run")).toBeTruthy());
    expect(screen.queryByText(/Couldn't complete/)).toBeNull();
    expect(screen.queryByTestId("moe-retry-button")).toBeNull();
    expect(streaming()).toBe(true);
  });

  it("a resume that never opens frees Stop and the composer", async () => {
    const opts = await reopenRunningThread();
    expect(streaming()).toBe(true);
    act(() => {
      opts.onInterrupted?.();
    });
    expect(streaming()).toBe(false);
    expect(screen.getByTestId("moe-prompt-submit")).toBeTruthy();
    expect(screen.getByTestId("moe-paused-resume")).toBeTruthy();
    expect(screen.queryByTestId("moe-incomplete-stream-marker")).toBeNull();
  });

  it("Stop on a new send after a resumed run ends hits that send, not the dead resume handle", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 202 }));
    const resumeStop = vi.fn();
    const sendStop = vi.fn();
    runMoeMock.mockImplementation((opts) =>
      opts.resumeFromFrameId !== undefined ? resumeStop : sendStop
    );
    try {
      const opts = await reopenRunningThread();
      fetchSessionDetailMock.mockResolvedValue(COMPLETED);
      act(() => {
        opts.onRunCompleted?.({
          runId: RUN_ID,
          stopReason: null,
          sources: [],
          fallbackUsed: false,
        });
      });
      expect(streaming()).toBe(false);

      fireEvent.change(screen.getByTestId("moe-prompt-input"), {
        target: { value: "And in 2026?" },
      });
      fireEvent.click(screen.getByTestId("moe-prompt-submit"));
      await waitFor(() =>
        expect(runMoeMock.mock.calls.some(([o]) => o.prompt === "And in 2026?")).toBe(true)
      );
      const sendOpts = runMoeMock.mock.calls.find(([o]) => o.prompt === "And in 2026?")?.[0];
      if (!sendOpts) throw new Error("new send runMoe call not found");
      act(() => {
        sendOpts.onRunStarted?.("run-new");
      });
      expect(streaming()).toBe(true);

      resumeStop.mockClear();
      fireEvent.click(screen.getByLabelText("Cancel Moe run"));
      expect(sendStop).toHaveBeenCalled();
      expect(resumeStop).not.toHaveBeenCalled();
      expect(streaming()).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("a resume that connects and delivers no frames still shows Stop, and frees it when the run cannot be asked", async () => {
    const opts = await reopenRunningThread();
    act(() => {
      opts.onReconnecting?.(1);
    });
    expect(streaming()).toBe(true);
    act(() => {
      opts.onResumeUncertain?.();
    });
    expect(streaming()).toBe(false);
    expect(screen.queryByTestId("moe-incomplete-stream-marker")).toBeNull();
  });

  it("leaves a thread the analyst has since moved away from", async () => {
    const opts = await reopenRunningThread();
    act(() => {
      opts.onReconnecting?.(1);
      opts.onText?.("Partial answ");
    });
    // The analyst started a new conversation meanwhile.
    act(() => {
      useSessionsStore.getState().setCurrentRunId(null);
    });
    fetchSessionDetailMock.mockResolvedValue(COMPLETED);
    act(() => {
      opts.onRunEnded?.();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchSessionDetailMock).toHaveBeenCalledTimes(1);
    expect(useSessionsStore.getState().currentRunId).toBeNull();
  });
});

describe("MoePrompt — a live send whose stream was lost after the run ended", () => {
  it("re-reads the thread instead of flagging the partial answer", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(screen.getByTestId("moe-prompt-input"), {
      target: { value: "How big is the capsule market?" },
    });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    const call = runMoeMock.mock.calls[0];
    if (!call) throw new Error("runMoe was not called");
    const opts = call[0];
    act(() => {
      opts.onRunStarted?.(RUN_ID);
      opts.onText?.("Partial answ");
    });
    expect(streaming()).toBe(true);

    fetchSessionDetailMock.mockResolvedValue(COMPLETED);
    act(() => {
      opts.onRunEnded?.();
    });

    await waitFor(() =>
      expect(screen.getByText("The saved answer: the market grew 14%.")).toBeTruthy()
    );
    expect(fetchSessionDetailMock).toHaveBeenCalledWith("ws-1", RUN_ID);
    expect(screen.getByTestId("moe-working-done").textContent).toMatch(/^Worked 2m 24s/);
    expect(screen.queryByTestId("moe-incomplete-stream-marker")).toBeNull();
    expect(streaming()).toBe(false);
  });
});

describe("MoePrompt — opening the thread already on screen (a History pick)", () => {
  /** What the chat showed before: an older read of the same thread. */
  const STALE: SessionDetail = {
    ...COMPLETED,
    messages: [
      ...RUNNING.messages,
      {
        id: "m2",
        role: "assistant",
        segments: [{ type: "text", text: "An older read of this thread." }],
        tool_calls: [],
        sequence_num: 2,
        created_at: NOW,
        round_id: "round-1",
      },
    ],
  };

  async function showStaleThread() {
    fetchSessionDetailMock.mockResolvedValue(STALE);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => {
      useSessionsStore.getState().setCurrentRunId(RUN_ID);
    });
    await waitFor(() => expect(screen.getByText("An older read of this thread.")).toBeTruthy());
    expect(fetchSessionDetailMock).toHaveBeenCalledTimes(1);
  }

  it("re-reads it from the server and replaces what was shown", async () => {
    await showStaleThread();
    fetchSessionDetailMock.mockResolvedValue(COMPLETED);
    act(() => {
      useSessionsStore.getState().openThread(RUN_ID);
    });
    await waitFor(() =>
      expect(screen.getByText("The saved answer: the market grew 14%.")).toBeTruthy()
    );
    expect(fetchSessionDetailMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("An older read of this thread.")).toBeNull();
  });

  it("pointing at the same id without an explicit open stays a no-op", async () => {
    await showStaleThread();
    act(() => {
      useSessionsStore.getState().setCurrentRunId(RUN_ID);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchSessionDetailMock).toHaveBeenCalledTimes(1);
  });
});
