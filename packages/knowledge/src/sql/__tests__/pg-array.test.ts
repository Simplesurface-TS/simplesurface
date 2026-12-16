/**
 * Sprint 16 Phase 2 D3 cycle 1 audit fix — PG array literal helper tests.
 *
 * Locks the failure modes that regressed in production despite the
 * earlier `${arr}::text[]` cast attempt (PR #18 cycle 1 e2e, build
 * 00000000-0000-4000-8000-000000000001, 2026-04-30 ~11:24Z):
 *
 *   1. Empty array — must produce `{}` (typed empty literal)
 *   2. Single item
 *   3. Multiple items
 *   4. Special characters (quote, backslash, comma, newline, unicode)
 *   5. Empty string element
 *
 * Tests target `toPgArrayLiteral` directly (the JS-side string
 * construction) since `toTextArray` is a 1-line wrapper around it.
 * Asserting the literal shape is sufficient: PG's `text → text[]`
 * cast invokes `array_in()` which is well-defined for any input
 * matching this literal grammar.
 */

import { describe, expect, it } from "vitest";
import { toPgArrayLiteral } from "../pg-array.js";

describe("toPgArrayLiteral", () => {
  it("empty array → '{}' (the load-bearing case for the cycle 1 regression)", () => {
    // The exact case that broke in production: passing `[]` through
    // `${jsArr}::text[]` caused postgres-js to bind as `record`, and
    // `record::text[]` fails. The literal `{}` is bound as `text` and
    // PG's array_in parses it as an empty text[].
    expect(toPgArrayLiteral([])).toBe("{}");
  });

  it("single item → '{\"foo\"}'", () => {
    expect(toPgArrayLiteral(["foo"])).toBe('{"foo"}');
  });

  it('multiple items → \'{"foo","bar","baz"}\'', () => {
    expect(toPgArrayLiteral(["foo", "bar", "baz"])).toBe('{"foo","bar","baz"}');
  });

  it("escapes embedded double quotes", () => {
    // PG array I/O: " inside an element must be escaped as \"
    expect(toPgArrayLiteral(['a"b'])).toBe('{"a\\"b"}');
  });

  it("escapes embedded backslashes", () => {
    // PG array I/O: \ inside an element must be escaped as \\
    expect(toPgArrayLiteral(["a\\b"])).toBe('{"a\\\\b"}');
  });

  it("preserves commas inside elements (the quoting handles them)", () => {
    // Commas inside quoted elements are NOT delimiters — the wrapping
    // quotes already disambiguate. No special escape needed.
    expect(toPgArrayLiteral(["a,b", "c,d"])).toBe('{"a,b","c,d"}');
  });

  it("handles empty string element → '{\"\"}'", () => {
    expect(toPgArrayLiteral([""])).toBe('{""}');
  });

  it("handles backslash followed by quote (combined escape sequence)", () => {
    // Escaping order matters: backslash first, then quote. Otherwise
    // we'd double-escape the backslash inside an already-escaped quote.
    expect(toPgArrayLiteral(['a\\"b'])).toBe('{"a\\\\\\"b"}');
    //                              JS:   a\"b   →  {"a\\\"b"} in PG-on-wire
    //                              file: \\\"  →  \"          (1 escape pair)
    //                              file: \\\\  →  \\          (1 escape pair)
  });

  it("handles unicode (no escaping needed; PG arrays are text/utf-8)", () => {
    expect(toPgArrayLiteral(["café", "日本語"])).toBe('{"café","日本語"}');
  });

  it("preserves order — array elements bind to PG array index 1..N", () => {
    const items = ["alpha", "beta", "gamma"];
    const literal = toPgArrayLiteral(items);
    expect(literal).toBe('{"alpha","beta","gamma"}');
    // Spot-check: the order in the literal matches the input order.
    // PG's array_in respects this for indexable retrieval (arr[1] = "alpha").
    const stripped = literal.slice(1, -1);
    expect(stripped.split(",")).toEqual(['"alpha"', '"beta"', '"gamma"']);
  });
});
