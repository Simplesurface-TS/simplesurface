// @vitest-environment jsdom

/**
 * The reads beyond a turn: "Open a chat" reads GET /admin/moe/bench/chats/:id and groups it; a job panel reads
 * GET /admin/moe/bench/jobs/:id. A 404 is said plainly; an answer for an id no longer asked for is dropped.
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

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));

import { NOT_A_BENCH_CHAT } from "@/lib/moe-bench/bench-api";
import { OpenChat } from "../job-panel";
import { useBenchChat, useBenchJob } from "../use-bench-records";

const CHAT = {
  chatId: "chat-1",
  workspaceId: "ws-1",
  title: "Maternity",
  turns: [],
  records: [],
  jobs: [],
};
const JOB = {
  jobId: "j1",
  chatId: "chat-1",
  rows: [],
  records: [],
  lineage: { parentJobId: null, parentInferred: false, children: [] },
};
const notFound = () => Promise.reject(Object.assign(new Error("HTTP 404"), { status: 404 }));

beforeEach(() => {
  apiFetchImpl.mockReset();
});
afterEach(() => cleanup());

describe("Open a chat lists the chat's filings next to its offers and jobs", () => {
  it("each filing opens its before and after", async () => {
    const ref = (jobId: string, forRoundId: string | null, startedAt: string) => ({
      recordId: `rec-${jobId}`,
      scope: "filing",
      jobId,
      parentJobId: null,
      forRoundId,
      messageId: null,
      startedAt,
      steps: 4,
      usd: 0.0009,
    });
    apiFetchImpl.mockResolvedValue({
      ...CHAT,
      turns: [
        {
          runId: "chat-1",
          roundId: "r1",
          workspaceId: "ws-1",
          ask: "q",
          startedAt: "2026-10-21T10:00:00.000Z",
          ms: 1,
          usd: 0,
          outcome: "ok",
          steps: 3,
          tier: "casual",
        },
      ],
      records: [
        ref("fil-b", null, "2026-10-21T10:02:00.000Z"),
        ref("fil-a", "r1", "2026-10-21T10:01:00.000Z"),
      ],
    });
    const opened: string[] = [];
    render(
      <OpenChat initialChatId="chat-1" onOpenTurn={() => {}} onOpenJob={(id) => opened.push(id)} />
    );
    const list = await screen.findByTestId("chat-filings");
    const rows = list.querySelectorAll("li");
    expect([...rows].map((r) => r.textContent)).toEqual([
      "Turn 1· $0.0009Before / after",
      "Add to simpledoc· $0.0009Before / after",
    ]);
    fireEvent.click(screen.getAllByTestId("chat-filing-open")[1]!);
    expect(opened).toEqual(["fil-b"]);
  });
});

describe("useBenchChat", () => {
  it("reads a chat by its id and groups it; a 404 says no record", async () => {
    apiFetchImpl.mockImplementation((path: string) =>
      path === "/admin/moe/bench/chats/chat-1" ? Promise.resolve(CHAT) : notFound()
    );
    const { result } = renderHook(() => useBenchChat());
    await act(() => result.current.open(" chat-1 "));
    expect(result.current.value?.title).toBe("Maternity");
    expect(result.current.chatId).toBe("chat-1");
    await act(() => result.current.open("nope"));
    expect(result.current.value).toBeNull();
    expect(result.current.error).toBe(NOT_A_BENCH_CHAT);
    act(() => result.current.close());
    expect(result.current.chatId).toBeNull();
  });

  it("drops an answer for a chat no longer asked for", async () => {
    let release: (v: unknown) => void = () => undefined;
    apiFetchImpl.mockImplementation((path: string) =>
      path.endsWith("/slow")
        ? new Promise((r) => {
            release = r;
          })
        : Promise.resolve({ ...CHAT, chatId: "fast", title: "Fast" })
    );
    const { result } = renderHook(() => useBenchChat());
    let slow: Promise<void> = Promise.resolve();
    act(() => {
      slow = result.current.open("slow");
    });
    await act(() => result.current.open("fast"));
    await act(async () => {
      release({ ...CHAT, chatId: "slow", title: "Slow" });
      await slow;
    });
    expect(result.current.value?.title).toBe("Fast");
  });
});

describe("useBenchJob", () => {
  it("reads the job when given an id, and nothing without one", async () => {
    apiFetchImpl.mockImplementation((path: string) =>
      path === "/admin/moe/bench/jobs/j1" ? Promise.resolve(JOB) : notFound()
    );
    const { result, rerender } = renderHook(({ id }: { id: string | null }) => useBenchJob(id), {
      initialProps: { id: null as string | null },
    });
    expect(result.current).toEqual({ loading: false, error: null, value: null });
    rerender({ id: "j1" });
    await waitFor(() => expect(result.current.value?.jobId).toBe("j1"));
    rerender({ id: "gone" });
    await waitFor(() => expect(result.current.error).toBe(NOT_A_BENCH_CHAT));
  });

  it("following, stops on a 404 instead of asking every second", async () => {
    vi.useFakeTimers();
    try {
      apiFetchImpl.mockImplementation(() => notFound());
      const { result } = renderHook(() => useBenchJob("never", { follow: true }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.error).toBe(NOT_A_BENCH_CHAT);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(apiFetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("following, stops reading once the job is done (the last whole read changing nothing)", async () => {
    vi.useFakeTimers();
    try {
      const row = (status: string) => ({
        id: "j1",
        kind: "job",
        format: "pptx",
        status,
        createdAt: "2026-11-06T10:00:00.000Z",
        updatedAt: status === "running" ? "2026-11-06T10:00:00.000Z" : "2026-11-06T10:01:00.000Z",
        finishedAt: status === "running" ? null : "2026-11-06T10:01:00.000Z",
        heartbeatAt: null,
      });
      let reads = 0;
      apiFetchImpl.mockImplementation(() => {
        reads += 1;
        return Promise.resolve({ ...JOB, rows: [row(reads === 1 ? "running" : "done")] });
      });
      const { result } = renderHook(() => useBenchJob("j1", { follow: true }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(result.current.value?.rows[0]?.status).toBe("done");
      const settled = reads;
      // Running, then done, then the one whole read after it stopped: nothing more, however long the panel stays open.
      expect(settled).toBeLessThanOrEqual(3);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(reads).toBe(settled);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("following, asks again later each time after another failure", async () => {
    vi.useFakeTimers();
    try {
      apiFetchImpl.mockImplementation(() => Promise.reject(new Error("HTTP 502")));
      renderHook(() => useBenchJob("j1", { follow: true }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000);
      });
      // 0 s, then 1 s, 2 s and 4 s later: four reads in seven seconds, not eight.
      expect(apiFetchImpl).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
