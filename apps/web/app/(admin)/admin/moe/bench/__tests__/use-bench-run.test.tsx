// @vitest-environment jsdom

/**
 * The bench run hook's poll of the record while a turn runs: the round is read every second (the first time whole,
 * then only the rows past the highest seq held, which are merged in), `steps` is
 * replaced only when the answer is new (an identical poll leaves the same array in state, so the map and the Steps tab
 * do not redraw for it), and the poll stops when the turn does.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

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

import { stepsSignature, useBenchRun } from "../use-bench-run";

const RUN_ID = "11111111-1111-4111-8111-111111111111";

function row(seq: number, extra: Record<string, unknown> = {}) {
  return {
    seq,
    parentSeq: null,
    kind: "gate",
    label: "gate",
    startedAt: "2026-10-19T10:00:00.000Z",
    endedAt: "2026-10-19T10:00:01.000Z",
    ms: 100,
    model: null,
    host: null,
    tokens: null,
    usd: 0,
    input: null,
    output: null,
    ...extra,
  };
}

let body: { steps: unknown[]; rounds: string[]; done: boolean };
let stepCalls = 0;

beforeEach(() => {
  vi.useFakeTimers();
  apiFetchImpl.mockReset();
  runMoeImpl.mockReset();
  stepCalls = 0;
  body = { steps: [row(1), row(2)], rounds: ["round-1"], done: false };
  apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
    if (path === "/workspaces" && init?.method === "POST") return Promise.resolve({ id: "ws-1" });
    if (path.includes("/cancel")) return Promise.resolve({});
    if (path.includes("/steps")) {
      stepCalls += 1;
      // A fresh copy each time, as a network answer is: equal, never the same object.
      return Promise.resolve(JSON.parse(JSON.stringify(body)));
    }
    return Promise.reject(new Error(`unexpected ${path}`));
  });
  // The turn stays open: a run id and a round id, nothing else.
  runMoeImpl.mockImplementation(
    (opts: {
      onRunStarted: (id: string) => void;
      onFrame: (f: Record<string, unknown>) => void;
    }) => {
      opts.onRunStarted(RUN_ID);
      opts.onFrame({ type: "run:started", runId: RUN_ID, roundId: "round-1" });
      return vi.fn();
    }
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const second = () => act(async () => void (await vi.advanceTimersByTimeAsync(1000)));

describe("useBenchRun: the poll while a turn runs", () => {
  it("reads the round every second, then only the rows past those held, and merges them in", async () => {
    const { result } = renderHook(() => useBenchRun());
    await act(async () => {
      await result.current.send("hello");
    });
    expect(result.current.state.status).toBe("running");
    expect(stepCalls).toBe(0); // the first read is a second after the start

    await second();
    expect(stepCalls).toBe(1);
    expect(result.current.state.steps).toHaveLength(2);
    expect(apiFetchImpl).toHaveBeenCalledWith(
      `/admin/moe/bench/runs/${RUN_ID}/steps?roundId=round-1`,
      undefined
    );

    // The next read asks only past seq 2; the server serves only the new row, and it is merged in.
    body = { ...body, steps: [row(3)] };
    await second();
    expect(apiFetchImpl).toHaveBeenLastCalledWith(
      `/admin/moe/bench/runs/${RUN_ID}/steps?roundId=round-1&after=2`,
      undefined
    );
    expect(result.current.state.steps!.map((r) => (r as { seq: number }).seq)).toEqual([1, 2, 3]);
  });

  it("leaves `steps` as the same array when the answer is the same", async () => {
    const { result } = renderHook(() => useBenchRun());
    await act(async () => {
      await result.current.send("hello");
    });
    await second();
    const first = result.current.state.steps;
    expect(first).toHaveLength(2);

    await second();
    await second();
    expect(stepCalls).toBe(3); // it still reads every second
    expect(result.current.state.steps).toBe(first);

    // A new row, then the same answer again: new array once, then that one is kept.
    body = { ...body, steps: [...body.steps, row(3)] };
    await second();
    const changed = result.current.state.steps;
    expect(changed).not.toBe(first);
    expect(changed).toHaveLength(3);
    await second();
    expect(result.current.state.steps).toBe(changed);

    // The turn finishing in the record is news too.
    body = { ...body, done: true };
    await second();
    expect(result.current.state.steps).not.toBe(changed);
  });

  it("clears the note a failed poll left when the next answer is the same as the last good one", async () => {
    const { result } = renderHook(() => useBenchRun());
    await act(async () => {
      await result.current.send("hello");
    });
    await second();
    const first = result.current.state.steps;

    const good = apiFetchImpl.getMockImplementation()!;
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) =>
      path.includes("/steps")
        ? Promise.reject(Object.assign(new Error("HTTP 500"), { status: 500 }))
        : good(path, init)
    );
    await second();
    expect(result.current.state.stepsNote).toBe("Could not load the recorded steps. (HTTP 500)");

    apiFetchImpl.mockImplementation(good);
    await second();
    expect(result.current.state.stepsNote).toBeNull();
    expect(result.current.state.steps).toBe(first);
  });

  it("stops polling when the turn is cancelled (one last read of the record, then nothing)", async () => {
    const { result } = renderHook(() => useBenchRun());
    await act(async () => {
      await result.current.send("hello");
    });
    await second();
    expect(stepCalls).toBe(1);

    body = { ...body, done: true }; // the record is complete, so the read after the cancel is the last
    await act(async () => {
      await result.current.cancel();
    });
    expect(result.current.state.status).toBe("cancelled");
    expect(stepCalls).toBe(2);
    await second();
    await second();
    await second();
    expect(stepCalls).toBe(2);
  });
});

describe("stepsSignature", () => {
  const rows = (...seqs: number[]) => seqs.map((s) => row(s)) as never[];

  it("is the same for the same answer and differs for a new row, a changed row, the rounds or done", () => {
    const base = stepsSignature({ steps: rows(1, 2), rounds: ["r"], done: false });
    expect(stepsSignature({ steps: rows(1, 2), rounds: ["r"], done: false })).toBe(base);
    expect(stepsSignature({ steps: rows(1, 2, 3), rounds: ["r"], done: false })).not.toBe(base);
    expect(stepsSignature({ steps: rows(1, 2), rounds: ["r", "s"], done: false })).not.toBe(base);
    expect(stepsSignature({ steps: rows(1, 2), rounds: ["r"], done: true })).not.toBe(base);
    expect(
      stepsSignature({
        steps: [row(1), row(2, { ms: 101 })] as never[],
        rounds: ["r"],
        done: false,
      })
    ).not.toBe(base);
    expect(
      stepsSignature({
        steps: [row(1), row(2, { endedAt: null })] as never[],
        rounds: ["r"],
        done: false,
      })
    ).not.toBe(base);
  });

  it("reads a body with no rows or rounds as empty", () => {
    expect(stepsSignature({})).toBe(stepsSignature({ steps: [], rounds: [], done: false }));
  });
});
