// @vitest-environment jsdom

/**
 * W18 — two tabs, one chat. Coming back re-reads the open thread (collab S1: one came-back event after 30 s away, at
 * most once a minute; an unchanged run stops at the one run read). A send while the server run is
 * still going does not start a second run (no "Didn't start").
 * W41 / W20 — after Stop and reload, one "Stopped by you." notice and no "Couldn't complete — Retry".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import type { SessionDetail, SessionMessage } from "@/lib/sessions-api";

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

import {
  MoePrompt,
  OTHER_TAB_CHECK_MS,
  runStillLiveOnOtherTab,
  STALE_OTHER_TAB_MS,
} from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useCanvasStore } from "@/lib/canvas-store";
import { apiFetch } from "@/lib/api";
import { fetchCanvasArtifacts } from "@/lib/sessions-api";
import { fetchSessionSources } from "@/lib/sources-api";
import { AWAY_MS, MIN_GAP_MS, resetCameBackForTests } from "@/lib/use-came-back";
import { resetReconcileClaimsForTests } from "@/lib/reload-reconcile";
import {
  clearFreshMoeChat,
  markFreshMoeChat,
  preferFreshMoeChat,
  useSessionsStore,
} from "@/lib/sessions-store";

const RUN_ID = "run-chat";
const NOW = new Date().toISOString();

function msg(
  id: string,
  role: "user" | "assistant",
  text: string,
  sequence: number,
  extra: Record<string, unknown> = {}
): SessionMessage {
  return {
    id,
    role,
    segments: text ? [{ type: "text", text }] : [],
    tool_calls: [],
    sequence_num: sequence,
    created_at: NOW,
    round_id: role === "assistant" ? "round-1" : null,
    ...extra,
  } as SessionMessage;
}

const DONE = {
  elapsedMs: 12_000,
  searches: 3,
  reads: 1,
  sources: 2,
  claims: 0,
  priceUsd: 0.04,
  charged: true,
  steps: [{ kind: "search", text: "Searched Atlas Copco orders" }],
};

function detail(
  status: SessionDetail["run"]["status"],
  stopReason: string | null,
  messages: SessionMessage[]
): SessionDetail {
  return {
    run: {
      id: RUN_ID,
      title: "Comparison",
      status,
      started_at: NOW,
      last_message_at: NOW,
      ended_at: status === "running" ? null : NOW,
      total_credits_billed: 0,
      spent_usd: 0,
      fallback_used: false,
      stop_reason: stopReason,
      last_persisted_frame_id: 4,
    },
    messages,
    plans: [],
  };
}

const OLD = detail("completed", null, [
  msg("u1", "user", "How big is the market?", 1),
  msg("a1", "assistant", "The old answer.", 2),
]);

const OTHER_TAB = detail("running", null, [
  msg("u1", "user", "How big is the market?", 1),
  msg("a1", "assistant", "The old answer.", 2),
  msg("u2", "user", "What about 2025?", 3),
]);

function stopped(stopReason: "cancelled" | "aborted"): SessionDetail {
  return detail("aborted", stopReason, [
    msg("u1", "user", "Compare Atlas Copco and Siemens Energy.", 1),
    msg("a1", "assistant", "", 2, { summary: DONE }),
  ]);
}

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {}, threadOpenSeq: 0 });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
  fetchSessionDetailMock.mockReset();
  resetCameBackForTests();
  resetReconcileClaimsForTests();
  vi.mocked(apiFetch).mockClear();
  vi.mocked(fetchCanvasArtifacts).mockClear();
  vi.mocked(fetchSessionSources).mockClear();
});

/** The tab goes away (blur, hidden) and comes back `awayMs` later (visible, focus: both events, as a browser fires them). */
function awayAndBack(awayMs: number) {
  const left = Date.now();
  act(() => {
    window.dispatchEvent(new Event("blur"));
  });
  const spy = vi.spyOn(Date, "now").mockReturnValue(left + awayMs);
  try {
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
  } finally {
    spy.mockRestore();
  }
}

const threadStateReads = () =>
  vi.mocked(apiFetch).mock.calls.filter(([path]) => String(path).startsWith("/moe/file/thread/"))
    .length;

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
});

async function openThread(session: SessionDetail) {
  fetchSessionDetailMock.mockResolvedValue(session);
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  act(() => {
    useSessionsStore.getState().setCurrentRunId(RUN_ID, "ws-1");
  });
}

describe("two tabs on one chat", () => {
  it("coming back after a while away shows the question the other tab asked, from one run read", async () => {
    await openThread(OLD);
    await waitFor(() => expect(screen.getByText("The old answer.")).toBeTruthy());
    const callsBefore = fetchSessionDetailMock.mock.calls.length;

    fetchSessionDetailMock.mockResolvedValue(OTHER_TAB);
    awayAndBack(AWAY_MS + 1_000);

    await waitFor(() => expect(screen.getByText("What about 2025?")).toBeTruthy());
    // The run changed: shown in full from the one reading (no second run read).
    expect(fetchSessionDetailMock.mock.calls.length).toBe(callsBefore + 1);
    expect(screen.getByText("The old answer.")).toBeTruthy();
  });

  it("10 idle minutes with a finished chat open: no calls at all", async () => {
    await openThread(OLD);
    await waitFor(() => expect(screen.getByText("The old answer.")).toBeTruthy());
    await waitFor(() => expect(threadStateReads()).toBe(1));
    await new Promise((r) => setTimeout(r, 50));
    const before =
      fetchSessionDetailMock.mock.calls.length +
      vi.mocked(apiFetch).mock.calls.length +
      vi.mocked(fetchSessionSources).mock.calls.length +
      vi.mocked(fetchCanvasArtifacts).mock.calls.length;
    vi.useFakeTimers();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * 60_000);
      });
    } finally {
      vi.useRealTimers();
    }
    const after =
      fetchSessionDetailMock.mock.calls.length +
      vi.mocked(apiFetch).mock.calls.length +
      vi.mocked(fetchSessionSources).mock.calls.length +
      vi.mocked(fetchCanvasArtifacts).mock.calls.length;
    expect(after).toBe(before);
  });

  it("a send made while the came-back check is still reading is not painted over when the reading lands", async () => {
    await openThread(OLD);
    await waitFor(() => expect(screen.getByText("The old answer.")).toBeTruthy());
    let land: (d: SessionDetail) => void = () => {};
    fetchSessionDetailMock.mockImplementationOnce(
      () => new Promise<SessionDetail>((r) => (land = r))
    );
    awayAndBack(AWAY_MS + 1_000);
    // The send's own other-tab check finds the run done, so the send goes out and Moe streams.
    fetchSessionDetailMock.mockResolvedValue(OLD);
    fireEvent.change(screen.getByTestId("moe-prompt-input"), {
      target: { value: "And in 2026?" },
    });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    await waitFor(() =>
      expect(runMoeMock.mock.calls.some(([opts]) => opts.prompt === "And in 2026?")).toBe(true)
    );
    await act(async () => {
      land(OTHER_TAB);
      await Promise.resolve();
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("What about 2025?")).toBeNull();
    expect(
      screen
        .queryAllByTestId(/moe-user-message-/)
        .some((el) => el.textContent?.includes("And in 2026?"))
    ).toBe(true);
  });

  it("an unchanged run: one call, and no thread state, sources or canvas drain", async () => {
    await openThread(OLD);
    await waitFor(() => expect(screen.getByText("The old answer.")).toBeTruthy());
    await waitFor(() => expect(threadStateReads()).toBe(1));
    const runReads = fetchSessionDetailMock.mock.calls.length;
    const sourceReads = vi.mocked(fetchSessionSources).mock.calls.length;

    awayAndBack(AWAY_MS + 1_000);

    await waitFor(() => expect(fetchSessionDetailMock.mock.calls.length).toBe(runReads + 1));
    await new Promise((r) => setTimeout(r, 50));
    expect(threadStateReads()).toBe(1);
    expect(vi.mocked(fetchSessionSources).mock.calls.length).toBe(sourceReads);
    expect(vi.mocked(fetchCanvasArtifacts)).not.toHaveBeenCalled();
  });

  it("a short look away, and 20 focus and visibility events in 10 s: at most one re-read", async () => {
    await openThread(OLD);
    await waitFor(() => expect(screen.getByText("The old answer.")).toBeTruthy());
    const runReads = fetchSessionDetailMock.mock.calls.length;

    // Away for 5 s: not long enough to read anything.
    awayAndBack(5_000);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchSessionDetailMock.mock.calls.length).toBe(runReads);

    // Ten returns (20 events) inside 10 s, the first after a long time away.
    awayAndBack(AWAY_MS + 1_000);
    for (let i = 0; i < 9; i += 1) awayAndBack(AWAY_MS + 1_000 + i * 1_000);
    await waitFor(() => expect(fetchSessionDetailMock.mock.calls.length).toBe(runReads + 1));
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchSessionDetailMock.mock.calls.length).toBe(runReads + 1);
  });

  it("the canvas drain runs once per ended run, not on each re-read of it", async () => {
    // Earlier tests' drains still wait for the canvas; letting them through first keeps this count to this test.
    useCanvasStore.setState({ fetchStatus: "ok", workspaceId: "ws-1" });
    await new Promise((r) => setTimeout(r, 20));
    vi.mocked(fetchCanvasArtifacts).mockClear();
    try {
      await openThread(OLD);
      await waitFor(() => expect(vi.mocked(fetchCanvasArtifacts)).toHaveBeenCalledTimes(1));

      // The other tab asked: a full re-read of an ended run that already drained.
      fetchSessionDetailMock.mockResolvedValue({
        ...OLD,
        messages: [...OLD.messages, OTHER_TAB.messages[2]!],
      });
      awayAndBack(AWAY_MS + 1_000);
      await waitFor(() => expect(screen.getByText("What about 2025?")).toBeTruthy());
      // And once more, a minute later, with yet another change.
      fetchSessionDetailMock.mockResolvedValue({
        ...OLD,
        messages: [
          ...OLD.messages,
          OTHER_TAB.messages[2]!,
          msg("a2", "assistant", "2025 was bigger.", 4),
        ],
      });
      awayAndBack(AWAY_MS + MIN_GAP_MS + 1_000);
      await waitFor(() => expect(screen.getByText("2025 was bigger.")).toBeTruthy());
      await new Promise((r) => setTimeout(r, 50));
      expect(vi.mocked(fetchCanvasArtifacts)).toHaveBeenCalledTimes(1);
    } finally {
      useCanvasStore.setState({ fetchStatus: "idle", workspaceId: null });
    }
  });

  it("does not send while the server run is still running", async () => {
    await openThread(OLD);
    await waitFor(() => expect(screen.getByText("The old answer.")).toBeTruthy());
    fetchSessionDetailMock.mockResolvedValue(OTHER_TAB);

    fireEvent.change(screen.getByTestId("moe-prompt-input"), {
      target: { value: "And in 2026?" },
    });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));

    await waitFor(() => expect(screen.getByText("What about 2025?")).toBeTruthy());
    expect(runMoeMock.mock.calls.every(([opts]) => opts.prompt !== "And in 2026?")).toBe(true);
    expect(screen.queryByText("Didn't start.")).toBeNull();
    // The unsent question stays in the box. It is not added to the thread.
    expect((screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement).value).toBe(
      "And in 2026?"
    );
    expect(
      screen
        .queryAllByTestId(/moe-user-message-/)
        .some((el) => el.textContent?.includes("And in 2026?"))
    ).toBe(false);
  });

  it("a second press while the other-tab check is in flight does not start another read", async () => {
    await openThread(OLD);
    await waitFor(() => expect(screen.getByText("The old answer.")).toBeTruthy());
    fetchSessionDetailMock.mockImplementation(() => new Promise(() => {}));

    const before = fetchSessionDetailMock.mock.calls.length;
    const box = screen.getByTestId("moe-prompt-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "And in 2026?" } });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));

    await waitFor(() => expect(fetchSessionDetailMock.mock.calls.length).toBe(before + 1));
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    expect(fetchSessionDetailMock.mock.calls.length).toBe(before + 1);
    expect(runMoeMock.mock.calls.every(([opts]) => opts.prompt !== "And in 2026?")).toBe(true);
  });

  it("sends when the other-tab check times out", async () => {
    await openThread(OLD);
    await waitFor(() => expect(screen.getByText("The old answer.")).toBeTruthy());
    fetchSessionDetailMock.mockImplementation(() => new Promise(() => {}));

    vi.useFakeTimers();
    try {
      fireEvent.change(screen.getByTestId("moe-prompt-input"), {
        target: { value: "And in 2026?" },
      });
      fireEvent.click(screen.getByTestId("moe-prompt-submit"));
      expect(runMoeMock.mock.calls.every(([opts]) => opts.prompt !== "And in 2026?")).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(OTHER_TAB_CHECK_MS);
      });
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() =>
      expect(runMoeMock.mock.calls.some(([opts]) => opts.prompt === "And in 2026?")).toBe(true)
    );
  });

  it("sends when the chat is stuck running after a crash", async () => {
    await openThread(OLD);
    await waitFor(() => expect(screen.getByText("The old answer.")).toBeTruthy());
    const staleAt = new Date(Date.now() - STALE_OTHER_TAB_MS - 1_000).toISOString();
    fetchSessionDetailMock.mockResolvedValue({
      ...OTHER_TAB,
      run: { ...OTHER_TAB.run, last_message_at: staleAt, started_at: staleAt },
    });

    fireEvent.change(screen.getByTestId("moe-prompt-input"), {
      target: { value: "And in 2026?" },
    });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));

    await waitFor(() =>
      expect(runMoeMock.mock.calls.some(([opts]) => opts.prompt === "And in 2026?")).toBe(true)
    );
  });
});

/**
 * Joshua, live: after an answer with "Reply with" chips, clicking away from the chat and back made the chat jump. A
 * re-read of the thread on screen rebuilt its messages without the chips (the server rows do not carry them), then
 * the thread state put them back a read later: the thread got shorter and taller again on every return.
 */
describe("a re-read of the thread on screen keeps its Reply with chips", () => {
  const ASKED = "11111111-1111-4111-8111-111111111111";
  const REPLIES = { messageId: ASKED, replies: ["Europe only", "Global"] };
  const CHIPS_HEIGHT = 60;
  const CLIENT_HEIGHT = 400;

  /** The thread's layout: taller by the chips while they are in it, and scrolled as a browser clamps it. */
  function stubThreadLayout() {
    const thread = screen.getByTestId("moe-prompt-thread");
    const height = () =>
      2000 + (thread.querySelector('[data-testid="moe-reply-chips"]') ? CHIPS_HEIGHT : 0);
    let top = height() - CLIENT_HEIGHT;
    Object.defineProperty(thread, "scrollHeight", { configurable: true, get: height });
    Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => CLIENT_HEIGHT });
    Object.defineProperty(thread, "scrollTop", {
      configurable: true,
      get: () => Math.min(top, height() - CLIENT_HEIGHT),
      set: (v: number) => {
        top = Math.min(v, height() - CLIENT_HEIGHT);
      },
    });
    return thread;
  }

  /** Thread-state reads answer with the chips until `hold()`; after it they never land (the re-read's own read). */
  function threadStateWithChips() {
    let held = false;
    vi.mocked(apiFetch).mockImplementation(async (path: string) => {
      if (!String(path).startsWith("/moe/file/thread/")) return {};
      if (held) return new Promise(() => {});
      return { answerReplies: REPLIES, answerNext: null };
    });
    return {
      hold: () => {
        held = true;
      },
    };
  }

  afterEach(() => {
    vi.mocked(apiFetch).mockReset();
    vi.mocked(apiFetch).mockResolvedValue({});
  });

  const ANSWERED = detail("completed", null, [
    msg("u1", "user", "How big is the market?", 1),
    msg(ASKED, "assistant", "Which region do you mean?", 2),
  ]);

  it("opening it again (History, or the focus re-read live has): the chips stay while the state is read", async () => {
    const state = threadStateWithChips();
    await openThread(ANSWERED);
    await waitFor(() => expect(screen.getByTestId("moe-reply-chips")).toBeTruthy());
    const runReads = fetchSessionDetailMock.mock.calls.length;
    state.hold();

    act(() => {
      useSessionsStore.getState().openThread(RUN_ID, "ws-1");
    });

    await waitFor(() => expect(fetchSessionDetailMock.mock.calls.length).toBe(runReads + 1));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByTestId("moe-reply-chips")).toBeTruthy();
  });

  it("coming back after an answer streamed in this tab: the chips and the scroll stay put", async () => {
    const state = threadStateWithChips();
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    fireEvent.change(screen.getByTestId("moe-prompt-input"), {
      target: { value: "How big is the market?" },
    });
    fireEvent.click(screen.getByTestId("moe-prompt-submit"));
    const run = runMoeMock.mock.calls[runMoeMock.mock.calls.length - 1]![0];
    act(() => run.onRunStarted?.(RUN_ID));
    act(() => run.onText?.("Which region do you mean?"));
    act(() =>
      run.onRunCompleted?.({
        runId: RUN_ID,
        stopReason: null,
        sources: [],
        fallbackUsed: false,
        assistantMessageId: ASKED,
      })
    );
    await waitFor(() => expect(screen.getByTestId("moe-reply-chips")).toBeTruthy());
    const thread = stubThreadLayout();
    const atBottom = thread.scrollTop;
    expect(atBottom).toBe(2000 + CHIPS_HEIGHT - CLIENT_HEIGHT);

    // A turn streamed here is read in full on the next return (to sync with what the server saved).
    fetchSessionDetailMock.mockResolvedValue(ANSWERED);
    const runReads = fetchSessionDetailMock.mock.calls.length;
    state.hold();
    awayAndBack(AWAY_MS + 1_000);

    await waitFor(() => expect(fetchSessionDetailMock.mock.calls.length).toBe(runReads + 1));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByTestId("moe-reply-chips")).toBeTruthy();
    expect(thread.scrollTop).toBe(atBottom);
  });
});

describe("runStillLiveOnOtherTab", () => {
  it("treats a recently running chat as live, and a stale running chat as stuck", () => {
    const now = Date.parse("2026-10-23T10:00:00.000Z");
    expect(
      runStillLiveOnOtherTab(
        { status: "running", last_message_at: "2026-10-23T09:59:00.000Z" },
        now
      )
    ).toBe(true);
    expect(
      runStillLiveOnOtherTab(
        { status: "running", last_message_at: "2026-10-23T09:57:00.000Z" },
        now
      )
    ).toBe(false);
    expect(
      runStillLiveOnOtherTab(
        { status: "completed", last_message_at: "2026-10-23T09:59:00.000Z" },
        now
      )
    ).toBe(false);
  });
});

describe("Stop, then reload", () => {
  it.each(["cancelled", "aborted"] as const)(
    "a %s stop shows one Stopped notice and no Couldn't complete",
    async (stopReason) => {
      await openThread(stopped(stopReason));
      await waitFor(() => expect(screen.getAllByText("Stopped by you.")).toHaveLength(1));
      expect(screen.queryByText(/Couldn't complete/)).toBeNull();
      expect(screen.queryByTestId("moe-retry-button")).toBeNull();
      expect(screen.getByText("Compare Atlas Copco and Siemens Energy.")).toBeTruthy();
    }
  );

  it("an aborted row with no stop_reason still says Stopped by you after a remount (the real reload)", async () => {
    const session = detail("aborted", null, [
      msg("u1", "user", "Compare Atlas Copco and Siemens Energy.", 1),
      msg("a1", "assistant", "", 2, { summary: DONE }),
    ]);
    fetchSessionDetailMock.mockResolvedValue(session);
    useSessionsStore.setState({
      currentRunId: RUN_ID,
      currentRunWorkspaceId: "ws-1",
      sessionsByWorkspace: {},
    });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    await waitFor(() => expect(screen.getAllByText("Stopped by you.")).toHaveLength(1));
    expect(screen.queryByText(/Couldn't complete/)).toBeNull();

    cleanup();
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    await waitFor(() => expect(screen.getAllByText("Stopped by you.")).toHaveLength(1));
    expect(screen.queryByText(/Couldn't complete/)).toBeNull();
    expect(screen.queryByTestId("moe-retry-button")).toBeNull();
  });

  it("every older stopped turn stays Stopped by you after reload (not only the latest)", async () => {
    // Two stops then a completed follow-up: run.stop_reason is no longer cancelled, so only
    // each turn's summary.stopped (or a mid-thread empty done-line) can keep the older ones honest.
    const session = detail("completed", "end_turn", [
      msg("u1", "user", "First question.", 1),
      msg("a1", "assistant", "", 2, { summary: { ...DONE, stopped: true } }),
      msg("u2", "user", "Second question.", 3),
      msg("a2", "assistant", "", 4, { summary: { ...DONE, stopped: true } }),
      msg("u3", "user", "Third question.", 5),
      msg("a3", "assistant", "The finished answer.", 6, { summary: DONE }),
    ]);
    await openThread(session);
    await waitFor(() => expect(screen.getByText("The finished answer.")).toBeTruthy());
    expect(screen.getAllByText("Stopped by you.")).toHaveLength(2);
    expect(screen.queryByText(/Couldn't complete/)).toBeNull();
    expect(screen.queryByTestId("moe-retry-button")).toBeNull();
  });
});

describe("New chat stays empty across reload (no History row until first send)", () => {
  afterEach(() => {
    clearFreshMoeChat("ws-1");
  });

  it("New chat marks a fresh empty slate and does not invent a History row", async () => {
    await openThread(OLD);
    await waitFor(() => expect(screen.getByText("The old answer.")).toBeTruthy());
    const runsBefore = useSessionsStore.getState().sessionsByWorkspace["ws-1"]?.runs ?? [];

    // The panel's chat tabs' "+" (moe-chat-tabs.tsx) lets go of the chat in the store; the chat follows.
    act(() => useSessionsStore.getState().setCurrentRunId(null, "ws-1"));

    await waitFor(() => expect(useSessionsStore.getState().currentRunId).toBeNull());
    expect(preferFreshMoeChat("ws-1")).toBe(true);
    expect(screen.queryByText("The old answer.")).toBeNull();
    expect(useSessionsStore.getState().sessionsByWorkspace["ws-1"]?.runs ?? []).toEqual(runsBefore);
  });

  it("after New chat, a remount (reload) does not auto-open the previous chat", async () => {
    markFreshMoeChat("ws-1");
    fetchSessionDetailMock.mockResolvedValue(OLD);
    useSessionsStore.setState({
      currentRunId: null,
      currentRunWorkspaceId: "ws-1",
      sessionsByWorkspace: {
        "ws-1": {
          runs: [
            {
              id: RUN_ID,
              title: "Comparison",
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
            },
          ],
          exhausted: true,
          loading: false,
          loadedAt: Date.now(),
          error: null,
        },
      },
    });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    // Auto-resume would otherwise open RUN_ID; the fresh marker keeps the empty welcome.
    await act(async () => {
      await Promise.resolve();
    });
    expect(useSessionsStore.getState().currentRunId).toBeNull();
    expect(fetchSessionDetailMock).not.toHaveBeenCalled();
    expect(screen.queryByText("The old answer.")).toBeNull();
  });
});
