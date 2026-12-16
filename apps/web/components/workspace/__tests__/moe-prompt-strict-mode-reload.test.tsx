// @vitest-environment jsdom

/**
 * Wave 1.2 R (dev) — a reload opens the latest thread under React StrictMode.
 *
 * Both auto-open effects (Sprint 37's panel-open auto-resume and Issue #26's mount check) marked themselves done
 * before their History-list subscription fired. StrictMode's simulated cleanup dropped the subscription and the
 * re-run exited on the marker, so a reload in dev opened a blank chat. The cleanup now un-marks when the list had
 * not arrived yet.
 */

import { StrictMode } from "react";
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

const fetchSessionsMock = vi.hoisted(() => vi.fn());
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

const NOW = new Date().toISOString();

const LATEST = {
  id: "run-latest",
  title: "Market size",
  status: "completed",
  started_at: NOW,
  last_message_at: NOW,
  ended_at: NOW,
  total_credits_billed: 0,
  spent_usd: 0,
  fallback_used: false,
  stop_reason: null,
  message_count: 2,
  source_count: 0,
  has_plan: false,
  last_persisted_frame_id: null,
} as SessionSummary;

const DETAIL: SessionDetail = {
  run: LATEST,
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
    {
      id: "m2",
      role: "assistant",
      segments: [{ type: "text", text: "The latest thread's answer." }],
      tool_calls: [],
      sequence_num: 2,
      created_at: NOW,
      round_id: "round-1",
    },
  ],
  plans: [],
};

/** Hold every History-list fetch until the test releases them (the list is still loading at mount). */
function holdTheList() {
  const pending: Array<(v: unknown) => void> = [];
  fetchSessionsMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        pending.push(resolve);
      })
  );
  return async () => {
    await act(async () => {
      for (const resolve of pending.splice(0)) {
        resolve({ runs: [LATEST], limit: 20, offset: 0 });
      }
      await Promise.resolve();
    });
  };
}

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
  fetchSessionsMock.mockReset();
  fetchSessionDetailMock.mockReset();
  fetchSessionDetailMock.mockResolvedValue(DETAIL);
});

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

describe("MoePrompt — reload under StrictMode with the History list still loading", () => {
  it("opens the latest thread once the list arrives, not a blank chat", async () => {
    const releaseList = holdTheList();
    render(
      <StrictMode>
        <MoePrompt workspaceName="ws-1" workspaceId="ws-1" />
      </StrictMode>
    );
    expect(fetchSessionDetailMock).not.toHaveBeenCalled();

    await releaseList();

    await waitFor(() => expect(screen.getByText("The latest thread's answer.")).toBeTruthy());
    expect(fetchSessionDetailMock).toHaveBeenCalledWith("ws-1", "run-latest");
    expect(useSessionsStore.getState().currentRunId).toBe("run-latest");
  });

  it("without StrictMode it behaves the same (one mount, one open)", async () => {
    const releaseList = holdTheList();
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    await releaseList();
    await waitFor(() => expect(screen.getByText("The latest thread's answer.")).toBeTruthy());
    expect(useSessionsStore.getState().currentRunId).toBe("run-latest");
  });
});
