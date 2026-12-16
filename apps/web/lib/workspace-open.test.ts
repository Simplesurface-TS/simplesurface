// @vitest-environment jsdom

/**
 * Lost-send fix (walk bug 3): opening a workspace retries a passing failure, and a failure that sticks never
 * drops a Home question or leaves its launch intent behind to fire later.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchImpl = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ apiFetch: (path: string) => apiFetchImpl(path) }));

import {
  WORKSPACE_OPEN_COPY,
  fetchWorkspaceForOpen,
  isPassingOpenError,
  recoverFromOpenFailure,
} from "./workspace-open";
import {
  clearHomeDraftIfSent,
  consumeHomeNotice,
  readHomeDraft,
  writeHomeDraft,
} from "./home/home-draft";
import { peekWorkspaceLaunchIntent, writeWorkspaceLaunchIntent } from "./workspace-launch-intent";

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

beforeEach(() => {
  apiFetchImpl.mockReset();
  sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("isPassingOpenError", () => {
  it("counts no answer, a session not ready, a timeout, rate limits and server failures as passing", () => {
    expect(isPassingOpenError(new TypeError("Failed to fetch"))).toBe(true);
    for (const status of [401, 408, 429, 500, 502, 503]) {
      expect(isPassingOpenError(httpError(status))).toBe(true);
    }
  });
  it("does not retry a workspace that isn't there or isn't the analyst's", () => {
    expect(isPassingOpenError(httpError(404))).toBe(false);
    expect(isPassingOpenError(httpError(403))).toBe(false);
  });
});

describe("fetchWorkspaceForOpen", () => {
  it("tries again after a passing failure and returns the workspace", async () => {
    apiFetchImpl
      .mockRejectedValueOnce(httpError(401))
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValueOnce({ id: "w1", name: "Coffee" });
    await expect(fetchWorkspaceForOpen("w1", [0, 0, 0])).resolves.toEqual({
      id: "w1",
      name: "Coffee",
    });
    expect(apiFetchImpl).toHaveBeenCalledTimes(3);
    expect(apiFetchImpl).toHaveBeenCalledWith("/workspaces/w1");
  });

  it("gives up after the last wait", async () => {
    apiFetchImpl.mockRejectedValue(httpError(500));
    await expect(fetchWorkspaceForOpen("w1", [0, 0])).rejects.toMatchObject({ status: 500 });
    expect(apiFetchImpl).toHaveBeenCalledTimes(3);
  });

  it("waits as long as a 429 asks (up to 30 s), not the planned beat (collaboration S2)", async () => {
    vi.useFakeTimers();
    apiFetchImpl
      .mockRejectedValueOnce(Object.assign(httpError(429), { retryAfterMs: 12_000 }))
      .mockRejectedValueOnce(Object.assign(httpError(429), { retryAfterMs: 90_000 }))
      .mockResolvedValueOnce({ id: "w1", name: "Coffee" });
    const done = fetchWorkspaceForOpen("w1", [800, 2000, 4000]);
    await vi.advanceTimersByTimeAsync(11_999);
    expect(apiFetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(apiFetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(apiFetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(done).resolves.toEqual({ id: "w1", name: "Coffee" });
    expect(apiFetchImpl).toHaveBeenCalledTimes(3);
  });

  it("does not retry a 404", async () => {
    apiFetchImpl.mockRejectedValue(httpError(404));
    await expect(fetchWorkspaceForOpen("w1", [0, 0])).rejects.toMatchObject({ status: 404 });
    expect(apiFetchImpl).toHaveBeenCalledTimes(1);
  });

  it("stops when the page has moved on", async () => {
    apiFetchImpl.mockRejectedValue(httpError(500));
    let cancelled = false;
    const done = fetchWorkspaceForOpen("w1", [0, 0, 0], () => cancelled);
    cancelled = true;
    await expect(done).rejects.toMatchObject({ status: 500 });
    expect(apiFetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("recoverFromOpenFailure", () => {
  it("a Home question goes back in the box, its intent is gone and Home gets a plain line", () => {
    writeWorkspaceLaunchIntent("w1", { kind: "moe-auto-run", prompt: "What is 2 + 2?" });
    expect(recoverFromOpenFailure("w1", httpError(500))).toEqual({ action: "home" });
    expect(peekWorkspaceLaunchIntent("w1")).toBeNull();
    expect(readHomeDraft()).toBe("What is 2 + 2?");
    expect(consumeHomeNotice()).toBe(WORKSPACE_OPEN_COPY.questionBack);
    // The line shows once.
    expect(consumeHomeNotice()).toBeNull();
  });

  it("keeps the draft Home already holds (the analyst's own text, untrimmed)", () => {
    writeHomeDraft("What is 2 + 2?\n");
    writeWorkspaceLaunchIntent("w1", { kind: "moe-auto-run", prompt: "What is 2 + 2?" });
    recoverFromOpenFailure("w1", httpError(404));
    expect(readHomeDraft()).toBe("What is 2 + 2?\n");
  });

  it("an ordinary visit to a workspace that won't load stays, with nothing written for Home", () => {
    expect(recoverFromOpenFailure("w1", httpError(503))).toEqual({ action: "stay" });
    expect(consumeHomeNotice()).toBeNull();
  });

  it("a workspace that isn't there goes Home with a line", () => {
    expect(recoverFromOpenFailure("w1", httpError(404))).toEqual({ action: "home" });
    expect(consumeHomeNotice()).toBe(WORKSPACE_OPEN_COPY.notAvailable);
  });

  it("a new blank workspace that won't open goes Home with a line, its intent consumed", () => {
    writeWorkspaceLaunchIntent("w1", { kind: "new-workspace" });
    expect(recoverFromOpenFailure("w1", httpError(500))).toEqual({ action: "home" });
    expect(peekWorkspaceLaunchIntent("w1")).toBeNull();
    expect(consumeHomeNotice()).toBe(WORKSPACE_OPEN_COPY.newFailed);
  });
});

describe("clearHomeDraftIfSent", () => {
  it("clears the draft the workspace took", () => {
    writeHomeDraft("  Coffee prices ");
    clearHomeDraftIfSent("Coffee prices");
    expect(readHomeDraft()).toBe("");
  });
  it("keeps a different draft typed since", () => {
    writeHomeDraft("Something new");
    clearHomeDraftIfSent("Coffee prices");
    expect(readHomeDraft()).toBe("Something new");
  });
});
