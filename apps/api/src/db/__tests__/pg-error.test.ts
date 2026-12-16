import { describe, it, expect } from "vitest";
import { pgErrorCode, pgErrorField, isPgError, isUniqueViolation } from "../pg-error.js";

/**
 * Regression guard for the drizzle-orm error-wrapping footgun.
 *
 * postgres-js raises a `PostgresError` with SQLSTATE on a top-level
 * `.code`. drizzle-orm (>= 0.36, our 0.45.2) wraps query-builder
 * failures in a `DrizzleQueryError` whose `.code` is undefined and whose
 * `.cause` is the PostgresError. Every unique/RLS predicate that read
 * `.code` directly silently broke. These helpers walk `.cause`; the
 * "wrapped" cases below are the ones a direct `.code` read would miss.
 */

// Raw postgres-js shape (e.g. from a `sql\`...\`` template call — NOT wrapped).
const rawUnique = { code: "23505", constraint_name: "users_email_unique" };

// drizzle-orm DrizzleQueryError shape: no top-level code, real error on `.cause`.
const wrappedUnique = {
  name: "DrizzleQueryError",
  message: 'Failed query: insert into "users" ...',
  code: undefined,
  cause: { code: "23505", constraint_name: "users_email_unique" },
};

const wrappedRls = {
  name: "DrizzleQueryError",
  message: "Failed query: insert into ...",
  cause: { code: "42501" },
};

describe("pgErrorCode / pgErrorField", () => {
  it("reads the code off a raw PostgresError", () => {
    expect(pgErrorCode(rawUnique)).toBe("23505");
  });
  it("unwraps the code from a drizzle DrizzleQueryError .cause", () => {
    expect(pgErrorCode(wrappedUnique)).toBe("23505");
  });
  it("reads constraint_name off the wrapped cause too", () => {
    expect(pgErrorField(wrappedUnique, "constraint_name")).toBe("users_email_unique");
  });
  it("walks more than one cause level", () => {
    const doubleWrapped = { cause: { cause: { code: "42501" } } };
    expect(pgErrorCode(doubleWrapped)).toBe("42501");
  });
  it("returns undefined for non-errors / no code", () => {
    expect(pgErrorCode(null)).toBeUndefined();
    expect(pgErrorCode("boom")).toBeUndefined();
    expect(pgErrorCode({ message: "no code here" })).toBeUndefined();
  });
  it("does not loop forever on a self-referential cause", () => {
    const cyclic: Record<string, unknown> = { message: "x" };
    cyclic.cause = cyclic;
    expect(pgErrorCode(cyclic)).toBeUndefined();
  });
});

describe("isPgError / isUniqueViolation", () => {
  it("matches code on both raw and wrapped errors", () => {
    expect(isPgError(rawUnique, "23505")).toBe(true);
    expect(isPgError(wrappedUnique, "23505")).toBe(true);
    expect(isPgError(wrappedRls, "42501")).toBe(true);
  });
  it("optionally requires a matching constraint_name (wrapped)", () => {
    expect(isUniqueViolation(wrappedUnique, "users_email_unique")).toBe(true);
    expect(isUniqueViolation(wrappedUnique, "some_other_constraint")).toBe(false);
  });
  it("is false for a different code", () => {
    expect(isUniqueViolation(wrappedRls)).toBe(false);
    expect(isPgError(rawUnique, "42501")).toBe(false);
  });
});
