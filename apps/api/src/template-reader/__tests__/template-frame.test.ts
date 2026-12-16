/**
 * The template's frame, read by code (template-frame.ts), laid on the lab palette, and checked back from a file
 * (lab-look-check.ts): synthetic light and dark templates with a known frame, and the perceptual colour distance.
 */
import { describe, expect, it } from "vitest";
import { contrast } from "@simplesurface/shared/design";
import { slideTheme } from "../../slide-maker/theme.js";
import { checkFrame, deltaE2000, NEAR_DE } from "../lab-look-check.js";
import type { LibrarySlide } from "../lab-structure.js";
import { capLabTemplate, labTemplateFromCompile } from "../lab-template.js";
import { frameSections, labFrameOf, readTemplateFrame } from "../template-frame.js";
import { labPaletteOf, readTemplateLook } from "../template-look.js";
import { DARK, framedTemplate, LIGHT } from "./fixtures/framed-template.js";

const lab = (bytes: Uint8Array) => {
  const frame = readTemplateFrame(bytes);
  const look = readTemplateLook(bytes, frame.tokens.paper);
  return {
    frame,
    look,
    drawn: labPaletteOf(look.tokens, slideTheme("classic"), frame.tokens, labFrameOf)!,
  };
};

describe("the template's frame, read from its slides", () => {
  it("a light template: light large title, tracked numbered label, top bar, divider, '02 / 04' footer, dark cover", () => {
    const { tokens, labels } = readTemplateFrame(framedTemplate(LIGHT));
    expect(tokens).toMatchObject({
      frameV: "1",
      paper: "#FFFFFF",
      titleFont: "Calibri Light",
      titleWeight: "light",
      titleSize: "36",
      titleCase: "as-written",
      titleInk: "#0F3D49",
      eyebrow: "on",
      eyebrowCase: "upper",
      eyebrowTracking: "5",
      eyebrowWeight: "bold",
      eyebrowInk: "#2F8A8E",
      eyebrowNumber: "section",
      rule: "top",
      ruleInk: "#0F3D49",
      divider: "#D9E5E5",
      pageNumber: "NN / NN",
      // The footer's words are the template's own title: a framed deck writes its own title there.
      footerText: "{title}",
      footerRule: "off",
      coverPaper: "#0F3D49",
      coverInk: "#FFFFFF",
      coverSideBar: "#2F8A8E",
    });
    // Each slide's own label as written, its number kept (a deck renumbers by its own sections).
    expect(labels).toEqual({ "2": "EXECUTIVE SUMMARY", "3": "01 · MARKET", "4": "02 · OUTLOOK" });
  });

  it("a dark template: its page is read as dark, and the look is read against it", () => {
    const { frame, look } = lab(framedTemplate(DARK));
    expect(frame.tokens).toMatchObject({
      paper: "#0B1320",
      titleInk: "#FFFFFF",
      coverPaper: "#050A12",
    });
    expect(look.tokens.paper).toBe("#0B1320");
    expect(look.tokens.ink).toBe("#DCE6F2");
    expect(look.reasons.paper).toMatch(/p:bg/);
  });

  it("a template that paints no page colour keeps lt1 (the look as before)", () => {
    const bytes = framedTemplate(LIGHT);
    expect(readTemplateLook(bytes).tokens).toEqual(readTemplateLook(bytes, null).tokens);
  });
});

describe("the frame a lab Make draws", () => {
  it("holds the title to two lines of the headline box and measures a face with no width table by its closest", () => {
    const { drawn } = lab(framedTemplate(LIGHT));
    const fr = drawn.palette.frame!;
    expect(fr.title).toEqual({
      font: "Calibri Light",
      measureFont: "Calibri",
      bold: false,
      size: 24,
      upper: false,
    });
    expect(fr.eyebrow).toEqual({
      on: true,
      upper: true,
      tracking: 5,
      bold: true,
      number: "section",
    });
    expect(fr.rule).toBe("top");
    expect(fr.footer).toEqual({ text: "{title}", page: "NN / NN", rule: false });
    expect(fr.cover).toMatchObject({
      paper: "#0F3D49",
      ink: "#FFFFFF",
      sideBar: "#2F8A8E",
      titleSize: 40,
    });
  });

  it("tokens without this version's frameV draw classic furniture (no frame on the palette)", () => {
    const { look, frame } = lab(framedTemplate(LIGHT));
    const base = slideTheme("classic");
    expect(labFrameOf({ ...frame.tokens, frameV: "0" }, base)).toBeNull();
    const plain = labPaletteOf(look.tokens, base)!;
    expect(plain.palette.frame).toBeUndefined();
    // The frame is the only difference a light template's frame makes to its palette.
    const { frame: _f, ...rest } = labPaletteOf(
      look.tokens,
      base,
      frame.tokens,
      labFrameOf
    )!.palette;
    void _f;
    expect(rest).toEqual(plain.palette);
  });

  it("a dark template's palette reads: every text colour at least AA on the page, and the ink on the tint", () => {
    const { drawn } = lab(framedTemplate(DARK));
    const p = drawn.palette;
    expect(p.paper).toBe("#0B1320");
    for (const k of ["ink", "titleInk", "eyebrowInk", "inkMuted", "inkFaint"] as const)
      expect(contrast(p[k], p.paper), k).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.ink, p.tint)).toBeGreaterThanOrEqual(4.5);
    expect(drawn.notes.some((n) => /dark page/.test(n))).toBe(true);
  });

  it("the record carries the frame beside the look, and each slide's own label", () => {
    const { frame, look } = lab(framedTemplate(LIGHT));
    const rec = labTemplateFromCompile({
      name: "Framed",
      slots: [2, 3, 4].map((n) => ({
        n,
        title: `Slide ${n}`,
        sourceFile: `slide${n}.xml`,
        fit: "supported" as const,
        eyebrow: frame.labels[String(n)],
        classic: { note: "x" },
      })),
      themeTokens: look.tokens,
      frameTokens: frame.tokens,
    });
    const capped = capLabTemplate(JSON.parse(JSON.stringify(rec)))!;
    expect(capped.frame).toEqual(frame.tokens);
    expect(capped.slides.map((s) => s.eyebrow)).toEqual([
      "EXECUTIVE SUMMARY",
      "01 · MARKET",
      "02 · OUTLOOK",
    ]);
  });
});

describe("a framed deck's section labels", () => {
  const library: LibrarySlide[] = [
    { id: "t2", n: 2, title: "Executive summary", eyebrow: "EXECUTIVE SUMMARY" },
    { id: "t3", n: 3, title: "Market size", eyebrow: "01 · MARKET" },
    { id: "t4", n: 4, title: "Outlook", eyebrow: "02 · OUTLOOK" },
    { id: "t5", n: 5, title: "Risks" },
  ];
  const frame = lab(framedTemplate(LIGHT)).drawn.palette.frame!;

  it("renumbers by the deck's own sections, keeps an unnumbered label, falls back to the job, leaves no pick blank", () => {
    expect(
      frameSections(
        [
          { tpl: "t2" },
          { tpl: "t4" },
          { tpl: "t4" },
          { tpl: "t3" },
          { tpl: "t5" },
          { tpl: "none" },
          {},
        ],
        library,
        frame
      )
    ).toEqual([
      "EXECUTIVE SUMMARY",
      "01 · OUTLOOK",
      "01 · OUTLOOK",
      "02 · MARKET",
      "Risks",
      "",
      "",
    ]);
  });

  it("a frame numbered by page strips the template's number (the layout writes the page); no frame: none", () => {
    const byPage = { ...frame, eyebrow: { ...frame.eyebrow, number: "page" as const } };
    expect(frameSections([{ tpl: "t3" }], library, byPage)).toEqual(["MARKET"]);
    expect(frameSections([{ tpl: "t3" }], library, undefined)).toEqual([]);
    // A label that numbers the page out of the total ("02 / 10 · Executive Summary") keeps its words only.
    const lib = [{ id: "t2", n: 2, title: "Summary", eyebrow: "02 / 10 · Executive Summary" }];
    expect(frameSections([{ tpl: "t2" }], lib, byPage)).toEqual(["Executive Summary"]);
    expect(frameSections([{ tpl: "t2" }], [{ ...lib[0]!, eyebrow: "03 / Scale" }], byPage)).toEqual(
      ["Scale"]
    );
  });
});

describe("the look check's colour distance and frame verdicts", () => {
  it("CIEDE2000: zero for the same colour, symmetric; classic navy is not near a template's dark teal", () => {
    expect(deltaE2000("#0F3D49", "#0F3D49")).toBe(0);
    expect(deltaE2000("#14264A", "#0F3D49")).toBeCloseTo(deltaE2000("#0F3D49", "#14264A"), 9);
    expect(deltaE2000("#14264A", "#0F3D49")).toBeGreaterThan(NEAR_DE);
    // The template's teal and its eyebrow teal (darkened 7% to read) are the same colour to the eye.
    expect(deltaE2000("#2F8A8E", "#2C8287")).toBeLessThanOrEqual(NEAR_DE);
  });

  it("the template held against its own frame matches on every field", () => {
    const bytes = framedTemplate(LIGHT);
    const check = checkFrame(bytes, readTemplateFrame(bytes).tokens)!;
    for (const [k, v] of Object.entries(check)) expect(v.verdict, k).toBe("match");
  });

  it("a dark template held against a light one: the grounds are not the same", () => {
    const check = checkFrame(
      framedTemplate(DARK),
      readTemplateFrame(framedTemplate(LIGHT)).tokens
    )!;
    expect(check.background.verdict).toBe("not");
    expect(check.coverBackground.verdict).toBe("not");
    expect(check.rule.verdict).toBe("match");
  });
});
