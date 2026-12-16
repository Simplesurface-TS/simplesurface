/**
 * The downloaded deck sets its own theme colours (walk 10 Nov: PowerPoint's colour picker offered the default Office
 * palette, so an analyst editing by hand could not pick the deck's navy and teal).
 */
import { describe, expect, it } from "vitest";
import PptxGenJS from "pptxgenjs";
import { strFromU8, unzipSync } from "fflate";
import type { DesignPalette } from "@simplesurface/shared/design";
import { withDeckThemeColours, themeSlots } from "../deck-theme.js";
import { slideTheme } from "../../slide-maker/theme.js";

async function aDeck(): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1, color: "14264A" });
  return Buffer.from((await pptx.write({ outputType: "nodebuffer" })) as Buffer);
}

const themeOf = (bytes: Buffer) =>
  strFromU8(unzipSync(new Uint8Array(bytes))["ppt/theme/theme1.xml"]!);
const slide1Of = (bytes: Buffer) =>
  strFromU8(unzipSync(new Uint8Array(bytes))["ppt/slides/slide1.xml"]!);

describe("withDeckThemeColours", () => {
  it("sets the file's theme colours to the look's navy and teal and changes nothing on the slides", async () => {
    const before = await aDeck();
    expect(themeOf(before)).toContain('<a:accent1><a:srgbClr val="4472C4"/>');
    const palette = slideTheme("classic");
    const after = withDeckThemeColours(before, palette);
    const theme = themeOf(after);
    expect(theme).toContain('<a:accent1><a:srgbClr val="1F9A90"/></a:accent1>'); // the look's teal
    expect(theme).toContain('<a:accent2><a:srgbClr val="14264A"/></a:accent2>'); // the look's navy
    expect(theme).toContain('<a:dk2><a:srgbClr val="14264A"/></a:dk2>');
    expect(theme).not.toContain("4472C4");
    expect(theme).not.toContain("ED7D31");
    // Dark 1, light 1 and the link colours are left as built; the slides are byte-for-byte what they were.
    expect(theme).toContain('<a:dk1><a:sysClr val="windowText"');
    expect(theme).toContain('<a:hlink><a:srgbClr val="0563C1"/>');
    expect(slide1Of(after)).toBe(slide1Of(before));
  });

  it("leaves a file it cannot read as it was", () => {
    const junk = Buffer.from("not a zip");
    expect(withDeckThemeColours(junk, slideTheme("classic"))).toBe(junk);
  });

  it("a palette without usable colours leaves the file as it was (a wrong value still fails)", async () => {
    const deck = await aDeck();
    const bad = {
      ...slideTheme("classic"),
      accent: "teal",
      band: "navy",
      series: [],
    } as DesignPalette;
    expect(themeSlots(bad)).toBeNull();
    expect(withDeckThemeColours(deck, bad)).toBe(deck);
  });
});
