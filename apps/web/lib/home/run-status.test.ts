import { describe, expect, it } from "vitest";
import { LIVE_RUN_WINDOW_MS, isRunLive } from "./run-status";

const NOW = Date.parse("2026-10-21T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("isRunLive", () => {
  it("a running run with recent activity is live", () => {
    expect(isRunLive({ status: "running", lastMessageAt: ago(60_000) }, NOW)).toBe(true);
  });

  it("a running row past the stale-run window is not (the server treats it as dead)", () => {
    expect(isRunLive({ status: "running", lastMessageAt: ago(LIVE_RUN_WINDOW_MS + 1) }, NOW)).toBe(
      false
    );
  });

  it("finished, errored, missing or unparseable runs are not live", () => {
    expect(isRunLive({ status: "completed", lastMessageAt: ago(1000) }, NOW)).toBe(false);
    expect(isRunLive({ status: "errored", lastMessageAt: ago(1000) }, NOW)).toBe(false);
    expect(isRunLive(undefined, NOW)).toBe(false);
    expect(isRunLive({ status: "running", lastMessageAt: "nope" }, NOW)).toBe(false);
  });
});
