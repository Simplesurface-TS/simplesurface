/**
 * The house frame of a simpleslides page: code's, never the model's. One 1280 × 720 page in the bold Classic look (look
 * study, 15 Nov): a mono label row ("03  REGIONAL CONCENTRATION" … the deck's marker) over a hairline, the action title
 * set light with its key phrase heavy in the accent, the body the model composed, and a mono foot (the source line,
 * "03 / 11"). A page may stand on the dark ground. Geist and IBM Plex Mono are embedded (house-fonts.ts), so the fit
 * check measures what the viewer draws.
 *
 * The colours are the slide theme's `slides` tokens (packages/shared/skills/design/theme), as CSS custom properties, so
 * a theme change on the Bench reaches every new deck; the dark ground redefines the same properties, so every kit class
 * reads on either ground. The stylesheet is stored once with the deck; each page is the frame's HTML around the
 * model's sanitised body.
 *
 * The body's classes (`ss-card`, `ss-hero`, `ss-strip`, …) are the vocabulary the model composes with; how to compose a
 * page is Bench content (prompt:slides.WRITE), not this file.
 *
 * The body fills its box (pass 2, item 1): the exhibit (a row or grid at the body's top, or a card or tile there) grows
 * into the height the strip leaves, so its cards stretch to the strip and a hero card stands as tall as the body; a column
 * of cards shares its height. The model sizes no box (assemble.ts strips heights from painted boxes), so the kit does it.
 */
import { Parser } from "htmlparser2";
import {
  fontFaceRules,
  isMonoFont,
  isSerifFont,
  type SlideFrame,
  type SlideType,
} from "@simplesurface/shared";
import { measureIn, type DesignPalette } from "@simplesurface/shared/design";
import { FONT_EXTRA_FACES, FONT_FACES, FONT_ITALICS } from "./house-fonts.js";
import { slidesKit } from "./bench/catalogue.js";
import { CONTENTS_MAX, CONTENTS_MIN } from "./deck-contents.js";
import { lookLogoHtml } from "./bench/look-logo.js";
import { framesPages, lookKitNow, lookNow } from "./bench/looks.js";
import {
  COVER_GEOMETRY,
  COVER_PARTS,
  formedCss,
  isCoverVariant,
  type CoverDecor,
  coverTitleClass,
  type CoverPart,
  type CoverVariant,
} from "./cover-forms.js";

/**
 * A hyphenated title word stays on one line ("F- / gas", 17 Nov r2 deck B slide 6): the browser breaks after a hyphen,
 * fit.ts measures words between spaces; the span makes the two agree.
 */
const HYPHENATED =
  /(?<![\p{L}\p{N}-])([\p{L}\p{N}]+(?:[-\u2010][\p{L}\p{N}]+)+)(?![\p{L}\p{N}-])/gu;

/** Each hyphenated word of some HTML's text (never inside a tag) in a span that does not break ("F-gas", "lithium-ion"). */
export function keepWhole(html: string): string {
  return html
    .split(/(<[^>]*>)/)
    .map((part) =>
      part.startsWith("<") ? part : part.replace(HYPHENATED, '<span class="ss-nb">$1</span>')
    )
    .join("");
}

const PAGE_W = 1280;
const PAGE_H = 720;
/** The body's box, in CSS pixels, as the model is told it (the frame takes the rest). */
export const BODY_W = 1152;
export const BODY_H = 468;

/** The page's geometry above the body (px): top padding, the label row, the gaps around the title, the foot's band. */
const PAD_TOP = 36;
const LABEL_ROW = 27;
const GAP = 22;
const FOOT = 60;

/**
 * The foot (G1): a fixed height inside the band the page keeps under the body, so it never runs over the body. Its
 * source line holds at most FOOT_LINES lines (the cover's narrow column COVER_FOOT_LINES); assemble.ts footOf measures
 * the line at these widths and names fewer sources ("+N more") until it fits.
 */
const FOOT_H = 48;
export const FOOT_LINES = 2;
export const COVER_FOOT_LINES = 3;
/**
 * A references row's fixed height (.ss-ref, the Sources pages): its title line (20px) over its meta line (16px), 8px
 * above and below, and its hairline. Fixed, so the fit measures a page of them and a long list goes on over more pages
 * (assemble.ts sourcesPages) rather than drawing its type smaller.
 */
const REF_ROW = 54;
/** A compact references row (.ss-refs-c): the title line alone, 4px above and below, and its hairline. */
const REF_ROW_C = 29;
/** The foot's gap between the source line and the page mark (.ss-foot gap). */
const FOOT_GAP = 32;
/**
 * fix-1408-followup (S3): the source line's width in a foot `footW` px wide that also holds the page mark (the gap and
 * the widest mark, "40 / 40"). What footOf measures for and what the HTML-only PPTX draws its source box at
 * (export-pptx.ts addFoot), so the two agree.
 */
export const footSourceWidthIn = (footW: number): number => footW - FOOT_GAP - 52;
/** W2-A: the source line's width in a form's foot (the house frame's FOOT_SOURCE_W). */
export const footSourceWidthOf = (f?: PageForm): number => footSourceWidthIn(bodyWidthOf(f));
/** The source line's width on a page: the body's, less the gap and the widest page mark ("40 / 40", 11px mono). */
export const FOOT_SOURCE_W = footSourceWidthIn(BODY_W);
/** The cover's side column inside its padding (.ss-cover-side: 5/12 of the page, 48px a side). */
export const COVER_FOOT_W = Math.floor((PAGE_W * 5) / 12) - 96;

/**
 * The body's box height under a title `titleH` px tall: the frame gives the body what the title leaves, at most BODY_H
 * (two title lines leave exactly that; a third takes a line from the body).
 */
export function bodyBoxFor(titleH: number, form?: PageForm): number {
  // W2-A: a rail page's label row is in the rail, so its title stands at the column's top and the body has the rest
  // (at most the column's height); the band's head is its own.
  if (form?.frame === "rail")
    return Math.max(
      200,
      Math.min(RAIL.bodyH, Math.floor(PAGE_H - FOOT - (PAD_TOP + titleH + GAP)))
    );
  const head =
    form?.frame === "band"
      ? BAND.padTop +
        LABEL_ROW +
        BAND.navGap +
        BAND.navH +
        BAND.gap +
        titleH +
        BAND.padBottom +
        BAND.below
      : PAD_TOP + LABEL_ROW + GAP + titleH + GAP;
  return Math.max(200, Math.min(BODY_H, Math.floor(PAGE_H - FOOT - head)));
}

/**
 * W2-A: a page's form, as its deck's Style sets it for the page's type (formOf): how the frame lays the page out. A
 * page in a Style with no `forms` has none, and is framed exactly as before forms.
 */
export type PageForm = {
  /** The page's slide type; absent on a page planned before types (the Style's `all` form frames it). */
  type?: SlideType;
  frame: SlideFrame;
  /** A panel's side. */
  side: "left" | "right";
};

/**
 * The forms' geometry (px, on the 1280 x 720 page): one table the frame's CSS, the body's box (bodyBoxFor, fit), the
 * writer's box and the .pptx drawn from the HTML all read, so they never disagree. A Style's CSS colours the frame's
 * parts; it never moves them.
 *
 *   rail   a full-height rail at the left: the label row (the deck's marker over the page's label), the page's section
 *          (its numeral and name), the page's hero and takeaway line when the body starts with them, and the deck's
 *          sections at its foot; the title and the body take the column right of it.
 *   band   the label row, the sections on a line of their own under it, and the title on a full-width band across the
 *          top; the body under it.
 *   panel  a full-height panel at one side, holding the page's hero figure (and the sections at its top); the label
 *          row, the title and the body in the column beside it.
 */
export const RAIL = {
  w: 336,
  padTop: PAD_TOP,
  padLeft: 36,
  padRight: 32,
  /** The label row in the rail: the marker's line over the label's. */
  labelH: 2 * LABEL_ROW,
  gap: 14,
  /** The section's box under it: its numeral's line over its name, at most three lines. */
  markH: 40 + 3 * 24,
  /** The rail's inner width. */
  innerW: 336 - 36 - 32,
  /** The page's column right of the rail: its left edge and right margin, its width, and the most its body has. */
  bodyX: 392,
  padRight2: 48,
  bodyW: PAGE_W - 392 - 48,
  bodyH: PAGE_H - FOOT - PAD_TOP,
  /** One section's line in the rail's list, and the most sections it shows. */
  navItem: 28,
  navMax: 6,
  /** A hero's value lifted into the rail: set at this size (the kit's display size is for the full body), so it keeps
   * its value and unit on one line in the rail's width. */
  heroSize: 64,
} as const;
/** The box the rail holds the page's hero and takeaway in: under the section, over the sections' list at its longest. */
export const RAIL_LIFT = (() => {
  const y = RAIL.padTop + RAIL.labelH + RAIL.gap + RAIL.markH + RAIL.gap;
  const navTop = PAGE_H - RAIL.padTop - RAIL.navMax * RAIL.navItem;
  return { x: RAIL.padLeft, y, w: RAIL.innerW, h: navTop - RAIL.gap - y };
})();
/**
 * The band: its padding above the label row; the sections' line under the label row (its gap and height, kept when the
 * deck lists no sections, so the band's height never depends on them); the gap over the title; the padding under it;
 * the gap from the band to the body.
 */
export const BAND = {
  padTop: 28,
  navGap: 8,
  navH: 20,
  gap: 14,
  padBottom: 24,
  below: 24,
} as const;
export const PANEL = {
  w: 400,
  padY: 48,
  padX: 40,
  /** The column beside the panel: its left edge when the panel is on the left, and its width. */
  mainX: 400 + 64,
  mainW: PAGE_W - 400 - 64 - 64,
  /** The room the sections' list has at the panel's top (three lines at most), its gap included. */
  navRoom: 80,
  /** The hero's box: under the sections' list, to the panel's bottom padding. */
  heroW: 400 - 2 * 40,
  heroY: 48 + 80,
  heroH: PAGE_H - 48 - 80 - 48,
} as const;
/** The body's width in a form (the house frame's BODY_W). */
export const bodyWidthOf = (f?: PageForm): number =>
  f?.frame === "rail" ? RAIL.bodyW : f?.frame === "panel" ? PANEL.mainW : BODY_W;
/** The title's width in a form: the body's (the title stands over the body in every form). */
export const titleWidthOf = bodyWidthOf;

/**
 * W2-A: what a form stands in its frame from the head of the body, where the writer put it: the panel the page's hero
 * (`.ss-hero`); the rail its hero and its takeaway line (`p.ss-takeaway`), one of each in either order. The words stay
 * in the body (frame.ts wraps them, .ss-lift), so the editor and the word runs read them where the model wrote them.
 */
export function liftKind(
  f: PageForm | undefined,
  name: string,
  cls: string
): "hero" | "takeaway" | null {
  if (f?.frame !== "panel" && f?.frame !== "rail") return null;
  const c = cls.split(/\s+/);
  if (c.includes("ss-hero")) return "hero";
  return f.frame === "rail" && name === "p" && c.includes("ss-takeaway") ? "takeaway" : null;
}
/** The box a form's lifted parts stand in (liftKind), or null for a form that lifts nothing. */
export const liftBoxOf = (f?: PageForm): { w: number; h: number } | null =>
  f?.frame === "panel"
    ? { w: PANEL.heroW, h: PANEL.heroH }
    : f?.frame === "rail"
      ? { w: RAIL_LIFT.w, h: RAIL_LIFT.h }
      : null;

/**
 * W2-A: the body's box as the writer is told it in a form: its width, and its height under a two-line title in the
 * kit's size (the house frame's BODY_W x BODY_H is the same reckoning).
 */
export function writerBoxOf(f: PageForm, kit: Kit = slidesKit()): { w: number; h: number } {
  return { w: bodyWidthOf(f), h: bodyBoxFor(Math.ceil(2 * 1.12 * kit.title.size), f) };
}

/** The classes a formed page's section carries: its form, its type, a panel's side. */
export const formClasses = (f: PageForm): string[] => [
  `ss-form-${f.frame}`,
  ...(f.type ? [`ss-type-${f.type}`] : []),
  ...(f.frame === "panel" ? [`ss-side-${f.side}`] : []),
];

/**
 * The page's form in the run's Style, for a page of this type: the type's own entry over the Style's `all` entry. None
 * when the Style sets no `forms` (Classic, Editorial and every look before W2-A) or for the cover (coverPage's).
 */
export function formOf(type: SlideType | undefined): PageForm | undefined {
  const forms = lookNow()?.rec.forms;
  if (!forms || !pageForms() || type === "cover") return undefined;
  const own = (type && forms[type]) || {};
  const all = forms.all ?? {};
  if (!type && !forms.all) return undefined;
  return {
    ...(type ? { type } : {}),
    frame: own.frame ?? all.frame ?? "default",
    side: own.side ?? all.side ?? "left",
  };
}

/**
 * W2-A: whether the run's Style frames a page other than the house frame: an entry, the cover's (W2-C's variant) apart,
 * that sets a rail, a band or a panel. A Style whose forms are the cover's alone, or every page's the default (a writer's
 * example, say), draws its pages exactly as a Style with none.
 */
export function pageForms(): boolean {
  return framesPages(lookNow()?.rec);
}

/**
 * W2-A: the form a panel or rail page is drawn in when its frame would stand empty (assemble.ts assemblePage): the
 * house frame, or the band when the Style's `all` entry is a band.
 */
export function fallbackFormOf(f: PageForm): PageForm {
  return { ...f, frame: lookNow()?.rec.forms?.all?.frame === "band" ? "band" : "default" };
}

/** A label row's words' width (px) as the row sets them: the kit's mono face, size, tracking and capitals. */
export function labelRowWidth(text: string, kit: Kit = slidesKit()): number {
  const shown = capsOf(text, kit);
  const size = kit.label_row.size;
  return measureIn(kit.mono, shown, size, 500) + shown.length * kit.label_row.tracking * size;
}

/**
 * W2-A: label-row words cut to `room` px: whole words and "…" where the first word fits, else the first word cut and
 * "…"; never cut without the "…". The rail's narrow label row cuts the deck's marker so.
 */
export function cutToWidth(text: string, room: number, kit: Kit = slidesKit()): string {
  if (labelRowWidth(text, kit) <= room) return text;
  const words = text.split(/\s+/);
  for (let k = words.length - 1; k > 0; k--) {
    const cut = `${words
      .slice(0, k)
      .join(" ")
      .replace(/[\s,;:.—–-]+$/, "")}…`;
    if (labelRowWidth(cut, kit) <= room) return cut;
  }
  let word = words[0]!;
  while (word.length > 1 && labelRowWidth(`${word}…`, kit) > room) word = word.slice(0, -1);
  return `${word}…`;
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A theme colour as CSS: "#RRGGBB" only, else the fallback (a published theme never breaks the frame). */
const hexOr = (c: string | undefined, fallback: string) =>
  c && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback;

/** The house text face before G2 (the kit's default), then Arial's metric twins. */
export const HOUSE_FONT = "Geist";

/**
 * The face code-drawn parts measure and draw in (the charts' words, the cover's hero figure, the foot's fallback): the
 * run's look's text face when the look sets one, else the house face, as before the looks engine (classic sets none).
 */
export const houseFace = (): string => lookKitNow()?.font ?? HOUSE_FONT;

/** The id of the run's look (looks.ts withLook), or classic outside a run: what a palette is asked for by. */
export const lookIdNow = (): string => lookNow()?.id ?? "classic";

/** The slide kit as frame and fit read it (slides:kit over today's values; G2). */
export type Kit = ReturnType<typeof slidesKit>;

/** A text face's stack: the face, then Arial's metric twins; a serif face falls back to Georgia and Times New Roman. */
const stackOf = (font: string) =>
  isSerifFont(font)
    ? `"${font}", Georgia, "Times New Roman", serif`
    : `"${font}", Arial, "Liberation Sans", Arimo, Helvetica, sans-serif`;
/** The text face's stack. */
const sansOf = (k: Kit) => stackOf(k.font);
/**
 * The titles' own face, when the kit names one that is not its text face; null: the titles are in the text face and the
 * stylesheet is as it was before the slot (no `--ss-font-title`, no title font-family).
 */
export const titleFaceOf = (k: Kit): string | null =>
  k.title_font && k.title_font !== k.font ? k.title_font : null;
/** The mono slot's stack: a monospace face's, or (W3-B) a text face's own when the kit sets its labels in one. */
const monoOf = (k: Kit) =>
  isMonoFont(k.mono) ? `"${k.mono}", "Courier New", monospace` : stackOf(k.mono);

/** The page's font stack (charts draw their text in it too). */
export function fontStack(_p?: DesignPalette, kit: Kit = slidesKit()): string {
  return sansOf(kit);
}

/** The titles' face's stack: the kit's title face, else its text face. */
export const titleStack = (kit: Kit = slidesKit()): string => stackOf(titleFaceOf(kit) ?? kit.font);

/** A short label as the kit sets it: in capitals only when the kit asks for them (G2: sentence case by default). */
export const capsOf = (text: string, kit: Kit = slidesKit()): string =>
  kit.caps === "upper" ? text.toUpperCase() : text;

/** The bold Classic tokens, light and dark: the theme's `slides` block over these defaults (look study §3). */
export function tokensOf(p: DesignPalette) {
  const t = p.slides ?? {};
  const c = (k: string, d: string) => hexOr(t[k], d);
  return {
    ground: c("ground", "#FFFFFF"),
    panel: c("panel", "#F2F5F9"),
    tint: c("tint", "#E6F4F2"),
    title: c("title", hexOr(p.titleInk, "#14264A")),
    ink: c("ink", "#0F1B33"),
    body: c("body", "#2B3547"),
    muted: c("muted", "#5B6576"),
    faint: c("faint", "#6E7787"),
    accent: c("accent", hexOr(p.accent, "#1F9A90")),
    accentInk: c("accentInk", "#11766D"),
    highlight: c("highlight", "#F5B83D"),
    // step B: the one "bad" meaning colour (a status chip's constraint or high risk), beside accent and highlight.
    bad: c("bad", "#C8423B"),
    rule: c("rule", "#D5DAE2"),
    grid: c("grid", "#E8EBF0"),
    seriesLead: c("seriesLead", "#1F9A90"),
    seriesContext: c("seriesContext", "#B7BFCA"),
    seriesTrack: c("seriesTrack", "#E8EBF0"),
    series2: c("series2", "#2A5B9A"),
    series3: c("series3", "#E3A53F"),
    darkGround: c("darkGround", "#0B1730"),
    darkGroundTo: c("darkGroundTo", hexOr(p.band, "#14264A")),
    darkPanel: c("darkPanel", "#1A2D52"),
    darkTitle: c("darkTitle", "#FFFFFF"),
    darkBody: c("darkBody", "#C8D2E2"),
    darkMuted: c("darkMuted", "#93A3BF"),
    darkFaint: c("darkFaint", "#8E9CB8"),
    darkAccent: c("darkAccent", "#3FC7B9"),
    darkRule: c("darkRule", "#2C4068"),
    darkSeriesLead: c("darkSeriesLead", "#3FC7B9"),
    darkSeriesContext: c("darkSeriesContext", "#4A5F86"),
    darkSeriesTrack: c("darkSeriesTrack", "#1A2D52"),
  };
}

/** The properties that turn any box dark: every kit class reads its colours through them. */
const DARK_VARS =
  "--title:var(--d-title);--ink:var(--d-title);--body:var(--d-body);--muted:var(--d-muted);--faint:var(--d-faint);" +
  "--accent:var(--d-accent);--accent-ink:var(--d-accent);--panel:var(--d-panel);--tint:var(--d-panel);" +
  "--rule:var(--d-rule);--grid:var(--d-rule);--grey:var(--d-context);--track:var(--d-track);--lead:var(--d-lead);color:var(--body)";

/**
 * The kit's type, declared as CSS custom properties on :root so code can check a written slide against it (one family
 * set and one size scale per deck): `--ss-font-*` are the faces the kit names (its text face, its mono face, and its
 * title face when that is another: `--ss-font-title`, which the title classes set in), and
 * `--ss-size-xs … -xxl` the published kit's own six size steps (12, 14, 16, 20, 36, 56 px), and no other names. Code
 * keeps no table of the house classes' sizes: what a class rule sets is the kit's by being in its stylesheet (typeOf).
 */
const SIZE_STEPS: Record<string, number> = { xs: 12, s: 14, m: 16, l: 20, xl: 36, xxl: 56 };
const typeVars = (kit: Kit): string =>
  `--ss-font-text:${sansOf(kit)};--ss-font-mono:${monoOf(kit)};` +
  (titleFaceOf(kit) ? `--ss-font-title:${titleStack(kit)};` : "") +
  Object.entries(SIZE_STEPS)
    .map(([k, v]) => `--ss-size-${k}:${v}px`)
    .join(";");

/** The type a deck's stylesheet allows: its families (each stack's first face) and its sizes (px). */
export type KitType = { families: string[]; sizes: number[] };

/**
 * A small most-recently-used cache (looks engine): a hit moves to the front, and past `max` the least recently used
 * goes, so the stylesheets of many looks in use at once (a hundred looks on the Bench) do not empty it for each other.
 */
export class Lru<V> {
  private readonly m = new Map<string, V>();
  constructor(private readonly max: number) {}
  get(key: string): V | undefined {
    const v = this.m.get(key);
    if (v !== undefined) {
      this.m.delete(key);
      this.m.set(key, v);
    }
    return v;
  }
  set(key: string, v: V): void {
    this.m.delete(key);
    this.m.set(key, v);
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value!);
  }
}

/**
 * A house stylesheet's cache key: the keys of the faces it embeds (family, style and weight; a kit's `weights` change
 * only these), then its rules without the faces before them (tens of kilobytes of base64), so a cache of many looks
 * keeps only each look's rules. A stylesheet of any other shape is its own key.
 */
export function cssKey(css: string): string {
  const at = css.lastIndexOf("@font-face{");
  if (at < 0) return css;
  const end = css.indexOf("}", at);
  const rest = css.slice(end + 1);
  if (!rest.startsWith("\n:root{") || rest.includes("@font-face")) return css;
  const faces = fontFaceRules(css.slice(0, end + 1));
  if (faces.some((f) => f.key === null)) return css;
  return `faces|${faces.map((f) => f.key).join(",")}|${rest}`;
}

const kitTypes = new Lru<KitType>(128);
/**
 * A stylesheet's type: its families, read from its `--ss-font-*` properties, and its sizes: the px of every
 * `--ss-size-*` it declares (the last of a name holds), and every px size its own class rules set (the house classes,
 * and the Bench kit's CSS).
 */
export function typeOf(css: string): KitType {
  const key = cssKey(css);
  let out = kitTypes.get(key);
  if (out) return out;
  // The embedded faces are megabytes of base64: only the rules after them declare anything.
  const rules = css.replace(/@font-face\{[^}]*\}/g, "");
  const fonts = new Map<string, string>();
  const tokens = new Map<string, number>();
  for (const m of rules.matchAll(/--ss-font-([a-z0-9-]+)\s*:\s*([^;}]+)/g)) {
    const first = m[2]!
      .split(",")[0]!
      .trim()
      .replace(/^["']|["']$/g, "");
    if (first) fonts.set(m[1]!, first);
  }
  // A token restated holds its last value.
  for (const m of rules.matchAll(/--ss-size-([a-z0-9-]+)\s*:\s*(\d*\.?\d+)px/g))
    tokens.set(m[1]!, Number(m[2]));
  const sizes = new Set(tokens.values());
  for (const m of rules
    .replace(/:root\s*\{[^}]*\}/g, "")
    .matchAll(/font-size\s*:\s*(\d*\.?\d+)px/g))
    sizes.add(Number(m[1]));
  out = { families: [...new Set(fonts.values())], sizes: [...sizes].sort((a, z) => a - z) };
  kitTypes.set(key, out);
  return out;
}

/**
 * W3-B: the house figure line (a kit's own CSS restyles it), and the box that holds a figure standing in a row or a grid
 * with its line above it (assemble.ts labelFigures; review of #1395, N2).
 */
const FIGURE_LINE_CSS = [
  ".ss-figlabel{margin:0 0 8px;font-family:var(--ss-font-mono);font-size:12px;line-height:16px;letter-spacing:.06em;color:var(--accent-ink)}",
  ".ss-ground-dark .ss-figlabel,.ss-dark .ss-figlabel{color:var(--d-accent)}",
  ".ss-figbox{display:flex;flex-direction:column;min-width:0}",
  ".ss-figbox-table{width:100%}",
].join("\n");

/**
 * W3-A: the label row's double rule (kit.label_rule "double", Ledger's masthead): a real element under the row, placed
 * over the row's own hairline (which it hides), so it moves nothing: the title, the body's box and fit are as before.
 * Two hairlines in the title's ink; the PPTX draws them as two lines (the renderer reports the element's two edges; the
 * HTML-only path reads .ss-mast).
 */
export const MAST_RULE = { top: PAD_TOP + LABEL_ROW - 3, h: 5 } as const;
const MAST_CSS = [
  `.ss-mast{position:absolute;left:64px;right:64px;top:${MAST_RULE.top}px;height:${MAST_RULE.h}px;border-top:1px solid var(--title);border-bottom:1px solid var(--title)}`,
  ".ss-ground-dark .ss-mast{border-color:var(--d-title)}",
  ".ss-head:has(>.ss-mast)>.ss-labelrow{border-bottom-color:transparent}",
].join("\n");

/**
 * The frame's stylesheet, from the theme and the slide kit (slides:kit, G2): the embedded faces the kit names, then the
 * bold Classic kit in the kit's faces, sizes and capitals, then the kit's own CSS.
 */
export function houseCss(p: DesignPalette, kit: Kit = slidesKit()): string {
  // W2-A: a Style with page forms adds its frames' rules; any other deck's stylesheet is as it was.
  const base = baseCss(p, kit, !!lookNow()?.rec.forms);
  const css = pageForms() ? `${base}\n${formsCss(kit)}` : base;
  const cased =
    kit.caps === "upper" ? css : css.replace(/text-transform:uppercase/g, "text-transform:none");
  return kit.css.trim() ? `${cased}\n${kit.css.trim()}` : cased;
}

const rulesOf = (faces: string | undefined) => (faces ?? "").split("\n").filter(Boolean);
const weightOfRule = (r: string) => Number(/font-weight:(\d+)/.exec(r)?.[1] ?? 400);

/**
 * A family's upright rule nearest `weight` (a tie: the heavier), of its house rules and its extra ones (a heavy title's
 * 900). A title face of its own embeds only this rule and the one nearest 600, so the browser draws the title in it. In
 * the text face it only says whether the title needs an extra rule: the browser picks from every weight the face embeds,
 * as CSS matches weights (a 500 title with no 500 rule is drawn at 400; measureIn does the same).
 */
function faceRuleNear(family: string, weight: number): string | null {
  const rules = [...rulesOf(FONT_FACES[family]), ...rulesOf(FONT_EXTRA_FACES[family])];
  return (
    rules.sort(
      (a, z) =>
        Math.abs(weightOfRule(a) - weight) - Math.abs(weightOfRule(z) - weight) ||
        weightOfRule(z) - weightOfRule(a)
    )[0] ?? null
  );
}

/** A family's extra rule at exactly `weight`, if it ships one. */
const extraRuleAt = (family: string, weight: number): string | null =>
  rulesOf(FONT_EXTRA_FACES[family]).find((r) => weightOfRule(r) === weight) ?? null;

/**
 * The @font-face rules a deck embeds: only the faces its kit uses, never the registry. The text face at every weight it
 * has and the mono face (as before the registry); a title face of its own at the title's weight and the emphasis's 600
 * only; and the real italic 400 of the text and title faces only when the kit's CSS sets italic (else none is embedded,
 * as before). A weight only an extra rule has (font-registry.mjs `extra`) is embedded when the kit asks for it: the
 * title's weight (in the text face, when the titles are), and each of the kit's `weights` in each of its faces that
 * ships it. The classic kit (Geist, IBM Plex Mono, no title face, no CSS) embeds exactly what it always has.
 */
export function kitFaces(kit: Kit): string {
  const title = titleFaceOf(kit);
  const rules = [...new Set([kit.font, kit.mono])].map((f) => FONT_FACES[f] ?? "");
  if (title)
    rules.push(
      [...new Set([kit.title.weight, 600].map((w) => faceRuleNear(title, w)))]
        .filter(Boolean)
        .join("\n")
    );
  const extras = new Set<string>();
  const near = faceRuleNear(kit.font, kit.title.weight);
  if (!title && near && !rulesOf(FONT_FACES[kit.font]).includes(near)) extras.add(near);
  for (const w of kit.weights ?? [])
    for (const f of [kit.font, title ?? kit.font, kit.mono]) {
      const r = extraRuleAt(f, w);
      if (r && !rules.some((x) => x.includes(r))) extras.add(r);
    }
  rules.push(...extras);
  if (/font-style\s*:\s*italic/i.test(kit.css))
    for (const f of new Set([kit.font, title ?? kit.font])) rules.push(FONT_ITALICS[f] ?? "");
  return rules.filter(Boolean).join("\n");
}

/**
 * The deck's CSS. A display figure's source number (`.ss-cite` in a hero or tile value), when no element follows the
 * figure, takes no width: the mark never wraps the figure or widens its box, and a deck with no marks draws as before.
 */
function baseCss(p: DesignPalette, kit: Kit, formed: boolean): string {
  const v = tokensOf(p);
  const SANS = sansOf(kit);
  const MONO = monoOf(kit);
  const faces = kitFaces(kit);
  const label = kit.label_row;
  const foot = kit.footer.size;
  return `${faces}
${`
:root{--ground:${v.ground};--panel:${v.panel};--tint:${v.tint};--title:${v.title};--ink:${v.ink};--body:${v.body};--muted:${v.muted};--faint:${v.faint};--accent:${v.accent};--accent-ink:${v.accentInk};--highlight:${v.highlight};--bad:${v.bad};--rule:${v.rule};--grid:${v.grid};--grey:${v.seriesContext};--track:${v.seriesTrack};--lead:${v.seriesLead};--series2:${v.series2};--series3:${v.series3};--band:${v.darkGroundTo};--d-ground:${v.darkGround};--d-ground-to:${v.darkGroundTo};--d-panel:${v.darkPanel};--d-title:${v.darkTitle};--d-body:${v.darkBody};--d-muted:${v.darkMuted};--d-faint:${v.darkFaint};--d-accent:${v.darkAccent};--d-rule:${v.darkRule};--d-lead:${v.darkSeriesLead};--d-context:${v.darkSeriesContext};--d-track:${v.darkSeriesTrack};--paper:var(--ground);--eyebrow:var(--accent-ink);--band-ink:var(--d-title);${typeVars(kit)}}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--ground)}
body{width:${PAGE_W}px;height:${PAGE_H}px;overflow:hidden;font-family:${SANS};font-weight:400;color:var(--body);font-size:16px;line-height:1.45;font-kerning:none;-webkit-font-smoothing:antialiased}
.ss-slide{position:relative;width:${PAGE_W}px;height:${PAGE_H}px;overflow:hidden;padding:${PAD_TOP}px 64px ${FOOT}px;display:flex;flex-direction:column;background:var(--ground)}
.ss-ground-dark{${DARK_VARS};background:linear-gradient(160deg,var(--d-ground),var(--d-ground-to))}
.ss-head{flex:0 0 auto}
.ss-labelrow{display:flex;justify-content:space-between;align-items:center;gap:24px;height:${LABEL_ROW}px;border-bottom:1px solid var(--grid);font-family:${MONO};font-weight:500;font-size:${label.size}px;line-height:1.4;letter-spacing:${label.tracking}em;text-transform:uppercase;white-space:nowrap;overflow:hidden}
.ss-lab{color:var(--accent-ink);min-width:0;overflow:hidden;text-overflow:ellipsis}
.ss-n{color:var(--faint);margin-right:1.2em}
.ss-marker{color:var(--faint);flex:0 0 auto}
.ss-title{margin:${GAP}px 0 0;${titleFaceOf(kit) ? "font-family:var(--ss-font-title);" : ""}font-size:${kit.title.size}px;line-height:1.12;font-weight:${kit.title.weight};letter-spacing:-.022em;color:var(--title);max-width:${BODY_W}px;text-wrap:balance}
.ss-title em{font-style:normal;font-weight:600;color:var(--accent)}
.ss-body{position:relative;contain:paint;margin-top:${GAP}px;flex:1 1 auto;min-height:0;width:${BODY_W}px;max-height:${BODY_H}px;overflow:hidden;display:flex;flex-direction:column;gap:16px}
.ss-foot{position:absolute;left:64px;right:64px;bottom:0;height:${FOOT_H}px;overflow:hidden;display:flex;justify-content:space-between;align-items:center;gap:${FOOT_GAP}px;border-top:1px solid var(--grid);padding:6px 0;font-family:${MONO};font-weight:500;font-size:${foot}px;line-height:1.35;letter-spacing:.02em;color:var(--faint)}
.ss-source{flex:1 1 auto;min-width:0;max-height:${Math.ceil(FOOT_LINES * foot * 1.35)}px;overflow:hidden}
.ss-page{flex:0 0 auto;white-space:nowrap}
.ss-fit{display:flex;flex-direction:column;gap:16px;flex:none;transform-origin:0 0}
.ss-body p,.ss-body blockquote,.ss-body figure,.ss-body figcaption{margin:0}
:where(.ss-body) h2,:where(.ss-body) h3,:where(.ss-body) h4{margin:0;color:var(--title);font-size:20px;line-height:1.25;font-weight:600}
.ss-body b,.ss-body strong{font-weight:600;color:var(--ink)}
.ss-body ul,.ss-body ol{margin:0;padding-left:22px}
.ss-body li+li{margin-top:6px}
.ss-row{display:flex;gap:24px;min-height:0}
.ss-col{display:flex;flex-direction:column;gap:14px;min-width:0}
.ss-grow{flex:1 1 0;min-width:0}
.ss-grid-2,.ss-grid-3,.ss-grid-4{display:grid;gap:18px}
.ss-grid-2{grid-template-columns:repeat(2,minmax(0,1fr))}
.ss-grid-3{grid-template-columns:repeat(3,minmax(0,1fr))}
.ss-grid-4{grid-template-columns:repeat(4,minmax(0,1fr))}
.ss-mono{font-family:${MONO};font-weight:500;letter-spacing:.02em}
.ss-kicker{margin:0;font-family:${MONO};font-weight:500;font-size:12px;line-height:1.4;letter-spacing:.16em;text-transform:uppercase;color:var(--accent-ink)}
.ss-card{background:var(--panel);border-top:3px solid var(--rule);padding:20px 22px;display:flex;flex-direction:column;gap:8px}
.ss-card.ss-accent{border-top-color:var(--accent)}
.ss-panel{border-left:3px solid var(--title);padding:6px 0 6px 18px;display:flex;flex-direction:column;gap:8px}
.ss-tint{background:var(--tint)}
.ss-dark{${DARK_VARS};background:var(--band)}
.ss-ground-dark .ss-dark{background:var(--d-panel)}
.ss-card.ss-dark{border-top-color:var(--accent)}
.ss-tile{background:var(--panel);border-top:3px solid var(--grey);padding:18px 20px;display:flex;flex-direction:column;justify-content:center;gap:6px}
.ss-tile.ss-accent{border-top-color:var(--accent)}
.ss-tile-value{font-size:52px;line-height:1;font-weight:600;letter-spacing:-.03em;color:var(--title)}
.ss-tile-label{font-size:14px;line-height:1.35;color:var(--muted)}
.ss-hero{display:flex;flex-direction:column;justify-content:center;gap:12px}
.ss-hero-value{font-size:104px;line-height:.92;font-weight:600;letter-spacing:-.045em;color:var(--title)}
.ss-hero-value .fig{white-space:nowrap}
.ss-hero-value .fig:last-child>.ss-cite,.ss-tile-value .fig:last-child>.ss-cite{display:inline-block;width:0}
.ss-nb{white-space:nowrap}
.ss-hero-value .ss-unit{display:inline-block}
.ss-hero-label{font-size:16px;line-height:1.4;color:var(--body)}
.ss-hero-value .fig,.ss-tile-value .fig{color:inherit;font-weight:inherit}
.ss-unit{font-weight:400;margin-left:.12em;letter-spacing:0}
.ss-hero-value .ss-unit,.ss-hero-value .fig-u{font-size:.34em;color:var(--accent);font-weight:400;letter-spacing:0}
.ss-tile-value .ss-unit,.ss-tile-value .fig-u{font-size:.4em;color:var(--accent-ink);font-weight:400;letter-spacing:0}
.ss-lede{font-size:22px;line-height:1.38;color:var(--ink)}
.ss-follow{color:var(--muted)}
.ss-lede .ss-follow,.ss-lede b+.ss-follow{font-weight:400}
.ss-note{font-size:13px;line-height:1.4;color:var(--muted)}
.ss-muted{color:var(--muted)}
.ss-key,.ss-accent-text{color:var(--accent-ink);font-weight:600}
.ss-strip{margin-top:auto;border-top:1px solid var(--grid);padding-top:14px;display:flex;flex-direction:column;gap:6px}
.ss-body>.ss-row,.ss-body>.ss-grid-2,.ss-body>.ss-grid-3,.ss-body>.ss-grid-4,.ss-body>.ss-card,.ss-body>.ss-tile{flex:1 0 auto}
.ss-col>.ss-card,.ss-col>.ss-tile{flex:1 0 auto}
.ss-points{list-style:none;margin:0;padding:0;counter-reset:pt;display:flex;flex-direction:column;gap:14px}
.ss-points>li{counter-increment:pt;position:relative;padding-left:48px;margin:0}
.ss-points>li::before{content:counter(pt,decimal-leading-zero);position:absolute;left:0;top:3px;font-family:${MONO};font-weight:500;font-size:13px;letter-spacing:.06em;color:var(--accent-ink)}
.ss-points.ss-points-lg>li{padding-left:72px}
.ss-points.ss-points-lg>li::before{top:-2px;font-family:${SANS};font-size:34px;line-height:1;font-weight:600;letter-spacing:-.03em;color:var(--accent)}
.ss-chip{display:inline-block;padding:3px 8px;border:1px solid var(--title);border-radius:3px;font-family:${MONO};font-weight:500;font-size:11px;line-height:1.3;letter-spacing:.1em;text-transform:uppercase;color:var(--title)}
.ss-chip.ss-good{background:var(--accent);border-color:var(--accent);color:var(--ground)}
.ss-chip.ss-watch{background:var(--highlight);border-color:var(--highlight);color:var(--ink)}
.ss-chip.ss-bad{background:var(--bad);border-color:var(--bad);color:var(--d-title)}
.ss-rule{height:1px;background:var(--grid);border:0;margin:0}
.ss-sources{margin:0;padding-left:28px;font-size:14px;line-height:1.4;color:var(--body)}
.ss-body .ss-refs{list-style:none;margin:0;padding:0;padding-left:0;min-width:0}
.ss-refs>.ss-ref{margin:0;margin-top:0;display:flex;gap:16px;align-items:flex-start;height:${REF_ROW}px;padding:8px 0;border-bottom:1px solid var(--grid);overflow:hidden}
.ss-body .ss-refs-c{list-style:none;margin:0;padding:0;padding-left:0;min-width:0}
.ss-refs-c>.ss-ref{margin:0;margin-top:0;display:flex;gap:16px;align-items:flex-start;height:${REF_ROW_C}px;padding:4px 0;border-bottom:1px solid var(--grid);overflow:hidden}
.ss-ref-n{flex:0 0 auto;width:28px;font-family:${MONO};font-weight:500;font-size:13px;line-height:20px;letter-spacing:.06em;color:var(--accent-ink)}
.ss-ref-main{flex:1 1 0;min-width:0}
.ss-ref-title{font-size:15px;line-height:20px;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ss-ref-meta{font-family:${MONO};font-weight:500;font-size:11px;line-height:16px;letter-spacing:.02em;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ss-ref-link{color:var(--accent-ink);text-decoration:none}
.ss-refs-2{column-gap:48px}
.ss-table{width:100%;border-collapse:collapse;font-size:15px}
.ss-table th{text-align:left;font-family:${MONO};font-weight:500;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);border-bottom:1px solid var(--title);padding:6px 10px}
.ss-table td{border-bottom:1px solid var(--grid);padding:8px 10px;vertical-align:top;color:var(--body)}
.ss-table td.ss-num,.ss-table th.ss-num{text-align:right}
.ss-table tr.ss-focus td{background:var(--tint);font-weight:600;color:var(--ink)}
.ss-chart{position:relative;min-height:0}
.ss-chart svg{display:block;width:100%;height:100%}
.ss-picture{margin:0;position:relative;overflow:hidden;background:var(--tint);border-radius:2px;min-height:0}
.ss-picture-img{display:block;width:100%;height:100%;object-fit:cover}
.ss-picture-logo{background:transparent}
.ss-picture-logo .ss-picture-img{object-fit:contain;object-position:left center}
.ss-caption{font-size:13px;line-height:1.4;color:var(--muted);margin:0}
.ss-cover-main.ss-pictured>.ss-picture-cover{position:absolute;inset:0;height:auto;border-radius:0;z-index:0}
.ss-cover-main.ss-pictured::after{content:"";position:absolute;inset:0;background:linear-gradient(160deg,var(--d-ground),var(--d-ground-to));opacity:.8;z-index:1}
.ss-cover-main.ss-pictured>:not(.ss-picture){position:relative;z-index:2}
.fig{font-weight:600;color:var(--title)}
.ss-cite{font-family:${MONO};font-weight:500;font-size:11px;line-height:0;letter-spacing:0;vertical-align:super;margin-left:1px;color:var(--accent-ink)}
.ss-cover{display:grid;grid-template-columns:7fr 5fr;padding:0}
.ss-cover-main{${DARK_VARS};background:linear-gradient(160deg,var(--d-ground),var(--d-ground-to));padding:64px 56px 48px 64px;display:flex;flex-direction:column;justify-content:center;gap:22px;position:relative}
.ss-cover-main .ss-title{margin:0;font-size:60px;line-height:1.04;color:var(--d-title)}
.ss-cover-main .ss-title.ss-long{font-size:44px;line-height:1.08}
.ss-cover-main .ss-title em{color:var(--d-accent)}
.ss-cover-main .ss-kicker{color:var(--d-accent)}
.ss-sub{font-size:20px;line-height:1.4;color:var(--body);max-width:620px}
.ss-sub .fig{color:var(--d-title)}
.ss-date{position:absolute;left:64px;bottom:40px;font-family:${MONO};font-weight:500;font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--faint)}
.ss-cover-side{background:var(--ground);padding:64px 48px 28px;display:flex;flex-direction:column;gap:28px;position:relative}
.ss-cover-side .ss-hero-value{font-size:88px}
.ss-cover-side .ss-hero-value.ss-s64{font-size:64px}
.ss-cover-side .ss-hero-value.ss-s48{font-size:48px}
.ss-meta{margin:auto 0 0;display:grid;grid-template-columns:auto 1fr;gap:12px 20px;border-top:1px solid var(--grid);padding-top:20px}
.ss-meta dt{font-family:${MONO};font-weight:500;font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--faint);padding-top:3px}
.ss-meta dd{margin:0;font-size:15px;line-height:1.4;color:var(--ink)}
.ss-cover-side .ss-foot{position:static;margin-top:-12px;padding:10px 0 0;height:auto;flex:none}
.ss-cover-side .ss-source{max-height:${Math.ceil(COVER_FOOT_LINES * foot * 1.35)}px}
.ss-cover-side>.ss-meta:first-child{margin:auto 0}
${formed ? formedCss({ dark: DARK_VARS, mono: MONO, foot }) : ""}
${kit.figure_labels ? FIGURE_LINE_CSS : ""}
${kit.label_rule === "double" ? MAST_CSS : ""}
`.trim()}`;
}

/**
 * W2-A: the forms' rules (FORM_GEOMETRY above), in a Style that sets forms. Each frame part stands on the dark band
 * colour by default, so its words read as on a dark page; the Style's CSS recolours it. The rail and the panel are
 * absolutely placed in the page, and the body's own box (position, paint containment) gives way on a panel page so the
 * hero's wrapper (.ss-lift) can stand in the panel while its words stay in the body.
 */
function formsCss(kit: Kit): string {
  return `
.ss-form-rail{padding:${RAIL.padTop}px ${RAIL.padRight2}px ${FOOT}px ${RAIL.bodyX}px}
.ss-rail{${DARK_VARS};position:absolute;left:0;top:0;bottom:0;width:${RAIL.w}px;padding:${RAIL.padTop}px ${RAIL.padRight}px ${RAIL.padTop}px ${RAIL.padLeft}px;display:flex;flex-direction:column;background:var(--band)}
.ss-rail .ss-labelrow{flex:none;flex-direction:column-reverse;align-items:flex-start;justify-content:flex-end;gap:0;height:${RAIL.labelH}px;border-bottom:0}
.ss-rail .ss-labelrow>span{max-width:100%;line-height:${LABEL_ROW}px}
.ss-rail .ss-marker{overflow:hidden;text-overflow:ellipsis}
.ss-rail-mark{flex:none;margin-top:${RAIL.gap}px;height:${RAIL.markH}px;overflow:hidden}
.ss-rail-n{display:block;font-family:var(--ss-font-mono);font-size:28px;line-height:40px;color:var(--title)}
.ss-rail-q{margin:0;font-size:17px;line-height:24px;color:var(--ink);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.ss-rail .ss-nav{margin-top:auto;display:flex;flex-direction:column;border-top:1px solid var(--rule)}
.ss-rail .ss-nav-i{height:${RAIL.navItem}px;line-height:${RAIL.navItem}px;border-bottom:1px solid var(--rule)}
.ss-form-rail .ss-title{margin-top:0;max-width:${RAIL.bodyW}px}
.ss-form-rail .ss-body{width:${RAIL.bodyW}px;max-height:${RAIL.bodyH}px;position:static;contain:none}
.ss-form-rail .ss-lift{left:${RAIL_LIFT.x}px;top:${RAIL_LIFT.y}px;width:${RAIL_LIFT.w}px;height:${RAIL_LIFT.h}px;justify-content:flex-start}
.ss-form-rail .ss-lift .ss-hero-value{font-size:${RAIL.heroSize}px}
.ss-lift>.ss-takeaway{flex:none;margin:16px 0 0;font-size:18px;line-height:1.4;color:var(--ink)}
.ss-lift>.ss-takeaway:first-child{margin-top:0}
.ss-form-rail .ss-foot{left:${RAIL.bodyX}px;right:${RAIL.padRight2}px}
.ss-band{${DARK_VARS};margin:-${PAD_TOP}px -64px 0;padding:${BAND.padTop}px 64px ${BAND.padBottom}px;background:var(--band)}
.ss-band .ss-labelrow{border-bottom-color:var(--rule)}
.ss-band .ss-title{margin-top:${BAND.gap}px}
.ss-band .ss-labelrow+.ss-title{margin-top:${BAND.navGap + BAND.navH + BAND.gap}px}
.ss-band .ss-nav{display:flex;gap:20px;margin-top:${BAND.navGap}px;height:${BAND.navH}px;line-height:${BAND.navH}px;font-size:${kit.label_row.size}px;text-transform:uppercase;overflow:hidden}
.ss-form-band .ss-body{margin-top:${BAND.below}px}
.ss-nav{font-family:var(--ss-font-mono);font-weight:500;letter-spacing:.04em;white-space:nowrap;color:var(--muted)}
.ss-nav-i{overflow:hidden;text-overflow:ellipsis}
.ss-nav-i.ss-nav-on{color:var(--title)}
.ss-form-panel.ss-side-left{padding-left:${PANEL.mainX}px}
.ss-form-panel.ss-side-right{padding-right:${PANEL.mainX}px}
.ss-form-panel .ss-body{width:${PANEL.mainW}px;position:static;contain:none}
.ss-side{${DARK_VARS};position:absolute;top:0;bottom:0;width:${PANEL.w}px;padding:${PANEL.padY}px ${PANEL.padX}px;background:var(--band)}
.ss-side-left .ss-side{left:0}
.ss-side-right .ss-side{right:0}
.ss-side .ss-nav{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;line-height:17px;max-height:${PANEL.navRoom - 16}px;overflow:hidden}
.ss-lift{${DARK_VARS};position:absolute;top:${PANEL.heroY}px;width:${PANEL.heroW}px;height:${PANEL.heroH}px;display:flex;flex-direction:column;justify-content:flex-end}
.ss-side-left .ss-lift{left:${PANEL.padX}px}
.ss-side-right .ss-lift{right:${PANEL.padX}px}
.ss-lift>.ss-hero{flex:none}
.ss-form-panel.ss-side-left .ss-foot{left:${PANEL.mainX}px}
.ss-form-panel.ss-side-right .ss-foot{right:${PANEL.mainX}px}
`.trim();
}

/**
 * W2-A: a body's first top-level element and the rest, by offsets in its HTML (the body as assemble.ts drew it); null
 * when the body starts with words, or with no element at all.
 */
type TopElement = { start: number; end: number; name: string; cls: string };
export function firstTopElement(body: string): TopElement | null {
  let depth = 0;
  let found: TopElement | null = null;
  let done = false;
  let text = false;
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (done) return;
        if (depth === 0 && !found && !text)
          found = { start: parser.startIndex, end: -1, name, cls: attribs.class ?? "" };
        depth += 1;
      },
      ontext(t) {
        if (depth === 0 && !found && t.trim()) text = true;
      },
      onclosetag(_name, implied) {
        if (done) return;
        depth = Math.max(0, depth - 1);
        if (depth === 0 && found) {
          // An element closed by what follows it (a <p> before a <div>) ends where that begins: not cut there.
          if (implied) found = null;
          else found.end = parser.endIndex + 1;
          done = true;
        }
      },
    },
    { decodeEntities: true, recognizeSelfClosing: true }
  );
  parser.write(body);
  parser.end();
  const f = found as TopElement | null;
  return f && f.end > f.start ? f : null;
}

/** W2-A: where the head of a body a form lifts (liftKind) ends: 0 when the body does not start with such a part. */
export function liftEnd(body: string, f: PageForm | undefined): number {
  const taken = new Set<string>();
  let end = 0;
  for (;;) {
    const el = firstTopElement(body.slice(end));
    const kind = el && liftKind(f, el.name, el.cls);
    if (!el || !kind || taken.has(kind)) return end;
    taken.add(kind);
    end += el.end;
  }
}

/** W2-A: the deck's sections as a page's nav lists them, its own marked; none when there are fewer than two or too many. */
function navHtml(nav: { labels: readonly string[]; at: number } | undefined): string {
  if (!nav || nav.labels.length < 2 || nav.labels.length > RAIL.navMax) return "";
  return `<nav class="ss-nav">${nav.labels
    .map((l, i) => `<span class="ss-nav-i${i === nav.at ? " ss-nav-on" : ""}">${esc(l)}</span>`)
    .join("")}</nav>`;
}

/** Two digits: "03". */
const two = (n: number) => String(n).padStart(2, "0");

/** A number in Roman figures (1 to 3999; outside that, its digits). */
export function roman(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 3999) return String(n);
  const marks: [number, string][] = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let out = "";
  let left = n;
  for (const [v, m] of marks)
    while (left >= v) {
      out += m;
      left -= v;
    }
  return out;
}

/** W3-B: the rail's section numeral as the kit sets it: two digits (the default) or Roman figures. */
const railNumeral = (n: number, kit: Kit = slidesKit()) =>
  kit.rail_numeral === "roman" ? roman(n) : two(n);

/** W3-A: the label row's double rule, on a page in the house frame whose kit asks for it (MAST_RULE); else nothing. */
const mastRule = (f: PageForm | undefined, kit: Kit = slidesKit()) =>
  kit.label_rule === "double" && (!f || f.frame === "default")
    ? `<div class="ss-mast" aria-hidden="true"></div>`
    : "";

/** One page: the frame around the model's body. Every argument but `body` and `titleHtml` is plain text. */
export function framePage(p: {
  label: string;
  /** The title's HTML: escaped text, code's figure spans and the one <em> only. */
  titleHtml: string;
  /** The title placed by hand (3.5.13): code's style for it (deck.ts placeStyle), never the caller's. */
  titleStyle?: string;
  body: string;
  source: string;
  page: number;
  /** The deck's page count, every page shown (the cover and the Sources pages too), for "03 / 10"; absent: the page number alone. */
  total?: number;
  /** The deck's short name, on the right of the label row. */
  marker?: string;
  /** The page stands on the dark ground (the page asked for it; assemble.ts). */
  ground?: "dark" | "light";
  /**
   * The body's shrink to fit its box (fit.ts), 1 when it fits as written: the body is laid out wider by 1/scale and
   * drawn at scale, so every word stays and none is cut (a body the model wrote too tall was clipped, 15 Nov slide 9).
   */
  scale?: number;
  /**
   * W2-A: the page's form in its deck's Style (formOf); absent: the house frame, drawn exactly as before forms. The
   * title stays h1.ss-title and the body main.ss-body in every form, so the editor and the renderer find them by class.
   */
  form?: PageForm;
  /** W2-A: the deck's sections in order and this page's place among them: a rail, band or panel lists them. */
  nav?: { labels: readonly string[]; at: number };
  /**
   * W2-A: the page's section, its numeral and name, as a rail heads its column with it (deck.ts deckNav): never the
   * Bench's study question, which is the planner's guidance and no words of the deck's (fix-charter-r5). The name keeps
   * the class `ss-rail-q` a Style's stored CSS sets it by.
   */
  section?: { n: number; name: string };
}): string {
  const f = p.form;
  const k = p.scale && p.scale > 0 && p.scale < 1 ? Math.round(p.scale * 1000) / 1000 : 1;
  const fitted = (html: string) =>
    k < 1
      ? `<div class="ss-fit" style="width:${Math.round(bodyWidthOf(f) / k)}px;transform:scale(${k})">${html}</div>`
      : html;
  // A panel's hero, a rail's hero and takeaway: the head of the body stands in the frame (its wrapper is placed there),
  // drawn at full size; its words stay first in the body, where the written form has them.
  const lift = liftEnd(p.body, f);
  const body = lift
    ? `<div class="ss-lift">${p.body.slice(0, lift)}</div>${fitted(p.body.slice(lift))}`
    : fitted(p.body);
  // The rail's label row is narrow: the deck's marker is cut to it at a word, with "…" (frame.ts cutToWidth).
  const markerText =
    f?.frame === "rail" && p.marker ? cutToWidth(p.marker, RAIL.innerW - 4) : p.marker;
  const marker = markerText ? `<span class="ss-marker">${esc(markerText)}</span>` : "";
  // Every page carries its number, code-drawn pages too (the Sources pages count like any other; deck.ts).
  const pageMark = p.total ? `${two(p.page)} / ${two(p.total)}` : String(p.page);
  const n = `<span class="ss-n">${two(p.page)}</span>`;
  const framed = f && f.frame !== "default";
  const nav = framed ? navHtml(p.nav) : "";
  const labelRow = `<div class="ss-labelrow"><span class="ss-lab">${n}${esc(p.label)}</span>${marker}</div>`;
  const title = `<h1 class="ss-title"${p.titleStyle && /^[a-z0-9 .:;()%-]+$/i.test(p.titleStyle) ? ` style="${p.titleStyle}"` : ""}>${keepWhole(p.titleHtml)}</h1>`;
  const mark = p.section
    ? `<div class="ss-rail-mark"><span class="ss-rail-n">${railNumeral(p.section.n)}</span><p class="ss-rail-q">${esc(p.section.name)}</p></div>`
    : "";
  const head =
    f?.frame === "rail"
      ? `<aside class="ss-rail">${labelRow}${mark}${nav}</aside><header class="ss-head">${title}</header>`
      : f?.frame === "band"
        ? `<header class="ss-head ss-band">${labelRow}${nav}${title}</header>`
        : (f?.frame === "panel" ? `<aside class="ss-side">${nav}</aside>` : "") +
          `<header class="ss-head">${labelRow}${mastRule(f)}${title}</header>`;
  const classes = [
    "ss-slide",
    ...(p.ground === "dark" ? ["ss-ground-dark"] : []),
    ...(f ? formClasses(f) : []),
  ];
  return (
    `<section class="${classes.join(" ")}">` +
    head +
    `<main class="ss-body">${body}</main>` +
    `<footer class="ss-foot"><div class="ss-source">${esc(p.source)}</div>${lookLogoHtml()}<div class="ss-page">${pageMark}</div></footer>` +
    `</section>`
  );
}

/**
 * The cover, made by code and split (look study §3, item 9): on the dark left, the kicker, the deck's title and its one
 * sentence; on the light right, one hero figure when the sentence's facts give one, and the meta rows (who it is for,
 * its scope, its date, its sources) over the source line. The sentence's figures are code's like any page's
 * (assemble.ts coverSubtitle: tokens of the facts, written by code), and the source line names where they come from.
 */
export function coverPage(c: {
  /** The Style's cover variant (cover-forms.ts); absent, "split", or with a picture: today's cover. */
  variant?: string;
  /** The deck's contents, two to six, for a variant that lists them; absent: none. */
  contents?: readonly string[];
  title: string;
  /** The sentence's HTML: escaped words and code's figure spans only. */
  subtitleHtml: string | null;
  kicker: string;
  date: string;
  source: string;
  /** One figure the sentence states, as code wrote it (a figure span), with its words. */
  hero?: { html: string; label: string; size?: 88 | 64 | 48 } | null;
  /** The meta rows, label and value, plain text. */
  meta?: readonly { label: string; value: string }[];
  /** The cover's picture (a picture id of the deck's), full-bleed behind the cover's words; code fills its slot. */
  picture?: string;
}): string {
  const hero = c.hero
    ? `<div class="ss-hero"><div class="ss-hero-value${c.hero.size && c.hero.size < 88 ? ` ss-s${c.hero.size}` : ""}">${c.hero.html}</div><p class="ss-hero-label">${esc(c.hero.label)}</p></div>`
    : "";
  // A space between each label and value, and between rows: the grid lays them out the same, and the page's text reads
  // "For a board … Made on 10 Dec" rather than "Fora board…Made on" (10 Dec, the bake-off's cover).
  const meta = c.meta?.length
    ? `<dl class="ss-meta">${c.meta.map((m) => `<dt>${esc(m.label)}</dt> <dd>${esc(m.value)}</dd>`).join(" ")}</dl>`
    : "";
  if (isCoverVariant(c.variant) && !c.picture) return variantCover(c.variant, c, hero, meta);
  return (
    `<section class="ss-slide ss-cover${c.source ? " ss-sourced" : ""}">` +
    `<div class="ss-cover-main${c.picture ? " ss-pictured" : ""}">${lookLogoHtml()}` +
    (c.picture && /^p_[0-9a-f]{8}$/.test(c.picture)
      ? `<figure class="ss-picture ss-picture-cover" data-picture="${c.picture}"></figure>`
      : "") +
    `<div class="ss-kicker">${esc(c.kicker)}</div>` +
    // A long deck title sets smaller, so it keeps to about four lines in the cover's column.
    `<h1 class="ss-title${c.title.length > 64 ? " ss-long" : ""}">${esc(c.title)}</h1>` +
    (c.subtitleHtml ? `<div class="ss-sub">${c.subtitleHtml}</div>` : "") +
    `<div class="ss-date">${esc(c.date)}</div>` +
    `</div>` +
    `<div class="ss-cover-side">${hero}${meta}` +
    (c.source
      ? `<footer class="ss-foot"><div class="ss-source">${esc(c.source)}</div></footer>`
      : "") +
    `</div>` +
    `</section>`
  );
}

/** A variant's drawn part behind the cover's words: a shape's markup where it is one (cover-forms.ts). */
const decorClass = (d: CoverDecor) =>
  d.k === "grid"
    ? `ss-hairgrid ss-hairgrid-${d.n ?? 12}`
    : d.k === "circle"
      ? "ss-circle"
      : d.k === "rule2"
        ? "ss-rule2"
        : `ss-cv-${d.k}`;

/**
 * The cover in a Style's variant (W2-C): the same parts as the split cover, each in its variant's box, over what the
 * variant draws behind them. A part the variant has no place for is left out; one the cover lacks is not drawn.
 */
function variantCover(
  v: CoverVariant,
  c: Parameters<typeof coverPage>[0],
  heroHtml: string,
  metaHtml: string
): string {
  const g = COVER_GEOMETRY[v];
  const contents =
    c.contents && c.contents.length >= CONTENTS_MIN && c.contents.length <= CONTENTS_MAX
      ? `<ol class="ss-contents ss-cv-contents">${c.contents.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>`
      : "";
  const cv = (html: string, part: CoverPart) =>
    html.replace(/^<(\w+) class="/, `<$1 class="ss-cv-${part} `);
  const has: Record<CoverPart, string> = {
    kicker: c.kicker ? `<div class="ss-kicker ss-cv-kicker">${esc(c.kicker)}</div>` : "",
    title: `<h1 class="ss-title ss-cv-title${coverTitleClass(v, c.title)}">${keepWhole(esc(c.title))}</h1>`,
    sub: c.subtitleHtml ? `<div class="ss-sub ss-cv-sub">${c.subtitleHtml}</div>` : "",
    date: c.date ? `<div class="ss-date ss-cv-date">${esc(c.date)}</div>` : "",
    hero: heroHtml ? cv(heroHtml, "hero") : "",
    meta: metaHtml ? cv(metaHtml, "meta") : "",
    contents,
    foot: c.source
      ? `<footer class="ss-foot ss-cv-foot"><div class="ss-source">${esc(c.source)}</div></footer>`
      : "",
  };
  const decor = g.decor
    .map((d, i) =>
      !d.for || (g.parts[d.for] && has[d.for])
        ? `<div class="${decorClass(d)} ss-cv-d${i}"></div>`
        : ""
    )
    .join("");
  return (
    `<section class="ss-slide ss-cover ss-cover-v-${v}${c.source ? " ss-sourced" : ""}">` +
    decor +
    lookLogoHtml() +
    COVER_PARTS.filter((p) => g.parts[p])
      .map((p) => has[p])
      .join("") +
    `</section>`
  );
}

export { esc as escapeHtml };
