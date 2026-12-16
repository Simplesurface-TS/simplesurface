// @vitest-environment jsdom

/**
 * The docked Moe and following it.
 *   - The dock mounts the real chat (stood in for here) once: collapsing it to a rail hides it without unmounting it,
 *     and open or collapsed and its bench workspace are remembered per viewer (local storage, never required).
 *   - "Open the chat" makes a bench workspace ("bench <date time>") and docks it: runs in it say bench.
 *   - The run hook follows a dock turn from its relayed frames: run:started takes the screen (read-only), later frames
 *     light the map and name the round, the 1 s poll reads its rows, run:completed reads it back; another run's
 *     frames and the record's word on another round change nothing.
 *   - The relay's message, the chat signature and the running job are read as the follow needs.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";

const { apiFetchImpl, mounts } = vi.hoisted(() => ({ apiFetchImpl: vi.fn(), mounts: { n: 0 } }));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));
vi.mock("@/lib/moe-run", () => ({ runMoe: vi.fn() }));
// The real chat is the app's; here a stand-in that counts its mounts.
vi.mock("@/components/workspace/moe-prompt-lazy", async () => {
  const { useEffect } = await import("react");
  return {
    MoePrompt: ({ workspaceId }: { workspaceId: string }) => {
      useEffect(() => {
        mounts.n += 1;
      }, []);
      return <div data-testid="real-chat">{workspaceId}</div>;
    },
  };
});

import { isBenchDockWorkspace } from "@/lib/moe-bench-dock";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { BenchDock, useBenchDock } from "../bench-dock";
import { useBenchRun } from "../use-bench-run";
import { useSessionsStore } from "@/lib/sessions-store";
import { chatSignature, relayedFrame, runningJob, useDockFollow } from "../use-dock-follow";
import { chatView } from "../trace-shapes";

function Dock() {
  const dock = useBenchDock();
  return <BenchDock dock={dock} />;
}

const RUN = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  apiFetchImpl.mockReset();
  mounts.n = 0;
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the dock", () => {
  it("makes a bench workspace on Open the chat, docks it and mounts the chat in it", async () => {
    apiFetchImpl.mockResolvedValue({ id: "ws-dock" });
    render(<Dock />);
    fireEvent.click(screen.getByTestId("bench-dock-start"));
    expect((await screen.findByTestId("real-chat")).textContent).toBe("ws-dock");
    await waitFor(() => expect(isBenchDockWorkspace("ws-dock")).toBe(true));
    const [path, init] = apiFetchImpl.mock.calls[0] as [string, { body: string }];
    expect(path).toBe("/workspaces");
    expect((JSON.parse(init.body) as { name: string }).name).toMatch(
      /^bench \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/
    );
    expect(isBenchDockWorkspace("ws-dock")).toBe(true);
    expect(isBenchDockWorkspace("ws-other")).toBe(false);
    cleanup();
    // Undocked with the page.
    expect(isBenchDockWorkspace("ws-dock")).toBe(false);
  });

  it("collapses to a rail without unmounting the chat, and remembers it", async () => {
    window.localStorage.setItem(
      "moe-bench-dock",
      JSON.stringify({ open: true, workspaceId: "ws-dock", workspaceName: "bench dock x" })
    );
    render(<Dock />);
    await screen.findByTestId("real-chat");
    fireEvent.click(screen.getByLabelText("Collapse to a rail"));
    expect(screen.getByTestId("bench-dock").getAttribute("data-open")).toBe("false");
    // Still there, only hidden: the chat keeps its thread and its stream.
    expect(screen.getByTestId("real-chat")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Open the Moe chat"));
    expect(mounts.n).toBe(1);
    fireEvent.click(screen.getByLabelText("Collapse to a rail"));
    expect(JSON.parse(window.localStorage.getItem("moe-bench-dock")!)).toMatchObject({
      open: false,
      workspaceId: "ws-dock",
    });
  });

  it("works when local storage throws", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<Dock />);
    // Open from the start (the docked chat sets no Tab trap); it still collapses and opens.
    expect(screen.getByTestId("bench-dock").getAttribute("data-open")).toBe("true");
    fireEvent.click(screen.getByLabelText("Collapse to a rail"));
    expect(screen.getByTestId("bench-dock").getAttribute("data-open")).toBe("false");
    fireEvent.click(screen.getByLabelText("Open the Moe chat"));
    expect(screen.getByTestId("bench-dock").getAttribute("data-open")).toBe("true");
    get.mockRestore();
    set.mockRestore();
  });
});

describe("the dock and the app's moePanelOpen flag", () => {
  const flag = () => useWorkspaceStore.getState().moePanelOpen;

  it("keeps the flag off while the bench is up, open or a rail, and puts back a flag that was off", () => {
    act(() => useWorkspaceStore.setState({ moePanelOpen: false }));
    const { unmount } = render(<Dock />);
    expect(screen.getByTestId("bench-dock").getAttribute("data-open")).toBe("true");
    expect(flag()).toBe(false);
    fireEvent.click(screen.getByLabelText("Collapse to a rail"));
    expect(flag()).toBe(false);
    fireEvent.click(screen.getByLabelText("Open the Moe chat"));
    expect(flag()).toBe(false);
    unmount();
    expect(flag()).toBe(false);
  });

  it("turns a flag that was on off while the bench is up, and back on when it goes", () => {
    act(() => useWorkspaceStore.setState({ moePanelOpen: true }));
    const { unmount } = render(<Dock />);
    expect(flag()).toBe(false);
    unmount();
    expect(flag()).toBe(true);
    act(() => useWorkspaceStore.setState({ moePanelOpen: false }));
  });

  it("+ New chat mounts the chat afresh with no thread open", () => {
    window.localStorage.setItem(
      "moe-bench-dock",
      JSON.stringify({ open: true, workspaceId: "ws-dock", workspaceName: "bench dock x" })
    );
    act(() => useSessionsStore.getState().setCurrentRunId("run-old"));
    render(<Dock />);
    expect(mounts.n).toBe(1);
    fireEvent.click(screen.getByText("+ New chat", { selector: "button" }));
    expect(mounts.n).toBe(2);
    expect(useSessionsStore.getState().currentRunId).toBeNull();
    expect(flag()).toBe(false);
  });
});

describe("following a dock turn", () => {
  let stepCalls: string[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    stepCalls = [];
    apiFetchImpl.mockImplementation((path: string) => {
      if (path.includes("/steps")) {
        stepCalls.push(path);
        return Promise.resolve({
          steps: [
            {
              seq: 1,
              parentSeq: null,
              kind: "gate",
              label: "gate",
              startedAt: "2026-10-20T10:00:00.000Z",
              endedAt: null,
              ms: 1,
              model: null,
              host: null,
              tokens: null,
              usd: 0,
              input: null,
              output: null,
            },
          ],
          rounds: ["round-1"],
          done: false,
        });
      }
      if (path === `/workspaces/ws-dock/moe/runs/${RUN}`)
        return Promise.resolve({ run: {}, messages: [], plans: [] });
      if (path === `/workspaces/ws-dock/sessions/${RUN}/sources`) return Promise.resolve([]);
      return Promise.reject(new Error(`unexpected ${path}`));
    });
  });

  it("takes the screen on run:started, lights and polls from its frames, and reads it back when it ends", async () => {
    const { result } = renderHook(() => useBenchRun());
    act(() => result.current.followFrame({ type: "run:started", runId: RUN }, "ws-dock"));
    expect(result.current.state).toMatchObject({
      status: "running",
      readOnly: true,
      runId: RUN,
      workspaceId: "ws-dock",
      roundId: null,
    });

    act(() =>
      result.current.followFrame(
        { type: "activity", kind: "search", stepId: "a1", label: "Searching", roundId: "round-1" },
        "ws-dock"
      )
    );
    expect(result.current.state.roundId).toBe("round-1");
    expect(result.current.state.marks["tool.search"]).toBe("done");
    expect(result.current.state.liveSteps.map((s) => s.label)).toEqual(["Searching"]);

    // Another run's frame changes nothing.
    const before = result.current.state;
    act(() =>
      result.current.followFrame({ type: "activity", kind: "read", runId: "other" }, "ws-dock")
    );
    expect(result.current.state).toBe(before);
    // The record's word on another round does not end this one.
    act(() => result.current.followEnded(RUN, "round-0", "ok"));
    expect(result.current.state.status).toBe("running");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(stepCalls[0]).toContain("roundId=round-1");
    expect(result.current.state.steps).toHaveLength(1);

    act(() => result.current.followFrame({ type: "run:completed", runId: RUN }, "ws-dock"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state.status).toBe("done");
    const calls = stepCalls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    // The read-back asks until `done`; the live poll has stopped.
    expect(stepCalls.length).toBeLessThanOrEqual(calls + 3);
  });

  it("never ends a new turn on an earlier turn's word; the new round's word ends it", async () => {
    const { result } = renderHook(() => useBenchRun());
    // Turn 2 of a thread starts; the record lists turn 1 ("round-1", ok) and no frame names the new round yet.
    act(() =>
      result.current.followFrame({ type: "run:started", runId: RUN }, "ws-dock", ["round-1"])
    );
    // A heartbeating job (or any change) brings the record again with turn 1 still the newest: nothing ends.
    act(() => result.current.followEnded(RUN, "round-1", "ok"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state.status).toBe("running");
    // The record now lists the new round as ended: that ends the follow.
    act(() => result.current.followEnded(RUN, "round-2", "ok"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state.status).toBe("done");
    expect(result.current.state.roundId).toBe("round-2");
  });

  it("keeps a round the run:started frame names, and ends only on that round's word", async () => {
    const { result } = renderHook(() => useBenchRun());
    act(() =>
      result.current.followFrame(
        { type: "run:started", runId: RUN, roundId: "round-2" },
        "ws-dock",
        ["round-1"]
      )
    );
    expect(result.current.state.roundId).toBe("round-2");
    act(() => result.current.followEnded(RUN, "round-3", "ok"));
    expect(result.current.state.status).toBe("running");
    act(() => result.current.followFrame({ type: "run:errored", runId: RUN }, "ws-dock"));
    expect(result.current.state.status).toBe("error");
  });

  it("stops taking the screen from the record once the viewer opens another run, until the next run:started", async () => {
    const { result } = renderHook(() => useBenchRun());
    await act(async () => {
      void result.current.loadRun({
        runId: RUN,
        roundId: "round-1",
        workspaceId: "ws-dock",
        ask: "a",
        startedAt: "2026-10-20T10:00:00.000Z",
        ms: 1,
        usd: 0,
        outcome: "ok",
        steps: 1,
        tier: "casual",
      });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state).toMatchObject({ status: "done", roundId: "round-1" });
    act(() =>
      result.current.followTurn({ runId: RUN, roundId: "round-2", workspaceId: "ws-dock" })
    );
    expect(result.current.state.roundId).toBe("round-1");
    act(() => result.current.followFrame({ type: "run:started", runId: RUN }, "ws-dock"));
    expect(result.current.state.status).toBe("running");
  });

  it("follows a turn the chat record says is running, and keeps the round its frames named", () => {
    const { result } = renderHook(() => useBenchRun());
    act(() =>
      result.current.followTurn({ runId: RUN, roundId: "round-2", workspaceId: "ws-dock" })
    );
    expect(result.current.state).toMatchObject({ status: "running", roundId: "round-2" });
    const marks = result.current.state.marks;
    act(() =>
      result.current.followTurn({ runId: RUN, roundId: "round-2", workspaceId: "ws-dock" })
    );
    expect(result.current.state.marks).toBe(marks);
  });
});

describe("the chat followed", () => {
  it("reads the dock's open thread, and never a thread of another workspace", async () => {
    const chat = (workspaceId: string) => ({
      chatId: "c1",
      workspaceId,
      title: "t",
      turns: [],
      records: [],
      jobs: [],
    });
    let served = chat("ws-app");
    apiFetchImpl.mockImplementation((path: string) =>
      path === "/admin/moe/bench/chats/c1"
        ? Promise.resolve(served)
        : Promise.reject(new Error(path))
    );
    act(() => useSessionsStore.setState({ currentRunId: "c1" }));
    const onFrame = vi.fn();
    const first = renderHook(() => useDockFollow({ workspaceId: "ws-dock", onFrame }));
    await waitFor(() => expect(apiFetchImpl).toHaveBeenCalled());
    expect(first.result.current.chat).toBeNull();
    first.unmount();

    served = chat("ws-dock");
    const second = renderHook(() => useDockFollow({ workspaceId: "ws-dock", onFrame }));
    await waitFor(() => expect(second.result.current.chat?.chatId).toBe("c1"));
    second.unmount();
    act(() => useSessionsStore.setState({ currentRunId: null }));
  });
});

describe("the follow's readers", () => {
  it("reads a relayed frame bare or wrapped, and only the dock's own workspace", () => {
    expect(relayedFrame({ type: "run:started", runId: "r" }, "ws")).toEqual({
      type: "run:started",
      runId: "r",
    });
    expect(relayedFrame({ frame: { type: "text" }, workspaceId: "ws" }, "ws")).toEqual({
      type: "text",
    });
    expect(relayedFrame({ frame: { type: "text" }, workspaceId: "other" }, "ws")).toBeNull();
    expect(relayedFrame("nope", "ws")).toBeNull();
    expect(relayedFrame({ hello: 1 }, "ws")).toBeNull();
  });

  it("names the running job, and says when a chat read is new", () => {
    const res = {
      chatId: "c",
      workspaceId: "ws",
      title: "t",
      turns: [],
      records: [],
      jobs: [
        {
          id: "o1",
          kind: "offer" as const,
          offerId: null,
          threadId: "c",
          workspaceId: "ws",
          format: "pptx",
          status: "started",
          tier: "casual",
          createdAt: "2026-10-20T10:00:00.000Z",
          updatedAt: "2026-10-20T10:00:00.000Z",
          heartbeatAt: null,
          finishedAt: null,
          spentUsd: 0,
          chargedUsd: 0,
          detail: {},
        },
        {
          id: "j1",
          kind: "job" as const,
          offerId: "o1",
          threadId: "c",
          workspaceId: "ws",
          format: "pptx",
          status: "running",
          tier: "casual",
          createdAt: "2026-10-20T10:00:05.000Z",
          updatedAt: "2026-10-20T10:00:05.000Z",
          heartbeatAt: null,
          finishedAt: null,
          spentUsd: 0,
          chargedUsd: 0,
          detail: {},
        },
      ],
    };
    expect(runningJob(chatView(res))?.id).toBe("j1");
    const done = { ...res, jobs: res.jobs.map((j) => ({ ...j, status: "done" })) };
    expect(runningJob(chatView(done))).toBeNull();
    expect(chatSignature(res)).not.toBe(chatSignature(done));
    expect(chatSignature(res)).toBe(chatSignature(JSON.parse(JSON.stringify(res))));
  });
});

describe("the dock's content line", () => {
  function WithContent(props: {
    drafts: number;
    mode: "draft" | "live";
    onMode: (m: "draft" | "live") => void;
    onCompare: () => void;
  }) {
    const dock = useBenchDock();
    return <BenchDock dock={dock} content={{ liveVersion: 41, storeOn: true, ...props }} />;
  }

  it("says the chat uses the drafts while Draft is on, and the toggle and Compare reach the shell", async () => {
    window.localStorage.setItem(
      "moe-bench-dock",
      JSON.stringify({ open: true, workspaceId: "ws-dock", workspaceName: "bench dock x" })
    );
    const onMode = vi.fn();
    const onCompare = vi.fn();
    render(<WithContent drafts={6} mode="draft" onMode={onMode} onCompare={onCompare} />);
    const line = await screen.findByTestId("dock-content");
    expect(line.textContent).toContain("Draft on · this chat uses your 6 draft changes");
    fireEvent.click(screen.getByRole("button", { name: "Live" }));
    expect(onMode).toHaveBeenCalledWith("live");
    fireEvent.click(screen.getByRole("button", { name: "Compare draft and live" }));
    expect(onCompare).toHaveBeenCalled();
  });

  it("reads Live · vN with no drafts, and has no toggle", async () => {
    window.localStorage.setItem(
      "moe-bench-dock",
      JSON.stringify({ open: true, workspaceId: "ws-dock", workspaceName: "bench dock x" })
    );
    render(<WithContent drafts={0} mode="draft" onMode={vi.fn()} onCompare={vi.fn()} />);
    const line = await screen.findByTestId("dock-content");
    expect(line.textContent).toBe("Live · v41");
    expect(screen.queryByRole("button", { name: "Draft" })).toBeNull();
  });
});

describe("the dock's refused-drafts line", () => {
  it("says plainly when the server ran a draft turn on live content", async () => {
    window.localStorage.setItem(
      "moe-bench-dock",
      JSON.stringify({ open: true, workspaceId: "ws-dock", workspaceName: "bench dock x" })
    );
    function Refused() {
      const dock = useBenchDock();
      return (
        <BenchDock
          dock={dock}
          content={{ drafts: 2, liveVersion: 41, mode: "draft", refused: true, onMode: vi.fn() }}
        />
      );
    }
    render(<Refused />);
    expect((await screen.findByTestId("dock-drafts-refused")).textContent).toContain(
      "not your drafts"
    );
  });
});
