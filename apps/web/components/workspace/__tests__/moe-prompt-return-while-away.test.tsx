// @vitest-environment jsdom

/**
 * Issue #26 — plan-mode consent + cost story, the reload/return-while-away
 * conditions.
 *
 * Two behaviors, both driven off the same hydrate path
 * (handleSelectSession, moe-prompt.tsx):
 *
 *   1. Session-spend baseline — "30¢ this chat" must read from the saved
 *      `spent_usd` immediately on hydrate, not only from turns that end on
 *      the page. Fixes the #11-style live-vs-resume split brain for this
 *      specific display.
 *   2. Auto-reopen — the panel opens itself, unprompted, when the most
 *      recent run is still running on workspace mount; a cleanly-completed
 *      run leaves the panel exactly as the analyst last had it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import type { SessionDetail, SessionSummary } from "@/lib/sessions-api";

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

function makeRunSummary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: overrides.id ?? "run-away-1",
    title: overrides.title ?? "Away test",
    status: overrides.status ?? "completed",
    started_at: overrides.started_at ?? new Date().toISOString(),
    last_message_at: overrides.last_message_at ?? new Date().toISOString(),
    ended_at: overrides.ended_at ?? null,
    total_credits_billed: overrides.total_credits_billed ?? 0,
    spent_usd: overrides.spent_usd ?? 0,
    fallback_used: false,
    stop_reason: overrides.stop_reason ?? "end_turn",
    message_count: overrides.message_count ?? 2,
    source_count: overrides.source_count ?? 0,
    has_plan: overrides.has_plan ?? false,
    last_persisted_frame_id: overrides.last_persisted_frame_id ?? null,
    model_id: null,
    model_label: null,
  };
}

const COMPLETED_WITH_SPEND_DETAIL: SessionDetail = {
  run: {
    id: "run-away-1",
    title: "Completed with spend",
    status: "completed",
    started_at: new Date().toISOString(),
    last_message_at: new Date().toISOString(),
    ended_at: new Date().toISOString(),
    // Issue #35 — deliberately mismatched from spent_usd below.
    // total_credits_billed is a token-total accumulator (a real multi-round
    // research run easily racks up tens of thousands of tokens); the display
    // must read spent_usd (the real, ledger-sourced figure) —
    // this fixture fails loudly if it ever regresses back to billed.
    total_credits_billed: 80987,
    spent_usd: 0.3,
    fallback_used: false,
    stop_reason: "end_turn",
    last_persisted_frame_id: null,
  },
  messages: [
    {
      id: "m1",
      role: "user",
      segments: [{ type: "text", text: "Size the refurb market" }],
      tool_calls: [],
      sequence_num: 1,
      created_at: new Date().toISOString(),
      round_id: "round-1",
    },
    {
      id: "m2",
      role: "assistant",
      segments: [{ type: "text", text: "Here you go." }],
      tool_calls: [],
      sequence_num: 2,
      created_at: new Date().toISOString(),
      round_id: "round-1",
    },
  ],
  plans: [],
};

const RUNNING_RUN_DETAIL: SessionDetail = {
  run: {
    id: "run-away-3",
    title: "Still running",
    status: "running",
    started_at: new Date().toISOString(),
    last_message_at: new Date().toISOString(),
    ended_at: null,
    total_credits_billed: 1,
    spent_usd: 0.1,
    fallback_used: false,
    stop_reason: null,
    last_persisted_frame_id: 3,
  },
  messages: [],
  plans: [],
};

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  fetchSessionsMock.mockReset().mockResolvedValue({ runs: [], limit: 20, offset: 0 });
  fetchSessionDetailMock.mockReset();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

afterEach(() => {
  cleanup();
  runMoeMock.mockClear();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

describe("MoePrompt — session-spend baseline reads persisted truth on hydrate (Issue #26)", () => {
  it('shows "30¢ this chat" (the saved spent_usd) immediately on hydrate — no live spend events fired', async () => {
    fetchSessionDetailMock.mockResolvedValue(COMPLETED_WITH_SPEND_DETAIL);
    useWorkspaceStore.setState({ moePanelOpen: true });

    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-away-1");
    });

    await waitFor(() => {
      expect(screen.getByTestId("moe-session-spend")).toBeTruthy();
    });
    expect(screen.getByTestId("moe-session-spend").textContent).toContain("30¢ this chat");
    // Confirms this came from the hydrate baseline, not a live event —
    // runMoe was never even invoked for this session (no send happened).
    expect(runMoeMock).not.toHaveBeenCalled();
  });
});

describe("MoePrompt — auto-reopen when the most recent run needs attention (Issue #26 condition 3)", () => {
  it("opens the panel unprompted when the most recent run is still running", async () => {
    fetchSessionsMock.mockResolvedValue({
      runs: [makeRunSummary({ id: "run-away-3", status: "running" })],
      limit: 20,
      offset: 0,
    });
    fetchSessionDetailMock.mockResolvedValue(RUNNING_RUN_DETAIL);

    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    await waitFor(() => {
      expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
    });
  });

  it("leaves the panel closed when the most recent run completed cleanly with nothing pending", async () => {
    fetchSessionsMock.mockResolvedValue({
      runs: [makeRunSummary({ id: "run-away-1", status: "completed" })],
      limit: 20,
      offset: 0,
    });
    fetchSessionDetailMock.mockResolvedValue(COMPLETED_WITH_SPEND_DETAIL);

    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    // Give the mount effect a chance to run + hydrate (it does — the run
    // still gets pulled into state quietly), then confirm the panel itself
    // was never forced open.
    await waitFor(() => {
      expect(useSessionsStore.getState().currentRunId).toBe("run-away-1");
    });
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(false);
  });
});
