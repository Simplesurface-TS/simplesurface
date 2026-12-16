/**
 * The font registry (apps/api/scripts/font-registry.mjs): every face a look may name is embedded (house-fonts.ts), has a
 * width table the fit measures with (packages/shared/src/design/fonts), and is one of the kit's choices; a deck embeds
 * only the faces its kit uses. The title face slot (`title_font`): a serif title over a sans body, declared as
 * `--ss-font-title`, set by the title classes, measured by the fit, allowed by the kit checks; unset, the stylesheet is
 * the classic one byte for byte.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  SLIDE_FONTS,
  SLIDE_MONO_FONTS,
  SLIDE_SERIF_FONTS,
  SLIDE_TEXT_FONTS,
  SLIDES_KIT_KEY,
  SlideKitSchema,
  pptxFallbackFont,
} from "@simplesurface/shared";
import { HOUSE_FONTS, measureIn } from "@simplesurface/shared/design";
import { parseDocument } from "htmlparser2";
import "../../moe-content/all-sites.js";
import { runContract } from "../../moe-content/contract.js";
import { EMPTY_SNAPSHOT, dynamicDefaultsMap, withContentScope } from "../../moe-content/store.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { DEFAULT_KIT, type SlidesKit } from "../bench/catalogue.js";
import { kitTypeProblem } from "../bench/checks.js";
import { pageFaces } from "../faces.js";
import { cssKey, houseCss, kitFaces, titleStack, typeOf } from "../frame.js";
import { Measurer } from "../fit.js";
import { FONT_EXTRA_FACES, FONT_FACES, FONT_ITALICS, HOUSE_FONT_FACES } from "../house-fonts.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const tablesDir = path.join(
  here,
  "..",
  "..",
  "..",
  "..",
  "..",
  "packages",
  "shared",
  "src",
  "design",
  "fonts"
);
const slug = (f: string) => f.toLowerCase().replace(/ /g, "-");
const weightsIn = (rules: string) =>
  [...rules.matchAll(/font-weight:(\d+)/g)].map((m) => m[1]!).sort();

const scope = (kit: unknown) => ({
  snap: EMPTY_SNAPSHOT,
  drafts: new Map([[SLIDES_KIT_KEY, kit]]),
  draftOf: "test",
});
const kit = (more: Partial<SlidesKit>): SlidesKit => ({ ...DEFAULT_KIT, ...more });
const classic = paletteOf("classic");

/** The contract run on a kit draft over the seeds (as bench-kinds.test.ts). */
function saveKit(value: unknown) {
  const resolve = (k: string) =>
    k === SLIDES_KIT_KEY ? value : (dynamicDefaultsMap().get(k) ?? null);
  const keys = (prefix: string) =>
    [...dynamicDefaultsMap().keys()].filter((k) => k.startsWith(prefix) && resolve(k) != null);
  return runContract(SLIDES_KIT_KEY, value, {
    def: dynamicDefaultsMap().get(SLIDES_KIT_KEY),
    resolve,
    keys,
  })
    .filter((t) => !t.ok)
    .map((t) => t.id);
}

describe("the font registry", () => {
  it("holds twenty faces: G2's seven, eight serif, eleven sans in all, two mono", () => {
    expect(SLIDE_FONTS).toHaveLength(20);
    expect([...SLIDE_FONTS].sort()).toEqual([...HOUSE_FONTS].sort());
    expect([...SLIDE_TEXT_FONTS, ...SLIDE_MONO_FONTS].sort()).toEqual([...SLIDE_FONTS].sort());
    expect(
      SLIDE_SERIF_FONTS.every((f) => (SLIDE_TEXT_FONTS as readonly string[]).includes(f))
    ).toBe(true);
    expect(Object.keys(FONT_FACES).sort()).toEqual([...SLIDE_FONTS].sort());
  });

  it("each face embeds as Latin woff2 data: URIs and has a width table at the weights it embeds", () => {
    for (const f of SLIDE_FONTS) {
      const rules = FONT_FACES[f]!.split("\n");
      expect(rules.length, f).toBeGreaterThan(0);
      for (const r of rules) {
        expect(r, f).toMatch(
          new RegExp(
            `^@font-face\\{font-family:"${f}";font-style:normal;font-weight:\\d+;font-display:block;src:url\\(data:font/woff2;base64,[A-Za-z0-9+/=]+\\) format\\("woff2"\\)\\}$`
          )
        );
      }
      const table = JSON.parse(
        fs.readFileSync(path.join(tablesDir, `${slug(f)}.json`), "utf8")
      ) as {
        weights: Record<string, Record<string, number>>;
        regular: Record<string, number>;
      };
      expect(Object.keys(table.weights).sort(), f).toEqual(weightsIn(FONT_FACES[f]!));
      expect(Object.keys(table.regular).length, f).toBeGreaterThan(150);
      // The fit measures with the face's own table: Arimo is Arial's metric twin, every other face differs from Arial.
      const sample = "Revenue grew 14% in the Nordics, led by Norway's quarter";
      if (f !== "Arimo")
        expect(measureIn(f, sample, 20, 400), f).not.toBeCloseTo(
          measureIn("Arial", sample, 20, 400),
          1
        );
    }
  });

  it("the house faces come at 300/400/600 where they have them (Libre Caslon Text's 700 for its 600), mono at 500", () => {
    for (const f of SLIDE_MONO_FONTS) expect(weightsIn(FONT_FACES[f]!), f).toEqual(["500"]);
    expect(weightsIn(FONT_FACES["Libre Caslon Text"]!)).toEqual(["400", "700"]);
    for (const f of ["Playfair Display", "EB Garamond", "Lora", "Arimo"])
      expect(weightsIn(FONT_FACES[f]!), f).toEqual(["400", "600"]);
    for (const f of [
      "Source Serif 4",
      "Fraunces",
      "Merriweather",
      "Manrope",
      "DM Sans",
      "Work Sans",
    ])
      expect(weightsIn(FONT_FACES[f]!), f).toEqual(["300", "400", "600"]);
  });

  it("has a real italic 400 for every text face that has one, and none for the mono faces", () => {
    const without = ["Manrope", "Space Grotesk"];
    for (const f of SLIDE_TEXT_FONTS) {
      if (without.includes(f)) expect(FONT_ITALICS[f], f).toBeUndefined();
      else
        expect(FONT_ITALICS[f], f).toMatch(
          new RegExp(`^@font-face\\{font-family:"${f}";font-style:italic;font-weight:400;`)
        );
    }
    for (const f of SLIDE_MONO_FONTS) expect(FONT_ITALICS[f]).toBeUndefined();
  });

  it("a .pptx falls back to a system face both Windows and macOS have", () => {
    expect(pptxFallbackFont("Lora")).toBe("Georgia");
    expect(pptxFallbackFont("Manrope")).toBe("Arial");
    expect(pptxFallbackFont("JetBrains Mono")).toBe("Courier New");
  });
});

describe("a deck embeds only the faces its kit uses", () => {
  it("the classic kit embeds Geist and IBM Plex Mono, as before the registry, and no italic", () => {
    const css = houseCss(classic);
    expect(css.startsWith(`${HOUSE_FONT_FACES}\n`)).toBe(true);
    expect(kitFaces(DEFAULT_KIT)).toBe(HOUSE_FONT_FACES);
    expect(css).not.toContain("font-style:italic");
    expect(css).not.toContain("--ss-font-title");
    for (const f of SLIDE_FONTS.filter((x) => x !== "Geist" && x !== "IBM Plex Mono"))
      expect(css, f).not.toContain(`@font-face{font-family:"${f}"`);
  });

  it("a title face of its own embeds at the title's weight and the emphasis's 600 only", () => {
    const k = kit({ font: "Inter", title_font: "Newsreader", title: { size: 38, weight: 300 } });
    const faces = kitFaces(k);
    expect(faces).toContain(FONT_FACES["Inter"]!);
    expect(faces).toContain(FONT_FACES["IBM Plex Mono"]!);
    const news = faces.split("\n").filter((r) => r.includes('font-family:"Newsreader"'));
    expect(weightsIn(news.join("\n"))).toEqual(["300", "600"]);
    // A face without the title's weight embeds the one the browser draws instead (Playfair Display: 400 for 300).
    const pf = kitFaces(kit({ font: "Inter", title_font: "Playfair Display" }))
      .split("\n")
      .filter((r) => r.includes('"Playfair Display"'));
    expect(weightsIn(pf.join("\n"))).toEqual(["400", "600"]);
    // Libre Caslon Text's 600 is its 700.
    const lc = kitFaces(kit({ title_font: "Libre Caslon Text", title: { size: 38, weight: 400 } }))
      .split("\n")
      .filter((r) => r.includes('"Libre Caslon Text"'));
    expect(weightsIn(lc.join("\n"))).toEqual(["400", "700"]);
  });

  it("the real italic is embedded only when the kit's CSS sets italic", () => {
    const k = kit({ font: "Inter", title_font: "Newsreader" });
    expect(kitFaces(k)).not.toContain("font-style:italic");
    const it = kitFaces({ ...k, css: ".ss-title em{font-style:italic;font-weight:400}" });
    expect(it).toContain(FONT_ITALICS["Newsreader"]!);
    expect(it).toContain(FONT_ITALICS["Inter"]!);
    // A face with no italic embeds none (the browser slants the upright, as before).
    expect(
      kitFaces({ ...kit({ font: "Manrope" }), css: ".ss-q{font-style:italic}" })
    ).not.toContain("font-style:italic");
  });

  it("sizes: a deck's faces stay a few hundred KB (classic, a serif-title look, the heaviest pair)", () => {
    const kb = (k: SlidesKit) => kitFaces(k).length / 1024;
    expect(kb(DEFAULT_KIT)).toBeLessThan(80);
    expect(kb(kit({ font: "Inter", title_font: "Newsreader" }))).toBeLessThan(180);
    expect(
      kb({
        ...kit({ font: "Merriweather", title_font: "Libre Caslon Text" }),
        css: ".ss-title em{font-style:italic}",
      })
    ).toBeLessThan(400);
  });
});

describe("the extra weights the Styles ask for", () => {
  const faceWeights = (css: string, f: string) =>
    weightsIn(
      css
        .split("\n")
        .filter((r) => r.includes(`font-family:"${f}";font-style:normal`))
        .join("\n")
    );

  it("ships the board's weights apart from the house set, each with a width table", () => {
    const want: Record<string, string[]> = {
      Archivo: ["800", "900"],
      Arimo: ["700"],
      "EB Garamond": ["500"],
      Geist: ["500"],
      "IBM Plex Mono": ["400"],
      "IBM Plex Sans": ["500"],
      Inter: ["500", "700"],
      Manrope: ["800"],
      Newsreader: ["500"],
      "Space Grotesk": ["700"],
    };
    expect(Object.keys(FONT_EXTRA_FACES).sort()).toEqual(Object.keys(want).sort());
    for (const [f, ws] of Object.entries(want)) {
      expect(weightsIn(FONT_EXTRA_FACES[f]!), f).toEqual(ws);
      for (const w of ws) expect(FONT_FACES[f], f).not.toContain(`font-weight:${w};`);
      const table = JSON.parse(
        fs.readFileSync(path.join(tablesDir, `${slug(f)}.json`), "utf8")
      ) as { extra: Record<string, unknown> };
      expect(Object.keys(table.extra).sort(), f).toEqual(ws);
    }
  });

  it("no deck that doesn't ask embeds one: classic and Editorial's faces are as before", () => {
    const extras = Object.values(FONT_EXTRA_FACES).flatMap((r) => r.split("\n"));
    const editorial = kit({
      title_font: "Newsreader",
      title: { size: 40, weight: 400 },
      css: ".ss-title em{font-style:italic;font-weight:400}",
    });
    for (const k of [DEFAULT_KIT, editorial])
      for (const r of extras) expect(kitFaces(k).includes(r)).toBe(false);
    expect(kitFaces(DEFAULT_KIT)).toBe(HOUSE_FONT_FACES);
  });

  it("a heavy title embeds its weight: in the text face, or in a title face of its own", () => {
    const own = kitFaces(kit({ font: "IBM Plex Sans", title: { size: 40, weight: 900 } }));
    expect(own).toContain(FONT_FACES["IBM Plex Sans"]!);
    expect(faceWeights(own, "IBM Plex Sans")).toEqual(["300", "400", "600"]);
    const archivo = kit({
      font: "IBM Plex Sans",
      title_font: "Archivo",
      title: { size: 40, weight: 900 },
    });
    expect(faceWeights(kitFaces(archivo), "Archivo")).toEqual(["600", "900"]);
    const text = kitFaces(kit({ font: "Archivo", title: { size: 40, weight: 800 } }));
    expect(faceWeights(text, "Archivo")).toEqual(["300", "400", "600", "800"]);
    // A weight the face lacks: its nearest (Space Grotesk's 700 for 800; a house weight adds nothing).
    const sg = kitFaces(kit({ font: "Space Grotesk", title: { size: 40, weight: 800 } }));
    expect(faceWeights(sg, "Space Grotesk")).toEqual(["300", "400", "600", "700"]);
    const lora = kitFaces(kit({ font: "Lora", title: { size: 40, weight: 900 } }));
    expect(faceWeights(lora, "Lora")).toEqual(["400", "600"]);
  });

  it("`weights` embeds each weight in each of the kit's faces that ships it, once", () => {
    const k = kit({ font: "IBM Plex Sans", title_font: "Archivo", weights: [400, 500, 900] });
    const css = kitFaces({ ...k, title: { size: 40, weight: 900 } });
    expect(faceWeights(css, "IBM Plex Sans")).toEqual(["300", "400", "500", "600"]);
    expect(faceWeights(css, "IBM Plex Mono")).toEqual(["400", "500"]);
    expect(faceWeights(css, "Archivo")).toEqual(["600", "900"]);
  });

  it("is in the kit's schema: titles up to 900, extra weights from the list", () => {
    expect(SlideKitSchema.safeParse({ title: { weight: 900 } }).success).toBe(true);
    expect(SlideKitSchema.safeParse({ title: { weight: 950 } }).success).toBe(false);
    expect(SlideKitSchema.safeParse({ weights: [400, 500] }).success).toBe(true);
    expect(SlideKitSchema.safeParse({ weights: [300] }).success).toBe(false);
  });

  it("the fit measures an extra weight only where the stylesheet embeds it", () => {
    const word = "Concentration";
    // Not embedded: measured at the nearest house weight, as the browser draws it.
    expect(measureIn("Archivo", word, 40, 900)).toBe(measureIn("Archivo", word, 40, 600));
    expect(measureIn("Archivo", word, 40, 900, new Set([900]))).toBeGreaterThan(
      measureIn("Archivo", word, 40, 600)
    );
    // With an extra embedded, the browser's order: 700 is drawn at 900 when 600 and 900 are there; 500 at 400.
    const both = new Set([300, 400, 600, 900]);
    expect(measureIn("Archivo", word, 40, 700, both)).toBe(
      measureIn("Archivo", word, 40, 900, both)
    );
    expect(measureIn("Archivo", word, 40, 500, both)).toBe(measureIn("Archivo", word, 40, 400));
    const heavy = kit({ font: "Archivo", title: { size: 40, weight: 900 } });
    const h = (k: SlidesKit, words: string) =>
      new Measurer(houseCss(classic, k), "Archivo").titleHeight(
        parseDocument(words, { decodeEntities: true }),
        1152
      );
    let differs = false;
    for (let n = 4; n < 40 && !differs; n++)
      differs =
        h(heavy, `${word} `.repeat(n)) !==
        h({ ...heavy, title: { size: 40, weight: 600 } }, `${word} `.repeat(n));
    expect(differs).toBe(true);
  });

  it("two kits that differ only in `weights` have their own cache key, and each page keeps its own faces", () => {
    const a = kit({ font: "Archivo", css: ".ss-heavy{font-weight:800}" });
    const b = { ...a, weights: [800] as SlidesKit["weights"] };
    const [cssA, cssB] = [houseCss(classic, a), houseCss(classic, b)];
    expect(cssKey(cssA)).not.toBe(cssKey(cssB));
    // One process: A's sheet is read first, then B's (faces.ts caches by cssKey).
    const html = '<p class="ss-heavy">Concentration</p>';
    expect(pageFaces(cssA, html)).toEqual(["Archivo|normal|400", "Archivo|normal|600"]);
    expect(pageFaces(cssB, html)).toEqual(["Archivo|normal|400", "Archivo|normal|800"]);
    expect(pageFaces(cssA, html)).toEqual(["Archivo|normal|400", "Archivo|normal|600"]);
  });

  it("a 500 title on a text face with no 500 is measured at 400, as the browser draws it (Manrope, Lora)", () => {
    const word = "Concentration";
    const house = new Set([300, 400, 600]);
    for (const face of ["Manrope", "Lora"] as const) {
      expect(measureIn(face, word, 48, 500, house)).toBe(measureIn(face, word, 48, 400, house));
      expect(measureIn(face, word, 48, 500, house)).toBeLessThan(measureIn(face, word, 48, 600));
      // The house weights still draw at their own, and a heavier weight at the 600 it falls to.
      expect(measureIn(face, word, 48, 600, house)).toBe(measureIn(face, word, 48, 600));
      expect(measureIn(face, word, 48, 300, house)).toBe(measureIn(face, word, 48, 300));
      const k = kit({ font: face, title: { size: 48, weight: 500 } });
      const h = (t: SlidesKit, n: number) =>
        new Measurer(houseCss(classic, t), face).titleHeight(
          parseDocument(Array<string>(n).fill("Prices").join(" "), { decodeEntities: true }),
          1152
        );
      // "Prices" × 8, 15, 16, 22: a 600 measure wraps a line sooner than the 400 drawn.
      for (let n = 3; n < 25; n++)
        expect(h(k, n), `${face} × ${n}`).toBe(h({ ...k, title: { size: 48, weight: 400 } }, n));
    }
  });
});

describe("the title face slot", () => {
  const k = kit({ font: "Inter", title_font: "Newsreader" });

  it("is in the kit's schema, and a record without it is the kit as before", () => {
    expect(SlideKitSchema.safeParse({ font: "Inter", title_font: "Newsreader" }).success).toBe(
      true
    );
    expect(SlideKitSchema.safeParse({ title_font: "Comic Sans" }).success).toBe(false);
    expect(SlideKitSchema.safeParse({ title_font: "IBM Plex Mono" }).success).toBe(false);
  });

  it("declares --ss-font-title (serif fallbacks), and the title classes set in it", () => {
    const css = houseCss(classic, k);
    expect(css).toContain('--ss-font-title:"Newsreader", Georgia, "Times New Roman", serif;');
    expect(css).toContain(
      '--ss-font-text:"Inter", Arial, "Liberation Sans", Arimo, Helvetica, sans-serif;'
    );
    expect(css).toContain(".ss-title{margin:22px 0 0;font-family:var(--ss-font-title);font-size:");
    expect(typeOf(css).families).toEqual(["Inter", "IBM Plex Mono", "Newsreader"]);
    expect(titleStack(k)).toMatch(/^"Newsreader", Georgia/);
    // A sans title over a serif body takes Arial's twins.
    expect(titleStack(kit({ font: "Lora", title_font: "Space Grotesk" }))).toBe(
      '"Space Grotesk", Arial, "Liberation Sans", Arimo, Helvetica, sans-serif'
    );
    // Unset, or the same face as the text: no title property, the text face's stack.
    expect(houseCss(classic, kit({ font: "Inter" }))).not.toContain("--ss-font-title");
    expect(houseCss(classic, kit({ font: "Inter", title_font: "Inter" }))).toBe(
      houseCss(classic, kit({ font: "Inter" }))
    );
    expect(titleStack(kit({ font: "Inter" }))).toMatch(/^"Inter", Arial/);
  });

  it("the fit measures a title in the title face", () => {
    const sans = new Measurer(houseCss(classic, kit({ font: "Inter" })), "Inter");
    const serif = new Measurer(houseCss(classic, k), "Inter");
    const h = (m: Measurer, words: string) =>
      m.titleHeight(parseDocument(words, { decodeEntities: true }), 1152);
    // Newsreader sets narrower than Inter: somewhere a title one face wraps to more lines than the other.
    const word = "Concentration ";
    let differs = false;
    for (let n = 4; n < 40 && !differs; n++)
      differs = h(sans, word.repeat(n)) !== h(serif, word.repeat(n));
    expect(differs).toBe(true);
    expect(measureIn("Newsreader", word, 38, 300)).toBeLessThan(measureIn("Inter", word, 38, 300));
  });

  it("passes the kit checks: CSS may name the kit's up-to-three faces, and no other", () => {
    const css = '.ss-quote{font-family:"Newsreader",Georgia,serif}';
    expect(kitTypeProblem({ font: "Inter", title_font: "Newsreader", css })).toBeNull();
    expect(kitTypeProblem({ font: "Inter", css })).toContain("Newsreader");
    expect(
      kitTypeProblem({ font: "Inter", title_font: "Newsreader", css: ".ss-q{font-family:Lora}" })
    ).toContain("Lora");
    expect(saveKit({ font: "Inter", title_font: "Newsreader", css })).toEqual([]);
    expect(saveKit({ font: "Inter", css })).toContain("slides_kit");
  });

  it("reaches the frame through the Bench kit", () => {
    withContentScope(scope({ font: "Inter", title_font: "Newsreader" }), () => {
      const css = houseCss(classic);
      expect(css).toContain("--ss-font-title:");
      expect(css).toContain(
        '@font-face{font-family:"Newsreader";font-style:normal;font-weight:300'
      );
      expect(titleStack()).toMatch(/^"Newsreader"/);
    });
  });
});
