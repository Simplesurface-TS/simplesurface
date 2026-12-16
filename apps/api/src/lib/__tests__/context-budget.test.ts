/**
 * context-budget.test.ts — Inc 8.6b.
 *
 * Pins the server-side context-budget guard + per-read cap:
 *   - estimateTokens is the chars/4 heuristic; images use a flat
 *     allowance (NOT chars/4 of base64).
 *   - capForClaude truncates an over-cap read with a visible marker and
 *     leaves an under-cap read untouched.
 *   - trimMessagesToBudget shortens the OLDEST tool_result contents in
 *     place until under budget, NEVER removing a block (tool_use /
 *     tool_result pairing preserved), never touching text / tool_use /
 *     system / tools, and never mutating the caller's input.
 */

import { describe, expect, it } from "vitest";
import type { ProviderMessage } from "../../providers/types.js";
import {
  CONTEXT_TOKEN_BUDGET,
  IMAGE_TOKEN_ALLOWANCE,
  READ_RESULT_CHAR_CAP,
  READ_TRUNCATION_MARKER,
  TRIM_MARKER,
  capForClaude,
  estimateRequestTokens,
  estimateTokens,
  trimMessagesToBudget,
} from "../context-budget.js";

describe("estimateTokens", () => {
  it("is chars/4, rounded up", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokens("x".repeat(4000))).toBe(1000);
  });
});

describe("capForClaude", () => {
  it("leaves an under-cap string untouched", () => {
    const s = "short content";
    expect(capForClaude(s)).toBe(s);
  });
  it("truncates an over-cap string and appends the marker", () => {
    const s = "x".repeat(READ_RESULT_CHAR_CAP + 5_000);
    const out = capForClaude(s);
    expect(out.startsWith("x".repeat(READ_RESULT_CHAR_CAP))).toBe(true);
    expect(out.endsWith(READ_TRUNCATION_MARKER)).toBe(true);
    expect(out.length).toBe(READ_RESULT_CHAR_CAP + READ_TRUNCATION_MARKER.length);
  });
  it("respects a custom cap", () => {
    expect(capForClaude("abcdef", 3)).toBe("abc" + READ_TRUNCATION_MARKER);
  });
});

describe("estimateRequestTokens", () => {
  it("sums system + tools + message blocks, with a flat image allowance", () => {
    const messages: ProviderMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "x".repeat(400) }, // 100 tokens
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "z".repeat(100_000) },
          } as never,
        ],
      },
    ];
    const total = estimateRequestTokens({ system: "x".repeat(40), messages, tools: undefined });
    // system 10 + text 100 + image flat allowance (NOT 25k from the base64)
    expect(total).toBe(10 + 100 + IMAGE_TOKEN_ALLOWANCE);
  });
});

function toolResultMsg(toolUseId: string, contentChars: number): ProviderMessage {
  return {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: toolUseId, content: "x".repeat(contentChars) }],
  };
}
function toolUseMsg(toolUseId: string): ProviderMessage {
  return {
    role: "assistant",
    content: [
      { type: "tool_use", id: toolUseId, name: "read_document", input: { document_id: "d1" } },
    ],
  };
}

describe("trimMessagesToBudget", () => {
  it("is a no-op (same ref) when already under budget", () => {
    const messages: ProviderMessage[] = [{ role: "user", content: [{ type: "text", text: "hi" }] }];
    const r = trimMessagesToBudget({ system: "", messages, tools: undefined });
    expect(r.trimmed).toBe(false);
    expect(r.messages).toBe(messages);
    expect(r.stillOverBudget).toBe(false);
  });

  it("trims the OLDEST tool_result first, preserves the newest, stops once under budget", () => {
    // Two tool_result blocks, 40k chars each = 10k tokens each = 20k total.
    const oldUse = toolUseMsg("tu_old");
    const oldRes = toolResultMsg("tu_old", 40_000);
    const newUse = toolUseMsg("tu_new");
    const newRes = toolResultMsg("tu_new", 40_000);
    const messages = [oldUse, oldRes, newUse, newRes];

    // Budget 12k: trimming the oldest (10k → ~few) drops total to ~10k ≤ 12k.
    const r = trimMessagesToBudget({ system: "", messages, tools: undefined }, 12_000);

    expect(r.trimmed).toBe(true);
    expect(r.stillOverBudget).toBe(false);
    // Oldest tool_result truncated to the marker; newest preserved verbatim.
    const trimmedOld = r.messages[1]!.content[0] as {
      type: string;
      content: string;
      tool_use_id: string;
    };
    const keptNew = r.messages[3]!.content[0] as {
      type: string;
      content: string;
      tool_use_id: string;
    };
    expect(trimmedOld.content).toBe(TRIM_MARKER);
    expect(trimmedOld.tool_use_id).toBe("tu_old"); // pairing id preserved
    expect(keptNew.content).toBe("x".repeat(40_000));
    // tool_use blocks untouched (pairing intact, never orphaned).
    expect(r.messages[0]!.content[0]!.type).toBe("tool_use");
    expect(r.messages[2]!.content[0]!.type).toBe("tool_use");
    // Every block is still present — no removals.
    expect(r.messages.map((m) => m.content.length)).toEqual([1, 1, 1, 1]);
  });

  it("does not mutate the caller's messages or blocks", () => {
    const oldRes = toolResultMsg("tu_old", 40_000);
    const newRes = toolResultMsg("tu_new", 40_000);
    const messages = [oldRes, newRes];
    trimMessagesToBudget({ system: "", messages, tools: undefined }, 12_000);
    expect((messages[0]!.content[0] as { content: string }).content).toBe("x".repeat(40_000));
  });

  it("reports stillOverBudget when non-trimmable content alone exceeds budget", () => {
    // A single huge TEXT block (not a tool_result → not trimmable).
    const messages: ProviderMessage[] = [
      { role: "user", content: [{ type: "text", text: "x".repeat(80_000) }] }, // 20k tokens
    ];
    const r = trimMessagesToBudget({ system: "", messages, tools: undefined }, 5_000);
    expect(r.trimmed).toBe(false);
    expect(r.stillOverBudget).toBe(true);
  });

  it("default budget fits the smallest provider window in the chain (gpt-4o 128k − 16k output)", () => {
    // Sized to the failover leg, not the 1M Sonnet primary, so a large
    // transcript can't pass the guard and then 400 on the gpt-4o fallback.
    expect(CONTEXT_TOKEN_BUDGET).toBeGreaterThan(0);
    expect(CONTEXT_TOKEN_BUDGET).toBeLessThanOrEqual(112_000);
  });
});
