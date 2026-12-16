/**
 * Sprint 27.2.2 — unit tests for `summarizeBlock`.
 *
 * Mocks the Anthropic SDK by passing an `options.client` stub: no
 * network, no env var, deterministic. Coverage matrix:
 *
 *   - skip-too-small for under-threshold text block
 *   - skip-unsupported-block-type for image blocks
 *   - happy-path summary for a long text block (all 5 BlockSummary
 *     fields populated)
 *   - sourceHash stable across runs with same input
 *   - sourceHash differs when input differs
 *   - api_error → kind: failed
 *   - empty_response → kind: failed
 *   - table block projects to CSV-like text (assert via captured
 *     prompt content seen by the mocked client)
 */

import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";

import type { CanvasBlock } from "@simplesurface/shared";

import {
  MAX_SUMMARY_CHARS,
  SKIP_THRESHOLD_CHARS,
  SUMMARIZE_MODEL,
  SUMMARIZE_PROMPT_VERSION,
  summarizeBlock,
} from "../index.js";

/* ─── helpers ─── */

/**
 * Build a fake Anthropic message response carrying a single text
 * block. Mirrors the shape `messages.create` returns.
 */
function fakeAnthropicMessage(text: string): Anthropic.Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text } as unknown as Anthropic.TextBlock],
    model: SUMMARIZE_MODEL,
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 10,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      service_tier: "standard",
      server_tool_use: null,
    },
  } as unknown as Anthropic.Message;
}

/**
 * Construct a minimal mock Anthropic client. `impl` receives the
 * params the function passed to `messages.create`, lets the test
 * assert on them, and returns a fake response.
 */
function mockClient(
  impl: (params: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>
): Anthropic {
  return {
    messages: {
      create: vi.fn(impl),
    },
  } as unknown as Anthropic;
}

function buildTextBlock(content: string): CanvasBlock {
  return {
    id: "blk-1",
    type: "text",
    x: 0,
    y: 0,
    width: 200,
    height: 100,
    data: { type: "text", content },
    tags: [],
    locked: false,
    createdAt: "2026-05-05T00:00:00.000Z",
    updatedAt: "2026-05-05T00:00:00.000Z",
  };
}

function buildImageBlock(): CanvasBlock {
  return {
    id: "blk-img",
    type: "image",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    data: {
      type: "image",
      gcsPath: "/wsps/x/img.png",
      widthPx: 400,
      heightPx: 300,
      alt: "an image",
    },
    tags: [],
    locked: false,
    createdAt: "2026-05-05T00:00:00.000Z",
    updatedAt: "2026-05-05T00:00:00.000Z",
  };
}

function buildTableBlock(): CanvasBlock {
  // Build a table with enough total text to clear SKIP_THRESHOLD_CHARS
  // (1200) so summarization actually fires.
  const rowCells = Array.from({ length: 30 }, (_, i) => ({
    id: `r${i}`,
    cells: {
      c1: `RowName${i}`,
      c2: `Detailed description for row ${i} carrying enough text to push the projection over the skip threshold`,
    },
  }));
  return {
    id: "blk-tbl",
    type: "table",
    x: 0,
    y: 0,
    width: 600,
    height: 400,
    data: {
      type: "table",
      columns: [
        { id: "c1", name: "Name", type: "text" },
        { id: "c2", name: "Notes", type: "text" },
      ],
      rows: rowCells,
    },
    tags: [],
    locked: false,
    createdAt: "2026-05-05T00:00:00.000Z",
    updatedAt: "2026-05-05T00:00:00.000Z",
  };
}

/** A long string definitely above SKIP_THRESHOLD_CHARS. */
const LONG_TEXT = "a".repeat(SKIP_THRESHOLD_CHARS + 500);

/* ─── tests ─── */

describe("summarizeBlock", () => {
  it("skips with reason 'too_small' for a block under SKIP_THRESHOLD_CHARS", async () => {
    const block = buildTextBlock("short content"); // way under 1200
    const client = mockClient(async () => fakeAnthropicMessage("should-not-be-called"));
    const result = await summarizeBlock(block, { client });
    expect(result).toEqual({ kind: "skipped", reason: "too_small" });
    expect(client.messages.create).not.toHaveBeenCalled();
  });

  it("skips with reason 'unsupported_block_type' for an image block", async () => {
    const block = buildImageBlock();
    const client = mockClient(async () => fakeAnthropicMessage("ignore"));
    const result = await summarizeBlock(block, { client });
    expect(result).toEqual({ kind: "skipped", reason: "unsupported_block_type" });
    expect(client.messages.create).not.toHaveBeenCalled();
  });

  it("returns a BlockSummary with all five fields populated for a long text block", async () => {
    const block = buildTextBlock(LONG_TEXT);
    const client = mockClient(async () =>
      fakeAnthropicMessage("a tight summary of the long content")
    );
    const result = await summarizeBlock(block, { client });

    expect(result.kind).toBe("summary");
    if (result.kind !== "summary") return; // narrow for TS
    expect(result.summary.text).toBe("a tight summary of the long content");
    expect(result.summary.model).toBe(SUMMARIZE_MODEL);
    expect(result.summary.promptVersion).toBe(SUMMARIZE_PROMPT_VERSION);
    expect(result.summary.sourceHash).toMatch(/^[0-9a-f]{16}$/);
    // computedAt is an ISO 8601 string.
    expect(() => new Date(result.summary.computedAt).toISOString()).not.toThrow();
    expect(result.summary.computedAt).toBe(new Date(result.summary.computedAt).toISOString());
    // Real token usage is surfaced for downstream metering (the fake message
    // reports input_tokens=10). Mapped snake_case → provider-contract camelCase.
    expect(result.usage).toEqual({
      inputTokens: 10,
      outputTokens: expect.any(Number),
      cachedInputTokens: 0,
      cacheCreationInputTokens: 0,
    });
  });

  it("produces a stable sourceHash across calls with byte-identical input", async () => {
    const block1 = buildTextBlock(LONG_TEXT);
    const block2 = buildTextBlock(LONG_TEXT);
    const client = mockClient(async () => fakeAnthropicMessage("summary"));

    const r1 = await summarizeBlock(block1, { client });
    const r2 = await summarizeBlock(block2, { client });

    expect(r1.kind).toBe("summary");
    expect(r2.kind).toBe("summary");
    if (r1.kind !== "summary" || r2.kind !== "summary") return;
    expect(r1.summary.sourceHash).toBe(r2.summary.sourceHash);
  });

  it("produces a different sourceHash when input text differs", async () => {
    const block1 = buildTextBlock(LONG_TEXT);
    const block2 = buildTextBlock(LONG_TEXT + "X"); // single-byte difference
    const client = mockClient(async () => fakeAnthropicMessage("summary"));

    const r1 = await summarizeBlock(block1, { client });
    const r2 = await summarizeBlock(block2, { client });

    if (r1.kind !== "summary" || r2.kind !== "summary") {
      throw new Error("expected both calls to succeed");
    }
    expect(r1.summary.sourceHash).not.toBe(r2.summary.sourceHash);
  });

  it("returns kind: 'failed' with reason 'api_error' when the SDK throws", async () => {
    const block = buildTextBlock(LONG_TEXT);
    const client = mockClient(async () => {
      throw new Error("network burned down");
    });
    const result = await summarizeBlock(block, { client });
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.reason).toBe("api_error");
    expect(result.error).toContain("network burned down");
  });

  it("returns kind: 'failed' with reason 'empty_response' when the model returns no text", async () => {
    const block = buildTextBlock(LONG_TEXT);
    const client = mockClient(async () => fakeAnthropicMessage("")); // empty content
    const result = await summarizeBlock(block, { client });
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.reason).toBe("empty_response");
    expect(result.error).toBe("model returned empty content");
  });

  it("projects a table block to CSV-like text containing header + row data before sending to the model", async () => {
    const block = buildTableBlock();
    let capturedUserContent = "";

    const client = mockClient(async (params) => {
      const firstMsg = params.messages[0];
      if (typeof firstMsg.content === "string") {
        capturedUserContent = firstMsg.content;
      } else if (Array.isArray(firstMsg.content)) {
        capturedUserContent = firstMsg.content
          .map((b) => (b.type === "text" ? b.text : ""))
          .join("");
      }
      return fakeAnthropicMessage("table summary");
    });

    const result = await summarizeBlock(block, { client });
    expect(result.kind).toBe("summary");

    // Header row (column names joined with comma)
    expect(capturedUserContent).toContain("Name, Notes");
    // Row data (cell values joined with comma)
    expect(capturedUserContent).toContain("RowName0");
    expect(capturedUserContent).toContain("RowName29");
    // Newline-delimited rows
    expect(capturedUserContent.split("\n").length).toBeGreaterThan(2);
  });

  it("uses options.model and options.promptVersion overrides when provided", async () => {
    const block = buildTextBlock(LONG_TEXT);
    let seenModel = "";
    const client = mockClient(async (params) => {
      seenModel = params.model;
      return fakeAnthropicMessage("ok");
    });
    const result = await summarizeBlock(block, {
      client,
      model: "claude-sonnet-4-6",
      promptVersion: "9.9.9",
    });
    expect(seenModel).toBe("claude-sonnet-4-6");
    if (result.kind !== "summary") throw new Error("expected summary");
    expect(result.summary.model).toBe("claude-sonnet-4-6");
    expect(result.summary.promptVersion).toBe("9.9.9");
  });

  it("exposes MAX_SUMMARY_CHARS so callers can size their fallback", () => {
    // Sanity check: the constant is exported and meaningful.
    expect(MAX_SUMMARY_CHARS).toBeGreaterThan(0);
    expect(MAX_SUMMARY_CHARS).toBeLessThan(SKIP_THRESHOLD_CHARS);
  });
});
