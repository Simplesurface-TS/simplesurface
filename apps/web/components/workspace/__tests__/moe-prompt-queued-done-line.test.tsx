// @vitest-environment jsdom

/**
 * A message queued while Moe answered is sent the moment that answer ends, while the ended run's stream is still open
 * for its late frames: the done line re-priced after run:completed (the correction round and the voice's re-flow are
 * charged too), late narrator lines. Those belong to the ended turn's own answer. Before, they went to "the last
 * answer", the queued one, so a queued turn the analyst stopped showed the previous turn's "Worked 37s · … · 13¢".
 *
 * Mounts the whole MoePrompt with `runMoe` mocked (the moe-prompt-working-strip.test.tsx idiom).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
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

vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 }),
    fetchSessionDetail: vi.fn(),
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

const SUMMARY: MoeRunSummary = {
  elapsedMs: 37000,
  searches: 10,
  reads: 4,
  sources: 18,
  claims: 12,
  priceUsd: 0.13,
  charged: true,
  steps: [],
};

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
});

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

const box = () => screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement;

/** Types and sends with the default send key (a follow-up is queued while Moe answers). */
function send(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
}

function call(i: number): RunMoeOptions {
  const c = runMoeMock.mock.calls[i];
  if (!c) throw new Error(`runMoe call ${i} was not made`);
  return c[0];
}

describe("MoePrompt — a queued turn's done line", () => {
  it("the ended turn's late summary goes to its own answer, never to the queued turn's", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    send("How big is the German capsule market?");
    act(() => {
      call(0).onRunStarted?.("r1");
      call(0).onRunSummary?.(SUMMARY);
      call(0).onText?.("German shoppers spent €1.9B on pods in 2025.");
    });

    // Typed while Moe answers: queued, sent when the answer ends.
    send("And in France?");
    expect(runMoeMock).toHaveBeenCalledTimes(1);
    act(() => {
      call(0).onRunCompleted?.({
        runId: "r1",
        stopReason: null,
        sources: [],
        fallbackUsed: false,
        assistantMessageId: "m-answer-1",
      });
    });
    await waitFor(() => expect(runMoeMock).toHaveBeenCalledTimes(2));

    // The first run's stream is still open: its done line is re-priced after run:completed, and a late narrator line
    // arrives. The queued turn has its own bubble by now (the chat's last answer).
    act(() => {
      call(1).onRunStarted?.("r1");
      call(1).onActivity?.({
        type: "activity",
        phase: "run",
        round: 1,
        action: "search",
        label: "Searching France",
        elapsedMs: 0,
        sourcesSoFar: 0,
        stepId: "q-1",
        kind: "search",
      });
      call(0).onRunSummary?.({ ...SUMMARY, priceUsd: 0.15 });
      call(0).onActivity?.({
        type: "activity",
        phase: "run",
        round: 2,
        action: "reflect",
        label: "Checking the figures again",
        elapsedMs: 0,
        sourcesSoFar: 0,
        stepId: "late-1",
        kind: "round",
      });
    });

    // The analyst stops the queued turn.
    fireEvent.click(screen.getByLabelText("Cancel Moe run"));

    const done = screen.getAllByTestId("moe-working-done").map((el) => el.textContent);
    expect(done).toHaveLength(2);
    // The first answer keeps its own line, with the late price.
    expect(done[0]).toBe("Worked 37s · 10 searches, 4 pages · 15¢");
    // The stopped queued turn shows only what it did itself: not the previous turn's time or cost.
    expect(done[1]).not.toContain("37s");
    expect(done[1]).not.toMatch(/¢|\$/);
  });
});
