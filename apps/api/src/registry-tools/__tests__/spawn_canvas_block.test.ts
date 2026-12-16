/**
 * Unit tests for the `spawn_canvas_block` registry tool.
 *
 * Why this exists: 2026-05-14 — Joshua's QA caught Moe saying
 * "I'll place the essay as a text block and the key statistics as
 * two table blocks on your canvas" while no canvas write ever
 * happened. The fix is a real write-back tool. These tests pin the
 * dispatch contract:
 *
 *   - happy path (text / table / note) → SSE event fires with the
 *     correct shape; `resultForClaude` carries `ok: true` + the new
 *     block id.
 *   - schema validation rejects malformed envelopes via Zod.
 *   - per-type content validation rejects malformed content shape
 *     even though the top-level Zod schema permits any record
 *     (required for Anthropic JSON Schema draft 2020-12 — same
 *     constraint that `run_skill` documented in 16.10-A2).
 *   - no SSE send wired (out-of-orchestrator path) returns a
 *     structured `ok: false` so Moe can re-render gracefully rather
 *     than fabricating a successful write.
 *   - the tool stamps `sessionId` + `sourceMessageSequenceNum` from
 *     the orchestrator's context onto the emitted event when present.
 */

import { describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

import spawnCanvasBlockTool from "../spawn_canvas_block.js";

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

interface CapturedEvent {
  type: string;
  blockId: string;
  blockType: string;
  title?: string;
  content: Record<string, unknown>;
  geometry: { x: number; y: number; width: number; height: number };
  createdAt: string;
  sessionId?: string;
  sourceMessageSequenceNum?: number;
}

function buildContext(opts: {
  send?: (e: Record<string, unknown>) => void;
  sessionId?: string;
  assistantSeq?: number;
}): ToolExecutionContext {
  return {
    logger: silentLogger,
    userId: "user-test",
    workspaceId: "ws-test",
    sessionId: opts.sessionId ?? "run-test",
    requestId: "req-test",
    services: {
      send: opts.send,
      ...(opts.assistantSeq !== undefined
        ? { getAssistantSequenceNum: () => opts.assistantSeq }
        : {}),
    } as Record<string, unknown>,
  };
}

describe("spawn_canvas_block — happy path", () => {
  it("emits canvas:block-spawned for a text block", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "text",
      title: "Essay on EVs",
      content: { text: "Hello world." },
    });

    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; blockId: string; blockType: string };
      resultForClaude: { ok: boolean; blockId: string; message: string };
    };

    expect(result.output.ok).toBe(true);
    expect(result.output.blockType).toBe("text");
    expect(typeof result.output.blockId).toBe("string");
    expect(result.resultForClaude.ok).toBe(true);
    expect(result.resultForClaude.blockId).toBe(result.output.blockId);

    expect(events).toHaveLength(1);
    const ev = events[0] as unknown as CapturedEvent;
    expect(ev.type).toBe("canvas:block-spawned");
    expect(ev.blockId).toBe(result.output.blockId);
    expect(ev.blockType).toBe("text");
    expect(ev.title).toBe("Essay on EVs");
    expect(ev.content).toEqual({ text: "Hello world." });
    expect(ev.geometry).toMatchObject({ width: expect.any(Number), height: expect.any(Number) });
  });

  it("emits canvas:block-spawned for a table block with valid rows", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "table",
      content: {
        columns: [
          { id: "metric", name: "Metric" },
          { id: "value", name: "Value" },
        ],
        rows: [
          { id: "r1", cells: { metric: "EV sales 2024", value: "1.95M" } },
          { id: "r2", cells: { metric: "YoY growth", value: "40%" } },
        ],
      },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; blockType: string };
    };
    expect(result.output.ok).toBe(true);
    expect(result.output.blockType).toBe("table");
    expect(events).toHaveLength(1);
    const ev = events[0] as unknown as CapturedEvent;
    expect(ev.blockType).toBe("table");
    expect((ev.content as { rows: unknown[] }).rows).toHaveLength(2);
  });

  it("emits canvas:block-spawned for a note with a category", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "note",
      content: { text: "Follow up on segment splits", category: "todo" },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean };
    };
    expect(result.output.ok).toBe(true);
    expect(events).toHaveLength(1);
    expect((events[0] as unknown as CapturedEvent).content).toEqual({
      text: "Follow up on segment splits",
      category: "todo",
    });
  });

  it("defaults note category to 'insight' when omitted", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "note",
      content: { text: "quick observation" },
    });
    await spawnCanvasBlockTool.execute(input, ctx);
    expect((events[0] as unknown as CapturedEvent).content).toEqual({
      text: "quick observation",
      category: "insight",
    });
  });

  it("emits canvas:block-spawned for a code block (language + filename)", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "code",
      title: "Fetch helper",
      content: {
        code: "def fetch(url):\n    return requests.get(url).json()",
        language: "python",
        filename: "fetch.py",
      },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; blockType: string };
    };
    expect(result.output.ok).toBe(true);
    expect(result.output.blockType).toBe("code");
    expect(events).toHaveLength(1);
    const ev = events[0] as unknown as CapturedEvent;
    expect(ev.blockType).toBe("code");
    expect(ev.content).toEqual({
      code: "def fetch(url):\n    return requests.get(url).json()",
      language: "python",
      filename: "fetch.py",
    });
  });

  it("defaults code language to 'plaintext' when omitted", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "code",
      content: { code: "echo hello" },
    });
    await spawnCanvasBlockTool.execute(input, ctx);
    expect((events[0] as unknown as CapturedEvent).content).toEqual({
      code: "echo hello",
      language: "plaintext",
    });
  });

  it("stamps sessionId + sourceMessageSequenceNum from the orchestrator context", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({
      send: (e) => events.push(e),
      sessionId: "run-uuid-123",
      assistantSeq: 7,
    });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "text",
      content: { text: "essay body" },
    });
    await spawnCanvasBlockTool.execute(input, ctx);
    const ev = events[0] as unknown as CapturedEvent;
    expect(ev.sessionId).toBe("run-uuid-123");
    expect(ev.sourceMessageSequenceNum).toBe(7);
  });
});

describe("spawn_canvas_block — validation", () => {
  it("Zod rejects unknown blockType", () => {
    expect(() =>
      spawnCanvasBlockTool.schema.parse({
        blockType: "bogus",
        content: { text: "x" },
      })
    ).toThrow();
  });

  it("Zod rejects missing content envelope", () => {
    expect(() =>
      spawnCanvasBlockTool.schema.parse({
        blockType: "text",
      })
    ).toThrow();
  });

  it("returns invalid_content when text block lacks { text: string }", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "text",
      content: { body: "wrong key" },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
      resultForClaude: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_content");
    expect(result.resultForClaude.code).toBe("invalid_content");
    expect(events).toHaveLength(0);
  });

  it("returns invalid_content when table row.cells references an unknown column", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "table",
      content: {
        columns: [{ id: "metric", name: "Metric" }],
        rows: [{ id: "r1", cells: { ghost: "no such column" } }],
      },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string; reason?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_content");
    expect(events).toHaveLength(0);
  });

  it("returns invalid_content when code block lacks { code: string }", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "code",
      content: { language: "python" },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_content");
    expect(events).toHaveLength(0);
  });

  it("returns invalid_content when note text is empty", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "note",
      content: { text: "" },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_content");
    expect(events).toHaveLength(0);
  });

  // Table-vs-text backstop (PR B): a Markdown table dumped into a text block
  // is rejected and the model is steered to spawn a table block instead.
  it("rejects a text block that is a Markdown table, steering to blockType:'table'", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const table = [
      "| Company | Revenue |",
      "| --- | --- |",
      "| Acme | $1.2M |",
      "| Beta | $3.4M |",
      "| Gamma | $0.9M |",
    ].join("\n");
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "text",
      content: { text: table },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
      resultForClaude: { message?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_content");
    expect(result.resultForClaude.message).toMatch(/blockType:'table'/);
    expect(events).toHaveLength(0);
  });

  it("does NOT flag prose that merely mentions a pipe or a horizontal rule", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const prose =
      "The EV market grew fast.\n\n---\n\nGrowth was driven by policy | subsidy tailwinds " +
      "and falling battery costs across the whole sector, not any single lever.";
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "text",
      content: { text: prose },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean };
    };
    expect(result.output.ok).toBe(true);
    expect(events).toHaveLength(1);
  });

  // Row-id auto-gen (PR B): a missing row id is a trivial, common miss — fill
  // it rather than rejecting. Other malformations still reject.
  it("auto-generates unique ids for table rows that omit them", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "table",
      content: {
        columns: [{ id: "c", name: "Country" }],
        rows: [{ cells: { c: "India" } }, { cells: { c: "Japan" } }],
      },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean };
    };
    expect(result.output.ok).toBe(true);
    const rows = (
      (events[0] as unknown as CapturedEvent).content as { rows: Array<{ id: string }> }
    ).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]!.id).toBeTruthy();
    expect(rows[1]!.id).toBeTruthy();
    expect(rows[0]!.id).not.toBe(rows[1]!.id);
  });
});

describe("spawn_canvas_block — citation columns (Citation-Parity M1)", () => {
  // Reusable citation payload — Moe would have gotten the sourceId
  // from mint_source_for_url before constructing this row.
  const sourceA = {
    sourceId: "11111111-1111-1111-1111-111111111111",
    sourceUrl: "https://amazon.com/2024-annual-report",
    sourceTitle: "Amazon 2024 Annual Report",
    rank: 1,
  };
  const sourceB = {
    sourceId: "22222222-2222-2222-2222-222222222222",
    sourceUrl: "https://walmart.com/q3-fy25",
    sourceTitle: "Walmart Q3 FY25",
    rank: 2,
  };

  it("emits a table with a citation column + per-row citation metadata", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "table",
      title: "Retail giants — 2024",
      content: {
        columns: [
          { id: "player", name: "Player" },
          { id: "brief", name: "Brief" },
          { id: "src", name: "Sources", type: "citation", aiLocked: true },
        ],
        rows: [
          {
            id: "r1",
            cells: { player: "Amazon", brief: "FY24 revenue $574B", src: "" },
            citations: { src: sourceA },
          },
          {
            id: "r2",
            cells: { player: "Walmart", brief: "Q3 FY25 sales $169.6B", src: "" },
            citations: { src: sourceB },
          },
        ],
      },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean };
    };
    expect(result.output.ok).toBe(true);
    expect(events).toHaveLength(1);
    const content = (events[0] as unknown as CapturedEvent).content as {
      columns: { id: string; type?: string; aiLocked?: boolean }[];
      rows: { id: string; citations?: Record<string, { sourceId: string; rank: number }> }[];
    };
    const srcCol = content.columns.find((c) => c.id === "src");
    expect(srcCol?.type).toBe("citation");
    expect(srcCol?.aiLocked).toBe(true);
    expect(content.rows[0]!.citations?.src.sourceId).toBe(sourceA.sourceId);
    expect(content.rows[0]!.citations?.src.rank).toBe(1);
    expect(content.rows[1]!.citations?.src.rank).toBe(2);
  });

  it("accepts a source on a value column, with the quote it stands on (C4)", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "table",
      content: {
        columns: [
          { id: "player", name: "Player" },
          { id: "rev", name: "Revenue", type: "currency" }, // not a source column
        ],
        rows: [
          {
            id: "r1",
            cells: { player: "Amazon", rev: "574" },
            citations: { rev: { ...sourceA, excerpt: "Net sales were $574.8 billion." } },
          },
        ],
      },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean };
    };
    expect(result.output.ok).toBe(true);
    const rows = (events[0] as unknown as CapturedEvent).content as {
      rows: { cells: Record<string, string>; citations?: Record<string, { excerpt?: string }> }[];
    };
    expect(rows.rows[0]!.cells.rev).toBe("574");
    expect(rows.rows[0]!.citations?.rev?.excerpt).toBe("Net sales were $574.8 billion.");
  });

  it("rejects row.citations key that doesn't match any column.id", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "table",
      content: {
        columns: [
          { id: "player", name: "Player" },
          { id: "src", name: "Sources", type: "citation" },
        ],
        rows: [{ id: "r1", cells: { player: "Amazon", src: "" }, citations: { ghost: sourceA } }],
      },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string; reason?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_content");
    expect(result.output.reason).toMatch(/no matching column\.id/i);
    expect(events).toHaveLength(0);
  });

  it("allows a citation column with no citations populated (partial fill)", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "table",
      content: {
        columns: [
          { id: "player", name: "Player" },
          { id: "src", name: "Sources", type: "citation" },
        ],
        rows: [{ id: "r1", cells: { player: "Amazon", src: "" } }], // no citations field
      },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean };
    };
    expect(result.output.ok).toBe(true);
    expect(events).toHaveLength(1);
  });

  // NOTE: the top-level `content` field is a permissive
  // `z.record(z.string(), z.unknown())` so the Anthropic JSON-Schema
  // 2020-12 validator stays happy (per the run_skill 16.10-A2 hotfix).
  // Per-shape validation lives in `validateContent` and surfaces as
  // an `invalid_content` result from `execute()`. So the tests below
  // assert via `execute()`, not `schema.parse()`.
  it("rejects citation cells with a non-UUID sourceId (invalid_content)", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "table",
      content: {
        columns: [{ id: "src", name: "Sources", type: "citation" }],
        rows: [
          {
            id: "r1",
            cells: { src: "" },
            citations: {
              src: {
                sourceId: "not-a-uuid",
                sourceUrl: "https://example.com",
                sourceTitle: "x",
                rank: 1,
              },
            },
          },
        ],
      },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_content");
    expect(events).toHaveLength(0);
  });

  it("rejects citation cells with a non-positive rank (invalid_content)", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "table",
      content: {
        columns: [{ id: "src", name: "Sources", type: "citation" }],
        rows: [
          {
            id: "r1",
            cells: { src: "" },
            citations: {
              src: {
                sourceId: "11111111-1111-1111-1111-111111111111",
                sourceUrl: "https://example.com",
                sourceTitle: "x",
                rank: 0,
              },
            },
          },
        ],
      },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_content");
    expect(events).toHaveLength(0);
  });

  // Fix A4 — provenance contract enforcement.
  const citationCell = (extra: Record<string, unknown>) => ({
    blockType: "table" as const,
    content: {
      columns: [{ id: "src", name: "Sources", type: "citation" }],
      rows: [
        {
          id: "r1",
          cells: { src: "42" },
          citations: {
            src: {
              sourceId: "11111111-1111-1111-1111-111111111111",
              sourceUrl: "https://example.com",
              sourceTitle: "x",
              rank: 1,
              ...extra,
            },
          },
        },
      ],
    },
  });

  it("rejects a 'derived' citation cell with no formula (invalid_content)", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse(citationCell({ provenance: "derived" }));
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_content");
    expect(events).toHaveLength(0);
  });

  it("rejects an 'assumed' citation cell with no assumptionNote (invalid_content)", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse(citationCell({ provenance: "assumed" }));
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("invalid_content");
    expect(events).toHaveLength(0);
  });

  it("accepts a 'derived' citation cell that carries its formula", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const input = spawnCanvasBlockTool.schema.parse(
      citationCell({ provenance: "derived", formula: "revenue * 0.12" })
    );
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean };
    };
    expect(result.output.ok).toBe(true);
    expect(events).toHaveLength(1);
  });
});

describe("spawn_canvas_block — defensive paths", () => {
  it("returns sse_not_wired when the orchestrator send callback is missing", async () => {
    const ctx = buildContext({}); // no send
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "text",
      content: { text: "the essay" },
    });
    const result = (await spawnCanvasBlockTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
      resultForClaude: { ok: boolean; code?: string; message: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("sse_not_wired");
    expect(result.resultForClaude.code).toBe("sse_not_wired");
    expect(result.resultForClaude.message).toMatch(/canvas/i);
  });

  it("doesn't leak workspaceId / userId / orgId into the emitted event payload", async () => {
    const send = vi.fn();
    const ctx: ToolExecutionContext = {
      logger: silentLogger,
      userId: "USER-SECRET",
      workspaceId: "WS-SECRET",
      orgId: "ORG-SECRET",
      sessionId: "run-1",
      services: { send },
    };
    const input = spawnCanvasBlockTool.schema.parse({
      blockType: "text",
      content: { text: "body" },
    });
    await spawnCanvasBlockTool.execute(input, ctx);
    expect(send).toHaveBeenCalledTimes(1);
    const event = JSON.stringify(send.mock.calls[0][0]);
    expect(event).not.toContain("USER-SECRET");
    expect(event).not.toContain("WS-SECRET");
    expect(event).not.toContain("ORG-SECRET");
  });
});

describe("spawn_canvas_block — a chart drawn from a table (C4)", () => {
  const source = {
    sourceId: "11111111-1111-1111-1111-111111111111",
    sourceUrl: "https://amazon.com/2024-annual-report",
    sourceTitle: "Amazon 2024 Annual Report",
    rank: 1,
  };
  const chart = {
    kind: "bar",
    series: [{ name: "Revenue", values: [{ x: "Amazon", y: 574 }] }],
    sourceCitation: "Source: amazon.com",
    sources: [source],
    fromTable: { blockId: "t-1" },
  };

  it("is not something the model types in: the tool's own input schema does not offer it", () => {
    expect(() =>
      spawnCanvasBlockTool.schema.parse({ blockType: "chart", content: chart })
    ).toThrow();
  });

  it("emits the chart with its source line, its sources and the table it came from", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const result = (await spawnCanvasBlockTool.execute(
      { blockType: "chart", title: "Revenue", content: chart, nearBlockId: "t-1" },
      ctx
    )) as unknown as { output: { ok: boolean } };
    expect(result.output.ok).toBe(true);
    const event = events[0] as unknown as CapturedEvent & {
      geometry: { width: number; height: number; nearBlockId?: string };
    };
    expect(event.blockType).toBe("chart");
    expect(event.content).toMatchObject({
      sourceCitation: "Source: amazon.com",
      fromTable: { blockId: "t-1" },
    });
    expect(event.geometry).toMatchObject({ width: 480, height: 320, nearBlockId: "t-1" });
  });

  it("rejects a chart with no points", async () => {
    const events: Record<string, unknown>[] = [];
    const ctx = buildContext({ send: (e) => events.push(e) });
    const result = (await spawnCanvasBlockTool.execute(
      { blockType: "chart", content: { ...chart, series: [] } },
      ctx
    )) as unknown as { output: { ok: boolean; code?: string } };
    expect(result.output).toMatchObject({ ok: false, code: "invalid_content" });
    expect(events).toHaveLength(0);
  });
});
