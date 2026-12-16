/**
 * Sprint 27.2.3 — unit tests for the workspace-keyed debounced
 * summarize trigger.
 *
 * Coverage matrix (matches sprint prompt §4):
 *
 *   1. Single edit fires summarize after DEBOUNCE_MS.
 *   2. Two edits within DEBOUNCE_MS coalesce to one summarize batch.
 *   3. Different workspaces don't block each other (parallel timers).
 *   4. Daily-budget exceeded → first call goes through, subsequent
 *      blocks are skipped without an Anthropic call.
 *   5. Block with fresh existing summary (matching SUMMARIZE_MODEL +
 *      SUMMARIZE_PROMPT_VERSION) is filtered out before the
 *      summarizeBlock call.
 *   6. Block with stale summary (different model) IS re-summarized.
 *   7. `onSummariesReady` fires for `kind: "summary"` results only.
 *   8. `kind: "failed"` results don't call `onSummariesReady`.
 *   9. `kind: "skipped"` results (e.g. block under threshold) don't
 *      call `onSummariesReady`.
 *  10. `_resetSummarizeState` clears pending tasks + the daily-spend
 *      ledger (so other tests don't see leaked state).
 *
 * Mocking strategy: we `vi.mock` the pure `summarizeBlock` fn so
 * tests don't need an Anthropic client. Fake timers are used to
 * collapse the 5-second debounce. The trigger module's internals
 * are exercised via the public API (`scheduleSummarizationForCanvas`)
 * plus the underscore-prefixed test escape hatches.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BlockSummary, CanvasBlock } from "@simplesurface/shared";

// Hoisted mock for `summarizeBlock`. The vi.mock factory below runs
// before module-init, so we need the mock fn to exist by the time the
// trigger module's `import { summarizeBlock } from "./index.js"`
// resolves. `vi.hoisted` lifts the declaration above the imports.
const summarizeBlockMock = vi.hoisted(() => vi.fn());

vi.mock("../index.js", async () => {
  const actual = await vi.importActual<typeof import("../index.js")>("../index.js");
  return {
    ...actual,
    summarizeBlock: summarizeBlockMock,
  };
});

import { SUMMARIZE_MODEL, SUMMARIZE_PROMPT_VERSION } from "../index.js";
import {
  DEBOUNCE_MS,
  WORKSPACE_DAILY_BUDGET_USD,
  scheduleSummarizationForCanvas,
  _getDailySpend,
  _pendingCount,
  _resetSummarizeState,
  _seedDailySpend,
} from "../trigger.js";

/* ─── helpers ─── */

function buildTextBlock(id: string, content = "x".repeat(2000)): CanvasBlock {
  return {
    id,
    type: "text",
    x: 0,
    y: 0,
    width: 200,
    height: 100,
    data: { type: "text", content },
    tags: [],
    locked: false,
    createdAt: "2026-05-05T00:00:00.000Z",
    updatedAt: "2026-05-05T00:00:00.000Z",
  };
}

function buildImageBlock(id: string): CanvasBlock {
  return {
    id,
    type: "image",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    data: {
      type: "image",
      gcsPath: "/wsps/x/img.png",
      widthPx: 400,
      heightPx: 300,
      alt: "an image",
    },
    tags: [],
    locked: false,
    createdAt: "2026-05-05T00:00:00.000Z",
    updatedAt: "2026-05-05T00:00:00.000Z",
  };
}

/**
 * Build a fake `BlockSummary` matching the current model/promptVersion
 * so callers can attach it to a block to simulate a fresh cache entry.
 * `model` and `promptVersion` overrides are exposed for the stale-
 * summary test.
 */
function buildSummary(overrides: Partial<BlockSummary> = {}): BlockSummary {
  return {
    text: "cached summary",
    model: SUMMARIZE_MODEL,
    promptVersion: SUMMARIZE_PROMPT_VERSION,
    sourceHash: "deadbeefcafe1234",
    computedAt: "2026-05-05T00:00:00.000Z",
    ...overrides,
  };
}

/**
 * Build a `kind: "summary"` SummarizeBlockResult — the happy-path
 * response the mocked summarizeBlock returns when the test wants
 * a successful call.
 */
function fakeSuccessResult(blockId: string): {
  kind: "summary";
  summary: BlockSummary;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    cacheCreationInputTokens: number;
  };
} {
  return {
    kind: "summary",
    summary: buildSummary({ text: `summary for ${blockId}` }),
    usage: {
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 0,
      cacheCreationInputTokens: 0,
    },
  };
}

/**
 * Build a no-op persist callback that records the (blockId, summary)
 * pairs it received. Tests use `received.length` and `received[0]`
 * to assert about which blocks completed end-to-end.
 */
function recordingCallback() {
  const received: Array<{ blockId: string; summary: BlockSummary }> = [];
  const cb = vi.fn(async (blockId: string, summary: BlockSummary) => {
    received.push({ blockId, summary });
  });
  return { cb, received };
}

/* ─── lifecycle ─── */

beforeEach(() => {
  vi.useFakeTimers();
  summarizeBlockMock.mockReset();
  _resetSummarizeState();
});

afterEach(() => {
  // Drain any in-flight microtasks so unresolved promises don't
  // leak into the next test (vitest emits a warning otherwise).
  vi.useRealTimers();
  _resetSummarizeState();
});

/* ─── tests ─── */

describe("scheduleSummarizationForCanvas (Sprint 27.2.3)", () => {
  it("fires summarize after DEBOUNCE_MS for a single edit", async () => {
    summarizeBlockMock.mockResolvedValue(fakeSuccessResult("blk-1"));
    const { cb, received } = recordingCallback();

    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-1")],
      onSummariesReady: cb,
    });

    // Before the debounce window elapses, no summarize call has happened.
    expect(summarizeBlockMock).not.toHaveBeenCalled();
    expect(_pendingCount()).toBe(1);

    // Advance past the debounce + flush microtasks so the inner await
    // chain (summarizeBlock → onSummariesReady) settles.
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    expect(summarizeBlockMock).toHaveBeenCalledTimes(1);
    expect(received).toHaveLength(1);
    expect(received[0]?.blockId).toBe("blk-1");
    expect(_pendingCount()).toBe(0);
  });

  // Launch A-N5, review B1: the credit gate is asked once per batch, before any paid call.
  it("skips the whole batch, with no paid call, when the credit gate says no", async () => {
    summarizeBlockMock.mockResolvedValue(fakeSuccessResult("blk-1"));
    const { cb, received } = recordingCallback();
    const onSpend = vi.fn(async () => {});
    const canSpend = vi.fn(async () => false);

    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-1")],
      onSummariesReady: cb,
      onSpend,
      canSpend,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    expect(canSpend).toHaveBeenCalledTimes(1);
    expect(summarizeBlockMock).not.toHaveBeenCalled();
    expect(onSpend).not.toHaveBeenCalled();
    expect(received).toHaveLength(0);
  });

  it("a gate that throws counts as no (nothing is spent on an unanswered gate)", async () => {
    summarizeBlockMock.mockResolvedValue(fakeSuccessResult("blk-1"));
    const { cb } = recordingCallback();
    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-1")],
      onSummariesReady: cb,
      canSpend: async () => {
        throw new Error("db down");
      },
    });
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);
    expect(summarizeBlockMock).not.toHaveBeenCalled();
  });

  it("invokes onSpend once per successful summary with the real usage (billing hook)", async () => {
    summarizeBlockMock.mockResolvedValue(fakeSuccessResult("blk-1"));
    const { cb } = recordingCallback();
    const onSpend = vi.fn(async () => {});

    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-1")],
      onSummariesReady: cb,
      onSpend,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    expect(onSpend).toHaveBeenCalledTimes(1);
    expect(onSpend).toHaveBeenCalledWith({
      model: SUMMARIZE_MODEL,
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        cachedInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    });
  });

  it("a throwing onSpend never halts the batch or the persist callback", async () => {
    summarizeBlockMock.mockResolvedValue(fakeSuccessResult("blk-1"));
    const { cb, received } = recordingCallback();
    const onSpend = vi.fn(async () => {
      throw new Error("billing write failed");
    });

    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-1")],
      onSummariesReady: cb,
      onSpend,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    // The metering throw is swallowed — the summary still persists.
    expect(onSpend).toHaveBeenCalledTimes(1);
    expect(received).toHaveLength(1);
    expect(received[0]?.blockId).toBe("blk-1");
  });

  it("#32 — invokes onBatchSettle once after all of a batch's onSpend calls complete", async () => {
    summarizeBlockMock
      .mockResolvedValueOnce(fakeSuccessResult("blk-1"))
      .mockResolvedValueOnce(fakeSuccessResult("blk-2"));
    const { cb } = recordingCallback();
    const spendOrder: string[] = [];
    const onSpend = vi.fn(async () => {
      spendOrder.push("spend");
    });
    const onBatchSettle = vi.fn(async () => {
      spendOrder.push("settle");
    });

    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-1"), buildTextBlock("blk-2")],
      onSummariesReady: cb,
      onSpend,
      onBatchSettle,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    // Both blocks' spend recorded BEFORE the one batch settle — settling
    // mid-loop would defeat the whole point of batching.
    expect(onSpend).toHaveBeenCalledTimes(2);
    expect(onBatchSettle).toHaveBeenCalledTimes(1);
    expect(spendOrder).toEqual(["spend", "spend", "settle"]);
  });

  it("#32 — does NOT invoke onBatchSettle when no block actually summarized (all skipped/failed)", async () => {
    summarizeBlockMock.mockResolvedValue({ kind: "skipped", reason: "too_small" });
    const { cb } = recordingCallback();
    const onSpend = vi.fn(async () => {});
    const onBatchSettle = vi.fn(async () => {});

    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-1")],
      onSummariesReady: cb,
      onSpend,
      onBatchSettle,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    expect(onSpend).not.toHaveBeenCalled();
    expect(onBatchSettle).not.toHaveBeenCalled();
  });

  it("#32 — a throwing onBatchSettle never halts or surfaces beyond the run", async () => {
    summarizeBlockMock.mockResolvedValue(fakeSuccessResult("blk-1"));
    const { cb, received } = recordingCallback();
    const onSpend = vi.fn(async () => {});
    const onBatchSettle = vi.fn(async () => {
      throw new Error("settle write failed");
    });

    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-1")],
      onSummariesReady: cb,
      onSpend,
      onBatchSettle,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    expect(onBatchSettle).toHaveBeenCalledTimes(1);
    // The summary itself still landed — a settle failure is logged, not fatal.
    expect(received).toHaveLength(1);
  });

  it("coalesces two edits within DEBOUNCE_MS into one summarize batch (last call wins on candidate set)", async () => {
    summarizeBlockMock.mockResolvedValue(fakeSuccessResult("blk-1"));
    const { cb } = recordingCallback();

    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-1", "x".repeat(2000))],
      onSummariesReady: cb,
    });

    // Halfway through the debounce, schedule again. Should reset the
    // timer; the previous schedule is dropped.
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS / 2);
    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-1", "y".repeat(2000))],
      onSummariesReady: cb,
    });

    // At this point the original timer would have fired if not reset.
    // Advance to just before the new timer fires — should still be 0.
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS / 2);
    expect(summarizeBlockMock).not.toHaveBeenCalled();

    // Now advance past the second debounce window.
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS / 2 + 10);
    expect(summarizeBlockMock).toHaveBeenCalledTimes(1);
  });

  it("runs different workspaces' debounces independently (no cross-workspace blocking)", async () => {
    summarizeBlockMock.mockImplementation(async (block: CanvasBlock) =>
      fakeSuccessResult(block.id)
    );
    const cbA = recordingCallback();
    const cbB = recordingCallback();

    scheduleSummarizationForCanvas({
      workspaceId: "ws-A",
      blocks: [buildTextBlock("blk-A1")],
      onSummariesReady: cbA.cb,
    });
    scheduleSummarizationForCanvas({
      workspaceId: "ws-B",
      blocks: [buildTextBlock("blk-B1")],
      onSummariesReady: cbB.cb,
    });

    expect(_pendingCount()).toBe(2);

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    expect(summarizeBlockMock).toHaveBeenCalledTimes(2);
    expect(cbA.received.map((r) => r.blockId)).toEqual(["blk-A1"]);
    expect(cbB.received.map((r) => r.blockId)).toEqual(["blk-B1"]);
  });

  it("respects the workspace daily budget — first call goes through, subsequent blocks are skipped", async () => {
    summarizeBlockMock.mockImplementation(async (block: CanvasBlock) =>
      fakeSuccessResult(block.id)
    );
    const { cb, received } = recordingCallback();

    // Pre-seed the workspace daily-spend ledger so the FIRST call
    // squeaks through (0.9991 + 0.0008 = 0.9999 ≤ 1.0) and the SECOND
    // call's pre-flight check fails (0.9999 + 0.0008 = 1.0007 > 1.0).
    // This exercises the partial-batch path: some calls go through,
    // remainder are skipped.
    _seedDailySpend("ws-budget", WORKSPACE_DAILY_BUDGET_USD - 0.0009);

    scheduleSummarizationForCanvas({
      workspaceId: "ws-budget",
      blocks: [buildTextBlock("b1"), buildTextBlock("b2"), buildTextBlock("b3")],
      onSummariesReady: cb,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    // Exactly one block summarized — the second pushes the spend over
    // the cap, so iteration stops.
    expect(summarizeBlockMock).toHaveBeenCalledTimes(1);
    expect(received).toHaveLength(1);
    expect(received[0]?.blockId).toBe("b1");
    // Spend ledger reflects the one successful call: 0.9991 + 0.0008
    // ≈ 0.9999. Just under the cap, but the next pre-flight check
    // (0.9999 + 0.0008 = 1.0007 > 1.0) is what aborted the batch.
    expect(_getDailySpend("ws-budget")).toBeGreaterThan(WORKSPACE_DAILY_BUDGET_USD - 0.0008);
    expect(_getDailySpend("ws-budget")).toBeLessThanOrEqual(WORKSPACE_DAILY_BUDGET_USD);
  });

  it("filters out blocks whose existing summary matches current model + promptVersion (no API call)", async () => {
    summarizeBlockMock.mockResolvedValue(fakeSuccessResult("blk-fresh"));
    const { cb, received } = recordingCallback();

    const blockWithFreshSummary = buildTextBlock("blk-fresh");
    // Attach a fresh summary so the eligibility filter drops the block.
    if (blockWithFreshSummary.data.type === "text") {
      blockWithFreshSummary.data.summary = buildSummary();
    }

    scheduleSummarizationForCanvas({
      workspaceId: "ws-fresh",
      blocks: [blockWithFreshSummary],
      onSummariesReady: cb,
    });

    // No candidates → no pending timer (the filter drops the block
    // entirely; nothing is scheduled).
    expect(_pendingCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);
    expect(summarizeBlockMock).not.toHaveBeenCalled();
    expect(received).toHaveLength(0);
  });

  it("re-summarizes a block whose existing summary has a stale model id", async () => {
    summarizeBlockMock.mockImplementation(async (block: CanvasBlock) =>
      fakeSuccessResult(block.id)
    );
    const { cb, received } = recordingCallback();

    const blockWithStaleSummary = buildTextBlock("blk-stale");
    if (blockWithStaleSummary.data.type === "text") {
      // Different model = stale; the freshness gate should drop the
      // cached summary and let the block fall through to the
      // summarize call.
      blockWithStaleSummary.data.summary = buildSummary({
        model: "claude-old-model-3",
      });
    }

    scheduleSummarizationForCanvas({
      workspaceId: "ws-stale",
      blocks: [blockWithStaleSummary],
      onSummariesReady: cb,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    expect(summarizeBlockMock).toHaveBeenCalledTimes(1);
    expect(received).toHaveLength(1);
    expect(received[0]?.blockId).toBe("blk-stale");
  });

  it("invokes onSummariesReady once per kind:'summary' result", async () => {
    summarizeBlockMock.mockImplementation(async (block: CanvasBlock) =>
      fakeSuccessResult(block.id)
    );
    const { cb, received } = recordingCallback();

    scheduleSummarizationForCanvas({
      workspaceId: "ws-multi",
      blocks: [buildTextBlock("b1"), buildTextBlock("b2"), buildTextBlock("b3")],
      onSummariesReady: cb,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    expect(summarizeBlockMock).toHaveBeenCalledTimes(3);
    expect(received.map((r) => r.blockId)).toEqual(["b1", "b2", "b3"]);
  });

  it("does NOT invoke onSummariesReady for kind:'failed' results", async () => {
    summarizeBlockMock.mockResolvedValue({
      kind: "failed",
      reason: "api_error",
      error: "synthetic test failure",
    });
    const { cb, received } = recordingCallback();

    scheduleSummarizationForCanvas({
      workspaceId: "ws-fail",
      blocks: [buildTextBlock("blk-fail")],
      onSummariesReady: cb,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    expect(summarizeBlockMock).toHaveBeenCalledTimes(1);
    expect(received).toHaveLength(0);
  });

  it("does NOT invoke onSummariesReady for kind:'skipped' results (under-threshold etc.)", async () => {
    summarizeBlockMock.mockResolvedValue({
      kind: "skipped",
      reason: "too_small",
    });
    const { cb, received } = recordingCallback();

    scheduleSummarizationForCanvas({
      workspaceId: "ws-skip",
      // We pass an eligible-by-type block here — the trigger module's
      // eligibility filter only drops fresh-summary cases, not size-
      // threshold ones (size is the pure fn's responsibility). The
      // mock then returns a "skipped" result that the trigger swallows.
      blocks: [buildTextBlock("blk-skip", "tiny")],
      onSummariesReady: cb,
    });

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);

    expect(summarizeBlockMock).toHaveBeenCalledTimes(1);
    expect(received).toHaveLength(0);
  });

  it("filters out non-summary-eligible block types (image, etc.) before scheduling", async () => {
    summarizeBlockMock.mockResolvedValue(fakeSuccessResult("should-not-fire"));
    const { cb } = recordingCallback();

    scheduleSummarizationForCanvas({
      workspaceId: "ws-img",
      blocks: [buildImageBlock("blk-img")],
      onSummariesReady: cb,
    });

    expect(_pendingCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);
    expect(summarizeBlockMock).not.toHaveBeenCalled();
  });

  it("_resetSummarizeState clears pending tasks AND the daily-spend ledger", async () => {
    summarizeBlockMock.mockResolvedValue(fakeSuccessResult("blk-1"));
    const { cb } = recordingCallback();

    _seedDailySpend("ws-reset", 0.5);
    scheduleSummarizationForCanvas({
      workspaceId: "ws-reset",
      blocks: [buildTextBlock("blk-1")],
      onSummariesReady: cb,
    });

    expect(_pendingCount()).toBe(1);
    expect(_getDailySpend("ws-reset")).toBe(0.5);

    _resetSummarizeState();

    expect(_pendingCount()).toBe(0);
    expect(_getDailySpend("ws-reset")).toBe(0);

    // The previously-scheduled timer should NOT fire after reset.
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);
    expect(summarizeBlockMock).not.toHaveBeenCalled();
  });
});
