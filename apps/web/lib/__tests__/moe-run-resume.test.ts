/**
 * Phase 8 / Inc 8.7-web — SSE resume client behaviour.
 *
 * When the POST run stream drops mid-run (no terminal event), runMoe
 * reconnects to the read-only resume route with `Last-Event-ID` and keeps
 * streaming the SAME run to completion. Verifies:
 *   - reconnect fires only on a drop-without-terminal, to the resume URL,
 *     carrying the last fully-processed id as Last-Event-ID;
 *   - dedupe (a re-sent frame at/under the cursor is skipped);
 *   - gap detection (an id jump → onStreamGap once);
 *   - NO resume when a terminal frame was seen, when there's no runId, or
 *     when the run was aborted;
 *   - graceful give-up (no retry storm) on 503 (flag off) and on a
 *     zero-frame resume (run gone/done).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { runMoe } from "../moe-run";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

interface Frame {
  id?: number;
  data: unknown;
}

function sseBody(frames: Frame[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const f of frames) {
        const idLine = f.id !== undefined ? `id: ${f.id}\n` : "";
        controller.enqueue(enc.encode(`${idLine}data: ${JSON.stringify(f.data)}\n\n`));
      }
      controller.close();
    },
  });
}
function sseResp(frames: Frame[], status = 200): Response {
  return new Response(sseBody(frames), { status });
}

interface CapturedCall {
  url: string;
  method?: string;
  headers: Record<string, string>;
}

/** Queue distinct responses per fetch call; capture url/method/headers. */
function mockFetchSequence(responders: Array<(call: CapturedCall) => Response>) {
  const calls: CapturedCall[] = [];
  let i = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation((url: unknown, init?: unknown) => {
    const ri = init as { method?: string; headers?: Record<string, string> } | undefined;
    const call: CapturedCall = {
      url: String(url),
      method: ri?.method,
      headers: (ri?.headers as Record<string, string>) ?? {},
    };
    calls.push(call);
    const responder = responders[Math.min(i, responders.length - 1)];
    i += 1;
    return Promise.resolve(responder(call));
  });
  return calls;
}

const BASE = "http://localhost:8080";

describe("runMoe — SSE resume on a dropped stream", () => {
  it("reconnects to the resume route with Last-Event-ID and streams to completion", async () => {
    const calls = mockFetchSequence([
      // POST: drops after id 2, no terminal frame.
      () =>
        sseResp([
          { id: 1, data: { type: "run:started", runId: "run-1" } },
          { id: 2, data: { type: "text_delta", content: "Hel" } },
        ]),
      // Resume GET: the rest + terminal.
      () =>
        sseResp([
          { id: 3, data: { type: "text", content: "Hello world" } },
          { id: 4, data: { type: "run:completed", runId: "run-1", stopReason: "end_turn" } },
        ]),
    ]);

    const onText = vi.fn();
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onText,
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(calls).toHaveLength(2);
    expect(calls[0].method).toBe("POST");
    expect(calls[1].url).toBe(`${BASE}/workspaces/ws-1/moe/run/run-1/resume`);
    expect(calls[1].headers["Last-Event-ID"]).toBe("2");
    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith("Hello world");
  });

  it("dedupes a re-sent frame at/under the cursor (non-idempotent dispatch stays safe)", async () => {
    const calls = mockFetchSequence([
      () =>
        sseResp([
          { id: 1, data: { type: "run:started", runId: "run-1" } },
          { id: 2, data: { type: "text", content: "first" } },
        ]),
      // Resume overlaps id 2 (already dispatched) then continues.
      () =>
        sseResp([
          { id: 2, data: { type: "text", content: "first" } },
          { id: 3, data: { type: "run:completed", runId: "run-1" } },
        ]),
    ]);

    const onText = vi.fn();
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onText,
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(calls).toHaveLength(2);
    // id 2 re-sent but skipped → onText fired exactly once total.
    expect(onText).toHaveBeenCalledTimes(1);
  });

  it("fires onStreamGap once when the resumed stream skips ids (MAXLEN trim)", async () => {
    mockFetchSequence([
      () =>
        sseResp([
          { id: 1, data: { type: "run:started", runId: "run-1" } },
          { id: 2, data: { type: "text_delta", content: "a" } },
        ]),
      // Frames 3,4 were trimmed; resume jumps to id 5.
      () =>
        sseResp([
          { id: 5, data: { type: "text", content: "partial" } },
          { id: 6, data: { type: "run:completed", runId: "run-1" } },
        ]),
    ]);

    const onStreamGap = vi.fn();
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onStreamGap,
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(onStreamGap).toHaveBeenCalledTimes(1);
    expect(onStreamGap).toHaveBeenCalledWith({ fromId: 2, toId: 5 });
  });

  it("does NOT reconnect when the POST stream ends with a terminal frame", async () => {
    const calls = mockFetchSequence([
      () =>
        sseResp([
          { id: 1, data: { type: "run:started", runId: "run-1" } },
          { id: 2, data: { type: "text", content: "done" } },
          { id: 3, data: { type: "run:completed", runId: "run-1" } },
        ]),
    ]);

    const onRunCompleted = vi.fn();
    runMoe({ workspaceId: "ws-1", token: "tok", prompt: "x", apiBase: BASE, onRunCompleted });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toHaveLength(1); // no resume fetch
  });

  it("surfaces onInterrupted (not resume) when the stream drops before run:started (no run id)", async () => {
    const calls = mockFetchSequence([
      () => sseResp([{ id: 1, data: { type: "text_delta", content: "orphan" } }]),
    ]);

    const onError = vi.fn();
    const onInterrupted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onError,
      onInterrupted,
    });

    await vi.waitFor(() => expect(onInterrupted).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toHaveLength(1); // no runId → no resume
    expect(onError).not.toHaveBeenCalled(); // onInterrupted wired → no onError fallback
  });

  it("fires onInterrupted (one resume attempt, no retry storm) when resume returns 503 (flag off)", async () => {
    const calls = mockFetchSequence([
      () =>
        sseResp([
          { id: 1, data: { type: "run:started", runId: "run-1" } },
          { id: 2, data: { type: "text_delta", content: "x" } },
        ]),
      () => sseResp([{ data: { error: "resume_unavailable" } }], 503),
    ]);

    const onError = vi.fn();
    const onRunCompleted = vi.fn();
    const onInterrupted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onError,
      onRunCompleted,
      onInterrupted,
    });

    await vi.waitFor(() => expect(onInterrupted).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toHaveLength(2); // POST + 1 resume, then give up (no retry storm)
    expect(onError).not.toHaveBeenCalled();
    expect(onRunCompleted).not.toHaveBeenCalled();
  });

  it("falls back to onError when onInterrupted is unwired (no-regression: drop always ends streaming)", async () => {
    mockFetchSequence([
      () =>
        sseResp([
          { id: 1, data: { type: "run:started", runId: "run-1" } },
          { id: 2, data: { type: "text_delta", content: "x" } },
        ]),
      () => sseResp([{ data: { error: "resume_unavailable" } }], 503),
    ]);

    const onError = vi.fn();
    // No onInterrupted wired — the pre-resume guarantee (a drop surfaces an
    // error so the caller leaves its streaming state) must still hold.
    runMoe({ workspaceId: "ws-1", token: "tok", prompt: "x", apiBase: BASE, onError });

    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onError.mock.calls[0][0]).toMatch(/interrupted/i);
  });

  it("fires onInterrupted after a zero-frame resume (run gone/done) instead of looping", async () => {
    const calls = mockFetchSequence([
      () =>
        sseResp([
          { id: 1, data: { type: "run:started", runId: "run-1" } },
          { id: 2, data: { type: "text_delta", content: "x" } },
        ]),
      // 200 but empty (nothing buffered after the cursor).
      () => sseResp([]),
    ]);

    const onRunCompleted = vi.fn();
    const onInterrupted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onRunCompleted,
      onInterrupted,
    });

    await vi.waitFor(() => expect(onInterrupted).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    // POST + 1 empty resume + the run's status (unreadable here) → give up, no loop
    expect(calls).toHaveLength(3);
    expect(calls[2].url).toBe(`${BASE}/workspaces/ws-1/moe/runs/run-1`);
    expect(onRunCompleted).not.toHaveBeenCalled();
  });

  it("does NOT resume or interrupt when the stream errors with an AbortError (user stop)", async () => {
    const calls: CapturedCall[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((url: unknown) => {
      calls.push({ url: String(url), method: "POST", headers: {} });
      // run:started lands, then the body errors with an AbortError (the shape
      // a fetch-abort produces) — resume must be short-circuited.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              `id: 1\ndata: ${JSON.stringify({ type: "run:started", runId: "run-1" })}\n\n`
            )
          );
        },
        pull(controller) {
          controller.error(new DOMException("The operation was aborted.", "AbortError"));
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    });

    const onError = vi.fn();
    const onRunCompleted = vi.fn();
    const onRunStarted = vi.fn();
    const onInterrupted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onError,
      onRunCompleted,
      onRunStarted,
      onInterrupted,
    });

    await vi.waitFor(() => expect(onRunStarted).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toHaveLength(1); // AbortError → no resume
    expect(onError).not.toHaveBeenCalled();
    expect(onRunCompleted).not.toHaveBeenCalled();
    // A user abort is NOT an interruption — the cancel handler owns that state.
    expect(onInterrupted).not.toHaveBeenCalled();
  });
});

// Inc 8.7-web-2 / PR3b — cold-resume: re-attach to a still-generating run
// after a page reload. `resumeFromFrameId` makes runMoe SKIP the POST and
// open /resume directly from the seam cursor.
describe("runMoe — cold-resume (reload re-attach)", () => {
  it("opens /resume directly with Last-Event-ID = resumeFromFrameId (no POST) and streams to completion", async () => {
    const calls = mockFetchSequence([
      () =>
        sseResp([
          { id: 8, data: { type: "text", content: "resumed tail" } },
          { id: 9, data: { type: "run:completed", runId: "run-1", stopReason: "end_turn" } },
        ]),
    ]);

    const onText = vi.fn();
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-1",
      resumeFromFrameId: 7,
      apiBase: BASE,
      onText,
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(calls).toHaveLength(1); // NO POST — straight to /resume
    expect(calls[0].method ?? "GET").toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/workspaces/ws-1/moe/run/run-1/resume`);
    expect(calls[0].headers["Last-Event-ID"]).toBe("7");
    expect(onText).toHaveBeenCalledWith("resumed tail");
  });

  it("omits Last-Event-ID when resuming from frame 0 (round-1 reload, replay from start)", async () => {
    const calls = mockFetchSequence([
      () =>
        sseResp([
          { id: 1, data: { type: "run:completed", runId: "run-2", stopReason: "end_turn" } },
        ]),
    ]);
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-2",
      resumeFromFrameId: 0,
      apiBase: BASE,
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/workspaces/ws-1/moe/run/run-2/resume`);
    expect(calls[0].headers["Last-Event-ID"]).toBeUndefined();
  });

  it("surfaces onInterrupted (and never onReconnecting) when the flag is off (503), with no POST", async () => {
    const calls = mockFetchSequence([() => sseResp([], 503)]);
    const onInterrupted = vi.fn();
    const onReconnecting = vi.fn();
    const onText = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-1",
      resumeFromFrameId: 7,
      apiBase: BASE,
      onInterrupted,
      onReconnecting,
      onText,
    });

    await vi.waitFor(() => expect(onInterrupted).toHaveBeenCalledTimes(1));
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/resume");
    // 503 (flag off) ⇒ stream never opened ⇒ no "Reconnecting" announce, no text.
    expect(onReconnecting).not.toHaveBeenCalled();
    expect(onText).not.toHaveBeenCalled();
  });
});

// Issue #11 (point 2) — a cold-resume seeded from fromFrameId=0 (no persisted
// round yet) starts ctx.lastEventId at 0, same as a genuinely fresh POST send.
// But unlike a fresh send (whose first frame is reliably id=1 — sse-writer.ts's
// per-run eventSeq always starts at 0), a resume from an unknown baseline has
// no such guarantee: the run may already have emitted frames server-side that
// never reached this client. ctx.isResume extends the gap-check guard to this
// first frame instead of silently exempting it.
describe("runMoe — cold-resume gap detection at a zero baseline (Issue #11 point 2)", () => {
  it("detects a gap when the first frame of a fromFrameId=0 resume is NOT id=1", async () => {
    mockFetchSequence([
      () =>
        // Frames 1-4 already happened server-side (this resume never learned
        // about them — no persisted seam existed yet when it connected) and
        // were evicted before this reconnect; the first delivered frame is id=5.
        sseResp([
          { id: 5, data: { type: "text", content: "partial" } },
          { id: 6, data: { type: "run:completed", runId: "run-3" } },
        ]),
    ]);

    const onStreamGap = vi.fn();
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-3",
      resumeFromFrameId: 0,
      apiBase: BASE,
      onStreamGap,
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(onStreamGap).toHaveBeenCalledTimes(1);
    expect(onStreamGap).toHaveBeenCalledWith({ fromId: 0, toId: 5 });
  });

  it("does NOT false-positive when the first frame of a fromFrameId=0 resume is id=1", async () => {
    mockFetchSequence([
      () =>
        sseResp([
          { id: 1, data: { type: "text", content: "first ever frame" } },
          { id: 2, data: { type: "run:completed", runId: "run-4" } },
        ]),
    ]);

    const onStreamGap = vi.fn();
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-4",
      resumeFromFrameId: 0,
      apiBase: BASE,
      onStreamGap,
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(onStreamGap).not.toHaveBeenCalled();
  });
});

// Issue #11 (cause 2) — a zero-frame resume give-up carries no id to compare
// against (structurally different from a detected gap): the client cannot
// tell "already finished" from "unrecoverable loss". This must route to the
// dedicated onResumeUncertain handler (no resend framing) rather than the
// generic onInterrupted — but only for THIS specific give-up reason; a hard
// failure (503 / network) still routes to onInterrupted even when
// onResumeUncertain is wired.
describe("runMoe — onResumeUncertain routing (Issue #11 cause 2)", () => {
  it("routes a zero-frame cold-resume give-up to onResumeUncertain, not onInterrupted", async () => {
    mockFetchSequence([() => sseResp([])]); // 200 but nothing buffered after the cursor

    const onInterrupted = vi.fn();
    const onResumeUncertain = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-5",
      resumeFromFrameId: 3,
      apiBase: BASE,
      onInterrupted,
      onResumeUncertain,
    });

    await vi.waitFor(() => expect(onResumeUncertain).toHaveBeenCalledTimes(1));
    expect(onInterrupted).not.toHaveBeenCalled();
  });

  it("routes a zero-frame give-up on the LIVE (post-drop) reconnect to onResumeUncertain too", async () => {
    mockFetchSequence([
      () =>
        sseResp([
          { id: 1, data: { type: "run:started", runId: "run-6" } },
          { id: 2, data: { type: "text_delta", content: "x" } },
        ]),
      () => sseResp([]), // reconnect succeeds, delivers nothing, gives up
    ]);

    const onInterrupted = vi.fn();
    const onResumeUncertain = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onInterrupted,
      onResumeUncertain,
    });

    await vi.waitFor(() => expect(onResumeUncertain).toHaveBeenCalledTimes(1));
    expect(onInterrupted).not.toHaveBeenCalled();
  });

  it("falls back to onInterrupted when onResumeUncertain is unwired (no-regression)", async () => {
    mockFetchSequence([() => sseResp([])]);

    const onInterrupted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-7",
      resumeFromFrameId: 3,
      apiBase: BASE,
      onInterrupted,
    });

    await vi.waitFor(() => expect(onInterrupted).toHaveBeenCalledTimes(1));
  });

  it("still routes a hard failure (503, resume disabled) to onInterrupted, even with onResumeUncertain wired", async () => {
    mockFetchSequence([() => sseResp([{ data: { error: "resume_unavailable" } }], 503)]);

    const onInterrupted = vi.fn();
    const onResumeUncertain = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-8",
      resumeFromFrameId: 3,
      apiBase: BASE,
      onInterrupted,
      onResumeUncertain,
    });

    await vi.waitFor(() => expect(onInterrupted).toHaveBeenCalledTimes(1));
    expect(onResumeUncertain).not.toHaveBeenCalled();
  });
});

// Wave 1.2 R — "zero new frames" is not proof the run is over: a stream the server
// could not keep following ends exactly like a caught-up one. Before giving up,
// runMoe asks the run (GET /workspaces/:id/moe/runs/:runId, the thread endpoint).
describe("runMoe — a zero-frame resume asks the run before giving up", () => {
  /** Route by URL: resume GETs consume `resume` in order (last repeats); status GETs answer from `status`. */
  function mockRoutes(resume: Array<() => Response>, status: Array<() => Response>) {
    const calls: CapturedCall[] = [];
    let r = 0;
    let st = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((url: unknown, init?: unknown) => {
      const ri = init as { method?: string; headers?: Record<string, string> } | undefined;
      const call: CapturedCall = {
        url: String(url),
        method: ri?.method,
        headers: (ri?.headers as Record<string, string>) ?? {},
      };
      calls.push(call);
      if (call.url.includes("/moe/runs/")) {
        const responder = status[Math.min(st, status.length - 1)];
        st += 1;
        return Promise.resolve(responder());
      }
      const responder = resume[Math.min(r, resume.length - 1)];
      r += 1;
      return Promise.resolve(responder());
    });
    return calls;
  }
  const runStatus = (status: string) => () =>
    new Response(JSON.stringify({ run: { id: "run-9", status }, messages: [] }), { status: 200 });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("still running: keeps re-attaching from the same cursor and streams to the end; nothing is flagged", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const calls = mockRoutes(
      [
        () => sseResp([]), // the tail broke on the server: nothing new
        () =>
          sseResp([
            { id: 4, data: { type: "text", content: "the rest" } },
            { id: 5, data: { type: "run:completed", runId: "run-9" } },
          ]),
      ],
      [runStatus("running")]
    );
    const onText = vi.fn();
    const onRunCompleted = vi.fn();
    const onResumeUncertain = vi.fn();
    const onInterrupted = vi.fn();
    const onRunEnded = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-9",
      resumeFromFrameId: 3,
      apiBase: BASE,
      onText,
      onRunCompleted,
      onResumeUncertain,
      onInterrupted,
      onRunEnded,
    });

    await vi.advanceTimersByTimeAsync(2_000); // the first re-attach backoff (1.5 s)
    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/workspaces/ws-1/moe/run/run-9/resume`,
      `${BASE}/workspaces/ws-1/moe/runs/run-9`,
      `${BASE}/workspaces/ws-1/moe/run/run-9/resume`,
    ]);
    expect(calls[1].headers.Authorization).toBe("Bearer tok");
    expect(calls[1].headers["Last-Event-ID"]).toBeUndefined();
    expect(calls[2].headers["Last-Event-ID"]).toBe("3"); // same cursor: nothing re-sent
    expect(onText).toHaveBeenCalledWith("the rest");
    expect(onResumeUncertain).not.toHaveBeenCalled();
    expect(onInterrupted).not.toHaveBeenCalled();
    expect(onRunEnded).not.toHaveBeenCalled();
  });

  it("ended on the server: onRunEnded (the saved thread is the answer), not the uncertain give-up", async () => {
    const calls = mockRoutes([() => sseResp([])], [runStatus("completed")]);
    const onResumeUncertain = vi.fn();
    const onInterrupted = vi.fn();
    const onRunEnded = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-9",
      resumeFromFrameId: 3,
      apiBase: BASE,
      onResumeUncertain,
      onInterrupted,
      onRunEnded,
    });

    await vi.waitFor(() => expect(onRunEnded).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toHaveLength(2); // one resume, one status ask, no loop
    expect(onResumeUncertain).not.toHaveBeenCalled();
    expect(onInterrupted).not.toHaveBeenCalled();
  });

  it("an errored run counts as ended too, on the live (post-drop) reconnect", async () => {
    const calls = mockRoutes(
      [
        () =>
          sseResp([
            { id: 1, data: { type: "run:started", runId: "run-9" } },
            { id: 2, data: { type: "text_delta", content: "x" } },
          ]),
        () => sseResp([]),
      ],
      [runStatus("errored")]
    );
    const onRunEnded = vi.fn();
    const onResumeUncertain = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onRunEnded,
      onResumeUncertain,
    });
    await vi.waitFor(() => expect(onRunEnded).toHaveBeenCalledTimes(1));
    expect(calls[0].method).toBe("POST");
    expect(onResumeUncertain).not.toHaveBeenCalled();
  });

  it("falls back to onResumeUncertain when onRunEnded is unwired (never a resend)", async () => {
    mockRoutes([() => sseResp([])], [runStatus("completed")]);
    const onResumeUncertain = vi.fn();
    const onInterrupted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-9",
      resumeFromFrameId: 3,
      apiBase: BASE,
      onResumeUncertain,
      onInterrupted,
    });
    await vi.waitFor(() => expect(onResumeUncertain).toHaveBeenCalledTimes(1));
    expect(onInterrupted).not.toHaveBeenCalled();
  });

  it("the run can't be asked (5xx): today's uncertain give-up", async () => {
    mockRoutes([() => sseResp([])], [() => new Response("boom", { status: 500 })]);
    const onResumeUncertain = vi.fn();
    const onRunEnded = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-9",
      resumeFromFrameId: 3,
      apiBase: BASE,
      onResumeUncertain,
      onRunEnded,
    });
    await vi.waitFor(() => expect(onResumeUncertain).toHaveBeenCalledTimes(1));
    expect(onRunEnded).not.toHaveBeenCalled();
  });

  it("a row still 'running' after an hour is stale: it stops re-attaching and gives up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const calls = mockRoutes([() => sseResp([])], [runStatus("running")]);
    const onResumeUncertain = vi.fn();
    const onRunEnded = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "",
      sessionId: "run-9",
      resumeFromFrameId: 3,
      apiBase: BASE,
      onResumeUncertain,
      onRunEnded,
    });

    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(onResumeUncertain).not.toHaveBeenCalled(); // still following at 30 min
    const midway = calls.length;
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(onResumeUncertain).toHaveBeenCalledTimes(1);
    expect(onRunEnded).not.toHaveBeenCalled();
    // Backoff capped at 15 s: about four re-attaches (two calls each) a minute, not a storm.
    expect(calls.length - midway).toBeLessThan(31 * 4 * 2 + 4);
  });
});

describe("runMoe — a resume follows only its own turn (defect B, 4 Nov 2026)", () => {
  it("drops another turn's replayed frames: no old answer, no early stop, the real turn completes", async () => {
    const calls = mockFetchSequence([
      // Turn 2's POST drops after its frame 3.
      () =>
        sseResp([
          { id: 1, data: { type: "run:started", runId: "run-1", roundId: "r2" } },
          { id: 2, data: { type: "text_delta", content: "Two", roundId: "r2" } },
          { id: 3, data: { type: "text_delta", content: " so far", roundId: "r2" } },
        ]),
      // A mixed replay (the old chat-wide buffer): turn 1's higher ids first, then turn 2's 4..5.
      () =>
        sseResp([
          { id: 39, data: { type: "text", content: "ANSWER ONE", roundId: "r1" } },
          {
            id: 40,
            data: {
              type: "run:completed",
              runId: "run-1",
              assistantMessageId: "msg-1",
              roundId: "r1",
            },
          },
          { id: 4, data: { type: "text", content: "Answer two", roundId: "r2" } },
          {
            id: 5,
            data: {
              type: "run:completed",
              runId: "run-1",
              assistantMessageId: "msg-2",
              roundId: "r2",
            },
          },
        ]),
    ]);

    const onText = vi.fn();
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onText,
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(onRunCompleted.mock.calls[0]![0]).toMatchObject({ assistantMessageId: "msg-2" });
    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith("Answer two");
    expect(onText).not.toHaveBeenCalledWith("ANSWER ONE");
    // The resume names the turn it follows, after that turn's frame 3.
    expect(calls[1].url).toBe(`${BASE}/workspaces/ws-1/moe/run/run-1/resume?roundId=r2`);
    expect(calls[1].headers["Last-Event-ID"]).toBe("3");
  });

  it("a normal resume within one turn still streams to the end", async () => {
    mockFetchSequence([
      () =>
        sseResp([
          { id: 1, data: { type: "run:started", runId: "run-1", roundId: "r1" } },
          { id: 2, data: { type: "text_delta", content: "Hel", roundId: "r1" } },
        ]),
      () =>
        sseResp([
          { id: 3, data: { type: "text", content: "Hello world", roundId: "r1" } },
          { id: 4, data: { type: "run:completed", runId: "run-1", roundId: "r1" } },
        ]),
    ]);

    const onText = vi.fn();
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: BASE,
      onText,
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(onText).toHaveBeenCalledWith("Hello world");
  });
});
