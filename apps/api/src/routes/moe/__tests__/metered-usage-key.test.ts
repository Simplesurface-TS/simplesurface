import { describe, expect, it } from "vitest";
import { makeMoeUsageIdempotencyKey } from "../metered-usage-key.js";

describe("makeMoeUsageIdempotencyKey", () => {
  it("scopes usage events to the user-message turn so continuations do not collide", () => {
    const firstTurn = makeMoeUsageIdempotencyKey({
      runId: "run-1",
      turnSequenceNum: 1,
      eventSequence: 1,
      operation: "llm.chat",
    });
    const continuation = makeMoeUsageIdempotencyKey({
      runId: "run-1",
      turnSequenceNum: 5,
      eventSequence: 1,
      operation: "llm.chat",
    });

    expect(firstTurn).toBe("run-1:turn-1:1:llm.chat");
    expect(continuation).toBe("run-1:turn-5:1:llm.chat");
    expect(continuation).not.toBe(firstTurn);
  });

  it("keeps a retry's usage apart from the failed try of the same question", () => {
    const failed = makeMoeUsageIdempotencyKey({
      runId: "run-1",
      turnSequenceNum: 3,
      eventSequence: 1,
      operation: "llm.chat",
    });
    const retried = makeMoeUsageIdempotencyKey({
      runId: "run-1",
      turnSequenceNum: 3,
      eventSequence: 1,
      operation: "llm.chat",
      attempt: "round-b",
    });
    expect(retried).toBe("run-1:turn-3-round-b:1:llm.chat");
    expect(retried).not.toBe(failed);
  });
});
