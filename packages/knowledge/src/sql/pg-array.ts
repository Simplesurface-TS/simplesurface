/**
 * Postgres array binding helpers.
 *
 * Sprint 16 Phase 2 D3 cycle 1 (post-PR-#18) audit fix.
 *
 * # Why this module exists
 *
 * `postgres-js` (the driver Drizzle uses for the runtime DB connection)
 * binds JS arrays as **row composite (`record`) values** by default —
 * NOT as typed PG arrays. Combined with Drizzle's `sql` template tag,
 * the consequence is:
 *
 *   sql`SELECT ${jsArr}::text[]`     // FAILS: cannot cast type record to text[]
 *   sql`... = ANY(${jsArr})`         // FAILS in many positions (no inference context)
 *   sql`text_col || ${jsArr}::text[]` // FAILS for empty []
 *
 * This shows up at every site that:
 *   - passes a JS array as a parameter
 *   - relies on `::text[]` (or `::int[]`, etc.) to "fix" the type
 *
 * The cast `record::text[]` is invalid in PostgreSQL — there is no
 * coercion path from a row composite to an array. The cast only
 * "works" when the surrounding query gives PG enough context to
 * pick the type before the parameter is bound (e.g. the LHS of `||`
 * is itself a `text[]` column AND the array is non-empty). Empty
 * arrays + free-standing positions fall outside that fragile window
 * and the bug fires.
 *
 * # The fix
 *
 * Serialize the JS array to a PG array LITERAL string in JS
 * (`'{"foo","bar"}'`), bind it as a `text` parameter, then cast it
 * with `::text[]` server-side. PG's `text → text[]` cast invokes
 * `array_in()`, which parses the literal correctly. This works
 * uniformly for empty (`'{}'`), single, multi, and special-character
 * input.
 *
 * The pattern was discovered during D3 cycle 1 retry #12 boot crash
 * for `predicates.applies_to` ("malformed array literal: market" on
 * param $4). It was applied locally in `apps/api/src/db/seed-
 * predicates.ts:69-71` but NOT promoted to a reusable helper — so
 * the next site (`workspace_entities.aliases` in the repository's
 * upsert path) re-created the same bug at a higher level. This
 * module promotes the pattern to a shared helper so future call
 * sites cannot re-create it.
 *
 * # Why it's the long-term fix
 *
 *  1. The signature `(items: readonly string[])` makes call sites
 *     express their intent at the type level — there is no path
 *     where you "forgot to cast" or "forgot to handle empty".
 *  2. The empty-array case is explicit (`'{}'::text[]` is a typed
 *     literal, not a parametric inference).
 *  3. Special characters (quotes, backslashes, commas) are escaped
 *     uniformly here — call sites don't need to think about them.
 *  4. Unit-tested against the failure modes that bit production
 *     (empty array; single item; multi; special-char content);
 *     a regression in the helper trips the suite immediately,
 *     not 13 minutes into a D3 e2e run.
 *
 * # When to use
 *
 *   - Anywhere a JS string array needs to land as `text[]` in a
 *     drizzle `sql` template fragment: ANY(...), `||` concat,
 *     UNNEST(...), VALUES(...), etc.
 *   - Currently scoped to `text[]`. Future variants for `int[]`,
 *     `uuid[]`, `jsonb[]` follow the same pattern but with
 *     element-level escaping appropriate to each PG type.
 */

import { sql, type SQL } from "drizzle-orm";

/**
 * Format a JS string array as a PostgreSQL array LITERAL string.
 *
 * Returns the literal SHAPE only (e.g. `{"foo","bar"}` or `{}`); the
 * caller binds it as a parameter and applies `::text[]` server-side.
 * Exposed separately from `toTextArray` so unit tests can assert the
 * literal shape directly without spinning up a SQL evaluator.
 *
 * Escaping rules (per PostgreSQL array I/O grammar):
 *   - Wrap each element in double quotes
 *   - Escape backslash → `\\`
 *   - Escape double quote → `\"`
 *
 * Empty input → `{}` (the canonical empty PG array literal).
 *
 * Note: this function does NOT validate the array element type.
 * Callers passing non-string elements will get JS coercion (which
 * may produce surprising literals); the public surface is typed
 * `readonly string[]` to make that contract explicit.
 */
export function toPgArrayLiteral(items: readonly string[]): string {
  const escaped = items.map((s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
  return `{${escaped.join(",")}}`;
}

/**
 * Drizzle SQL fragment: bind a JS string array as a PostgreSQL
 * `text[]` value via the literal-text-parameter route.
 *
 * Use anywhere a JS array needs to participate in PG array
 * operations (`ANY`, `||`, `UNNEST`, etc.). Replaces the
 * brittle `${jsArr}::text[]` parameter-cast pattern.
 *
 * Examples:
 *
 *   // ANY() — confidence filter
 *   sql`${col} = ANY(${toTextArray(allowed)})`
 *
 *   // UNNEST + concat (additive merge of column + new items)
 *   sql`(SELECT ARRAY_AGG(DISTINCT a) FROM
 *        UNNEST(${col} || ${toTextArray(extra)}) AS a)`
 *
 *   // Empty input is safe and returns `'{}'::text[]`:
 *   sql`${col} = ANY(${toTextArray([])})`  // valid
 */
export function toTextArray(items: readonly string[]): SQL {
  return sql`${toPgArrayLiteral(items)}::text[]`;
}
