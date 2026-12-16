/**
 * Matrix coverage guard (Q8).
 *
 * The matrix (cells.ts) is only trustworthy if its claims are real: a cell
 * marked `covered` or `red` MUST point at a LOCK test that exists on disk.
 * Otherwise the status drifts from reality (a renamed/deleted test leaves a
 * cell falsely "covered"). This test fails the build the moment that happens.
 *
 * It also asserts the inverse cheaply — a `todo` cell carries NO testFile —
 * so the three statuses stay meaningful.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CELLS } from "./cells.js";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("matrix coverage guard", () => {
  it("every covered/red cell points at a testFile that exists on disk", () => {
    const claimed = CELLS.filter((c) => c.status === "covered" || c.status === "red");
    expect(claimed.length, "at least one cell should be wired").toBeGreaterThan(0);

    const missing = claimed
      .filter((c) => !c.testFile || !existsSync(resolve(HERE, c.testFile)))
      .map((c) => `${c.id} (${c.status}) → ${c.testFile ?? "<no testFile>"}`);

    expect(
      missing,
      `cells claim coverage but their test file is missing:\n${missing.join("\n")}`
    ).toEqual([]);
  });

  it("no todo cell carries a stale testFile", () => {
    const stale = CELLS.filter((c) => c.status === "todo" && c.testFile).map((c) => c.id);
    expect(stale, `todo cells must not carry a testFile: ${stale.join(", ")}`).toEqual([]);
  });
});
