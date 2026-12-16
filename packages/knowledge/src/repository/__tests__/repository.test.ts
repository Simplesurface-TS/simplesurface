/**
 * Repository — error semantics + factory shape.
 *
 * Full bitemporal round-trips against a real Postgres land in the
 * Phase 1 D3 e2e suite (tests/e2e/sprint-16-foundation.spec.ts) where
 * RLS isolation can be exercised end-to-end against staging Cloud SQL.
 * This unit-test surface only covers behaviors that can be exercised
 * without a live DB:
 *   - PredicateNotFoundError thrown when recordFact gets an unknown id
 *   - FactValidationError thrown when claim fails Zod validation
 *   - Factory function returns an object with the documented surface
 */

import { describe, expect, it } from "vitest";

import { createWorkspaceKnowledge, FactValidationError, PredicateNotFoundError } from "../index.js";

// Minimal stub — the predicate-not-found path doesn't reach the DB
// layer (it throws BEFORE the first SELECT/INSERT). The validation-
// error path also bails before any SQL is built.
function stubDb(): never {
  // The proxy only exists to satisfy the type system; any property
  // access throws so we catch unintended DB calls in the test.
  return new Proxy(
    {},
    {
      get() {
        throw new Error("db_should_not_be_called_in_unit_test");
      },
    }
  ) as never;
}

describe("createWorkspaceKnowledge", () => {
  it("returns an object exposing the documented surface", () => {
    const knowledge = createWorkspaceKnowledge({
      db: stubDb(),
      workspaceId: "00000000-0000-0000-0000-000000000001",
    });
    // Shape check; calling these against the stub would throw, so we
    // only verify presence + callable.
    expect(typeof knowledge.getEntity).toBe("function");
    expect(typeof knowledge.listEntities).toBe("function");
    expect(typeof knowledge.upsertEntity).toBe("function");
    expect(typeof knowledge.getFacts).toBe("function");
    expect(typeof knowledge.recordFact).toBe("function");
    expect(typeof knowledge.invalidateFact).toBe("function");
    expect(typeof knowledge.getSupersessionChain).toBe("function");
    expect(typeof knowledge.getAssumption).toBe("function");
    expect(typeof knowledge.recordAssumption).toBe("function");
    expect(typeof knowledge.recordSource).toBe("function");
    expect(typeof knowledge.getSource).toBe("function");
    expect(typeof knowledge.findOrCreateSourceByUrl).toBe("function");
  });
});

describe("recordFact validation gates", () => {
  it("throws PredicateNotFoundError for unknown predicate id (BEFORE any DB call)", async () => {
    const knowledge = createWorkspaceKnowledge({
      db: stubDb(),
      workspaceId: "00000000-0000-0000-0000-000000000001",
    });
    await expect(
      knowledge.recordFact({
        entityId: "00000000-0000-0000-0000-000000000002",
        predicateId: "market.does_not_exist",
        claim: { foo: "bar" },
        sourceId: null,
        confidence: "med",
        validFrom: "2025-04-01T00:00:00Z",
        createdBy: "test:unit",
      })
    ).rejects.toThrow(PredicateNotFoundError);
  });

  it("throws FactValidationError when claim doesn't match the predicate's Zod schema (BEFORE any DB call)", async () => {
    const knowledge = createWorkspaceKnowledge({
      db: stubDb(),
      workspaceId: "00000000-0000-0000-0000-000000000001",
    });
    // market.tam.value expects MoneyValue shape; passing a bare string
    // should fail Zod validation.
    await expect(
      knowledge.recordFact({
        entityId: "00000000-0000-0000-0000-000000000002",
        predicateId: "market.tam.value",
        claim: "not a money value at all",
        sourceId: null,
        confidence: "med",
        validFrom: "2025-04-01T00:00:00Z",
        createdBy: "test:unit",
      })
    ).rejects.toThrow(FactValidationError);
  });

  it("FactValidationError exposes structured issue path/message", async () => {
    const knowledge = createWorkspaceKnowledge({
      db: stubDb(),
      workspaceId: "00000000-0000-0000-0000-000000000001",
    });
    try {
      await knowledge.recordFact({
        entityId: "00000000-0000-0000-0000-000000000002",
        predicateId: "competitor.founding_year",
        claim: { year: -5 }, // year must be >= 1800
        sourceId: null,
        confidence: "med",
        validFrom: "2025-04-01T00:00:00Z",
        createdBy: "test:unit",
      });
      throw new Error("expected FactValidationError");
    } catch (err) {
      expect(err).toBeInstanceOf(FactValidationError);
      const fve = err as FactValidationError;
      expect(fve.predicateId).toBe("competitor.founding_year");
      expect(fve.issues.length).toBeGreaterThan(0);
      expect(fve.issues[0]?.path).toContain("year");
    }
  });
});
