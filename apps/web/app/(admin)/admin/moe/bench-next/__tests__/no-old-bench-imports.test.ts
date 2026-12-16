/**
 * The new Bench borrows nothing from the old one's folder (admin/moe/bench/), so the old page can be switched off and
 * deleted without breaking this one. What both pages share lives in lib/moe-bench/. Every import, dynamic import and
 * vi.mock under bench-next/** is read and resolved; one that lands in the old folder fails here.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const BENCH_NEXT = resolve(HERE, "..");
const OLD_BENCH = resolve(BENCH_NEXT, "..", "bench");
const APP = resolve(BENCH_NEXT, "..", "..", "..", "..", "..");

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return filesUnder(p);
    return /\.(ts|tsx)$/.test(d.name) ? [p] : [];
  });
}

/** Every module a file names: `from "x"`, `import("x")`, `import "x"`, `vi.mock("x"`, `require("x")`. */
function specifiersOf(source: string): string[] {
  const re =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bvi\.mock\(\s*|\brequire\(\s*)["'`]([^"'`]+)["'`]/g;
  return [...source.matchAll(re)].map((m) => m[1]!);
}

/** Where a specifier points, as a path; null for a package. */
function target(file: string, spec: string): string | null {
  if (spec.startsWith(".")) return resolve(dirname(file), spec);
  if (spec.startsWith("@/")) return resolve(APP, spec.slice(2));
  return null;
}

function inOldBench(path: string | null): boolean {
  return path !== null && (path === OLD_BENCH || path.startsWith(OLD_BENCH + sep));
}

describe("the new Bench and the old one's folder", () => {
  it("finds the folder it guards, and the old one where it sits (once deleted, nothing to borrow)", () => {
    expect(filesUnder(BENCH_NEXT).length).toBeGreaterThan(10);
    if (existsSync(OLD_BENCH)) expect(filesUnder(OLD_BENCH).length).toBeGreaterThan(0);
    expect(OLD_BENCH.endsWith(join("admin", "moe", "bench"))).toBe(true);
  });

  it("flags an import into the old folder, relative or through @/", () => {
    const screen = join(BENCH_NEXT, "edit-screen.tsx");
    const test = join(BENCH_NEXT, "__tests__", "edit-screen.test.tsx");
    expect(inOldBench(target(screen, "../bench/budget-editor"))).toBe(true);
    expect(inOldBench(target(test, "../../bench/__tests__/xyflow-mock"))).toBe(true);
    expect(inOldBench(target(screen, "@/app/(admin)/admin/moe/bench/thread-view"))).toBe(true);
    expect(inOldBench(target(screen, "./bench-next-ui"))).toBe(false);
    expect(inOldBench(target(test, "./xyflow-mock"))).toBe(false);
    expect(inOldBench(target(screen, "@/lib/moe-bench/budget-editor"))).toBe(false);
    expect(
      specifiersOf(
        `import { X } from "../bench/a";
import "../bench/c.css";
vi.mock("../bench/b", () => ({}));
await import("../bench/d");`
      )
    ).toEqual(["../bench/a", "../bench/c.css", "../bench/b", "../bench/d"]);
  });

  it("imports nothing from admin/moe/bench/", () => {
    const borrowed = filesUnder(BENCH_NEXT).flatMap((file) =>
      specifiersOf(readFileSync(file, "utf8"))
        .filter((spec) => inOldBench(target(file, spec)))
        .map((spec) => `${relative(BENCH_NEXT, file)}: ${spec}`)
    );
    expect(borrowed).toEqual([]);
  });
});
