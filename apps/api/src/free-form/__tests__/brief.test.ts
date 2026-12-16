import { describe, expect, it } from "vitest";
import { loadPlanById, loadRegistryById } from "../../probe0/plan.js";
import { mustIncludeLines, periodHint, sectionRequestFromPlan } from "../brief.js";

describe("free-form brief from a plan", () => {
  it("section C: every field as a must-include line, with region, period and currency hints", () => {
    const plan = loadPlanById("section-c");
    const req = sectionRequestFromPlan(plan, loadRegistryById("section-c"));
    expect(req.report_title).toBe("India electric two-wheelers");
    expect(req.section_title).toBe("Market");
    expect(req.region).toBe("India");
    expect(req.period).toBe("FY2022 to FY2026; 2019 to 2025");
    expect(req.currency).toBe("USD, INR");
    expect(req.max_words).toBe(900);
    expect(req.include_pages).toBe(true);
    expect(req.section_spec.must_include).toContain(
      "India electric two-wheeler market · Sales volume (units): FY2022, FY2023, FY2024, FY2025, FY2026"
    );
    expect(req.section_spec.must_include).toContain(
      "OEM shares of E2W sales · Ola Electric: FY2026, FY2025"
    );
    expect(req.section_spec.covers).toBe(
      "India electric two-wheeler market; E2W penetration; OEM shares of E2W sales; Government support; Charging infrastructure"
    );
    expect(req.section_spec.tables_wanted).toEqual([
      "India electric two-wheeler market",
      "OEM shares of E2W sales",
    ]);
    expect(req.brief).toMatch(/^A report on India electric two-wheelers for business readers\./);
    expect(req.brief).toContain("fiscal years");
  });

  it("covers every plan field: each label's head and last part appear in some line", () => {
    for (const id of ["section-c", "uk-qsr", "section-a"]) {
      const plan = loadPlanById(id);
      const lines = mustIncludeLines(plan.fields);
      for (const f of plan.fields) {
        const parts = f.label.split(" · ");
        const head = parts.slice(0, -1).join(" · ");
        expect(lines.some((l) => l.startsWith(head) && l.includes(parts.at(-1)!))).toBe(true);
      }
    }
  });

  it("no fiscal note and calendar years only for the UK plan", () => {
    const req = sectionRequestFromPlan(loadPlanById("uk-qsr"), loadRegistryById("uk-qsr"));
    expect(req.region).toBe("UK");
    expect(req.period).toBe("2022 to 2025");
    expect(req.currency).toBe("GBP");
    expect(req.brief).not.toContain("fiscal");
  });

  it("quarters sort by year then quarter", () => {
    const f = (period: string) => ({ period }) as Parameters<typeof periodHint>[0][number];
    expect(periodHint([f("Q3 2026"), f("Q2 2025"), f("Q1 2026")])).toBe("Q2 2025 to Q3 2026");
  });
});
