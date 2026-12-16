/**
 * Inc 8.7-web-2 (D) — reload canvas reconcile unit tests.
 *
 * Covers the eligibility gate (which runs trigger a drain) and the
 * replay path (drained artifacts → live canvas handlers, best-effort,
 * inert when the drain returns null).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

// The canvas store + drain client are mocked so the reconcile logic is
// exercised in isolation. Vitest matches these by resolved module id, so
// they intercept reload-reconcile's relative `./canvas-store` /
// `./sessions-api` imports too. Mock fns go through vi.hoisted so the
// hoisted vi.mock factories can close over them safely.
const { getState, subscribe, fetchCanvasArtifacts } = vi.hoisted(() => ({
  getState: vi.fn(),
  subscribe: vi.fn(() => () => {}),
  fetchCanvasArtifacts: vi.fn(),
}));
vi.mock("@/lib/canvas-store", () => ({
  useCanvasStore: { getState, subscribe },
}));
vi.mock("@/lib/sessions-api", () => ({ fetchCanvasArtifacts }));

import {
  claimReconcile,
  isReconcileEligible,
  reconcileRunCanvasArtifacts,
  RECONCILE_WINDOW_MS,
  resetReconcileClaimsForTests,
} from "@/lib/reload-reconcile";

afterEach(() => {
  vi.clearAllMocks();
  resetReconcileClaimsForTests();
});

describe("claimReconcile (collab S1: once per ended run per tab)", () => {
  const NOW = Date.parse("2026-11-03T10:00:00.000Z");
  const ended = { status: "completed", ended_at: new Date(NOW - 60_000).toISOString() };

  it("an ended run drains the first time it is read as ended, and never again", () => {
    expect(claimReconcile("r1", ended, NOW)).toBe(true);
    expect(claimReconcile("r1", ended, NOW)).toBe(false);
    expect(claimReconcile("r1", ended, NOW + 1_000)).toBe(false);
    // Another run is its own.
    expect(claimReconcile("r2", ended, NOW)).toBe(true);
  });

  it("a running run drains on every read; once it has ended, one more drain and then none", () => {
    const running = { status: "running", ended_at: null };
    expect(claimReconcile("r1", running, NOW)).toBe(true);
    expect(claimReconcile("r1", running, NOW)).toBe(true);
    expect(claimReconcile("r1", ended, NOW)).toBe(true);
    expect(claimReconcile("r1", ended, NOW)).toBe(false);
  });

  it("an old run is never eligible, and claims nothing", () => {
    const old = {
      status: "completed",
      ended_at: new Date(NOW - RECONCILE_WINDOW_MS - 1).toISOString(),
    };
    expect(claimReconcile("r1", old, NOW)).toBe(false);
    expect(claimReconcile("r1", ended, NOW)).toBe(true);
  });
});

describe("isReconcileEligible", () => {
  const NOW = 1_000_000_000_000;

  it("is eligible while the run is still generating", () => {
    expect(isReconcileEligible({ status: "running", ended_at: null }, NOW)).toBe(true);
  });

  it("is eligible for a terminal run that ended within the window", () => {
    const endedAt = new Date(NOW - RECONCILE_WINDOW_MS + 60_000).toISOString();
    expect(isReconcileEligible({ status: "completed", ended_at: endedAt }, NOW)).toBe(true);
  });

  it("is NOT eligible for a terminal run that ended outside the window", () => {
    const endedAt = new Date(NOW - RECONCILE_WINDOW_MS - 60_000).toISOString();
    expect(isReconcileEligible({ status: "completed", ended_at: endedAt }, NOW)).toBe(false);
    // No drain GET on every historical session open.
  });

  it("is NOT eligible for a terminal run with no ended_at", () => {
    expect(isReconcileEligible({ status: "errored", ended_at: null }, NOW)).toBe(false);
  });

  it("stays eligible for a just-ended run when the client clock lags the server (future-dated ended_at within the window)", () => {
    // ended_at is server-stamped; a client clock behind the server makes a
    // genuinely-recent run look future-dated. The symmetric window keeps it
    // eligible (a one-sided now-ended<=WINDOW with a now>=ended guard would
    // wrongly drop it).
    const endedAt = new Date(NOW + 60_000).toISOString();
    expect(isReconcileEligible({ status: "completed", ended_at: endedAt }, NOW)).toBe(true);
  });

  it("is NOT eligible for a far-future ended_at (skew beyond the window)", () => {
    const endedAt = new Date(NOW + RECONCILE_WINDOW_MS + 60_000).toISOString();
    expect(isReconcileEligible({ status: "completed", ended_at: endedAt }, NOW)).toBe(false);
  });
});

describe("reconcileRunCanvasArtifacts", () => {
  it("replays drained spawns through the live handler", async () => {
    getState.mockReturnValue({ fetchStatus: "ok", workspaceId: "ws1" });
    const spawn = { blockId: "b1", blockType: "text", content: {}, geometry: {}, createdAt: "x" };
    fetchCanvasArtifacts.mockResolvedValue({ spawns: [spawn] });

    const onCanvasBlockSpawned = vi.fn();
    await reconcileRunCanvasArtifacts("ws1", "run1", { onCanvasBlockSpawned });

    expect(fetchCanvasArtifacts).toHaveBeenCalledWith("ws1", "run1");
    expect(onCanvasBlockSpawned).toHaveBeenCalledTimes(1);
    expect(onCanvasBlockSpawned).toHaveBeenCalledWith(spawn);
  });

  it("is a no-op when the drain returns null (flag off / 404 / network)", async () => {
    getState.mockReturnValue({ fetchStatus: "ok", workspaceId: "ws1" });
    fetchCanvasArtifacts.mockResolvedValue(null);

    const onCanvasBlockSpawned = vi.fn();
    await reconcileRunCanvasArtifacts("ws1", "run1", { onCanvasBlockSpawned });

    expect(onCanvasBlockSpawned).not.toHaveBeenCalled();
  });

  it("skips replay when the workspace switched while awaiting canvas-ready", async () => {
    // Ready-check passes for ws1, but by the post-drain guard the canvas
    // store has moved to ws2 — don't paint ws1's artifacts onto ws2.
    getState
      .mockReturnValueOnce({ fetchStatus: "ok", workspaceId: "ws1" }) // whenCanvasReady ready()
      .mockReturnValue({ fetchStatus: "ok", workspaceId: "ws2" }); // post-await guard
    fetchCanvasArtifacts.mockResolvedValue({ spawns: [{ blockId: "b1" }] });

    const onCanvasBlockSpawned = vi.fn();
    await reconcileRunCanvasArtifacts("ws1", "run1", { onCanvasBlockSpawned });

    expect(fetchCanvasArtifacts).not.toHaveBeenCalled();
    expect(onCanvasBlockSpawned).not.toHaveBeenCalled();
  });

  it("continues past a handler that throws (best-effort per item)", async () => {
    getState.mockReturnValue({ fetchStatus: "ok", workspaceId: "ws1" });
    fetchCanvasArtifacts.mockResolvedValue({
      spawns: [{ blockId: "b1" }, { blockId: "b2" }],
    });
    const onCanvasBlockSpawned = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("boom");
      })
      .mockImplementation(() => {});

    await reconcileRunCanvasArtifacts("ws1", "run1", { onCanvasBlockSpawned });

    expect(onCanvasBlockSpawned).toHaveBeenCalledTimes(2);
  });
});
