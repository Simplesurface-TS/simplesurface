/**
 * PPTX master/theme normalisation.
 *
 * Packages are assembled here rather than committed as binary
 * fixtures, so each test states exactly which part of DS's output it
 * is reproducing. The two `notesMasterTarget` shapes below are the
 * literal relationship targets observed from live Document Server
 * builds: 8.3.0.94 names a theme part it never writes, 9.4.0.129
 * names the slide master's own theme.
 */

import { strFromU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import {
  findMasterThemeDefects,
  normalizePptxMasterThemes,
  type MasterThemeDefect,
} from "../normalize-pptx.js";

const CONTENT_TYPES = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  '<Default Extension="xml" ContentType="application/xml"/>',
  // Double space after `<Override` is DS's actual serialisation — kept
  // so the Override-detection regex is exercised against real output.
  '<Override  PartName="/ppt/theme/theme1.xml"',
  ` ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>`,
  "</Types>",
].join("");

const THEME_XML = '<?xml version="1.0"?><a:theme name="Office Theme"/>';

interface PackageOptions {
  /** Raw `Target` for the notes master's theme relationship. Omit for no notes master. */
  notesMasterTarget?: string;
  /** Raw `Target` for a handout master's theme relationship. */
  handoutMasterTarget?: string;
  /** Extra theme parts to place in the package beyond `theme1.xml`. */
  extraThemeParts?: string[];
  /** Give `theme1.xml` its own `_rels` part. */
  themeRels?: boolean;
  /** Emit `Target` before `Type` on the notes master relationship. */
  reverseAttributeOrder?: boolean;
  /** Omit the slide master entirely (no clone source). */
  withoutSlideMaster?: boolean;
}

function relsXml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
}

function themeRel(id: string, target: string, reversed = false): string {
  const type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme";
  return reversed
    ? `<Relationship Id="${id}" Target="${target}" Type="${type}"/>`
    : `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
}

function buildPackage(options: PackageOptions = {}): Buffer {
  const files: Record<string, Uint8Array> = {};
  const put = (name: string, text: string) => {
    files[name] = new TextEncoder().encode(text);
  };

  put("[Content_Types].xml", CONTENT_TYPES);
  put("ppt/presentation.xml", "<p:presentation/>");
  put("ppt/theme/theme1.xml", THEME_XML);
  if (options.themeRels) put("ppt/theme/_rels/theme1.xml.rels", relsXml(""));
  for (const part of options.extraThemeParts ?? []) put(part, THEME_XML);

  if (!options.withoutSlideMaster) {
    put("ppt/slideMasters/slideMaster1.xml", "<p:sldMaster/>");
    put(
      "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      relsXml(themeRel("rId2", "../theme/theme1.xml"))
    );
  }

  if (options.notesMasterTarget) {
    put("ppt/notesMasters/notesMaster1.xml", "<p:notesMaster/>");
    put(
      "ppt/notesMasters/_rels/notesMaster1.xml.rels",
      relsXml(themeRel("rId1", options.notesMasterTarget, options.reverseAttributeOrder))
    );
  }

  if (options.handoutMasterTarget) {
    put("ppt/handoutMasters/handoutMaster1.xml", "<p:handoutMaster/>");
    put(
      "ppt/handoutMasters/_rels/handoutMaster1.xml.rels",
      relsXml(themeRel("rId1", options.handoutMasterTarget))
    );
  }

  return Buffer.from(zipSync(files));
}

/** DS 9.4.0.129 — notes master points at the slide master's theme. */
const sharedThemePackage = () => buildPackage({ notesMasterTarget: "../theme/theme1.xml" });

/** DS 8.3.0.94 — notes master points at a theme part that was never written. */
const missingThemePackage = () => buildPackage({ notesMasterTarget: "../theme/theme2.xml" });

/** What PowerPoint itself writes — a dedicated theme per master. */
const healthyPackage = () =>
  buildPackage({
    notesMasterTarget: "../theme/theme2.xml",
    extraThemeParts: ["ppt/theme/theme2.xml"],
  });

function parts(bytes: Buffer): string[] {
  return Object.keys(unzipSync(new Uint8Array(bytes)));
}

function partText(bytes: Buffer, name: string): string {
  return strFromU8(unzipSync(new Uint8Array(bytes))[name]);
}

describe("findMasterThemeDefects", () => {
  it("flags the DS 9.4 shared-theme package", () => {
    const defects = findMasterThemeDefects(sharedThemePackage());
    expect(defects).toEqual<MasterThemeDefect[]>([
      {
        relsPart: "ppt/notesMasters/_rels/notesMaster1.xml.rels",
        target: "../theme/theme1.xml",
        resolved: "ppt/theme/theme1.xml",
        kind: "shared",
      },
    ]);
  });

  it("flags the DS 8.3 dangling-theme package, which a uniqueness-only check misses", () => {
    const defects = findMasterThemeDefects(missingThemePackage());
    expect(defects).toHaveLength(1);
    expect(defects[0].kind).toBe("missing");
    expect(defects[0].resolved).toBe("ppt/theme/theme2.xml");
    // The distinct-targets test this bug defeats: theme1 vs theme2 are
    // two different names, so uniqueness alone reports no problem.
    expect(defects[0].target).not.toBe("../theme/theme1.xml");
  });

  it("passes a package shaped like real PowerPoint output", () => {
    expect(findMasterThemeDefects(healthyPackage())).toEqual([]);
  });

  it("passes a deck with no notes master at all", () => {
    expect(findMasterThemeDefects(buildPackage())).toEqual([]);
  });

  it("flags a handout master sharing the slide master's theme", () => {
    const defects = findMasterThemeDefects(
      buildPackage({ handoutMasterTarget: "../theme/theme1.xml" })
    );
    expect(defects).toHaveLength(1);
    expect(defects[0].relsPart).toBe("ppt/handoutMasters/_rels/handoutMaster1.xml.rels");
  });

  it("reads the theme relationship regardless of attribute order", () => {
    const defects = findMasterThemeDefects(
      buildPackage({ notesMasterTarget: "../theme/theme1.xml", reverseAttributeOrder: true })
    );
    expect(defects).toHaveLength(1);
    expect(defects[0].kind).toBe("shared");
  });

  it("throws on bytes that are not a ZIP rather than reporting no defects", () => {
    expect(() => findMasterThemeDefects(Buffer.from("not a pptx"))).toThrow();
  });
});

describe("normalizePptxMasterThemes", () => {
  it("mints a dedicated theme part for the DS 9.4 shared case and repoints the rels", () => {
    const result = normalizePptxMasterThemes(sharedThemePackage());

    expect(result.defects).toHaveLength(1);
    expect(result.addedParts).toEqual(["ppt/theme/theme2.xml"]);
    expect(parts(result.bytes)).toContain("ppt/theme/theme2.xml");
    expect(partText(result.bytes, "ppt/notesMasters/_rels/notesMaster1.xml.rels")).toContain(
      'Target="../theme/theme2.xml"'
    );
    // The slide master keeps theme1 — it was never the broken side.
    expect(partText(result.bytes, "ppt/slideMasters/_rels/slideMaster1.xml.rels")).toContain(
      'Target="../theme/theme1.xml"'
    );
    expect(findMasterThemeDefects(result.bytes)).toEqual([]);
  });

  it("materialises the named part for the DS 8.3 missing case, leaving the rels untouched", () => {
    const before = partText(missingThemePackage(), "ppt/notesMasters/_rels/notesMaster1.xml.rels");
    const result = normalizePptxMasterThemes(missingThemePackage());

    expect(result.addedParts).toEqual(["ppt/theme/theme2.xml"]);
    // The relationship already named theme2; nothing about it needed to change.
    expect(partText(result.bytes, "ppt/notesMasters/_rels/notesMaster1.xml.rels")).toBe(before);
    expect(partText(result.bytes, "ppt/theme/theme2.xml")).toBe(THEME_XML);
    expect(findMasterThemeDefects(result.bytes)).toEqual([]);
  });

  it("declares the new theme part in [Content_Types].xml", () => {
    const result = normalizePptxMasterThemes(sharedThemePackage());
    const contentTypes = partText(result.bytes, "[Content_Types].xml");

    expect(contentTypes).toContain('PartName="/ppt/theme/theme2.xml"');
    expect(contentTypes).toContain(
      'ContentType="application/vnd.openxmlformats-officedocument.theme+xml"'
    );
    expect(contentTypes.trimEnd().endsWith("</Types>")).toBe(true);
    // The pre-existing theme1 Override must survive, double space and all.
    expect(contentTypes).toContain('PartName="/ppt/theme/theme1.xml"');
  });

  it("returns the original buffer untouched when there is nothing to fix", () => {
    const input = healthyPackage();
    const result = normalizePptxMasterThemes(input);

    expect(result.defects).toEqual([]);
    expect(result.addedParts).toEqual([]);
    // Same object: a healthy file is never decompressed and re-deflated.
    expect(result.bytes).toBe(input);
  });

  it("is idempotent — a second pass finds nothing and changes nothing", () => {
    const first = normalizePptxMasterThemes(sharedThemePackage());
    const second = normalizePptxMasterThemes(first.bytes);

    expect(second.defects).toEqual([]);
    expect(second.bytes).toBe(first.bytes);
  });

  it("copies the source theme's own _rels alongside the cloned part", () => {
    const result = normalizePptxMasterThemes(
      buildPackage({ notesMasterTarget: "../theme/theme1.xml", themeRels: true })
    );
    expect(parts(result.bytes)).toContain("ppt/theme/_rels/theme2.xml.rels");
  });

  it("skips theme part names already in use when minting a new one", () => {
    const result = normalizePptxMasterThemes(
      buildPackage({
        notesMasterTarget: "../theme/theme1.xml",
        extraThemeParts: ["ppt/theme/theme2.xml", "ppt/theme/theme3.xml"],
      })
    );
    expect(result.addedParts).toEqual(["ppt/theme/theme4.xml"]);
    expect(findMasterThemeDefects(result.bytes)).toEqual([]);
  });

  it("repairs notes and handout masters in one pass, giving each its own theme", () => {
    const result = normalizePptxMasterThemes(
      buildPackage({
        notesMasterTarget: "../theme/theme1.xml",
        handoutMasterTarget: "../theme/theme1.xml",
      })
    );

    expect(result.defects).toHaveLength(2);
    expect(new Set(result.addedParts).size).toBe(2);
    expect(findMasterThemeDefects(result.bytes)).toEqual([]);
  });

  it("throws when there is no slide-master theme to clone from", () => {
    const orphan = buildPackage({
      notesMasterTarget: "../theme/theme9.xml",
      withoutSlideMaster: true,
    });
    expect(() => normalizePptxMasterThemes(orphan)).toThrow("pptx_normalize_no_slide_master_theme");
  });

  it("throws rather than truncating when the file is implausibly large", () => {
    const huge = Buffer.alloc(65 * 1024 * 1024);
    expect(() => normalizePptxMasterThemes(huge)).toThrow("pptx_normalize_too_large");
  });
});
