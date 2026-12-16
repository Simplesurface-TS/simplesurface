// gold: scores a run folder (live, dry or replay) against a checked audit file from an earlier
// run of the same plan -- the checkers' verdicts are the answer set every change is measured by.
//
// The right value of a field, in this order:
//   1. the audit line's `rightValue` (a number in the field's unit, `rightUnit` if another);
//   2. verdict "right": the value the audited run delivered;
//   3. a named rightNumber quote holding exactly one number of the field's kind (a % for a share or
//      growth, a non-% number for a level). A quote with several (a table row) is "unclear" until
//      its line carries `rightValue`: counted as a field with a right value, never matched.
// A delivered value is right when it equals the right value within rounding and its unit agrees.
import { dirname, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type { FieldResult, PlanField } from "./types.js";
import { loadPlanById, planIdForRun } from "./plan.js";
import { readJsonl } from "./score.js";
import { detectConvention, extractCandidates } from "./numbers.js";
import type { CheckerLine } from "./audit.js";

/** A checked audit line (audit.ts's checker brief), plus `rightUnit` when the right value is not
 *  in the field's first unit (a US$/MMBtu gas price for a EUR/MWh field). */
export type GoldLine = CheckerLine & { rightUnit?: string };
type Valued = { value: number; unit?: string };
export type GoldTruth = {
  right?: Valued & { from: "rightValue" | "audited value" | "quote" };
  unclear?: string;
  knownWrong?: Valued;
};
export type GoldOutcome = "right" | "wrong" | "unjudged" | "missed" | "gap";
export type GoldRow = {
  fieldId: string;
  final: FieldResult["final"];
  delivered?: Valued;
  gold?: Valued;
  outcome: GoldOutcome;
  why?: string;
};
export type GoldScore = {
  runDir: string;
  auditFile: string;
  planId: string;
  precision: { right: number; delivered: number };
  coverage: { right: number; withRightValue: number };
  wrongAcceptedAsConfirmed: number;
  unjudged: number;
  rows: GoldRow[];
};

function decimals(n: number): number {
  const s = String(Math.abs(n));
  const i = s.indexOf(".");
  return i < 0 ? 0 : s.length - i - 1;
}
/** Equal within the rounding of the less precise number ("29.9" and 29.92; "42" and 42.4). */
export function sameNumber(a: number, b: number): boolean {
  return Math.abs(a - b) <= 0.5 * 10 ** -Math.min(decimals(a), decimals(b)) + 1e-9;
}
const normUnit = (u: string) => u.toLowerCase().replace(/\s+/g, "");
function sameValue(a: Valued, b: Valued): boolean {
  if (a.unit && b.unit && normUnit(a.unit) !== normUnit(b.unit)) return false;
  return sameNumber(a.value, b.value);
}

/** The one number of the field's kind in a rightNumber quote, or why there is not exactly one. */
export function valueFromQuote(
  text: string,
  field: PlanField
): { value: number } | { unclear: string } {
  const drafts = extractCandidates(text, detectConvention(text));
  const isPercent = (end: number) => /^\s?%/.test(text.slice(end, end + 2));
  const wantPercent = field.measure === "share" || field.measure === "growth";
  const kind = drafts.filter((d) => isPercent(d.end) === wantPercent);
  if (kind.length === 1) return { value: kind[0]!.value };
  return {
    unclear: `the quote holds ${kind.length} ${wantPercent ? "% " : ""}numbers (${kind.map((d) => d.raw).join(", ")}); add rightValue`,
  };
}

/** The audited run's own delivered values: its results.json (the audit file sits in <run>/audit/). */
function auditedResults(auditFile: string): { runDir: string; fields: Map<string, FieldResult> } {
  const runDir = dirname(dirname(auditFile));
  const path = join(runDir, "results.json");
  if (!existsSync(path))
    throw new Error(
      `gold refused: ${auditFile} is not in <run>/audit/ beside that run's results.json`
    );
  const fields = (JSON.parse(readFileSync(path, "utf8")) as { fields: FieldResult[] }).fields;
  return { runDir, fields: new Map(fields.map((f) => [f.fieldId, f])) };
}

const delivered = (f: FieldResult | undefined): Valued | undefined =>
  f && (f.final === "confirmed" || f.final === "amber") && f.value !== undefined
    ? { value: f.value, ...(f.unit ? { unit: f.unit } : {}) }
    : undefined;

export function goldTruths(
  lines: GoldLine[],
  audited: Map<string, FieldResult>,
  fields: Map<string, PlanField>
): Map<string, GoldTruth> {
  const out = new Map<string, GoldTruth>();
  for (const line of lines) {
    const field = fields.get(line.fieldId);
    if (!field) throw new Error(`gold refused: audit field ${line.fieldId} is not in the plan`);
    const was = delivered(audited.get(line.fieldId));
    const truth: GoldTruth = {};
    if (typeof line.rightValue === "number")
      truth.right = {
        value: line.rightValue,
        unit: line.rightUnit ?? field.units[0],
        from: "rightValue",
      };
    else if (line.verdict === "right" && was) truth.right = { ...was, from: "audited value" };
    else if (line.rightNumber && line.rightNumber !== "none") {
      const q = valueFromQuote(line.rightNumber.text, field);
      if ("value" in q) truth.right = { value: q.value, unit: field.units[0], from: "quote" };
      else truth.unclear = q.unclear;
    }
    if (line.verdict === "wrong" && was) truth.knownWrong = was;
    out.set(line.fieldId, truth);
  }
  return out;
}

export function computeGold(runDir: string, auditFile: string): GoldScore {
  if (!existsSync(auditFile)) throw new Error(`gold refused: audit file not found: ${auditFile}`);
  const audited = auditedResults(auditFile);
  const planId = planIdForRun(runDir);
  const auditedPlanId = planIdForRun(audited.runDir);
  if (planId !== auditedPlanId)
    throw new Error(
      `gold refused: ${runDir} ran plan ${planId}, the audit is of plan ${auditedPlanId}`
    );
  const plan = loadPlanById(planId);
  const truths = goldTruths(
    readJsonl<GoldLine>(auditFile),
    audited.fields,
    new Map(plan.fields.map((f) => [f.id, f]))
  );
  const results = new Map(
    (
      JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")) as { fields: FieldResult[] }
    ).fields.map((f) => [f.fieldId, f])
  );
  const rows: GoldRow[] = plan.fields.map((field) => {
    const result = results.get(field.id);
    const got = delivered(result);
    const truth = truths.get(field.id) ?? {};
    const gold = truth.right
      ? { value: truth.right.value, ...(truth.right.unit ? { unit: truth.right.unit } : {}) }
      : undefined;
    const base = {
      fieldId: field.id,
      final: result?.final ?? "not_researched",
      ...(got ? { delivered: got } : {}),
      ...(gold ? { gold } : {}),
    };
    const hasRight = Boolean(truth.right || truth.unclear);
    if (!got)
      return {
        ...base,
        outcome: hasRight ? "missed" : "gap",
        ...(truth.unclear ? { why: truth.unclear } : {}),
      };
    if (truth.right) return { ...base, outcome: sameValue(got, truth.right) ? "right" : "wrong" };
    if (truth.knownWrong && sameValue(got, truth.knownWrong))
      return { ...base, outcome: "wrong", why: "the value the checkers marked wrong" };
    return { ...base, outcome: "unjudged", why: truth.unclear ?? "no right value in the audit" };
  });
  const right = rows.filter((r) => r.outcome === "right").length;
  return {
    runDir,
    auditFile,
    planId,
    precision: { right, delivered: rows.filter((r) => r.delivered).length },
    coverage: {
      right,
      withRightValue: [...truths.values()].filter((t) => t.right || t.unclear).length,
    },
    wrongAcceptedAsConfirmed: rows.filter((r) => r.outcome === "wrong" && r.final === "confirmed")
      .length,
    unjudged: rows.filter((r) => r.outcome === "unjudged").length,
    rows,
  };
}

const fmt = (v?: Valued) => (v ? `${v.value}${v.unit ? ` ${v.unit}` : ""}` : "-");
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(0)}%` : "n/a");
export function printGold(g: GoldScore): void {
  console.log(`probe0 gold: ${g.runDir}\n  against ${g.auditFile} (plan ${g.planId})`);
  console.log(
    `  precision ${g.precision.right}/${g.precision.delivered} (${pct(g.precision.right, g.precision.delivered)}) of delivered values are right`
  );
  console.log(
    `  coverage  ${g.coverage.right}/${g.coverage.withRightValue} (${pct(g.coverage.right, g.coverage.withRightValue)}) of fields with a right value in the audit`
  );
  console.log(
    `  wrong accepted as confirmed: ${g.wrongAcceptedAsConfirmed}; delivered but unjudged (no right value in the audit): ${g.unjudged}`
  );
  const w = Math.max(...g.rows.map((r) => r.fieldId.length));
  console.log(
    `  ${"field".padEnd(w)}  ${"final".padEnd(10)} ${"delivered".padEnd(16)} ${"right value".padEnd(16)} outcome`
  );
  for (const r of g.rows) {
    console.log(
      `  ${r.fieldId.padEnd(w)}  ${r.final.padEnd(10)} ${fmt(r.delivered).padEnd(16)} ${fmt(r.gold).padEnd(16)} ${r.outcome}${r.why ? ` -- ${r.why}` : ""}`
    );
  }
}
