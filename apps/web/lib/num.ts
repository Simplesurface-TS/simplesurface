/**
 * Numeric coercion helpers for UI formatters.
 *
 * # Why this exists
 *
 * Admin cost/usage dashboards format dollar amounts that come straight
 * from aggregate SQL (`SUM(cost_usd)`, `AVG(cost_usd)`, …). Those
 * aggregates return `NULL` for empty groups — e.g. an average cost over
 * a window with zero costed runs, or a top-skills row whose runs never
 * reached a costed terminal state. Over the wire `NULL` arrives as
 * `null`, and a few code paths can also surface `undefined`/`NaN`.
 *
 * The formatters were typed `(value: number)` and called
 * `value.toFixed(...)` / `value.toLocaleString(...)` directly, so a
 * `null`/`undefined` blew up the render (or printed `$NaN` / a blank
 * `$`). `toFiniteNumber` is the single, tested guard those formatters
 * run their input through first, so a missing/non-finite amount renders
 * as the fallback (`$0`) instead of crashing or showing blank.
 */

/**
 * Coerce an unknown value to a finite number, falling back when it is
 * `null`, `undefined`, `NaN`, `±Infinity`, or a non-numeric string.
 *
 * Numeric strings (e.g. Postgres `numeric` columns serialized as
 * `"0.0184"`) are parsed. Everything else returns `fallback`.
 *
 * @param value    The raw value (often a possibly-null SQL aggregate).
 * @param fallback Returned when `value` is not a finite number. Default `0`.
 */
export function toFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}
