/**
 * Predicate registry — fixture validation.
 *
 * Every predicate definition ships with 2-3 worked-example fixtures
 * (per spec §8). This test asserts the predicate's `claimSchema`
 * accepts each fixture. If a fixture fails validation, either the
 * fixture is wrong or the schema is wrong — both are bugs to surface
 * at unit-test time, not at runtime.
 *
 * Also asserts boot-time uniqueness invariants: every predicate id
 * is unique across the registry; every predicate's `version` is a
 * positive integer; `appliesTo` is non-empty.
 */

import { describe, expect, it } from "vitest";

import { ALL_PREDICATES, predicateRegistry } from "../_index.js";

describe("predicate registry", () => {
  it("contains the 44 predicates currently registered", () => {
    // 12 market + 13 competitor + 5 swot + 8 forecast + 3 research = 41 (skill-owned)
    // + 3 analyst (M3 2026-05-22: analyst.note / analyst.tag / analyst.preference) = 44.
    expect(ALL_PREDICATES.length).toBe(44);
  });

  it("every predicate id is globally unique (boot-time invariant)", () => {
    const ids = ALL_PREDICATES.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("registry Map matches the array (every id resolvable)", () => {
    for (const p of ALL_PREDICATES) {
      expect(predicateRegistry.get(p.id)).toBe(p);
    }
  });

  it("every predicate has a positive integer version + non-empty appliesTo", () => {
    for (const p of ALL_PREDICATES) {
      expect(p.version, `${p.id} version`).toBeGreaterThanOrEqual(1);
      expect(Number.isInteger(p.version), `${p.id} version is integer`).toBe(true);
      expect(p.appliesTo.length, `${p.id} appliesTo non-empty`).toBeGreaterThan(0);
    }
  });

  it("every predicate has at least one fixture", () => {
    for (const p of ALL_PREDICATES) {
      expect(p.fixtures.length, `${p.id} has fixtures`).toBeGreaterThan(0);
    }
  });

  it("every predicate's claimSchema accepts every one of its fixtures", () => {
    for (const p of ALL_PREDICATES) {
      for (let i = 0; i < p.fixtures.length; i += 1) {
        const fixture = p.fixtures[i];
        const result = p.claimSchema.safeParse(fixture);
        if (!result.success) {
          throw new Error(
            `predicate ${p.id} fixture #${i} failed validation: ${result.error.issues
              .map((iss) => `${iss.path.join(".")}: ${iss.message}`)
              .join("; ")}`
          );
        }
      }
    }
  });

  it("supersedingPolicy is one of auto|manual|append-only", () => {
    const allowed = new Set(["auto", "manual", "append-only"]);
    for (const p of ALL_PREDICATES) {
      expect(allowed.has(p.supersedingPolicy), `${p.id} policy ${p.supersedingPolicy}`).toBe(true);
    }
  });

  it("swot.* predicates require non-empty supporting_fact_ids (spec §5.3)", () => {
    const swotIds = ["swot.strength", "swot.weakness", "swot.opportunity", "swot.threat"];
    for (const id of swotIds) {
      const p = predicateRegistry.get(id);
      expect(p, `${id} exists`).toBeDefined();
      // Empty supporting_fact_ids must be rejected
      const emptyArrayClaim = {
        statement: "Test statement long enough",
        supporting_fact_ids: [],
        magnitude: "high" as const,
      };
      const result = p!.claimSchema.safeParse(emptyArrayClaim);
      expect(result.success, `${id} rejects empty supporting_fact_ids`).toBe(false);
    }
  });
});
