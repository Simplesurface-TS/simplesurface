import { describe, it, expect } from "vitest";
import { sanitizeStringForJsonb, sanitizeForJsonb } from "../sanitize-jsonb.js";

// Build strings containing raw code units without putting control/lone-
// surrogate literals in the source file.
const NUL = String.fromCharCode(0x0000);
const LONE_HIGH = String.fromCharCode(0xd835); // the exact offender seen in prod
const LONE_LOW = String.fromCharCode(0xdc00);
const VALID_EMOJI = String.fromCharCode(0xd83d, 0xde00); // 😀 (valid pair)

describe("sanitizeStringForJsonb", () => {
  it("returns clean ASCII strings unchanged (same reference)", () => {
    const s = "plain text with spaces 123";
    expect(sanitizeStringForJsonb(s)).toBe(s);
  });

  it("drops null bytes", () => {
    expect(sanitizeStringForJsonb(`a${NUL}b`)).toBe("ab");
  });

  it("drops a lone high surrogate (the prod \\ud835 case)", () => {
    expect(sanitizeStringForJsonb(`x${LONE_HIGH}y`)).toBe("xy");
  });

  it("drops a lone low surrogate", () => {
    expect(sanitizeStringForJsonb(`x${LONE_LOW}y`)).toBe("xy");
  });

  it("preserves valid surrogate pairs (real emoji)", () => {
    const s = `hi ${VALID_EMOJI} there`;
    expect(sanitizeStringForJsonb(s)).toBe(s);
  });

  it("the cleaned output is valid JSON for jsonb (round-trips through parse)", () => {
    const dirty = `${LONE_HIGH}${NUL}clean`;
    const cleaned = sanitizeStringForJsonb(dirty);
    // JSON.parse of a stringified clean value must not contain lone surrogates.
    const round = JSON.parse(JSON.stringify({ v: cleaned })) as { v: string };
    expect(round.v).toBe("clean");
    expect(/[\ud800-\udfff]/.test(round.v)).toBe(false);
  });
});

describe("sanitizeForJsonb (recursive)", () => {
  it("cleans strings nested in the moe_messages tool_calls shape", () => {
    const toolCalls = [
      {
        tool_use_id: "toolu_1",
        name: "web_search",
        status: "completed",
        output: {
          sources: [
            { source_id: "s1", title: `Nike ${LONE_HIGH} report`, excerpt: `body${NUL}text` },
          ],
        },
      },
    ];
    const cleaned = sanitizeForJsonb(toolCalls);
    expect(cleaned[0].output.sources[0].title).toBe("Nike  report");
    expect(cleaned[0].output.sources[0].excerpt).toBe("bodytext");
    // Whole structure must JSON-stringify with no lone surrogates left.
    expect(/[\ud800-\udfff]/.test(JSON.stringify(cleaned))).toBe(false);
  });

  it("passes through non-string leaves untouched", () => {
    const input = { n: 42, b: true, z: null, arr: [1, 2, 3], nested: { ok: "yes" } };
    expect(sanitizeForJsonb(input)).toEqual(input);
  });

  it("leaves an empty segments array as-is", () => {
    expect(sanitizeForJsonb([])).toEqual([]);
  });
});
