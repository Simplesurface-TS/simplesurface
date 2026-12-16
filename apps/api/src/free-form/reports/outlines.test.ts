// Shape checks for the report outlines in this folder (*.report.json). Plain JSON parsing only --
// no loader code lives here (see apps/api/src/free-form/reports/ for the loader, owned elsewhere).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

type Section = {
  id: string;
  title: string;
  covers: string;
  tables_wanted?: string[];
  must_include: string[];
};

type ReportOutline = {
  id: string;
  title: string;
  brief: string;
  region: string;
  period: string;
  currency: string;
  sections: Section[];
};

const REQUIRED_COUNTS: Record<string, number> = {
  "in-e2w-full": 25,
  "containerboard-full": 12,
};

function loadOutlines(): { file: string; data: ReportOutline }[] {
  return readdirSync(HERE)
    .filter((name) => name.endsWith(".report.json"))
    .sort()
    .map((file) => ({
      file,
      data: JSON.parse(readFileSync(join(HERE, file), "utf8")) as ReportOutline,
    }));
}

describe("report outlines", () => {
  const outlines = loadOutlines();

  it("finds at least the two outlines this slice adds", () => {
    const ids = outlines.map((o) => o.data.id);
    expect(ids).toContain("in-e2w-full");
    expect(ids).toContain("containerboard-full");
  });

  it.each(loadOutlines())("$file has the required top-level shape", ({ data }) => {
    expect(typeof data.id).toBe("string");
    expect(data.id.length).toBeGreaterThan(0);
    expect(typeof data.title).toBe("string");
    expect(data.title.length).toBeGreaterThan(0);
    expect(typeof data.brief).toBe("string");
    expect(data.brief.trim().length).toBeGreaterThan(0);
    expect(typeof data.region).toBe("string");
    expect(data.region.length).toBeGreaterThan(0);
    expect(typeof data.period).toBe("string");
    expect(data.period.length).toBeGreaterThan(0);
    expect(typeof data.currency).toBe("string");
    expect(data.currency.length).toBeGreaterThan(0);
    expect(Array.isArray(data.sections)).toBe(true);
    expect(data.sections.length).toBeGreaterThanOrEqual(1);
  });

  it.each(loadOutlines())(
    "$file has the expected section count, if one is pinned",
    ({ file, data }) => {
      const expected = REQUIRED_COUNTS[data.id];
      if (expected === undefined) {
        expect(data.sections.length).toBeGreaterThanOrEqual(1);
        return;
      }
      expect(data.sections.length).toBe(expected);
      void file;
    }
  );

  it.each(loadOutlines())("$file has well-formed, unique sections", ({ data }) => {
    const seenIds = new Set<string>();
    for (const section of data.sections) {
      expect(typeof section.id).toBe("string");
      expect(section.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(seenIds.has(section.id)).toBe(false);
      seenIds.add(section.id);

      expect(typeof section.title).toBe("string");
      expect(section.title.trim().length).toBeGreaterThan(0);

      expect(typeof section.covers).toBe("string");
      expect(section.covers.trim().length).toBeGreaterThan(0);
      const coversParts = section.covers.split("; ").map((p) => p.trim());
      expect(coversParts.length).toBeGreaterThanOrEqual(2);
      expect(coversParts.length).toBeLessThanOrEqual(5);
      for (const part of coversParts) {
        expect(part.length).toBeGreaterThan(0);
      }

      if (section.tables_wanted !== undefined) {
        expect(Array.isArray(section.tables_wanted)).toBe(true);
        expect(section.tables_wanted.length).toBeLessThanOrEqual(2);
        for (const t of section.tables_wanted) {
          expect(typeof t).toBe("string");
          expect(t.trim().length).toBeGreaterThan(0);
        }
      }

      expect(Array.isArray(section.must_include)).toBe(true);
      expect(section.must_include.length).toBeGreaterThanOrEqual(1);
      // 3–8 figures a section is the authoring rule for the full outlines; test fixtures such as
      // test-3 group several figures into one line.
      if (REQUIRED_COUNTS[data.id] !== undefined) {
        expect(section.must_include.length).toBeGreaterThanOrEqual(3);
        expect(section.must_include.length).toBeLessThanOrEqual(8);
      }
      for (const m of section.must_include) {
        expect(typeof m).toBe("string");
        expect(m.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("in-e2w-full's market section matches the existing single-section India E2W plan", () => {
    const e2w = outlines.find((o) => o.data.id === "in-e2w-full")?.data;
    expect(e2w).toBeDefined();
    const marketSection = e2w!.sections.find((s) => s.id === "market-size");
    expect(marketSection).toBeDefined();
    // section-c.plan.json (the existing single-section India E2W market plan) covers sales volume,
    // growth and penetration -- the same ground as this outline's market-size section.
    expect(marketSection!.covers.toLowerCase()).toContain("sales");
  });
});
