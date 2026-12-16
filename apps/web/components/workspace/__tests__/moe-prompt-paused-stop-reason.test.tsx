// @vitest-environment jsdom

/**
 * D9 (2026-09-18) — the reload-time paused card must not tell a run the
 * analyst deliberately stopped that "you navigated away, or the connection
 * dropped". `GET .../moe/runs/:runId` now serializes a cancelled run with
 * `stop_reason: "cancelled"` durably (a genuinely interrupted run has
 * `stop_reason: null`, or another value, never "cancelled").
 * `handleSelectSession` (moe-prompt.tsx, the same hydrate path exercised by
 * moe-prompt-return-while-away.test.tsx) is the only place that raises the
 * paused card on reload — it currently does so purely because the thread
 * ends on a user message. This pins the three outcomes: cancelled → the
 * Stopped copy, null → today's card, and an unrecognized/older-API value →
 * today's card (never guess).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

function detailEndingOnUser(stopReason: string | null | undefined): SessionDetail {
  return {
    run: {
      id: "run-paused-1",
      title: "Interrupted or stopped",
      status: "aborted",
      started_at: new Date().toISOString(),
      last_message_at: new Date().toISOString(),
      ended_at: new Date().toISOString(),
      total_credits_billed: 1,
      spent_usd: 0.1,
      fallback_used: false,
      // Cast: exercising an older-API/unrecognized payload shape on
      // purpose for the "unknown" case below.
      stop_reason: stopReason as string | null,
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
    ],
    plans: [],
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  fetchSessionsMock.mockReset().mockResolvedValue({ runs: [], limit: 20, offset: 0 });
  fetchSessionDetailMock.mockReset();
  useWorkspaceStore.setState({ moePanelOpen: true });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

afterEach(() => {
  cleanup();
  runMoeMock.mockClear();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

describe("MoePrompt — reload-time paused card honors stop_reason (D9)", () => {
  it('stop_reason "cancelled" shows the Stopped wording, not the interrupted copy', async () => {
    fetchSessionDetailMock.mockResolvedValue(detailEndingOnUser("cancelled"));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-paused-1");
    });

    await waitFor(() => {
      expect(screen.getByTestId("moe-paused-resume")).toBeTruthy();
    });
    const card = screen.getByTestId("moe-paused-resume");
    expect(card.textContent).toContain("Stopped by you.");
    expect(card.textContent).not.toContain("navigated away");
    expect(screen.getByTestId("moe-paused-resume-button")).toBeTruthy();
  });

  it("a stopped turn that saved its done line says it was stopped once after a reload, on the card with Resume", async () => {
    const detail = detailEndingOnUser("cancelled");
    detail.messages.push({
      id: "m2",
      role: "assistant",
      segments: [],
      tool_calls: [],
      sequence_num: 2,
      created_at: new Date().toISOString(),
      round_id: "round-1",
      summary: {
        elapsedMs: 12_000,
        searches: 3,
        reads: 1,
        sources: 3,
        claims: 0,
        priceUsd: 0.05,
        charged: true,
        steps: [],
      },
    } as SessionDetail["messages"][number]);
    fetchSessionDetailMock.mockResolvedValue(detail);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-paused-1");
    });

    await waitFor(() => {
      expect(screen.getByTestId("moe-paused-resume")).toBeTruthy();
    });
    expect(screen.getAllByText("Stopped by you.")).toHaveLength(1);
    expect(screen.queryByTestId("moe-cancelled-marker")).toBeNull();
    expect(screen.getByTestId("moe-paused-resume-button")).toBeTruthy();
  });

  it("stop_reason null (genuine interruption) keeps today's interrupted card", async () => {
    fetchSessionDetailMock.mockResolvedValue(detailEndingOnUser(null));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-paused-1");
    });

    await waitFor(() => {
      expect(screen.getByTestId("moe-paused-resume")).toBeTruthy();
    });
    const card = screen.getByTestId("moe-paused-resume");
    expect(card.textContent).toContain("navigated away");
    expect(card.textContent).not.toContain("Stopped by you.");
  });

  it("an unrecognized/older-API stop_reason falls back to today's interrupted card (never guesses)", async () => {
    fetchSessionDetailMock.mockResolvedValue(detailEndingOnUser(undefined));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-paused-1");
    });

    await waitFor(() => {
      expect(screen.getByTestId("moe-paused-resume")).toBeTruthy();
    });
    const card = screen.getByTestId("moe-paused-resume");
    expect(card.textContent).toContain("navigated away");
    expect(card.textContent).not.toContain("Stopped by you.");
  });
});
