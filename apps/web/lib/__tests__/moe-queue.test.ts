/**
 * Sprint 1B (G-4) — prompt-queue reducer tests. Pins FIFO order, empty-skip,
 * targeted removal, and purity (inputs never mutated).
 */
import { describe, expect, it } from "vitest";
import { enqueuePrompt, dequeuePrompt, removeQueuedPrompt } from "../moe-queue";

describe("prompt queue reducers", () => {
  it("enqueues in order and ignores empty/whitespace", () => {
    let q = enqueuePrompt([], "q1", "first");
    q = enqueuePrompt(q, "q2", "second");
    q = enqueuePrompt(q, "q3", "   "); // ignored
    expect(q.map((x) => x.text)).toEqual(["first", "second"]);
    expect(q.map((x) => x.id)).toEqual(["q1", "q2"]);
  });

  it("dequeues FIFO and reports empty", () => {
    const q = [
      { id: "q1", text: "first" },
      { id: "q2", text: "second" },
    ];
    const { next, rest } = dequeuePrompt(q);
    expect(next).toEqual({ id: "q1", text: "first" });
    expect(rest).toEqual([{ id: "q2", text: "second" }]);
    // Original untouched (purity).
    expect(q).toHaveLength(2);
    expect(dequeuePrompt([])).toEqual({ next: null, rest: [] });
  });

  it("removes a queued prompt by id", () => {
    const q = [
      { id: "q1", text: "a" },
      { id: "q2", text: "b" },
      { id: "q3", text: "c" },
    ];
    expect(removeQueuedPrompt(q, "q2").map((x) => x.id)).toEqual(["q1", "q3"]);
    // No-op for an unknown id.
    expect(removeQueuedPrompt(q, "zzz")).toHaveLength(3);
  });
});
