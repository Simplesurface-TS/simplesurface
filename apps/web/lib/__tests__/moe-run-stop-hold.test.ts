/**
 * Launch B-2 and A-1 (22 Oct 2026).
 *
 * - A Stop pressed after the run request went out but before the server named the run used to close the request at
 *   once: the run went on (and billed through the grace window) with no id to cancel it by. Now the request is held
 *   until run:started names the run, that run is cancelled, and only then is the request closed. The chat hears
 *   nothing more from it.
 * - A turn refused with 409 run_running (the chat's previous run not closed yet: a queued message or a send right
 *   after Stop) is sent again a few times before the chat shows the line.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const tokenMock = vi.hoisted(() => vi.fn<() => Promise<string | null>>());
vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return { ...actual, getActiveClerkToken: tokenMock };
});

import { runMoe } from "../moe-run";

afterEach(() => {
  vi.restoreAllMocks();
  tokenMock.mockReset();
});

const enc = new TextEncoder();
const frame = (id: number, data: Record<string, unknown>) =>
  enc.encode(`id: ${id}\ndata: ${JSON.stringify(data)}\n\n`);

/** A run stream the test writes frames into; it errors with AbortError when the request is aborted. */
function liveStream(signal: AbortSignal | null | undefined) {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => (ctl = c) });
  signal?.addEventListener("abort", () => ctl.error(new DOMException("aborted", "AbortError")));
  return { body, push: (b: Uint8Array) => ctl.enqueue(b), close: () => ctl.close() };
}

describe("runMoe — Stop before the run id arrives", () => {
  it("holds the request, cancels the run once run:started names it, then closes, with the chat told nothing", async () => {
    tokenMock.mockResolvedValue("tok");
    let stream!: ReturnType<typeof liveStream>;
    let runSignal: AbortSignal | null | undefined;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).endsWith("/cancel")) return new Response(null, { status: 202 });
      runSignal = init?.signal;
      stream = liveStream(init?.signal);
      return new Response(stream.body, { status: 200 });
    });
    const onRunStarted = vi.fn();
    const onText = vi.fn();
    const onError = vi.fn();
    const onNotStarted = vi.fn();

    const stop = runMoe({
      workspaceId: "ws-1",
      prompt: "Size it",
      apiBase: "http://api.test",
      onRunStarted,
      onText,
      onError,
      onNotStarted,
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    stop();
    // Not closed yet: the run has no id to cancel it by.
    expect(runSignal?.aborted).toBe(false);

    stream.push(frame(1, { type: "run:started", runId: "r9", at: "2026-10-22T10:00:00Z" }));
    await vi.waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        "http://api.test/workspaces/ws-1/moe/run/r9/cancel",
        expect.objectContaining({ method: "POST" })
      )
    );
    await vi.waitFor(() => expect(runSignal?.aborted).toBe(true));
    expect(onRunStarted).not.toHaveBeenCalled();
    expect(onText).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onNotStarted).not.toHaveBeenCalled();
  });

  it("a Stop once the run id is known closes the request at once (the chat posts that cancel itself)", async () => {
    tokenMock.mockResolvedValue("tok");
    let stream!: ReturnType<typeof liveStream>;
    let runSignal: AbortSignal | null | undefined;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      runSignal = init?.signal;
      stream = liveStream(init?.signal);
      return new Response(stream.body, { status: 200 });
    });
    const onRunStarted = vi.fn();
    const stop = runMoe({
      workspaceId: "ws-1",
      prompt: "Size it",
      apiBase: "http://api.test",
      onRunStarted,
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    stream.push(frame(1, { type: "run:started", runId: "r9", at: "2026-10-22T10:00:00Z" }));
    await vi.waitFor(() => expect(onRunStarted).toHaveBeenCalledWith("r9"));
    stop();
    expect(runSignal?.aborted).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("runMoe — the chat's previous run not closed yet (409 run_running)", () => {
  const refused = () =>
    new Response(
      JSON.stringify({ error: "run_running", message: "Moe is still answering in this chat." }),
      { status: 409, headers: { "Content-Type": "application/json" } }
    );

  it("sends the turn again and runs it once the row is closed", async () => {
    tokenMock.mockResolvedValue("tok");
    let calls = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      calls += 1;
      if (calls < 3) return refused();
      const body = new ReadableStream<Uint8Array>({
        start: (c) => {
          c.enqueue(frame(1, { type: "run:started", runId: "r1", at: "2026-10-22T10:00:00Z" }));
          c.enqueue(
            frame(2, { type: "run:completed", runId: "r1", sources: [], fallback_used: false })
          );
          c.close();
        },
      });
      return new Response(body, { status: 200 });
    });
    const onRunStarted = vi.fn();
    const onError = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      prompt: "And in 2025?",
      sessionId: "r1",
      apiBase: "http://api.test",
      onRunStarted,
      onError,
    });
    await vi.waitFor(() => expect(onRunStarted).toHaveBeenCalledWith("r1"), { timeout: 3000 });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(onError).not.toHaveBeenCalled();
  });

  it("shows the line when the chat is still answering after the retries", async () => {
    tokenMock.mockResolvedValue("tok");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => refused());
    const onError = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      prompt: "And in 2025?",
      sessionId: "r1",
      apiBase: "http://api.test",
      onError,
    });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("run_running"), {
      timeout: 5000,
    });
    // The first send and four more.
    expect(fetchSpy).toHaveBeenCalledTimes(5);
  });
});
