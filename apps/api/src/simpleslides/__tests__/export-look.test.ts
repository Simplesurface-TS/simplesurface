/**
 * A deck carries its look into its PowerPoint download (export-pptx.ts). A look's kit CSS comes after the house rules
 * in the stored deck.css (frame.ts houseCss), so the export reads the stylesheet in cascade order: an editorial look's
 * cream ground, Newsreader titles and 40px title set last are the ones the file is drawn in. A deck in a look writes
 * the look's colours into the file's theme (the colour picker offers them), and its native charts are drawn in the
 * colours the page draws them in; a classic deck's file is left exactly as it was (export-pptx.test.ts, pptx-fidelity.test.ts). Stub renderer calls:
 * no browser, no network.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { DrawnPage, SimpleDeck } from "@simplesurface/shared";
import { readDrawnPage } from "../../lib/slide-layout.js";
import { kitPalette, rebuildDeck, type SlideKit } from "../deck.js";
import {
  cssRules,
  deckPptx,
  faceHint,
  hintFaces,
  lookOf,
  lookPalette,
  type DeckPptxOptions,
} from "../export-pptx.js";
import { slideTheme } from "../../slide-maker/theme.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const classic: SimpleDeck = rebuildDeck(batteryWritten(), KIT).deck;

/** An editorial look's kit CSS, as a look draws it: appended after the house rules. */
const EDITORIAL = `
:root{--ss-look:editorial;--ground:#F6F1E7;--panel:#EFE7D8;--title:#2B2118;--ink:#2B2118;--accent:#9A3B2E;--band:#3A2E25;--tint:#EFE2CF;--ss-font-title:"Newsreader", Georgia, serif;--ss-series-1:#9A3B2E;--ss-series-2:#3A2E25;--ss-series-3:#C9A66B;--ss-series-4:#6B7F5E;--ss-series-5:#8C8273;--ss-series-6:#B5562F}
.ss-title { font-size: 40px; font-weight: 500; font-family: var(--ss-font-title) }
.ss-ground-dark{--title:#F6F1E7}
`;
const editorial: SimpleDeck = { ...classic, css: `${classic.css}\n${EDITORIAL}` };

const none = (async () => null) as unknown;
/** No renderer at all: the deck is laid out from its HTML (every colour and face read from its stylesheet). */
const htmlOnly: DeckPptxOptions = {
  render: none as DeckPptxOptions["render"],
  measure: none as DeckPptxOptions["measure"],
  layout: none as DeckPptxOptions["layout"],
};

function partsOf(bytes: Buffer) {
  const files = unzipSync(new Uint8Array(bytes));
  const xml = (k: string) => strFromU8(files[k]!);
  const slides = Object.keys(files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => Number(/(\d+)\.xml/.exec(a)![1]) - Number(/(\d+)\.xml/.exec(b)![1]))
    .map(xml);
  const charts = Object.keys(files)
    .filter((k) => /^ppt\/charts\/chart\d+\.xml$/.test(k))
    .map(xml);
  return { slides, charts, theme: xml("ppt/theme/theme1.xml") };
}

describe("lookOf: the stylesheet in cascade order", () => {
  it("reads a look's overrides set last: its ground, its title size, weight and face", () => {
    const look = lookOf(editorial.css);
    expect(look.id).toBe("editorial");
    expect(look.vars.get("ground")).toBe("#F6F1E7");
    expect(look.vars.get("title")).toBe("#2B2118");
    expect(look.titleSize).toBe(40);
    expect(look.titleWeight).toBe(500);
    expect(look.title).toBe("Newsreader");
    // The text face and the mono face are the house's: the look did not set them again.
    const house = lookOf(classic.css);
    expect(look.sans).toBe(house.sans);
    expect(look.mono).toBe(house.mono);
  });

  it("keeps scopes apart: a dark ground's colours never leak onto the page, nor the page's onto a dark ground", () => {
    const look = lookOf(editorial.css);
    // The house's dark ground maps every colour to its dark counterpart; the look sets its dark title again.
    expect(look.darkVars.get("body")).toBe("var(--d-body)");
    expect(look.darkVars.get("title")).toBe("#F6F1E7");
    expect(look.vars.get("title")).toBe("#2B2118");
  });

  it("a classic deck reads as before: its own faces, the title face its text face, no look", () => {
    const look = lookOf(classic.css);
    expect(look.id).toBeNull();
    expect(look.title).toBe(look.sans);
    expect(look.titleSize).toBeGreaterThan(0);
  });

  it("titles take `--ss-font-title` when the title rule names no face; the text face when there is none", () => {
    expect(lookOf(`body{font-family:Inter}:root{--ss-font-title:'Fraunces', serif}`).title).toBe(
      "Fraunces"
    );
    expect(lookOf(`body{font-family:"Work Sans", Arial}`).title).toBe("Work Sans");
    // A var() face reads through to its value, its fallback when it is not set.
    expect(lookOf(`:root{--f:"DM Sans"}body{font-family:var(--f)}`).sans).toBe("DM Sans");
    expect(lookOf(`body{font-family:var(--nope, Manrope)}`).sans).toBe("Manrope");
  });

  it("a later rule wins; an !important one over a later plain one; at-rules and comments are not read", () => {
    const look = lookOf(
      `.ss-title{font-size:34px}/* .ss-title{font-size:99px} */.ss-title{font-size:40px}` +
        `@media print{.ss-title{font-size:12px}}.ss-foot{font-size:13px!important}.ss-foot{font-size:9px}`
    );
    expect(look.titleSize).toBe(40);
    expect(look.footSize).toBe(13);
    expect(cssRules(`@font-face{src:url(data:x;base64,AAAA)}a{b:c}`)).toEqual([
      { sels: ["a"], decls: [["b", "c", false]] },
    ]);
  });
});

describe("deckPptx: a deck in a look", () => {
  it("is drawn in the look: its cream ground, its titles in Newsreader at 40px (30pt), its title colour", async () => {
    const { slides, theme } = partsOf(await deckPptx(editorial, htmlOnly));
    const light = slides.filter((x) => /<p:bg>[\s\S]*?srgbClr val="F6F1E7"/.test(x));
    expect(light.length).toBeGreaterThan(0);
    // The title: 40px is 30pt (sz 3000), in the look's title face with a serif's stand-in, in the look's title colour.
    const title = new RegExp(
      `<a:rPr[^>]*sz="3000"[^>]*>(?:(?!</a:rPr>)[\\s\\S])*?<a:solidFill><a:srgbClr val="2B2118"/></a:solidFill>(?:(?!</a:rPr>)[\\s\\S])*?<a:latin typeface="Newsreader" panose="02040502050405020303"`
    );
    expect(slides.some((x) => title.test(x))).toBe(true);
    // The file's heading face is the title face, its body face the text face.
    expect(theme).toMatch(/<a:majorFont>\s*<a:latin typeface="Newsreader"/);
    expect(theme).toMatch(
      new RegExp(`<a:minorFont>\\s*<a:latin typeface="${lookOf(classic.css).sans}"`)
    );
  });

  it("writes the look's colours into the file's theme: the colour picker offers them", async () => {
    const { theme } = partsOf(await deckPptx(editorial, htmlOnly));
    expect(theme).toContain('<a:clrScheme name="Simplesurface"');
    expect(theme).toContain('<a:dk2><a:srgbClr val="3A2E25"/></a:dk2>');
    expect(theme).toContain('<a:lt2><a:srgbClr val="EFE2CF"/></a:lt2>');
    expect(theme).toContain('<a:accent1><a:srgbClr val="9A3B2E"/></a:accent1>');
    expect(theme).toContain('<a:accent3><a:srgbClr val="C9A66B"/></a:accent3>');
  });

  it("a classic deck's theme is left as pptxgenjs writes it", async () => {
    const { theme } = partsOf(await deckPptx(classic, htmlOnly));
    expect(theme).not.toContain("Simplesurface");
    const kitClassic: SlideKit = { ...KIT, look: "classic" };
    const again = partsOf(await deckPptx(classic, { ...htmlOnly, kit: kitClassic }));
    expect(again.theme).toBe(theme);
  });

  it("native charts are drawn in the colours the page draws them in, whatever colours the stylesheet sets", async () => {
    // Walk 5 Dec (Editorial, a column chart): teal on screen, the page's accent (gold) in the file. The page draws its
    // charts in the kit's palette (deck.ts kitPalette); the file's native charts now take the same one.
    const raw = JSON.parse(
      fs.readFileSync(path.join(__dirname, "fixtures", "layouts", "battery.json"), "utf8")
    ) as { deck: SimpleDeck; kit: SlideKit };
    const kit: SlideKit = { ...raw.kit, look: "editorial" };
    const deck = rebuildDeck(raw.deck, kit).deck;
    const file = partsOf(await deckPptx(deck, { ...htmlOnly, kit }));
    // The columns' fills: each series' and each point's colour (not PptxGenJS's own fixed greys for lines and shadows).
    const fills = (xs: string[]) =>
      new Set(
        xs.flatMap((x) =>
          [...x.matchAll(/<c:ser>[\s\S]*?<\/c:ser>/g)].flatMap((ser) =>
            [...ser[0].matchAll(/<a:solidFill>\s*<a:srgbClr val="([0-9A-F]{6})"/g)].map(
              (m) => m[1]!
            )
          )
        )
      );
    // The charts the design library draws (columns here). Bar rows and lines are laid out as the page draws them
    // (bars.ts, lines.ts), from the page's own colours.
    const library = file.charts.filter((x) => x.includes('<c:barDir val="col"/>'));
    expect(library.length).toBeGreaterThan(0);
    const drawn = fills(library);
    // Every fill of the file's columns is one the page's chart pictures are drawn in.
    const page = new Set(
      deck.slides.flatMap((x) =>
        [...x.html.matchAll(/<svg\b[\s\S]*?<\/svg>/g)].flatMap((svg) =>
          [...svg[0].matchAll(/#([0-9a-fA-F]{6})\b/g)].map((m) => m[1]!.toUpperCase())
        )
      )
    );
    expect([...drawn].filter((c) => !page.has(c))).toEqual([]);
    // The stylesheet's accent (Editorial's own) is not the columns' lead, while the page's chart lead is.
    const accent = lookOf(deck.css).vars.get("accent")!.slice(1).toUpperCase();
    const lead = kitPalette(kit).accent.slice(1).toUpperCase();
    expect(accent).not.toBe(lead);
    expect(drawn.has(accent)).toBe(false);
    expect(drawn.has(lead)).toBe(true);
    // The file's theme keeps the stylesheet's colours (the colour picker offers the page's own).
    expect(file.theme).toContain(`<a:accent1><a:srgbClr val="${accent}"/></a:accent1>`);
  });

  it("a caller's look palette (a Bench look's) gives its series; the colours the page draws stay the page's", async () => {
    const series = ["#112233", "#445566", "#778899", "#AA3311", "#22AA66", "#9922CC"];
    const palette = { ...slideTheme("classic"), accent: "#ABCDEF", series };
    const { theme } = partsOf(await deckPptx(classic, { ...htmlOnly, palette }));
    // Accent 1 and dark 2 are the stylesheet's accent and band (what the slides show), then the look's series.
    const accent = lookOf(classic.css).vars.get("accent")!.slice(1).toUpperCase();
    expect(theme).toContain(`<a:accent1><a:srgbClr val="${accent}"/></a:accent1>`);
    expect(theme).toContain('<a:accent3><a:srgbClr val="112233"/></a:accent3>');
    expect(theme).not.toContain("ABCDEF");
  });
});

describe("lookPalette", () => {
  it("lays the stylesheet's colours and series over the look's palette; what it does not set stays", () => {
    const base = slideTheme("classic");
    const p = lookPalette(lookOf(editorial.css), base);
    expect(p.accent).toBe("#9A3B2E");
    expect(p.band).toBe("#3A2E25");
    expect(p.paper).toBe("#F6F1E7");
    expect(p.series.slice(0, 6)).toEqual([
      "#9A3B2E",
      "#3A2E25",
      "#C9A66B",
      "#6B7F5E",
      "#8C8273",
      "#B5562F",
    ]);
    expect(p.forecast).toBe(base.forecast);
    // No series in the stylesheet: the look's own.
    expect(lookPalette(lookOf(`:root{--accent:#123456}`), base).series).toEqual(base.series);
  });
});

describe("faceHint: a face's Office stand-in keeps its kind", () => {
  const GEORGIA = 'panose="02040502050405020303" pitchFamily="18"';
  const GARAMOND = 'panose="02020404030301010803" pitchFamily="18"';
  const BODONI = 'panose="02070603080606020203" pitchFamily="18"';
  const ARIAL = 'panose="020B0604020202020204" pitchFamily="34"';
  const CONSOLAS = 'panose="020B0609020204030204" pitchFamily="49"';
  it.each([
    ["Newsreader", GEORGIA],
    ["Source Serif 4", GEORGIA],
    ["Fraunces", GEORGIA],
    ["Lora", GEORGIA],
    ["Merriweather", GEORGIA],
    ["Playfair Display", BODONI],
    ["Libre Caslon Text", GARAMOND],
    ["EB Garamond", GARAMOND],
    ["Manrope", ARIAL],
    ["DM Sans", ARIAL],
    ["Work Sans", ARIAL],
    ["Space Grotesk", ARIAL],
    ["Public Sans", ARIAL],
    ["Archivo", ARIAL],
    ["Geist", ARIAL],
    ["IBM Plex Sans", ARIAL],
    ["Source Sans 3", ARIAL],
    ["IBM Plex Mono", CONSOLAS],
    ["JetBrains Mono", CONSOLAS],
  ])("%s", (face, hint) => {
    expect(faceHint(face)).toBe(`${hint} charset="0"`);
  });

  it("names every Latin face with its stand-in, and leaves theme references alone", () => {
    expect(hintFaces('<a:latin typeface="Lora"/><a:latin typeface="+mj-lt"/>')).toBe(
      `<a:latin typeface="Lora" ${GEORGIA} charset="0"/><a:latin typeface="+mj-lt"/>`
    );
  });
});
