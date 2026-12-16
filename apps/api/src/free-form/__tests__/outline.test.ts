// Report outlines (slice 2): every file in reports/ validates, and each section maps straight to
// the research loop's section request.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listPlans } from "../../probe0/plan.js";
import { SECTION_MAX_WORDS } from "../brief.js";
import {
  isOutlineId,
  listOutlines,
  loadOutlineById,
  parseOutline,
  sectionRequestFromOutline,
} from "../outline.js";

const minimal = {
  id: "demo",
  title: "Demo report",
  brief: "What the report is for.",
  sections: [{ id: "one", title: "One", covers: "a; b" }],
};

describe("report outlines", () => {
  it("every outline in reports/ validates, and no outline id is also a plan id", () => {
    const outlines = listOutlines();
    expect(outlines.map((o) => o.id)).toContain("test-3");
    const planIds = new Set(listPlans().map((p) => p.id));
    for (const o of outlines) expect(planIds.has(o.id)).toBe(false);
  });

  it("test-3: three India e2w sections, each a section request with the outline's scope", () => {
    const outline = loadOutlineById("test-3");
    expect(outline.sections.map((s) => s.id)).toEqual(["market-size", "oem-shares", "policy"]);
    const req = sectionRequestFromOutline(outline, outline.sections[0]!);
    expect(req).toEqual({
      brief: outline.brief,
      section_title: "Market size and growth",
      section_spec: {
        covers: outline.sections[0]!.covers,
        tables_wanted: outline.sections[0]!.tables_wanted,
        must_include: outline.sections[0]!.must_include,
      },
      report_title: "India electric two-wheelers",
      region: "India",
      period: "FY2022–FY2026",
      currency: "INR",
      max_words: SECTION_MAX_WORDS,
      include_pages: true,
    });
  });

  it("a section may leave out tables and figures; a report may leave out its scope", () => {
    const outline = parseOutline(minimal);
    const req = sectionRequestFromOutline(outline, outline.sections[0]!);
    expect(req.section_spec).toEqual({ covers: "a; b", tables_wanted: [], must_include: [] });
    expect(req).not.toHaveProperty("region");
  });

  it("refuses a repeated section id, a missing field, an unknown key and a bad id, by name", () => {
    const again = { ...minimal, sections: [...minimal.sections, ...minimal.sections] };
    expect(() => parseOutline(again, "x.report.json")).toThrow(
      /x\.report\.json is not a valid report outline: .*section id 'one' is repeated/
    );
    expect(() => parseOutline({ ...minimal, sections: [{ id: "one", title: "One" }] })).toThrow(
      /sections\.0\.covers/
    );
    expect(() => parseOutline({ ...minimal, sectionz: [] })).toThrow(/sectionz/);
    expect(() => parseOutline({ ...minimal, id: "Not An Id" })).toThrow(/lowercase words/);
    expect(() => parseOutline({ ...minimal, sections: [] })).toThrow(/sections/);
  });

  it("a file's id must match its name; unknown ids are refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "outlines-"));
    try {
      writeFileSync(join(dir, "demo.report.json"), JSON.stringify(minimal));
      writeFileSync(join(dir, "notes.json"), "{}");
      expect(listOutlines(dir).map((o) => o.id)).toEqual(["demo"]);
      expect(isOutlineId("demo", dir)).toBe(true);
      expect(isOutlineId("../demo", dir)).toBe(false);
      expect(() => loadOutlineById("nope", dir)).toThrow(/unknown report outline 'nope'/);
      writeFileSync(join(dir, "other.report.json"), JSON.stringify(minimal));
      expect(() => listOutlines(dir)).toThrow(/other\.report\.json .* its id is 'demo'/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
