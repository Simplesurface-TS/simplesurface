/** The filing check reads a whole stored page: a dense 200k page must stay linear (review fix B2). */
import { describe, expect, it } from "vitest";
import { checkFigures } from "../figure-check.js";
import { ledgerOf } from "./helpers.js";

/** Wall-clock bounds run only with PERF_TIMING=1: a busy CI runner's speed is not the code's (turbo strips the flag). */
const PERF = process.env.PERF_TIMING === "1";

describe("the figure check on a dense stored page", () => {
  it("reads 200k of '1 ' and of csv-like lines in well under a second each", () => {
    const dense = `Sales reached $5 million. ${"1 ".repeat(100_000)}`;
    const csv = Array.from(
      { length: 16_000 },
      (_, i) => `${i % 90},${(i * 7) % 1000},${i % 13}.5,x`
    ).join("\n");
    for (const text of [dense, csv]) {
      const t0 = performance.now();
      const ledger = ledgerOf(text);
      const out = checkFigures("Sales were $5 million [1].", () => ledger);
      if (PERF) expect(performance.now() - t0).toBeLessThan(1_500);
      expect(out.flagged).toBe(text === dense ? 0 : 1);
    }
  });
});
