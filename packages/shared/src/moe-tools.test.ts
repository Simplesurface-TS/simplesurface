/**
 * Contract tests for the Moe tool schemas.
 *
 * These schemas are the shared source of truth between the
 * Fastify orchestrator and the React frontend — every mistake
 * here is a production bug. We cover:
 *
 * - Source IDs must be `s\d+` (rejects raw URLs, arbitrary strings)
 * - web_search input bounds (min/max) + the web_scrape→web_search fold
 * - cite input requires at least one source ID
 */

import { describe, expect, it } from "vitest";
import {
  citeInputSchema,
  normalizeToolCallRecord,
  normalizeToolCallRecords,
  readBlockInputSchema,
  sourceIdSchema,
  webSearchInputSchema,
} from "./moe-tools";

describe("sourceIdSchema", () => {
  it("accepts s-prefixed integer IDs", () => {
    expect(sourceIdSchema.safeParse("s1").success).toBe(true);
    expect(sourceIdSchema.safeParse("s42").success).toBe(true);
    expect(sourceIdSchema.safeParse("s999").success).toBe(true);
  });

  it("rejects anything that isn't s\\d+", () => {
    expect(sourceIdSchema.safeParse("1").success).toBe(false);
    expect(sourceIdSchema.safeParse("s").success).toBe(false);
    expect(sourceIdSchema.safeParse("x1").success).toBe(false);
    expect(sourceIdSchema.safeParse("s1a").success).toBe(false);
    expect(sourceIdSchema.safeParse("").success).toBe(false);
    expect(sourceIdSchema.safeParse("https://example.com").success).toBe(false);
  });
});

describe("webSearchInputSchema", () => {
  it("applies defaults for optional fields", () => {
    const parsed = webSearchInputSchema.parse({ query: "indian pharma top 3" });
    expect(parsed.max_results).toBe(8);
    expect(parsed.freshness).toBeUndefined();
  });

  it("rejects empty query", () => {
    expect(webSearchInputSchema.safeParse({ query: "" }).success).toBe(false);
  });

  it("rejects over-long query", () => {
    expect(webSearchInputSchema.safeParse({ query: "q".repeat(501) }).success).toBe(false);
  });

  it("clamps max_results range", () => {
    expect(webSearchInputSchema.safeParse({ query: "q", max_results: 0 }).success).toBe(false);
    expect(webSearchInputSchema.safeParse({ query: "q", max_results: 21 }).success).toBe(false);
  });

  // Sprint 29.C.2 — `web_search` subsumes `web_scrape` via an
  // optional `deep_read_url` field. The schema-level contract:
  //   - both `query` and `deep_read_url` are optional at the
  //     schema layer (handler validates that at least one is
  //     present and that `deep_read_url` is a valid URL).
  //   - either field alone is accepted; both together is
  //     accepted (handler treats deep_read_url as precedence).
  //   - neither is accepted at the schema level — the error
  //     surfaces in the handler at runtime via a clean
  //     "web_search_requires_query_or_deep_read_url" error
  //     instead of a schema parse exception.
  it("accepts deep_read_url alone (no query)", () => {
    const parsed = webSearchInputSchema.safeParse({
      deep_read_url: "https://example.com/article",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.deep_read_url).toBe("https://example.com/article");
      expect(parsed.data.query).toBeUndefined();
    }
  });

  it("accepts both query and deep_read_url together", () => {
    const parsed = webSearchInputSchema.safeParse({
      query: "ev india",
      deep_read_url: "https://example.com/article",
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects malformed deep_read_url", () => {
    expect(webSearchInputSchema.safeParse({ deep_read_url: "not a url" }).success).toBe(false);
  });

  // PR-FAST — `queries` is the batch-parallel search input. The whole
  // point is the model hands us many queries in ONE call so they run
  // concurrently instead of one-per-round.
  it("accepts a queries array (batch search)", () => {
    const parsed = webSearchInputSchema.safeParse({
      queries: ["top market research firms Bangalore", "Bangalore market research agencies"],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.queries).toHaveLength(2);
      expect(parsed.data.query).toBeUndefined();
    }
  });

  it("rejects an empty queries array", () => {
    expect(webSearchInputSchema.safeParse({ queries: [] }).success).toBe(false);
  });

  it("rejects a queries array over the 12-query cap", () => {
    expect(
      webSearchInputSchema.safeParse({ queries: Array.from({ length: 13 }, (_, i) => `q${i}`) })
        .success
    ).toBe(false);
  });

  it("rejects an empty-string entry inside queries", () => {
    expect(webSearchInputSchema.safeParse({ queries: ["ok", ""] }).success).toBe(false);
  });

  it("accepts the empty object at the schema layer (handler enforces XOR)", () => {
    // Schema-level: zero required fields. Handler surfaces a
    // runtime error if neither is present. This split keeps the
    // Anthropic JSON-schema clean (no required[] entry forces
    // the model to pick) while still failing predictably at run
    // time for the ill-formed call.
    expect(webSearchInputSchema.safeParse({}).success).toBe(true);
  });
});

describe("normalizeToolCallRecord (Sprint 29.C.2 web_scrape → web_search fold)", () => {
  it("transforms a legacy web_scrape record into a web_search record", () => {
    const legacy = {
      tool_use_id: "tu_abc",
      name: "web_scrape",
      status: "completed",
      input: { url: "https://example.com/article", focus: "data table" },
      output: { url: "https://example.com/article", title: "Example", content: "Hello world" },
      latency_ms: 412,
    };
    const normalized = normalizeToolCallRecord(legacy);
    expect(normalized).not.toBeNull();
    expect(normalized!.name).toBe("web_search");
    expect((normalized!.input as { deep_read_url?: string }).deep_read_url).toBe(
      "https://example.com/article"
    );
    expect((normalized!.input as { focus?: string }).focus).toBe("data table");
    // Output is folded into the new `deep_read` shape.
    const out = normalized!.output as { deep_read?: { content?: string; url?: string } };
    expect(out.deep_read).toBeDefined();
    expect(out.deep_read!.url).toBe("https://example.com/article");
    expect(out.deep_read!.content).toBe("Hello world");
    expect(normalized!.tool_use_id).toBe("tu_abc");
    expect(normalized!.latency_ms).toBe(412);
  });

  it("passes a new-shape web_search record through unchanged (deep_read_url variant)", () => {
    const fresh = {
      tool_use_id: "tu_xyz",
      name: "web_search",
      status: "completed",
      input: { deep_read_url: "https://example.com/article" },
      output: {
        deep_read: {
          source_id: "s1",
          url: "https://example.com/article",
          title: "Example",
          content: "...",
        },
      },
    };
    const normalized = normalizeToolCallRecord(fresh);
    expect(normalized!.name).toBe("web_search");
    expect((normalized!.input as { deep_read_url?: string }).deep_read_url).toBe(
      "https://example.com/article"
    );
  });

  it("passes a new-shape web_search record through unchanged (query variant)", () => {
    const fresh = {
      tool_use_id: "tu_qry",
      name: "web_search",
      status: "completed",
      input: { query: "EV India 2024" },
      output: { sources: [{ source_id: "s1", title: "T", url: "https://x", excerpt: "..." }] },
    };
    const normalized = normalizeToolCallRecord(fresh);
    expect(normalized!.name).toBe("web_search");
    expect((normalized!.input as { query?: string }).query).toBe("EV India 2024");
  });

  it("returns null for a non-object record", () => {
    expect(normalizeToolCallRecord(null)).toBeNull();
    expect(normalizeToolCallRecord(undefined)).toBeNull();
    expect(normalizeToolCallRecord("string")).toBeNull();
  });

  it("normalizeToolCallRecords maps an array and drops invalid entries", () => {
    const records = [
      { tool_use_id: "a", name: "web_scrape", status: "completed", input: { url: "https://x" } },
      null,
      { tool_use_id: "b", name: "web_search", status: "completed", input: { query: "q" } },
    ];
    const out = normalizeToolCallRecords(records);
    expect(out).toHaveLength(2);
    expect(out[0].name).toBe("web_search");
    expect((out[0].input as { deep_read_url?: string }).deep_read_url).toBe("https://x");
    expect(out[1].name).toBe("web_search");
  });

  it("normalizeToolCallRecords returns an empty array for non-array input", () => {
    expect(normalizeToolCallRecords(null)).toEqual([]);
    expect(normalizeToolCallRecords({ not: "array" })).toEqual([]);
  });
});

describe("citeInputSchema", () => {
  it("requires at least one source ID", () => {
    expect(citeInputSchema.safeParse({ claim: "Foo", source_ids: [] }).success).toBe(false);
    expect(citeInputSchema.safeParse({ claim: "Foo", source_ids: ["s1"] }).success).toBe(true);
  });

  it("rejects an empty claim", () => {
    expect(citeInputSchema.safeParse({ claim: "", source_ids: ["s1"] }).success).toBe(false);
  });
});

describe("readBlockInputSchema", () => {
  it("requires a UUID block_id", () => {
    expect(readBlockInputSchema.safeParse({ block_id: "abc" }).success).toBe(false);
    expect(
      readBlockInputSchema.safeParse({
        block_id: "11111111-1111-1111-1111-111111111111",
      }).success
    ).toBe(true);
  });
});
