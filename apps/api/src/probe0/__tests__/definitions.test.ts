// Field definitions (2026-09-25): every plan field says exactly what its number measures and names
// the look-alikes that are not it -- the meaning check (labeller.ts) is given both.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { knownPlanIds, loadPlan, loadPlanById, PLAN_PATH } from "../plan.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "probe0-defs-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function writePlan(edit: (plan: Record<string, unknown>) => void): string {
  const plan = JSON.parse(readFileSync(PLAN_PATH, "utf8")) as Record<string, unknown>;
  edit(plan);
  const path = join(dir, "x.plan.json");
  writeFileSync(path, JSON.stringify(plan));
  return path;
}

describe("field definitions", () => {
  it("every field of every plan has a definition sentence and notThis phrases", () => {
    for (const id of knownPlanIds()) {
      for (const f of loadPlanById(id).fields) {
        expect(f.definition.length, f.id).toBeGreaterThan(40);
        expect(f.notThis.length, f.id).toBeGreaterThan(0);
      }
    }
  });

  it("concept:measure wins over the concept, and a field's own definition over both", () => {
    const b = new Map(loadPlanById("section-b").fields.map((f) => [f.id, f]));
    expect(b.get("market.segments:retail:sales_2025")!.definition).toMatch(
      /a calendar-year total, in EUR bn/
    );
    expect(b.get("market.segments:retail:change_2021")!.definition).toMatch(/^The % change/);
    expect(b.get("market.trade:balance:2024")!.notThis).toContain(
      "France's total goods trade balance (all products)"
    );
    const path = writePlan((p) => {
      const f = (p.fields as Record<string, unknown>[])[0]!;
      f.definition = "Its own sentence about this one field, long enough to read as a definition.";
      f.notThis = ["its own look-alike"];
    });
    const own = loadPlan(path).fields[0]!;
    expect(own.notThis).toEqual(["its own look-alike"]);
  });

  it("refuses a plan with a field left without a definition", () => {
    const path = writePlan((p) => {
      delete (p.definitions as Record<string, unknown>).demand;
    });
    expect(() => loadPlan(path)).toThrow(
      /market\.demand:demand:2021 needs a definition sentence and notThis/
    );
  });

  it("refuses empty notThis, and a definitions key no field uses", () => {
    const empty = writePlan((p) => {
      (p.definitions as Record<string, { notThis: string[] }>).demand!.notThis = [];
    });
    expect(() => loadPlan(empty)).toThrow(/needs a definition sentence and notThis/);
    const unused = writePlan((p) => {
      (p.definitions as Record<string, unknown>).demnd = {
        definition: "A typo'd key that no field's concept names at all.",
        notThis: ["x"],
      };
    });
    expect(() => loadPlan(unused)).toThrow(/definitions no field uses: demnd/);
  });
});
