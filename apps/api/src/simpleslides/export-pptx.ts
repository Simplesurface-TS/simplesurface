/**
 * A deck's PowerPoint download (GET /documents/:id/simpleslides/pptx): an editable .pptx, not a picture of the deck.
 * Every slide is rebuilt from its stored page HTML (the server's own, sanitised by an allowlist; never the caller's):
 *
 *   - the label row, the title and every run of words are real text boxes, in the deck's faces, sizes and colours;
 *     figures are text (bold, as the page shows them), never pictures;
 *   - tables are PowerPoint tables (header row, numeric columns right-aligned, the focus row tinted);
 *   - cards, panels, tiles and tints are shapes behind their words; rows and grids are laid out side by side;
 *   - a chart is a native chart (its values in an embedded workbook, editable) whenever the deck's kit has its values,
 *     on every slide, however it is laid out. Only a chart code has no values for (no kit) is a picture of the chart,
 *     cut from the slide renderer's drawing of the page (POST /render, where POST /measure says the chart is); without
 *     the renderer it is its words (its title and labels), so the file is still made and still says what it said.
 *
 * Not pixel-perfect, by design: the PDF is the faithful copy, this one is for editing. Positions come from a simple
 * layout of the page's structure (estimated text heights; a slide whose body would overflow is set smaller), so a
 * text box can sit a little off where the browser put it. Nothing on the page runs: the HTML is only parsed.
 */
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { parseDocument } from "htmlparser2";
import type { ChildNode, Element } from "domhandler";
import pptxgenModule from "pptxgenjs";
import type {
  DrawnPage,
  LayoutText,
  SimpleDeck,
  SimplePicture,
  SlideBoxes,
  SlideRect,
} from "@simplesurface/shared";
import { isMonoFont, pictureIdsIn, shownDeck } from "@simplesurface/shared";
import type { BlockData, ChartXml, DesignPalette, El } from "@simplesurface/shared/design";
import {
  layoutSlides,
  measureSlides,
  renderSlides,
  type RenderOptions,
} from "../lib/slide-render.js";
import { withDeckThemeColours, withLookScheme } from "../document-agents/deck-theme.js";
import { chartXmlOf, drawElements, withChartXml } from "./pptx-draw.js";
import { barRowIcons } from "./bars.js";
import {
  ICON_PX,
  iconKey,
  iconNameOf,
  iconPngs,
  isIconClass,
  isSimpleIcon,
  type IconWant,
} from "./icons.js";
import { paletteOf } from "../slide-maker/theme.js";
import {
  chartElements,
  viewElements,
  type Assembled,
  type ChartView,
  type SourceRef,
} from "./assemble.js";
import { kitPalette, rebuildDeck, type Rebuilt, type SlideKit } from "./deck.js";
import { BAND, MAST_RULE, PANEL, RAIL, RAIL_LIFT, footSourceWidthIn } from "./frame.js";
import {
  drawSourceRows,
  isSourcesHtml,
  placeSources,
  sourceRowsOf,
  sourcesNotes,
  type NumberedSource,
  type SourceGeom,
} from "./pptx-sources.js";
import {
  COVER_GEOMETRY,
  COVER_PARTS,
  isCoverVariant,
  type CoverGeometry,
  type CoverVariant,
} from "./cover-forms.js";
import {
  SLIDE_NUMBER_MARK,
  colourOf,
  drawBox,
  drawShape as placeShape,
  drawTable as placeTable,
  drawText as placeText,
  inch as inchOf,
  pt as ptOf,
  titleOf,
  textFrame,
  type PlacedDeck,
} from "./pptx-placed.js";

type PptxGenJS = InstanceType<typeof pptxgenModule>;
/** pptxgenjs ships CJS and ESM builds; tsx takes the CJS one, where the class sits on `.default`. */
const PptxGen = ((pptxgenModule as unknown as { default?: unknown }).default ??
  pptxgenModule) as typeof pptxgenModule;

/* ── Units: the page is 1280 x 720 px; the slide is 13.333 x 7.5 in (16:9). ─────────────── */

const PX_PER_IN = 96;
const inch = (px: number) => Math.round((px / PX_PER_IN) * 1000) / 1000;
const pt = (px: number) => Math.round(px * 0.75 * 10) / 10;

const PAGE_W = 1280;
const PAGE_H = 720;
/** The frame's measures (frame.ts): side margin, label row, gaps, body width, footer. */
const SIDE = 64;
const PAD_TOP = 36;
const LABEL_ROW = 27;
/** W2-A: the least room between a label and the deck's marker in a formed page's label row (frame.ts .ss-labelrow). */
const LABEL_GAP = 24;
const GAP = 22;
const BODY_W = 1152;
const BODY_BOTTOM = 660;
const FOOT_H = 48;
/** The smallest a crowded body is set at (its words stay readable). */
const MIN_SCALE = 0.6;

/* ── The deck's look, read from its stylesheet ─────────────────────────────────────────── */

type Look = {
  sans: string;
  /** The titles' face: a workspace template's own title face, else the title rule's, else the look's `--ss-font-title`, else the text face. */
  title: string;
  mono: string;
  /** The custom properties set on the page (`:root`), each at its last value. */
  vars: Map<string, string>;
  /** Those a dark ground sets again (`.ss-ground-dark`), each at its last value. */
  darkVars: Map<string, string>;
  /** The look the stylesheet says it is drawn in (`--ss-look`), or null. */
  id: string | null;
  titleSize: number;
  titleWeight: number;
  labelSize: number;
  footSize: number;
  /** Small parts (kicker, label row, table heads) set in capitals. */
  caps: boolean;
  /**
   * W2-A: the fills of a Style's frame parts (frame.ts formsCss: the rail, the band, the side panel), as the stylesheet
   * sets them (the last rule naming the part); absent: the stylesheet has no forms.
   */
  frames?: Partial<Record<FramePart, string>>;
  /**
   * The stylesheet draws the shapes (W2-C: a formed Style's, which sets `--ss-shape`): only then are their classes read
   * as shapes, so a Style without them never draws one the page does not.
   */
  shapes: boolean;
};

/** W2-A: the frame parts a Style's form draws as shapes. */
const FRAME_PARTS = ["ss-rail", "ss-band", "ss-side"] as const;
type FramePart = (typeof FRAME_PARTS)[number];

/** A style rule: its selectors (one per comma) and its declarations in order. */
type CssRule = { sels: string[]; decls: [prop: string, value: string, important: boolean][] };

/**
 * A stylesheet's style rules, in source order. Embedded faces (@font-face: megabytes of base64), comments and every
 * other at-rule (@media, @supports …) are left out: the export reads the page as the screen shows it.
 */
export function cssRules(css: string): CssRule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@font-face\s*\{[^}]*\}/g, "");
  const out: CssRule[] = [];
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === ";" || c === "}") {
      // A statement at the top (@import, @charset) or a stray brace: the next rule starts after it.
      start = i + 1;
      continue;
    }
    if (c !== "{") continue;
    const prelude = src.slice(start, i).trim();
    let depth = 1;
    let j = i + 1;
    for (; j < src.length && depth; j++)
      if (src[j] === "{") depth++;
      else if (src[j] === "}") depth--;
    if (prelude && !prelude.startsWith("@"))
      out.push({
        sels: prelude.split(",").map((s) => s.trim().replace(/\s+/g, " ")),
        decls: src
          .slice(i + 1, j - 1)
          .split(";")
          .flatMap((d): CssRule["decls"] => {
            const at = d.indexOf(":");
            if (at < 0) return [];
            const prop = d.slice(0, at).trim();
            const raw = d.slice(at + 1).trim();
            const important = /!\s*important$/i.test(raw);
            const value = important ? raw.replace(/\s*!\s*important$/i, "") : raw;
            return prop && value
              ? [[prop.startsWith("--") ? prop : prop.toLowerCase(), value, important]]
              : [];
          }),
      });
    i = j - 1;
    start = j;
  }
  return out;
}

/**
 * The declarations every rule for exactly one of `sels` makes ("body", ".ss-title"; never ".ss-cover-main .ss-title"),
 * as the cascade leaves them: a later declaration wins, an !important one over a later plain one.
 */
function declsFor(rules: CssRule[], sels: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const strong = new Set<string>();
  for (const r of rules) {
    if (!r.sels.some((s) => sels.includes(s))) continue;
    for (const [prop, value, important] of r.decls) {
      if (strong.has(prop) && !important) continue;
      if (important) strong.add(prop);
      out.set(prop, value);
    }
  }
  return out;
}

/** The custom properties among `decls`, by name without their dashes. */
const customOf = (decls: Map<string, string>) =>
  new Map([...decls].flatMap(([k, v]) => (k.startsWith("--") ? [[k.slice(2), v] as const] : [])));

/** A value with its var() references read from `vars` (a missing one takes its fallback); null when one stays unread. */
function resolved(value: string | undefined, vars: Map<string, string>): string | null {
  let v = value?.trim();
  for (let hop = 0; v && hop < 8 && v.includes("var("); hop++)
    v = v.replace(
      /var\(\s*--([a-z0-9-]+)\s*(?:,\s*([^()]*(?:\([^()]*\)[^()]*)*))?\)/gi,
      (m, name: string, fb?: string) => vars.get(name) ?? fb?.trim() ?? m
    );
  return v && !v.includes("var(") ? v : null;
}

/** The first family a font-family value names ("\"IBM Plex Sans\", Arial" → "IBM Plex Sans"), or null. */
function faceOf(value: string | undefined, vars: Map<string, string>): string | null {
  const first = resolved(value, vars)
    ?.split(",")[0]
    ?.trim()
    .replace(/^["']|["']$/g, "");
  return first || null;
}

/** A template face named by a `--ss-pptx-*` custom property: letters, digits, spaces, dots and dashes only. */
function templateFace(v: string | undefined): string | null {
  const face = v
    ?.replace(/^["']|["']$/g, "")
    .replace(/[^A-Za-z0-9 .-]/g, "")
    .trim();
  return face ? face : null;
}

const WEIGHTS: Record<string, number> = { normal: 400, bold: 700 };
/** A number a declaration sets ("34px", "600", "bold"), or `fallback` when it sets none we can read. */
function numOf(value: string | undefined, vars: Map<string, string>, fallback: number): number {
  const v = resolved(value, vars);
  if (!v) return fallback;
  const m = /^(\d*\.?\d+)/.exec(v);
  return m ? Number(m[1]) : (WEIGHTS[v.toLowerCase()] ?? fallback);
}

/**
 * The deck's look as its stylesheet draws it, read in cascade order: a look's kit CSS comes after the house rules
 * (frame.ts houseCss), so its `:root` colours, its `.ss-title` size and its faces are the ones that hold. Colours are
 * read where they are set (`:root` for the page, `.ss-ground-dark` again for a dark ground).
 */
export function lookOf(css: string): Look {
  const rules = cssRules(css);
  const vars = customOf(declsFor(rules, [":root", "html"]));
  const darkVars = customOf(declsFor(rules, [".ss-ground-dark"]));
  const title = declsFor(rules, [".ss-title"]);
  const kicker = declsFor(rules, [".ss-kicker"]);
  // Looks S7: a deck in a workspace template's look names the template's real faces (template-to-look.ts), so the
  // PowerPoint is set in them; the screen draws their nearest registry faces. Absent: the stylesheet's, as before.
  const real = (v: string) => templateFace(resolved(vars.get(v), vars) ?? undefined);
  const sans =
    real("ss-pptx-font") ?? faceOf(declsFor(rules, ["body"]).get("font-family"), vars) ?? "Arial";
  const id = resolved(vars.get("ss-look"), vars)?.replace(/^["']|["']$/g, "") || null;
  // W2-A: each frame part's fill, from every rule whose last part names it (".ss-rail", ".ss-form-rail .ss-rail").
  const frames: Partial<Record<FramePart, string>> = {};
  for (const part of FRAME_PARTS) {
    const sels = rules.flatMap((r) => r.sels).filter((x) => new RegExp(`\\.${part}$`).test(x));
    const d = declsFor(rules, sels);
    const fill = d.get("background-color") ?? d.get("background");
    if (fill) frames[part] = fill;
  }
  return {
    ...(Object.keys(frames).length ? { frames } : {}),
    sans,
    title:
      real("ss-pptx-title-font") ??
      faceOf(title.get("font-family"), vars) ??
      faceOf(vars.get("ss-font-title"), vars) ??
      sans,
    mono: faceOf(kicker.get("font-family"), vars) ?? "Courier New",
    vars,
    darkVars,
    id,
    titleSize: numOf(title.get("font-size"), vars, 34),
    titleWeight: numOf(title.get("font-weight"), vars, 400),
    labelSize: numOf(declsFor(rules, [".ss-labelrow"]).get("font-size"), vars, 12),
    footSize: numOf(declsFor(rules, [".ss-foot"]).get("font-size"), vars, 11),
    caps: kicker.get("text-transform")?.toLowerCase() === "uppercase",
    shapes: css.includes("--ss-shape"),
  };
}

/** On a dark ground, a colour name means its dark counterpart (frame.ts DARK_VARS). */
const DARK: Record<string, string> = {
  title: "d-title",
  ink: "d-title",
  body: "d-body",
  muted: "d-muted",
  faint: "d-faint",
  accent: "d-accent",
  "accent-ink": "d-accent",
  panel: "d-panel",
  tint: "d-panel",
  rule: "d-rule",
  grid: "d-rule",
  grey: "d-context",
  lead: "d-lead",
  track: "d-track",
};
const FALLBACK_COLOR: Record<string, string> = { ground: "FFFFFF", "d-ground": "0F1B2D" };

/** A colour as PowerPoint takes it ("1A2B3C"), from a hex or rgb() value; null when it is neither. */
export function hexOf(v: string): string | null {
  const s = v.trim();
  const h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (h) {
    const x = h[1]!;
    return (x.length === 3 ? [...x].map((c) => c + c).join("") : x).toUpperCase();
  }
  const r = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(s);
  if (r)
    return [r[1], r[2], r[3]]
      .map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  return null;
}

/**
 * A colour by its name as the page draws it. On a dark ground a colour the dark ground sets again is read there first
 * (a look's `.ss-ground-dark{--title:…}`), then its dark counterpart (DARK), then the page's own.
 */
function colorOf(look: Look, name: string, dark: boolean): string {
  const seen = new Set<string>();
  const onDark = dark && name in DARK;
  let key = onDark && look.darkVars.has(name) ? name : dark ? (DARK[name] ?? name) : name;
  for (;;) {
    if (seen.has(key)) break;
    seen.add(key);
    const v = (onDark ? look.darkVars.get(key) : undefined) ?? look.vars.get(key);
    if (!v) break;
    const ref = /^var\(--([a-z0-9-]+)/.exec(v);
    if (ref) {
      key = ref[1]!;
      continue;
    }
    // A gradient: its first colour.
    const first = hexOf(v) ?? hexOf(/(#[0-9a-f]{3,6}|rgba?\([^)]*\))/i.exec(v)?.[1] ?? "");
    if (first) return first;
    break;
  }
  return FALLBACK_COLOR[name] ?? (dark ? "FFFFFF" : "1F2937");
}

/* ── The page, read into blocks ─────────────────────────────────────────────────────────── */

type Run = {
  text: string;
  bold?: boolean;
  color?: string;
  /** Relative to the paragraph's size (a unit drawn smaller). */
  rel?: number;
  mono?: boolean;
  /** A figure's source number (assemble.ts figureSpan's `sup.ss-cite`): set as a superscript. */
  sup?: boolean;
  /** A line break before this run. */
  br?: boolean;
  /** A drawn shape in the words (W2-C: a harvey ball's quarters, or a disc), held by a space; drawn when it leads. */
  shape?: { form: "ball" | "circle"; n: number; color: string };
};
type Para = {
  runs: Run[];
  size: number;
  lh: number;
  color: string;
  bold?: boolean;
  mono?: boolean;
  caps?: boolean;
  align?: "left" | "right" | "center";
  /** A prefix drawn in the accent before the words ("01", a bullet). */
  lead?: { text: string; color: string; mono: boolean };
  /** The words' face when it is not the text face (a title, in the look's title face). */
  face?: string;
  /**
   * An icon the words start with (W2-B), drawn as a picture at the first line's start with the words after it; `above`:
   * on a line of its own over the words, as the page draws an icon before a heading in a list item.
   */
  icon?: { name: string; color: string; above: boolean };
};
type Cell = { runs: Run[]; num: boolean };
type Block =
  | { k: "text"; paras: Para[]; gap: number }
  | { k: "table"; head: Cell[] | null; rows: { cells: Cell[]; focus: boolean }[]; dark: boolean }
  | { k: "chart"; id: string; h: number; alt: string; words: string[]; dark: boolean }
  | { k: "rule"; color: string }
  /** W2-C: a double rule, and a row of chevron steps (each its words, and whether it is lit). */
  | { k: "rule2"; color: string }
  | { k: "chevs"; steps: { para: Para; on: boolean }[]; fill: string; lit: string }
  /** An icon on a line of its own (W2-B): drawn as a picture (iconPngs), in the page's words' colour. */
  | { k: "icon"; name: string; color: string }
  /** A picture in its slot (23 Nov): its bytes as the deck carries them, drawn as a real picture shape. */
  | {
      k: "picture";
      h: number;
      data: string | null;
      alt: string;
      fit: "cover" | "contain";
      fill: string;
    }
  | {
      k: "box";
      dir: "v" | "h";
      weights: number[];
      gap: number;
      pad: [number, number, number, number];
      fill?: string;
      edge?: { side: "top" | "left"; w: number; color: string };
      /** W2-C: an outline all round (a boxed panel), and a hairline column grid of `n` columns over the box. */
      line?: string;
      grid?: { n: number; color: string };
      grow?: boolean;
      kids: Block[];
    };

type Ctx = {
  look: Look;
  dark: boolean;
  /** The deck's pictures, with their bytes (data: URIs) when the caller read them. */
  pictures?: Readonly<Record<string, SimplePicture>>;
  /**
   * W2-A: a hero value lifted into a Style's rail: set at this size (frame.ts RAIL.heroSize), and smaller still when
   * its words would not stand on one line `w` wide (its value and unit are never broken across lines).
   */
  hero?: { size: number; w: number };
};

const isEl = (n: ChildNode): n is Element =>
  n.type === "tag" || n.type === "script" || n.type === "style";
const classes = (e: Element) => new Set((e.attribs.class ?? "").split(/\s+/).filter(Boolean));
const textOf = (n: ChildNode): string =>
  n.type === "text"
    ? (n as unknown as { data: string }).data
    : isEl(n) && n.name !== "script" && n.name !== "style"
      ? n.children.map(textOf).join("")
      : "";
const squash = (s: string) => s.replace(/\s+/g, " ");
/** HTML entities htmlparser2 leaves (it decodes by default; this is a guard for `&nbsp;` as U+00A0). */
const clean = (s: string) => s.replace(/\u00a0/g, " ");

const INLINE = new Set([
  "span",
  "strong",
  "b",
  "em",
  "i",
  "a",
  "sup",
  "sub",
  "small",
  "br",
  "abbr",
  "mark",
  "u",
  "s",
  "code",
]);
const isInline = (n: ChildNode) =>
  n.type === "text" || (isEl(n) && INLINE.has(n.name) && !classes(n).has("ss-chip"));

/** A shape set in the words (W2-C markup): a harvey ball and its quarters, or a disc. */
function shapeRunOf(c: Set<string>, ctx: Ctx): Run["shape"] | null {
  if (!ctx.look.shapes) return null;
  const color = colorOf(ctx.look, "accent", ctx.dark);
  if (c.has("ss-circle")) return { form: "circle", n: 0, color };
  if (!c.has("ss-ball")) return null;
  const q = [...c].map((x) => /^ss-ball-([0-4])$/.exec(x)?.[1]).find(Boolean);
  return { form: "ball", n: Number(q ?? 0), color };
}

/** The runs of an element's words: figures and strong words bold, units smaller, `em` and keys in the accent. */
function runsOf(e: Element, ctx: Ctx, base: Omit<Run, "text"> = {}): Run[] {
  const out: Run[] = [];
  let br = false;
  const walk = (n: ChildNode, r: Omit<Run, "text">) => {
    if (n.type === "text") {
      const t = clean(squash((n as unknown as { data: string }).data));
      if (t) {
        out.push({ ...r, text: t, ...(br ? { br: true } : {}) });
        br = false;
      }
      return;
    }
    if (!isEl(n) || n.name === "script" || n.name === "style" || n.name === "svg") return;
    if (n.name === "br") {
      br = true;
      return;
    }
    const c = classes(n);
    const shape = shapeRunOf(c, ctx);
    if (shape) {
      out.push({ ...r, text: "\u2003\u2002", shape, ...(br ? { br: true } : {}) });
      br = false;
      return;
    }
    const next: Omit<Run, "text"> = { ...r };
    if (
      n.name === "strong" ||
      n.name === "b" ||
      c.has("fig") ||
      c.has("ss-key") ||
      c.has("ss-accent-text")
    )
      next.bold = true;
    if (c.has("ss-key") || c.has("ss-accent-text"))
      next.color = colorOf(ctx.look, "accent-ink", ctx.dark);
    if (n.name === "em") {
      next.bold = true;
      next.color = colorOf(ctx.look, "accent", ctx.dark);
    }
    if (c.has("ss-unit") || c.has("fig-u")) next.rel = (r.rel ?? 1) * 0.45;
    if (c.has("ss-follow") || c.has("ss-muted")) next.color = colorOf(ctx.look, "muted", ctx.dark);
    if (c.has("ss-mono")) next.mono = true;
    // A figure's source number: the deck's number, superscript in the mono face, as the page draws it (frame.ts .ss-cite).
    if (c.has("ss-cite")) {
      Object.assign(next, { sup: true, mono: true, bold: false });
      next.color = colorOf(ctx.look, "accent-ink", ctx.dark);
    }
    for (const k of n.children) walk(k, next);
  };
  for (const k of e.children) walk(k, base);
  // Words that start or end a paragraph lose their outer spaces.
  if (out.length) {
    out[0]!.text = out[0]!.text.replace(/^ +/, "");
    out[out.length - 1]!.text = out[out.length - 1]!.text.replace(/ +$/, "");
  }
  return out.filter((r) => r.text || r.br);
}

/**
 * The listed icon an element's words start with (W2-B): its first content, read down through the elements it starts
 * with. `above` when a block follows it (the page then draws it on a line of its own).
 */
function leadIcon(e: Element): { name: string; above: boolean } | null {
  const kids = e.children.filter((n) => isEl(n) || textOf(n).trim());
  const first = kids[0];
  if (!first || !isEl(first) || first.name === "svg") return null;
  // Read down through the words' own elements only, never into a list or a table inside the item.
  if (!isIconClass(first.attribs.class ?? ""))
    return ["ul", "ol", "table"].includes(first.name) ? null : leadIcon(first);
  const name = iconNameOf(first.attribs.class ?? "");
  if (!name || !isSimpleIcon(name)) return null;
  const next = kids[1];
  return { name, above: !!next && !isInline(next) };
}

/** A paragraph's look from its element's classes (frame.ts's sizes). */
function paraOf(e: Element, ctx: Ctx, runs?: Run[]): Para {
  const c = classes(e);
  const { look, dark } = ctx;
  const col = (n: string) => colorOf(look, n, dark);
  const p: Para = { runs: runs ?? runsOf(e, ctx), size: 16, lh: 1.45, color: col("body") };
  if (c.has("ss-lede")) Object.assign(p, { size: 22, lh: 1.38, color: col("ink") });
  else if (c.has("ss-note")) Object.assign(p, { size: 13, lh: 1.4, color: col("muted") });
  else if (c.has("ss-kicker"))
    Object.assign(p, { size: 12, lh: 1.4, color: col("accent-ink"), mono: true, caps: look.caps });
  else if (c.has("ss-tile-value"))
    Object.assign(p, { size: 52, lh: 1.05, color: col("title"), bold: true });
  else if (c.has("ss-tile-label")) Object.assign(p, { size: 14, lh: 1.35, color: col("muted") });
  else if (c.has("ss-hero-value")) {
    // fix-walk-1207 A: the size code set the rail's value at, to stand on one line (assemble.ts railHero).
    const railSize = Number(/font-size:\s*(\d+(?:\.\d+)?)px/.exec(e.attribs.style ?? "")?.[1]);
    const size = ctx.hero
      ? railSize > 0 && railSize < ctx.hero.size
        ? railSize
        : ctx.hero.size
      : c.has("ss-s48")
        ? 48
        : c.has("ss-s64")
          ? 64
          : ctx.dark
            ? 88
            : 104;
    Object.assign(p, { size, lh: 0.95, color: col("title"), bold: true });
    // W2-A: in a rail, shrunk to stand on one line (with a little room for the app's own metrics), never wrapped.
    if (ctx.hero)
      p.size = Math.max(12, Math.min(size, Math.floor((size * ctx.hero.w * 0.9) / paraW(p))));
  } else if (c.has("ss-hero-label")) Object.assign(p, { size: 16, lh: 1.4 });
  else if (c.has("ss-sub")) Object.assign(p, { size: 20, lh: 1.4 });
  else if (c.has("ss-chip"))
    Object.assign(p, {
      size: 11,
      lh: 1.3,
      color: col("title"),
      mono: true,
      caps: true,
      bold: true,
    });
  else if (c.has("ss-date"))
    Object.assign(p, { size: 12, lh: 1.4, color: col("faint"), mono: true, caps: true });
  else if (/^h[2-4]$/.test(e.name))
    Object.assign(p, { size: 20, lh: 1.25, color: col("title"), bold: true });
  // A value's unit: its accent.
  if (c.has("ss-tile-value") || c.has("ss-hero-value"))
    for (const r of p.runs)
      if (r.rel) r.color = col(c.has("ss-hero-value") ? "accent" : "accent-ink");
  const icon = leadIcon(e);
  if (icon) p.icon = { ...icon, color: col("title") };
  return p;
}

/** A list: one paragraph per item, numbered "01" as the page draws ss-points, else a bullet or its number. */
function listOf(e: Element, ctx: Ctx): Block {
  const c = classes(e);
  const items = e.children.filter((n): n is Element => isEl(n) && n.name === "li");
  const start = Number(e.attribs.start ?? "1") || 1;
  const accent = colorOf(ctx.look, "accent-ink", ctx.dark);
  const paras = items.map((li, i): Para => {
    const p = paraOf(li, ctx);
    if (c.has("ss-sources")) Object.assign(p, { size: 14, lh: 1.4 });
    const lead = c.has("ss-points")
      ? String(start + i).padStart(2, "0")
      : e.name === "ol"
        ? `${start + i}.`
        : "•";
    p.lead = { text: lead, color: accent, mono: c.has("ss-points") };
    if (c.has("ss-points-lg")) p.size = 18;
    return p;
  });
  return { k: "text", paras, gap: c.has("ss-points") ? 14 : 6 };
}

function cellsOf(tr: Element, ctx: Ctx): Cell[] {
  return tr.children
    .filter((n): n is Element => isEl(n) && (n.name === "td" || n.name === "th"))
    .map((td) => ({ runs: runsOf(td, ctx), num: classes(td).has("ss-num") }));
}

function tableOf(e: Element, ctx: Ctx): Block {
  const trs: Element[] = [];
  const collect = (n: Element) => {
    for (const k of n.children)
      if (isEl(k)) {
        if (k.name === "tr") trs.push(k);
        else if (["thead", "tbody", "tfoot"].includes(k.name)) collect(k);
      }
  };
  collect(e);
  const headTr = trs.find(
    (tr) =>
      tr.children.some((n) => isEl(n) && n.name === "th") &&
      !tr.children.some((n) => isEl(n) && n.name === "td")
  );
  return {
    k: "table",
    head: headTr ? cellsOf(headTr, ctx) : null,
    rows: trs
      .filter((tr) => tr !== headTr)
      .map((tr) => ({ cells: cellsOf(tr, ctx), focus: classes(tr).has("ss-focus") })),
    dark: ctx.dark,
  };
}

/** A chart: its height on the page, and its words (the svg's title and labels) for when there is no picture. */
function chartOf(e: Element, ctx: Ctx): Block {
  const h = Number(/height:\s*([\d.]+)px/.exec(e.attribs.style ?? "")?.[1] ?? "") || 260;
  const svg = e.children.find((n): n is Element => isEl(n) && n.name === "svg");
  const words: string[] = [];
  const walk = (n: ChildNode) => {
    if (!isEl(n)) return;
    if (n.name === "text") {
      const t = clean(squash(textOf(n))).trim();
      if (t) words.push(t);
      return;
    }
    n.children.forEach(walk);
  };
  if (svg) walk(svg);
  const alt = clean(svg?.attribs["aria-label"] ?? "").trim() || words[0] || "Chart";
  return {
    k: "chart",
    id: e.attribs["data-chart"] ?? "",
    h,
    alt,
    words: words[0] === alt ? words.slice(1) : words,
    dark: ctx.dark,
  };
}

/** A picture's slot: its height on the page, and its bytes (null when the deck carries none: a tinted box). */
function pictureOf(e: Element, ctx: Ctx): Block {
  const h = Number(/height:\s*([\d.]+)px/.exec(e.attribs.style ?? "")?.[1] ?? "") || 320;
  const id = e.attribs["data-picture"] ?? "";
  const p =
    ctx.pictures && Object.prototype.hasOwnProperty.call(ctx.pictures, id)
      ? ctx.pictures[id]
      : undefined;
  const src = p?.src && /^data:image\/(?:jpeg|png);base64,/.test(p.src) ? p.src.slice(5) : null;
  return {
    k: "picture",
    h,
    data: src,
    alt: p?.alt || "Picture",
    fit: classes(e).has("ss-picture-logo") ? "contain" : "cover",
    fill: colorOf(ctx.look, "tint", ctx.dark),
  };
}

/** A picture drawn into `r`: filled and cut to it (or, a logo, whole inside it), as the page draws it. */
function drawPicture(d: Draw, b: Extract<Block, { k: "picture" }>, r: Rect) {
  if (!b.data || r.w <= 0 || r.h <= 0) {
    d.slide.addShape("rect", {
      x: inch(r.x),
      y: inch(r.y),
      w: inch(r.w),
      h: inch(r.h),
      fill: { color: b.fill },
      line: { type: "none" },
    });
    return;
  }
  d.slide.addImage({
    data: b.data,
    x: inch(r.x),
    y: inch(r.y),
    w: inch(r.w),
    h: inch(r.h),
    sizing: { type: b.fit, w: inch(r.w), h: inch(r.h) },
    altText: b.alt,
  });
}

/** A container's box from its classes (frame.ts's paddings, fills and edges). */
function boxOf(e: Element, ctx: Ctx, kids: Block[]): Block {
  const c = classes(e);
  const col = (n: string) => colorOf(ctx.look, n, ctx.dark);
  const grid = [...c].map((x) => /^ss-grid-(\d)$/.exec(x)?.[1]).find(Boolean);
  const box: Extract<Block, { k: "box" }> = {
    k: "box",
    dir: c.has("ss-row") || grid ? "h" : "v",
    weights: [],
    gap: 8,
    pad: [0, 0, 0, 0],
    kids,
  };
  if (c.has("ss-row")) box.gap = 24;
  else if (grid) box.gap = 18;
  else if (c.has("ss-col")) box.gap = 14;
  else if (c.has("ss-hero")) box.gap = 12;
  if (c.has("ss-card")) {
    Object.assign(box, { pad: [20, 22, 20, 22], fill: col("panel") });
    box.edge = {
      side: "top",
      w: 3,
      color: col(c.has("ss-accent") || c.has("ss-dark") ? "accent" : "rule"),
    };
  }
  if (c.has("ss-tile")) {
    Object.assign(box, { pad: [18, 20, 18, 20], fill: col("panel"), gap: 6 });
    box.edge = { side: "top", w: 3, color: col(c.has("ss-accent") ? "accent" : "grey") };
  }
  if (c.has("ss-panel")) {
    box.pad = [6, 0, 6, 18];
    box.edge = { side: "left", w: 3, color: col("title") };
  }
  if (c.has("ss-tint")) {
    box.fill = col("tint");
    if (box.pad.every((x) => x === 0)) box.pad = [4, 6, 4, 6];
  }
  if (c.has("ss-strip")) {
    box.pad = [14, 0, 0, 0];
    box.edge = { side: "top", w: 1, color: col("grid") };
  }
  const shapes = ctx.look.shapes;
  if (shapes && c.has("ss-boxed")) {
    Object.assign(box, { pad: [14, 16, 14, 16], fill: col("ground"), line: col("grid"), gap: 10 });
    if (c.has("ss-accent")) box.edge = { side: "top", w: 4, color: col("title") };
  }
  if (shapes && c.has("ss-boxed-head"))
    Object.assign(box, { pad: [8, 0, 8, 0], fill: col("tint") });
  const cols = [...c].map((x) => /^ss-hairgrid-(\d{1,2})$/.exec(x)?.[1]).find(Boolean);
  if (shapes && c.has("ss-hairgrid")) {
    // The page's grid: its children fill n columns row by row, an empty cell keeping its place (the lines are the
    // columns'). Each row is a row of n cells; the last one's missing cells are empty.
    const n = Math.max(1, Math.min(12, Number(cols ?? 2)));
    const cell = (kids: Block[]): Block => ({
      k: "box",
      dir: "v",
      weights: [],
      gap: 8,
      pad: [12, 16, 12, 16],
      kids,
    });
    const cells = e.children.filter(isEl).map((k) => cell(blocksOf(k, ctx)));
    const rows: Block[] = [];
    for (let i = 0; i < cells.length; i += n) {
      const row = cells.slice(i, i + n);
      while (row.length < n) row.push(cell([]));
      rows.push({
        k: "box",
        dir: "h",
        weights: row.map(() => 1),
        gap: 0,
        pad: [0, 0, 0, 0],
        kids: row,
      });
    }
    Object.assign(box, { dir: "v", gap: 0, grid: { n, color: col("grid") }, kids: rows });
  }
  // Each side-by-side child's share: its flex weight, else one.
  if (box.dir === "h" && !box.grid)
    box.weights = e.children.filter(isEl).map((k) => {
      const f = /flex:\s*([\d.]+)/.exec(k.attribs.style ?? "")?.[1];
      return f ? Number(f) || 1 : 1;
    });
  box.grow = ["ss-row", "ss-card", "ss-tile"].some((x) => c.has(x)) || !!grid;
  return box;
}

/** Every block under an element, in order. */
function blocksOf(e: Element, ctx: Ctx): Block[] {
  const out: Block[] = [];
  let inline: ChildNode[] = [];
  const flush = () => {
    if (inline.some((n) => textOf(n).trim())) {
      const wrap = { ...e, children: inline } as Element;
      out.push({ k: "text", paras: [paraOf({ ...wrap, attribs: {} } as Element, ctx)], gap: 0 });
    } else
      for (const n of inline) {
        // An icon on a line of its own (W2-B); one inside words is left to the renderer's layout.
        const name =
          isEl(n) && isIconClass(n.attribs.class ?? "") ? iconNameOf(n.attribs.class ?? "") : null;
        if (name && isSimpleIcon(name))
          out.push({ k: "icon", name, color: colorOf(ctx.look, "title", ctx.dark) });
      }
    inline = [];
  };
  for (const n of e.children) {
    if (isInline(n)) {
      inline.push(n);
      continue;
    }
    flush();
    if (!isEl(n)) continue;
    const b = blockOf(n, ctx);
    if (b) out.push(b);
  }
  flush();
  return out;
}

/** A row of chevron steps (W2-C .ss-chevs): each step's words, in the step's colours. */
function chevsOf(e: Element, ctx: Ctx): Block {
  const col = (n: string) => colorOf(ctx.look, n, ctx.dark);
  const steps = e.children
    .filter((n): n is Element => isEl(n) && n.name === "li")
    .map((li) => {
      const on = classes(li).has("ss-on");
      const para = paraOf(li, ctx);
      Object.assign(para, { size: 15, lh: 1.3, color: on ? col("ground") : col("ink") });
      return { para, on };
    });
  return { k: "chevs", steps, fill: col("tint"), lit: col("accent") };
}

/** The classes the page draws as a shape behind its words. */
const SHAPED = ["ss-card", "ss-tile", "ss-panel", "ss-tint", "ss-dark", "ss-strip"];
/** And, in a Style that draws the shapes (W2-C), a boxed panel and its header strip. */
const BOXED = ["ss-boxed", "ss-boxed-head"];

function blockOf(e: Element, ctx: Ctx): Block | null {
  const c = classes(e);
  if (e.name === "script" || e.name === "style" || e.name === "svg" || e.name === "img")
    return null;
  if (e.attribs["data-chart"] !== undefined || c.has("ss-chart")) return chartOf(e, ctx);
  if (e.attribs["data-picture"] !== undefined) return pictureOf(e, ctx);
  if (e.name === "table") return tableOf(e, ctx);
  if (e.name === "hr" || c.has("ss-rule"))
    return { k: "rule", color: colorOf(ctx.look, "grid", ctx.dark) };
  const shapes = ctx.look.shapes;
  if (shapes && c.has("ss-rule2"))
    return { k: "rule2", color: colorOf(ctx.look, "title", ctx.dark) };
  if (shapes && (e.name === "ol" || e.name === "ul") && c.has("ss-chevs")) return chevsOf(e, ctx);
  if (e.name === "ul" || e.name === "ol") return listOf(e, ctx);
  const inner: Ctx = c.has("ss-dark") ? { ...ctx, dark: true } : ctx;
  // Words only: one paragraph; inside its shape when the element is a card, tile, panel or tint.
  if (e.children.every(isInline) || c.has("ss-chip")) {
    if (!textOf(e).trim()) return null;
    const words: Block = { k: "text", paras: [paraOf(e, inner)], gap: 0 };
    if (shapes && c.has("ss-boxed-head"))
      Object.assign(words.paras[0]!, {
        size: 14,
        lh: 1.35,
        bold: true,
        color: colorOf(ctx.look, "ink", inner.dark),
      });
    if (!SHAPED.some((x) => c.has(x)) && !(shapes && BOXED.some((x) => c.has(x)))) return words;
    const box = boxOf(e, inner, [words]) as Extract<Block, { k: "box" }>;
    if (c.has("ss-dark")) box.fill = colorOf(ctx.look, "band", false);
    return box;
  }
  const kids = blocksOf(e, inner);
  if (!kids.length) return null;
  const box = boxOf(e, inner, kids) as Extract<Block, { k: "box" }>;
  if (c.has("ss-dark")) box.fill = colorOf(ctx.look, "band", false);
  return box;
}

/* ── Layout: estimated sizes, in page px, at a scale ───────────────────────────────────── */

/**
 * Whether the deck's mono slot is a monospace face (W3-B: a Style may set its labels in a text face). Set from the look
 * just before each synchronous loop that draws a deck's slides (deckPptx, monoSlotOf), and back after it.
 */
let monoSlotIsMono = true;
function monoSlotOf<T>(look: Look, fn: () => T): T {
  const was = monoSlotIsMono;
  monoSlotIsMono = isMonoFont(look.mono) || look.mono === "Courier New";
  try {
    return fn();
  } finally {
    monoSlotIsMono = was;
  }
}

/** Characters' average width, as a share of the size: proportional faces, and the wider monospace. */
const charW = (p: { mono?: boolean; bold?: boolean; caps?: boolean }) =>
  (p.mono && monoSlotIsMono ? 0.62 + (p.caps ? 0.12 : 0) : 0.5 + (p.mono && p.caps ? 0.12 : 0)) *
  (p.bold ? 1.06 : 1);

/** How far in a list item's words start, after its number or bullet (frame.ts's ss-points padding). */
const leadW = (p: Para, s: number) => (p.lead ? (p.lead.mono ? 48 : 22) * s : 0);

/** The room beside an icon on its line, after the icon (W2-B: the space the page draws between them). */
const ICON_GAP = 8;

/** The height an icon adds to its paragraph (W2-B): its own line, or what it stands above the words' first line. */
const iconRoom = (p: Para, s: number) =>
  !p.icon
    ? 0
    : p.icon.above
      ? (ICON_PX + ICON_GAP / 2) * s
      : Math.max(0, (ICON_PX - p.size * p.lh) * s);

/** How far right of its number or bullet an icon puts a paragraph's words (W2-B: beside it, on every line). */
const iconIndent = (p: Para, s: number) => (p.icon && !p.icon.above ? (ICON_PX + ICON_GAP) * s : 0);

function paraLines(p: Para, w: number, s: number): number {
  const room = Math.max(20, w - leadW(p, s) - iconIndent(p, s));
  let lines = 0;
  let line = 0;
  const end = () => {
    lines += Math.max(1, Math.ceil(line / room));
    line = 0;
  };
  for (const r of p.runs) {
    if (r.br) end();
    line += r.text.length * p.size * s * (r.rel ?? 1) * charW({ ...p, bold: p.bold || r.bold });
  }
  end();
  return lines;
}
const paraH = (p: Para, w: number, s: number) =>
  paraLines(p, w, s) * p.size * s * p.lh + iconRoom(p, s);
/** A paragraph's words set on one line (px, at scale 1), as paraLines reckons them. */
const paraW = (p: Para): number =>
  p.runs.reduce(
    (a, r) => a + r.text.length * p.size * (r.rel ?? 1) * charW({ ...p, bold: p.bold || r.bold }),
    0
  ) + (p.lead ? (p.lead.mono ? 48 : 22) : 0);

/**
 * Where a paragraph's first words start in a box `w` wide (from its left): after its lead ("01", a bullet), and, set
 * centred or right, its first line's estimated width in from the side (a leading shape is drawn there).
 */
function paraStart(
  p: Pick<Para, "runs" | "size" | "lead" | "align" | "bold" | "mono" | "caps">,
  w: number,
  s: number
) {
  // The lead ends in a tab, and no stops are set: its words start at the first default stop (an inch) past it.
  const leadW = p.lead
    ? p.lead.text.length *
      (p.lead.mono ? 13 : p.size) *
      s *
      charW({ mono: p.lead.mono, bold: !p.lead.mono })
    : 0;
  const lead = p.lead ? Math.ceil((leadW + 1) / PX_PER_IN) * PX_PER_IN : 0;
  if (!p.align || p.align === "left") return lead;
  const room = Math.max(20, w - lead);
  let line = 0;
  for (const r of p.runs) {
    if (r.br) break;
    line += r.text.length * p.size * s * (r.rel ?? 1) * charW({ ...p, bold: p.bold || r.bold });
  }
  const free = Math.max(0, room - Math.min(room, line));
  return lead + (p.align === "center" ? free / 2 : free);
}

function tableCols(b: Extract<Block, { k: "table" }>): number[] {
  const n = Math.max(b.head?.length ?? 0, ...b.rows.map((r) => r.cells.length), 1);
  const len = Array.from({ length: n }, (_, i) =>
    Math.max(
      4,
      ...[b.head?.[i], ...b.rows.map((r) => r.cells[i])].map((c) =>
        Math.min(40, c ? c.runs.reduce((a, r) => a + r.text.length, 0) : 0)
      )
    )
  );
  const sum = len.reduce((a, x) => a + x, 0);
  return len.map((x) => x / sum);
}
const cellLines = (c: Cell | undefined, w: number, size: number) =>
  c
    ? Math.max(
        1,
        Math.ceil(
          (c.runs.reduce((a, r) => a + r.text.length, 0) * size * 0.5) / Math.max(20, w - 20)
        )
      )
    : 1;

function tableRowHs(b: Extract<Block, { k: "table" }>, w: number, s: number): number[] {
  const cols = tableCols(b);
  const rowH = (cells: Cell[], size: number) =>
    Math.max(...cols.map((f, i) => cellLines(cells[i], f * w, size * s))) * size * s * 1.4 + 16 * s;
  return [...(b.head ? [rowH(b.head, 11)] : []), ...b.rows.map((r) => rowH(r.cells, 15))];
}

function heightOf(b: Block, w: number, s: number): number {
  switch (b.k) {
    case "text":
      return (
        b.paras.reduce((a, p) => a + paraH(p, w, s), 0) +
        Math.max(0, b.paras.length - 1) * b.gap * s
      );
    case "table":
      return tableRowHs(b, w, s).reduce((a, x) => a + x, 0);
    case "chart":
    case "picture":
      return b.h * s;
    case "icon":
      return ICON_PX * s;
    case "rule":
      return 1;
    case "rule2":
      return 5;
    case "chevs":
      return (
        20 * s +
        Math.max(0, ...b.steps.map((x) => paraH(x.para, Math.max(60, w / b.steps.length - 40), s)))
      );
    case "box": {
      const [t, r, bt, l] = b.pad.map((x) => x * s) as [number, number, number, number];
      const inner = w - l - r;
      if (b.dir === "h") {
        const ws = widthsOf(b, inner, s);
        return t + bt + Math.max(0, ...b.kids.map((k, i) => heightOf(k, ws[i]!, s)));
      }
      return (
        t +
        bt +
        b.kids.reduce((a, k) => a + heightOf(k, inner, s), 0) +
        Math.max(0, b.kids.length - 1) * b.gap * s
      );
    }
  }
}

function widthsOf(b: Extract<Block, { k: "box" }>, inner: number, s: number): number[] {
  const weights = b.kids.map((_, i) => b.weights[i] ?? 1);
  const total = weights.reduce((a, x) => a + x, 0) || 1;
  const room = inner - Math.max(0, b.kids.length - 1) * b.gap * s;
  return weights.map((x) => (room * x) / total);
}

/* ── Drawing ───────────────────────────────────────────────────────────────────────────── */

type Rect = { x: number; y: number; w: number; h: number };
/** A chart's picture: the page drawn (PNG) and where the chart sits on it. */
type ChartPicture = { png: Buffer; box: Rect };

type Draw = {
  slide: pptxgenModule.Slide;
  look: Look;
  s: number;
  charts: (ChartPicture | null)[];
  chartAt: number;
  /**
   * The page's charts as code draws them, by chart id, when the kit has their values (29 Nov, PRD 3.5.15): drawn as a
   * native chart in the space kept for it, so a slide laid out from its HTML (one with a picture, or no layout from the
   * renderer) carries editable charts too, never a picture of one.
   */
  native?: (id: string, r: Rect) => El[] | null;
  /** The icons beside a native chart's bar labels, at `r` (W2-B). */
  nativeIcons?: (id: string, r: Rect) => PlacedIcon[];
  /** Where the slide's icons go: drawn as pictures once every slide is drawn (deckPptx). */
  icons?: PlacedIcon[];
};

/** An icon the file draws (W2-B): on its slide, in its box (page px), as a PNG ICON_SCALE times the box (iconPngs). */
type PlacedIcon = { slide?: pptxgenModule.Slide; want: IconWant; box: Rect };

const runsProps = (p: Para, s: number, look: Look) => {
  const out: pptxgenModule.TextProps[] = [];
  const face = (mono?: boolean) => (mono ? look.mono : look.sans);
  const caps = (t: string) => (p.caps ? t.toUpperCase() : t);
  if (p.lead)
    out.push({
      text: `${p.lead.text}\t`,
      options: {
        color: p.lead.color,
        fontFace: face(p.lead.mono),
        fontSize: pt((p.lead.mono ? 13 : p.size) * s),
        bold: !p.lead.mono,
      },
    });
  p.runs.forEach((r, i) => {
    out.push({
      text: caps(r.text),
      options: {
        bold: !!(p.bold || r.bold),
        color: r.color ?? p.color,
        fontFace: p.mono || r.mono ? look.mono : (p.face ?? look.sans),
        // A source number keeps to about its page size (11px, frame.ts .ss-cite), beside a display figure too: PowerPoint
        // sets a superscript at two thirds of the run's size.
        fontSize: pt(r.sup ? Math.min(p.size, 16) * s : p.size * s * (r.rel ?? 1)),
        ...(r.sup ? { superscript: true } : {}),
        ...(r.br && i > 0 ? { softBreakBefore: true } : {}),
      },
    });
  });
  return out;
};

/** A hex colour ("1A2B3C") as the browser writes one, for the placed path's shape drawer. */
const rgbOf = (hex: string) =>
  `rgb(${[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0).join(", ")})`;

/** A shape that leads a paragraph or a cell (W2-C), drawn where its space holds it, as the placed path draws it. */
function leadShape(d: Draw, sh: NonNullable<Run["shape"]>, x: number, y: number, size: number) {
  const box = { x, y, w: size, h: size };
  const c = rgbOf(sh.color);
  placeShape(d.slide, {
    k: "shape",
    form: sh.form,
    box,
    fill: c,
    line: sh.form === "ball" ? { w: 1.5 * d.s, color: c } : null,
    n: sh.n,
    cls: "",
  });
}

function drawText(d: Draw, paras: Para[], gap: number, r: Rect) {
  // W2-B: a paragraph an icon starts is drawn in its own box, the icon placed beside (or over) its words.
  if (paras.some((p) => p.icon)) {
    if (paras.length === 1) return drawIconPara(d, paras[0]!, r);
    return stack(
      d,
      paras.map((p) => ({ k: "text", paras: [p], gap: 0 })),
      r,
      gap * d.s
    );
  }
  let at = r.y;
  for (const p of paras) {
    const sh = p.runs[0]?.shape;
    const size = p.size * d.s * 0.9;
    if (sh)
      leadShape(d, sh, r.x + paraStart(p, r.w, d.s), at + (p.size * d.s * p.lh - size) / 2, size);
    at += paraH(p, r.w, d.s) + gap * d.s;
  }
  const text: pptxgenModule.TextProps[] = [];
  paras.forEach((p, i) => {
    const runs = runsProps(p, d.s, d.look);
    if (!runs.length) return;
    const last = runs[runs.length - 1]!;
    last.options = { ...last.options, breakLine: i < paras.length - 1 };
    runs[0]!.options = {
      ...runs[0]!.options,
      align: p.align ?? "left",
      lineSpacingMultiple: Math.max(0.8, Math.round(p.lh * 0.85 * 100) / 100),
      paraSpaceAfter: i < paras.length - 1 ? pt(gap * d.s) : 0,
      ...(p.lead ? { indentLevel: 0 } : {}),
    };
    text.push(...runs);
  });
  if (!text.length) return;
  d.slide.addText(text, {
    x: inch(r.x),
    y: inch(r.y),
    w: inch(Math.max(r.w, 8)),
    h: inch(Math.max(r.h, 8)),
    margin: 0,
    valign: "top",
    wrap: true,
    fontFace: d.look.sans,
  });
}

function drawTable(d: Draw, b: Extract<Block, { k: "table" }>, r: Rect) {
  const { look, s } = d;
  const col = (n: string) => colorOf(look, n, b.dark);
  const cols = tableCols(b);
  const hs = tableRowHs(b, r.w, s);
  const border = (
    color: string
  ): [
    pptxgenModule.BorderProps,
    pptxgenModule.BorderProps,
    pptxgenModule.BorderProps,
    pptxgenModule.BorderProps,
  ] => [{ type: "none" }, { type: "none" }, { type: "solid", pt: 0.75, color }, { type: "none" }];
  const cell = (c: Cell | undefined, head: boolean, focus: boolean): pptxgenModule.TableCell => ({
    text: c?.runs.length
      ? c.runs.map((x) => ({
          text: head && look.caps ? x.text.toUpperCase() : x.text,
          options: {
            ...(x.color ? { color: x.color } : {}),
            // A figure's source number, as runsProps sets it (a cell's 15px is already under its 16px cap), never bold,
            // as the page draws it in a focus row too (frame.ts .ss-cite).
            ...(x.sup
              ? { bold: false, superscript: true, fontFace: look.mono }
              : { bold: !!x.bold || focus }),
          },
        }))
      : "",
    options: {
      align: c?.num ? "right" : "left",
      valign: "top",
      fontFace: head ? look.mono : look.sans,
      fontSize: pt((head ? 11 : 15) * s),
      color: col(head ? "muted" : focus ? "ink" : "body"),
      border: border(col(head ? "title" : "grid")),
      margin: [pt(6 * s), pt(10 * s), pt(6 * s), pt(10 * s)],
      ...(focus ? { fill: { color: col("tint") } } : {}),
    },
  });
  const width = Math.max(b.head?.length ?? 0, ...b.rows.map((x) => x.cells.length), 1);
  const rows: pptxgenModule.TableRow[] = [
    ...(b.head ? [Array.from({ length: width }, (_, i) => cell(b.head![i], true, false))] : []),
    ...b.rows.map((row) =>
      Array.from({ length: width }, (_, i) => cell(row.cells[i], false, row.focus))
    ),
  ];
  d.slide.addTable(rows, {
    x: inch(r.x),
    y: inch(r.y),
    w: inch(r.w),
    colW: cols.map((f) => inch(f * r.w)),
    rowH: hs.map(inch),
    autoPage: false,
  });
  // A cell's leading shape (a harvey ball), over the table where the cell's space holds it.
  const lines = [
    ...(b.head ? [{ cells: b.head, size: 11 }] : []),
    ...b.rows.map((x) => ({ cells: x.cells, size: 15 })),
  ];
  let y = r.y;
  lines.forEach((line, i) => {
    let x = r.x;
    cols.forEach((f, j) => {
      const c = line.cells[j];
      const sh = c?.runs[0]?.shape;
      const size = line.size * s * 0.9;
      // A number cell is set right: its shape where its words start, within the cell's padding (10 a side).
      const from = c?.num
        ? paraStart({ runs: c.runs, size: line.size, align: "right" }, f * r.w - 20 * s, s)
        : 0;
      if (sh)
        leadShape(d, sh, x + 10 * s + from, y + 6 * s + (line.size * s * 1.2 - size) / 2, size);
      x += f * r.w;
    });
    y += hs[i]!;
  });
}

function drawChart(d: Draw, b: Extract<Block, { k: "chart" }>, r: Rect) {
  const pic = d.charts[d.chartAt++] ?? null;
  const els = b.id ? (d.native?.(b.id, r) ?? null) : null;
  if (els) {
    drawElements(d.slide, els, d.look.sans, { chartXml: true });
    for (const i of d.nativeIcons?.(b.id, r) ?? []) d.icons?.push({ ...i, slide: d.slide });
    return;
  }
  if (pic && pic.box.w > 0 && pic.box.h > 0) {
    // The page's picture, scaled so the chart fits the space kept for it, and cut to the chart.
    const k = Math.min(r.w / pic.box.w, r.h / pic.box.h);
    const w = pic.box.w * k;
    const h = pic.box.h * k;
    d.slide.addImage({
      data: `image/png;base64,${pic.png.toString("base64")}`,
      x: inch(r.x),
      y: inch(r.y + (r.h - h) / 2),
      w: inch(PAGE_W * k),
      h: inch(PAGE_H * k),
      sizing: {
        type: "crop",
        x: inch(pic.box.x * k),
        y: inch(pic.box.y * k),
        w: inch(w),
        h: inch(h),
      },
      altText: b.alt,
    });
    return;
  }
  // No picture: the chart's words, so nothing it said is lost.
  const col = (n: string) => colorOf(d.look, n, b.dark);
  const lines: string[] = [];
  for (const w of b.words) {
    const prev = lines.length - 1;
    // A value goes on its label's line ("China 60%").
    if (prev >= 0 && /^[-−+~<>≈]?[\d.,]+/.test(w) && !/\d$/.test(lines[prev]!))
      lines[prev] += ` ${w}`;
    else if (prev >= 0 && /^[%a-zA-Z]{1,4}$/.test(w) && /\d$/.test(lines[prev]!)) lines[prev] += w;
    else lines.push(w);
  }
  drawText(
    d,
    [
      { runs: [{ text: b.alt }], size: 15, lh: 1.3, color: col("title"), bold: true },
      ...lines.map((t) => ({ runs: [{ text: t }], size: 14, lh: 1.3, color: col("body") })),
    ],
    4,
    r
  );
}

function draw(d: Draw, b: Block, r: Rect) {
  switch (b.k) {
    case "text":
      return drawText(d, b.paras, b.gap, r);
    case "table":
      return drawTable(d, b, r);
    case "chart":
      return drawChart(d, b, r);
    case "picture":
      return drawPicture(d, b, r);
    case "icon":
      d.icons?.push({
        slide: d.slide,
        want: { name: b.name, color: b.color, px: ICON_PX * d.s },
        box: { x: r.x, y: r.y, w: ICON_PX * d.s, h: ICON_PX * d.s },
      });
      return;
    case "rule":
      d.slide.addShape("line", {
        x: inch(r.x),
        y: inch(r.y),
        w: inch(r.w),
        h: 0,
        line: { color: b.color, width: 0.75 },
      });
      return;
    case "rule2":
      for (const y of [r.y, r.y + 4])
        d.slide.addShape("line", {
          x: inch(r.x),
          y: inch(y),
          w: inch(r.w),
          h: 0,
          line: { color: b.color, width: 0.75 },
        });
      return;
    case "chevs":
      return drawChevs(d, b, r);
    case "box": {
      const s = d.s;
      if (b.fill || b.line)
        d.slide.addShape("rect", {
          x: inch(r.x),
          y: inch(r.y),
          w: inch(r.w),
          h: inch(r.h),
          fill: b.fill ? { color: b.fill } : { type: "none" },
          line: b.line ? { color: b.line, width: 0.75 } : { type: "none" },
        });
      if (b.grid)
        placeShape(d.slide, {
          k: "shape",
          form: "grid",
          box: r,
          fill: null,
          line: { w: 1, color: rgbOf(b.grid.color) },
          n: b.grid.n,
          cls: "",
        });
      if (b.edge)
        d.slide.addShape("rect", {
          x: inch(r.x),
          y: inch(r.y),
          w: inch(b.edge.side === "top" ? r.w : b.edge.w),
          h: inch(b.edge.side === "top" ? b.edge.w : r.h),
          fill: { color: b.edge.color },
          line: { type: "none" },
        });
      const [t, rt, bt, l] = b.pad.map((x) => x * s) as [number, number, number, number];
      const inner = { x: r.x + l, y: r.y + t, w: r.w - l - rt, h: r.h - t - bt };
      if (b.dir === "h") {
        const ws = widthsOf(b, inner.w, s);
        let x = inner.x;
        b.kids.forEach((k, i) => {
          // Side by side, every child takes the row's height (as flex stretches it).
          draw(d, k, { x, y: inner.y, w: ws[i]!, h: inner.h });
          x += ws[i]! + b.gap * s;
        });
        return;
      }
      stack(d, b.kids, inner, b.gap * s);
      return;
    }
  }
}

/** The chevron steps' point (frame.ts .ss-chevs --ss-point) and the gap between two steps, px. */
const CHEV_POINT = 18;
const CHEV_GAP = 4;

/** A row of chevron steps: each a chevron (the first a pentagon), its words inside, the steps interlocked. */
function drawChevs(d: Draw, b: Extract<Block, { k: "chevs" }>, r: Rect) {
  const n = b.steps.length;
  if (!n) return;
  const p = CHEV_POINT * d.s;
  const over = p - CHEV_GAP * d.s;
  const w = (r.w + (n - 1) * over) / n;
  b.steps.forEach((step, i) => {
    const x = r.x + i * (w - over);
    placeShape(d.slide, {
      k: "shape",
      form: i ? "chevron" : "pentagon",
      box: { x, y: r.y, w, h: r.h },
      fill: rgbOf(step.on ? b.lit : b.fill),
      line: null,
      n: p,
      cls: "",
    });
    const left = i ? p + 14 * d.s : 16 * d.s;
    drawText(d, [step.para], 0, {
      x: x + left,
      y: r.y + 10 * d.s,
      w: Math.max(8, w - left - p - 8 * d.s),
      h: r.h - 20 * d.s,
    });
  });
}

/**
 * A paragraph an icon starts (W2-B), in boxes of its own so every app draws it alike: its number or bullet; the icon as
 * a picture where the words start; and the words beside it, held off the icon on every line, or (`above`) under it,
 * with the icon on a line of its own beside the number, as the page draws an icon before a list item's heading.
 */
function drawIconPara(d: Draw, p: Para, r: Rect) {
  const { icon, lead: num, ...words } = p;
  const s = d.s;
  const px = ICON_PX * s;
  const x = r.x + leadW(p, s);
  const lineH = p.size * s * p.lh;
  const place = (y: number) =>
    d.icons?.push({
      slide: d.slide,
      want: { name: icon!.name, color: icon!.color, px },
      box: { x, y, w: px, h: px },
    });
  const number = (y: number) => {
    if (num) drawText(d, [{ ...words, runs: [], lead: num }], 0, { ...r, y, h: lineH });
  };
  if (icon!.above) {
    place(r.y);
    number(r.y + (px - lineH) / 2);
    const down = px + (ICON_GAP / 2) * s;
    drawText(d, [words], 0, { x, y: r.y + down, w: r.x + r.w - x, h: r.h - down });
    return;
  }
  // The icon's middle on the first line's middle; that line as tall as the icon when the icon is the taller.
  place(r.y + Math.max(0, (lineH - px) / 2));
  const y = r.y + Math.max(0, (px - lineH) / 2);
  number(y);
  const at = x + iconIndent(p, s);
  drawText(d, [words], 0, { x: at, y, w: r.x + r.w - at, h: r.y + r.h - y });
}

/** Blocks one under another in `r`; room left over goes to the first block that grows (a row, a card, a grid). */
function stack(d: Draw, kids: Block[], r: Rect, gap: number) {
  const hs = kids.map((k) => heightOf(k, r.w, d.s));
  const used = hs.reduce((a, x) => a + x, 0) + Math.max(0, kids.length - 1) * gap;
  const grow = kids.findIndex((k) => k.k === "box" && k.grow);
  if (grow >= 0 && used < r.h) hs[grow]! += r.h - used;
  let y = r.y;
  kids.forEach((k, i) => {
    draw(d, k, { x: r.x, y, w: r.w, h: hs[i]! });
    y += hs[i]! + gap;
  });
}

/** The largest scale (≤ 1, ≥ MIN_SCALE) at which `kids` fit `h` stacked at width `w`. */
function scaleToFit(kids: Block[], w: number, h: number, gap: number): number {
  const need = (s: number) =>
    kids.reduce((a, k) => a + heightOf(k, w, s), 0) + Math.max(0, kids.length - 1) * gap * s;
  let s = 1;
  for (let i = 0; i < 6 && need(s) > h && s > MIN_SCALE; i++)
    s = Math.max(MIN_SCALE, s * Math.min(0.95, h / need(s)));
  return s;
}

/* ── Slides ────────────────────────────────────────────────────────────────────────────── */

const child = (e: Element | null | undefined, pred: (x: Element) => boolean): Element | null => {
  if (!e) return null;
  for (const n of e.children) {
    if (!isEl(n)) continue;
    if (pred(n)) return n;
    const deep = child(n, pred);
    if (deep) return deep;
  }
  return null;
};
const byClass = (e: Element | null | undefined, cls: string) =>
  child(e, (x) => classes(x).has(cls));

function addFoot(d: Draw, section: Element, ctx: Ctx, r: Rect) {
  const foot = byClass(section, "ss-foot");
  if (!foot) return;
  const size = d.look.footSize;
  const p = (e: Element | null, align: "left" | "right"): Para | null =>
    e && textOf(e).trim()
      ? {
          runs: runsOf(e, ctx),
          size,
          lh: 1.35,
          color: colorOf(d.look, "faint", ctx.dark),
          mono: true,
          align,
        }
      : null;
  const scale = d.s;
  d.s = 1;
  d.slide.addShape("line", {
    x: inch(r.x),
    y: inch(r.y),
    w: inch(r.w),
    h: 0,
    line: { color: colorOf(d.look, "grid", ctx.dark), width: 0.75 },
  });
  const src = p(byClass(foot, "ss-source"), "left");
  const page = p(byClass(foot, "ss-page"), "right");
  // The template's logo sits before the page number (addLookLogos): the source line leaves it room.
  const logo = logoIn(foot);
  const logoRoom = logo ? logoFit(logo, LOGO_FOOT).w + FOOT_GAP_PX : 0;
  // fix-1408-followup (S3): the source box is as wide as the screen's source line, the width footOf measures it for
  // (frame.ts footSourceWidthIn); a foot with no page mark (the cover's) gives it the whole width, as the screen does.
  const srcW = (page ? footSourceWidthIn(r.w) : r.w) - logoRoom;
  if (src) drawText(d, [src], 0, { x: r.x, y: r.y + 8, w: srcW, h: r.h - 12 });
  if (page) drawText(d, [page], 0, { x: r.x + r.w - 100, y: r.y + 8, w: 100, h: r.h - 12 });
  d.s = scale;
}

/**
 * A label row's words ("02   Capacity outlook", the deck's marker): mono, in the label's size, the page's numeral in
 * the faint colour with a gap after it. The house frame's addPage and a Style's forms (addFormedPage) set it alike.
 */
function labelRowPara(
  look: Look,
  e: Element,
  ctx: Ctx,
  color: string,
  align: "left" | "right"
): Para {
  return {
    runs: runsOf(e, ctx).map((r, i, all) =>
      i === 0 && all.length > 1 && byClass(e, "ss-n")
        ? { ...r, text: `${r.text}   `, color: colorOf(look, "faint", ctx.dark) }
        : r
    ),
    size: look.labelSize,
    lh: 1.4,
    color,
    mono: true,
    caps: look.caps,
    align,
  };
}

/** W2-A: a page's form as its section's classes name it (frame.ts formClasses); null: the house frame. */
export function formOfSection(
  section: Element
): { frame: "rail" | "band" | "panel"; side: "left" | "right" } | null {
  // A page with no section (sectionOf gives the document) is in the house frame.
  if (!section.attribs) return null;
  const c = classes(section);
  const side = c.has("ss-side-right") ? "right" : "left";
  if (c.has("ss-form-rail")) return { frame: "rail", side };
  if (c.has("ss-form-band")) return { frame: "band", side };
  if (c.has("ss-form-panel")) return { frame: "panel", side };
  return null;
}

/** W2-A: the body's column in a form (its left edge and width; the house frame's SIDE and BODY_W). */
function bodyColumnOf(form: ReturnType<typeof formOfSection>): { x: number; w: number } {
  if (form?.frame === "rail") return { x: RAIL.bodyX, w: RAIL.bodyW };
  if (form?.frame === "panel")
    return { x: form.side === "left" ? PANEL.mainX : SIDE, w: PANEL.mainW };
  return { x: SIDE, w: BODY_W };
}

/** W2-A: a frame part's fill as a colour PowerPoint takes, from the Style's rule for it, else the band colour. */
function frameFill(look: Look, part: FramePart): string {
  const v = look.frames?.[part];
  const ref = v ? /^var\(--([a-z0-9-]+)/.exec(v.trim()) : null;
  if (ref) return colorOf(look, ref[1]!, false);
  return (
    (v && (hexOf(v) ?? hexOf(/(#[0-9a-f]{3,6}|rgba?\([^)]*\))/i.exec(v)?.[1] ?? ""))) ||
    colorOf(look, "band", false)
  );
}

/** An element with only some of its children (the body without a panel's lifted hero). */
const withChildren = (e: Element, kids: ChildNode[]): Element =>
  Object.assign(Object.create(Object.getPrototypeOf(e) as object) as Element, e, {
    children: kids,
  });

/**
 * W2-A: a formed page laid out from its HTML (no layout from the renderer): the frame part drawn as a rectangle in the
 * Style's fill, the label row, the title and the sections in it (the rail, the band) or beside it (the panel), the
 * panel's hero in the panel, and the body in the form's box (frame.ts FORM_GEOMETRY).
 */
function addFormedPage(
  d: Draw,
  section: Element,
  ctx: Ctx,
  form: NonNullable<ReturnType<typeof formOfSection>>
) {
  const { look } = d;
  const onFrame: Ctx = { ...ctx, dark: true };
  const rect = (r: Rect, fill: string) =>
    d.slide.addShape("rect", {
      x: inch(r.x),
      y: inch(r.y),
      w: inch(r.w),
      h: inch(r.h),
      fill: { color: fill },
      line: { color: fill, width: 0 },
    });
  const lab = byClass(section, "ss-lab");
  const marker = byClass(section, "ss-marker");
  const navItems = (byClass(section, "ss-nav")?.children ?? []).filter(isEl);
  const label = (e: Element, c: Ctx, align: "left" | "right" = "left"): Para =>
    labelRowPara(look, e, c, colorOf(look, e === marker ? "faint" : "accent-ink", c.dark), align);
  const navPara = (c: Ctx): Para => ({
    runs: navItems.map((n, i) => ({
      text: `${i ? "   " : ""}${textOf(n).trim()}`,
      color: colorOf(look, classes(n).has("ss-nav-on") ? "title" : "muted", c.dark),
    })),
    size: look.labelSize,
    lh: 1.4,
    color: colorOf(look, "muted", c.dark),
    mono: true,
  });
  const titleEl = child(section, (x) => x.name === "h1" || classes(x).has("ss-title"));
  const titlePara = (c: Ctx, size: number): Para | null =>
    titleEl
      ? {
          runs: runsOf(titleEl, c),
          size,
          lh: 1.12,
          color: colorOf(look, "title", c.dark),
          bold: look.titleWeight >= 600,
          ...(look.title !== look.sans ? { face: look.title } : {}),
        }
      : null;
  const at1 = (fn: () => void) => {
    const scale = d.s;
    d.s = 1;
    fn();
    d.s = scale;
  };

  let body: Rect;
  let foot: Rect;
  const bodyEl = byClass(section, "ss-body");
  const lift = bodyEl ? byClass(bodyEl, "ss-lift") : null;
  if (form.frame === "rail") {
    rect({ x: 0, y: 0, w: RAIL.w, h: PAGE_H }, frameFill(look, "ss-rail"));
    const x = RAIL.padLeft;
    const w = RAIL.innerW;
    const markEl = byClass(section, "ss-rail-mark");
    const numEl = markEl ? byClass(markEl, "ss-rail-n") : null;
    const qEl = markEl ? byClass(markEl, "ss-rail-q") : null;
    at1(() => {
      if (marker) drawText(d, [label(marker, onFrame)], 0, { x, y: RAIL.padTop, w, h: LABEL_ROW });
      // The label row stands in a column, the marker's line over the label's (the label alone at the top).
      if (lab)
        drawText(d, [label(lab, onFrame)], 0, {
          x,
          y: RAIL.padTop + (marker ? LABEL_ROW : 0),
          w,
          h: LABEL_ROW,
        });
      const markY = RAIL.padTop + RAIL.labelH + RAIL.gap;
      if (numEl)
        drawText(
          d,
          [
            {
              runs: [{ text: textOf(numEl).trim() }],
              size: 28,
              lh: 1.4,
              color: colorOf(look, "title", true),
              mono: true,
            },
          ],
          0,
          { x, y: markY, w, h: 40 }
        );
      if (qEl)
        drawText(
          d,
          [
            {
              runs: [{ text: textOf(qEl).trim() }],
              size: 17,
              lh: 24 / 17,
              color: colorOf(look, "ink", true),
            },
          ],
          0,
          { x, y: markY + 40, w, h: RAIL.markH - 40 }
        );
      navItems.forEach((n, i) =>
        drawText(
          d,
          [
            {
              ...navPara(onFrame),
              runs: [
                {
                  text: textOf(n).trim(),
                  color: colorOf(look, classes(n).has("ss-nav-on") ? "title" : "muted", true),
                },
              ],
            },
          ],
          0,
          {
            x,
            y: PAGE_H - RAIL.padTop - (navItems.length - i) * RAIL.navItem + 6,
            w,
            h: RAIL.navItem,
          }
        )
      );
    });
    if (lift) {
      const kids = blocksOf(lift, { ...onFrame, hero: { size: RAIL.heroSize, w: RAIL_LIFT.w } });
      const s = scaleToFit(kids, RAIL_LIFT.w, RAIL_LIFT.h, 12);
      const h = kids.reduce((a, k) => a + heightOf(k, RAIL_LIFT.w, s), 0);
      d.s = s;
      stack(d, kids, { x: RAIL_LIFT.x, y: RAIL_LIFT.y, w: RAIL_LIFT.w, h }, 12 * s);
      d.s = 1;
    }
    // The title stands at the top of the column right of the rail, the body under it.
    const t = titlePara(ctx, look.titleSize);
    const titleH = t ? paraH(t, RAIL.bodyW, 1) : 0;
    if (t) at1(() => drawText(d, [t], 0, { x: RAIL.bodyX, y: PAD_TOP, w: RAIL.bodyW, h: titleH }));
    const y = PAD_TOP + titleH + GAP;
    body = { x: RAIL.bodyX, y, w: RAIL.bodyW, h: Math.max(80, BODY_BOTTOM - y) };
    foot = { x: RAIL.bodyX, y: PAGE_H - FOOT_H, w: RAIL.bodyW, h: FOOT_H };
  } else {
    const panel = form.frame === "panel";
    const { x, w } = bodyColumnOf(form);
    const t = titlePara(form.frame === "band" ? onFrame : ctx, look.titleSize);
    const titleH = t ? paraH(t, w, 1) : 0;
    const band = form.frame === "band";
    const top = band ? BAND.padTop : PAD_TOP;
    const c = band ? onFrame : ctx;
    // The band's title stands under the label row and the sections' line (kept with no sections, frame.ts BAND).
    const titleY = band
      ? top + LABEL_ROW + BAND.navGap + BAND.navH + BAND.gap
      : top + LABEL_ROW + GAP;
    if (band)
      rect(
        { x: 0, y: 0, w: PAGE_W, h: titleY + titleH + BAND.padBottom },
        frameFill(look, "ss-band")
      );
    if (panel) {
      const px = form.side === "left" ? 0 : PAGE_W - PANEL.w;
      rect({ x: px, y: 0, w: PANEL.w, h: PAGE_H }, frameFill(look, "ss-side"));
      at1(() => {
        if (navItems.length)
          drawText(d, [navPara(onFrame)], 0, {
            x: px + PANEL.padX,
            y: PANEL.padY,
            w: PANEL.heroW,
            h: 2 * LABEL_ROW,
          });
      });
      if (lift) {
        const kids = blocksOf(lift, onFrame);
        const s = scaleToFit(kids, PANEL.heroW, PANEL.heroH, 12);
        const h = kids.reduce((a, k) => a + heightOf(k, PANEL.heroW, s), 0);
        d.s = s;
        stack(
          d,
          kids,
          { x: px + PANEL.padX, y: PANEL.heroY + Math.max(0, PANEL.heroH - h), w: PANEL.heroW, h },
          12 * s
        );
        d.s = 1;
      }
    }
    at1(() => {
      // The label row: the label at the left, the deck's marker at the right in a box as wide as its words, a gap
      // between them; the band's sections on their own line under it.
      const markerP = marker ? label(marker, c, "right") : null;
      const markerW = markerP ? Math.min(Math.ceil(paraW(markerP)) + 8, Math.floor(w / 2)) : 0;
      if (lab)
        drawText(d, [label(lab, c)], 0, {
          x,
          y: top + 4,
          w: w - (markerP ? markerW + LABEL_GAP : 0),
          h: LABEL_ROW,
        });
      if (markerP)
        drawText(d, [markerP], 0, { x: x + w - markerW, y: top + 4, w: markerW, h: LABEL_ROW });
      if (band && navItems.length)
        drawText(d, [navPara(c)], 0, {
          x,
          y: top + LABEL_ROW + BAND.navGap,
          w,
          h: BAND.navH,
        });
      d.slide.addShape("line", {
        x: inch(x),
        y: inch(top + LABEL_ROW),
        w: inch(w),
        h: 0,
        line: { color: colorOf(look, "grid", c.dark), width: 0.75 },
      });
      if (t) drawText(d, [t], 0, { x, y: titleY, w, h: titleH });
    });
    const y = titleY + titleH + (band ? BAND.padBottom + BAND.below : GAP);
    body = { x, y, w, h: Math.max(80, BODY_BOTTOM - y) };
    foot = { x, y: PAGE_H - FOOT_H, w, h: FOOT_H };
  }
  if (bodyEl) {
    const rest = lift
      ? withChildren(
          bodyEl,
          bodyEl.children.filter((n) => n !== lift)
        )
      : bodyEl;
    const kids = blocksOf(rest, ctx);
    d.s = scaleToFit(kids, body.w, body.h, 16);
    stack(d, kids, body, 16 * d.s);
    d.s = 1;
  }
  addFoot(d, section, ctx, foot);
}

function addPage(d: Draw, section: Element, ctx: Ctx) {
  const form = formOfSection(section);
  if (form) {
    addFormedPage(d, section, ctx, form);
    return;
  }
  const { look } = d;
  const col = (n: string) => colorOf(look, n, ctx.dark);
  // The label row: "02  Capacity outlook" on the left, the deck's marker on the right, a hairline under it.
  const lab = byClass(section, "ss-lab");
  const marker = byClass(section, "ss-marker");
  const labelPara = (e: Element, color: string, align: "left" | "right"): Para =>
    labelRowPara(look, e, ctx, color, align);
  if (lab)
    drawText(d, [labelPara(lab, col("accent-ink"), "left")], 0, {
      x: SIDE,
      y: PAD_TOP + 4,
      w: 700,
      h: LABEL_ROW,
    });
  if (marker)
    drawText(d, [labelPara(marker, col("faint"), "right")], 0, {
      x: SIDE + 700,
      y: PAD_TOP + 4,
      w: BODY_W - 700,
      h: LABEL_ROW,
    });
  // W3-A: a kit's double rule (frame.ts MAST_RULE, Ledger's masthead) stands in the hairline's place: two lines.
  if (byClass(section, "ss-mast"))
    for (const y of [MAST_RULE.top, MAST_RULE.top + MAST_RULE.h - 1])
      d.slide.addShape("line", {
        x: inch(SIDE),
        y: inch(y),
        w: inch(BODY_W),
        h: 0,
        line: { color: col("title"), width: 0.75 },
      });
  else if (lab || marker)
    d.slide.addShape("line", {
      x: inch(SIDE),
      y: inch(PAD_TOP + LABEL_ROW),
      w: inch(BODY_W),
      h: 0,
      line: { color: col("grid"), width: 0.75 },
    });

  // The title.
  let y = PAD_TOP + (lab || marker ? LABEL_ROW : 0) + GAP;
  const title = child(section, (x) => x.name === "h1" || classes(x).has("ss-title"));
  if (title) {
    const p: Para = {
      runs: runsOf(title, ctx),
      size: look.titleSize,
      lh: 1.12,
      color: col("title"),
      bold: look.titleWeight >= 600,
      ...(look.title !== look.sans ? { face: look.title } : {}),
    };
    const h = paraH(p, BODY_W, 1);
    const scale = d.s;
    d.s = 1;
    drawText(d, [p], 0, { x: SIDE, y, w: BODY_W, h });
    d.s = scale;
    y += h + GAP;
  }

  // The body, set smaller when it would not fit above the footer.
  const body = byClass(section, "ss-body");
  if (body) {
    const kids = blocksOf(body, ctx);
    const h = Math.max(80, BODY_BOTTOM - y);
    d.s = scaleToFit(kids, BODY_W, h, 16);
    stack(d, kids, { x: SIDE, y, w: BODY_W, h }, 16 * d.s);
    d.s = 1;
  }
  addFoot(d, section, ctx, { x: SIDE, y: PAGE_H - FOOT_H, w: BODY_W, h: FOOT_H });
}

/** A variant cover's title as the page sets it: its size for its length (cover-forms.ts coverTitleClass). */
function coverTitlePara(e: Element, ctx: Ctx, g: CoverGeometry, align: Para["align"]): Para {
  const { look } = ctx;
  const c = classes(e);
  const long = c.has("ss-long");
  return {
    runs: runsOf(e, ctx),
    size: (c.has("ss-xlong") ? g.title[2] : undefined) ?? g.title[long ? 1 : 0],
    lh: long ? 1.06 : 1.02,
    color: colorOf(look, "title", ctx.dark),
    bold: look.titleWeight >= 600,
    align,
    ...(look.title !== look.sans ? { face: look.title } : {}),
  };
}

/** For tests: a variant cover's title as this file sets it: the height its words need, and its box's (px). */
export function coverTitleFit(html: string, css: string): { need: number; box: number } | null {
  const doc = parseDocument(html, { decodeEntities: true });
  const section = child(doc as unknown as Element, (x) => classes(x).has("ss-cover"));
  const v = section ? coverVariantOf(section) : undefined;
  const e = byClass(section, "ss-cv-title");
  if (!v || !e) return null;
  const g = COVER_GEOMETRY[v];
  const spot = g.parts.title!;
  const p = coverTitlePara(e, { look: lookOf(css), dark: true }, g, spot.align ?? "left");
  return { need: paraH(p, spot.w, 1), box: spot.h };
}

/**
 * A cover in a Style's variant (W2-C), from its HTML: what the variant draws behind the words (cover-forms.ts
 * COVER_GEOMETRY, the boxes the page's CSS places them in), then each part the page holds, in its box.
 */
function addCoverVariant(d: Draw, section: Element, ctx: Ctx, v: CoverVariant) {
  const { look } = d;
  const g = COVER_GEOMETRY[v];
  const tone = (t: string) => colorOf(look, t, false);
  const rect = (r: Rect, fill: string) =>
    d.slide.addShape("rect", {
      x: inch(r.x),
      y: inch(r.y),
      w: inch(Math.max(0.5, r.w)),
      h: inch(Math.max(0.5, r.h)),
      fill: { color: fill },
      line: { type: "none" },
    });
  if (g.dark) rect({ x: 0, y: 0, w: PAGE_W, h: PAGE_H }, tone("d-ground"));
  g.decor.forEach((dc, i) => {
    if (!byClass(section, `ss-cv-d${i}`)) return;
    const c = tone(dc.tone);
    if (dc.k === "panel" || dc.k === "hrule" || dc.k === "vrule") rect(dc.r, c);
    else if (dc.k === "box") {
      rect(dc.r, tone("panel"));
      rect({ ...dc.r, h: 4 }, c);
    } else if (dc.k === "rule2") draw(d, { k: "rule2", color: c }, dc.r);
    else
      placeShape(d.slide, {
        k: "shape",
        form: dc.k,
        box: dc.r,
        fill: dc.k === "circle" ? rgbOf(c) : null,
        line: dc.k === "grid" ? { w: 1, color: rgbOf(c) } : null,
        n: dc.n ?? 0,
        cls: "",
      });
  });
  for (const part of COVER_PARTS) {
    const spot = g.parts[part];
    const e = spot ? byClass(section, `ss-cv-${part}`) : null;
    if (!spot || !e) continue;
    const on: Ctx = spot.dark || g.dark ? { ...ctx, dark: true } : ctx;
    const col = (n: string) => colorOf(look, n, on.dark);
    const r: Rect = spot.rule
      ? { x: spot.x, y: spot.y + 15, w: spot.w, h: spot.h - 15 }
      : { x: spot.x, y: spot.y, w: spot.w, h: spot.h };
    if (spot.rule) rect({ x: spot.x, y: spot.y, w: spot.w, h: 3 }, col("title"));
    const align = spot.align ?? "left";
    const placed = (kids: Block[], gap: number) => {
      const need = kids.reduce((a, k) => a + heightOf(k, r.w, 1), 0) + (kids.length - 1) * gap;
      const y =
        spot.v === "bottom"
          ? r.y + Math.max(0, r.h - need)
          : spot.v === "center"
            ? r.y + Math.max(0, (r.h - need) / 2)
            : r.y;
      stack(d, kids, { x: r.x, y, w: r.w, h: Math.min(r.h, need) }, gap);
    };
    if (part === "title") {
      const p = coverTitlePara(e, on, g, align);
      placed([{ k: "text", paras: [p], gap: 0 }], 0);
    } else if (part === "meta" || part === "contents") {
      const items = e.children.filter((n): n is Element => isEl(n));
      const paras: Para[] =
        part === "contents"
          ? items.map((li, i) => ({
              runs: runsOf(li, on),
              size: 16,
              lh: 1.3,
              color: col("ink"),
              lead: { text: String(i + 1).padStart(2, "0"), color: col("accent-ink"), mono: true },
            }))
          : items.map((n) =>
              n.name === "dt"
                ? {
                    runs: runsOf(n, on),
                    size: 11,
                    lh: 1.4,
                    color: col("faint"),
                    mono: true,
                    caps: look.caps,
                  }
                : { runs: runsOf(n, on), size: 15, lh: 1.4, color: col("ink") }
            );
      if (part === "meta") rect({ x: r.x, y: r.y, w: r.w, h: 1 }, col("grid"));
      if (!spot.row && part === "contents") {
        placed([{ k: "text", paras, gap: 12 }], 0);
        continue;
      }
      if (!spot.row) {
        // The meta rows as the page sets them: each label beside its value, a row under another.
        let y = r.y + 12;
        for (let i = 0; i + 1 < paras.length; i += 2) {
          const h = Math.max(paraH(paras[i]!, 110, 1), paraH(paras[i + 1]!, r.w - 130, 1));
          drawText(d, [paras[i]!], 0, { x: r.x, y: y + 3, w: 110, h });
          drawText(d, [paras[i + 1]!], 0, { x: r.x + 130, y, w: r.w - 130, h });
          y += h + 12;
        }
        continue;
      }
      // Across the box: each item (a contents line, a meta row's label over its value) a column of its own.
      const groups: Para[][] =
        part === "contents"
          ? paras.map((p) => [p])
          : paras.flatMap((p, i) => (i % 2 ? [] : [[p, ...(paras[i + 1] ? [paras[i + 1]!] : [])]]));
      const w = (r.w - (groups.length - 1) * 24) / Math.max(1, groups.length);
      groups.forEach((paras, i) =>
        drawText(d, paras, 4, { x: r.x + i * (w + 24), y: r.y + 10, w, h: r.h - 10 })
      );
    } else if (part === "foot") {
      rect({ x: r.x, y: r.y, w: r.w, h: 1 }, col("grid"));
      const src = byClass(e, "ss-source");
      if (src)
        drawText(
          d,
          [
            {
              runs: runsOf(src, on),
              size: look.footSize,
              lh: 1.35,
              color: col("faint"),
              mono: true,
            },
          ],
          0,
          { x: r.x, y: r.y + 8, w: r.w, h: r.h - 8 }
        );
    } else {
      const b =
        part === "hero" ? blockOf(e, on) : { k: "text" as const, paras: [paraOf(e, on)], gap: 0 };
      if (!b) continue;
      if (part === "hero" && g.heroUnit) {
        // The value's unit in the variant's own colour, as the page sets it (cover-forms.ts heroUnit): paraOf set it
        // in the accent; a unit in the label keeps the label's colour.
        const unit = colorOf(look, g.heroUnit, false);
        const accent = colorOf(look, "accent", on.dark);
        const recolour = (x: Block): void => {
          if (x.k === "text")
            for (const p of x.paras)
              for (const r of p.runs) if (r.rel && r.color === accent) r.color = unit;
          if (x.k === "box") x.kids.forEach(recolour);
        };
        recolour(b);
      }
      if (b.k === "text") for (const p of b.paras) p.align = align;
      placed([b], 0);
    }
  }
}

/** The variant a cover's section is drawn in (its `ss-cover-v-<variant>` class), if any. */
const coverVariantOf = (section: Element): CoverVariant | undefined =>
  [...classes(section)].map((c) => /^ss-cover-v-([a-z]+)$/.exec(c)?.[1]).find(isCoverVariant);

function addCover(d: Draw, section: Element, ctx: Ctx) {
  const variant = coverVariantOf(section);
  if (variant) {
    addCoverVariant(d, section, ctx, variant);
    return;
  }
  const { look } = d;
  const split = (PAGE_W * 7) / 12;
  const main = byClass(section, "ss-cover-main");
  const side = byClass(section, "ss-cover-side");
  d.slide.addShape("rect", {
    x: 0,
    y: 0,
    w: inch(split),
    h: inch(PAGE_H),
    fill: { color: colorOf(look, "d-ground", false) },
    line: { type: "none" },
  });
  // The cover's picture, full-bleed behind its words, under the ground's colour at the page's own strength.
  const coverPic = main ? byClass(main, "ss-picture-cover") : null;
  if (coverPic) {
    const b = pictureOf(coverPic, ctx) as Extract<Block, { k: "picture" }>;
    if (b.data) {
      drawPicture(d, b, { x: 0, y: 0, w: split, h: PAGE_H });
      d.slide.addShape("rect", {
        x: 0,
        y: 0,
        w: inch(split),
        h: inch(PAGE_H),
        fill: { color: colorOf(look, "d-ground", false), transparency: 20 },
        line: { type: "none" },
      });
    }
  }
  if (main) {
    const dark: Ctx = { ...ctx, dark: true };
    const date = byClass(main, "ss-date");
    const kids: Block[] = [];
    for (const n of main.children) {
      if (!isEl(n) || n === date || n === coverPic) continue;
      const c = classes(n);
      if (n.name === "h1" || c.has("ss-title")) {
        kids.push({
          k: "text",
          gap: 0,
          paras: [
            {
              runs: runsOf(n, dark),
              size: c.has("ss-long") ? 44 : 60,
              lh: 1.06,
              color: colorOf(look, "title", true),
              bold: look.titleWeight >= 600,
              ...(look.title !== look.sans ? { face: look.title } : {}),
            },
          ],
        });
        continue;
      }
      const b = blockOf(n, dark);
      if (b) kids.push(b);
    }
    const r = { x: 64, y: 64, w: split - 64 - 56, h: PAGE_H - 64 - 96 };
    d.s = scaleToFit(kids, r.w, r.h, 22);
    const need = kids.reduce((a, k) => a + heightOf(k, r.w, d.s), 0) + (kids.length - 1) * 22 * d.s;
    // Centred down the panel, as the page sets it.
    stack(
      d,
      kids,
      { ...r, y: r.y + Math.max(0, (r.h - need) / 2), h: Math.min(r.h, need) },
      22 * d.s
    );
    d.s = 1;
    if (date)
      drawText(d, [paraOf(date, dark)], 0, { x: 64, y: PAGE_H - 40 - 18, w: split - 120, h: 18 });
  }
  if (side) {
    const r = { x: split + 48, y: 64, w: PAGE_W - split - 96, h: PAGE_H - 64 - 28 };
    const foot = byClass(side, "ss-foot");
    const meta = byClass(side, "ss-meta");
    const top = side.children.filter((n): n is Element => isEl(n) && n !== foot && n !== meta);
    const kids = top.map((n) => blockOf(n, ctx)).filter((b): b is Block => !!b);
    if (kids.length) stack(d, kids, { ...r, h: 300 }, 28);
    if (meta) {
      // The meta rows (For, Scope, Made on, Sources): a two-column table with no rules, at the bottom.
      const rows: pptxgenModule.TableRow[] = [];
      let dt: string | null = null;
      for (const n of meta.children) {
        if (!isEl(n)) continue;
        if (n.name === "dt") dt = clean(squash(textOf(n))).trim();
        else if (n.name === "dd") {
          rows.push([
            {
              text: look.caps ? (dt ?? "").toUpperCase() : (dt ?? ""),
              options: {
                fontFace: look.mono,
                fontSize: pt(11),
                color: colorOf(look, "faint", false),
              },
            },
            {
              text: clean(squash(textOf(n))).trim(),
              options: {
                fontFace: look.sans,
                fontSize: pt(15),
                color: colorOf(look, "ink", false),
              },
            },
          ]);
          dt = null;
        }
      }
      if (rows.length) {
        const rowH = 34;
        const y = r.y + r.h - (foot ? 60 : 0) - rows.length * rowH;
        d.slide.addShape("line", {
          x: inch(r.x),
          y: inch(y - 12),
          w: inch(r.w),
          h: 0,
          line: { color: colorOf(look, "grid", false), width: 0.75 },
        });
        d.slide.addTable(rows, {
          x: inch(r.x),
          y: inch(y),
          w: inch(r.w),
          colW: [inch(110), inch(r.w - 110)],
          rowH: rows.map(() => inch(rowH)),
          border: { type: "none" },
          margin: 0,
          autoPage: false,
        });
      }
    }
    if (foot) addFoot(d, side, ctx, { x: r.x, y: PAGE_H - 28 - 52, w: r.w, h: 52 });
  }
}

/** One slide of the deck, from its page HTML. */
/* ── The template's logo ───────────────────────────────────────────────────────────────── */

/** Where the page draws a look's logo (template-to-look.ts LOGO_CSS): the cover's corner, and the foot. */
const LOGO_COVER = { x: 64, y: 40, w: 200, h: 56 };
const LOGO_FOOT = { w: 96, h: 22 };
/** The gap between the foot's parts (frame.ts FOOT_GAP). */
const FOOT_GAP_PX = 32;

type LookLogo = { data: string; w: number; h: number };

/** A PNG data: URI's size in pixels (its IHDR), or null when it is not one. */
function pngSize(uri: string): { w: number; h: number } | null {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(uri);
  if (!m) return null;
  const head = Buffer.from(m[1]!.slice(0, 44), "base64");
  if (head.length < 24 || head.toString("latin1", 12, 16) !== "IHDR") return null;
  const w = head.readUInt32BE(16);
  const h = head.readUInt32BE(20);
  return w > 0 && h > 0 ? { w, h } : null;
}

/** The look's logo the page draws inside `within` (an element: the cover's main panel, or the foot), or null. */
function logoIn(within: Element | null | undefined): LookLogo | null {
  return logoOf(
    within ? child(within, (x) => x.name === "img" && classes(x).has("ss-look-logo")) : null
  );
}

/** The look's logo an `<img class="ss-look-logo">` holds (a PNG data: URI), or null. */
function logoOf(img: Element | null | undefined): LookLogo | null {
  const src = img?.attribs.src ?? "";
  const size = pngSize(src);
  return size ? { data: src.slice(5), ...size } : null;
}

/** The logo's size inside a box of `max`, kept to its own proportions (never enlarged past its pixels). */
function logoFit(logo: LookLogo, max: { w: number; h: number }): { w: number; h: number } {
  const k = Math.min(max.w / logo.w, max.h / logo.h, 1);
  return { w: logo.w * k, h: logo.h * k };
}

function drawLogo(slide: pptxgenModule.Slide, logo: LookLogo, r: Rect) {
  slide.addImage({
    data: logo.data,
    x: inch(r.x),
    y: inch(r.y),
    w: inch(r.w),
    h: inch(r.h),
    altText: "Logo",
  });
}

/**
 * The template's logo where the page draws it (staging walk 26 Nov: it was on screen and in the PDF, never in the
 * PPTX): at the cover's top left, and in the foot just before the page number. `pageAt`: the page number's left edge
 * (px), where the page's layout placed it; else the HTML layout's. A deck with no logo draws exactly as before.
 */
function addLookLogos(slide: pptxgenModule.Slide, section: Element, pageAt?: number | null) {
  // A cover variant's logo: at its variant's spot, fitted, set to the spot's side (cover-forms.ts).
  const variant = coverVariantOf(section);
  if (variant) {
    const spot = COVER_GEOMETRY[variant].logo;
    const img = section.children.find(
      (n): n is Element => isEl(n) && n.name === "img" && classes(n).has("ss-look-logo")
    );
    const logo = logoOf(img);
    if (!logo) return;
    const size = logoFit(logo, spot);
    const x =
      spot.align === "right"
        ? spot.x + spot.w - size.w
        : spot.align === "center"
          ? spot.x + (spot.w - size.w) / 2
          : spot.x;
    drawLogo(slide, logo, { x, y: spot.y + (spot.h - size.h) / 2, ...size });
    return;
  }
  const main = byClass(section, "ss-cover-main");
  const cover = logoIn(main);
  if (cover)
    drawLogo(slide, cover, { x: LOGO_COVER.x, y: LOGO_COVER.y, ...logoFit(cover, LOGO_COVER) });
  const foot = byClass(section, "ss-foot");
  const inFoot = logoIn(foot);
  if (!inFoot) return;
  const size = logoFit(inFoot, LOGO_FOOT);
  const right = (pageAt ?? PAGE_W - SIDE - FOOT_PAGE_W) - FOOT_GAP_PX / 2;
  drawLogo(slide, inFoot, {
    x: right - size.w,
    y: PAGE_H - FOOT_H / 2 - size.h / 2,
    ...size,
  });
}

/** The page number's room at the foot's right (the HTML layout's, addFoot). */
const FOOT_PAGE_W = 100;

/** A page's HTML as the element its parts are read from (its section, else the document). */
function sectionOf(html: string): Element {
  const doc = parseDocument(html, { decodeEntities: true });
  return (
    child(doc as unknown as Element, (x) => classes(x).has("ss-slide")) ??
    (doc as unknown as Element)
  );
}

function addSlide(
  pptx: PptxGenJS,
  look: Look,
  html: string,
  charts: (ChartPicture | null)[],
  pictures?: Readonly<Record<string, SimplePicture>>,
  native?: Draw["native"],
  icons?: Pick<Draw, "icons" | "nativeIcons">
): pptxgenModule.Slide {
  const doc = parseDocument(html, { decodeEntities: true });
  const section =
    child(doc as unknown as Element, (x) => classes(x).has("ss-slide")) ??
    (doc as unknown as Element);
  const c = classes(section);
  const dark = c.has("ss-ground-dark");
  const slide = pptx.addSlide();
  slide.background = { color: colorOf(look, dark ? "d-ground" : "ground", false) };
  const d: Draw = {
    slide,
    look,
    s: 1,
    charts,
    chartAt: 0,
    ...(native ? { native } : {}),
    ...icons,
  };
  const ctx: Ctx = { look, dark, ...(pictures ? { pictures } : {}) };
  if (c.has("ss-cover")) addCover(d, section, ctx);
  else addPage(d, section, ctx);
  addLookLogos(slide, section);
  return slide;
}

/* ── The deck ──────────────────────────────────────────────────────────────────────────── */

const HAS_CHART = /data-chart=/;

/**
 * Each slide's charts as pictures, in the order the page has them: the renderer draws the pages that have charts and
 * measures where each chart is. Null for a slide whose pictures can't be had (no renderer, down, a count that does not
 * match): its charts are then their words. Used when the pages are laid out from their HTML alone (no /layout answer).
 */
async function chartPictures(
  deck: Pick<SimpleDeck, "css" | "slides">,
  opts: DeckPptxOptions
): Promise<(ChartPicture | null)[][]> {
  const out: (ChartPicture | null)[][] = deck.slides.map(() => []);
  const at = deck.slides.flatMap((s, i) => (HAS_CHART.test(s.html) ? [i] : []));
  if (!at.length) return out;
  const { render = renderSlides, measure = measureSlides, ...renderOpts } = opts;
  const pages = { css: deck.css, slides: at.map((i) => ({ html: deck.slides[i]!.html })) };
  const [pngs, boxes] = await Promise.all([render(pages, renderOpts), measure(pages, renderOpts)]);
  if (!pngs || !boxes || pngs.length !== at.length || boxes.length !== at.length) {
    renderOpts.log?.("deck pptx: charts as words (no renderer)", { slides: at.length });
    return out;
  }
  at.forEach((i, k) => {
    const html = deck.slides[i]!.html;
    const count = (html.match(/data-chart=/g) ?? []).length;
    const found: SlideBoxes["charts"] = boxes[k]!.charts;
    if (found.length === count) out[i] = found.map((c) => ({ png: pngs[k]!.png, box: c.box }));
  });
  return out;
}

export type DeckPptxOptions = RenderOptions & {
  /** The renderer calls (tests pass stubs). */
  render?: typeof renderSlides;
  measure?: typeof measureSlides;
  layout?: typeof layoutSlides;
  /**
   * The deck's kit (a v2 deck's frozen material): with it each chart is a native chart with the values the page drew,
   * and each slide's notes list every source it stands for. Without it a chart is a picture of the page's drawing.
   */
  kit?: SlideKit | null;
  /**
   * The palette of the look the deck is drawn in, when the caller has it (a Bench look's: its `series`, its accent,
   * band and tint), for the file's theme colours. Without it the kit's look's palette, with the deck's own stylesheet
   * colours over it. Native charts are drawn in the kit's palette either way, as the page draws them.
   */
  palette?: DesignPalette | null;
};

type DeckIn = Pick<SimpleDeck, "css" | "slides" | "title"> & Partial<SimpleDeck>;

/**
 * The deck as code draws it again from the kit: each page as assembled (its charts' values, its sources), by slide id,
 * and the deck's source numbers; null when it can't.
 */
function assembledOf(
  deck: DeckIn,
  kit: SlideKit | null | undefined,
  log?: RenderOptions["log"]
): Pick<Rebuilt, "pages" | "numbers" | "sources"> | null {
  if (!kit || deck.kind !== "simpleslides" || deck.v !== 2) return null;
  try {
    return rebuildDeck(deck as SimpleDeck, kit);
  } catch (e) {
    log?.("deck pptx: charts as pictures (the deck can't be drawn again)", {
      error: (e as Error).message,
    });
    return null;
  }
}

/**
 * A slide's notes: every source it stands for, one a line, with its address when it has one, each by its deck number
 * (the one its foot and superscripts print; W1-D), in number order. A deck drawn before it was numbered: 1, 2, 3.
 */
function notesOf(
  a: Assembled | undefined,
  page: DrawnPage | null,
  numbers?: ReadonlyMap<string, number>
): string {
  if (a?.sourceList.length) {
    // A numbered deck numbers every source it cites (deck.ts rebuildAs); 1, 2, 3 only for a deck that isn't.
    const n = (s: SourceRef, i: number) => (numbers ? (numbers.get(s.key) ?? 0) : i + 1);
    return [
      "Sources",
      ...a.sourceList
        .map((s, i) => ({ s, n: n(s, i) }))
        .sort((x, z) => x.n - z.n)
        .map(({ s, n }) => `${n}. ${s.full ?? s.name}${s.url ? ` (${s.url})` : ""}`),
    ].join("\n");
  }
  const foot = page?.items.find((x) => x.k === "text" && x.role === "source") as
    | LayoutText
    | undefined;
  const line = foot?.runs
    .map((r) => r.text)
    .join("")
    .trim();
  return line ? `Sources\n${line}` : "";
}

/**
 * A chart's picture: the page's drawing, cut to the chart's box, at the chart's place. pptxgenjs sets a cropped picture's
 * frame at `x`/`y` with the crop's size (w/h are the whole picture's, which the crop is cut from), so `x`/`y` are the
 * chart's: at 0,0 the picture sat in the slide's corner, its page ground over the title (27 Nov walk).
 */
function pictureChart(slide: pptxgenModule.Slide, png: Buffer, box: SlideRect, alt: string) {
  slide.addImage({
    data: `image/png;base64,${png.toString("base64")}`,
    x: inch(box.x),
    y: inch(box.y),
    w: inch(PAGE_W),
    h: inch(PAGE_H),
    sizing: { type: "crop", x: inch(box.x), y: inch(box.y), w: inch(box.w), h: inch(box.h) },
    altText: alt,
  });
}

/** The charts of a page's HTML, in order, read as blocks (their titles and words, for a chart with no picture). */
function chartBlocksOf(html: string, look: Look, dark: boolean): Extract<Block, { k: "chart" }>[] {
  const doc = parseDocument(html, { decodeEntities: true });
  const out: Extract<Block, { k: "chart" }>[] = [];
  const walk = (n: ChildNode) => {
    if (!isEl(n)) return;
    if (n.attribs["data-chart"] !== undefined) {
      out.push(chartOf(n, { look, dark }) as Extract<Block, { k: "chart" }>);
      return;
    }
    n.children.forEach(walk);
  };
  (doc.children as ChildNode[]).forEach(walk);
  return out;
}

const MASTER = {
  page: "Simpleslides page",
  dark: "Simpleslides page (dark)",
  cover: "Simpleslides cover",
};

/** W2-A: a formed page's master key ("rail", "band", "panel left"), from its HTML; null: the house frame. */
function formKeyOf(html: string): string | null {
  const f = formOfSection(sectionOf(html));
  return f ? (f.frame === "panel" ? `panel ${f.side}` : f.frame) : null;
}

/** A page's master: its ground's, and in a Style's form the form's own (its title placeholder where that form sets it). */
function masterOf(page: DrawnPage, form: string | null): string {
  if (page.cover) return MASTER.cover;
  const base = page.dark ? MASTER.dark : MASTER.page;
  return form ? `${base} (${form})` : base;
}

/**
 * The deck's slide masters: each ground, and a title placeholder where the browser sets the title, in its look. W2-A: a
 * deck in a Style's forms has one more master per form (and ground) its pages use, each with the title where that form
 * sets it; `forms` is each page's form key (formKeyOf), null for the house frame.
 */
function defineMasters(pptx: PptxGenJS, layouts: DrawnPage[], forms: readonly (string | null)[]) {
  const titled = (pages: readonly DrawnPage[], pred: (p: DrawnPage) => boolean) => {
    const ts = pages
      .filter(pred)
      .map(titleOf)
      .filter((t): t is LayoutText => !!t && !!t.runs.length);
    if (!ts.length) return null;
    const t = ts[0]!;
    const h = Math.max(...ts.map((x) => x.box.h));
    const f = t.runs[0]!.font;
    return {
      placeholder: {
        options: {
          name: "title",
          type: "title",
          x: inchOf(t.box.x),
          y: inchOf(t.box.y),
          w: inchOf(t.box.w + 1),
          h: inchOf(h + 2),
          margin: 0,
          valign: "top",
          fontFace: f.family,
          fontSize: ptOf(f.size),
          color: colourOf(f.color).hex,
          bold: f.weight >= 600,
        },
        text: "",
      },
    };
  };
  const ground = (p: DrawnPage | undefined, fallback: string) =>
    p ? colourOf(p.groundGradient?.stops[0] ?? p.ground).hex : fallback;
  const def = (name: string, bg: string, title: ReturnType<typeof titled>) =>
    pptx.defineSlideMaster({
      title: name,
      background: { color: bg },
      objects: title ? [title] : [],
    } as never);
  // The house masters read the house-framed pages only (every page, in a deck with no forms).
  const house = layouts.filter((p, i) => !forms[i] || p.cover);
  def(
    MASTER.page,
    ground(
      house.find((p) => !p.cover && !p.dark),
      "FFFFFF"
    ),
    titled(house, (p) => !p.cover && !p.dark)
  );
  def(
    MASTER.dark,
    ground(
      house.find((p) => !p.cover && p.dark),
      "0B1730"
    ),
    titled(house, (p) => !p.cover && p.dark) ?? titled(house, (p) => !p.cover)
  );
  def(
    MASTER.cover,
    ground(
      house.find((p) => p.cover),
      "FFFFFF"
    ),
    titled(house, (p) => p.cover)
  );
  // W2-A: one master per form and ground the deck's pages use.
  const formed = new Map<string, DrawnPage[]>();
  layouts.forEach((p, i) => {
    const key = forms[i];
    if (!key || p.cover) return;
    const name = masterOf(p, key);
    formed.set(name, [...(formed.get(name) ?? []), p]);
  });
  for (const [name, pages] of formed)
    def(
      name,
      ground(pages[0], "FFFFFF"),
      titled(pages, () => true)
    );
}

type SlideCharts = {
  /** Each chart's native drawing (a chart and its words, in pt), by chart id. */
  native: Map<string, El[]>;
  /** The icons beside a native chart's bar labels, by chart id (W2-B). */
  icons?: Map<string, PlacedIcon[]>;
  png: Buffer | null;
};

/**
 * A chart slot's native drawing: the library's layout of the chart's values at the slot's box (pt), when code has its
 * values and the library draws them as a native chart; else null (the chart is then the page's picture of it).
 */
function nativeChart(
  data: { data: BlockData; dark: boolean; view?: ChartView } | undefined,
  palette: DesignPalette,
  box: SlideRect,
  look: Look
): El[] | null {
  if (!data || box.w < 4 || box.h < 4) return null;
  try {
    // Bar rows and lines: the page's own layout of them, again in this slot, in the colours the page draws them in.
    const els = data.view
      ? viewElements(
          data.view,
          { w: box.w, h: box.h },
          {
            x: box.x * 0.75,
            y: box.y * 0.75,
            font: look.sans,
            colour: (name) => `#${colorOf(look, name, data.dark)}`,
          }
        )
      : chartElements(data.data, palette, data.dark, {
          x: box.x * 0.75,
          y: box.y * 0.75,
          w: box.w * 0.75,
          h: box.h * 0.75,
        });
    return els.some((e) => e.kind === "chart") ? els : null;
  } catch {
    return null;
  }
}

/**
 * The icons beside bar rows' labels (W2-B), where the page draws them in a chart slot at `box` (px): the drawing fitted
 * into the slot as viewElements fits it, each icon in its label's colour. None for any other chart.
 */
function chartIcons(
  data: { view?: ChartView; dark: boolean } | undefined,
  box: SlideRect,
  look: Look
): PlacedIcon[] {
  const view = data?.view;
  if (view?.kind !== "bars" || !view.input.icons) return [];
  const k = Math.min(box.w / view.size.w, box.h / view.size.h);
  return barRowIcons(view.input, view.size).map((i) => ({
    want: { name: i.name, color: colorOf(look, i.colour.slice(2), data!.dark), px: i.px * k },
    box: { x: box.x + i.x * k, y: box.y + i.y * k, w: i.px * k, h: i.px * k },
  }));
}

/** Each icon drawn as its picture, on its slide (async: sharp renders them; drawing a slide is synchronous). */
async function drawIcons(icons: readonly PlacedIcon[]): Promise<void> {
  if (!icons.length) return;
  const pngs = await iconPngs(icons.map((i) => i.want));
  for (const i of icons) {
    const png = pngs.get(iconKey(i.want));
    if (!png || !i.slide || i.box.w <= 0 || i.box.h <= 0) continue;
    i.slide.addImage({
      data: `image/png;base64,${png.toString("base64")}`,
      x: inch(i.box.x),
      y: inch(i.box.y),
      w: inch(i.box.w),
      h: inch(i.box.h),
      altText: i.want.name,
    });
  }
}

/** One slide placed from the browser's layout of its page. */
function addPlacedSlide(
  pptx: PptxGenJS,
  page: DrawnPage,
  n: number,
  html: string,
  look: Look,
  charts: SlideCharts,
  placed: PlacedDeck,
  skip?: (it: DrawnPage["items"][number]) => boolean,
  icons?: PlacedIcon[]
): pptxgenModule.Slide {
  const slide = pptx.addSlide({
    masterName: masterOf(page, formKeyOf(html)),
  });
  slide.background = { color: colourOf(page.groundGradient?.stops[0] ?? page.ground).hex };
  const title = titleOf(page);
  if (title) {
    placed.titleSpacing.set(n, ptOf(title.lineHeight));
    placed.titleFrames.set(n, textFrame(title));
  }
  const words = chartBlocksOf(html, look, page.dark);
  let chartAt = 0;
  for (const it of page.items) {
    if (skip?.(it)) continue;
    if (it.k === "box") drawBox(slide, it, placed);
    else if (it.k === "text")
      placeText(slide, it, {
        slideNumber: page.cover ? null : n,
        ...(it === title ? { placeholder: "title" } : {}),
      });
    else if (it.k === "table") placeTable(slide, it);
    else if (it.k === "shape") placeShape(slide, it);
    else if (it.k === "icon") {
      // W2-B: the icon where the browser drew it, in its colour and line width; a name off the list is never drawn.
      if (isSimpleIcon(it.name))
        icons?.push({
          slide,
          want: { name: it.name, color: colourOf(it.color).hex, px: it.box.w, stroke: it.stroke },
          box: it.box,
        });
    } else {
      const block = words[chartAt++];
      // A slot the page draws with no room (a chart it could not show) is not shown in the file either.
      if (it.box.w < 4 || it.box.h < 4) continue;
      const native = charts.native.get(it.id);
      if (native) {
        drawElements(slide, native, look.sans, { chartXml: true });
        for (const i of charts.icons?.get(it.id) ?? []) icons?.push({ ...i, slide });
      } else if (charts.png && it.box.w > 0 && it.box.h > 0)
        pictureChart(slide, charts.png, it.box, block?.alt ?? "Chart");
      else if (block) {
        const d: Draw = { slide, look, s: 1, charts: [], chartAt: 0 };
        drawChart(d, block, it.box);
      }
    }
  }
  // The template's logo: before the page number the layout placed (its words' left edge), as the page draws it.
  if (html.includes("ss-look-logo")) {
    const num = page.items.find(
      (i): i is LayoutText => i.k === "text" && i.role === "page" && i.box.y > PAGE_H - FOOT_H - 8
    );
    const left = num
      ? Math.min(...(num.lines.length ? num.lines : [num.box]).map((l) => l.x))
      : null;
    addLookLogos(slide, sectionOf(html), left);
  }
  return slide;
}

const isRefItem = (it: DrawnPage["items"][number]) =>
  (it.k === "text" || it.k === "box") && it.cls.includes("ss-ref");

/**
 * The Sources page as one slide, as the deck shows it: the page's frame (title, label, foot) as placed, its list drawn
 * again inside the margins in the page's own form (pptx-sources.ts), every source in full in the slide's notes.
 */
function addSourcesSlide(
  pptx: PptxGenJS,
  page: DrawnPage,
  n: number,
  html: string,
  look: Look,
  placed: PlacedDeck,
  all: readonly NumberedSource[]
): pptxgenModule.Slide {
  const listed = sourceRowsOf(html);
  const refs = page.items.filter(isRefItem);
  const top = refs.length ? Math.min(...refs.map((r) => r.box.y)) : 150;
  const feet = page.items
    .filter(
      (i): i is LayoutText => i.k === "text" && ["source", "page", "marker"].includes(i.role ?? "")
    )
    .filter((i) => i.box.y > top)
    .map((i) => i.box.y);
  const bottom = Math.min(BODY_BOTTOM, feet.length ? Math.min(...feet) - 12 : BODY_BOTTOM);
  const col = bodyColumnOf(formOfSection(sectionOf(html)));
  const g: SourceGeom = { x: col.x, y: top, w: col.w, h: Math.max(120, bottom - top) };
  const st = {
    sans: look.sans,
    mono: look.mono,
    ink: colorOf(look, "ink", page.dark),
    faint: colorOf(look, "faint", page.dark),
    accent: colorOf(look, "accent-ink", page.dark),
    grid: colorOf(look, "grid", page.dark),
  };
  const slide = addPlacedSlide(
    pptx,
    page,
    n,
    html,
    look,
    { native: new Map(), png: null },
    placed,
    isRefItem
  );
  drawSourceRows(slide, placeSources(listed, all, g), st);
  const notes = sourcesNotes(listed, all);
  if (notes) slide.addNotes(notes);
  return slide;
}

/**
 * The deck as an editable PowerPoint, a slide per page (the cover, every page and its Sources pages). Placed from the
 * browser's layout of each page (the renderer's POST /layout) when the renderer answers, on slide masters with a title
 * placeholder, each chart native when the kit gives its values; else laid out from the HTML alone, as before. Always
 * made: the renderer only adds the placement and the charts' pictures. Throws only when the file can't be written. A
 * slide hidden by hand is left out (shared shownDeck).
 */
export async function deckPptx(stored: DeckIn, opts: DeckPptxOptions = {}): Promise<Buffer> {
  const deck = shownDeck(stored);
  const { layout = layoutSlides, kit = null, palette: given = null, ...rest } = opts;
  const { render = renderSlides, measure: _measure, ...renderOpts } = rest;
  const look = lookOf(deck.css);
  const pptx = new PptxGen();
  pptx.layout = "LAYOUT_WIDE";
  pptx.title = deck.title;
  pptx.company = "Simplesurface";
  pptx.author = "Simplesurface";
  pptx.theme = { headFontFace: look.title, bodyFontFace: look.sans };
  // A deck in a look other than classic: its file's theme colours the look's.
  const looked = isLooked(look, kit, given);
  // The kit's own palette: its frozen look record's when it carries one (looks engine), else the theme's for its look.
  // Native charts are drawn in it, as the page draws them, not with the stylesheet's colours over it: an Editorial
  // column chart was teal on screen and its accent gold in the file (walk 5 Dec).
  const base = kit ? kitPalette(kit) : paletteOf(undefined);
  const palette = looked ? lookPalette(look, given ?? base) : base;
  const rebuilt = assembledOf(deck, kit, renderOpts.log);
  // A slide laid out from its HTML: each chart code has values for drawn native in the space its layout keeps for it.
  const nativeOf =
    (slideId: string): Draw["native"] =>
    (id, r) =>
      nativeChart(rebuilt?.pages.get(slideId)?.chartData?.[id], base, r, look);
  // W2-B: every icon the slides place, drawn as pictures once the slides are drawn (drawIcons).
  const icons: PlacedIcon[] = [];
  const iconsOf = (slideId: string): Pick<Draw, "icons" | "nativeIcons"> => ({
    icons,
    nativeIcons: (id, r) => chartIcons(rebuilt?.pages.get(slideId)?.chartData?.[id], r, look),
  });
  // The renderer's last word on the layout (why it gave none), for the fallback's line below.
  let layoutSaid: { msg: string; fields?: Record<string, unknown> } | null = null;
  const layouts = await layout(deck, {
    ...renderOpts,
    log: (msg, fields) => {
      layoutSaid = { msg, fields };
      renderOpts.log?.(msg, fields);
    },
  });
  const placed: PlacedDeck = {
    gradients: new Map(),
    titleSpacing: new Map(),
    titleFrames: new Map(),
  };
  if (layouts && layouts.length === deck.slides.length) {
    defineMasters(
      pptx,
      layouts,
      deck.slides.map((x) => formKeyOf(x.html))
    );
    // A slide that places a picture is laid out from its HTML (addSlide), as before the placed layout: the layout reports
    // no picture (a logo's transparent slot is no box at all, a photo's only its tint) and not the cover's veil over one.
    const pictured = deck.slides.map((s) => pictureIdsIn(s.html).length > 0);
    const byHtml = pictured.some(Boolean)
      ? await chartPictures(
          { css: deck.css, slides: deck.slides.filter((_, i) => pictured[i]) },
          rest
        )
      : [];
    // Each chart native when code has its values; pictures only for the pages with a chart that is not.
    const barIcons = deck.slides.map(() => new Map<string, PlacedIcon[]>());
    const natives = deck.slides.map((s, i) => {
      const m = new Map<string, El[]>();
      for (const x of layouts[i]!.items)
        if (x.k === "chart") {
          const data = rebuilt?.pages.get(s.id)?.chartData?.[x.id];
          const els = nativeChart(data, base, x.box, look);
          if (els) {
            m.set(x.id, els);
            const at = chartIcons(data, x.box, look);
            if (at.length) barIcons[i]!.set(x.id, at);
          }
        }
      return m;
    });
    const need = deck.slides.flatMap((_, i) =>
      !pictured[i] &&
      layouts[i]!.items.some(
        (x) => x.k === "chart" && x.box.w >= 4 && x.box.h >= 4 && !natives[i]!.has(x.id)
      )
        ? [i]
        : []
    );
    const pngs = need.length
      ? await render(
          { css: deck.css, slides: need.map((i) => ({ html: deck.slides[i]!.html })) },
          renderOpts
        )
      : [];
    if (need.length && (!pngs || pngs.length !== need.length))
      renderOpts.log?.("deck pptx: charts as words (no picture)", { slides: need.length });
    let byHtmlAt = 0;
    monoSlotOf(look, () =>
      deck.slides.forEach((s, i) => {
        if (pictured[i]) {
          const slide = addSlide(
            pptx,
            look,
            s.html,
            byHtml[byHtmlAt++] ?? [],
            deck.pictures,
            nativeOf(s.id),
            iconsOf(s.id)
          );
          const notes = notesOf(rebuilt?.pages.get(s.id), null, rebuilt?.numbers);
          if (notes) slide.addNotes(notes);
          return;
        }
        const k = need.indexOf(i);
        const page = layouts[i]!;
        const png = k >= 0 && pngs && pngs.length === need.length ? pngs[k]!.png : null;
        if (isSourcesHtml(s.html) && !page.cover) {
          // One slide for the one Sources page the deck shows (never continued: the file has the deck's slides), listing
          // the deck's sources by their numbers (W1-D): the cover's and the pages shown, as the page lists them.
          addSourcesSlide(pptx, page, i + 1, s.html, look, placed, rebuilt?.sources ?? []);
          return;
        }
        const slide = addPlacedSlide(
          pptx,
          page,
          i + 1,
          s.html,
          look,
          { native: natives[i]!, png, icons: barIcons[i]! },
          placed,
          undefined,
          icons
        );
        const notes = notesOf(rebuilt?.pages.get(s.id), page, rebuilt?.numbers);
        if (notes) slide.addNotes(notes);
      })
    );
  } else {
    // Never silent: the file is visibly plainer on this path, so the line says why (the caller logs it as a warning).
    const said = layoutSaid as { msg: string; fields?: Record<string, unknown> } | null;
    renderOpts.log?.("deck pptx: laid out from the HTML (no layout from the renderer)", {
      slides: deck.slides.length,
      reason: !layouts
        ? (said?.msg ?? "no renderer (SLIDE_RENDER_URL unset)")
        : `layout for ${layouts.length} of ${deck.slides.length} pages`,
      ...(said?.fields ? { renderer: said.fields } : {}),
    });
    const pictures = await chartPictures(deck, rest);
    monoSlotOf(look, () =>
      deck.slides.forEach((s, i) => {
        // A slide's pictures are real picture shapes, from the bytes the deck carries (pictures.ts withPictureSrcs).
        const slide = addSlide(
          pptx,
          look,
          s.html,
          pictures[i] ?? [],
          deck.pictures,
          nativeOf(s.id),
          iconsOf(s.id)
        );
        const notes = notesOf(rebuilt?.pages.get(s.id), null, rebuilt?.numbers);
        if (notes) slide.addNotes(notes);
      })
    );
  }
  await drawIcons(icons);
  const bytes = (await pptx.write({ outputType: "nodebuffer", compression: true })) as Buffer;
  const file = finish(Buffer.from(bytes), placed);
  // The colour picker offers the look's colours (a classic deck's file stays exactly as it was).
  const themed = looked ? withDeckThemeColours(file, palette) : file;
  // 3.5.5: a deck in a look read from a template carries the template's own theme scheme (its record, frozen in the kit).
  const scheme = kit?.lookRecord?.pptx?.scheme;
  return scheme ? withLookScheme(themed, scheme) : themed;
}

/**
 * Whether the deck is drawn in a look other than classic, so its file's theme takes the look's colours: its stylesheet
 * says so (`--ss-look`, or the look's colours `--ss-series-N`), its kit names one, or the caller gives the look's
 * palette.
 */
function isLooked(look: Look, kit: SlideKit | null, given: DesignPalette | null): boolean {
  if (given) return true;
  const id = look.id ?? kit?.look ?? null;
  return (id !== null && id !== "classic") || look.vars.has("ss-series-1");
}

/** A colour the stylesheet sets on the page ("#1A2B3C"), or null when it sets none. */
function cssColour(look: Look, name: string): string | null {
  return look.vars.has(name) ? `#${colorOf(look, name, false)}` : null;
}

/**
 * The look's palette as the deck's stylesheet draws it: `base` (the look's own palette) with the page's accent, band,
 * tint, ground and inks over it, and the look's chart colours (`--ss-series-1` …) as its series when the stylesheet
 * sets them. Every colour the stylesheet does not set stays the base's.
 */
export function lookPalette(look: Look, base: DesignPalette): DesignPalette {
  const series: string[] = [];
  for (let i = 1; i <= 12; i++) {
    const c = cssColour(look, `ss-series-${i}`);
    if (!c) break;
    series.push(c);
  }
  const over = (key: keyof DesignPalette, name: string) => {
    const c = cssColour(look, name);
    return c ? { [key]: c } : {};
  };
  return {
    ...base,
    ...over("paper", "ground"),
    ...over("ink", "ink"),
    ...over("titleInk", "title"),
    ...over("accent", "accent"),
    ...over("band", "band"),
    ...over("tint", "tint"),
    ...over("rule", "rule"),
    ...over("gridline", "grid"),
    // The look's own series first; a base series longer than the look's keeps its tail, so no chart runs out.
    ...(series.length ? { series: [...series, ...base.series.slice(series.length)] } : {}),
  };
}

const PPR = /<a:pPr\b[^>]*\/>|<a:pPr\b[^>]*>[\s\S]*?<\/a:pPr>/g;

/**
 * Each paragraph with at most one `a:pPr`, and that one first. pptxgenjs writes one before every run of a paragraph
 * with more than one run (a title with a bold figure); the schema allows one, first, and PowerPoint offers to "repair"
 * a file that breaks that. The first one carries the paragraph's own properties; the others repeat defaults.
 */
export function fixParagraphs(xml: string): string {
  return xml.replace(/<a:p>([\s\S]*?)<\/a:p>/g, (_, inner: string) => {
    const first = /^\s*(<a:pPr\b[^>]*\/>|<a:pPr\b[^>]*>[\s\S]*?<\/a:pPr>)/.exec(inner)?.[1] ?? "";
    return `<a:p>${first}${inner.slice(first ? inner.indexOf(first) + first.length : 0).replace(PPR, "")}</a:p>`;
  });
}

/**
 * Each face's Office stand-in, first match wins: the PANOSE and pitch family a machine without the face (PowerPoint,
 * OnlyOffice) picks its nearest installed face by. Faces are not embedded (pptxgenjs can't), so this keeps a serif
 * serif, a sans sans and a mono mono, at the nearest metric-compatible system face. The slide kit's faces (frame.ts,
 * house-fonts.ts) and the looks' faces are all named here; a face named nowhere is set as a sans.
 */
const FACE_HINTS: readonly [face: RegExp, panose: string, pitchFamily: number][] = [
  // Consolas: mono faces (IBM Plex Mono, JetBrains Mono, any "… Mono" or "… Code").
  [/mono|code|courier|consolas/i, "020B0609020204030204", 49],
  // Bodoni MT: high-contrast display serifs (Playfair Display), so they don't fall to a plain text serif.
  [/playfair|bodoni|didot/i, "02070603080606020203", 18],
  // Garamond: old-style book serifs (EB Garamond, Libre Caslon Text).
  [/\beb garamond\b|caslon/i, "02020404030301010803", 18],
  // Georgia: every other serif (Newsreader, Source Serif 4, Fraunces, Lora, Merriweather, Times, Georgia).
  [
    /^(?!.*sans).*(?:newsreader|serif|georgia|times|garamond|fraunces|lora|merriweather)/i,
    "02040502050405020303",
    18,
  ],
];
/** Arial: every other face (Geist, Inter, IBM Plex Sans, Arimo, Manrope, DM Sans, Work Sans, Space Grotesk …). */
const SANS_HINT: readonly [string, number] = ["020B0604020202020204", 34];

/** A typeface's Office stand-in: its PANOSE and pitch family, so a machine without the face sets a close one. */
export function faceHint(face: string): string {
  const hit = FACE_HINTS.find(([re]) => re.test(face));
  const [panose, pitch] = hit ? [hit[1], hit[2]] : SANS_HINT;
  return `panose="${panose}" pitchFamily="${pitch}" charset="0"`;
}

/** Every Latin face named with its Office stand-in's PANOSE and pitch family (faceHint). */
export function hintFaces(xml: string): string {
  return xml.replace(/<a:latin typeface="([^"]*)"[^>]*?\/>/g, (m, face: string) =>
    face.startsWith("+") || !face ? m : `<a:latin typeface="${face}" ${faceHint(face)}/>`
  );
}

const SLDNUM_ID = "{8A5C3B1E-2F4D-4B6A-9C7E-1D2F3A4B5C6D}";

/** The page number's marked run as PowerPoint's slide number field (it follows the slide when it moves). */
export function slideNumberFields(xml: string, n: number): string {
  return xml.replace(
    /<a:r>(<a:rPr\b[^>]*\/>|<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>)?<a:t>([^<]*)<\/a:t><\/a:r>/g,
    (m, rpr: string | undefined, text: string) => {
      if (!text.includes(SLIDE_NUMBER_MARK)) return m;
      const [before = "", after = ""] = text.split(SLIDE_NUMBER_MARK);
      const r = rpr ?? "";
      const run = (t: string) => (t ? `<a:r>${r}<a:t>${t}</a:t></a:r>` : "");
      return `${run(before)}<a:fld id="${SLDNUM_ID}" type="slidenum">${r}<a:t>${n}</a:t></a:fld>${run(after)}`;
    }
  );
}

/** A shape named for a gradient (pptx-placed.ts drawBox) filled with it: CSS's angle as DrawingML's. */
export function gradientFills(
  xml: string,
  gradients: Map<string, { angle: number; stops: string[] }>
): string {
  if (!gradients.size) return xml;
  return xml.replace(/<p:sp>[\s\S]*?<\/p:sp>/g, (sp) => {
    const name = /<p:cNvPr [^>]*name="(ss-grad-\d+)"/.exec(sp)?.[1];
    const g = name ? gradients.get(name) : undefined;
    if (!g) return sp;
    const ang = Math.round((((g.angle - 90) % 360) + 360) % 360) * 60000;
    const stops = g.stops
      .map((c, i) => {
        const pos = g.stops.length === 1 ? 0 : Math.round((i / (g.stops.length - 1)) * 100000);
        return `<a:gs pos="${pos}"><a:srgbClr val="${colourOf(c).hex}"/></a:gs>`;
      })
      .join("");
    const grad = `<a:gradFill rotWithShape="1"><a:gsLst>${stops}</a:gsLst><a:lin ang="${ang}" scaled="0"/></a:gradFill>`;
    return sp.replace(/(<p:spPr>[\s\S]*?)<a:solidFill>[\s\S]*?<\/a:solidFill>/, `$1${grad}`);
  });
}

/** The title placeholder's paragraphs with their exact line height (the page's), which pptxgenjs leaves out. */
export function titleSpacing(xml: string, lineHeightPt: number): string {
  return xml.replace(/<p:sp>(?:(?!<\/p:sp>)[\s\S])*?type="title"[\s\S]*?<\/p:sp>/g, (sp) =>
    sp.replace(
      /<a:pPr\b([^>]*?)(\/>|>)(?!<a:lnSpc>)/g,
      (_, attrs: string, end: string) =>
        `<a:pPr${attrs}><a:lnSpc><a:spcPts val="${Math.round(lineHeightPt * 100)}"/></a:lnSpc>${end === "/>" ? "</a:pPr>" : ""}`
    )
  );
}

const TITLE_SP = /<p:sp>(?:(?!<\/p:sp>)[\s\S])*?type="title"[\s\S]*?<\/p:sp>/g;
const wrapped = (sp: string, wrap: boolean) =>
  sp.replace(/(<a:bodyPr\b[^>]*?\bwrap=")(?:square|none)"/, `$1${wrap ? "square" : "none"}"`);

/**
 * The title placeholder in its own slide's box and wrap (pptx-placed.ts textFrame), not the master's: pptxgenjs gives
 * every title on a master the master's box and the last slide's wrap.
 */
function titleFrame(xml: string, f: { box: SlideRect; wrap: boolean }): string {
  const emu = (px: number) => Math.round(inchOf(px) * 914400);
  return xml.replace(TITLE_SP, (sp) =>
    wrapped(
      sp.replace(
        /<a:off x="-?\d+" y="-?\d+"\/><a:ext cx="\d+" cy="\d+"\/>/,
        `<a:off x="${emu(f.box.x)}" y="${emu(f.box.y)}"/><a:ext cx="${emu(f.box.w)}" cy="${emu(f.box.h)}"/>`
      ),
      f.wrap
    )
  );
}

/**
 * Each chart part whose frame's name carries a ChartXml (pptx-draw.ts chartXmlName), by the part's path: found through
 * its slide's relationships.
 */
function chartXmlParts(parts: Record<string, Uint8Array>): Map<string, ChartXml> {
  const out = new Map<string, ChartXml>();
  for (const [name, data] of Object.entries(parts)) {
    const slide = /^ppt\/slides\/(slide\d+\.xml)$/.exec(name);
    if (!slide) continue;
    const xml = strFromU8(data);
    if (!xml.includes('name="ss-chart ')) continue;
    const rels = parts[`ppt/slides/_rels/${slide[1]}.rels`];
    const targets = new Map(
      [
        ...(rels ? strFromU8(rels) : "").matchAll(
          /<Relationship [^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"/g
        ),
      ].map((m) => [m[1]!, m[2]!.replace(/^\//, "").replace(/^\.\.\//, "ppt/")])
    );
    for (const frame of xml.match(/<p:graphicFrame>[\s\S]*?<\/p:graphicFrame>/g) ?? []) {
      const x = chartXmlOf(/<p:cNvPr [^>]*?name="([^"]*)"/.exec(frame)?.[1] ?? "");
      const id = /<c:chart [^>]*?r:id="([^"]+)"/.exec(frame)?.[1];
      const target = id ? targets.get(id) : undefined;
      if (x && target) out.set(target, x);
    }
  }
  return out;
}

/** A slide's chart frames named as PptxGenJS names them ("Chart 0", "Chart 1" …) once their ChartXml is read. */
function plainChartNames(xml: string): string {
  if (!xml.includes('name="ss-chart ')) return xml;
  let n = 0;
  return xml.replace(/<p:graphicFrame>[\s\S]*?<\/p:graphicFrame>/g, (frame) => {
    if (!frame.includes("<c:chart ")) return frame;
    const i = n++;
    return frame.replace(/(<p:cNvPr [^>]*?name=")ss-chart [^"]*"/, `$1Chart ${i}"`);
  });
}

/**
 * The written file finished: every slide's paragraphs fixed (fixParagraphs), its page number a field, its gradients
 * filled, and every face named with its Office stand-in (slides, layouts, masters and the theme).
 */
function finish(file: Buffer, placed: PlacedDeck): Buffer {
  const parts = unzipSync(new Uint8Array(file));
  const charts = chartXmlParts(parts);
  const out: Zippable = {};
  for (const [name, data] of Object.entries(parts)) {
    const slide = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
    const chart = charts.get(name);
    if (chart) out[name] = strToU8(withChartXml(strFromU8(data), chart));
    else if (slide) {
      let xml = fixParagraphs(plainChartNames(strFromU8(data)));
      xml = slideNumberFields(xml, Number(slide[1]));
      xml = gradientFills(xml, placed.gradients);
      const lh = placed.titleSpacing.get(Number(slide[1]));
      if (lh) xml = titleSpacing(xml, lh);
      const frame = placed.titleFrames.get(Number(slide[1]));
      if (frame) xml = titleFrame(xml, frame);
      out[name] = strToU8(hintFaces(xml));
    } else if (/^ppt\/slideLayouts\/[^/]+\.xml$/.test(name))
      // A layout's title wraps, for a slide added in PowerPoint (pptxgenjs writes the last slide's wrap there too).
      out[name] = strToU8(hintFaces(strFromU8(data).replace(TITLE_SP, (sp) => wrapped(sp, true))));
    else if (/^ppt\/(slideMasters|theme)\/[^/]+\.xml$/.test(name))
      out[name] = strToU8(hintFaces(strFromU8(data)));
    else out[name] = data;
  }
  const types = out["[Content_Types].xml"];
  if (types)
    out["[Content_Types].xml"] = strToU8(knownPartTypes(strFromU8(types as Uint8Array), out));
  return Buffer.from(zipSync(out, { level: 6 }));
}

/**
 * [Content_Types].xml with an override only for a part the package holds: pptxgenjs names a slide master per slide
 * (`slideMaster2.xml`, … one for each slide) though it writes only the masters it has.
 */
function knownPartTypes(xml: string, parts: Readonly<Record<string, unknown>>): string {
  return xml.replace(/<Override PartName="\/([^"]+)"[^>]*\/>/g, (tag, part: string) =>
    part in parts ? tag : ""
  );
}

/** For tests: the blocks a page's body reads as. */
export function bodyBlocksOf(html: string, css: string): Block[] {
  const look = lookOf(css);
  const doc = parseDocument(html, { decodeEntities: true });
  const body = child(doc as unknown as Element, (x) => classes(x).has("ss-body"));
  return body ? blocksOf(body, { look, dark: false }) : [];
}
