/**
 * Looks S7, "your template becomes a look": a person's own .pptx/.potx template read into a look record
 * (packages/shared SlideLookSchema), so their decks are drawn in it.
 *
 * Read by code, with the lab readers (template-look.ts for colours and fonts, template-frame.ts for the title and the
 * cover), and by this file for what those do not read (the master's title style and the title layout's ground, which a
 * .potx with no slides carries alone, and the master's logo):
 *
 *   palette   ground, ink, title, accent, rules and the dark ground, from the theme scheme or from the colours the slides
 *             paint (template-look.ts chooses by evidence). Every text colour is held to WCAG AA (4.5:1) on its ground;
 *             one that fails is moved toward the ground's readable ink just far enough, and the fix is reported.
 *   fonts     the template's real faces are kept for the PowerPoint export (kit CSS `--ss-pptx-font`, read by
 *             export-pptx.ts lookOf); on screen each is drawn in the nearest face of the font registry, serif for a
 *             serif and sans for a sans, nearest by average glyph width (the width tables).
 *   title     size, weight and capitals from the title placeholder (the slides' titles, else the master's title style).
 *   cover     the title slide's ground (its own, or a shape across the whole page; else the title layout's): a light
 *             cover keeps the cover's main panel light; a dark one is drawn in its own colour, side and all when it is
 *             one dark page on a light template.
 *   logo      the largest picture on the slide master or the title layout that is not a background (≤ 25% of the slide),
 *             re-encoded (pictures.ts's way: sharp, size-capped). Placed on the cover and the foot (kit CSS
 *             `.ss-look-logo`; frame.ts draws the element when the run's look has a logo).
 *
 * Zip-bomb guards: only the parts named are unzipped, each under MAX_PART_BYTES; a picture over MAX_LOGO_IN_BYTES is
 * not read.
 */
import { strFromU8, unzipSync } from "fflate";
import {
  PPTX_SCHEME_SLOTS,
  SLIDE_TEXT_FONTS,
  SlideLookSchema,
  type SlideKitRecord,
  type SlideLookRecord,
} from "@simplesurface/shared";
import { contrast, inkOn, measureIn, mix } from "@simplesurface/shared/design";
import { kitCssProblem, kitTypeProblem } from "../simpleslides/bench/checks.js";
import { YOUR_TEMPLATE_TAG } from "../simpleslides/bench/workspace-looks.js";
import { readTemplateFrame } from "./template-frame.js";
import { hexOf, readTemplateLook, type TemplateLook } from "./template-look.js";

/** WCAG AA for body text. */
const AA = 4.5;
/** Large text and marks (the dark ground's accent). */
const AA_LARGE = 3;
const MAX_PART_BYTES = 4 * 1024 * 1024;
/** A logo picture bigger than this is not read. */
export const MAX_LOGO_IN_BYTES = 2 * 1024 * 1024;
/** The longest side a logo keeps once re-encoded. */
const LOGO_MAX_SIDE = 480;
/** A re-encoded logo over this is dropped (it rides in every page of a deck). */
export const MAX_LOGO_OUT_BYTES = 200 * 1024;
/** A picture over this share of the slide is a background, not a logo. */
const LOGO_MAX_AREA = 0.25;

export type ContrastFix = {
  token: string;
  on: string;
  from: string;
  to: string;
  before: number;
  after: number;
};
export type FontMap = { role: "body" | "title"; from: string; to: string; why: string };
export type LogoFound = { bytes: Uint8Array; path: string; ext: string };

export type TemplateLookRead = {
  record: SlideLookRecord;
  checks: { contrastFixes: ContrastFix[]; fonts: FontMap[] };
  /** The logo's raw bytes (encode with encodeLogo), or null. */
  logo: LogoFound | null;
  /** Where the colours came from (theme or painted) and why. */
  source: TemplateLook["source"];
  why: string;
};

/* ── fonts ───────────────────────────────────────────────────────── */

/** Faces in the registry that are serif (the rest of SLIDE_TEXT_FONTS are sans). Before S2 only Newsreader is listed. */
const SERIF_FACE =
  /newsreader|source serif|fraunces|playfair|caslon|garamond|lora|merriweather|georgia|times|cambria|palatino|book antiqua|baskerville|minion|bodoni|didot|century schoolbook|rockwell|serif|constantia|sitka|bookman|goudy|perpetua|charter|crimson|libre baskerville|pt serif|noto serif|calisto|centaur|elephant|bell mt/i;

/** True when a face is a serif (by name: the registry's and the common Office and web faces). */
export const isSerifFace = (face: string): boolean => SERIF_FACE.test(face) && !/sans/i.test(face);

/**
 * Average glyph width relative to Arial for common template faces with no width table here (from their published
 * metrics, to two places). A face with a table (Arial, Calibri, Georgia, Times New Roman and the registry) is measured.
 */
const WIDTH_HINTS: Record<string, number> = {
  verdana: 1.16,
  tahoma: 0.98,
  "segoe ui": 0.97,
  "trebuchet ms": 0.97,
  "century gothic": 1.1,
  "gill sans": 0.92,
  "gill sans mt": 0.92,
  "franklin gothic book": 0.93,
  "franklin gothic medium": 0.95,
  helvetica: 1.0,
  "helvetica neue": 1.0,
  aptos: 0.97,
  lato: 0.95,
  roboto: 0.96,
  "open sans": 1.04,
  montserrat: 1.13,
  futura: 1.02,
  avenir: 1.0,
  "avenir next": 1.0,
  garamond: 0.86,
  palatino: 0.98,
  "palatino linotype": 0.98,
  "book antiqua": 0.98,
  cambria: 0.97,
  baskerville: 0.95,
  bodoni: 0.9,
  didot: 0.93,
  "century schoolbook": 1.06,
  rockwell: 1.0,
  constantia: 0.95,
};

const SAMPLE = "The quick brown fox jumps over the lazy dog 0123456789";

/** Average width of a face relative to Arial: its width table when it has one, else its hint, else Arial's (1). */
function widthOf(face: string): number {
  const arial = measureIn("Arial", SAMPLE, 100);
  const key = face.trim().toLowerCase();
  if (WIDTH_HINTS[key] !== undefined) return WIDTH_HINTS[key]!;
  return measureIn(face, SAMPLE, 100) / arial;
}

/**
 * The registry face nearest a template face: same kind (serif for a serif, sans for a sans), then the nearest average
 * glyph width. A face that is itself in the registry is kept.
 */
export function nearestRegistryFace(face: string): { to: string; why: string } {
  const registry = SLIDE_TEXT_FONTS as readonly string[];
  const exact = registry.find((f) => f.toLowerCase() === face.trim().toLowerCase());
  if (exact) return { to: exact, why: "in the font registry" };
  const serif = isSerifFace(face);
  const kind = registry.filter((f) => isSerifFace(f) === serif);
  const pool = kind.length ? kind : registry;
  const w = widthOf(face);
  const ranked = pool
    .map((f) => ({ f, d: Math.abs(widthOf(f) - w) }))
    .sort((a, z) => a.d - z.d || pool.indexOf(a.f) - pool.indexOf(z.f));
  const to = ranked[0]!.f;
  return {
    to,
    why: `${serif ? "serif" : "sans"}, nearest average width (${w.toFixed(2)} of Arial's against ${widthOf(to).toFixed(2)})`,
  };
}

/** A face name safe in a CSS custom property: letters, digits, spaces, dots and dashes, at most 60. */
const cssFace = (face: string) =>
  face
    .replace(/[^A-Za-z0-9 .-]/g, "")
    .trim()
    .slice(0, 60);

/* ── colours ─────────────────────────────────────────────────────── */

/**
 * `fg` on `bg` at `min` contrast or better: unchanged when it reads, else moved toward the ground's readable ink in
 * steps until it does (its hue kept as long as it can be). The fix is recorded.
 */
function readable(
  token: string,
  fg: string,
  bg: string,
  min: number,
  fixes: ContrastFix[]
): string {
  const before = contrast(fg, bg);
  if (before >= min) return fg;
  const target = inkOn(bg);
  let to = target;
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const c = mix(fg, target, t);
    if (contrast(c, bg) >= min) {
      to = c;
      break;
    }
  }
  fixes.push({
    token,
    on: bg,
    from: fg,
    to,
    before: Math.round(before * 100) / 100,
    after: Math.round(contrast(to, bg) * 100) / 100,
  });
  return to;
}

/** `ink` faded toward `ground` as far as it can go and still read at `floor`:1. */
function faded(ink: string, ground: string, floor: number): string {
  let best = ink;
  for (let t = 0.05; t < 0.95; t += 0.05) {
    const c = mix(ink, ground, t);
    if (contrast(c, ground) < floor) break;
    best = c;
  }
  return best;
}

const isLight = (hex: string) => contrast(hex, "#000000") > contrast(hex, "#FFFFFF");

/* ── the package's own parts (master title style, title layout, logo) ──── */

const PARTS =
  /^ppt\/(presentation\.xml|slideMasters\/slideMaster1\.xml|slideMasters\/_rels\/slideMaster1\.xml\.rels|slideLayouts\/slideLayout\d+\.xml|slideLayouts\/_rels\/slideLayout\d+\.xml\.rels|slides\/slide1\.xml|media\/[^/]+)$/;

function packageParts(bytes: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(bytes, {
    filter: (f) =>
      PARTS.test(f.name) &&
      f.originalSize <= (f.name.startsWith("ppt/media/") ? MAX_LOGO_IN_BYTES : MAX_PART_BYTES),
  });
}

const str = (parts: Record<string, Uint8Array>, name: string) =>
  parts[name] ? strFromU8(parts[name]!) : "";
const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

/** The title layout (type="title"), else the first layout. */
function titleLayoutPath(parts: Record<string, Uint8Array>): string | null {
  const layouts = Object.keys(parts)
    .filter((k) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(k))
    .sort((a, z) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(z)![1]));
  const isTitle = (k: string) => /<p:sldLayout\b[^>]*\btype="title"/.test(str(parts, k));
  return layouts.find(isTitle) ?? layouts[0] ?? null;
}

/** A scheme reference (bg1, tx2, accent1 …) as a colour of the template's scheme. */
function schemeColour(val: string, look: TemplateLook): string | null {
  const s = look.scheme;
  const map: Record<string, string | undefined> = {
    bg1: s.lt1,
    lt1: s.lt1,
    bg2: s.lt2,
    lt2: s.lt2,
    tx1: s.dk1,
    dk1: s.dk1,
    tx2: s.dk2,
    dk2: s.dk2,
    accent1: s.accent1,
    accent2: s.accent2,
    accent3: s.accent3,
    accent4: s.accent4,
    accent5: s.accent5,
    accent6: s.accent6,
  };
  return map[val] ?? null;
}

/** The first colour a fill names: an srgbClr, else a scheme colour (a gradient: its first stop); null when none. */
function colourIn(xml: string, look: TemplateLook): string | null {
  const first = /<a:(srgbClr|schemeClr)\b[^>]*\bval="([0-9A-Za-z]+)"/.exec(xml);
  if (!first) return null;
  return first[1] === "srgbClr" ? hexOf(first[2]!) : schemeColour(first[2]!, look);
}

/** A part's own ground (p:bg): a solid or gradient fill, srgbClr or scheme colour, or a bgRef's; null when it sets none. */
function groundOf(xml: string, look: TemplateLook): string | null {
  const bg = /<p:bg>([\s\S]*?)<\/p:bg>/.exec(xml)?.[1];
  return bg ? colourIn(bg, look) : null;
}

/**
 * A part's ground as it is seen: its p:bg, else a shape filled across the whole page (98% or more of the slide each
 * way), as a template converted from a web page paints its ground. Null when it sets neither.
 */
function seenGroundOf(
  xml: string,
  look: TemplateLook,
  slide: { w: number; h: number }
): string | null {
  const own = groundOf(xml, look);
  if (own) return own;
  const W = slide.w * 12700;
  const H = slide.h * 12700;
  for (const m of xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)) {
    const spPr = /<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/.exec(m[0])?.[1] ?? "";
    const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(spPr);
    if (!ext || Number(ext[1]) < W * 0.98 || Number(ext[2]) < H * 0.98) continue;
    const fill = /<a:(?:solidFill|gradFill)\b[\s\S]*?<\/a:(?:solidFill|gradFill)>/.exec(
      spPr.replace(/<a:ln\b[\s\S]*?<\/a:ln>/g, "")
    )?.[0];
    const colour = fill ? colourIn(fill, look) : null;
    if (colour) return colour;
  }
  return null;
}

/** The master's title style: size in points, bold, all capitals (`<p:titleStyle>` lvl1's defRPr). */
function masterTitleStyle(parts: Record<string, Uint8Array>): {
  size: number | null;
  bold: boolean;
  upper: boolean;
} {
  const master = str(parts, "ppt/slideMasters/slideMaster1.xml");
  const style = /<p:titleStyle>([\s\S]*?)<\/p:titleStyle>/.exec(master)?.[1] ?? "";
  const def = /<a:defRPr\b[^>]*>/.exec(style)?.[0] ?? "";
  const sz = Number(attr(def, "sz"));
  return {
    size: Number.isFinite(sz) && sz > 0 ? sz / 100 : null,
    bold: attr(def, "b") === "1",
    upper: attr(def, "cap") === "all",
  };
}

/** The slide's width in points (p:sldSz), 960 when unreadable. */
function slideWidthPt(parts: Record<string, Uint8Array>): { w: number; h: number } {
  const sz = /<p:sldSz\b[^>]*>/.exec(str(parts, "ppt/presentation.xml"))?.[0] ?? "";
  const cx = Number(attr(sz, "cx"));
  const cy = Number(attr(sz, "cy"));
  return cx > 0 && cy > 0 ? { w: cx / 12700, h: cy / 12700 } : { w: 960, h: 540 };
}

const LOGO_EXT = /\.(png|jpe?g|gif|webp)$/i;

/**
 * The logo: the largest picture (by the area it is drawn at) on the slide master or the title layout that is not a
 * background (≤ LOGO_MAX_AREA of the slide), in a format the encoder reads. Null when there is none.
 */
export function findLogo(bytes: Uint8Array): LogoFound | null {
  const parts = packageParts(bytes);
  const size = slideWidthPt(parts);
  const slideArea = size.w * 12700 * size.h * 12700;
  const sources = ["ppt/slideMasters/slideMaster1.xml", titleLayoutPath(parts)].filter(
    (p): p is string => !!p
  );
  let best: { path: string; area: number } | null = null;
  for (const src of sources) {
    const xml = str(parts, src);
    const relsPath = src.replace(/([^/]+)$/, "_rels/$1.rels");
    const rels = new Map<string, string>();
    for (const m of str(parts, relsPath).matchAll(/<Relationship\b[^>]*>/g)) {
      const id = attr(m[0], "Id");
      const target = attr(m[0], "Target");
      if (id && target && /\/image$/.test(attr(m[0], "Type") ?? "")) rels.set(id, target);
    }
    for (const pic of xml.matchAll(/<p:pic>([\s\S]*?)<\/p:pic>/g)) {
      const rid = /<a:blip\b[^>]*\br:embed="([^"]+)"/.exec(pic[1]!)?.[1];
      const target = rid ? rels.get(rid) : undefined;
      if (!target) continue;
      const path = `ppt/${target.replace(/^(\.\.\/)+/, "").replace(/^\/?ppt\//, "")}`;
      if (!LOGO_EXT.test(path) || !parts[path]) continue;
      const ext = /<a:ext\b[^>]*>/.exec(pic[1]!)?.[0] ?? "";
      const area = (Number(attr(ext, "cx")) || 0) * (Number(attr(ext, "cy")) || 0);
      if (!area || area > slideArea * LOGO_MAX_AREA) continue;
      if (!best || area > best.area) best = { path, area };
    }
  }
  if (!best) return null;
  return {
    bytes: parts[best.path]!,
    path: best.path,
    ext: LOGO_EXT.exec(best.path)![1]!.toLowerCase(),
  };
}

/**
 * The logo re-encoded as pictures.ts encodes a picture: decoded and drawn again (sharp), at most LOGO_MAX_SIDE a side,
 * as PNG (a logo keeps its transparency). Null when it can't be read or is still over MAX_LOGO_OUT_BYTES.
 */
export async function encodeLogo(logo: LogoFound): Promise<string | null> {
  try {
    const { default: sharp } = await import("sharp");
    const out = await sharp(Buffer.from(logo.bytes), {
      limitInputPixels: 40_000_000,
      failOn: "error",
      pages: 1,
    })
      .rotate()
      .resize({
        width: LOGO_MAX_SIDE,
        height: LOGO_MAX_SIDE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png({ compressionLevel: 9, palette: true })
      .toBuffer();
    if (out.length > MAX_LOGO_OUT_BYTES) return null;
    return `data:image/png;base64,${out.toString("base64")}`;
  } catch {
    return null;
  }
}

/* ── the look ────────────────────────────────────────────────────── */

/** The look's name from the template's file name: "Acme_Board-2026.potx" → "Acme Board 2026". */
export function lookNameOf(fileName: string): string {
  const base = fileName
    .replace(/^.*[\\/]/, "")
    .replace(/\.(pptx|potx|pptm|potm)$/i, "")
    .replace(/[_]+/g, " ")
    .replace(/\s*-\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (base || "My template").slice(0, 60);
}

/**
 * Kit CSS for a dark cover in the template's own colour, in the dark ground's inks held to AA on it: `main`, the cover's
 * main panel; `side` (a light template whose cover is one dark page), the side as well, so the whole cover is dark as
 * the template's is. Empty when neither.
 */
function darkCoverCss(
  t: Record<string, string>,
  coverGround: string,
  o: { main: boolean; side: boolean; fixes: ContrastFix[] }
): string {
  if (!o.main && !o.side) return "";
  const title = readable("cover title", t.darkTitle!, coverGround, AA, o.fixes);
  const body = readable("cover body", t.darkBody!, coverGround, AA, o.fixes);
  const muted = readable("cover muted", t.darkMuted!, coverGround, AA, o.fixes);
  const accent = readable("cover accent", t.darkAccent!, coverGround, AA_LARGE, o.fixes);
  const rule = mix(title, coverGround, 0.75);
  const panel = mix(coverGround, title, 0.08);
  const out: string[] = [];
  if (o.main)
    out.push(
      `.ss-cover-main{--d-ground:${coverGround};--d-ground-to:${mix(coverGround, "#000000", 0.12)};--d-title:${title};--d-body:${body};--d-muted:${muted};--d-faint:${muted};--d-accent:${accent};--d-rule:${rule};--d-panel:${panel}}`
    );
  if (o.side) {
    const accentInk = readable("cover side accent", accent, coverGround, AA, o.fixes);
    out.push(
      `.ss-cover-side{background:${coverGround};--ground:${coverGround};--title:${title};--ink:${title};--body:${body};--muted:${muted};--faint:${muted};--accent:${accent};--accent-ink:${accentInk};--lead:${accent};--rule:${rule};--grid:${rule};--panel:${panel};--tint:${panel};color:${body}}`
    );
  }
  return out.join("\n");
}

/** Kit CSS for a light cover: the cover's main panel drawn on the template's light ground in its own inks. */
function lightCoverCss(t: Record<string, string>, coverGround: string): string {
  const ink = readable("cover title", t.title!, coverGround, AA, []);
  const body = readable("cover body", t.body!, coverGround, AA, []);
  const muted = readable("cover muted", t.muted!, coverGround, AA, []);
  const accent = readable("cover accent", t.accentInk!, coverGround, AA, []);
  return `.ss-cover-main{--d-ground:${coverGround};--d-ground-to:${coverGround};--d-title:${ink};--d-body:${body};--d-muted:${muted};--d-faint:${muted};--d-accent:${accent};--d-rule:${t.rule};--d-panel:${t.panel}}`;
}

/** Kit CSS that places the template's logo (frame.ts draws `<img class="ss-look-logo">` when the look has one). */
const LOGO_CSS = [
  ".ss-look-logo{display:block;object-fit:contain;object-position:left center}",
  ".ss-cover-main .ss-look-logo{position:absolute;top:40px;left:64px;max-width:200px;max-height:56px}",
  ".ss-foot .ss-look-logo{max-width:96px;max-height:22px;margin-left:auto}",
].join("\n");

/**
 * Reads a template into a look record. `fileName` names the look. Throws only when the bytes are not a readable zip.
 */
export function templateToLook(bytes: Uint8Array, fileName: string): TemplateLookRead {
  const frame = readTemplateFrame(bytes);
  const look = readTemplateLook(bytes, frame.tokens.paper ?? null);
  const parts = packageParts(bytes);
  const tk = look.tokens;
  const fixes: ContrastFix[] = [];

  /* Colours. */
  const ground = hexOf(tk.paper) ?? "#FFFFFF";
  const dark = !isLight(ground);
  const ink = readable("ink", hexOf(tk.ink) ?? inkOn(ground), ground, AA, fixes);
  const title = readable(
    "title",
    hexOf(frame.tokens.titleInk) ?? hexOf(tk.titleInk) ?? ink,
    ground,
    AA,
    fixes
  );
  const accent = hexOf(tk.accent) ?? hexOf(tk.series1) ?? ink;
  const accentInk = readable("accentInk", hexOf(tk.eyebrowInk) ?? accent, ground, AA, fixes);
  const tint = hexOf(tk.tint) ?? mix(accent, ground, 0.88);
  const panel = mix(ground, ink, 0.04);
  const muted = faded(ink, ground, 5.5);
  const faint = faded(ink, ground, AA);
  const rule = mix(ink, ground, 0.78);
  const grid = mix(ink, ground, 0.86);
  const series = [1, 2, 3, 4, 5, 6]
    .map((i) => hexOf(tk[`series${i}`]))
    .filter((c): c is string => !!c);
  const highlight = series.find((c) => c !== accent) ?? accent;

  // The dark ground: the template's band (its brand dark); on a dark template, its own page.
  const darkGround = dark ? ground : (hexOf(tk.band) ?? mix(ink, "#000000", 0.2));
  // On a dark template the dark ground is its page, so its own title and body inks are the dark ground's.
  const darkTitle = dark
    ? title
    : readable("darkTitle", hexOf(tk.bandInk) ?? inkOn(darkGround), darkGround, AA, fixes);
  const darkBody = dark
    ? ink
    : readable("darkBody", mix(darkTitle, darkGround, 0.1), darkGround, AA, fixes);
  const darkMuted = faded(darkTitle, darkGround, 5.5);
  const darkAccent = readable(
    "darkAccent",
    contrast(accent, darkGround) >= AA_LARGE ? accent : mix(accent, darkTitle, 0.5),
    darkGround,
    AA_LARGE,
    fixes
  );
  const t: Record<string, string> = {
    ground,
    panel,
    tint,
    title,
    ink,
    body: ink,
    muted,
    faint,
    accent,
    accentInk,
    highlight,
    rule,
    grid,
    seriesLead: series[0] ?? accent,
    seriesContext: mix(ink, ground, 0.7),
    seriesTrack: grid,
    series2: series[1] ?? mix(accent, ground, 0.4),
    series3: series[2] ?? mix(ink, ground, 0.45),
    darkGround,
    darkGroundTo: mix(darkGround, "#000000", 0.12),
    darkPanel: mix(darkGround, darkTitle, 0.08),
    darkTitle,
    darkBody,
    darkMuted,
    darkFaint: darkMuted,
    darkAccent,
    darkRule: mix(darkTitle, darkGround, 0.75),
    darkSeriesLead: darkAccent,
    darkSeriesContext: mix(darkTitle, darkGround, 0.6),
    darkSeriesTrack: mix(darkTitle, darkGround, 0.85),
  };
  // Takeaway panels set ink on the tint: hold it to AA too.
  if (contrast(ink, tint) < AA) t.tint = readable("tint", tint, ink, AA, fixes);

  /* Fonts. */
  const bodyFace = tk.font?.trim() || "Arial";
  const titleFace = frame.tokens.titleFont?.trim() || tk.headFont?.trim() || bodyFace;
  const bodyTo = nearestRegistryFace(bodyFace);
  const titleTo = nearestRegistryFace(titleFace);
  const fonts: FontMap[] = [
    { role: "body", from: bodyFace, to: bodyTo.to, why: bodyTo.why },
    { role: "title", from: titleFace, to: titleTo.to, why: titleTo.why },
  ];

  /* The title: size, weight and capitals from the slides' titles, else the master's title style. */
  const size = slideWidthPt(parts);
  const master = masterTitleStyle(parts);
  // Frame sizes are points on a 960-point slide; the page is 1280px wide (px = pt × 4/3).
  const titlePt =
    Number(frame.tokens.titleSize) || (master.size ? (master.size * 960) / size.w : null);
  const titlePx = titlePt ? Math.round(Math.min(48, Math.max(24, (titlePt * 4) / 3))) : null;
  const weight = frame.tokens.titleWeight
    ? frame.tokens.titleWeight === "bold"
      ? 600
      : frame.tokens.titleWeight === "light"
        ? 300
        : 400
    : master.bold
      ? 600
      : 400;
  const titleUpper = frame.tokens.titleCase ? frame.tokens.titleCase === "upper" : master.upper;
  const smallUpper = frame.tokens.eyebrowCase ? frame.tokens.eyebrowCase === "upper" : titleUpper;

  /*
   * The cover: a split cover's panel; else what the first slide shows (its own ground, or a shape across the whole
   * page: staging walk 26 Nov, a dark full-bleed cover over a light master read as a light cover); else the title
   * layout's ground, the master's, the page's.
   */
  const layout = titleLayoutPath(parts);
  const panelGround = hexOf(frame.tokens.coverPanel);
  const firstSlide = str(parts, "ppt/slides/slide1.xml");
  const coverGround =
    panelGround ??
    (firstSlide ? seenGroundOf(firstSlide, look, size) : null) ??
    (layout ? seenGroundOf(str(parts, layout), look, size) : null) ??
    groundOf(str(parts, "ppt/slideMasters/slideMaster1.xml"), look) ??
    ground;
  const lightCover = isLight(coverGround);
  // A dark cover: its main panel in the cover's own colour when that is not the dark ground (which the panel is drawn on
  // anyway); on a light template whose cover is one dark page (no split panel), its side too, so the whole cover is dark.
  const ownDarkCover = lightCover
    ? ""
    : darkCoverCss(t, coverGround, {
        main: coverGround.toUpperCase() !== darkGround.toUpperCase(),
        side: !panelGround && !dark,
        fixes,
      });

  /* The logo. */
  const logo = findLogo(bytes);

  const css = [
    `:root{--ss-pptx-font:${cssFace(bodyFace)};--ss-pptx-title-font:${cssFace(titleFace)}}`,
    titleUpper ? ".ss-title{text-transform:uppercase;letter-spacing:.02em}" : "",
    lightCover ? lightCoverCss(t, coverGround) : ownDarkCover,
    logo ? LOGO_CSS : "",
  ]
    .filter(Boolean)
    .join("\n");

  const kit: Partial<SlideKitRecord> = {
    font: bodyTo.to as SlideKitRecord["font"],
    ...(titleTo.to !== bodyTo.to ? { title_font: titleTo.to as SlideKitRecord["font"] } : {}),
    caps: smallUpper ? "upper" : "sentence",
    ...(titlePx ? { title: { size: titlePx, weight: weight as 300 | 400 | 600 } } : {}),
    css,
  };
  const name = lookNameOf(fileName);
  const scheme = pptxSchemeOf(look, name);
  const record = SlideLookSchema.parse({
    name,
    when: `Your template, ${name}: its colours, fonts${logo ? ", logo" : ""} and ${lightCover ? "light" : "dark"} cover.`.slice(
      0,
      300
    ),
    tags: [YOUR_TEMPLATE_TAG, look.source === "theme" ? "theme-colours" : "painted-colours"],
    palette: { slides: t, ...(series.length ? { series } : {}) },
    kit,
    ...(scheme ? { pptx: { scheme } } : {}),
  } satisfies SlideLookRecord);
  return {
    record,
    checks: { contrastFixes: fixes, fonts },
    logo,
    source: look.source,
    why: look.why,
  };
}

/**
 * 3.5.5: the template's own theme colour scheme, for the PowerPoint the deck downloads as (export-pptx.ts writes it into
 * the file's theme, document-agents/deck-theme.ts withLookScheme): every slot the theme names, as it names it. Null when
 * the template's theme names none of them.
 */
function pptxSchemeOf(
  look: Pick<TemplateLook, "scheme">,
  name: string
): NonNullable<SlideLookRecord["pptx"]>["scheme"] | null {
  const out: Record<string, string> = {};
  for (const k of PPTX_SCHEME_SLOTS) {
    const hex = hexOf(look.scheme[k]);
    if (hex) out[k] = hex.toUpperCase();
  }
  if (!Object.keys(out).length) return null;
  const clean = name
    .replace(/[<>&"]/g, "")
    .trim()
    .slice(0, 60);
  return { ...(clean ? { name: clean } : {}), ...out };
}

/* ── the look checks ─────────────────────────────────────────────── */

/** Text pairs held to AA (4.5:1), and the dark accent to 3:1. */
const PAIRS: [string, string, number][] = [
  ["title", "ground", AA],
  ["ink", "ground", AA],
  ["body", "ground", AA],
  ["muted", "ground", AA],
  ["faint", "ground", AA],
  ["accentInk", "ground", AA],
  ["ink", "tint", AA],
  ["darkTitle", "darkGround", AA],
  ["darkBody", "darkGround", AA],
  ["darkMuted", "darkGround", AA],
  ["darkAccent", "darkGround", AA_LARGE],
];

/**
 * A look record's problems (empty: it passes): the schema, contrast of every text pair it sets, its faces in the font
 * registry, and its kit CSS within the kit's rules (no url(), @import, expressions; bench/checks.ts kitCssProblem).
 */
export function lookCheckProblems(rec: unknown): string[] {
  const parsed = SlideLookSchema.safeParse(rec);
  if (!parsed.success)
    return [`not a look record: ${parsed.error.issues[0]?.message ?? "invalid"}`];
  const out: string[] = [];
  const t = parsed.data.palette.slides as Record<string, string | undefined>;
  for (const [fg, bg, min] of PAIRS) {
    if (!t[fg] || !t[bg]) continue;
    const c = contrast(t[fg]!, t[bg]!);
    if (c < min) out.push(`${fg} on ${bg} is ${c.toFixed(2)}:1, under ${min}:1`);
  }
  const registry = SLIDE_TEXT_FONTS as readonly string[];
  const kit = parsed.data.kit as Partial<SlideKitRecord> & { title_font?: string };
  for (const f of [kit.font, kit.title_font])
    if (f && !registry.includes(f)) out.push(`face ${f} is not in the font registry`);
  const cssProblem = kitCssProblem(kit.css ?? "") ?? kitTypeProblem(kit);
  if (cssProblem) out.push(cssProblem);
  return out;
}
