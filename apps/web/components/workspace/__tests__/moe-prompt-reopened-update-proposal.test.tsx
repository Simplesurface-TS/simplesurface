// @vitest-environment jsdom

/**
 * A conversation reopened from Moe's History: the line written after an update is applied is not offered the answer
 * actions, and a saved proposal (the retired preview card, a `{ type: "update_proposal", proposalId }` segment) shows
 * nothing.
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

const api = vi.hoisted(() => ({ apiExportDocx: vi.fn() }));
vi.mock("@/lib/api-smart-update", () => api);

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useDocumentStore } from "@/lib/document-store";

function detailWithProposal(): SessionDetail {
  const now = new Date().toISOString();
  return {
    run: {
      id: "run-upd-1",
      title: "Update",
      status: "completed",
      started_at: now,
      last_message_at: now,
      ended_at: now,
      total_credits_billed: 1,
      spent_usd: 0.1,
      fallback_used: false,
      stop_reason: null,
      last_persisted_frame_id: null,
    },
    messages: [
      {
        id: "m1",
        role: "user",
        segments: [{ type: "text", text: "/update add the 2025 figure" }],
        tool_calls: [],
        sequence_num: 1,
        created_at: now,
        round_id: "round-1",
      },
      {
        id: "m2",
        role: "assistant",
        segments: [
          { type: "text", text: "Update 'Market report': 1 change" },
          {
            type: "update_proposal",
            proposalId: "p1",
          } as unknown as SessionDetail["messages"][number]["segments"][number],
        ],
        tool_calls: [],
        sequence_num: 2,
        created_at: now,
        round_id: "round-1",
      },
    ],
    plans: [],
  };
}

async function openRun() {
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  act(() => {
    useSessionsStore.getState().setCurrentRunId("run-upd-1");
  });
  await waitFor(() => {
    expect(screen.getByText("/update add the 2025 figure")).toBeTruthy();
  });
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

const DOC = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  useDocumentStore.setState({
    docsById: { [DOC]: { id: DOC, title: "Market report", format: "simpledoc" } as never },
    activeDocumentId: null,
  });
});

describe("MoePrompt — a reopened chat and the retired update card", () => {
  it("the line written after an update is applied is not offered the answer actions", async () => {
    const detail = detailWithProposal();
    detail.messages.push({
      id: "m3",
      role: "assistant",
      segments: [{ type: "text", text: "Updated 'Market report': 1 change applied." }],
      tool_calls: [
        { tool_use_id: "p1-result", name: "moe_update_result", status: "completed", output: {} },
      ] as unknown as SessionDetail["messages"][number]["tool_calls"],
      sequence_num: 3,
      created_at: new Date().toISOString(),
      round_id: "round-1",
    });
    fetchSessionDetailMock.mockResolvedValue(detail);
    await openRun();
    expect(await screen.findByText("Updated 'Market report': 1 change applied.")).toBeTruthy();
    expect(screen.queryByTestId("moe-byline-links")).toBeNull();
    expect(screen.queryByTestId("moe-copy-answer")).toBeNull();
  });

  it("a saved proposal is not shown any more: filing replaced the preview card", async () => {
    fetchSessionDetailMock.mockResolvedValue(detailWithProposal());
    await openRun();
    await waitFor(() => expect(fetchSessionDetailMock).toHaveBeenCalled());
    expect(screen.queryByTestId("update-proposal-card")).toBeNull();
    expect(screen.queryByTestId("update-applied-line")).toBeNull();
    expect(document.body.textContent).not.toContain("update_proposal");
    expect(screen.queryByTestId("moe-byline-links")).toBeNull();
  });
});
