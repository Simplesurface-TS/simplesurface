// @vitest-environment jsdom

/**
 * Regression lock — the chat ribbon's active agent syncs to the
 * conversation being opened.
 *
 * `activeAgentId` (workspace store) had only two setters: the agent
 * switcher and the command palette. Nothing synced it when a conversation
 * was hydrated, so opening an old agent's thread — or any thread after
 * switching agents — left the ribbon showing the last-selected assistant.
 * Moe's own answers were then bylined under whatever agent was last picked.
 *
 * The run's agent is already on the detail payload (serializeRun →
 * `agent_id`); `handleSelectSession` now consumes it after `setMessages`.
 * Hydrate is triggered the same way production does it: mount with
 * sessions-store.currentRunId pointing at a session (moe-prompt.tsx effect
 * ~4173 → handleSelectSession → fetchSessionDetail).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { SessionDetail } from "@/lib/sessions-api";

vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [
      { id: "agent-x", name: "KPO Researcher", description: "Researches KPOs.", model: "gpt-4o" },
    ],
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

vi.mock("@/lib/moe-run", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/moe-run")>();
  return { ...actual, runMoe: vi.fn(() => () => {}) };
});

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn().mockResolvedValue({}) };
});

function sessionDetail(agentId: string | null): SessionDetail {
  return {
    run: {
      id: "run-1",
      title: "A conversation",
      status: "completed",
      started_at: new Date().toISOString(),
      last_message_at: new Date().toISOString(),
      ended_at: new Date().toISOString(),
      total_credits_billed: 0,
      spent_usd: 0,
      fallback_used: false,
      stop_reason: null,
      last_persisted_frame_id: null,
      agent_id: agentId,
    },
    messages: [],
    plans: [],
  };
}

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

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true });
  useSessionsStore.setState({ currentRunId: "run-1" });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  fetchSessionDetailMock.mockReset();
  useWorkspaceStore.setState({ moePanelOpen: false, activeAgentId: null });
  useSessionsStore.setState({ currentRunId: null });
});

describe("MoePrompt — ribbon agent syncs on hydrate", () => {
  it("adopts the opened run's agent_id", async () => {
    // Ribbon starts on the wrong assistant (e.g. left over from a prior switch).
    useWorkspaceStore.setState({ activeAgentId: null });
    fetchSessionDetailMock.mockResolvedValue(sessionDetail("agent-x"));

    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    await vi.waitFor(() => {
      expect(useWorkspaceStore.getState().activeAgentId).toBe("agent-x");
    });
  });

  it("resets to default Moe (null) when the opened run has no agent", async () => {
    useWorkspaceStore.setState({ activeAgentId: "agent-x" });
    fetchSessionDetailMock.mockResolvedValue(sessionDetail(null));

    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    await vi.waitFor(() => {
      expect(useWorkspaceStore.getState().activeAgentId).toBeNull();
    });
  });
});
