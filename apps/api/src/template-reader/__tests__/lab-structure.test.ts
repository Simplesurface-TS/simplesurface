/**
 * The template's structure by meaning (lab-structure.ts): job titles, the storyline a deck of N rows keeps, the library
 * the planner picks from, code's check of the picks, and the grade of the DRAWN slides against them. The Consulting
 * Report slots are the staging walk's compile (13 Nov).
 */
import { describe, expect, it } from "vitest";
import type { PlannedSlide } from "../../slide-maker/prompts.js";
import {
  applyLabTemplateToOutline,
  capLabTemplate,
  labTemplateFromCompile,
} from "../lab-template.js";
import {
  checkPicks,
  coverageOf,
  gradeByPick,
  jobTitleOf,
  labLibraryPrompt,
  libraryOf,
  storylineOf,
} from "../lab-structure.js";
import { outlineInFromJobSeed } from "../seed-outline.js";
import { CONSULTING_REPORT_SLOTS } from "./fixtures/consulting-report-slots.js";

describe("seed titles are the template slide's job, not its role word", () => {
  it("strips figures and dates, keeps the job, sentence case", () => {
    expect(jobTitleOf("Stakeholder Map")).toBe("Stakeholder map");
    expect(jobTitleOf("Option B: Selective Expansion")).toBe("Option B: selective expansion");
    expect(jobTitleOf("Implementation: Mobilise (Days 0–30)")).toBe("Implementation: mobilise");
    expect(jobTitleOf("Financial Impact: Returns & Payback")).toBe(
      "Financial impact: returns & payback"
    );
    expect(jobTitleOf("ESG Landscape 2025")).toBe("ESG landscape");
    expect(jobTitleOf("GPU spend: $1.2B")).toBe("GPU spend");
  });

  it("Consulting Report seeds 12 rows of its storyline, each the job and what it is for (walk: 27 role words)", () => {
    const rows = outlineInFromJobSeed({ outlineSeed: [], slots: CONSULTING_REPORT_SLOTS });
    expect(rows.map((r) => r.title)).toEqual([
      "Executive summary — high-level summary of key findings",
      "Engagement context & objectives — describes the context and goals of the engagement",
      "Current state — details the current situation",
      "Performance metrics — presents key performance data",
      "Key insight — presents the central insight of the analysis",
      "Strategic options — outlines three strategic paths forward",
      "Options comparison — compares the trade-offs between options",
      "Recommendation — presents the recommended course of action",
      "Implementation: mobilise — details the first phase of implementation",
      "Financial impact: investment requirement — presents financial investment details",
      "Risks & mitigation — outlines risks and mitigation strategies",
      "Sources & methodology — lists sources and methodology used",
    ]);
    // No role word, no contents or thank-you page, every row with its slide's layout.
    expect(rows.some((r) => /^(exhibit|argument|thesis|other|appendix)$/.test(r.title))).toBe(
      false
    );
    expect(rows.find((r) => r.title.startsWith("Options comparison"))).toMatchObject({
      labSkeleton: "full",
      labBlocks: ["table"],
    });
    expect(
      outlineInFromJobSeed({ outlineSeed: [], slots: CONSULTING_REPORT_SLOTS, max: 30 })
    ).toHaveLength(25);
    expect(storylineOf(CONSULTING_REPORT_SLOTS, 5).map((s) => s.n)).toEqual([3, 4, 6, 12, 17]);
  });
});

describe("the record keeps the whole template as a library", () => {
  const rec = labTemplateFromCompile({ name: "Consulting Report", slots: CONSULTING_REPORT_SLOTS });
  const library = libraryOf(rec);

  it("every content slide by its own number; no cover, contents or thank-you page; survives the cap", () => {
    expect(library).toHaveLength(25);
    expect(library[0]).toMatchObject({
      id: "t3",
      title: "Executive summary",
      skeleton: "summary",
      blocks: ["kpi_tiles"],
      needs: "high-level summary of key findings",
    });
    expect(library.map((s) => s.id)).not.toContain("t2");
    expect(library.map((s) => s.id)).not.toContain("t28");
    expect(libraryOf(capLabTemplate(JSON.parse(JSON.stringify(rec))))).toEqual(library);
  });

  it("never lays its slides onto rows by position (a record from before the library still does)", () => {
    const rows = [{ title: "Market size forecasts", from: {} }];
    expect(applyLabTemplateToOutline(rows, rec)).toEqual(rows);
    const old = { name: "old", slides: [{ i: 1, title: "exhibit", skeleton: "full" as const }] };
    expect(applyLabTemplateToOutline(rows, old)[0]).toMatchObject({ labSkeleton: "full" });
  });

  it("the planning call's lab lines name every slide and ask for tpl and why", () => {
    const p = labLibraryPrompt(library);
    expect(p.block).toContain(
      "t7 · Stakeholder map · panel + points · for: maps out stakeholders involved"
    );
    expect(p.block).toContain("t16 · Options comparison · full + table");
    expect(p.rule).toMatch(/tpl: .*judged by what the row says \(not its position\)/);
    expect(p.shapeExtra).toBe(',"tpl":"t4","why":"…"');
  });
});

const plan = (o: Partial<PlannedSlide>): PlannedSlide => ({
  skeleton: "panel",
  blocks: ["points"],
  headline: "h",
  from: [],
  ...o,
});

describe("code checks the planner's picks", () => {
  const library = libraryOf(labTemplateFromCompile({ name: "CR", slots: CONSULTING_REPORT_SLOTS }));

  it("an id the template does not have is dropped, said why; a real pick stands and is not forced", () => {
    const [a, b, c] = checkPicks(
      [
        plan({ tpl: "t16", blocks: ["column"] }),
        plan({ tpl: "t99" }),
        plan({ tpl: "none", why: "no fit" }),
      ],
      library
    );
    expect(a).toMatchObject({ tpl: "t16", skeleton: "panel", blocks: ["column"] });
    expect(b!.tpl).toBeUndefined();
    expect(b!.why).toMatch(/picked t99, which the template does not have/);
    expect(c).toMatchObject({ tpl: "none", why: "no fit" });
  });

  it("the forced arm draws the picked slide's layout", () => {
    const [a] = checkPicks([plan({ tpl: "t16", blocks: ["column"] })], library, true);
    expect(a).toMatchObject({ tpl: "t16", skeleton: "full", blocks: ["table"] });
  });
});

describe("the grade reads the DRAWN slides against their picks", () => {
  const library = libraryOf(labTemplateFromCompile({ name: "CR", slots: CONSULTING_REPORT_SLOTS }));

  it("met / partly / not / none from the filled slide, not the plan; coverage of the library", () => {
    const rows = gradeByPick({
      library,
      slides: [
        // Planned ranked bars, drawn as a donut (walk slide 10): judged on the donut.
        {
          planned: plan({ tpl: "t16", skeleton: "full", blocks: ["bar_ranked"] }),
          slide: { skeleton: "full", blocks: [{ type: "donut", parts: [1, 2] }] },
        },
        {
          planned: plan({ tpl: "t16", skeleton: "full", blocks: ["table"] }),
          slide: { skeleton: "full", blocks: [{ type: "table", rows: [1] }] },
        },
        {
          planned: plan({ tpl: "t3", skeleton: "panel", blocks: ["kpi_tiles"], why: "no summary" }),
          slide: { skeleton: "panel", blocks: [{ type: "kpi_tiles", tiles: [1] }] },
        },
        {
          planned: plan({ tpl: "none", why: "nothing fits" }),
          slide: { skeleton: "panel", blocks: [] },
        },
      ],
    });
    expect(rows.map((r) => r.grade)).toEqual(["partly", "met", "partly", "none"]);
    expect(rows[0]!.drawn).toEqual({ skeleton: "full", blocks: ["donut"] });
    expect(rows[0]).toMatchObject({ slide: 2, tpl: "t16", departed: true, reasonGiven: false });
    expect(rows[2]).toMatchObject({ departed: true, reasonGiven: true });
    expect(rows[3]).toMatchObject({ tpl: "none", departed: true, reasonGiven: true });
    expect(coverageOf(rows, library)).toEqual({ used: ["t16", "t3"], share: 0.08, library: 25 });
  });
});
