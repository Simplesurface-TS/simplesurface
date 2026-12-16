import { describe, expect, it, vi } from "vitest";
import {
  MIN_TURNS,
  clearTurnTimes,
  noteTurnTime,
  turnEstimate,
  turnTimes,
  usualTurnMs,
} from "../turn-timing.js";

const NOW = new Date("2026-11-18T09:00:00.000Z");

describe("usualTurnMs", () => {
  it("is the median of recent turns' times", () => {
    expect(usualTurnMs([30_000, 90_000, 60_000])).toBe(60_000);
    expect(usualTurnMs([30_000, 40_000, 60_000, 100_000])).toBe(50_000);
  });

  it("is null with fewer than three usable turns: no estimate, no time on the strip", () => {
    expect(MIN_TURNS).toBe(3);
    expect(usualTurnMs([])).toBeNull();
    expect(usualTurnMs([60_000, 60_000])).toBeNull();
    expect(usualTurnMs([60_000, 0, Number.NaN, 60_000])).toBeNull();
  });
});

describe("turnEstimate", () => {
  const history = [100_000, 120_000, 140_000];

  it("none without enough recent turns", () => {
    expect(turnEstimate([60_000], 5_000, NOW)).toBeNull();
  });

  it("the usual time less what has run, and when the turn will be past its usual time", () => {
    const e = turnEstimate(history, 20_000, NOW)!;
    expect(e.leftSeconds).toBe(100);
    // 120 s × 1.25 + 20 s = 170 s from the start; 20 s have run.
    expect(e.overSeconds).toBe(150);
    expect(e.at).toBe(NOW.toISOString());
    expect(e.words.over).toBe("Taking longer than usual · {{stage}}");
    expect(e.words.many).toBe("about {{n}} min left");
  });

  it("never says less than 20 s while not yet past the usual time", () => {
    expect(turnEstimate(history, 115_000, NOW)!.leftSeconds).toBe(20);
  });

  it("past the usual time: no time left (null), and over now", () => {
    const e = turnEstimate(history, 200_000, NOW)!;
    expect(e.leftSeconds).toBeNull();
    expect(e.overSeconds).toBe(0);
  });
});

describe("turnTimes: one read per analyst and depth, not one per turn", () => {
  it("reads once, then from memory for 10 minutes; a finished turn adds its time without a read", async () => {
    clearTurnTimes();
    const read = vi.fn(async () => [60_000, 50_000]);
    const t0 = 1_000_000;
    expect(await turnTimes("u1", "standard", read, t0)).toEqual([60_000, 50_000]);
    expect(await turnTimes("u1", "standard", read, t0 + 60_000)).toEqual([60_000, 50_000]);
    expect(read).toHaveBeenCalledTimes(1);
    noteTurnTime("u1", "standard", 40_000);
    expect(await turnTimes("u1", "standard", read, t0 + 120_000)).toEqual([40_000, 60_000, 50_000]);
    expect(read).toHaveBeenCalledTimes(1);
    // Another depth or analyst is its own read; after 10 minutes the times are read again.
    await turnTimes("u1", "deep", read, t0);
    await turnTimes("u2", "standard", read, t0);
    await turnTimes("u1", "standard", read, t0 + 10 * 60_000);
    expect(read).toHaveBeenCalledTimes(4);
  });
});
