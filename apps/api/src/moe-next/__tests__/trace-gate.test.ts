// The Moe bench's trace gate: Joshua's decision of 19 Oct 2026, "Preview on; live bench-only; 90 days". (Moved here from
// engine-runs/__tests__/flag.test.ts when the gate moved out of engine-runs/flag.ts.)
import { describe, expect, it } from "vitest";
import { BENCH_WORKSPACE_PREFIX, LIVE_SERVICE_NAME } from "../../evals/bench/flag.js";
import { moeTraceEnabled, moeTraceEnabledFor, moeTraceNeedsWorkspaceName } from "../trace.js";

describe("the Moe trace gate (19 Oct 2026: preview on, live bench-only)", () => {
  const PREVIEW = "blitz-v3-api-preview";
  const ON = { MOE_TRACE: "1" };

  it("names the live service the same as engine-runs does, and the bench prefix as the grader reads it", () => {
    expect(LIVE_SERVICE_NAME).toBe("blitz-v3-api-staging");
    expect(BENCH_WORKSPACE_PREFIX).toBe("bench ");
  });

  it("off-live service with the flag: on for every workspace, with or without a name", () => {
    for (const env of [
      { ...ON, K_SERVICE: PREVIEW },
      { ...ON }, // local: no K_SERVICE
    ]) {
      expect(moeTraceEnabledFor("Client notes", env)).toBe(true);
      expect(moeTraceEnabledFor("bench 21:00", env)).toBe(true);
      expect(moeTraceEnabledFor(undefined, env)).toBe(true);
      expect(moeTraceEnabledFor(null, env)).toBe(true);
    }
  });

  it("off-live service without the flag: off, bench workspace or not", () => {
    for (const env of [
      { K_SERVICE: PREVIEW },
      { MOE_TRACE: "0", K_SERVICE: PREVIEW },
      { MOE_TRACE: "true", K_SERVICE: PREVIEW },
      {},
    ]) {
      expect(moeTraceEnabledFor("bench 21:00", env)).toBe(false);
      expect(moeTraceEnabledFor("Client notes", env)).toBe(false);
    }
  });

  it("live-named service with the flag, plain workspace: off (and off when the name is not known)", () => {
    const live = { ...ON, K_SERVICE: LIVE_SERVICE_NAME };
    expect(moeTraceEnabledFor("Client notes", live)).toBe(false);
    expect(moeTraceEnabledFor("Benchmark", live)).toBe(false);
    expect(moeTraceEnabledFor("my bench notes", live)).toBe(false);
    expect(moeTraceEnabledFor("", live)).toBe(false);
    expect(moeTraceEnabledFor(undefined, live)).toBe(false);
    expect(moeTraceEnabledFor(null, live)).toBe(false);
  });

  it("live-named service with the flag, bench workspace: on", () => {
    const live = { ...ON, K_SERVICE: LIVE_SERVICE_NAME };
    expect(moeTraceEnabledFor("bench 21:00", live)).toBe(true);
    expect(moeTraceEnabledFor(`${BENCH_WORKSPACE_PREFIX}core set`, live)).toBe(true);
  });

  it("live-named service without the flag: off, even for a bench workspace", () => {
    expect(moeTraceEnabledFor("bench 21:00", { K_SERVICE: LIVE_SERVICE_NAME })).toBe(false);
    expect(
      moeTraceEnabledFor("bench 21:00", { MOE_TRACE: "0", K_SERVICE: LIVE_SERVICE_NAME })
    ).toBe(false);
  });

  it("needs the workspace's name only where the answer depends on it: the flag on, on the live-named service", () => {
    expect(moeTraceNeedsWorkspaceName({ ...ON, K_SERVICE: LIVE_SERVICE_NAME })).toBe(true);
    expect(moeTraceNeedsWorkspaceName({ ...ON, K_SERVICE: PREVIEW })).toBe(false);
    expect(moeTraceNeedsWorkspaceName(ON)).toBe(false);
    expect(moeTraceNeedsWorkspaceName({ K_SERVICE: LIVE_SERVICE_NAME })).toBe(false);
    expect(moeTraceNeedsWorkspaceName({})).toBe(false);
  });

  it("moeTraceEnabled says only whether the flag is on for this service", () => {
    expect(moeTraceEnabled(ON)).toBe(true);
    expect(moeTraceEnabled({ ...ON, K_SERVICE: LIVE_SERVICE_NAME })).toBe(true);
    expect(moeTraceEnabled({ MOE_TRACE: "0" })).toBe(false);
    expect(moeTraceEnabled({})).toBe(false);
  });
});
