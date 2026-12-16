/**
 * Lab-only: the uploaded template's LOOK (colours, fonts, slide size), read by code from the .pptx, carried on the one
 * lab template record (LabTemplateRecord.theme) and laid onto Classic for a lab-seeded Make. Never read by a normal
 * Make: a deck with no lab record, or a record without `lookV`, draws classic exactly as before.
 *
 * Two sources, chosen by evidence:
 *   theme    the colour and font scheme of the theme the FIRST slide master uses (ppt/theme/themeN.xml, followed from
 *            presentation.xml → master → its theme), mapped role by role (dk1 → ink, accent1 → accent, …).
 *   painted  the colours and typefaces the slides paint directly, ranked by use. Many real templates (all ten genre
 *            templates in the archive, 14 Nov) keep PowerPoint's stock Office scheme and paint every shape and run in
 *            explicit colours: their scheme says Office blue, their slides say teal and navy. When slides paint explicit
 *            colours and (almost) never refer to the scheme, the painted colours ARE the look.
 */

import { strFromU8, unzipSync } from "fflate";
import {
  contrast,
  hasWidthTable,
  inkOn,
  mix,
  themeOnto,
  type DeckFrame,
  type DesignPalette,
} from "@simplesurface/shared/design";

/** The record's look tokens carry this; a record without it (seeded before 14 Nov: themeGuess's) draws classic. */
export const LOOK_VERSION = "1";

/** A part bigger than this is not read (zip-bomb guard; the readers' filter pattern). */
const MAX_PART_BYTES = 4 * 1024 * 1024;
/** Slides read for painted colours: enough to rank a template's palette. */
const MAX_SLIDES = 80;
/** WCAG AA for body text. */
const AA = 4.5;

const SCHEME_KEYS = [
  "dk1",
  "lt1",
  "dk2",
  "lt2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
] as const;
type SchemeKey = (typeof SCHEME_KEYS)[number];

export type TemplateScheme = Partial<Record<SchemeKey, string>> & {
  majorFont?: string;
  minorFont?: string;
};

/** Colours and typefaces as the slides paint them, most-used first ([hex or name, count]). */
export type Painted = {
  /** Text run colours (a:rPr solidFill). */
  text: [string, number][];
  /** Text run colours of each slide's largest runs (the title, by size). */
  titleText: [string, number][];
  /** Shape fills and lines (solidFill outside text runs), and chart series fills. */
  fills: [string, number][];
  /** Run typefaces (a:latin), all runs. */
  fonts: [string, number][];
  /** Typefaces of each slide's largest runs. */
  titleFonts: [string, number][];
  /** Explicit colour uses (text + fills). */
  explicit: number;
  /** References to the scheme (a:schemeClr) on the slides. */
  schemeRefs: number;
  /** Parts read: slides, plus masters and layouts when asked. */
  slides: number;
};

export type TemplateLook = {
  /** The theme part the first master uses (null when none could be followed or found). */
  themePath: string | null;
  scheme: TemplateScheme;
  painted: Painted;
  /** Slide size in points (EMU / 12700). */
  slide: { widthPt: number; heightPt: number } | null;
  source: "theme" | "painted";
  why: string;
  /** Flat, string-only tokens the lab record carries (≤ 20 entries; capLabTemplate keeps strings only). */
  tokens: Record<string, string>;
  /** One line per token: where it came from. */
  reasons: Record<string, string>;
};

/* ── reading the package ─────────────────────────────────────────── */

const WANTED =
  /^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slideMasters\/slideMaster\d+\.xml|slideMasters\/_rels\/slideMaster\d+\.xml\.rels|slideLayouts\/slideLayout\d+\.xml|theme\/theme\d+\.xml|slides\/slide\d+\.xml|charts\/chart\d+\.xml)$/;

/** The parts the look is read from, each under the size cap. */
export function lookParts(bytes: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(bytes, {
    filter: (f) => WANTED.test(f.name) && f.originalSize <= MAX_PART_BYTES,
  });
}

const text = (parts: Record<string, Uint8Array>, name: string): string =>
  parts[name] ? strFromU8(parts[name]!) : "";

const HEX6 = /^#?([0-9a-f]{6})$/i;
export const hexOf = (v: string | undefined | null): string | null => {
  const m = v ? HEX6.exec(v.trim()) : null;
  return m ? `#${m[1]!.toUpperCase()}` : null;
};

function attr(tag: string, name: string): string | undefined {
  return new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
}

/** Relationship id → { type, target } of a .rels part. */
function rels(xml: string): Map<string, { type: string; target: string }> {
  const out = new Map<string, { type: string; target: string }>();
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    const target = attr(m[0], "Target");
    if (id && target) out.set(id, { type: attr(m[0], "Type") ?? "", target });
  }
  return out;
}

/** `target` (relative to the folder of `from`) as a package path. */
function resolve(from: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = from.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

/** The theme the first slide master uses: presentation → first sldMasterId → master rels → theme. */
function firstMasterThemePath(parts: Record<string, Uint8Array>): string | null {
  const pres = text(parts, "ppt/presentation.xml");
  const presRels = rels(text(parts, "ppt/_rels/presentation.xml.rels"));
  const rid = /<p:sldMasterId\b[^>]*\br:id="([^"]+)"/.exec(pres)?.[1];
  const master = rid ? presRels.get(rid) : undefined;
  if (master) {
    const masterPath = resolve("ppt/presentation.xml", master.target);
    const relsPath = masterPath.replace(/([^/]+)$/, "_rels/$1.rels");
    const theme = [...rels(text(parts, relsPath)).values()].find((r) => r.type.endsWith("/theme"));
    if (theme) {
      const path = resolve(masterPath, theme.target);
      if (parts[path]) return path;
    }
  }
  // Fallback: theme1, else the lowest-numbered theme part.
  if (parts["ppt/theme/theme1.xml"]) return "ppt/theme/theme1.xml";
  const themes = Object.keys(parts)
    .filter((k) => /^ppt\/theme\/theme\d+\.xml$/.test(k))
    .sort((a, z) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(z)![1]));
  return themes[0] ?? null;
}

/** The colour and font scheme of a theme part: srgbClr, or a system colour's lastClr. */
function schemeOf(themeXml: string): TemplateScheme {
  const out: TemplateScheme = {};
  const clr = /<a:clrScheme\b[\s\S]*?<\/a:clrScheme>/.exec(themeXml)?.[0] ?? "";
  for (const key of SCHEME_KEYS) {
    const block = new RegExp(`<a:${key}>([\\s\\S]*?)</a:${key}>`).exec(clr)?.[1] ?? "";
    const hex =
      hexOf(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(block)?.[1]) ??
      hexOf(/<a:sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/.exec(block)?.[1]);
    if (hex) out[key] = hex;
  }
  const font = (which: "majorFont" | "minorFont") => {
    const block = new RegExp(`<a:${which}>([\\s\\S]*?)</a:${which}>`).exec(themeXml)?.[1] ?? "";
    const face = /<a:latin\b[^>]*\btypeface="([^"]*)"/.exec(block)?.[1]?.trim();
    return face && !face.startsWith("+") ? face : undefined;
  };
  const major = font("majorFont");
  const minor = font("minorFont");
  if (major) out.majorFont = major;
  if (minor) out.minorFont = minor;
  return out;
}

/** Slide size from presentation.xml (p:sldSz, EMU) in points. */
export function slideSizeOf(parts: Record<string, Uint8Array>): TemplateLook["slide"] {
  const sz = /<p:sldSz\b[^>]*>/.exec(text(parts, "ppt/presentation.xml"))?.[0];
  const cx = Number(sz ? attr(sz, "cx") : NaN);
  const cy = Number(sz ? attr(sz, "cy") : NaN);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) return null;
  return { widthPt: Math.round(cx / 12700), heightPt: Math.round(cy / 12700) };
}

const ranked = (m: Map<string, number>): [string, number][] =>
  [...m.entries()].sort((a, z) => z[1] - a[1] || a[0].localeCompare(z[0]));
const bump = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);

/**
 * What the slides (and their charts) paint, read by code. `masters`: the slide masters and layouts too (a template
 * may paint its brand there); the output check reads slides only (the maker's own master is not the deck's look).
 */
export function paintedOf(parts: Record<string, Uint8Array>, masters = false): Painted {
  const num = (k: string) => Number(/(\d+)\.xml$/.exec(k)![1]);
  const slideNames = Object.keys(parts)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, z) => num(a) - num(z))
    .slice(0, MAX_SLIDES);
  if (masters)
    slideNames.push(
      ...Object.keys(parts)
        .filter((k) =>
          /^ppt\/(slideMasters\/slideMaster|slideLayouts\/slideLayout)\d+\.xml$/.test(k)
        )
        .sort()
        .slice(0, MAX_SLIDES)
    );
  const textC = new Map<string, number>();
  const titleC = new Map<string, number>();
  const fillC = new Map<string, number>();
  const fontC = new Map<string, number>();
  const titleFontC = new Map<string, number>();
  let schemeRefs = 0;
  let explicit = 0;
  const RPR = /<a:rPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:rPr>)/g;
  for (const name of slideNames) {
    const xml = text(parts, name);
    schemeRefs += (xml.match(/<a:schemeClr\b/g) ?? []).length;
    const runs: { size: number; color: string | null; font: string | null }[] = [];
    for (const m of xml.matchAll(RPR)) {
      const tag = m[0];
      const color = hexOf(
        /<a:solidFill>\s*<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(tag)?.[1]
      );
      const font = /<a:latin\b[^>]*\btypeface="([^"]*)"/.exec(tag)?.[1]?.trim() || null;
      const size = Number(attr(tag.slice(0, tag.indexOf(">") + 1), "sz") ?? 0) || 0;
      runs.push({ size, color, font: font && !font.startsWith("+") ? font : null });
    }
    const top = runs.reduce((mx, r) => Math.max(mx, r.size), 0);
    for (const r of runs) {
      if (r.color) {
        bump(textC, r.color);
        explicit++;
      }
      if (r.font) bump(fontC, r.font);
      if (top > 0 && r.size === top) {
        if (r.color) bump(titleC, r.color);
        if (r.font) bump(titleFontC, r.font);
      }
    }
    const shapes = xml.replace(RPR, "");
    for (const m of shapes.matchAll(/<a:solidFill>\s*<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/g)) {
      bump(fillC, hexOf(m[1])!);
      explicit++;
    }
  }
  for (const name of Object.keys(parts).filter((k) => /^ppt\/charts\/chart\d+\.xml$/.test(k))) {
    const xml = text(parts, name);
    for (const ser of xml.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)) {
      const sp = /<c:spPr>([\s\S]*?)<\/c:spPr>/.exec(ser[1]!)?.[1] ?? "";
      const hex = hexOf(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(sp)?.[1]);
      if (hex) bump(fillC, hex);
    }
    for (const m of xml.matchAll(/<a:latin\b[^>]*\btypeface="([^"]*)"/g))
      if (m[1]?.trim()) bump(fontC, m[1].trim());
  }
  return {
    text: ranked(textC),
    titleText: ranked(titleC),
    fills: ranked(fillC),
    fonts: ranked(fontC),
    titleFonts: ranked(titleFontC),
    explicit,
    schemeRefs,
    slides: slideNames.length,
  };
}

/* ── colour helpers ──────────────────────────────────────────────── */

function rgb(hex: string): [number, number, number] {
  const h = hexOf(hex)!.slice(1);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

/** HSL saturation and lightness, 0..1. */
function satLight(hex: string): { s: number; l: number } {
  const [r, g, b] = rgb(hex).map((c) => c / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return { s, l };
}

/** RGB distance; ≤ NEAR reads as the same colour to the eye at slide scale. */
function colourDistance(a: string, b: string): number {
  const x = rgb(a);
  const y = rgb(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}
const NEAR = 30;

const ratio = (a: string, b: string) => Math.round(contrast(a, b) * 100) / 100;

/** A chromatic mid-tone (a brand accent), not a near-black, near-white or grey. */
const chromatic = (hex: string) => {
  const { s, l } = satLight(hex);
  return s >= 0.3 && l >= 0.2 && l <= 0.75;
};

/* ── the template's look as tokens ──────────────────────────────── */

/** `colour` if it reads on `paper`; else moved toward `dark` in 10% steps until it does (hue kept), with why. */
function readable(
  colour: string | undefined,
  dark: string | undefined,
  paper: string
): { hex: string; why: string } | undefined {
  if (!colour) return dark ? { hex: dark, why: "ink (no accent)" } : undefined;
  if (contrast(colour, paper) >= AA) return { hex: colour, why: "accent (reads on paper)" };
  const toward = dark ?? "#000000";
  for (let t = 0.1; t <= 1.0001; t += 0.1) {
    const hex = mix(colour, toward, t);
    if (contrast(hex, paper) >= AA)
      return {
        hex,
        why: `accent ${colour} (${ratio(colour, paper)}:1 on paper) darkened ${Math.round(t * 100)}% toward ${toward} to read`,
      };
  }
  return { hex: toward, why: "ink (accent cannot be made to read)" };
}

const firstPassing = (cands: (string | undefined | null)[], on: string): string | undefined =>
  cands.find((c): c is string => !!c && contrast(c, on) >= AA);

/**
 * The template's look: theme or painted, and the flat tokens the lab record carries. `page`: the colour the slides
 * paint their page (the frame reader's, template-frame.ts), so a dark template's look is read against its dark page;
 * absent, the scheme's lt1 as before.
 */
export function readTemplateLook(bytes: Uint8Array, page?: string | null): TemplateLook {
  const parts = lookParts(bytes);
  const themePath = firstMasterThemePath(parts);
  const scheme = themePath ? schemeOf(text(parts, themePath)) : {};
  // Ranking reads masters and layouts too (a brand may be painted there); the choice of source reads the slides alone,
  // since a stock master always refers to the scheme (tx1, bg1) whatever the slides paint.
  const painted = paintedOf(parts, true);
  const onSlides = paintedOf(parts);
  const slide = slideSizeOf(parts);
  const paints = onSlides.explicit >= 20 && onSlides.schemeRefs * 10 < onSlides.explicit;
  const source: TemplateLook["source"] = paints ? "painted" : "theme";
  const why = paints
    ? `Slides paint ${onSlides.explicit} explicit colours and refer to the scheme ${onSlides.schemeRefs} time(s): the painted colours are the look (the scheme in ${themePath ?? "no theme"} is not what the slides show).`
    : `Slides refer to the scheme ${onSlides.schemeRefs} time(s) against ${onSlides.explicit} explicit colour(s): the theme (${themePath ?? "none found"}) is the look.`;
  const ground = hexOf(page);
  const { tokens, reasons } = paints
    ? fromPainted(scheme, painted, ground)
    : fromScheme(scheme, painted, ground);
  if (slide) {
    tokens.slide = `${slide.widthPt}x${slide.heightPt}`;
    reasons.slide = "p:sldSz in presentation.xml, in points";
  }
  return { themePath, scheme, painted, slide, source, why, tokens, reasons };
}

type Tokens = { tokens: Record<string, string>; reasons: Record<string, string> };

function base(source: "theme" | "painted"): Tokens {
  return {
    tokens: { lookV: LOOK_VERSION, source },
    reasons: { lookV: "look tokens version", source: "where the look was read from" },
  };
}

/** Theme source: each palette role from its scheme slot (Office's own meaning for each). */
function fromScheme(s: TemplateScheme, painted: Painted, page: string | null): Tokens {
  const out = base("theme");
  const set = (k: string, v: string | undefined, why: string) => {
    if (!v) return;
    out.tokens[k] = v;
    out.reasons[k] = why;
  };
  const paper = page ?? s.lt1 ?? "#FFFFFF";
  // lt1 is "Background 1": the page a slide is drawn on (unless the slides paint their page another colour).
  set(
    "paper",
    paper,
    page
      ? "the colour the slides paint their page (p:bg)"
      : s.lt1
        ? "lt1 (Background 1: the page)"
        : "no lt1: white"
  );
  // dk1 is "Text 1": body text in every Office layout.
  set("ink", s.dk1, "dk1 (Text 1: body text)");
  // dk2 is "Text 2": the scheme's second dark, the one decks set titles in; dk1 when dk2 does not read on the page.
  const title = firstPassing([s.dk2, s.dk1], paper);
  set("titleInk", title, title === s.dk2 ? "dk2 (Text 2: titles)" : "dk1 (dk2 fails AA on paper)");
  // Accent 1 is the scheme's lead colour: the one mark colour.
  set("accent", s.accent1, "accent1 (the scheme's lead accent)");
  // Accents 1–6 are the scheme's chart series order (PowerPoint draws series 1..6 in them).
  SCHEME_KEYS.filter((k) => k.startsWith("accent")).forEach((k, i) =>
    set(`series${i + 1}`, s[k], `${k} (chart series ${i + 1} in PowerPoint)`)
  );
  // The dark band: Text 2, the scheme's dark that is not plain black text.
  set("band", s.dk2 ?? s.dk1, s.dk2 ? "dk2 (the scheme's brand dark)" : "dk1 (no dk2)");
  // Text on the band: the page colour, the scheme's own light-on-dark pair.
  set("bandInk", s.lt1, "lt1 (light text on the dark band)");
  // The takeaway panel's light fill: accent 1 washed toward the page (88%), as Classic's tint is to its teal.
  if (s.accent1) set("tint", mix(s.accent1, paper, 0.88), "accent1 lightened 88% toward paper");
  // The eyebrow (small kicker text): accent 2 when it reads on the page, else accent 1; else accent 1 darkened toward
  // Text 1 just enough to read (its hue kept, as Classic's eyebrow is its teal darkened).
  const eyebrow =
    s.accent2 && contrast(s.accent2, paper) >= AA
      ? { hex: s.accent2, why: "accent2 (reads on paper)" }
      : readable(s.accent1, s.dk1, paper);
  set("eyebrowInk", eyebrow?.hex, eyebrow?.why ?? "");
  // Body font: the minor (body) font; the major (heading) font is recorded but the palette has one font.
  const font = s.minorFont ?? painted.fonts[0]?.[0];
  set("font", font, s.minorFont ? "minorFont (body)" : "most-used run typeface (no minorFont)");
  set("headFont", s.majorFont, "majorFont (headings; recorded, the palette sets one font)");
  return out;
}

/** Painted source: each palette role from the colours the slides paint most, by a code rule per role. */
function fromPainted(s: TemplateScheme, p: Painted, page: string | null): Tokens {
  const out = base("painted");
  const set = (k: string, v: string | undefined, why: string) => {
    if (!v) return;
    out.tokens[k] = v;
    out.reasons[k] = why;
  };
  // The page: the colour the slides paint their page (p:bg), else the scheme's lt1 (slides paint shapes on it).
  const paper = page ?? s.lt1 ?? "#FFFFFF";
  set(
    "paper",
    paper,
    page
      ? "the colour the slides paint their page (p:bg)"
      : s.lt1
        ? "lt1 (slides paint on the page, not the page)"
        : "white"
  );
  const texts = p.text.map(([c]) => c);
  const fills = p.fills.map(([c]) => c);
  // Body text: the most-used run colour that reads on the page.
  const ink = firstPassing(texts, paper) ?? s.dk1;
  set(
    "ink",
    ink,
    ink === s.dk1
      ? "dk1 (no painted text colour reads on paper)"
      : "most-used text colour that reads on paper"
  );
  // Titles: the most-used colour of each slide's largest runs, when it reads on the page.
  const title = firstPassing(
    p.titleText.map(([c]) => c),
    paper
  );
  set(
    "titleInk",
    title ?? ink,
    title
      ? "colour of each slide's largest runs (titles)"
      : "ink (largest runs paint no colour that reads)"
  );
  // The dark band: the most-used fill dark enough for light text (AA against the page colour).
  const band = fills.find((c) => contrast(c, paper) >= AA) ?? s.dk2 ?? ink;
  set(
    "band",
    band,
    fills.includes(band ?? "") ? "most-used dark fill" : "dk2 / ink (no dark fill painted)"
  );
  // Text on the band: the page colour when it reads there.
  if (band)
    set(
      "bandInk",
      contrast(paper, band) >= AA ? paper : "#FFFFFF",
      "paper on the band (light-on-dark)"
    );
  // The accent: the most-used chromatic mid-tone (not a near-black, near-white or grey) among fills and text.
  const pool = [...new Map([...p.fills, ...p.text].map(([c, n]) => [c, n])).keys()];
  const byUse = (c: string) =>
    (p.fills.find(([x]) => x === c)?.[1] ?? 0) + (p.text.find(([x]) => x === c)?.[1] ?? 0);
  const chroma = pool.filter(chromatic).sort((a, z) => byUse(z) - byUse(a));
  // Classic sets some text in the accent (contents numbers, icons): a most-used accent under 3:1 on the page (a pale
  // brand teal) gives way to the template's next most-used chromatic that holds 3:1, and stays in the series.
  const strong = chroma.find((c) => contrast(c, paper) >= 3);
  const accent =
    (chroma[0] && contrast(chroma[0], paper) >= 3 ? chroma[0] : strong) ?? chroma[0] ?? s.accent1;
  set(
    "accent",
    accent,
    !chroma[0]
      ? "accent1 (nothing chromatic painted)"
      : accent === chroma[0]
        ? "most-used chromatic mid-tone painted"
        : `next most-used chromatic that holds 3:1 on paper (most-used ${chroma[0]} is ${ratio(chroma[0], paper)}:1; kept in the series)`
  );
  // The light fill: the most-used light fill that is not the page itself.
  const tint = fills.find((c) => c !== paper && contrast(c, paper) < 1.5);
  set(
    "tint",
    tint ?? (accent ? mix(accent, paper, 0.88) : undefined),
    tint ? "most-used light fill (cards and panels)" : "accent lightened 88% toward paper"
  );
  // The eyebrow (small kicker text): the accent when it reads on the page; else the accent darkened toward the ink
  // just enough to read (its hue kept, as Classic's eyebrow is its teal darkened); else the ink.
  const eyebrow = readable(accent, ink, paper);
  set("eyebrowInk", eyebrow?.hex, eyebrow?.why ?? "");
  // Series: the accent, the band, then other painted chromatics and darks, distinct, none near-white.
  const series: string[] = [];
  for (const c of [accent, band, ...chroma.filter((c) => c !== accent), ...fills, ...texts]) {
    if (!c || series.includes(c) || contrast(c, paper) < 1.8) continue;
    if (series.some((x) => colourDistance(x, c) < NEAR)) continue;
    series.push(c);
    if (series.length === 6) break;
  }
  series.forEach((c, i) =>
    set(`series${i + 1}`, c, i === 0 ? "accent" : i === 1 ? "band" : "next painted colour by use")
  );
  // Fonts: the typeface the runs use most (body); the largest runs' typeface (headings, recorded).
  const font = p.fonts[0]?.[0] ?? s.minorFont;
  set("font", font, p.fonts[0] ? "most-used run typeface" : "minorFont (runs name no typeface)");
  const head = p.titleFonts[0]?.[0] ?? s.majorFont;
  set("headFont", head, "largest runs' typeface (recorded; the palette sets one font)");
  return out;
}

/* ── the palette a lab Make draws in ─────────────────────────────── */

/** The measured font closest to `font` (metrics.ts has Arial, Calibri, Georgia, Times New Roman). */
export function closestMeasuredFont(font: string): string {
  const f = font.toLowerCase();
  if (/times/.test(f)) return "Times New Roman";
  if (/calibri|carlito|aptos|segoe|candara|corbel/.test(f)) return "Calibri";
  if (
    !/sans/.test(f) &&
    /georgia|gelasio|cambria|garamond|palatino|book antiqua|baskerville|minion|serif|bodoni|didot/.test(
      f
    )
  )
    return "Georgia";
  return "Arial";
}

/** `ink` faded toward `paper` by `t`, held to `floor`:1 on the paper (a quiet text that must still read). */
function faded(ink: string, paper: string, t: number, floor = 0): string {
  for (let k = t; k > 0; k -= 0.05) {
    const c = mix(ink, paper, k);
    if (contrast(c, paper) >= floor) return c;
  }
  return ink;
}

/** A dark page's neutrals, from its ink: muted and faint text that reads, rules and grids that whisper. */
function darkNeutrals(ink: string, paper: string): Partial<DesignPalette> {
  return {
    inkMuted: faded(ink, paper, 0.25, AA),
    inkFaint: faded(ink, paper, 0.4, AA),
    rule: faded(ink, paper, 0.75),
    gridline: faded(ink, paper, 0.85),
    grey: faded(ink, paper, 0.55, 3),
    tableRule: faded(ink, paper, 0.75),
  };
}

export type LabPalette = {
  palette: DesignPalette;
  /** Fields that fell back to classic (contrast) or were padded, and the measuring note. */
  notes: string[];
};

/**
 * The record's look tokens as the palette a lab Make draws in, laid onto `base` (classic) with themeOnto so anything
 * missing or malformed keeps classic's. Null when the tokens are not this version's (an older record: classic as before).
 * Contrast is kept sane: a text/ground pair under WCAG AA (4.5:1) takes classic's value for that field, recorded.
 */
export function labPaletteOf(
  tokens: Record<string, string> | undefined | null,
  base: DesignPalette,
  frame?: Record<string, string> | null,
  frameOf?: (
    tokens: Record<string, string> | null | undefined,
    palette: DesignPalette
  ) => DeckFrame | null
): LabPalette | null {
  if (!tokens || tokens.lookV !== LOOK_VERSION) return null;
  const notes: string[] = [];
  const hex = (k: string) => hexOf(tokens[k]);
  const paper = hex("paper") ?? base.paper;
  // A dark page (a dark template): classic's neutrals and fallbacks are made for white and cannot stand on it.
  const dark = contrast(paper, "#FFFFFF") > contrast(paper, "#1A1A1A");
  const textOn = (field: keyof DesignPalette, ground: string): string => {
    const v = hex(field);
    const classic = base[field] as string;
    // Classic's value when it reads on this ground; else white or near-black, whichever reads.
    const fallback = contrast(classic, ground) >= AA ? classic : inkOn(ground);
    if (!v) return fallback;
    if (contrast(v, ground) >= AA) return v;
    notes.push(
      `${field} ${v} on ${ground} is ${ratio(v, ground)}:1 (< ${AA}): ${fallback === classic ? "classic " : ""}${fallback} kept`
    );
    return fallback;
  };
  const ink = textOn("ink", paper);
  const titleInk = textOn("titleInk", paper);
  const eyebrowInk = textOn("eyebrowInk", paper);
  const band = hex("band") ?? base.band;
  const bandInk = textOn("bandInk", band);
  const accent = hex("accent") ?? base.accent;
  let tint = hex("tint") ?? mix(accent, paper, 0.88);
  if (contrast(ink, tint) < AA) {
    // Classic's light tint, or on a dark page the page lifted a little toward the accent; else the page itself.
    const next =
      [base.tint, mix(paper, accent, 0.15), paper].find((c) => contrast(ink, c) >= AA) ?? paper;
    notes.push(`tint ${tint} under ink ${ink} is ${ratio(ink, tint)}:1 (< ${AA}): ${next} kept`);
    tint = next;
  }
  const series = [1, 2, 3, 4, 5, 6].map((i) => hex(`series${i}`)).filter((c): c is string => !!c);
  if (series.length < 6) {
    const pad = base.series.filter((c) => !series.includes(c)).slice(0, 6 - series.length);
    if (pad.length)
      notes.push(`series: ${series.length} template colour(s); ${pad.length} padded from classic`);
    series.push(...pad);
  }
  const font = tokens.font?.trim() || base.font;
  const theme: Partial<DesignPalette> = {
    paper,
    ink,
    titleInk,
    eyebrowInk,
    accent,
    band,
    bandInk,
    tint,
    series,
    // A forecast bar is the accent washed out (Classic's #A9DAD5 is its teal at ~60%).
    forecast: mix(accent, paper, 0.6),
    // Table heads in the title colour over a band-coloured rule, as Classic's navy pair.
    tableHeadRule: band,
    tableHeadInk: titleInk,
    ...(font ? { font } : {}),
    // On a dark page the quiet text, rules and greys are the ink faded toward it, each still readable where it is text.
    ...(dark ? darkNeutrals(ink, paper) : {}),
  };
  if (dark)
    notes.push(`dark page ${paper}: muted text, rules, gridlines and greys faded from ink ${ink}`);
  const laid = themeOnto(base, theme);
  // Lab frame (template-frame.ts labFrameOf): the template's title, label, rules, footer and cover, drawn on this palette.
  const deckFrame = frame && frameOf ? frameOf(frame, laid) : null;
  const palette = deckFrame ? { ...laid, frame: deckFrame } : laid;
  if (font && !hasWidthTable(font)) {
    const measureFont = closestMeasuredFont(font);
    notes.push(
      `font "${font}" has no width table: measured as ${measureFont} (lines may set a little wider or narrower than measured)`
    );
    return { palette: { ...palette, measureFont }, notes };
  }
  return { palette, notes };
}
