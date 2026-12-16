// @vitest-environment jsdom
/**
 * Collaboration S2: the API's limiter refusal sets the one busy state (and nothing else does), the shell shows one
 * line for it, and the canvas save waits and saves once more before it says the save failed.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COLLAB_LINES_DEFAULT } from "@simplesurface/shared";
import { apiFetch, registerClerkTokenGetter } from "../api";
import { useBusyStore } from "../busy-store";
import { useCanvasStore } from "../canvas-store";
import { BusyLine } from "@/components/shell/busy-line";

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers(headers),
  json: async () => body,
});
const LIMITED = {
  error: "rate_limited",
  line: "busy",
  retryAfterSec: 12,
  statusCode: 429,
  message: "Rate limit exceeded, retry in 12 seconds",
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-03T10:00:00Z"));
  useBusyStore.setState({ until: null });
  // Signed in: the canvas save's own apiFetch gets a token without waiting for Clerk.
  registerClerkTokenGetter(async () => "t");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("apiFetch and the busy state", () => {
  it("a limiter refusal sets it to the server's wait; the error still carries status and wait", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply(429, LIMITED, { "Retry-After": "12" }))
    );
    await expect(apiFetch("/workspaces/w1/people", { token: "t" })).rejects.toMatchObject({
      status: 429,
      retryAfterMs: 12_000,
      message: "rate_limited",
    });
    expect(useBusyStore.getState().until).toBe(Date.now() + 12_000);
  });

  it("a daily cap or a run limit does not (its wait is not the shell's)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        reply(
          429,
          { error: "daily_token_cap_exceeded", retryAfterSec: 40_000 },
          { "Retry-After": "40000" }
        )
      )
    );
    await expect(apiFetch("/x", { token: "t" })).rejects.toMatchObject({ status: 429 });
    expect(useBusyStore.getState().until).toBeNull();
  });
});

describe("the busy line", () => {
  it("shows the line with the seconds left, counts down, and goes when the wait ends", async () => {
    render(<BusyLine />);
    expect(screen.queryByTestId("busy-line")).toBeNull();
    act(() => useBusyStore.getState().markBusy(3_000));
    expect(screen.getByTestId("busy-line").textContent).toBe(
      COLLAB_LINES_DEFAULT.busy.replace("{{count}}", "3")
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.getByTestId("busy-line").textContent).toContain("2 s");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.queryByTestId("busy-line")).toBeNull();
    expect(useBusyStore.getState().until).toBeNull();
  });

  it("uses none of the words the product never says", () => {
    expect(COLLAB_LINES_DEFAULT.busy).not.toMatch(
      /verified|hallucination|defensible|AI-powered|credits|reviewer|drafts|report/i
    );
  });
});

describe("the canvas save", () => {
  it("waits out a refusal and saves once more before saying it failed", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reply(429, LIMITED, { "Retry-After": "2" }))
      .mockResolvedValueOnce(reply(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    useCanvasStore.setState({
      workspaceId: "w1",
      version: 3,
      isDirty: true,
      isSaving: false,
      saveError: null,
    });
    const done = useCanvasStore.getState().saveCanvas();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useCanvasStore.getState().saveError).toBeNull();
    await vi.advanceTimersByTimeAsync(2_000);
    await done;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(useCanvasStore.getState()).toMatchObject({
      saveError: null,
      isSaving: false,
      version: 4,
    });
  });

  it("refused twice: says the save failed (once more, not forever)", async () => {
    const fetchMock = vi.fn(async () => reply(429, LIMITED, { "Retry-After": "2" }));
    vi.stubGlobal("fetch", fetchMock);
    useCanvasStore.setState({
      workspaceId: "w1",
      version: 3,
      isDirty: true,
      isSaving: false,
      saveError: null,
    });
    const done = useCanvasStore.getState().saveCanvas();
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(useCanvasStore.getState().saveError).toBeTruthy();
  });
});
