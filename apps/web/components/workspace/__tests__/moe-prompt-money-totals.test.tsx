// @vitest-environment jsdom

/**
 * Money M2 in the chat: "this chat" equals the charged done lines, and every ending of a turn reads the balance again.
 *   - two answered turns of 13¢ and 4¢ read "17¢ this chat" (never whole credits); a re-priced line replaces its amount;
 *   - an account never charged shows its lines' amounts ("· not charged") and no footer;
 *   - a failed turn (run:errored) re-reads the balance once; a re-price after run:completed re-reads it too.
 *
 * Mounts the whole MoePrompt with `runMoe` mocked, driving the SSE handlers (moe-prompt-working-strip.test.tsx's idiom).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import type { MoeRunSummary } from "@/lib/chat-shapes";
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
  return { ...actual, apiFetch: vi.fn().mockResolvedValue({}) };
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

const refreshMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/credits-events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/credits-events")>();
  return { ...actual, broadcastCreditsRefresh: refreshMock };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useFileJobsStore } from "@/lib/file-jobs-store";

const summary = (priceUsd: number, charged = true): MoeRunSummary => ({
  elapsedMs: 9000,
  searches: 2,
  reads: 1,
  sources: 3,
  claims: 0,
  priceUsd,
  charged,
  steps: [],
});

const completed = (n: number) => ({
  runId: "r1",
  stopReason: null,
  sources: [],
  fallbackUsed: false,
  assistantMessageId: `a${n}`,
});

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
  refreshMock.mockClear();
  fetchSessionDetailMock.mockReset();
  // Charges that ended on the page (a filing's, a file job's) live in a shared store: each test starts with none.
  useFileJobsStore.setState({ endedCharges: {} });
});

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

function ask(text: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
}

function turnOpts(i: number): RunMoeOptions {
  const call = runMoeMock.mock.calls[i];
  if (!call) throw new Error(`runMoe call ${i} missing`);
  return call[0];
}

/** One answered turn: its text, its done line, run:completed. */
function answer(i: number, s: MoeRunSummary) {
  const o = turnOpts(i);
  act(() => {
    o.onRunStarted?.("r1");
    o.onText?.("The market is large.");
    o.onRunSummary?.(s);
    o.onRunCompleted?.(completed(i));
  });
}

describe("MoePrompt — money M2: this chat and the balance", () => {
  it('"this chat" equals the charged done lines, and a re-priced line replaces its amount', () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the German capsule market?");
    answer(0, summary(0.13));
    ask("And France?");
    answer(1, summary(0.04));
    expect(screen.getByTestId("moe-session-spend").textContent).toBe("17¢ this chat");

    // The first turn's correction round is charged after its answer: its line is re-priced, and so is the total.
    refreshMock.mockClear();
    act(() => {
      turnOpts(0).onRunSummary?.(summary(0.15));
    });
    expect(screen.getByTestId("moe-session-spend").textContent).toBe("19¢ this chat");
    // A late charge reads the balance again.
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("a filing Moe makes in the turn counts in this chat at its own price (walk 11 Nov: ~20¢ under History)", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("Size the market and put it in the simpledoc");
    const o = turnOpts(0);
    act(() => {
      o.onRunStarted?.("r1");
      o.onToolCall?.({
        tool_use_id: "put-in-report-r-1",
        name: "put_in_report",
        input: {},
        output: {
          current: true,
          filing: {
            id: "fil-r1-1",
            threadId: "r1",
            documentId: null,
            documentTitle: null,
            createdReport: false,
            versionId: null,
            entries: [],
            question: null,
            offPlan: null,
            next: [],
            notFiled: null,
            undone: false,
            costUsd: 0.04,
            priceUsd: 0.05,
            charged: true,
            createdAt: new Date().toISOString(),
          },
        },
      });
      o.onText?.("The market is large.");
      o.onRunSummary?.(summary(0.13));
      o.onRunCompleted?.(completed(0));
    });
    // The done line (13¢) and the filing (5¢): what History reads for this chat.
    await waitFor(() =>
      expect(screen.getByTestId("moe-session-spend").textContent).toBe("18¢ this chat")
    );
  });

  it("a settled charge hands the chip its new balance from the frame, late charges included", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the German capsule market?");
    answer(0, summary(0.06));
    refreshMock.mockClear();
    // The correction round settles 20 s after the done line: its frame says the balance, and the line is re-priced.
    act(() => {
      turnOpts(0).onSpendSettled?.({
        type: "spend:settled",
        runId: "r1",
        spentCredits: 1,
        balanceAfter: 64,
        balanceUsd: 6.37,
      });
      turnOpts(0).onRunSummary?.(summary(0.13));
    });
    expect(refreshMock).toHaveBeenCalledWith({ balanceUsd: 6.37 });
    expect(screen.getByTestId("moe-session-spend").textContent).toBe("13¢ this chat");
  });

  it("an account never charged: the lines say what it cost, and no total shows", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the German capsule market?");
    answer(0, summary(0.13, false));
    expect(screen.getByText(/13¢ · not charged/)).toBeTruthy();
    expect(screen.queryByTestId("moe-session-spend")).toBeNull();
  });

  it("a failed turn reads the balance again, once", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the German capsule market?");
    const o = turnOpts(0);
    act(() => {
      o.onRunStarted?.("r1");
      o.onRunSummary?.(summary(0.04));
    });
    refreshMock.mockClear();
    act(() => {
      o.onError?.("Moe couldn't finish this answer.");
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
    // Its charge (the done line's 4¢) counts in this chat.
    expect(screen.getByTestId("moe-session-spend").textContent).toBe("4¢ this chat");
  });

  it("a reopened chat whose last try failed: the retry carries that charge, and this chat counts it once", async () => {
    fetchSessionDetailMock.mockResolvedValue({
      run: {
        id: "run-failed",
        title: "Failed",
        status: "errored",
        started_at: new Date().toISOString(),
        last_message_at: new Date().toISOString(),
        ended_at: new Date().toISOString(),
        total_credits_billed: 0,
        spent_usd: 0.04,
        fallback_used: false,
        stop_reason: null,
        last_persisted_frame_id: null,
      },
      messages: [
        {
          id: "m1",
          role: "user",
          segments: [{ type: "text", text: "Research the widget market" }],
          tool_calls: [],
          sequence_num: 1,
          created_at: new Date().toISOString(),
          round_id: "round-1",
        },
        {
          id: "m2",
          role: "assistant",
          segments: [],
          tool_calls: [],
          sequence_num: 2,
          created_at: new Date().toISOString(),
          round_id: "round-1",
          summary: summary(0.04),
        },
      ],
      plans: [],
    } as unknown as SessionDetail);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-failed");
    });
    await waitFor(() => screen.getByTestId("moe-retry-button"));
    expect(screen.getByTestId("moe-session-spend").textContent).toBe("4¢ this chat");

    fireEvent.click(screen.getByTestId("moe-retry-button"));
    // The retry answers. Its done line is its own 6¢ plus the 4¢ of the failed try (orchestrator carriedChargeUsd).
    answer(0, summary(0.1));
    expect(screen.getByTestId("moe-session-spend").textContent).toBe("10¢ this chat");
  });
});
