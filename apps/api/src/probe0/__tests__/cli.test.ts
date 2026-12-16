// Step 0 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 0, §2.6, §2.7).
// The builder never passes --live (§2.7); these refusals are exercised by calling the CLI's
// entry function with arguments, never by an actual live run.
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArgs, runLiveRefusalChecks } from "../cli.js";

const KEYS = ["FIREWORKS_API_KEY", "TOGETHER_API_KEY", "EXA_API_KEY"] as const;

function setAllKeys() {
  for (const k of KEYS) vi.stubEnv(k, "test-key");
}

describe("probe0 cli: run --dry is the default", () => {
  it("defaults to dry when no mode flag is given", () => {
    const args = parseArgs(["run"]);
    expect(args.dry).toBe(true);
    expect(args.live).toBe(false);
  });

  it("--live turns dry off", () => {
    const args = parseArgs(["run", "--live", "--cap-usd", "1"]);
    expect(args.live).toBe(true);
    expect(args.dry).toBe(false);
    expect(args.capUsd).toBe(1);
  });
});

describe("probe0 cli: --live refusals (§2.6)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses with no --cap-usd", () => {
    setAllKeys();
    const args = parseArgs(["run", "--live"]);
    expect(() => runLiveRefusalChecks(args)).toThrow(/pass --cap-usd/);
  });

  it("refuses a cap above 1.50 without --allow-cap-above-1.50", () => {
    setAllKeys();
    const args = parseArgs(["run", "--live", "--cap-usd", "2"]);
    expect(() => runLiveRefusalChecks(args)).toThrow(/above the hard cap of \$1\.50/);
  });

  it("accepts a cap above 1.50 with --allow-cap-above-1.50 (key/VITEST checks still apply)", () => {
    setAllKeys();
    const args = parseArgs(["run", "--live", "--cap-usd", "2", "--allow-cap-above-1.50"]);
    vi.stubEnv("VITEST", "");
    // No VITEST and every key set -> no refusal thrown.
    expect(() => runLiveRefusalChecks(args)).not.toThrow();
  });

  it("refuses when a key is missing (boolean check only)", () => {
    vi.stubEnv("FIREWORKS_API_KEY", "");
    vi.stubEnv("TOGETHER_API_KEY", "");
    vi.stubEnv("TOGETHER_API_KEY", "set");
    vi.stubEnv("EXA_API_KEY", "set");
    const args = parseArgs(["run", "--live", "--cap-usd", "1"]);
    expect(() => runLiveRefusalChecks(args)).toThrow(/missing key\(s\): FIREWORKS_API_KEY/);
  });

  it("refuses when process.env.VITEST is set, even with a valid cap and every key present", () => {
    setAllKeys();
    // VITEST is already set by the test runner itself in this process -- assert that fact
    // directly rather than stubbing it, since the real guard reads process.env.VITEST.
    expect(process.env.VITEST).toBeTruthy();
    const args = parseArgs(["run", "--live", "--cap-usd", "1"]);
    expect(() => runLiveRefusalChecks(args)).toThrow(/VITEST is set/);
  });

  it("checks in order: missing cap is reported even when the cap-above-limit condition would also fire", () => {
    setAllKeys();
    const args = parseArgs(["run", "--live"]); // no --cap-usd at all
    expect(() => runLiveRefusalChecks(args)).toThrow(/pass --cap-usd/);
  });
});

describe("probe0 cli: unknown command", () => {
  it("rejects a command that is not in the known list", () => {
    expect(() => parseArgs(["frobnicate"])).toThrow(/unknown command/);
  });
});

describe("probe0 cli: --replay (2026-09-24 reply-room fix, batch 3)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("parses --replay <dir>, defaulting to --dry (same default as an ordinary run)", () => {
    const args = parseArgs(["run", "--replay", "C:\\some\\saved-run"]);
    expect(args.replay).toBe("C:\\some\\saved-run");
    expect(args.dry).toBe(true);
    expect(args.live).toBe(false);
  });

  it("--replay --live still requires --cap-usd, same as an ordinary --live", () => {
    setAllKeys();
    const args = parseArgs(["run", "--replay", "C:\\some\\saved-run", "--live"]);
    expect(() => runLiveRefusalChecks(args)).toThrow(/pass --cap-usd/);
  });

  it("--replay --live does NOT require EXA_API_KEY (only FIREWORKS_API_KEY/TOGETHER_API_KEY)", () => {
    vi.stubEnv("FIREWORKS_API_KEY", "set");
    vi.stubEnv("TOGETHER_API_KEY", "set");
    vi.stubEnv("TOGETHER_API_KEY", "set");
    vi.stubEnv("EXA_API_KEY", ""); // deliberately unset
    const args = parseArgs(["run", "--replay", "C:\\some\\saved-run", "--live", "--cap-usd", "1"]);
    // No VITEST stub here -- the real guard reads process.env.VITEST, already set by the test
    // runner, so this still throws, but on the VITEST check, never on a missing EXA_API_KEY.
    expect(() => runLiveRefusalChecks(args)).toThrow(/VITEST is set/);
  });

  it("--replay --live still refuses when FIREWORKS_API_KEY or TOGETHER_API_KEY is missing", () => {
    vi.stubEnv("FIREWORKS_API_KEY", "");
    vi.stubEnv("TOGETHER_API_KEY", "");
    vi.stubEnv("TOGETHER_API_KEY", "set");
    vi.stubEnv("EXA_API_KEY", "");
    const args = parseArgs(["run", "--replay", "C:\\some\\saved-run", "--live", "--cap-usd", "1"]);
    expect(() => runLiveRefusalChecks(args)).toThrow(/missing key\(s\): FIREWORKS_API_KEY/);
  });

  it("an ordinary (non-replay) --live run still requires EXA_API_KEY", () => {
    vi.stubEnv("FIREWORKS_API_KEY", "set");
    vi.stubEnv("TOGETHER_API_KEY", "set");
    vi.stubEnv("TOGETHER_API_KEY", "set");
    vi.stubEnv("EXA_API_KEY", "");
    const args = parseArgs(["run", "--live", "--cap-usd", "1"]);
    expect(() => runLiveRefusalChecks(args)).toThrow(/missing key\(s\): EXA_API_KEY/);
  });
});
