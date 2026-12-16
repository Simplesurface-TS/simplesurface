import { describe, expect, it } from "vitest";
import { gradePlannedVsSlots } from "../lab-grade.js";
import { asLabBlocks, asLabSkeleton, mergeLabOutlineRows, neutralJobTitle } from "../lab-layout.js";
import {
  labLayoutDefaultLine,
  labTemplateFromCompile,
  mergeLabTemplateHints,
  summarizeLabVerify,
  thinOfFilledSlide,
  verifyLabPlan,
} from "../lab-template.js";
import type { SlotMapping } from "../types.js";

describe("lab-layout", () => {
  it("validates Classic skeleton and blocks", () => {
    expect(asLabSkeleton("panel")).toBe("panel");
    expect(asLabSkeleton("nope")).toBeUndefined();
    expect(asLabBlocks(["kpi_tiles", "bogus"])).toEqual(["kpi_tiles"]);
    expect(asLabBlocks(["nope"])).toBeUndefined();
  });

  it("strips claim tails into neutral job titles", () => {
    expect(neutralJobTitle("GPU spend: $1.2B")).toBe("GPU spend");
    expect(neutralJobTitle("Win rate 42%")).toMatch(/Win rate/i);
  });

  it("merges lab row fields by index when successor omits them", () => {
    const prior = [
      {
        title: "A",
        from: {},
        labSkeleton: "full" as const,
        labBlocks: ["table"],
        labNeeds: "prove spend",
      },
    ];
    const next = [{ title: "A researched", from: { answers: [1] } }];
    const merged = mergeLabOutlineRows(prior, next);
    expect(merged[0]!.labSkeleton).toBe("full");
    expect(merged[0]!.labBlocks).toEqual(["table"]);
    expect(merged[0]!.labNeeds).toBe("prove spend");
    expect(merged[0]!.from).toEqual({ answers: [1] });
  });
});

const slots: SlotMapping[] = [
  {
    n: 1,
    title: "Cover",
    sourceFile: "a",
    fit: "supported",
    classic: { note: "role: cover" },
  },
  {
    n: 2,
    title: "Spend",
    sourceFile: "a",
    fit: "supported",
    classic: { skeleton: "full", blocks: ["table"], note: "table" },
  },
  {
    n: 3,
    title: "Tiles",
    sourceFile: "a",
    fit: "supported",
    classic: { skeleton: "panel", blocks: ["kpi_tiles"], note: "kpis" },
  },
];

describe("lab-grade", () => {
  it("grades met / partly / not", () => {
    const rows = gradePlannedVsSlots(
      [
        { skeleton: "full", blocks: ["table"], headline: "Spend" },
        { skeleton: "panel", blocks: ["points"], headline: "Tiles" },
      ],
      slots
    );
    expect(rows.map((r) => r.grade)).toEqual(["met", "partly"]);
  });
});

describe("lab-template", () => {
  it("builds one record from compile slots (skips cover)", () => {
    const rec = labTemplateFromCompile({
      name: "Brief",
      slots,
      themeTokens: { accent: "#123" },
      disciplines: ["Keep claims dense"],
      corePrinciple: "One idea per slide",
    });
    expect(rec.slides).toHaveLength(2);
    expect(rec.slides[0]!.skeleton).toBe("full");
    expect(rec.houseRules).toEqual(["One idea per slide", "Keep claims dense"]);
    expect(rec.theme?.accent).toBe("#123");
  });

  it("merges template record + row lab fields across Research", () => {
    const prior = {
      labTemplate: labTemplateFromCompile({ name: "Brief", slots }),
      outline: [
        {
          title: "Spend job",
          from: {},
          labSkeleton: "full" as const,
          labBlocks: ["table"],
        },
      ],
    };
    const next = {
      outline: [{ title: "Spend researched", from: { answers: [1] } }],
    };
    const merged = mergeLabTemplateHints(prior, next);
    expect(merged.labTemplate?.name).toBe("Brief");
    expect(merged.outline?.[0]!.labSkeleton).toBe("full");
    expect(merged.outline?.[0]!.from).toEqual({ answers: [1] });
  });

  it("default line tells the planner it may depart with why", () => {
    expect(labLayoutDefaultLine({ labSkeleton: "two", labBlocks: ["column", "points"] })).toMatch(
      /Use it unless the material doesn't fit/
    );
  });

  it("verifies match / departure±reason / thin without overriding", () => {
    const template = labTemplateFromCompile({ name: "Brief", slots });
    const rows = verifyLabPlan({
      planned: [
        {
          skeleton: "full",
          blocks: ["table"],
          headline: "Spend",
          from: [],
          followed: true,
        },
        {
          skeleton: "two",
          blocks: ["column"],
          headline: "Tiles",
          from: [],
          followed: false,
          why: "need a chart not tiles",
        },
      ],
      template,
      filled: [
        { blocks: [{ type: "table", rows: [["a", "b"]] }] },
        { blocks: [{ type: "column", series: [{ values: [1] }] }] },
      ],
    });
    expect(rows[0]!.matched).toBe(true);
    expect(rows[1]!.departed).toBe(true);
    expect(rows[1]!.reasonGiven).toBe(true);
    expect(rows[1]!.thin).toBe(true);
    const sum = summarizeLabVerify(rows);
    expect(sum.followedShare).toBe(0.5);
    expect(sum.departedWithReason).toBe(1);
    expect(sum.thin).toBe(1);
  });

  it("thinOfFilledSlide flags empty charts", () => {
    expect(
      thinOfFilledSlide({ blocks: ["column"] }, { blocks: [{ type: "column", series: [] }] }).thin
    ).toBe(true);
  });
});
