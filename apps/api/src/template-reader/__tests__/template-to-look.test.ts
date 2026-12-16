/**
 * Looks S7: a person's template read into a look record (template-to-look.ts). The lab's template fixtures (the
 * scheme-only themed template, the painted-only template, the framed light and dark templates) each give a look that
 * passes the look checks; the colours, fonts, title and logo read right; the record lives only in its workspace.
 */
import { describe, expect, it } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import sharp from "sharp";
import { SlideLookSchema, SLIDE_TEXT_FONTS } from "@simplesurface/shared";
import { contrast } from "@simplesurface/shared/design";
import {
  encodeLogo,
  findLogo,
  isSerifFace,
  lookCheckProblems,
  lookNameOf,
  nearestRegistryFace,
  templateToLook,
} from "../template-to-look.js";
import { PAINTED, THEMED, paintedTemplate, themedTemplate } from "./fixtures/synthetic-template.js";
import { DARK, LIGHT, framedTemplate } from "./fixtures/framed-template.js";

const FIXTURES: [string, () => Uint8Array][] = [
  ["themed (scheme only)", themedTemplate],
  ["painted (painted only)", () => paintedTemplate()],
  ["painted, a pale brand colour", () => paintedTemplate("#9FD3F0")],
  ["framed light", () => framedTemplate(LIGHT)],
  ["framed dark", () => framedTemplate(DARK)],
];

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

/** A picture on a layout at `cx` × `cy` EMU, embedding r:id rId9. */
const pic = (cx: number, cy: number) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="9" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/></p:blipFill><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr></p:pic>`;

/** `bytes` with a title layout carrying a picture at the given size (EMU), and the picture's bytes in ppt/media. */
async function withLogo(bytes: Uint8Array, cx: number, cy: number): Promise<Uint8Array> {
  const parts = unzipSync(bytes);
  const png = await sharp({
    create: {
      width: 600,
      height: 180,
      channels: 4,
      background: { r: 194, g: 24, b: 91, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  parts["ppt/slideLayouts/slideLayout1.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout ${NS} type="title"><p:cSld><p:spTree>${pic(cx, cy)}</p:spTree></p:cSld></p:sldLayout>`
  );
  parts["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>`
  );
  parts["ppt/media/image1.png"] = new Uint8Array(png);
  return zipSync(parts);
}

describe("templateToLook: every lab template gives a look that passes the look checks", () => {
  for (const [name, make] of FIXTURES) {
    it(name, () => {
      const { record, checks } = templateToLook(make(), `${name}.pptx`);
      expect(SlideLookSchema.safeParse(record).success).toBe(true);
      expect(lookCheckProblems(record)).toEqual([]);
      // Faces drawn on screen are the registry's; the template's own are kept for the export.
      expect(SLIDE_TEXT_FONTS as readonly string[]).toContain(record.kit.font);
      expect(record.kit.css).toMatch(/--ss-pptx-font:/);
      expect(checks.fonts.map((f) => f.role)).toEqual(["body", "title"]);
      // Every contrast fix made leaves the pair at AA (the dark accent at 3:1).
      for (const f of checks.contrastFixes) expect(f.after).toBeGreaterThanOrEqual(f.before);
      expect(record.tags).toContain("your-template");
    });
  }
});

describe("templateToLook: what it reads", () => {
  it("a scheme-only template reads its theme: accent1, dk2 titles, Georgia shown as a serif", () => {
    const r = templateToLook(themedTemplate(), "Northwind_Board-2026.potx");
    expect(r.source).toBe("theme");
    expect(r.record.name).toBe("Northwind Board 2026");
    expect(r.record.palette.slides.accent).toBe(`#${THEMED.accent1}`);
    expect(r.record.palette.slides.title).toBe(`#${THEMED.dk2}`);
    expect(r.checks.fonts[0]).toMatchObject({ role: "body", from: "Georgia" });
    expect(isSerifFace(r.checks.fonts[0]!.to)).toBe(true);
    expect(r.record.kit.css).toContain("--ss-pptx-font:Georgia");
  });

  it("a painted-only template reads its slides: plum accent, navy ink, Verdana shown as a sans", () => {
    const r = templateToLook(paintedTemplate(), "brand.pptx");
    expect(r.source).toBe("painted");
    expect(r.record.palette.slides.accent).toBe(PAINTED.accent);
    expect(r.record.palette.slides.ink).toBe(PAINTED.ink);
    expect(r.checks.fonts[0]).toMatchObject({ role: "body", from: PAINTED.font });
    expect(isSerifFace(r.checks.fonts[0]!.to)).toBe(false);
    expect(r.record.kit.css).toContain(`--ss-pptx-font:${PAINTED.font}`);
  });

  it("holds every text colour to AA on its ground", () => {
    for (const [, make] of FIXTURES) {
      const t = templateToLook(make(), "t.pptx").record.palette.slides;
      for (const k of ["title", "ink", "muted", "faint", "accentInk"] as const)
        expect(contrast(t[k]!, t.ground!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.darkTitle!, t.darkGround!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("a dark template's page is its dark ground, its own light inks on it", () => {
    const t = templateToLook(framedTemplate(DARK), "night.pptx").record.palette.slides;
    expect(t.darkGround).toBe(t.ground);
    expect(t.darkTitle).toBe(t.title);
  });

  it("title size and capitals come from the title placeholder", () => {
    const r = templateToLook(framedTemplate(LIGHT), "framed.pptx");
    expect(r.record.kit.title?.size).toBeGreaterThanOrEqual(24);
    expect(r.record.kit.title?.size).toBeLessThanOrEqual(48);
    expect(r.record.kit.caps).toMatch(/^(upper|sentence)$/);
  });

  it("names a look from its file name", () => {
    expect(lookNameOf("C:\\decks\\Acme_Q3-Template.potx")).toBe("Acme Q3 Template");
    expect(lookNameOf(".pptx")).toBe("My template");
  });
});

describe("fonts: the nearest face of the registry", () => {
  it("keeps a registry face, maps a serif to a serif and a sans to a sans", () => {
    expect(nearestRegistryFace("Inter").to).toBe("Inter");
    expect(isSerifFace(nearestRegistryFace("Garamond").to)).toBe(true);
    expect(isSerifFace(nearestRegistryFace("Times New Roman").to)).toBe(true);
    expect(isSerifFace(nearestRegistryFace("Segoe UI").to)).toBe(false);
    expect(isSerifFace(nearestRegistryFace("Gill Sans MT").to)).toBe(false);
    for (const f of ["Calibri", "Verdana", "Cambria", "Aptos", "Some Unknown Face"])
      expect(SLIDE_TEXT_FONTS as readonly string[]).toContain(nearestRegistryFace(f).to);
  });
});

describe("the logo", () => {
  it("finds the title layout's picture, re-encodes it, and places it on the cover and the foot", async () => {
    const bytes = await withLogo(themedTemplate(), 1828800, 548640);
    const found = findLogo(bytes);
    expect(found?.path).toBe("ppt/media/image1.png");
    const uri = await encodeLogo(found!);
    expect(uri).toMatch(/^data:image\/png;base64,/);
    const meta = await sharp(Buffer.from(uri!.split(",")[1]!, "base64")).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(480);
    const { record, logo } = templateToLook(bytes, "logo.pptx");
    expect(logo).not.toBeNull();
    expect(record.kit.css).toContain(".ss-look-logo");
    expect(lookCheckProblems(record)).toEqual([]);
  });

  it("the same template's logo encodes to the same text each time (a re-read compares it to keep the look in place)", async () => {
    const bytes = await withLogo(themedTemplate(), 1828800, 548640);
    const first = await encodeLogo(findLogo(bytes)!);
    const again = await encodeLogo(findLogo(new Uint8Array(bytes))!);
    expect(first).not.toBeNull();
    expect(again).toBe(first);
  });

  it("a full-slide picture is a background, not a logo", async () => {
    const bytes = await withLogo(themedTemplate(), 12192000, 6858000);
    expect(findLogo(bytes)).toBeNull();
    expect(templateToLook(bytes, "bg.pptx").record.kit.css).not.toContain(".ss-look-logo");
  });

  it("no picture, no logo", () => {
    expect(findLogo(paintedTemplate())).toBeNull();
  });
});

describe("the look checks refuse what a look may not carry", () => {
  const good = () => templateToLook(themedTemplate(), "t.pptx").record;
  it("a text pair under AA", () => {
    const rec = good();
    rec.palette.slides.title = rec.palette.slides.ground;
    expect(lookCheckProblems(rec).join(" ")).toMatch(/title on ground/);
  });
  it("CSS that loads something", () => {
    const rec = good();
    rec.kit.css = ".ss-title{background:url(https://example.com/x.png)}";
    expect(lookCheckProblems(rec).join(" ")).toMatch(/may not load/);
  });
});
