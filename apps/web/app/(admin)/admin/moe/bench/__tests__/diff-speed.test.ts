/**
 * The Bench's diffs on long texts (bench-freeze, 8 Nov): `lcsDiff` gives the same diff as the plain n × m table it
 * replaced, on random token lists with repeats, both with exact keys and with words compared without their spacing; and
 * at the size cap (DIFF_MAX items a side) it finishes inside a budget a frozen tab never meets.
 */

import { describe, expect, it } from "vitest";

import { DIFF_MAX, lcsDiff, lineDiff, wordDiff, type DiffOp } from "@/lib/moe-bench/content-api";
import { sentenceDiff } from "../doc-eval";

/** The table as it was before (string compares in every cell), kept here as the reference. */
function reference(
  A: readonly string[],
  B: readonly string[],
  same: (x: string, y: string) => boolean = (x, y) => x === y
): DiffOp[] {
  const n = A.length;
  const m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1)
    for (let j = m - 1; j >= 0; j -= 1)
      L[i]![j] = same(A[i]!, B[j]!)
        ? L[i + 1]![j + 1]! + 1
        : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (same(A[i]!, B[j]!)) {
      out.push({ op: "same", text: B[j]! });
      i += 1;
      j += 1;
    } else if (L[i + 1]![j]! >= L[i]![j + 1]!) out.push({ op: "del", text: A[i++]! });
    else out.push({ op: "add", text: B[j++]! });
  }
  while (i < n) out.push({ op: "del", text: A[i++]! });
  while (j < m) out.push({ op: "add", text: B[j++]! });
  return out;
}

/** A small seeded generator, so a failure repeats. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("lcsDiff", () => {
  it("gives the same diff as the plain table, exact and spacing-blind", () => {
    const r = rng(7);
    const pick = (alphabet: string[]) => alphabet[Math.floor(r() * alphabet.length)]!;
    for (let round = 0; round < 400; round++) {
      const alphabet = ["a", "b", "c", " a", "b ", "d", "  c"].slice(0, 2 + (round % 6));
      const A = Array.from({ length: Math.floor(r() * 30) }, () => pick(alphabet));
      // B shares a head with A some of the time, as a draft of a live text does.
      const head = r() < 0.5 ? A.slice(0, Math.floor(r() * A.length)) : [];
      const B = [...head, ...Array.from({ length: Math.floor(r() * 30) }, () => pick(alphabet))];
      expect(lcsDiff(A, B)).toEqual(reference(A, B));
      expect(lcsDiff(A, B, (x) => x.trim())).toEqual(
        reference(A, B, (x, y) => x.trim() === y.trim())
      );
    }
  });

  it("keeps the line, word and sentence diffs as they read", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc").ops).toEqual([
      { op: "same", text: "a" },
      { op: "del", text: "b" },
      { op: "add", text: "B" },
      { op: "same", text: "c" },
    ]);
    expect(wordDiff("one two three", "one  two four")).toEqual([
      { op: "same", text: "one  two" },
      { op: "del", text: " three" },
      { op: "add", text: " four" },
    ]);
    const s = sentenceDiff("It rose. It fell.", "It rose.  It held.");
    expect(s.changed).toBe(1);
  });

  it("diffs two texts at the size cap well inside a frame budget", () => {
    // DIFF_MAX lines a side, one in ten changed and the first one too (so the shared head does not help): the old
    // table took ~370 ms here in Node with exact keys and ~715 ms spacing-blind; a hung tab never finishes.
    const A = Array.from(
      { length: DIFF_MAX },
      (_, i) => `Line ${i}: the market grew ${i % 7}% on the year`
    );
    const B = A.map((l, i) => (i % 10 === 0 ? `${l} (revised)` : l));
    const t0 = performance.now();
    const exact = lcsDiff(A, B);
    const blind = lcsDiff(A, B, (x) => x.trim());
    const ms = performance.now() - t0;
    expect(exact.filter((o) => o.op === "same")).toHaveLength(DIFF_MAX - DIFF_MAX / 10);
    expect(blind).toEqual(exact);
    expect(ms).toBeLessThan(600);
  });
});
