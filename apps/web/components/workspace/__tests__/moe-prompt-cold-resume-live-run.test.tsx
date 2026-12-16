// @vitest-environment jsdom

/**
 * Walk 11 Nov (staging money walk):
 *
 *   - Fault 13: a fresh tab on a chat whose run was still working showed "Paused — the reply was interrupted" with
 *     Resume, until the first frame of the re-attached stream cleared it. A live run's thread ends on its question
 *     (the answer is not saved yet), and hydrate read that as an interrupted turn. A live run shows as running; Resume
 *     is offered only if the re-attach finds nothing to follow.
 *   - Fault 12: Moe's filings on a re-attached turn were dropped (the cold resume had no tool-frame handling), so the
 *     chat's simpledoc never joined the Documents sidebar there. A filing frame now lists its simpledoc.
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

const DOC_ID = "d86842ce-d4eb-47c1-99b3-9c50c15eb3c9";
const apiFetchMock = vi.hoisted(() =>
  vi.fn(async (path: string) =>
    path === "/documents/d86842ce-d4eb-47c1-99b3-9c50c15eb3c9"
      ? {
          id: "d86842ce-d4eb-47c1-99b3-9c50c15eb3c9",
          workspaceId: "ws-1",
          title: "European industrial vacuum pumps, 2024–2030",
          format: "simpledoc",
          mimeType: null,
          sizeBytes: null,
          storagePath: null,
          fileId: null,
          position: 0,
          version: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
      : {}
  )
);
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: apiFetchMock };
});

const LIVE_RUN = vi.hoisted(
  (): SessionDetail => ({
    run: {
      id: "run-live-1",
      title: "A run still working",
      status: "running",
      started_at: new Date().toISOString(),
      last_message_at: new Date().toISOString(),
      ended_at: null,
      total_credits_billed: 0,
      spent_usd: 0,
      fallback_used: false,
      stop_reason: null,
      last_persisted_frame_id: 5,
    },
    // The question is saved; the answer is still being written.
    messages: [
      {
        id: "m1",
        role: "user",
        segments: [{ type: "text", text: "Research the European vacuum pump market" }],
        tool_calls: [],
        sequence_num: 1,
        created_at: new Date().toISOString(),
        round_id: "round-1",
      },
    ],
    plans: [],
  })
);

const detail = vi.hoisted(() => ({ current: null as unknown as SessionDetail }));

vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 }),
    fetchSessionDetail: vi.fn(async () => detail.current),
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useDocumentStore } from "@/lib/document-store";

beforeEach(() => {
  detail.current = LIVE_RUN;
  useWorkspaceStore.setState({ moePanelOpen: true });
  useSessionsStore.setState({ currentRunId: null });
  useDocumentStore.setState({ workspaceId: "ws-1", docsById: {}, docOrder: [] });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  runMoeMock.mockClear();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null });
});

async function openLiveRun(): Promise<RunMoeOptions> {
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  act(() => {
    useSessionsStore.getState().setCurrentRunId("run-live-1");
  });
  await vi.waitFor(() => {
    expect(runMoeMock.mock.calls.some(([o]) => o.resumeFromFrameId !== undefined)).toBe(true);
  });
  return runMoeMock.mock.calls.find(([o]) => o.resumeFromFrameId !== undefined)![0];
}

const FILING = {
  id: "fil-run-live-1-0",
  threadId: "run-live-1",
  documentId: DOC_ID,
  documentTitle: "European industrial vacuum pumps, 2024–2030",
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
};

describe("a fresh tab on a run still working", () => {
  it("shows no Paused card while the re-attach is following the run", async () => {
    const opts = await openLiveRun();
    // The re-attach opened (no frame yet): the run is live.
    act(() => opts.onReconnecting?.(1));
    expect(screen.queryByTestId("moe-paused-resume")).toBeNull();
    expect(screen.queryByText(/reply was interrupted/i)).toBeNull();
    act(() => {
      opts.onActivity?.({
        type: "activity",
        phase: "run",
        round: 1,
        action: "search",
        label: "Searching European vacuum pump makers",
        elapsedMs: 4000,
        sourcesSoFar: 2,
        stepId: "r1",
        kind: "round",
      });
    });
    expect(screen.queryByTestId("moe-paused-resume")).toBeNull();
  });

  it("offers Resume only when the re-attach found nothing to follow", async () => {
    const opts = await openLiveRun();
    expect(screen.queryByTestId("moe-paused-resume")).toBeNull();
    act(() => opts.onInterrupted?.());
    await waitFor(() => expect(screen.getByTestId("moe-paused-resume")).toBeTruthy());
  });

  it("a filing on the re-attached turn lists the chat's simpledoc in the Documents sidebar", async () => {
    const opts = await openLiveRun();
    expect(useDocumentStore.getState().docOrder).not.toContain(DOC_ID);
    act(() => {
      opts.onToolCall?.({
        tool_use_id: "put-in-report-r1-1",
        name: "put_in_report",
        input: {},
        output: {
          current: true,
          filing: {
            ...FILING,
            id: "fil-run-live-1-1",
            threadId: "run-live-1",
            documentId: DOC_ID,
            documentTitle: "European industrial vacuum pumps, 2024–2030",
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
      } as never);
    });
    await waitFor(() => expect(useDocumentStore.getState().docOrder).toContain(DOC_ID));
  });

  it("a replayed filing shows once under the re-attached turn, however often its frame comes", async () => {
    const entries = [
      { changeId: "c1", kind: "new_part", where: "Market size", sid: "s1", what: "" },
    ];
    const saved = { ...FILING, entries, id: "fil-run-live-1-saved" };
    detail.current = {
      ...LIVE_RUN,
      messages: [
        ...LIVE_RUN.messages,
        {
          id: "m2",
          role: "assistant",
          segments: [],
          tool_calls: [{ tool_use_id: "f1", name: "moe_file", input: {}, output: saved }],
          sequence_num: 2,
          created_at: new Date().toISOString(),
          round_id: "round-1",
        },
      ],
    } as SessionDetail;
    const opts = await openLiveRun();
    const replay = () =>
      act(() => {
        opts.onToolCall?.({
          tool_use_id: "put-in-report-r1-1",
          name: "put_in_report",
          input: {},
          output: { current: true, filing: saved },
        } as never);
      });
    replay();
    await waitFor(() => expect(screen.queryAllByTestId("moe-filed-line")).toHaveLength(1));
    // The same frame again (a second re-attach replays from the same seam): still one line.
    replay();
    expect(screen.queryAllByTestId("moe-filed-line")).toHaveLength(1);
  });
});
