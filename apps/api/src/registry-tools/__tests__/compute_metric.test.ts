/**
 * compute_metric tool (redesign PR-10) — the "server computes, model never
 * does arithmetic" guarantee at the tool boundary. Pins: it computes from
 * named inputs + returns a derivation record; a missing input or a bad formula
 * is a retryable steer, never a silent wrong number.
 */
import { describe, expect, it } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";
import computeMetric from "../compute_metric.js";

const ctx = {} as unknown as ToolExecutionContext;

describe("compute_metric", () => {
  it("computes a derived value from named inputs + returns the derivation", async () => {
    const res = await computeMetric.execute(
      {
        formula: "tam * penetration",
        inputs: [
          { name: "tam", value: 15_000_000_000, sourceId: "s3" },
          { name: "penetration", value: 0.08 },
        ],
        label: "SAM for refurbished ellipticals (India)",
      },
      ctx
    );
    expect(res.output.ok).toBe(true);
    expect(res.output.value).toBe(1_200_000_000);
    expect(res.output.derivation).toMatchObject({ formula: "tam * penetration" });
    expect(res.output.derivation?.inputs).toHaveLength(2);
    expect(res.resultForClaude.note).toMatch(/DERIVED/);
  });

  it("steers when a formula variable has no supplied input (never guesses)", async () => {
    const res = await computeMetric.execute(
      { formula: "tam * penetration", inputs: [{ name: "tam", value: 100 }], label: "x" },
      ctx
    );
    expect(res.output.ok).toBe(false);
    expect(res.output.error).toBe("missing_inputs");
    expect(res.resultForClaude.message).toMatch(/penetration/);
  });

  it("steers on an un-evaluable formula (divide by zero) rather than returning a bad number", async () => {
    const res = await computeMetric.execute(
      {
        formula: "a / b",
        inputs: [
          { name: "a", value: 5 },
          { name: "b", value: 0 },
        ],
        label: "ratio",
      },
      ctx
    );
    expect(res.output.ok).toBe(false);
    expect(res.output.error).toMatch(/formula_div_by_zero/);
    expect(res.resultForClaude.message).toMatch(/never do the arithmetic yourself/i);
  });

  it("supports parentheses + a compounded forecast", async () => {
    const res = await computeMetric.execute(
      {
        formula: "base * (1 + cagr) * (1 + cagr)",
        inputs: [
          { name: "base", value: 100 },
          { name: "cagr", value: 0.1 },
        ],
        label: "2-year forecast",
      },
      ctx
    );
    expect(res.output.ok).toBe(true);
    expect(res.output.value).toBeCloseTo(121);
  });
});
