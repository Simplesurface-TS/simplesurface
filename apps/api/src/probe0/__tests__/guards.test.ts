// guards.ts (Round 1, STAGING-LIVE-RUNS-SCOPE-2026-09-25.md item 7): the live-run refusal
// checks moved here from cli.ts. cli.test.ts already exercises runLiveRefusalChecks() via
// cli.ts's re-export with the exact same assertions (unchanged behaviour) -- this file covers
// guards.ts's own surface directly, plus the one thing that's new here: refuseDryUnderCloudRunJob.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HARD_CAP_USD,
  KEY_ENV_NAMES,
  keyIsSet,
  refuseDryUnderCloudRunJob,
  runLiveRefusalChecks,
} from "../guards.js";

describe("guards: keyIsSet", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is false for an unset key", () => {
    vi.stubEnv("FIREWORKS_API_KEY", "");
    vi.stubEnv("TOGETHER_API_KEY", "");
    expect(keyIsSet("FIREWORKS_API_KEY")).toBe(false);
  });

  it("is false for a whitespace-only value", () => {
    vi.stubEnv("FIREWORKS_API_KEY", "   ");
    vi.stubEnv("TOGETHER_API_KEY", "   ");
    expect(keyIsSet("FIREWORKS_API_KEY")).toBe(false);
  });

  it("is true for a non-empty value", () => {
    vi.stubEnv("FIREWORKS_API_KEY", "sk-test");
    vi.stubEnv("TOGETHER_API_KEY", "sk-test");
    expect(keyIsSet("FIREWORKS_API_KEY")).toBe(true);
  });
});

describe("guards: runLiveRefusalChecks (directly against guards.ts)", () => {
  afterEach(() => vi.unstubAllEnvs());

  function setAllKeys() {
    for (const k of KEY_ENV_NAMES) vi.stubEnv(k, "test-key");
  }

  it("refuses with no cap", () => {
    setAllKeys();
    expect(() =>
      runLiveRefusalChecks({ capUsd: null, allowCapAbove150: false, replay: null })
    ).toThrow(/pass --cap-usd/);
  });

  it("refuses a cap above the hard limit without the override", () => {
    setAllKeys();
    expect(() =>
      runLiveRefusalChecks({ capUsd: HARD_CAP_USD + 0.5, allowCapAbove150: false, replay: null })
    ).toThrow(/above the hard cap/);
  });

  it("accepts a cap above the hard limit with the override, when keys are present and not under VITEST", () => {
    setAllKeys();
    vi.stubEnv("VITEST", "");
    expect(() =>
      runLiveRefusalChecks({ capUsd: HARD_CAP_USD + 0.5, allowCapAbove150: true, replay: null })
    ).not.toThrow();
  });

  it("refuses when a key is missing", () => {
    vi.stubEnv("FIREWORKS_API_KEY", "");
    vi.stubEnv("TOGETHER_API_KEY", "");
    vi.stubEnv("TOGETHER_API_KEY", "set");
    vi.stubEnv("EXA_API_KEY", "set");
    expect(() =>
      runLiveRefusalChecks({ capUsd: 1, allowCapAbove150: false, replay: null })
    ).toThrow(/missing key\(s\): FIREWORKS_API_KEY/);
  });

  it("does not require EXA_API_KEY when replaying", () => {
    vi.stubEnv("FIREWORKS_API_KEY", "set");
    vi.stubEnv("TOGETHER_API_KEY", "set");
    vi.stubEnv("TOGETHER_API_KEY", "set");
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("VITEST", "");
    expect(() =>
      runLiveRefusalChecks({ capUsd: 1, allowCapAbove150: false, replay: "C:\\some\\saved-run" })
    ).not.toThrow();
  });

  it("refuses under VITEST even with a valid cap and every key present", () => {
    setAllKeys();
    expect(process.env.VITEST).toBeTruthy();
    expect(() =>
      runLiveRefusalChecks({ capUsd: 1, allowCapAbove150: false, replay: null })
    ).toThrow(/VITEST is set/);
  });
});

describe("guards: refuseDryUnderCloudRunJob", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("does not throw when CLOUD_RUN_JOB is unset", () => {
    vi.stubEnv("CLOUD_RUN_JOB", "");
    expect(() => refuseDryUnderCloudRunJob()).not.toThrow();
  });

  it("throws when CLOUD_RUN_JOB is set, regardless of its value", () => {
    vi.stubEnv("CLOUD_RUN_JOB", "engine-runs-job");
    expect(() => refuseDryUnderCloudRunJob()).toThrow(/CLOUD_RUN_JOB is set/);
  });
});
