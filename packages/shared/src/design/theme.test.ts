import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { themeFromSkill, themeToSkill } from "./theme.js";

const SKILL = readFileSync(
  path.resolve(__dirname, "../../skills/design/theme/SKILL.md"),
  "utf8"
).replace(/\r\n/g, "\n");

describe("themeToSkill (the Bench's Design save)", () => {
  it("writes the repo theme back byte for byte", () => {
    expect(themeToSkill(SKILL, themeFromSkill(SKILL))).toBe(SKILL);
  });

  it("changes only the JSON block, and the change reads back", () => {
    const theme = themeFromSkill(SKILL);
    const next = themeToSkill(SKILL, {
      ...theme,
      accent: "#AA3311",
      series: ["#AA3311", ...theme.series.slice(1)],
      rating: { ...theme.rating, High: { bg: "#000000", fg: "#FFFFFF", mark: "#111111" } },
      font: "Georgia",
    });
    const back = themeFromSkill(next);
    expect(back.accent).toBe("#AA3311");
    expect(back.series[0]).toBe("#AA3311");
    expect(back.rating.High.bg).toBe("#000000");
    expect(back.font).toBe("Georgia");
    const outside = (t: string) => t.replace(/```json\n[\s\S]*?\n```/, "");
    expect(outside(next)).toBe(outside(SKILL));
    expect(next).toContain('"accent": "#AA3311",');
  });

  it("refuses a skill with no JSON block", () => {
    expect(() => themeToSkill("# Slide theme\n\nNo block.", themeFromSkill(SKILL))).toThrow(
      /no JSON block/
    );
  });
});
