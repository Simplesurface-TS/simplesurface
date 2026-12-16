/**
 * The template's look, read by code (template-look.ts) and drawn (labPaletteOf → layout → .pptx), on synthetic
 * templates with a known, unusual look. No model, no database.
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { layoutCover, themeFromSkill } from "@simplesurface/shared/design";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildPptx } from "../../slide-maker/pptx.js";
import { paletteOf, slideTheme } from "../../slide-maker/theme.js";
import { checkLookCarried } from "../lab-look-check.js";
import { capLabTemplate, labTemplateFromCompile } from "../lab-template.js";
import { closestMeasuredFont, labPaletteOf, readTemplateLook } from "../template-look.js";
import { PAINTED, paintedTemplate, THEMED, themedTemplate } from "./fixtures/synthetic-template.js";

const classic = themeFromSkill(
  readFileSync(
    fileURLToPath(
      new URL("../../../../../packages/shared/skills/design/theme/SKILL.md", import.meta.url)
    ),
    "utf8"
  )
);

describe("reading the template's look", () => {
  it("a themed template: the theme the first master uses (not theme1), role by role", () => {
    const look = readTemplateLook(themedTemplate());
    expect(look.themePath).toBe("ppt/theme/theme2.xml");
    expect(look.source).toBe("theme");
    expect(look.scheme.accent1).toBe(`#${THEMED.accent1}`);
    expect(look.scheme.dk1).toBe(`#${THEMED.dk1}`); // a sysClr's lastClr
    expect(look.scheme.minorFont).toBe("Georgia");
    expect(look.slide).toEqual({ widthPt: 960, heightPt: 540 });
    expect(look.tokens).toMatchObject({
      lookV: "1",
      source: "theme",
      paper: "#FFFFFF",
      ink: "#1A1A1A",
      titleInk: "#263238",
      accent: "#C2185B",
      band: "#263238",
      bandInk: "#FFFFFF",
      eyebrowInk: "#00796B",
      series1: "#C2185B",
      series6: "#0288D1",
      font: "Georgia",
      headFont: "Georgia",
      slide: "960x540",
    });
    // Every token has its reason; the record keeps them all (≤ 20 string entries).
    for (const k of Object.keys(look.tokens)) expect(look.reasons[k]).toBeTruthy();
    expect(Object.keys(look.tokens).length).toBeLessThanOrEqual(20);
  });

  it("a painted template over the stock Office scheme: the slides' colours are the look", () => {
    const look = readTemplateLook(paintedTemplate());
    expect(look.scheme.accent1).toBe("#4472C4"); // Office blue, which the slides never show
    expect(look.source).toBe("painted");
    // The stock master refers to the scheme 61 times; the slides never do, so the slides decide.
    expect(look.painted.schemeRefs).toBe(61);
    expect(look.why).toMatch(/refer to the scheme 0 time/);
    expect(look.tokens).toMatchObject({
      ink: PAINTED.ink,
      titleInk: PAINTED.ink,
      band: PAINTED.ink,
      accent: PAINTED.accent,
      tint: PAINTED.tint,
      font: PAINTED.font,
    });
    expect(look.tokens.accent).not.toBe("#4472C4");
  });

  it("a most-used accent under 3:1 on the page gives way to the next that holds 3:1; the pale one stays in the series", () => {
    const look = readTemplateLook(paintedTemplate("5DBEB3"));
    expect(look.tokens.accent).toBe(PAINTED.accent);
    expect(look.reasons.accent).toMatch(/most-used #5DBEB3 is .*:1; kept in the series/);
    expect(
      Object.entries(look.tokens).some(([k, v]) => k.startsWith("series") && v === "#5DBEB3")
    ).toBe(true);
  });
});

describe("the palette a lab Make draws in (labPaletteOf)", () => {
  it("maps the tokens onto classic; Georgia has a width table, so no measuring font", () => {
    const { palette, notes } = labPaletteOf(readTemplateLook(themedTemplate()).tokens, classic)!;
    expect(palette).toMatchObject({
      accent: "#C2185B",
      band: "#263238",
      titleInk: "#263238",
      tableHeadInk: "#263238",
      font: "Georgia",
    });
    expect(palette.series.slice(0, 2)).toEqual(["#C2185B", "#00796B"]);
    expect(palette.rating).toEqual(classic.rating); // nothing the template lacks is dropped
    expect(palette.measureFont).toBeUndefined();
    expect(notes).toEqual([]);
  });

  it("a text colour under AA falls back to classic's for that field, recorded", () => {
    const tokens = { ...readTemplateLook(themedTemplate()).tokens, ink: "#BBBBBB" };
    const { palette, notes } = labPaletteOf(tokens, classic)!;
    expect(palette.ink).toBe(classic.ink);
    expect(notes.join(" ")).toMatch(/ink #BBBBBB on #FFFFFF is .*classic/);
  });

  it("a font with no width table is measured with the closest that has one, noted", () => {
    expect(closestMeasuredFont("Calibri Light")).toBe("Calibri");
    expect(closestMeasuredFont("Cambria")).toBe("Georgia");
    expect(closestMeasuredFont("Verdana")).toBe("Arial");
    const { palette, notes } = labPaletteOf(readTemplateLook(paintedTemplate()).tokens, classic)!;
    expect(palette.font).toBe("Verdana");
    expect(palette.measureFont).toBe("Arial");
    expect(notes.some((n) => /Verdana.*measured as Arial/.test(n))).toBe(true);
  });

  it("a record seeded before this reader (themeGuess tokens, no lookV) draws classic", () => {
    expect(labPaletteOf({ paper: "#FFFFFF", ink: "#111111", font: "Arial" }, classic)).toBeNull();
    expect(labPaletteOf(undefined, classic)).toBeNull();
  });

  it("the lab record keeps every look token through its cap (seed → answers → Make)", () => {
    const tokens = readTemplateLook(themedTemplate()).tokens;
    const rec = labTemplateFromCompile({
      name: "Synthetic",
      slots: [
        {
          n: 2,
          title: "Market",
          sourceFile: "slide2.xml",
          fit: "supported",
          classic: { note: "x" },
        },
      ],
      themeTokens: tokens,
    });
    const capped = capLabTemplate(JSON.parse(JSON.stringify(rec)));
    expect(capped?.theme).toEqual(tokens);
  });
});

describe("the palette and font reach a rendered slide", () => {
  it("cover layout and the .pptx are drawn in the template's colours and named font", async () => {
    const lab = labPaletteOf(readTemplateLook(themedTemplate()).tokens, slideTheme("classic"))!;
    const palette = paletteOf("classic", lab.palette);
    const cover = layoutCover(
      { title: "Inference spend", subtitle: "A test", kind: "Slides", date: "14 November 2026" },
      palette
    );
    expect(cover.font).toBe("Georgia");
    const json = JSON.stringify(cover.elements);
    expect(json).toContain("#263238"); // the band
    const pptx = await buildPptx([{ layout: cover }], { title: "Inference spend" });
    const slideXml = strFromU8(unzipSync(new Uint8Array(pptx))["ppt/slides/slide1.xml"]!);
    expect(slideXml).toContain('typeface="Georgia"');
    expect(slideXml).toContain("263238");
    expect(slideXml).not.toContain('typeface="Arial"');
  });

  it("no lab palette: exactly the look's theme (the same object a normal deck draws in)", () => {
    expect(paletteOf("classic")).toBe(slideTheme("classic"));
    expect(paletteOf("classic", null)).toBe(slideTheme("classic"));
  });
});

describe("the output check (lab-look-check.ts)", () => {
  it("reads a file drawn in the template's look as carried, and a classic one as not", async () => {
    const tokens = readTemplateLook(themedTemplate()).tokens;
    const lab = labPaletteOf(tokens, slideTheme("classic"))!;
    const drawn = async (p: ReturnType<typeof slideTheme>) =>
      buildPptx(
        [1, 2].map(() => ({
          layout: layoutCover(
            { title: "Inference spend", subtitle: "Sub", kind: "Slides", date: "14 November 2026" },
            p
          ),
        })),
        { title: "t" }
      );
    const ours = checkLookCarried(
      new Uint8Array(await drawn(paletteOf("classic", lab.palette))),
      tokens
    )!;
    expect(ours.fonts).toMatchObject({ want: "Georgia", verdict: "match" });
    expect(ours.slide).toMatchObject({ want: "960x540", got: "960x540", verdict: "match" });
    expect(ours.carried).not.toBe("no");
    const theirs = checkLookCarried(new Uint8Array(await drawn(slideTheme("classic"))), tokens)!;
    expect(theirs.fonts.verdict).toBe("not");
    expect(theirs.accent.verdict).toBe("not");
    // No look on the record: no check.
    expect(checkLookCarried(new Uint8Array(await drawn(slideTheme("classic"))), {})).toBeNull();
  });
});
