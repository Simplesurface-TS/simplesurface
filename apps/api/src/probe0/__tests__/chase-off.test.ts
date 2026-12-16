// CEO 2026-09-25: the chase is off unless asked for (`--chase on`). In two fresh section-B runs it
// filled 0 of 17 gaps for 64% of the cost; a gap goes to a suggested method instead.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computePlanCost } from "../cost-model.js";
import { installDryWire, uninstallDryWire } from "../dry/wire.js";
import { runPipeline } from "../run.js";
import type { CallLogEntry } from "../types.js";
import type { Funnel } from "../outputs.js";

describe("the chase is off by default", () => {
  let dir: string;
  beforeAll(async () => {
    installDryWire();
    dir = mkdtempSync(join(tmpdir(), "probe0-chase-off-"));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: dir });
  });
  afterAll(() => {
    uninstallDryWire();
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs no chase call and says so in the funnel", () => {
    const calls = readFileSync(join(dir, "calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as CallLogEntry);
    expect(calls.filter((c) => c.stage === "chase")).toHaveLength(0);
    const funnel = JSON.parse(readFileSync(join(dir, "funnel.json"), "utf8")) as Funnel;
    expect(funnel.chase).toBe("not run (off)");
  });

  it("plan-cost leaves the chase out unless it is on, and prints the run's own cap", () => {
    const off = computePlanCost("section-b", { capUsd: 0.4 });
    const on = computePlanCost("section-b", { chase: true });
    expect(off.lines.some((l) => l.label.startsWith("Chase"))).toBe(false);
    expect(on.lines.some((l) => l.label.startsWith("Chase"))).toBe(true);
    expect(off.worstUsd).toBeLessThan(on.worstUsd);
    expect(off.capUsd).toBe(0.4);
  });
});
