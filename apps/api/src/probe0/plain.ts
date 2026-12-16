// "What code checked, in plain words" (section 11's own example: "year matches", "region not stated
// in the sentence"): a pick's per-dimension state as short phrases, in a fixed order. Shared by the
// review page (audit.ts) and the value evidence a run logs (run.ts), so both say the same thing.
import type { Dim, DimState, PlanField } from "./types.js";

const DIM_WORDS: Record<Dim, (field: PlanField) => string> = {
  period: (f) =>
    f.granularity === "quarter"
      ? "quarter"
      : f.granularity === "fiscal_year"
        ? "fiscal year"
        : "year",
  region: () => "region",
  entity: () => "trade direction",
  measure: () => "right kind of number (level, share, growth or price)",
  sign: () => "direction (up or down)",
  unit: () => "unit",
  currency: () => "currency",
};
const DIM_ORDER: Dim[] = ["period", "region", "entity", "measure", "sign", "unit", "currency"];

export function describeDims(dims: Record<Dim, DimState> | undefined, field: PlanField): string[] {
  if (!dims) return [];
  const out: string[] = [];
  for (const dim of DIM_ORDER) {
    const state = dims[dim];
    if (!state || state === "n/a") continue;
    const word = DIM_WORDS[dim](field);
    if (state === "ok") out.push(`${word} matches`);
    else if (state === "absent") out.push(`${word} not stated in the sentence`);
    else if (state === "ambiguous") out.push(`${word} unclear in the sentence`);
    else if (state === "mismatch") out.push(`${word} does not match`);
  }
  return out;
}

/** Only what is in doubt (not "matches"), for a flagged value's "why". */
export function describeDoubts(
  dims: Record<Dim, DimState> | undefined,
  field: PlanField
): string[] {
  return describeDims(dims, field).filter((d) => !d.endsWith(" matches"));
}
