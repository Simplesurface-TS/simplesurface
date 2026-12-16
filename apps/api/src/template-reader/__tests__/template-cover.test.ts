/**
 * Staging walk, 26 Nov (defect 2): templates 02 and 08 have a dark full-bleed cover over a light master, and their looks
 * said "light cover": 02's deck cover came out white with a dark side panel. The cover's ground is what the first slide
 * shows (its p:bg, or a shape across the whole page, srgbClr or schemeClr), before the title layout's and the master's.
 * Fixtures: synthetic templates with the two templates' structure (fixtures/dark-cover-template.ts).
 */
import { describe, expect, it } from "vitest";
import { contrast } from "@simplesurface/shared/design";
import { lookCheckProblems, templateToLook } from "../template-to-look.js";
import {
  BATTERY,
  COLD_CHAIN,
  batteryTemplate,
  coldChainTemplate,
} from "./fixtures/dark-cover-template.js";
import { LIGHT, framedTemplate } from "./fixtures/framed-template.js";
import { paintedTemplate, themedTemplate } from "./fixtures/synthetic-template.js";

/** The declarations of the kit CSS rule for `sel`, as a map ("--d-ground" → "#0F2240"). */
function rule(css: string, sel: string): Map<string, string> | null {
  const body = new RegExp(`(?:^|\\n)${sel.replace(/[.]/g, "\\.")}\\{([^}]*)\\}`).exec(css)?.[1];
  if (body === undefined) return null;
  return new Map(
    body.split(";").flatMap((d) => {
      const at = d.indexOf(":");
      return at > 0 ? [[d.slice(0, at).trim(), d.slice(at + 1).trim()] as [string, string]] : [];
    })
  );
}

describe("templateToLook: a dark full-bleed cover over a light master is a dark cover", () => {
  it("template 02's shape (a navy page painted across every slide, master bg1 white): dark cover, no light panel", () => {
    const { record } = templateToLook(batteryTemplate(), "02 Battery storage.pptx");
    expect(lookCheckProblems(record)).toEqual([]);
    expect(record.when).toMatch(/ and dark cover\.$/);
    expect(record.palette.slides.ground).toBe(`#${BATTERY.page}`);
    // The cover is drawn on the template's navy: the page's own (the dark ground), so no override is needed.
    expect(record.palette.slides.darkGround).toBe(`#${BATTERY.page}`);
    expect(record.kit.css).not.toMatch(/\.ss-cover-main\{/);
    expect(record.kit.css).not.toMatch(/\.ss-cover-side\{/);
  });

  it("template 08's shape (cover painted in the scheme's tx2 over a pale master): dark, full-bleed, readable", () => {
    const { record } = templateToLook(coldChainTemplate(), "08 Cold chain.pptx");
    expect(lookCheckProblems(record)).toEqual([]);
    expect(record.when).toMatch(/ and dark cover\.$/);
    const css = record.kit.css ?? "";
    const main = rule(css, ".ss-cover-main");
    const side = rule(css, ".ss-cover-side");
    // Its pages stay light; its cover is its own navy, main panel and side alike (the template's is one dark page).
    expect(record.palette.slides.ground).toBe(`#${COLD_CHAIN.pale}`);
    const navy = `#${COLD_CHAIN.navy}`;
    if (record.palette.slides.darkGround !== navy) expect(main?.get("--d-ground")).toBe(navy);
    expect(side?.get("background")).toBe(navy);
    expect(side?.get("--ground")).toBe(navy);
    // Every ink on the cover holds AA on it.
    for (const k of ["--title", "--ink", "--body", "--muted", "--accent-ink"])
      expect(contrast(side!.get(k)!, navy)).toBeGreaterThanOrEqual(4.5);
    for (const [k, v] of main ?? [])
      if (["--d-title", "--d-body", "--d-muted"].includes(k))
        expect(contrast(v, navy)).toBeGreaterThanOrEqual(4.5);
  });

  it("a light template whose first slide is one dark page (framed light): dark cover, side drawn dark too", () => {
    const { record } = templateToLook(framedTemplate(LIGHT), "Framed.pptx");
    expect(record.when).toMatch(/ and dark cover\.$/);
    expect(rule(record.kit.css ?? "", ".ss-cover-side")?.get("background")).toBe(`#${LIGHT.cover}`);
    expect(lookCheckProblems(record)).toEqual([]);
  });

  it("templates with a light first slide keep their light cover, unchanged", () => {
    for (const make of [themedTemplate, () => paintedTemplate()]) {
      const { record } = templateToLook(make(), "Light.pptx");
      expect(record.when).toMatch(/ and light cover\.$/);
      expect(record.kit.css).toMatch(/\.ss-cover-main\{--d-ground:#FFFFFF;/);
      expect(record.kit.css).not.toMatch(/\.ss-cover-side\{/);
    }
  });
});
