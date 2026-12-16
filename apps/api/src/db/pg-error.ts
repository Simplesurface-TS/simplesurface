/**
 * Postgres error-code extraction that survives drizzle-orm wrapping.
 *
 * # The problem
 *
 * postgres-js raises a `PostgresError` whose SQLSTATE lives on a
 * top-level `.code` (e.g. `"23505"` unique-violation, `"42501"`
 * insufficient-privilege / RLS WITH CHECK). Pre-wrap, callers read
 * `err.code` directly.
 *
 * drizzle-orm (>= 0.36, and our pinned 0.45.2) now wraps every query
 * failure in a `DrizzleQueryError` whose `.code` is `undefined` and
 * whose `.cause` is the original `PostgresError`. So `err.code ===
 * "23505"` silently became `undefined === "23505"` → `false` for every
 * insert/update/delete that goes through the query builder. Every
 * unique-violation / RLS predicate that read `.code` directly is
 * therefore broken on current main (idempotency guards degrade to 500s;
 * the Clerk email re-link path throws instead of re-linking).
 *
 * These helpers walk the `.cause` chain so the SQLSTATE is found whether
 * the error is raw (`sql\`...\`` template calls, which are NOT wrapped)
 * or drizzle-wrapped (query-builder calls). Bounded depth keeps it
 * resilient to future nesting without risking a cycle.
 */

const MAX_CAUSE_DEPTH = 5;

/**
 * Walk `err` and its `.cause` chain (bounded) and return the first
 * string value of `field`. Used for SQLSTATE `code` and
 * `constraint_name`, both of which postgres-js sets on the same
 * `PostgresError` object.
 */
export function pgErrorField(err: unknown, field: "code" | "constraint_name"): string | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && cur && typeof cur === "object"; depth++) {
    const value = (cur as Record<string, unknown>)[field];
    if (typeof value === "string") return value;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/** The Postgres SQLSTATE, unwrapped from any drizzle `DrizzleQueryError`. */
export function pgErrorCode(err: unknown): string | undefined {
  return pgErrorField(err, "code");
}

/**
 * True when `err` (raw or drizzle-wrapped) is a Postgres error with the
 * given SQLSTATE. Optionally also require a matching `constraint_name`
 * (postgres-js populates it on unique / FK / check violations).
 */
export function isPgError(err: unknown, code: string, constraintName?: string): boolean {
  if (pgErrorField(err, "code") !== code) return false;
  if (constraintName !== undefined) return pgErrorField(err, "constraint_name") === constraintName;
  return true;
}

/** Postgres SQLSTATE 23505 — unique_violation. */
export function isUniqueViolation(err: unknown, constraintName?: string): boolean {
  return isPgError(err, "23505", constraintName);
}
