// @vitest-environment jsdom

/**
 * Issue #11 — cold-resume handler-surface + gap-ordering regression locks.
 *
 *   1. The working strip is wired on the cold-resume path too (its handlers open the bubble first), so a run
 *      re-attached after a reload shows the same live line, counter and done line as a live one.
 *
 *   2. `handleFrame` (moe-run.ts) fires `onStreamGap` BEFORE `dispatch` for
 *      the SAME frame, but cold-resume's `opened` flag only flips true FROM
 *      WITHIN dispatch (inside a content handler's `ensureBubble()` call).
 *      When the gap-triggering frame is ALSO the first content frame post-
 *      resume, the marker was silently dropped. Fixed via a buffer-and-flush
 *      pattern (`gapPending` + `flushGapMarker`).
 *
 * Cold-resume is triggered the same way production does: mount with
 * sessions-store.currentRunId pointing at a `status: "running"` session —
 * handleSelectSession (per detail.run.status === "running") calls startColdResume, which is the
 * SECOND-or-later runMoe call carrying `resumeFromFrameId`.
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

const RUNNING_SESSION_DETAIL = vi.hoisted(
  (): SessionDetail => ({
    run: {
      id: "run-cold-1",
      title: "Cold resume test",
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
    messages: [],
    plans: [],
  })
);

vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 }),
    fetchSessionDetail: vi.fn().mockResolvedValue(RUNNING_SESSION_DETAIL),
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true });
  useSessionsStore.setState({ currentRunId: null });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  runMoeMock.mockClear();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null });
});

/** The options object of the cold-resume runMoe call (the one carrying resumeFromFrameId). */
async function coldResumeOpts(): Promise<RunMoeOptions> {
  await vi.waitFor(() => {
    const found = runMoeMock.mock.calls.some(([opts]) => opts.resumeFromFrameId !== undefined);
    expect(found).toBe(true);
  });
  const call = runMoeMock.mock.calls.find(([opts]) => opts.resumeFromFrameId !== undefined);
  if (!call) throw new Error("cold-resume runMoe call not found");
  return call[0];
}

describe("MoePrompt — cold-resume working strip (contract §8.1)", () => {
  it("a resumed run's steps open its bubble and show the strip; the answer folds it into the done line", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-cold-1");
    });

    const opts = await coldResumeOpts();

    act(() => {
      opts.onActivity?.({
        type: "activity",
        phase: "run",
        round: 2,
        action: "search",
        label: "Searching German capsule sales 2024",
        elapsedMs: 9000,
        sourcesSoFar: 7,
        stepId: "r2",
        kind: "round",
      });
    });
    expect(screen.getByTestId("moe-working-line").textContent).toBe(
      "Searching German capsule sales 2024"
    );
    expect(screen.getByTestId("moe-working-counter").textContent).toContain("7 sources");

    act(() => {
      opts.onRunSummary?.({
        elapsedMs: 37000,
        searches: 10,
        reads: 4,
        sources: 18,
        claims: 12,
        priceUsd: 0.13,
        charged: true,
        steps: [],
      });
      opts.onText?.("The market grew.");
      opts.onRunCompleted?.({
        runId: "run-cold-1",
        stopReason: null,
        sources: [],
        fallbackUsed: false,
      });
    });
    expect(screen.getByTestId("moe-working-done").textContent).toBe(
      "Worked 37s · 10 searches, 4 pages · 13¢"
    );
  });
});

describe("MoePrompt — cold-resume gap-marker ordering (Issue #11 point 1)", () => {
  it("renders the incomplete-stream marker when the gap-triggering frame is ALSO the first content frame", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-cold-1");
    });

    const opts = await coldResumeOpts();

    // Mirrors handleFrame's real order (moe-run.ts): onStreamGap fires BEFORE
    // dispatch's content handler for the SAME frame — at this point no bubble
    // exists yet (opened === false in the pre-fix code), which is exactly the
    // case the buffer-and-flush fix targets.
    act(() => {
      opts.onStreamGap?.({ fromId: 5, toId: 9 });
      opts.onText?.("partial reconstruction");
    });

    expect(screen.getByTestId("moe-incomplete-stream-marker")).toBeTruthy();
  });

  it("still renders the marker when the gap is detected AFTER the bubble already opened (pre-existing case)", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);

    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-cold-1");
    });

    const opts = await coldResumeOpts();

    act(() => {
      opts.onText?.("some text first");
    });
    act(() => {
      opts.onStreamGap?.({ fromId: 9, toId: 13 });
    });

    expect(screen.getByTestId("moe-incomplete-stream-marker")).toBeTruthy();
  });
});
