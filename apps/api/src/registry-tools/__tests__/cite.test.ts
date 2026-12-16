/**
 * Phase 1a — cite-only-retrieved enforcement unit tests.
 *
 * Pins the enforcement contract behind TRUST_LABELING:
 *   - flag OFF → today's blind-persist behaviour (all ids kept).
 *   - flag ON, registry covers all → kept, no DB query (registry is enough).
 *   - flag ON, registry misses but moe_sources has it → kept (cross-turn).
 *   - flag ON, neither has it → dropped + the model is steered.
 *   - flag ON, DB lookup throws → the unverified remainder is KEPT (the
 *     never-false-drop guarantee).
 *   - flag ON but no registry AND no db → can't validate → kept (no enforcement).
 *
 * withRLS is mocked pass-through with a stub tx that serves both the
 * source-lookup SELECT and the citations INSERT; the insert values are
 * captured so we can assert exactly which ids were persisted.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

// Module-level test controls the withRLS stub reads.
let selectRows: Array<{ sourceId: string }> = [];
let selectCalls = 0;
let insertedValues: Array<{ sourceId: string }> | null = null;
let throwOnSelect = false;

// Redesign PR-8 — cite now auto-pins the cited evidence (its own DB write,
// tested in pin-cited-sources.test.ts). Stub it here so the enforcement
// assertions (selectCalls / insertedValues) stay focused on enforcement.
vi.mock("../../lib/pin-cited-sources.js", () => ({
  pinCitedChatSources: async () => {},
}));

vi.mock("../../db/with-rls.js", () => ({
  withRLS: async <T>(_db: unknown, _ctx: unknown, fn: (tx: unknown) => Promise<T>): Promise<T> => {
    const tx = {
      select: () => ({
        from: () => ({
          where: () => {
            selectCalls += 1;
            if (throwOnSelect) throw new Error("db blip");
            return Promise.resolve(selectRows);
          },
        }),
      }),
      insert: () => ({
        values: (v: Array<{ sourceId: string }>) => {
          insertedValues = v;
          return { onConflictDoNothing: () => Promise.resolve(undefined) };
        },
      }),
    };
    return fn(tx as unknown as Parameters<typeof fn>[0]);
  },
}));

const { default: citeTool } = await import("../cite.js");

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

function buildContext(overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  return {
    logger: silentLogger,
    userId: "user-1",
    workspaceId: "ws-1",
    sessionId: "sess-1",
    currentToolUseId: "tu-cite-1",
    db: {} as unknown as ToolExecutionContext["db"],
    state: { sources: { has: (id: string) => registrySet.has(id) } },
    ...overrides,
  };
}

let registrySet = new Set<string>();

beforeEach(() => {
  selectRows = [];
  selectCalls = 0;
  insertedValues = null;
  throwOnSelect = false;
  registrySet = new Set<string>();
  delete process.env.TRUST_LABELING;
  delete process.env.MOE_ONE_SOURCE_PER_CITE;
});

afterEach(() => {
  delete process.env.TRUST_LABELING;
  delete process.env.MOE_ONE_SOURCE_PER_CITE;
  vi.clearAllMocks();
});

describe("cite — flag OFF (today's behaviour)", () => {
  it("keeps all source_ids and persists them blindly, no source lookup", async () => {
    registrySet = new Set(["s1"]); // registry has only s1, but flag is off
    const res = await citeTool.execute(
      { claim: "BEVs reached 18% in 2024.", source_ids: ["s1", "s9"] },
      buildContext()
    );
    expect(res.resultForClaude).toEqual({ ok: true });
    expect(res.output.cited_source_ids).toEqual(["s1", "s9"]);
    expect(selectCalls).toBe(0); // no enforcement → no lookup
    expect(insertedValues?.map((v) => v.sourceId)).toEqual(["s1", "s9"]);
  });
});

describe("cite — flag ON (enforcement)", () => {
  beforeEach(() => {
    process.env.TRUST_LABELING = "1";
  });

  it("keeps ids the registry has WITHOUT a DB lookup", async () => {
    registrySet = new Set(["s1", "s2"]);
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s1", "s2"] },
      buildContext()
    );
    expect(res.resultForClaude).toEqual({ ok: true });
    expect(res.output.cited_source_ids).toEqual(["s1", "s2"]);
    expect(selectCalls).toBe(0); // registry covered everything
    expect(insertedValues?.map((v) => v.sourceId)).toEqual(["s1", "s2"]);
  });

  it("keeps a cross-turn id the registry misses but moe_sources has", async () => {
    registrySet = new Set(["s1"]);
    selectRows = [{ sourceId: "s2" }]; // s2 persisted in a prior turn
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s1", "s2"] },
      buildContext()
    );
    expect(selectCalls).toBe(1);
    expect(res.resultForClaude).toEqual({ ok: true });
    expect(res.output.cited_source_ids).toEqual(["s1", "s2"]);
    expect(insertedValues?.map((v) => v.sourceId)).toEqual(["s1", "s2"]);
  });

  it("drops a fabricated id (registry + db both miss) and steers the model", async () => {
    registrySet = new Set(["s1"]);
    selectRows = []; // s9 not in moe_sources either
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s1", "s9"] },
      buildContext()
    );
    expect(res.output.cited_source_ids).toEqual(["s1"]);
    expect(res.resultForClaude.ok).toBe(true); // s1 still cited
    expect(res.resultForClaude.dropped).toEqual(["s9"]);
    expect(res.resultForClaude.note).toMatch(/not returned by web_search|never invent/i);
    // Only the resolved id was persisted.
    expect(insertedValues?.map((v) => v.sourceId)).toEqual(["s1"]);
  });

  it("ok:false when ALL cited ids are fabricated (nothing persisted)", async () => {
    registrySet = new Set();
    selectRows = [];
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s8", "s9"] },
      buildContext()
    );
    expect(res.output.cited_source_ids).toEqual([]);
    expect(res.resultForClaude.ok).toBe(false);
    expect(res.resultForClaude.dropped).toEqual(["s8", "s9"]);
    expect(insertedValues).toBeNull(); // persistCitations no-ops on empty
  });

  it("NEVER false-drops: a DB-lookup error keeps the unverified remainder", async () => {
    registrySet = new Set(["s1"]);
    throwOnSelect = true; // db blip while checking s2
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s1", "s2"] },
      buildContext()
    );
    expect(res.output.cited_source_ids).toEqual(["s1", "s2"]); // s2 kept despite the blip
    expect(res.resultForClaude).toEqual({ ok: true });
    expect(insertedValues?.map((v) => v.sourceId)).toEqual(["s1", "s2"]);
  });

  it("registry present but NO db: a registry-miss is KEPT (db check not authoritative)", async () => {
    // registry has s1; s5 is missed; with no db the absence can't be confirmed,
    // so s5 must be kept (never drop on a non-authoritative check).
    registrySet = new Set(["s1"]);
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s1", "s5"] },
      buildContext({ db: undefined })
    );
    expect(res.output.cited_source_ids).toEqual(["s1", "s5"]);
    expect(res.resultForClaude).toEqual({ ok: true });
    expect(selectCalls).toBe(0); // no db → no lookup
  });

  it("does not enforce when neither a registry nor a db is available", async () => {
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s7"] },
      buildContext({ state: undefined, db: undefined })
    );
    expect(res.resultForClaude).toEqual({ ok: true });
    expect(res.output.cited_source_ids).toEqual(["s7"]);
    expect(selectCalls).toBe(0);
  });
});

describe("cite — F-2 one source per cite (MOE_ONE_SOURCE_PER_CITE)", () => {
  it("flag OFF: a multi-source cite keeps every id (today's behaviour)", async () => {
    // Trust enforcement off too → resolution keeps all input ids.
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s1", "s2", "s3"] },
      buildContext()
    );
    expect(res.output.cited_source_ids).toEqual(["s1", "s2", "s3"]);
    expect(insertedValues?.map((v) => v.sourceId)).toEqual(["s1", "s2", "s3"]);
  });

  it("flag ON: keeps only the first citable id, drops the rest into a steer note", async () => {
    process.env.MOE_ONE_SOURCE_PER_CITE = "1";
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s1", "s2", "s3"] },
      buildContext()
    );
    expect(res.output.cited_source_ids).toEqual(["s1"]);
    // Only the first id is persisted — the extras are non-navigable noise today.
    expect(insertedValues?.map((v) => v.sourceId)).toEqual(["s1"]);
    expect(res.resultForClaude.ok).toBe(true);
    expect(res.resultForClaude.note).toMatch(/separate cite call|one source, one marker/i);
    expect(res.resultForClaude.note).toContain("s2");
    expect(res.resultForClaude.note).toContain("s3");
  });

  it("flag ON: a single-source cite is unaffected (no note, id kept)", async () => {
    process.env.MOE_ONE_SOURCE_PER_CITE = "1";
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s1"] },
      buildContext()
    );
    expect(res.output.cited_source_ids).toEqual(["s1"]);
    expect(res.resultForClaude).toEqual({ ok: true });
    expect(insertedValues?.map((v) => v.sourceId)).toEqual(["s1"]);
  });

  it("flag ON: truncation composes with trust-drop (drop fabricated, then cap to one)", async () => {
    process.env.MOE_ONE_SOURCE_PER_CITE = "1";
    process.env.TRUST_LABELING = "1";
    registrySet = new Set(["s1", "s2"]); // s9 fabricated
    selectRows = [];
    const res = await citeTool.execute(
      { claim: "claim text here", source_ids: ["s1", "s2", "s9"] },
      buildContext()
    );
    // s9 dropped by trust enforcement, then s2 dropped by the one-per-cite cap.
    expect(res.output.cited_source_ids).toEqual(["s1"]);
    expect(insertedValues?.map((v) => v.sourceId)).toEqual(["s1"]);
    expect(res.resultForClaude.dropped).toEqual(["s9"]); // fabricated → dropped
    expect(res.resultForClaude.note).toContain("s2"); // overflow → steer
  });
});
