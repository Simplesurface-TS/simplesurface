// @vitest-environment jsdom

/**
 * The working strip in the whole chat (LEAD-CONTRACT §8.1): the Ack, then each round's raw line swapped for the
 * narrator's phrasing, the muted counter, the step list on click; the fold into the done line on the first answer
 * text (height kept), the summary's done line (metered and not), the strip coming back from the saved summary on a
 * reload, and none of it in Copy.
 *
 * Mounts the whole MoePrompt with `runMoe` mocked, driving the SSE handlers against the options object it was
 * called with (the idiom moe-byline.test.tsx uses).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import type { SessionDetail } from "@/lib/sessions-api";
import type { MoeActivitySseEvent, MoeRunSummary } from "@/lib/chat-shapes";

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

const copyMock = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock("@/lib/moe-copy", () => ({ copyAnswerToClipboard: copyMock }));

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
import { useSourcesStore } from "@/lib/sources-store";

const RUN_COMPLETED = { runId: "r1", stopReason: null, sources: [], fallbackUsed: false };

const SUMMARY: MoeRunSummary = {
  elapsedMs: 37000,
  searches: 10,
  reads: 4,
  sources: 18,
  claims: 12,
  priceUsd: 0.13,
  charged: true,
  steps: [
    { kind: "search", text: "Searched German capsule sales 2024" },
    { kind: "read", text: "Read statista.com" },
    { kind: "check", text: "Checked 12 claims against their sources" },
  ],
};

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
  copyMock.mockClear();
  fetchSessionDetailMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

function ask(text: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
}

function opts(): RunMoeOptions {
  const call = runMoeMock.mock.calls[0];
  if (!call) throw new Error("runMoe was not called");
  return call[0];
}

function step(over: Partial<MoeActivitySseEvent>): MoeActivitySseEvent {
  return {
    type: "activity",
    phase: "run",
    round: 1,
    action: "search",
    label: "",
    elapsedMs: 0,
    sourcesSoFar: 0,
    stepId: "",
    kind: "note",
    ...over,
  };
}

describe("MoePrompt — the working strip, live", () => {
  it("shows the Ack, then the round's raw line, then the narrator's line; the counter never counts up", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-10-08T10:00:00Z"));
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the German capsule market?");

    expect(screen.getByTestId("moe-working-strip").dataset.state).toBe("live");
    // No clock: nothing to count and no time from recent turns, so no counter at all.
    expect(screen.queryByTestId("moe-working-counter")).toBeNull();

    act(() => {
      opts().onAck?.({ text: "Looking up German capsule sales in two trackers." });
    });
    expect(screen.getByTestId("moe-working-line").textContent).toBe(
      "Looking up German capsule sales in two trackers."
    );

    act(() => {
      opts().onActivity?.(
        step({
          stepId: "r1",
          kind: "round",
          label: "Searching German capsule sales 2024; reading statista.com",
        })
      );
      opts().onActivity?.(
        step({ stepId: "s1", kind: "search", label: "12 results", sourcesSoFar: 12 })
      );
      opts().onActivity?.(
        step({ stepId: "d1", kind: "read", label: "Read statista.com", sourcesSoFar: 12 })
      );
    });
    expect(screen.getByTestId("moe-working-line").textContent).toBe(
      "Searching German capsule sales 2024; reading statista.com"
    );

    act(() => {
      opts().onActivityPhrased?.({
        type: "activity:phrased",
        runId: "r1",
        stepId: "r1",
        text: "Comparing retailer shares for German capsules",
      });
      vi.advanceTimersByTime(18_000);
    });
    expect(screen.getByTestId("moe-working-line").textContent).toBe(
      "Comparing retailer shares for German capsules"
    );
    expect(screen.getByTestId("moe-working-counter").textContent).toBe("12 sources · 1 page read");

    // The step list: facts, one line each, no round lines.
    fireEvent.click(screen.getByTestId("moe-working-toggle"));
    expect(screen.getByTestId("moe-working-toggle").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByTestId("moe-working-step").map((li) => li.textContent)).toEqual([
      "12 results",
      "Read statista.com",
    ]);
  });

  it("with a time from recent turns (run:estimate): counts it down, then says it is taking longer than usual", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const t0 = new Date("2026-10-08T10:00:00Z").getTime();
    vi.setSystemTime(t0);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the German capsule market?");
    act(() => {
      opts().onAck?.({ text: "Looking at this…" });
      opts().onEstimate?.({
        leftSeconds: 150,
        overSeconds: 200,
        at: new Date(t0).toISOString(),
        words: {
          under: "under a minute left",
          one: "about a minute left",
          many: "about {{n}} min left",
          hours: "more than an hour left",
          over: "Taking longer than usual · {{stage}}",
          over_plain: "Taking longer than usual",
        },
      });
    });
    expect(screen.getByTestId("moe-working-line").textContent).toBe("Looking at this…");
    expect(screen.getByTestId("moe-working-counter").textContent).toBe("about 3 min left");
    act(() => void vi.advanceTimersByTime(90_000));
    expect(screen.getByTestId("moe-working-counter").textContent).toBe("about a minute left");
    act(() => void vi.advanceTimersByTime(115_000));
    expect(screen.getByTestId("moe-working-line").textContent).toBe(
      "Taking longer than usual · Looking at this…"
    );
    expect(screen.queryByTestId("moe-working-counter")).toBeNull();
  });

  it("folds into the done line on the first answer text, keeping its height; the summary fills it in", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the German capsule market?");
    act(() => {
      opts().onActivity?.(step({ stepId: "s1", kind: "search", label: "12 results" }));
      opts().onText?.("German shoppers spent €1.9B on pods in 2025.");
    });
    const toggle = screen.getByTestId("moe-working-toggle");
    expect(screen.getByTestId("moe-working-strip").dataset.state).toBe("done");
    expect(toggle.className).toContain("min-h-[34px]");
    expect(screen.getByTestId("moe-working-done").textContent).toMatch(/^Worked \d+s · 1 search$/);

    act(() => {
      opts().onRunSummary?.(SUMMARY);
      opts().onRunCompleted?.(RUN_COMPLETED);
    });
    expect(screen.getByTestId("moe-working-done").textContent).toBe(
      "Worked 37s · 10 searches, 4 pages · 13¢"
    );
    fireEvent.click(screen.getByTestId("moe-working-toggle"));
    expect(screen.getAllByTestId("moe-working-step")).toHaveLength(3);
  });

  it("says not charged on an unmetered account", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the market?");
    act(() => {
      opts().onRunSummary?.({ ...SUMMARY, charged: false });
      opts().onText?.("The market grew 14%.");
      opts().onRunCompleted?.(RUN_COMPLETED);
    });
    expect(screen.getByTestId("moe-working-done").textContent).toBe(
      "Worked 37s · 10 searches, 4 pages · 13¢ · not charged"
    );
  });

  it("keeps the strip out of Copy: Copy gets the answer's segments only", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the market?");
    act(() => {
      opts().onActivity?.(step({ stepId: "r1", kind: "round", label: "Searching market size" }));
      opts().onRunSummary?.(SUMMARY);
      opts().onText?.("The market grew 14%.");
      opts().onRunCompleted?.(RUN_COMPLETED);
    });
    fireEvent.click(screen.getByTestId("moe-copy-answer"));
    await waitFor(() => expect(copyMock).toHaveBeenCalledTimes(1));
    const copied = JSON.stringify(copyMock.mock.calls[0]![0].segments);
    expect(copied).toContain("The market grew 14%.");
    expect(copied).not.toContain("Searching market size");
    expect(copied).not.toContain("Worked");
    expect(copied).not.toContain("statista");
  });

  it("a stopped run folds its strip too", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the market?");
    act(() => {
      opts().onRunStarted?.("r1");
      opts().onActivity?.(step({ stepId: "s1", kind: "search", label: "12 results" }));
    });
    fireEvent.click(screen.getByLabelText("Cancel Moe run"));
    expect(screen.getByTestId("moe-working-strip").dataset.state).toBe("done");
  });
});

describe("MoePrompt — the working strip after a reload", () => {
  const DETAIL: SessionDetail = {
    run: {
      id: "run-saved",
      title: "Saved",
      status: "completed",
      started_at: "2026-10-08T10:00:00.000Z",
      last_message_at: "2026-10-08T10:01:00.000Z",
      ended_at: "2026-10-08T10:01:00.000Z",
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
        segments: [{ type: "text", text: "How big is the market?" }],
        tool_calls: [],
        sequence_num: 1,
        created_at: "2026-10-08T10:00:00.000Z",
        round_id: null,
      },
      {
        id: "m2",
        role: "assistant",
        segments: [{ type: "text", text: "The market grew 14%." }],
        tool_calls: [],
        sequence_num: 2,
        created_at: "2026-10-08T10:01:00.000Z",
        round_id: "round-1",
        // The summary saved with the answer: GET /moe/runs/:runId returns it as `messages[].summary`.
        summary: { ...SUMMARY, charged: false },
      } as SessionDetail["messages"][number],
      {
        id: "m3",
        role: "assistant",
        segments: [{ type: "text", text: "An older answer with no summary." }],
        tool_calls: [],
        sequence_num: 3,
        created_at: "2026-10-08T10:02:00.000Z",
        round_id: "round-2",
      },
    ],
    plans: [],
  };

  it("brings the done line and its steps back with the answer; never a live line", async () => {
    fetchSessionDetailMock.mockResolvedValue(DETAIL);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    act(() => {
      useSessionsStore.getState().setCurrentRunId("run-saved");
    });
    await waitFor(() => expect(screen.getByTestId("moe-working-done")).toBeTruthy());
    expect(screen.getAllByTestId("moe-working-strip")).toHaveLength(1);
    expect(screen.getByTestId("moe-working-done").textContent).toBe(
      "Worked 37s · 10 searches, 4 pages · 13¢ · not charged"
    );
    expect(screen.getByTestId("moe-working-toggle").className).not.toContain("min-h-[34px]");
    expect(screen.queryByTestId("moe-working-line")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-working-toggle"));
    // The words typed into the search are not printed: the step reads the plain phrase.
    expect(screen.getAllByTestId("moe-working-step").map((li) => li.textContent)).toEqual([
      "Searched the web",
      "Read statista.com",
      "Checked 12 claims against their sources",
    ]);
  });
});

describe('MoePrompt — board bug #54: a chat with many sources (the old "N sources found" panel)', () => {
  it("with 7 sources this answer and 177 earlier: no stacked panel; the strip and its steps scroll inside the thread, never over the message box", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("Which suppliers make own-label pods?");
    act(() => {
      opts().onRunStarted?.("r-many");
    });
    // 177 sources from earlier answers and 7 from this one, in the session's sources store.
    act(() => {
      useSourcesStore.getState().addSources(
        "r-many",
        Array.from({ length: 184 }, (_, k) => ({
          id: `live-r-many-s${k + 1}`,
          source_id: `s${k + 1}`,
          url: `https://example${k + 1}.com/report`,
          title: `Source ${k + 1}`,
          published_at: null,
          excerpt: "",
          created_at: "2026-10-08T10:00:00.000Z",
        }))
      );
      for (let i = 0; i < 40; i += 1) {
        opts().onActivity?.(
          step({ stepId: `d${i}`, kind: "read", label: `Read example${i}.com`, sourcesSoFar: 7 })
        );
      }
      opts().onText?.("Four companies make most own-label pods.");
      opts().onRunCompleted?.(RUN_COMPLETED);
    });

    // The old panel and its stacked headings are gone.
    expect(document.body.textContent).not.toMatch(/sources found/i);
    expect(document.body.textContent).not.toMatch(/earlier this session/i);

    // The strip, opened on all 40 steps, is part of the thread: it scrolls with the answers.
    fireEvent.click(screen.getByTestId("moe-working-toggle"));
    const thread = screen.getByTestId("moe-prompt-thread");
    expect(thread.className).toContain("overflow-y-auto");
    expect(thread.contains(screen.getByTestId("moe-working-steps"))).toBe(true);
    expect(screen.getAllByTestId("moe-working-step")).toHaveLength(40);

    // The message box is outside the scrolling thread, after it: nothing in the thread is drawn over it.
    const inputRow = screen.getByTestId("moe-prompt-input-row");
    expect(thread.contains(inputRow)).toBe(false);
    expect(
      thread.compareDocumentPosition(inputRow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.getByTestId("moe-working-steps").className).not.toMatch(/absolute|fixed/);
  });
});

describe("MoePrompt — answer typography (contract §8.1)", () => {
  it("the answer is the only full-contrast text; the strip and byline are muted; paragraphs keep a reading measure", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the market?");
    act(() => {
      opts().onRunSummary?.(SUMMARY);
      opts().onText?.("The market grew 14%.\n\n| Firm | Share |\n|---|---|\n| Acme | 14% |");
      opts().onRunCompleted?.(RUN_COMPLETED);
    });
    const answer = screen.getByTestId("moe-answer");
    expect(answer.className).toContain("text-ink-black");
    expect(answer.className).toContain("[&_p]:max-w-[68ch]");
    expect(answer.className).toContain("[&_table_td]:text-ink-black");
    expect(answer.parentElement!.className).toContain("text-ink-medium");
    expect(screen.getByTestId("moe-working-done").className).toContain("text-ink-light");
    expect(screen.getByTestId("moe-working-strip").className).not.toContain("text-ink-black");
  });
});
