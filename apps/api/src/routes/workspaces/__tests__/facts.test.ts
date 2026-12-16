/**
 * POST /workspaces/:wsid/facts/:factId/reconcile — Sprint 16 §3.12.
 *
 * Unit-tests the public response formatter `formatFactForApi`.
 * The route handler's auth + RLS + recordFact integration paths are
 * exercised by the D3 e2e gate against staging — same precedent as
 * §3.11's workspace-sources route (Sprint 17 brings up route harness
 * scaffolding).
 *
 * What this test guards:
 *   - snake_case ↔ camelCase rename
 *   - ISO timestamp serialization for valid_from / valid_to /
 *     invalid_at / created_at (with null preservation for the
 *     nullable temporal fields)
 *   - supersedes_fact_id passthrough (the bi-temporal chain link)
 *   - created_by passthrough (the analyst-vs-skill audit anchor)
 *   - claim jsonb passthrough across predicate-shape variations
 */

import { describe, expect, it } from "vitest";

import { formatFactForApi } from "../facts.js";

const BASE = {
  id: "fact-uuid-1",
  workspaceId: "ws-1",
  entityId: "entity-1",
  predicateId: "market.tam",
  predicateVersion: 1,
  sourceId: "src-1",
  confidence: "med" as const,
  validFrom: new Date("2026-04-15T10:30:00.000Z"),
  validTo: null as Date | null,
  invalidAt: null as Date | null,
  supersedesFactId: null as string | null,
  createdBy: "skill_run:abc",
  provenance: null as string | null,
  derivation: null as unknown,
  createdAt: new Date("2026-04-15T10:30:00.000Z"),
};

describe("formatFactForApi", () => {
  it("renames camelCase DB fields to snake_case API fields", () => {
    const r = formatFactForApi({
      ...BASE,
      claim: { value: 14000000000, currency: "USD" },
    });
    expect(r).toMatchObject({
      id: "fact-uuid-1",
      workspace_id: "ws-1",
      entity_id: "entity-1",
      predicate_id: "market.tam",
      predicate_version: 1,
      source_id: "src-1",
      confidence: "med",
      supersedes_fact_id: null,
      created_by: "skill_run:abc",
    });
  });

  it("serializes valid_from + created_at to ISO strings", () => {
    const r = formatFactForApi({
      ...BASE,
      claim: {},
    });
    expect(r.valid_from).toBe("2026-04-15T10:30:00.000Z");
    expect(r.created_at).toBe("2026-04-15T10:30:00.000Z");
    expect(typeof r.valid_from).toBe("string");
  });

  it("serializes valid_to to ISO when present, null when null", () => {
    const withValidTo = formatFactForApi({
      ...BASE,
      claim: {},
      validTo: new Date("2026-05-01T00:00:00.000Z"),
    });
    expect(withValidTo.valid_to).toBe("2026-05-01T00:00:00.000Z");

    const withoutValidTo = formatFactForApi({ ...BASE, claim: {}, validTo: null });
    expect(withoutValidTo.valid_to).toBeNull();
  });

  it("serializes invalid_at to ISO when present, null when null", () => {
    const withInvalid = formatFactForApi({
      ...BASE,
      claim: {},
      invalidAt: new Date("2026-04-20T08:00:00.000Z"),
    });
    expect(withInvalid.invalid_at).toBe("2026-04-20T08:00:00.000Z");

    const withoutInvalid = formatFactForApi({ ...BASE, claim: {}, invalidAt: null });
    expect(withoutInvalid.invalid_at).toBeNull();
  });

  it("preserves supersedes_fact_id when set (the chain link)", () => {
    const r = formatFactForApi({
      ...BASE,
      claim: {},
      supersedesFactId: "prior-fact-uuid",
    });
    expect(r.supersedes_fact_id).toBe("prior-fact-uuid");
  });

  it("preserves user vs skill_run created_by encoding (audit anchor)", () => {
    const userOverride = formatFactForApi({
      ...BASE,
      claim: {},
      createdBy: "user:joshua@simplesurface.com",
    });
    expect(userOverride.created_by).toBe("user:joshua@simplesurface.com");

    const skillRecord = formatFactForApi({
      ...BASE,
      claim: {},
      createdBy: "skill_run:01234567-89ab-cdef-0123-456789abcdef",
    });
    expect(skillRecord.created_by).toMatch(/^skill_run:/);
  });

  it("preserves null source_id (override path produces source-less facts)", () => {
    const r = formatFactForApi({
      ...BASE,
      claim: {},
      sourceId: null,
    });
    expect(r.source_id).toBeNull();
  });

  describe("preserves claim jsonb across predicate variations", () => {
    it("market.tam money + period claim", () => {
      const claim = {
        value: { amountUsd: 14_000_000_000, currency: "USD" },
        period: { fy: 2024, geography: "IN" },
      };
      const r = formatFactForApi({ ...BASE, predicateId: "market.tam", claim });
      expect(r.claim).toEqual(claim);
    });

    it("forecast.scenario.value claim shape", () => {
      const claim = {
        scenario: "bear",
        value: { amountUsd: 5_500_000_000, currency: "USD" },
        drivers: ["weakness:Pricing", "threat:Reg"],
      };
      const r = formatFactForApi({ ...BASE, predicateId: "forecast.scenario.value", claim });
      expect(r.claim).toEqual(claim);
    });

    it("override note rides on claim under _overrideNote (Phase 1 audit trail)", () => {
      const claim = {
        value: { amountUsd: 8_000_000_000, currency: "USD" },
        _overrideNote: "Used Q1 board pack figures over Reuters estimate",
      };
      const r = formatFactForApi({ ...BASE, claim });
      expect(r.claim).toEqual(claim);
    });
  });
});
