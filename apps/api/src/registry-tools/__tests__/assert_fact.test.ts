/**
 * Unit tests for the `assert_fact` registry tool — M3 (2026-05-22).
 *
 * Pinned behavior:
 *   - happy path: upserts entity + records fact with createdBy =
 *     `moe:<sessionId>` (provenance prefix is the load-bearing
 *     contract M3 relies on)
 *   - the three analyst predicates (analyst.note / analyst.tag /
 *     analyst.preference) all flow through
 *   - confidence defaults to 'high' when omitted
 *   - context_not_wired: missing db / userId / workspaceId / sessionId
 *     surfaces a structured ok:false
 *   - invalid_claim: knowledge layer's FactValidationError is mapped
 *     to a structured error with the original message preserved
 *   - assert_failed: other knowledge-layer failures (e.g. predicate
 *     not in the registry) get coded as assert_failed
 *
 * Behavior against a real Postgres (RLS + supersession + entity
 * dedupe) is covered by the knowledge-layer integration tests + the
 * D3 e2e against staging. Here we mock createWorkspaceKnowledge so
 * the test stays in-process.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

const upsertEntityMock = vi.fn();
const recordFactMock = vi.fn();

vi.mock("@simplesurface/knowledge", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@simplesurface/knowledge");
  return {
    ...actual,
    createWorkspaceKnowledge: () => ({
      upsertEntity: upsertEntityMock,
      recordFact: recordFactMock,
    }),
  };
});

vi.mock("../../db/with-rls.js", () => ({
  withRLS: async <T>(_db: unknown, _ctx: unknown, fn: (tx: unknown) => Promise<T>): Promise<T> =>
    fn({}),
}));

const { default: assertFactTool } = await import("../assert_fact.js");

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

function buildContext(overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  return {
    logger: silentLogger,
    userId: "user-test",
    workspaceId: "ws-test",
    sessionId: "session-test",
    requestId: "req-test",
    db: {} as unknown as ToolExecutionContext["db"],
    ...overrides,
  };
}

afterEach(() => {
  upsertEntityMock.mockReset();
  recordFactMock.mockReset();
});

describe("assert_fact — happy path", () => {
  it("upserts the entity + records a fact with `moe:<sessionId>` provenance", async () => {
    upsertEntityMock.mockResolvedValueOnce({
      id: "ent-1",
      workspaceId: "ws-test",
      type: "company",
      canonicalName: "Reliance",
    });
    recordFactMock.mockResolvedValueOnce({
      id: "fact-1",
      workspaceId: "ws-test",
      entityId: "ent-1",
      predicateId: "analyst.tag",
      claim: { kind: "competitor" },
      confidence: "high",
      validFrom: new Date(),
      createdBy: "moe:session-test",
      createdAt: new Date(),
    });
    const input = assertFactTool.schema.parse({
      entity_type: "company",
      entity_name: "Reliance",
      predicate_id: "analyst.tag",
      claim: { kind: "competitor" },
    });
    const result = (await assertFactTool.execute(input, buildContext())) as unknown as {
      output: { ok: boolean; fact_id: string; entity_id: string; predicate_id: string };
    };
    expect(result.output.ok).toBe(true);
    expect(result.output.fact_id).toBe("fact-1");
    expect(result.output.entity_id).toBe("ent-1");
    expect(result.output.predicate_id).toBe("analyst.tag");
    expect(upsertEntityMock).toHaveBeenCalledWith({
      type: "company",
      canonicalName: "Reliance",
    });
    expect(recordFactMock).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: "ent-1",
        predicateId: "analyst.tag",
        claim: { kind: "competitor" },
        sourceId: null,
        confidence: "high",
        createdBy: "moe:session-test",
      })
    );
  });

  it("defaults confidence to 'high' when omitted", async () => {
    upsertEntityMock.mockResolvedValueOnce({ id: "ent-1" });
    recordFactMock.mockResolvedValueOnce({ id: "fact-1" });
    const input = assertFactTool.schema.parse({
      entity_type: "company",
      entity_name: "Walmart",
      predicate_id: "analyst.note",
      claim: { text: "Walmart entered the quick-commerce space via the JioMart partnership." },
    });
    await assertFactTool.execute(input, buildContext());
    expect(recordFactMock).toHaveBeenCalledWith(expect.objectContaining({ confidence: "high" }));
  });

  it("honors caller-specified confidence", async () => {
    upsertEntityMock.mockResolvedValueOnce({ id: "ent-1" });
    recordFactMock.mockResolvedValueOnce({ id: "fact-1" });
    const input = assertFactTool.schema.parse({
      entity_type: "market",
      entity_name: "quick-commerce-india",
      predicate_id: "analyst.preference",
      claim: { priority: "low" },
      confidence: "low",
    });
    await assertFactTool.execute(input, buildContext());
    expect(recordFactMock).toHaveBeenCalledWith(expect.objectContaining({ confidence: "low" }));
  });
});

describe("assert_fact — defensive paths", () => {
  it("returns context_not_wired when db is missing", async () => {
    const ctx = buildContext({ db: undefined });
    const input = assertFactTool.schema.parse({
      entity_type: "company",
      entity_name: "X",
      predicate_id: "analyst.note",
      claim: { text: "anything" },
    });
    const result = (await assertFactTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("context_not_wired");
    expect(upsertEntityMock).not.toHaveBeenCalled();
    expect(recordFactMock).not.toHaveBeenCalled();
  });

  it("returns context_not_wired when sessionId is missing (needed for provenance prefix)", async () => {
    const ctx = buildContext({ sessionId: undefined });
    const input = assertFactTool.schema.parse({
      entity_type: "company",
      entity_name: "X",
      predicate_id: "analyst.note",
      claim: { text: "anything" },
    });
    const result = (await assertFactTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("context_not_wired");
  });

  it("maps FactValidationError to code='invalid_claim'", async () => {
    upsertEntityMock.mockResolvedValueOnce({ id: "ent-1" });
    recordFactMock.mockRejectedValueOnce(
      new Error("FactValidationError: claim.text: String must contain at least 3 character(s)")
    );
    const input = assertFactTool.schema.parse({
      entity_type: "company",
      entity_name: "X",
      predicate_id: "analyst.note",
      claim: { text: "xx" },
    });
    const result = (await assertFactTool.execute(input, buildContext())) as unknown as {
      output: { ok: boolean; code?: string; message?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_claim");
    expect(result.output.message).toMatch(/FactValidationError/);
  });

  it("maps generic knowledge-layer failures to code='assert_failed'", async () => {
    upsertEntityMock.mockResolvedValueOnce({ id: "ent-1" });
    recordFactMock.mockRejectedValueOnce(new Error("postgres connection lost"));
    const input = assertFactTool.schema.parse({
      entity_type: "company",
      entity_name: "X",
      predicate_id: "analyst.note",
      claim: { text: "valid text long enough" },
    });
    const result = (await assertFactTool.execute(input, buildContext())) as unknown as {
      output: { ok: boolean; code?: string; message?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("assert_failed");
    expect(result.output.message).toMatch(/postgres connection lost/);
  });
});

describe("assert_fact — schema validation", () => {
  it("rejects unknown predicate ids", () => {
    expect(() =>
      assertFactTool.schema.parse({
        entity_type: "company",
        entity_name: "X",
        predicate_id: "market.tam.value",
        claim: {},
      })
    ).toThrow();
  });

  it("rejects unknown entity types", () => {
    expect(() =>
      assertFactTool.schema.parse({
        entity_type: "geography",
        entity_name: "India",
        predicate_id: "analyst.note",
        claim: { text: "valid text long enough" },
      })
    ).toThrow();
  });

  it("rejects empty entity names", () => {
    expect(() =>
      assertFactTool.schema.parse({
        entity_type: "company",
        entity_name: "",
        predicate_id: "analyst.note",
        claim: { text: "valid text long enough" },
      })
    ).toThrow();
  });

  it("accepts all three analyst predicates", () => {
    for (const predicateId of ["analyst.note", "analyst.tag", "analyst.preference"]) {
      expect(() =>
        assertFactTool.schema.parse({
          entity_type: "company",
          entity_name: "X",
          predicate_id: predicateId,
          claim: {}, // claim shape validated downstream
        })
      ).not.toThrow();
    }
  });
});
