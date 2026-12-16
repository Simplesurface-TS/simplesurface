// @vitest-environment jsdom

/**
 * The bench's polling (stage-4 walk, Major 4): the chat read is the one poll and carries the turn's steps and the
 * followed job; it reads every second only while something runs, slows down when idle, stops while the tab is hidden,
 * and waits out a 429 without saying anything. A failed read says what failed, never a bare "error".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { BenchChatResponse } from "@simplesurface/shared";

const { apiFetchImpl, runMoeImpl } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  runMoeImpl: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));
vi.mock("@/lib/moe-run", () => ({ runMoe: (o: unknown) => runMoeImpl(o) }));

import { retryAfterMsOf } from "@/lib/api-retry-after";
import { RATE_LIMITED, errorLine, getBenchChat } from "@/lib/moe-bench/bench-api";
import { BenchPollCarrier } from "../poll-carrier";
import { useBenchJob } from "../use-bench-records";
import { useBenchRun } from "../use-bench-run";
import {
  FOLLOW_POLL_MS,
  IDLE_POLL_MAX_MS,
  IDLE_POLL_MS,
  nextIdleGap,
  useDockFollow,
} from "../use-dock-follow";

const CHAT = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";

const turn = (roundId: string, outcome: "ok" | "running") => ({
  runId: CHAT,
  roundId,
  workspaceId: "ws-dock",
  ask: "q",
  startedAt: "2026-10-21T10:00:00.000Z",
  ms: 1,
  usd: 0,
  outcome,
  steps: 1,
  tier: "casual" as const,
});

let chatBody: BenchChatResponse;
const calls: string[] = [];
const chatCalls = () => calls.filter((p) => p.startsWith(`/admin/moe/bench/chats/${CHAT}`));
const tooMany = (seconds: number) =>
  Object.assign(new Error("error"), {
    status: 429,
    retryAfterMs: seconds * 1000,
    body: { error: "error", message: `Rate limit exceeded, retry in ${seconds} seconds` },
  });

let hidden = false;
beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  apiFetchImpl.mockReset();
  runMoeImpl.mockReset();
  hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  chatBody = {
    chatId: CHAT,
    workspaceId: "ws-dock",
    title: "t",
    turns: [turn("r1", "ok")],
    records: [],
    jobs: [],
    active: { roundId: null, jobIds: [] },
  };
  apiFetchImpl.mockImplementation((path: string) => {
    calls.push(path);
    if (path.startsWith(`/admin/moe/bench/chats/${CHAT}`))
      return Promise.resolve(JSON.parse(JSON.stringify(chatBody)));
    return Promise.reject(Object.assign(new Error("not here"), { status: 404 }));
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("the 429's wait and the plain error line", () => {
  it("reads Retry-After (seconds or a date), else the limiter's own words", () => {
    expect(retryAfterMsOf("37", {})).toBe(37_000);
    expect(retryAfterMsOf(null, { message: "Rate limit exceeded, retry in 12 seconds" })).toBe(
      12_000
    );
    expect(retryAfterMsOf(null, { message: "Rate limit exceeded, retry in 1 minute" })).toBe(
      60_000
    );
    expect(retryAfterMsOf(null, { message: "nope" })).toBeNull();
    const at = new Date(Date.now() + 5000).toUTCString();
    expect(retryAfterMsOf(at, {})).toBeGreaterThan(3000);
  });

  it("never shows the API's bare catch-all code", () => {
    expect(errorLine(tooMany(5), "Could not load the runs.")).toBe(RATE_LIMITED);
    expect(
      errorLine(
        Object.assign(new Error("error"), { status: 409, body: { message: "Already running." } }),
        "Could not load the runs."
      )
    ).toBe("Already running.");
    expect(
      errorLine(Object.assign(new Error("error"), { status: 400 }), "Could not load the runs.")
    ).toBe("Could not load the runs. (HTTP 400)");
    expect(errorLine(new Error("chat_not_found"), "x")).toBe("chat_not_found");
  });

  it("asks for the steps and the job in the chat read", async () => {
    await getBenchChat(CHAT, {
      steps: { roundId: "r1", after: 4 },
      job: { jobId: JOB, after: new Map([["rec", 2]]) },
    });
    expect(calls.at(-1)).toBe(
      `/admin/moe/bench/chats/${CHAT}?steps=r1&after=4&job=${JOB}&jobAfter=rec%3A2`
    );
  });
});

describe("the chat poll's pace", () => {
  it("idles at 10 s, then 20, 40 and 60 s while nothing changes", async () => {
    expect([10_000, 20_000, 40_000, 60_000, 60_000].map((g) => nextIdleGap(g, false))).toEqual([
      20_000, 40_000, 60_000, 60_000, 60_000,
    ]);
    expect(nextIdleGap(60_000, true)).toBe(IDLE_POLL_MS);
    renderHook(() => useDockFollow({ workspaceId: "ws-dock", follow: CHAT, onFrame: () => {} }));
    await wait(0);
    expect(chatCalls()).toHaveLength(1);
    await wait(IDLE_POLL_MS); // the first idle read changed something (the chat came in): 10 s
    expect(chatCalls()).toHaveLength(2);
    await wait(IDLE_POLL_MS); // nothing changed since: the gap doubles
    expect(chatCalls()).toHaveLength(2);
    await wait(IDLE_POLL_MS);
    expect(chatCalls()).toHaveLength(3);
    await wait(40_000);
    expect(chatCalls()).toHaveLength(4);
    await wait(IDLE_POLL_MAX_MS);
    expect(chatCalls()).toHaveLength(5);
    await wait(IDLE_POLL_MAX_MS);
    expect(chatCalls()).toHaveLength(6);
  });

  it("reads every second while a turn runs", async () => {
    chatBody = {
      ...chatBody,
      turns: [turn("r1", "running")],
      active: { roundId: "r1", jobIds: [] },
    };
    renderHook(() => useDockFollow({ workspaceId: "ws-dock", follow: CHAT, onFrame: () => {} }));
    await wait(0);
    await wait(0);
    const at = chatCalls().length;
    await wait(FOLLOW_POLL_MS * 5);
    expect(chatCalls().length - at).toBeGreaterThanOrEqual(4);
    expect(chatCalls().length - at).toBeLessThanOrEqual(5);
  });

  it("reads nothing while the tab is hidden, and once as soon as it shows", async () => {
    renderHook(() => useDockFollow({ workspaceId: "ws-dock", follow: CHAT, onFrame: () => {} }));
    await wait(0);
    expect(chatCalls()).toHaveLength(1);
    hidden = true;
    await wait(120_000);
    expect(chatCalls()).toHaveLength(1);
    hidden = false;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(chatCalls()).toHaveLength(2);
  });

  it("waits out a 429 as long as the server asks, keeping the chat it has", async () => {
    chatBody = {
      ...chatBody,
      turns: [turn("r1", "running")],
      active: { roundId: "r1", jobIds: [] },
    };
    const { result } = renderHook(() =>
      useDockFollow({ workspaceId: "ws-dock", follow: CHAT, onFrame: () => {} })
    );
    await wait(0);
    const shown = result.current.chat;
    expect(shown).not.toBeNull();
    apiFetchImpl.mockImplementationOnce((path: string) => {
      calls.push(path);
      return Promise.reject(tooMany(20));
    });
    await wait(FOLLOW_POLL_MS);
    const at = chatCalls().length;
    await wait(19_000);
    expect(chatCalls().length).toBe(at);
    expect(result.current.chat).toBe(shown);
    await wait(1_000);
    expect(chatCalls().length).toBe(at + 1);
  });
});

describe("one request a second while a turn runs (the carrier)", () => {
  it("the chat read carries the turn's steps; the steps route is not read", async () => {
    const carrier = new BenchPollCarrier();
    runMoeImpl.mockImplementation(
      (opts: { onRunStarted: (id: string) => void; onFrame: (f: unknown) => void }) => {
        opts.onRunStarted(CHAT);
        opts.onFrame({ type: "run:started", runId: CHAT, roundId: "r1" });
        return vi.fn();
      }
    );
    chatBody = {
      ...chatBody,
      turns: [turn("r1", "running")],
      active: { roundId: "r1", jobIds: [] },
    };
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      calls.push(path);
      if (path === "/workspaces" && init?.method === "POST")
        return Promise.resolve({ id: "ws-dock" });
      if (path.startsWith(`/admin/moe/bench/chats/${CHAT}`)) {
        const asked = new URL(`http://x${path}`).searchParams;
        return Promise.resolve({
          ...JSON.parse(JSON.stringify(chatBody)),
          ...(asked.get("steps")
            ? {
                steps: {
                  steps: [
                    {
                      seq: 1,
                      parentSeq: null,
                      kind: "gate",
                      label: "gate",
                      startedAt: "2026-10-21T10:00:00.000Z",
                      endedAt: "2026-10-21T10:00:01.000Z",
                      ms: 1,
                      model: null,
                      host: null,
                      tokens: null,
                      usd: 0,
                      input: null,
                      output: null,
                    },
                  ],
                  rounds: ["r1"],
                  done: false,
                },
              }
            : {}),
        });
      }
      return Promise.reject(Object.assign(new Error("not here"), { status: 404 }));
    });
    const run = renderHook(() => useBenchRun({ carrier }));
    await act(async () => {
      await run.result.current.send("hello");
    });
    renderHook(() =>
      useDockFollow({ workspaceId: "ws-dock", follow: CHAT, onFrame: () => {}, carrier })
    );
    await wait(5_000);
    expect(
      calls.filter((p) => p.startsWith(`/admin/moe/bench/chats/${CHAT}?steps=r1`)).length
    ).toBeGreaterThanOrEqual(4);
    expect(calls.some((p) => p.startsWith(`/admin/moe/bench/runs/`))).toBe(false);
    expect(run.result.current.state.steps?.map((s) => s.seq)).toEqual([1]);
  });

  it("falls back to its own read when the chat read carries nothing (an older server)", async () => {
    const carrier = new BenchPollCarrier();
    runMoeImpl.mockImplementation(
      (opts: { onRunStarted: (id: string) => void; onFrame: (f: unknown) => void }) => {
        opts.onRunStarted(CHAT);
        opts.onFrame({ type: "run:started", runId: CHAT, roundId: "r1" });
        return vi.fn();
      }
    );
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      calls.push(path);
      if (path === "/workspaces" && init?.method === "POST")
        return Promise.resolve({ id: "ws-dock" });
      if (path.includes("/steps"))
        return Promise.resolve({ steps: [], rounds: ["r1"], done: false });
      return Promise.reject(Object.assign(new Error("not here"), { status: 404 }));
    });
    const run = renderHook(() => useBenchRun({ carrier }));
    await act(async () => {
      await run.result.current.send("hello");
    });
    await wait(1_000);
    expect(calls.filter((p) => p.startsWith(`/admin/moe/bench/runs/`))).toHaveLength(0);
    await wait(3_000);
    expect(calls.filter((p) => p.startsWith(`/admin/moe/bench/runs/`)).length).toBeGreaterThan(0);
  });

  it("a 429 on the chat read pauses the steps fallback too, for as long as the server asked", async () => {
    const carrier = new BenchPollCarrier();
    runMoeImpl.mockImplementation(
      (opts: { onRunStarted: (id: string) => void; onFrame: (f: unknown) => void }) => {
        opts.onRunStarted(CHAT);
        opts.onFrame({ type: "run:started", runId: CHAT, roundId: "r1" });
        return vi.fn();
      }
    );
    chatBody = {
      ...chatBody,
      turns: [turn("r1", "running")],
      active: { roundId: "r1", jobIds: [] },
    };
    let limited = false;
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      calls.push(path);
      if (path === "/workspaces" && init?.method === "POST")
        return Promise.resolve({ id: "ws-dock" });
      if (limited) return Promise.reject(tooMany(30));
      if (path.startsWith(`/admin/moe/bench/chats/${CHAT}`))
        return Promise.resolve({
          ...JSON.parse(JSON.stringify(chatBody)),
          steps: { steps: [], rounds: ["r1"], done: false },
        });
      return Promise.resolve({ steps: [], rounds: ["r1"], done: false });
    });
    const run = renderHook(() => useBenchRun({ carrier }));
    await act(async () => {
      await run.result.current.send("hello");
    });
    renderHook(() =>
      useDockFollow({ workspaceId: "ws-dock", follow: CHAT, onFrame: () => {}, carrier })
    );
    await wait(3_000);
    limited = true;
    await wait(FOLLOW_POLL_MS);
    const at = calls.length;
    // 30 s asked for: neither the chat poll nor the steps fallback reads meanwhile.
    await wait(29_000);
    expect(calls.length).toBe(at);
    expect(run.result.current.state.stepsNote).toBeNull();
  });

  it("a followed job is read through the carrier, not its own route", async () => {
    const carrier = new BenchPollCarrier();
    const jobBody = {
      jobId: JOB,
      chatId: CHAT,
      rows: [
        {
          id: JOB,
          kind: "job",
          offerId: null,
          threadId: CHAT,
          workspaceId: "ws-dock",
          format: "pptx",
          status: "running",
          tier: "casual",
          createdAt: "2026-10-21T10:00:00.000Z",
          updatedAt: "2026-10-21T10:00:00.000Z",
          heartbeatAt: null,
          finishedAt: null,
          spentUsd: 0,
          chargedUsd: 0,
          detail: {},
        },
      ],
      records: [],
      lineage: { parentJobId: null, parentInferred: false, children: [] },
    };
    chatBody = { ...chatBody, active: { roundId: null, jobIds: [JOB] } };
    apiFetchImpl.mockImplementation((path: string) => {
      calls.push(path);
      if (path.startsWith(`/admin/moe/bench/jobs/${JOB}`))
        return Promise.resolve(JSON.parse(JSON.stringify(jobBody)));
      if (path.startsWith(`/admin/moe/bench/chats/${CHAT}`)) {
        const asked = new URL(`http://x${path}`).searchParams;
        return Promise.resolve({
          ...JSON.parse(JSON.stringify(chatBody)),
          ...(asked.get("job") ? { job: JSON.parse(JSON.stringify(jobBody)) } : {}),
        });
      }
      return Promise.reject(Object.assign(new Error("not here"), { status: 404 }));
    });
    const job = renderHook(() => useBenchJob(JOB, { follow: true, carrier }));
    renderHook(() =>
      useDockFollow({ workspaceId: "ws-dock", follow: CHAT, onFrame: () => {}, carrier })
    );
    await wait(0);
    const own = () => calls.filter((p) => p.startsWith(`/admin/moe/bench/jobs/`)).length;
    expect(own()).toBe(1); // the first read is its own
    await wait(6_000);
    expect(own()).toBe(1);
    expect(calls.filter((p) => p.includes(`job=${JOB}`)).length).toBeGreaterThanOrEqual(4);
    expect(job.result.current.value?.jobId).toBe(JOB);
  });
});
