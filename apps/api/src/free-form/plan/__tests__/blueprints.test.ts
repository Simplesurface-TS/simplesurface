import { describe, expect, it } from "vitest";
import { parseOutline } from "../../outline.js";
import { BLUEPRINTS, blueprintSchema, fillSlots, REPORT_TYPES } from "../blueprints/index.js";

const SCOPE = {
  subject: "electric two-wheelers",
  region: "India",
  period: "FY2020–FY2030",
  currency: "INR",
};

describe("blueprints", () => {
  it("has one blueprint per report type, each keyed by its own type", () => {
    for (const type of REPORT_TYPES) expect(BLUEPRINTS[type].type).toBe(type);
  });

  it.each(REPORT_TYPES)("the %s blueprint validates", (type) => {
    const parsed = blueprintSchema.safeParse(BLUEPRINTS[type]);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
  });

  it.each(REPORT_TYPES)(
    "every section of the %s blueprint, filled, is a valid outline section",
    (type) => {
      const b = BLUEPRINTS[type];
      const outline = parseOutline({
        id: "blueprint-check",
        title: "Check",
        brief: "Check",
        sections: b.sections.map((s) => ({
          id: s.id,
          title: fillSlots(s.title, SCOPE),
          covers: s.covers.map((c) => fillSlots(c, SCOPE)).join("; "),
          tables_wanted: s.tables.map((t) => fillSlots(t, SCOPE)),
          must_include: s.figures.map((f) => fillSlots(f, SCOPE)),
        })),
      });
      expect(outline.sections).toHaveLength(b.sections.length);
      for (const s of outline.sections) {
        expect(`${s.title} ${s.covers} ${s.must_include.join(" ")}`).not.toMatch(/[{}]/);
      }
    }
  );

  it("rejects an unknown slot and a missing core", () => {
    const bad = structuredClone(BLUEPRINTS.market);
    bad.sections[0]!.title = "{topic} size";
    expect(blueprintSchema.safeParse(bad).success).toBe(false);
    const noCore = structuredClone(BLUEPRINTS.market);
    for (const s of noCore.sections) s.core = false;
    expect(blueprintSchema.safeParse(noCore).success).toBe(false);
  });

  it("fills slots and leaves no dangling commas when a slot is empty", () => {
    expect(fillSlots("{subject} market size, {currency}, latest", SCOPE)).toBe(
      "electric two-wheelers market size, INR, latest"
    );
    expect(fillSlots("Size, {currency}", { ...SCOPE, currency: "" })).toBe("Size");
  });
});
