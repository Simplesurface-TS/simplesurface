import { describe, expect, it } from "vitest";
import {
  SLIDE_THEME_KEY,
  layoutCover,
  measure,
  withFont,
  type DesignPalette,
} from "@simplesurface/shared/design";
import { snapshotOf } from "../../moe-content/cache.js";
import { withContentScope } from "../../moe-content/store.js";
import { buildPptx } from "../pptx.js";
import { slideTheme } from "../theme.js";
import { slidesXml } from "./fake-model.js";

/**
 * The look the code owned before the theme moved into the design skill (checks.ts PALETTE, pptx.ts FONT, 22 Oct 2026):
 * the repo's theme file must give exactly this, so an empty store draws today's slides byte for byte.
 */
const BEFORE: DesignPalette = {
  paper: "#FFFFFF",
  ink: "#1A2233",
  inkMuted: "#5B6576",
  inkFaint: "#7B8494",
  rule: "#D5DAE2",
  gridline: "#E8EBF0",
  titleInk: "#14264A",
  eyebrowInk: "#15766E",
  accent: "#1F9A90",
  band: "#14264A",
  bandInk: "#FFFFFF",
  tint: "#EDF6F5",
  grey: "#B7BFCA",
  // colour-gaps: the third series darkened to 3:1 on the white (#E3A53F was 2.16), and the dark ground's own series.
  series: ["#1F9A90", "#2A5B9A", "#C6861D", "#8A63B0", "#D46A55", "#7E8A99"],
  darkSeries: ["#3877C9", "#E3A53F", "#8A63B0", "#D46A55", "#7E8A99"],
  forecast: "#A9DAD5",
  rating: {
    Low: { bg: "#F7E6E0", fg: "#5A2A1E", mark: "#EDB8A6" },
    Medium: { bg: "#E8A48D", fg: "#3D1A10", mark: "#DA7D5F" },
    High: { bg: "#B6452C", fg: "#FFFFFF", mark: "#B6452C" },
  },
  tableRule: "#E3E7ED",
  tableHeadRule: "#14264A",
  tableHeadInk: "#14264A",
};

const COVER = {
  title: "Theme test",
  subtitle: "A subtitle",
  kind: "Market report",
  date: "22 October 2026",
};

describe("the slide theme (skill:design/theme/SKILL.md)", () => {
  it("the repo file is today's look: the old palette, set in Arial", () => {
    const { font, slides, ...palette } = slideTheme();
    expect(palette).toEqual(BEFORE);
    expect(font).toBe("Arial");
    // The HTML deck's (simpleslides) tokens ride along in their own block; the .pptx never reads them.
    expect(slides).toMatchObject({
      accent: "#1F9A90",
      accentInk: "#11766D",
      darkGround: "#0B1730",
    });
  });

  // Review of PR #915, finding 5: a published theme with valid JSON but keys missing used to crash every deck's layout.
  it("a published theme with keys missing or of the wrong shape keeps the repo's for those keys", () => {
    const fence = "`".repeat(3);
    const skill = (json: string) => [
      "# Theme",
      "",
      "## Theme",
      "",
      `${fence}json`,
      json,
      fence,
      "",
    ];
    const published = (json: string) =>
      withContentScope(
        {
          snap: snapshotOf(7, { [SLIDE_THEME_KEY]: { v: skill(json).join("\n"), base: null } }),
          drafts: null,
          draftOf: null,
        },
        slideTheme
      );
    const accentOnly = published(`{ "accent": "#FF0000", "font": "Georgia" }`);
    // A published theme with no "slides" block keeps the repo's simpleslides tokens.
    const slides = expect.objectContaining({ accentInk: "#11766D" });
    // colour-gaps: but never the repo's dark series: a theme published without its own draws its own series on the
    // dark ground, as before (they would not be its colours).
    const { darkSeries: _repo, ...OWN } = BEFORE;
    expect(accentOnly).toEqual({ ...OWN, accent: "#FF0000", font: "Georgia", slides });
    expect(() => layoutCover(COVER, accentOnly)).not.toThrow();

    const wrongShapes = published(
      `{ "paper": 3, "series": "red", "rating": { "Low": 1, "High": { "bg": "#000000" } }, "extra": "x" }`
    );
    expect(wrongShapes).toEqual({
      ...OWN,
      rating: { ...BEFORE.rating, High: { ...BEFORE.rating.High, bg: "#000000" } },
      font: "Arial",
      slides,
    });
    expect(published("[1, 2]")).toEqual({ ...BEFORE, font: "Arial", slides });
  });

  it("the .pptx is set in each slide's font and on its paper", async () => {
    const georgia = layoutCover(COVER, { ...BEFORE, font: "Georgia", paper: "#FAF7F0" });
    const arial = layoutCover(COVER, BEFORE);
    const xml = slidesXml(
      await buildPptx([{ layout: georgia }, { layout: arial }], { title: "t" })
    );
    expect(xml.get(1)).toContain('typeface="Georgia"');
    expect(xml.get(1)).not.toContain('typeface="Arial"');
    expect(xml.get(1)).toContain("FAF7F0");
    expect(xml.get(2)).toContain('typeface="Arial"');
    expect(xml.get(2)).not.toContain('typeface="Georgia"');
  });

  it("text is measured with the font's own widths; a font with no table with Arial's", () => {
    const text = "Revenue grew 12% in 2025";
    const arial = measure(text, 18);
    expect(withFont("Calibri", () => measure(text, 18))).toBeLessThan(arial);
    expect(withFont("Times New Roman", () => measure(text, 18))).not.toBe(arial);
    expect(withFont("Georgia", () => measure(text, 18))).not.toBe(arial);
    expect(withFont("Some Unlisted Font", () => measure(text, 18))).toBe(arial);
    // The table before is put back.
    expect(measure(text, 18)).toBe(arial);
  });

  it("a layout says the font it was set in and its paper", () => {
    expect(layoutCover(COVER, { ...BEFORE, font: "Calibri" })).toMatchObject({
      font: "Calibri",
      paper: "#FFFFFF",
    });
    expect(layoutCover(COVER, BEFORE).font).toBeUndefined();
  });
});
