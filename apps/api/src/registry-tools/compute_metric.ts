/**
 * Moe tool: `compute_metric` (redesign PR-10). The "derived numbers via CODE,
 * never model arithmetic" guarantee.
 *
 * A market-sizing answer is full of derived numbers — SAM = TAM × penetration,
 * a 5-year value = base × (1 + cagr)^5, a segment split, a per-capita figure.
 * A language model doing that arithmetic in its head is a fabrication risk. So
 * the model NEVER computes: it supplies a formula string + the named inputs
 * (each traceable to a source), and this tool evaluates it in a dependency-free
 * sandbox (lib/formula-eval.ts — no eval, no globals) and hands back the value
 * plus a derivation record. The model attaches that derivation to the canvas
 * cell (provenance 'derived', with the formula + inputs), so every derived
 * number is auditable: the analyst sees exactly how it was computed.
 */

import { z } from "zod";
import type { ToolExecutionContext } from "@simplesurface/registry";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import { evaluateFormula, formulaVariables } from "../lib/formula-eval.js";

const computeMetricInputSchema = z.object({
  /** The arithmetic formula over the named inputs, e.g. "tam * penetration". */
  formula: z.string().min(1).max(500),
  /** The named inputs — every identifier in the formula must appear here. */
  inputs: z
    .array(
      z.object({
        name: z
          .string()
          .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "input name must be a simple identifier")
          .max(64),
        value: z.number().finite(),
        /** The sN / source id this input value came from (provenance trail). */
        sourceId: z.string().max(120).optional(),
      })
    )
    .max(30),
  /** What the result represents, e.g. "SAM for refurbished ellipticals (India)". */
  label: z.string().min(1).max(200),
});

export type ComputeMetricInput = z.infer<typeof computeMetricInputSchema>;

async function execute(
  input: ComputeMetricInput,
  _context: ToolExecutionContext
): Promise<{
  output: {
    ok: boolean;
    value?: number;
    label?: string;
    derivation?: { formula: string; inputs: ComputeMetricInput["inputs"]; computedAt: string };
    error?: string;
  };
  resultForClaude: { ok: boolean; value?: number; label?: string; note?: string; message?: string };
}> {
  const vars: Record<string, number> = {};
  for (const i of input.inputs) vars[i.name] = i.value;

  // Every variable the formula references must be supplied — the tool never
  // guesses an input (that would reintroduce the fabrication it exists to stop).
  let needed: string[];
  try {
    needed = formulaVariables(input.formula);
  } catch (err) {
    return failure(input.formula, err);
  }
  const missing = needed.filter((v) => !Object.prototype.hasOwnProperty.call(vars, v));
  if (missing.length > 0) {
    return {
      output: { ok: false, error: "missing_inputs" },
      resultForClaude: {
        ok: false,
        message:
          `The formula references inputs you didn't supply: ${missing.join(", ")}. Provide a ` +
          `value (and its source) for EVERY variable in the formula — I compute the number, but ` +
          `I never guess an input.`,
      },
    };
  }

  let value: number;
  try {
    value = evaluateFormula(input.formula, vars);
  } catch (err) {
    return failure(input.formula, err);
  }

  addSpanAttributes({
    "moe.compute_metric.label": input.label,
    "moe.compute_metric.input_count": input.inputs.length,
  });

  const derivation = {
    formula: input.formula,
    inputs: input.inputs,
    computedAt: new Date().toISOString(),
  };
  return {
    output: { ok: true, value, label: input.label, derivation },
    resultForClaude: {
      ok: true,
      value,
      label: input.label,
      note:
        `${input.label} = ${value}. This is a DERIVED value. When you place it on the canvas, mark ` +
        `the cell's provenance as 'derived' and attach this formula (${input.formula}) with its ` +
        `inputs, so the analyst can audit the calculation. Do NOT re-derive or round it yourself — ` +
        `present the value as computed.`,
    },
  };
}

function failure(
  formula: string,
  err: unknown
): {
  output: { ok: false; error: string };
  resultForClaude: { ok: false; message: string };
} {
  const code = err instanceof Error ? err.message : String(err);
  return {
    output: { ok: false, error: code },
    resultForClaude: {
      ok: false,
      message:
        `The formula "${formula}" couldn't be evaluated (${code}). It supports only + - * / % and ` +
        `parentheses over your named inputs. Fix the formula or the inputs and call compute_metric ` +
        `again — never do the arithmetic yourself.`,
    },
  };
}

const description =
  "Compute a DERIVED number (a market size, a forecast, a segment split, a ratio) from named " +
  "inputs. You supply a `formula` over the `inputs` you provide (e.g. formula='tam * penetration' " +
  "with inputs [{name:'tam', value:15000000000, sourceId:'s3'}, {name:'penetration', value:0.08}]) " +
  "and a `label`. The server evaluates it exactly and returns the value + a derivation record. " +
  "ALWAYS use this for any calculated figure instead of doing the arithmetic yourself — a computed " +
  "number you did in your head is a fabrication risk. Supported operators: + - * / % and parentheses.";

export default {
  name: "compute_metric",
  description,
  schema: computeMetricInputSchema,
  execute,
  metadata: {
    requires_network: false,
    idempotent: true,
  },
};
