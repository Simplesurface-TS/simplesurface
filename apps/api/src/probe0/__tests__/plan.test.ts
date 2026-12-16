// P1 tests (PROBE-0-BRIEF-2026-09-24.md §7, §12 step 1).
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE0_ROOT = join(HERE, "..");

describe("probe0 P1: load plan", () => {
  const plan = loadPlan();

  it("has 45 fields", () => {
    expect(plan.fields).toHaveLength(45);
  });

  it("has 7 + 18 + 8 + 12 fields by exhibit", () => {
    const byExhibit: Record<string, number> = {};
    for (const field of plan.fields)
      byExhibit[field.exhibitId] = (byExhibit[field.exhibitId] ?? 0) + 1;
    expect(byExhibit).toEqual({
      "market.demand": 7,
      "market.cost_structure": 18,
      "market.trade": 8,
      "market.energy": 12,
    });
  });

  it("has 10 targets", () => {
    expect(plan.targets).toHaveLength(10);
  });

  it("covers every field id exactly once across targets", () => {
    const fromTargets = plan.targets.flatMap((t) => t.fieldIds).sort();
    const fromFields = plan.fields.map((f) => f.id).sort();
    expect(fromTargets).toEqual(fromFields);
  });

  it("carries no value, evidencePlan, passagePlan or provenance key (read from the file on disk)", () => {
    const raw = readFileSync(join(PROBE0_ROOT, "data", "section-a.plan.json"), "utf8");
    const parsed = JSON.parse(raw) as { fields: Record<string, unknown>[] };
    for (const field of parsed.fields) {
      expect(field).not.toHaveProperty("value");
      expect(field).not.toHaveProperty("evidencePlan");
      expect(field).not.toHaveProperty("passagePlan");
      expect(field).not.toHaveProperty("provenance");
    }
  });

  it("loads the registry with regions, concepts, query templates and an empty knownUrls (CTPO ruling §15.2)", () => {
    const registry = loadRegistry();
    expect(registry.regions.global).toContain("global");
    expect(registry.otherRegions).toContain("EU-27");
    expect(Object.keys(registry.queryTemplates)).toEqual(
      expect.arrayContaining(["T1", "T2-T4", "T5-T8", "T9", "T10"])
    );
    expect(registry.knownUrls).toEqual([]);
  });

  it("rejects a plan file whose fields carry a forbidden key", () => {
    const dir = mkdtempSync(join(tmpdir(), "probe0-plan-test-"));
    const badPath = join(dir, "bad-plan.json");
    const bad = { ...plan, fields: [{ ...plan.fields[0], value: 42 }] };
    writeFileSync(badPath, JSON.stringify(bad));
    try {
      expect(() => loadPlan(badPath)).toThrow(/forbidden key: value/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("no file outside dry/ imports dry/answer-key.json", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "dry") continue; // dry/ itself is allowed to import the answer key
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith(".ts") && entry.name !== "plan.test.ts") {
          const text = readFileSync(full, "utf8");
          // An actual import/require of the answer key, not prose mentioning its name.
          if (
            /(?:from\s+["'][^"']*answer-key\.json["']|require\(["'][^"']*answer-key\.json["']\))/.test(
              text
            )
          ) {
            offenders.push(full);
          }
        }
      }
    };
    walk(PROBE0_ROOT);
    expect(offenders).toEqual([]);
  });
});
