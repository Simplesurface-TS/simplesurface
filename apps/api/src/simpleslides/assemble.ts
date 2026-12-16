/**
 * One simpleslides page assembled by code from what the model returned (slice 1). The model writes the page's words
 * and composition as HTML; code owns everything a reader trusts:
 *
 *   sanitise  an allowlist: layout and text tags, `class`, a checked `style`, `data-chart` on a slot. No script, no
 *             `on*`, no iframe, form, image, SVG or <style>, no url() or @import. Model-written `data-fig` is stripped,
 *             so a typed figure can never pose as one code placed.
 *   figures   every figure in the words is a token ({S2:n7}, {cagr S2:n3 S2:n9}); code writes its value as
 *             <span data-fig data-src>, whole: its sign, value, currency, per cent, scale, and the physical unit its
 *             source writes after it. The model writes the token only; any of those words it typed beside a figure are
 *             code's and come out (one that is not the figure's own is a soft finding). A digit typed outside a token
 *             fails (check V3, years and period codes aside). A ref must be a figure of the facts, from a source the
 *             slide's outline row draws on (trace); a declared fact is checked against its source (claims.ts
 *             verifyFacts); a sum against a stated total (tie).
 *   charts    the model places a slot (<div data-chart="c1">) and gives its spec (the design library's chart blocks,
 *             values as refs); code resolves and draws it (charts.ts) into SVG. Values are checked by construction.
 *
 * Apart from those, code does not edit what the model wrote: no class or style it shrinks, no box it unpaints, no ground
 * it refuses. Failures are plain sentences for the one fix round, and fit (fit.ts) is measured and reported, never acted
 * on beyond drawing a body too tall smaller (down to FIT_FLOOR, framePage's scale). `drop` is the last resort after the
 * fix round, and its one deletion (record, 19 Oct): a sentence or chart cell that holds a failing figure reference, or
 * fails its own figure check, is taken out silently. Nothing that only shares a figure with it goes. The page stays.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { parseDocument } from "htmlparser2";
import render from "dom-serializer";
import { Element, Text, type ChildNode, type ParentNode } from "domhandler";
import {
  BlockSchema,
  Frame,
  Resolver,
  SIMPLESLIDES_CHART_KINDS,
  drawBlock,
  elementsToSvg,
  fromNumber,
  isPeriodLabel,
  isSimpleslidesChart,
  resolveBlock,
  unitsOf as unitsOfValues,
  sourceLine,
  strayFigures,
  type BlockData,
  type CalcOp,
  type DesignPalette,
  type El,
  type RText,
  type Resolved,
  type SectionContext,
} from "@simplesurface/shared/design";
import {
  citeNumbersIn,
  labelNames,
  unitOf,
  unitSpellings,
  unitTable,
  type UnitKind,
  type UnitTable,
} from "@simplesurface/shared/figures";
import {
  CURRENCY_ISO,
  CURRENCY_MARKS,
  SCALE_FACTOR,
  type Scale,
} from "@simplesurface/shared/report-numbers";
import { isSentenceTitle, SIMPLE_PICTURE_ID, type SlideType } from "@simplesurface/shared";
import { verifyFacts } from "../slide-maker/claims.js";
import { substituteTypedFigures } from "../slide-maker/repair.js";
import { calcSourceLine, tieFailures } from "../slide-maker/checks.js";
import { tidy } from "../slide-maker/make.js";
import { paletteOf } from "../slide-maker/theme.js";
import type { Facts } from "../slide-maker/facts.js";
import { fill } from "../moe-content/store.js";
import {
  BODY_W,
  COVER_FOOT_LINES,
  COVER_FOOT_W,
  FOOT_LINES,
  FOOT_SOURCE_W,
  RAIL,
  bodyBoxFor,
  bodyWidthOf,
  fallbackFormOf,
  footSourceWidthOf,
  formClasses,
  formOf,
  liftBoxOf,
  liftKind,
  titleWidthOf,
  type PageForm,
  escapeHtml,
  fontStack,
  cssKey,
  houseFace,
  lookIdNow,
  Lru,
  houseCss,
  tokensOf,
  typeOf,
} from "./frame.js";
import {
  barLabelsCut,
  barRowsElements,
  barRowsIn,
  barRowsSvg,
  rangeOf,
  splitUnit,
  type BarRowsIn,
} from "./bars.js";
import type { Placing } from "./chart-place.js";
import { lineElements, lineIn, lineSvg, type LineIn } from "./lines.js";
import { signFailures } from "./signs.js";
import { KIT_BLOCK_SIZES, sized, stepOf } from "./chart-type.js";
import { measureIn } from "@simplesurface/shared/design";
import { Measurer } from "./fit.js";
import { buildLines, checkLines } from "./words.js";
import { lineZero, sourceLimit } from "./switch.js";
import {
  JOINING,
  META,
  QUALIFIER_ONLY,
  QUALIFIER_TAIL,
  VAGUE_LABEL,
  durationUnit,
  maxBand,
  minCardInk,
  minChartPoints,
  titleCounts,
  titleWords as titleWordsMax,
} from "./hints.js";
import { deckLimit, slidesKit } from "./bench/catalogue.js";
import { ICON_CLASS, MAX_ICON_BARS, iconBody, iconHtml, iconNameOf, isIconClass } from "./icons.js";

/* ── What the model returns ─────────────────────────────────────── */

export const EnvelopeSchema = z.object({
  label: z.string().max(200).optional(),
  title: z.string().min(1).max(400),
  html: z.string().max(60_000),
  charts: z.array(z.unknown()).max(6).optional(),
  facts: z.array(z.unknown()).max(80).optional(),
  /** The page asks for the dark ground (assemblePage honours it as asked). */
  // Read leniently: "dark" in any case is the ask; anything else is the light ground, never a failed reply.
  ground: z.unknown().optional(),
});
export type Envelope = z.infer<typeof EnvelopeSchema>;

/** The envelope from a reply, or why it is not one. */
export function envelopeOf(data: unknown): { env: Envelope } | { error: string } {
  const r = EnvelopeSchema.safeParse(data);
  if (r.success) return { env: r.data };
  const first = r.error.issues[0];
  return {
    error: fill(checkLines().not_envelope, {
      issue: first ? `${first.path.join(".") || "reply"}: ${first.message}` : "unreadable",
    }),
  };
}

/* ── Sanitising ─────────────────────────────────────────────────── */

/** Tags a page body may use. h1 is the frame's (the title), so a body h1 becomes h2. */
const ALLOWED = new Set(
  "div span p h2 h3 h4 ul ol li strong b em i small br hr table thead tbody tfoot tr th td section header footer figure figcaption blockquote sup sub".split(
    " "
  )
);
/** Tags dropped with everything in them. Any other unknown tag is unwrapped (its words kept). */
const DROPPED = new Set(
  "script style iframe frame frameset object embed applet form input button textarea select option optgroup label svg math img picture source track video audio canvas link meta base template noscript title head slot portal dialog".split(
    " "
  )
);
/**
 * Inline style is an allowlist (review of #1137): heights, gaps, flex ratios and grid, alignment, type weight and size,
 * and colours only from the theme's variables. Nothing that writes text (content, list-style, counters), positions out
 * of the body (position, inset, z-index, transform) or reaches out (url(), @import): a declaration outside it is dropped.
 *
 * Nothing sizes a box across, either (review of #1138/#1139): no width, flex-basis, padding, margin or letter-spacing,
 * and no length in a grid's columns, so no box can be drawn as long as a figure says. Layout across the page is the house
 * classes' (ss-row, ss-grow, ss-grid-N) and small flex ratios; a bar is only ever a chart code drew.
 */
const STYLE_PROPS = new Set(
  (
    "height min-height max-height flex flex-grow flex-shrink flex-direction gap row-gap column-gap " +
    "grid-template-columns grid-template-rows grid-column grid-row align-items align-self align-content " +
    "justify-content justify-items justify-self text-align vertical-align font-size font-weight font-style " +
    "line-height text-transform white-space display box-sizing border-radius border-width border-style border " +
    "border-top border-right border-bottom border-left color background background-color border-color"
  ).split(" ")
);
/** A value: words, numbers, units, and only the var(), calc(), repeat(), minmax() functions. No quotes, no url(). */
const STYLE_VALUE = /^[a-z0-9.%#\s,()+*/-]{1,120}$/i;
const STYLE_FUNCTIONS = /([a-z-]+)\s*\(/gi;
const OK_FUNCTIONS = new Set(["var", "calc", "repeat", "minmax", "fit-content"]);
/** Colours come from the theme: a house variable, or none at all. */
const COLOUR_PROPS = new Set(["color", "background", "background-color", "border-color"]);
const THEME_COLOUR = /^(?:var\(--[a-z-]+\)|transparent|inherit|currentcolor)$/i;
const DISPLAY = /^(?:block|inline|inline-block|flex|inline-flex|grid)$/i;
/** Borders are drawn in a theme colour only: "2px solid var(--accent)". */
const BORDER = /^(?:[0-6](?:\.\d+)?px\s+(?:solid|dashed|dotted)\s+var\(--[a-z-]+\)|none|0)$/i;
/** A rule, never a slab: border widths of at most 6px (a 300px border is a bar no chart check reads). */
const BORDER_WIDTH = /^(?:(?:0|[0-6](?:\.\d+)?px)(?:\s+|$)){1,4}$/;
/**
 * Proportions in a row or a grid are layout, not data: whole numbers up to 4 ("flex:2", "2fr 1fr"). "flex:62" beside
 * "flex:38", or "62fr 38fr", would draw a bar chart by hand (look study, 15 Nov).
 */
const FLEX_VALUE = /^(?:[0-4](?:\s+[0-4])?(?:\s+(?:0|auto))?|none|auto)$/;
const GRID_TRACKS =
  /^(?:(?:repeat\(\s*[1-6]\s*,\s*(?:minmax\(0,\s*1fr\)|1fr|auto)\s*\)|minmax\(0,\s*[1-4]fr\)|[1-4]fr|auto)\s*){1,6}$/;
const BORDER_PROP = /^border(?:-(?:top|right|bottom|left))?$/;

function cleanStyle(style: string): string {
  const out: string[] = [];
  for (const decl of style.split(";")) {
    const at = decl.indexOf(":");
    if (at < 0) continue;
    const prop = decl.slice(0, at).trim().toLowerCase();
    const value = decl.slice(at + 1).trim();
    if (!STYLE_PROPS.has(prop) || !STYLE_VALUE.test(value)) continue;
    if ([...value.matchAll(STYLE_FUNCTIONS)].some((m) => !OK_FUNCTIONS.has(m[1]!.toLowerCase())))
      continue;
    if (COLOUR_PROPS.has(prop) && !THEME_COLOUR.test(value)) continue;
    if (prop === "display" && !DISPLAY.test(value)) continue;
    if (BORDER_PROP.test(prop) && !BORDER.test(value)) continue;
    if (prop === "border-width" && !BORDER_WIDTH.test(value)) continue;
    if (
      (prop === "flex" || prop === "flex-grow" || prop === "flex-shrink") &&
      !FLEX_VALUE.test(value)
    )
      continue;
    if (prop === "grid-template-columns" && !GRID_TRACKS.test(value)) continue;
    out.push(`${prop}:${value}`);
  }
  return out.join(";");
}

const CLASS_TOKEN = /^[A-Za-z][A-Za-z0-9_-]{0,40}$/;
/** The frame's own classes and the figure span's: never on a body element (it could pose as the title or source). */
const FRAME_CLASSES = new Set(
  "ss-slide ss-head ss-label ss-title ss-body ss-foot ss-source ss-page ss-cover ss-sub ss-date ss-fit ss-sourced ss-labelrow ss-lab ss-n ss-marker ss-ground-dark ss-cover-main ss-cover-side ss-meta ss-pictured ss-picture-cover ss-contents fig fig-u ss-rail ss-band ss-side ss-lift ss-nav ss-nav-i ss-nav-on ss-mast".split(
    " "
  )
);
/** The cover variants' own classes (frame.ts variantCover): never on a body element either. */
const FRAME_CLASS = /^ss-(?:cv|cover)-/;
/** W2-A: the form's classes on a page's section (frame.ts formClasses): the frame's, never a body element's. */
const FORM_CLASS = /^ss-(?:form|type|side)-/;
const CHART_ID = /^[A-Za-z0-9_-]{1,24}$/;
/** The picture slot's own classes (frame.ts .ss-picture…): kept on the slot's figure only. */
const PICTURE_CLASS = /^ss-picture(?:-[a-z]+)?$/;
/** A picture slot's height when the page gives it none, in px. */
const PICTURE_H = 320;

function cleanAttribs(el: Element): void {
  const out: Record<string, string> = {};
  const a = el.attribs;
  if (typeof a.class === "string") {
    const cls = a.class
      .split(/\s+/)
      .filter(
        (c) =>
          CLASS_TOKEN.test(c) &&
          !FRAME_CLASSES.has(c) &&
          !FRAME_CLASS.test(c) &&
          !FORM_CLASS.test(c)
      )
      .join(" ");
    if (cls) out.class = cls;
  }
  if (typeof a.style === "string" && a.style.length <= 800) {
    const style = cleanStyle(a.style);
    if (style) out.style = style;
  }
  if (el.name === "div" && typeof a["data-chart"] === "string" && CHART_ID.test(a["data-chart"]))
    out["data-chart"] = a["data-chart"];
  // A picture's slot is the kit's figure only (assemblePage checks the id is one of this deck's pictures). The class is
  // the slot's: on any other element it goes, so nothing else is drawn as a picture's box.
  if (el.name === "figure" && typeof a["data-picture"] === "string") {
    const id = a["data-picture"].trim();
    if (SIMPLE_PICTURE_ID.test(id)) out["data-picture"] = id;
  }
  if (out.class && !out["data-picture"]) {
    const cls = out.class.split(" ").filter((c) => !PICTURE_CLASS.test(c));
    if (cls.length) out.class = cls.join(" ");
    else delete out.class;
  }
  for (const k of ["colspan", "rowspan"])
    if ((el.name === "td" || el.name === "th") && /^\d{1,2}$/.test(a[k] ?? "")) out[k] = a[k]!;
  // A rule is a hairline: an hr keeps no style of its own, and ss-rule is an hr's only.
  if (el.name === "hr") delete out.style;
  else if (out.class) {
    const cls = out.class.split(" ").filter((c) => c !== "ss-rule");
    if (cls.length) out.class = cls.join(" ");
    else delete out.class;
  }
  el.attribs = out;
}

/** The words of the figure lines (W3-B), by kind; the number is put after them in deck order (deck.ts numberFigures). */
export const FIGURE_WORDS = { figure: "Figure", table: "Table" } as const;

/** A figure line's word and number and nothing else ("Figure 2", "Table 1.3:"): what code's own line says. */
const BARE_FIGURE_LINE =
  /^(?:figure|fig\.?|table|exhibit|chart)(?:\s*(?:\d+(?:\.\d+)*|[ivxlc]+)[a-z]?)?\s*[.:–—-]?$/i;
/** A caption's own number before its words ("Figure 2: Sales by region"): code's line numbers the figure. */
const FIGURE_PREFIX =
  /^\s*(?:figure|fig\.?|table|exhibit|chart)\s*(?:\d+(?:\.\d+)*|[ivxlc]+)[a-z]?\s*[.:–—-]\s*/i;

/** The first text with words in it under a node, in reading order. */
function firstText(n: ParentNode): Text | null {
  for (const c of n.children) {
    if (c instanceof Text && c.data.trim()) return c;
    if (c instanceof Element) {
      const t = firstText(c);
      if (t) return t;
    }
  }
  return null;
}

/** An inline declaration's value ("display" in "height:200px;display:grid"), or undefined. */
const declOf = (style: string, prop: string): string | undefined =>
  new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i").exec(style)?.[1]?.trim().toLowerCase();

/**
 * Whether an element sets its children side by side: a house row or grid (frame.ts .ss-row, .ss-grid-N; cover-forms.ts
 * .ss-hairgrid), or an inline flex row or grid (the checked style may say `display` and `flex-direction`). A Style's
 * own CSS that makes another class a row is not read here.
 */
function setsAcross(el: Element): boolean {
  const cls = ` ${el.attribs.class ?? ""} `;
  const style = el.attribs.style ?? "";
  const display = declOf(style, "display");
  const dir = declOf(style, "flex-direction");
  const grid = display ? display.includes("grid") : /\sss-(?:grid-[234]|hairgrid)\s/.test(cls);
  const flex = display ? display.includes("flex") : /\sss-(?:row|col)\s/.test(cls);
  const column = dir ? dir.startsWith("column") : cls.includes(" ss-col ");
  return grid || (flex && !column);
}

/** What makes a box an item of the row or grid it stands in: moved to the box that holds a figure and its line. */
const ITEM_DECLS = new Set([
  "flex",
  "flex-grow",
  "flex-shrink",
  "align-self",
  "justify-self",
  "grid-column",
  "grid-row",
]);

/**
 * W3-B: the kit's figure lines: before each chart and each table a `p.ss-figlabel` holding `span.ss-fig-n`, its kind's
 * word; deck.ts numbers them through the deck. Real text, so both PPTX paths carry it. A figure that stands in a row or
 * a grid has its line above it in a column of their own, `div.ss-figbox` (review of #1395, N2: beside it, the line was a
 * column of the row); the box takes the figure's place in the row (its `ss-grow`, its flex and grid declarations).
 * Returns the words of the lines the writer wrote itself (`ss-figlabel`), and the caller tells the writer the line is
 * code's. A line with words of its own is kept as an ordinary line, as written (N4: a caption is the writer's; code
 * never deletes it) less any number of its own ("Figure 2: Sales" reads "Sales": code numbers the figure), and one just
 * before its figure stands under code's line, in the figure's box when it has one; a line that only says what code's
 * line says ("Figure 2", "Table 1:") is taken out.
 */
function labelFigures(doc: ParentNode): string[] {
  const found: Element[] = [];
  const written: Element[] = [];
  const walk = (n: ParentNode) => {
    for (const c of n.children) {
      if (!(c instanceof Element)) continue;
      const cls = ` ${c.attribs.class ?? ""} `;
      if (cls.includes(" ss-figlabel ")) {
        written.push(c);
        // A figure the line holds is labelled as any other (the line is kept, as it holds more than code's words).
        walk(c);
        continue;
      }
      const chart = cls.includes(" ss-chart ") && c.attribs["data-chart"] !== undefined;
      const table = c.name === "table" && cls.includes(" ss-table ");
      if (chart || table) found.push(c);
      else walk(c);
    }
  };
  walk(doc);
  const said: string[] = [];
  const captions = new Set<Element>();
  for (const el of written) {
    const words = textOf(el).replace(/\s+/g, " ").trim();
    if (words) said.push(words);
    // Only code's own words again ("Figure 2", "Table 1:"): code's line says them, so it goes. A caption stays.
    if (!words || BARE_FIGURE_LINE.test(words)) {
      replaceWith(el, []);
      continue;
    }
    const cls = (el.attribs.class ?? "").split(/\s+/).filter((c) => c && c !== "ss-figlabel");
    if (cls.length) el.attribs.class = cls.join(" ");
    else delete el.attribs.class;
    // Its own number goes (code's line above it numbers the figure through the deck); its words stay.
    const first = firstText(el);
    if (first && FIGURE_PREFIX.test(first.data)) first.data = first.data.replace(FIGURE_PREFIX, "");
    captions.add(el);
  }
  for (const el of found) {
    const kind = el.name === "table" ? "table" : "figure";
    const line = new Element("p", { class: "ss-figlabel" });
    const n = new Element("span", { class: "ss-fig-n", "data-k": kind });
    const t = new Text(FIGURE_WORDS[kind]);
    t.parent = n;
    n.children = [t];
    n.parent = line;
    line.children = [n];
    // The writer's caption just before the figure goes with it, under code's line: "Figure 2", its caption, the figure.
    const before = el.parent?.children
      .slice(0, el.parent.children.indexOf(el))
      .reverse()
      .find((c) => c instanceof Element || (c instanceof Text && c.data.trim()));
    const caption = before instanceof Element && captions.has(before) ? [before] : [];
    for (const c of caption) replaceWith(c, []);
    const parent = el.parent;
    if (!(parent instanceof Element) || !setsAcross(parent)) {
      replaceWith(el, [line, ...caption, el]);
      continue;
    }
    // In a row or a grid: the line and its figure in one box, which stands in the figure's place.
    const own = (el.attribs.class ?? "").split(/\s+/).filter(Boolean);
    const decls = (el.attribs.style ?? "")
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean);
    const item = decls.filter((d) => ITEM_DECLS.has(d.split(":")[0]!.trim().toLowerCase()));
    const rest = decls.filter((d) => !item.includes(d));
    // A table is as wide as its place (frame.ts .ss-table{width:100%}): so is its box.
    const box = new Element("div", {
      class: [
        "ss-figbox",
        ...(kind === "table" ? ["ss-figbox-table"] : []),
        ...own.filter((c) => c === "ss-grow"),
      ].join(" "),
      ...(item.length ? { style: item.join(";") } : {}),
    });
    const left = own.filter((c) => c !== "ss-grow");
    if (left.length) el.attribs.class = left.join(" ");
    else delete el.attribs.class;
    if (rest.length) el.attribs.style = rest.join(";");
    else delete el.attribs.style;
    replaceWith(el, [box]);
    box.children = [line, ...caption, el];
    box.children.forEach((c, j) => {
      c.parent = box;
      c.prev = box.children[j - 1] ?? null;
      c.next = box.children[j + 1] ?? null;
    });
  }
  return said;
}

function replaceWith(node: ChildNode, nodes: ChildNode[]): void {
  const parent = node.parent;
  if (!parent) return;
  const i = parent.children.indexOf(node);
  if (i < 0) return;
  for (const n of nodes) n.parent = parent;
  parent.children.splice(i, 1, ...nodes);
  // Sibling links are rebuilt for the whole list (the serializer walks children, but keep them true).
  parent.children.forEach((c, j) => {
    c.prev = parent.children[j - 1] ?? null;
    c.next = parent.children[j + 1] ?? null;
  });
}

/** The allowlist, in place. */
function sanitise(parent: ParentNode): void {
  for (const node of [...parent.children]) {
    if (node.type === "text") continue;
    if (node instanceof Element) {
      const name = node.name.toLowerCase();
      if (DROPPED.has(name)) {
        replaceWith(node, []);
        continue;
      }
      if (!ALLOWED.has(name) && name !== "h1") {
        sanitise(node);
        replaceWith(node, [...node.children]);
        continue;
      }
      // Body headings are one level: the frame's title is the page's only h1, and no body heading outranks another.
      if (name === "h1" || name === "h2" || name === "h4") node.name = "h3";
      cleanAttribs(node);
      sanitise(node);
      continue;
    }
    // Comments, directives, CDATA: nothing a page needs.
    replaceWith(node, []);
  }
}

/* ── Figures in words ───────────────────────────────────────────── */

/**
 * A failure, and what it is about: the refs and worked-out figures it names, the chart it is in. A `soft` one never
 * makes the last resort remove anything. The dividing line (G1, 18 Nov): code keeps only what it can prove; anything that
 * judges words, storyline, look or tone is a hint.
 *   "fit"    the body does not fit its box (too tall, a value too wide): measured, so the fix round hears of it.
 *   "type"   the body sets words outside the deck's type (a face that is not the kit's, a size off its scale; fit.ts
 *            offType): the fix round's message and the look's reviewer hear of it, but it never on its own sends a page
 *            to a paid fix round (sendsRound): one off-scale size in a kit class would otherwise add a call to every page.
 *   "words"  code's own words the writer typed (an id of the facts, a source line): the fix round hears of it.
 *   "units"  a unit typed after a figure that is not the one its source gives: code wrote the source's and took the typed
 *            one out; the fix round hears of it.
 *   "check"  a figure or unit fault code proves and only the writer can fix (two measures on one chart, a rate's base
 *            shown as an amount, a chart whose figures do not all state their unit): it sends the page to every fix
 *            round, the look's included (look.ts todoOf), and still never deletes anything (17 Nov r2: C7's two measures).
 *   "hint"   a pattern in the words or the space that code cannot judge (a qualifier left on a label, a block that starts
 *            mid-sentence, a label that names nothing, talk about the deck, a long title, an empty band, a hollow card):
 *            the reviewer reads it (look.ts); it never on its own sends a page to a paid fix round, and never decides
 *            which version of a page is kept. Its triggers are Bench keys (hints.ts).
 *   "code"   a fault in code's own drawing (a unit printed twice): for the job's record, never the writer's to fix.
 */
export type Failure = {
  text: string;
  refs?: string[];
  chart?: string;
  soft?: "fit" | "type" | "words" | "units" | "check" | "hint" | "code";
};

/** Findings that are information only: a hint for the reviewer, or a fault in code's own drawing. */
export const isInfo = (f: Pick<Failure, "soft">): boolean => f.soft === "hint" || f.soft === "code";

/** Findings that send a page to a fix round: the writer's to act on, but never a type finding on its own ("type"). */
export const sendsRound = (f: Pick<Failure, "soft">): boolean => !isInfo(f) && f.soft !== "type";

/**
 * A check a new page's writer is held to, sentence by sentence, beyond the figure checks (fact-library, 10 Dec): Make and
 * a change pass it (make.ts writerCheck); a deck drawn again never does, so a stored deck draws as it did. A finding code
 * proves from refs fails the sentence (the fix round reads it, and the sentence goes whole if it still fails). One that
 * reads the words' meaning is `soft: "check"` (CTO, 10 Dec: "model infers, code verifies; an English-meaning regex is a
 * warning, never a hard drop"): the page goes to the fix round with it, and the sentence stays if it still matches, the
 * finding kept on the page's record.
 */
export type SentenceCheck = (s: {
  /** The sentence as written: figure tokens and words. */
  text: string;
  where: string;
  /** Each figure it shows: its refs, and the worked figure's op when it is one ({growth a b}). */
  figures: readonly { refs: readonly string[]; op?: CalcOp }[];
}) => { text: string; soft?: "check" }[];

type Ctx = {
  facts: Facts;
  /** The writer's own sentence check (SentenceCheck); absent on a deck drawn again. */
  check?: SentenceCheck;
  /** The sources the slide's outline row draws on ("A2", "R1"). */
  sources: ReadonlySet<string>;
  /** Names with a number in them that the row's material uses ("S&P 500"): part of a name, not a figure. */
  names: readonly string[];
  /**
   * Figures the analyst typed by hand on this slide and kept (founder, 17 Nov), as strayFigures quotes them ("40%"): no
   * longer a stray figure on this slide. Never a figure code wrote: those are tokens. Absent on every page Moe wrote.
   */
  typed?: ReadonlySet<string>;
  scope: SectionContext;
  /**
   * The last resort: the failing references (a ref a rejected fact names, a sum that does not tie, as its token). A
   * sentence that shows one of them goes, and so does a sentence that fails its own check; nothing else does.
   */
  dropRefs: ReadonlySet<string> | null;
  failures: Failure[];
  refs: Set<string>;
  calcs: Resolved[];
  /** Inside a hero or tile value: a figure's own unit is set small (fig-u). */
  display?: boolean;
  /** Inside a hero or tile value: the words of its hero or tile (its label says what the value counts). */
  near?: string;
  /** Inside a table cell: the column's header carries a unit, so a bare figure is the table's way. */
  cell?: boolean;
  /**
   * fix-1412 S3: the headings over a figure's block: its card's headings and kickers, and a heading just before the
   * block ("<h3>Battery power, GW</h3><p>{a} in 2025</p>"). A unit they name is stated for the figures under them.
   */
  heads?: string;
  /** Inside a dark card (ss-dark): a chart in it draws on the dark palette. */
  dark?: boolean;
  /**
   * The deck's source numbers, by source key (deck.ts rebuildAs): a figure carries its sources' numbers as a superscript
   * inside its span. Absent (a page drawn before the deck is numbered): no superscript.
   */
  numbers?: ReadonlyMap<string, number>;
};

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
/** Where a stretch of words splits into sentences: the guard takes a failing one out whole (hand.ts reads it so). */
export const SENTENCE = /(?<=[.!?])\s+(?=[A-Z0-9{(“"'])/;

/** A worked-out figure's or a ref's refs, as the facts name them. */
const refsOfRes = (r: Resolved): string[] => r.refs.filter(Boolean);

/** A sentence's words resolved: its nodes, and the figure it ends on (code's words typed after it are in later nodes). */
type Sentence = { nodes: ChildNode[]; tail: Resolved | null };

/**
 * One sentence's words as nodes: text, and a span for each figure, written whole by code: its sign, value, currency,
 * per cent and scale, and the physical unit its source writes after it. Any of those words the model typed next to the
 * figure are code's, and come out (a different one is a soft finding). `null` when the sentence fails a hard check (its
 * failures are on ctx, each naming the refs it is about), or, in the last resort, shows a failing reference.
 */
function sentenceNodes(text: string, ctx: Ctx, where: string, after = ""): Sentence | null {
  const fails: Failure[] = [];
  const stray = strayFigures(text, ctx.names).filter((f) => !ctx.typed?.has(f));
  const w = checkLines();
  if (stray.length)
    fails.push({
      text: fill(w.typed, { where, text: clip(text), figures: quoted(stray) }),
    });
  const r = new Resolver(ctx.scope);
  const rt: RText = r.text(text, where).map((s) => ({ ...s }));
  for (const f of r.failures) fails.push({ text: f.reason });
  const shown: Resolved[] = [];
  for (const seg of rt) {
    if (seg.kind !== "num") continue;
    shown.push(seg.num);
    for (const ref of refsOfRes(seg.num)) {
      const base = perBase(ref, ctx.facts);
      if (base && !ctx.dropRefs)
        ctx.failures.push({
          text: fill(w.per_base, { where, ref, said: base }),
          refs: [ref],
          soft: "check",
        });
      const fig = ctx.facts.figures.get(ref);
      if (!fig) fails.push({ text: fill(w.not_fact, { where, ref }), refs: [ref] });
      else if (!ctx.sources.has(fig.sourceId))
        fails.push({
          text: fill(w.other_source, { where, ref, written: fig.written, source: fig.sourceId }),
          refs: [ref],
        });
    }
  }
  if (ctx.check)
    for (const t of ctx.check({
      text,
      where,
      figures: shown.map((n) => ({
        refs: refsOfRes(n),
        ...(n.calc ? { op: n.calc.op } : {}),
      })),
    }))
      if (t.soft) ctx.failures.push({ text: t.text, soft: t.soft });
      else fails.push({ text: t.text });
  // Code's words typed next to a figure, in this sentence ("{S1:n2} GW", "{S1:n3}  %", "{S1:n4} EUR", "USD  {S1:n4}"):
  // taken out, since code writes them. One that is not the figure's own is a soft finding.
  const typed: { num: Resolved; wrote: string }[] = [];
  rt.forEach((seg, i) => {
    if (seg.kind !== "num") return;
    const own = ownWords(seg.num, ctx.facts);
    const next = rt[i + 1];
    if (next?.kind === "text") {
      const c = codeWordsAt(next.text, own);
      next.text = next.text.slice(c.len);
      for (const t of c.typed) if (!t.ours) typed.push({ num: seg.num, wrote: t.wrote });
    }
    const prev = rt[i - 1];
    if (prev?.kind === "text" && own.currency) {
      const c = currencyBefore(prev.text, own);
      prev.text = prev.text.slice(0, prev.text.length - c.len);
      for (const t of c.typed) if (!t.ours) typed.push({ num: seg.num, wrote: t.wrote });
    }
  });
  if (!ctx.dropRefs)
    for (const t of typed) ctx.failures.push(unitFinding(t.num, t.wrote, where, ctx.facts));
  // The figure the sentence ends on (nothing but spaces after it): code's words typed in the nodes after it are its too.
  let tail: Resolved | null = null;
  for (let i = rt.length - 1; i >= 0; i--) {
    const seg = rt[i]!;
    if (seg.kind === "num") {
      tail = seg.num;
      break;
    }
    if (seg.text.trim()) break;
  }
  // At display size (a hero or tile value) a plain count with nothing after it is a number nobody can use ("170,000"
  // under "Direct jobs"): the fix round hears of it (soft: the figure is right, its words are missing).
  if (ctx.display && !ctx.dropRefs)
    rt.forEach((seg, i) => {
      if (seg.kind !== "num" || seg.num.calc || seg.num.measure === "pp") return;
      const m = seg.num.measure;
      if (m.currency || m.percent || m.scale || m.unit || unitNeeded(seg.num, ctx.facts)) return;
      const next = rt[i + 1];
      const raw = next?.kind === "text" ? next.text : i === rt.length - 1 ? after : "";
      const following = raw.slice(codeWordsAt(raw, ownWords(seg.num, ctx.facts)).len);
      if (following.trim()) return;
      ctx.failures.push({
        text: fill(w.value_bare, { token: tokenOf(seg.num), written: seg.num.text }),
        refs: refsOfRes(seg.num),
        soft: "hint",
      });
    });
  // fix-walk-1207 D: a figure printed as a bare number whose table row states its unit (atlas s4: "12" for 12 GW): the
  // fix round hears of it (a check, never a silent fill: code writes no unit it does not print for every figure).
  // Only body prose and values are checked: a title, a table cell (its header holds the unit) and a range's first figure
  // ("from {a} to {b} GW": the unit follows the last) are the writer's way, and a value whose label says the unit too.
  if (!ctx.dropRefs && where === w.where_body && !ctx.cell)
    rt.forEach((seg, i) => {
      if (seg.kind !== "num") return;
      const own = ownWords(seg.num, ctx.facts);
      if (!own.stated || own.unit || own.currency || own.percent || own.scale || own.pp) return;
      if (endsWithUnit(printedText(seg.num), own.stated)) return;
      const stated = own.stated;
      if (
        rt
          .slice(i + 1)
          .some((x) => x.kind === "num" && rowUnitOf(x.num, ctx.facts)?.canon === stated.canon)
      )
        return;
      // A hero's or tile's own words (its label, its kicker), without a rate's unit (fix-1412b: "Cost per GW").
      if (ctx.display && ctx.near && mentionsUnit(withoutRates(ctx.near), stated)) return;
      // fix-1412 S3: the unit stated before the figure in its sentence ("Battery power (GW) reached {a}", "In GW, …"), or
      // in its card's heading: a unit written after it as well would print it twice ("Battery power (GW) reached 12 GW").
      // Only its own clause (after the last ";"), and never a rate's unit ("per GW of demand").
      const before = withoutRates(
        rt
          .slice(0, i)
          .map((x) => (x.kind === "text" ? x.text : " "))
          .join("")
          .split(";")
          .at(-1)!
      );
      if (mentionsUnit(before, stated) || (ctx.heads && mentionsUnit(ctx.heads, stated))) return;
      // What follows it: its sentence's words, and past the sentence's end the nodes after it (a unit span).
      const next = rt[i + 1];
      const words = next?.kind === "text" ? next.text : "";
      const raw = words.trim() || (next && next.kind !== "text") ? words : words + after;
      const u = units().UNIT_AT.exec(raw);
      if (u && !u[1] && canonUnit(u[2]!) === stated.canon) return;
      ctx.failures.push({
        text: fill(w.unit_unstated, {
          token: tokenOf(seg.num),
          written: seg.num.text,
          unit: stated.shown.trim(),
        }),
        refs: refsOfRes(seg.num),
        soft: "check",
      });
    });
  const dropped =
    ctx.dropRefs && shown.some((s) => [tokenOf(s), s.key ?? ""].some((k) => ctx.dropRefs!.has(k)));
  if (fails.length || dropped) {
    if (!ctx.dropRefs) ctx.failures.push(...fails);
    return null;
  }
  for (const s of shown) {
    for (const ref of refsOfRes(s)) ctx.refs.add(ref);
    if (s.calc) ctx.calcs.push(s);
  }
  // The unit its source writes after a figure is code's, always (at a hero or tile value, in its own small span, as the
  // kit sets a unit there).
  const nodes = rt.flatMap((seg): ChildNode[] => {
    if (seg.kind === "text") return seg.text ? [new Text(seg.text)] : [];
    const unit = unitNeeded(seg.num, ctx.facts)?.shown ?? "";
    if (!unit) return [figureSpan(seg.num, ctx)];
    if (!ctx.display) return [figureSpan(seg.num, ctx), new Text(unit)];
    const u = new Element("span", { class: "ss-unit" });
    const ut = new Text(unit.trim());
    ut.parent = u;
    u.children = [ut];
    return [figureSpan(seg.num, ctx), u];
  });
  return { nodes, tail };
}

/** A figure as code writes it in a sentence: its span, with its ref and its source. */
function figureSpan(num: Resolved, ctx: Ctx): Element {
  const first = refsOfRes(num)[0];
  const src = first ? (ctx.facts.figures.get(first)?.sourceId ?? "") : "";
  const span = new Element("span", {
    class: "fig",
    "data-fig": num.key ?? first ?? "",
    ...(src ? { "data-src": src } : {}),
  });
  // At display size a figure's own unit ("%", " billion") is set small after its numeral.
  const text = oneCurrency(printedText(num));
  const cut = ctx.display ? splitUnit(text, { long: true }) : { num: text, unit: "" };
  const kids: ChildNode[] = [new Text(cut.num)];
  if (cut.unit) {
    const u = new Element("span", { class: "fig-u" });
    const ut = new Text(cut.unit);
    ut.parent = u;
    u.children = [ut];
    kids.push(u);
  }
  // The figure's sources by their deck numbers, inside its span, so the figure and its mark move and edit as one.
  const cites = ctx.numbers ? numbersOf(sourcesOf(refsOfRes(num), ctx.facts), ctx.numbers) : [];
  if (cites.length) {
    const sup = new Element("sup", { class: "ss-cite" });
    const st = new Text(cites.join(","));
    st.parent = sup;
    sup.children = [st];
    kids.push(sup);
  }
  for (const k of kids) k.parent = span;
  span.children = kids;
  return span;
}

/** Sources' deck numbers, once each, lowest first; a source with no number is left out. */
const numbersOf = (refs: readonly SourceRef[], numbers: ReadonlyMap<string, number>): number[] =>
  [...new Set(refs.flatMap((s) => numbers.get(s.key) ?? []))].sort((a, z) => a - z);

/**
 * A figure as code prints it: its own text, and, when that text is a bare numeral (a table cell under "Sales (million
 * units)" or "4-hour system cost (2024$/kWh)", a sum of such cells), the currency, per cent and scale its measure carries.
 * These are the words `ownWords` claims as code's and takes out when the writer types them beside the figure, so code
 * must print them: 17 Nov r3 deck B slide 2 read "2.88 heat pumps" for 2.88 million, deck A slide 3 "207/kWh" for USD
 * 207/kWh. A text that prints any word of its own ("USD 4.2 billion", "21%", "150 GW") is left as written.
 */
export function printedText(r: Resolved): string {
  const m = r.measure;
  // A worked-out figure other than a sum (a ratio, a growth, a share) is its own measure, never its parts'.
  if (r.calc && r.calc.op !== "sum") return r.text;
  if (m === "pp" || r.range || !BARE_NUMERAL.test(r.text.trim())) return r.text;
  const text = r.text.trim();
  return `${m.currency ? `${m.currency} ` : ""}${text}${m.percent ? "%" : m.scale ? ` ${m.scale}` : ""}`;
}

const BARE_NUMERAL = /^[-−+]?\d[\d,]*(?:\.\d+)?$/;

/**
 * A figure in one currency form (17 Nov deck A slide 10: "USD 8,200 … to $89,500"): code writes a currency as its code
 * ("USD 8,200"), so a mark for the same currency later in the figure (a range "$5 to $7 billion") goes; the code at its
 * start says it.
 */
export function oneCurrency(text: string): string {
  const m = /^([A-Z]{3}) /.exec(text);
  if (!m) return text;
  const mark = new RegExp(String.raw`(?<![\p{L}\p{N}])(${CURRENCY_MARKS})\s?(?=[\d.])`, "giu");
  return (
    m[0] +
    text
      .slice(m[0].length)
      .replace(mark, (all: string, c: string) =>
        canonCurrency(c) === m[1] || CURRENCY_ISO[c.toLowerCase()] === m[1] ? "" : all
      )
  );
}

const quoted = (xs: readonly string[]) => xs.map((x) => `"${x}"`).join(", ");

const clip = (s: string, n = 80) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * A text node's words, sentence by sentence: each passing sentence's nodes; a failing one kept (to report) or, in the
 * last resort, gone. `tail`: the figure the text ends on, when its last sentence passed.
 */
function textNodes(
  text: string,
  ctx: Ctx,
  where: string,
  /** What follows this text in the page (a hero value's words after its figure). */
  after = ""
): { nodes: ChildNode[]; dropped: boolean; tail: Resolved | null } {
  const out: ChildNode[] = [];
  let dropped = false;
  let tail: Resolved | null = null;
  const parts = text.split(SENTENCE);
  parts.forEach((part, i) => {
    const last = i === parts.length - 1;
    const sep = last ? "" : " ";
    if (!part.trim()) {
      out.push(new Text(part + sep));
      return;
    }
    const s = sentenceNodes(part, ctx, where, last ? after : "");
    if (last) tail = s?.tail ?? null;
    if (s) out.push(...s.nodes, ...(sep ? [new Text(sep)] : []));
    else if (!ctx.dropRefs) out.push(new Text(part + sep));
    else dropped = true;
  });
  return { nodes: out, dropped, tail };
}

/* ── Units a source writes after a figure ───────────────────────── */

/**
 * The shared figure reader takes a figure's currency, per cent and scale into it ("USD 4.2 billion", "21%"), never a
 * physical unit: in "890 GW" the figure is "890", in "USD 150/kWh" it is "USD 150". The facts show the model the unit
 * right after the figure's mark ("890 [S1:n2] GW"); the page writes it after the token ("{S1:n2} GW"). 15 Nov: told
 * that code writes the unit, the model left it off ("126.1", "890", "USD 150 in 2020 to USD 52"). A unit here is energy,
 * power, mass, volume, distance or area, alone or "per" one of them.
 */
/**
 * G2 / F2: the physical units are the shared unit table's (rule:units, packages/shared/src/figures/units.ts), the
 * kinds a figure is counted in that the reader does not take into the figure itself. One-letter spellings ("t", "m",
 * "L") are left out here, as before: after a figure's mark "m" is as often "million" as "metres".
 */
const PHYSICAL: readonly UnitKind[] = [
  "power",
  "energy",
  "mass",
  "emissions",
  "volume",
  "flow",
  "distance",
  "area",
];
type UnitRes = {
  UNIT: string;
  AFTER_FIGURE: RegExp;
  UNIT_ONLY: RegExp;
  HEAD_PER: RegExp;
  UNIT_AT: RegExp;
};
let unitMemo: { table: UnitTable; res: UnitRes } | null = null;
/** The unit patterns, built from the table as the request's content scope resolves it (rebuilt when it changes). */
function units(): UnitRes {
  const table = unitTable();
  if (unitMemo?.table === table) return unitMemo.res;
  const spellings = [...new Set(unitSpellings(PHYSICAL, table))]
    .filter((x) => x.length > 1)
    .sort((a, b) => b.length - a.length)
    .map((x) => x.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/ /g, "[- ]?"));
  const UNIT = `(?:${spellings.join("|")})`;
  const res: UnitRes = {
    UNIT,
    AFTER_FIGURE: new RegExp(
      String.raw`^(?:\s?-\s?|\s)?(?:(\/|per\s+|a\s+)\s?)?(${UNIT})(?![\p{L}\p{N}])`,
      "u"
    ),
    UNIT_ONLY: new RegExp(String.raw`^${UNIT}$`, "u"),
    HEAD_PER: new RegExp(String.raw`\([^()]*?(?:\/|\bper\s+)(${UNIT})\s*\)`, "u"),
    UNIT_AT: new RegExp(
      String.raw`^\s*(?:-\s?)?(?:(\/|per\s+|a\s+)\s?)?(${UNIT})(?![\p{L}\p{N}])`,
      "u"
    ),
  };
  unitMemo = { table, res };
  return res;
}
const PREFIX: Record<string, string> = { kilo: "k", mega: "M", giga: "G", tera: "T" };

/** One spelling for a unit: "gigawatts" and "GW" are one unit, "tonnes" and "t" another. */
function canonUnit(u: string): string {
  // The table's own spelling for any of its spellings ("gigawatts" and "GW" are one unit).
  const known = unitOf(u.replace(/-/g, " ")) ?? unitOf(u);
  if (known) return known.unit.toLowerCase();
  const long = /^(kilo|mega|giga|tera)watt([- ]?hours?)?s?$/i.exec(u);
  if (long) return `${PREFIX[long[1]!.toLowerCase()]}W${long[2] ? "h" : ""}`.toLowerCase();
  if (/^(tonnes?|tons?)$/i.test(u)) return "t";
  if (/^(barrels?|bbl)$/i.test(u)) return "bbl";
  if (/^(hectares?|ha)$/i.test(u)) return "ha";
  return u.toLowerCase();
}

type Unit = { canon: string; per: boolean; shown: string };

const unitCache = new WeakMap<Facts, Map<string, Unit>>();

/** Every figure's unit as its source writes it right after the figure, by ref. */
function unitsOf(facts: Facts): Map<string, Unit> {
  let out = unitCache.get(facts);
  if (out) return out;
  out = new Map();
  for (const item of facts.items)
    for (const m of item.text.matchAll(/\[([A-Za-z]\d+:n\d+)\]/g)) {
      const u = units().AFTER_FIGURE.exec(item.text.slice(m.index + m[0].length));
      if (!u) continue;
      const per = u[1] ? (u[1] === "/" ? "/" : ` ${u[1].trim()} `) : " ";
      out.set(m[1]!, { canon: canonUnit(u[2]!), per: !!u[1], shown: `${per}${u[2]}` });
    }
  unitCache.set(facts, out);
  return out;
}

/** A figure's unit from its table column ("Capacity 2024 (GW)"): the column says it, the cell does not. */
function columnUnit(key: string, facts: Facts): Unit | null {
  const m = facts.book.get(key)?.measure;
  const u = m && !m.percent && !m.currency ? m.unit : null;
  if (u && units().UNIT_ONLY.test(u)) return { canon: canonUnit(u), per: false, shown: ` ${u}` };
  // A per-unit the column's header gives after its currency ("cost, mid (2024$/kWh)", 17 Nov r2 deck A slide 7): the
  // header reader keeps the currency and drops the "/kWh", so the chart's unit line printed "USD".
  const fig = facts.figures.get(key);
  const head = fig?.context.includes(" · ") ? fig.context.split(" · ").at(-1)! : "";
  const per = units().HEAD_PER.exec(head);
  return per ? { canon: canonUnit(per[1]!), per: true, shown: `/${per[1]}` } : null;
}

/**
 * fix-walk-1207 D: the unit a figure's own table row states, where its column's header gives none: a cell of the row
 * that is only a unit ("| 12 | GW |", the row's one figure), else a unit in brackets at the end of the row's label
 * ("Battery power (GW) | 12 | 14 |"). Read for checking only: code never prints it (unitNeeded does not use it).
 */
function rowUnit(key: string, facts: Facts): Unit | null {
  const fig = facts.figures.get(key);
  const item = fig ? facts.items.find((i) => i.id === fig.itemId) : undefined;
  const line = item?.text
    .split("\n")
    .find((l) => l.includes(`[${key}]`) && l.trim().startsWith("|"));
  if (!line) return null;
  const cells = line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
  const only = (u: string) => (units().UNIT_ONLY.test(u) ? u : null);
  const alone = (line.match(/\[[A-Za-z]\d+:n\d+\]/g) ?? []).length === 1;
  const inCell = alone ? cells.map(only).filter((u): u is string => !!u) : [];
  const label = /\(([^()]+)\)\s*$/.exec(cells[0] ?? "")?.[1]?.trim();
  const u = inCell.length === 1 ? inCell[0]! : inCell.length ? null : label ? only(label) : null;
  return u ? { canon: canonUnit(u), per: false, shown: ` ${u}` } : null;
}

const rowUnitCache = new WeakMap<Facts, Map<string, Unit | null>>();

/** rowUnit, once per figure (ownWords asks for it on every pass). */
function rowUnitCached(key: string, facts: Facts): Unit | null {
  let byKey = rowUnitCache.get(facts);
  if (!byKey) rowUnitCache.set(facts, (byKey = new Map()));
  if (!byKey.has(key)) byKey.set(key, rowUnit(key, facts));
  return byKey.get(key) ?? null;
}

/** Words without a rate's unit ("per GW of demand"): a unit after "per" is not the unit of a figure (fix-1412 S3). */
const withoutRates = (text: string): string => text.replace(/\bper\s+\S+/gi, " ");

/** Whether words name a unit (a hero's label "GWh of storage"), in any of its spellings. */
function mentionsUnit(text: string, unit: Unit): boolean {
  const re = new RegExp(String.raw`(?:^|[\s(/\d])(${units().UNIT})(?=$|[\s).,;:])`, "gu");
  for (const m of text.matchAll(re)) if (canonUnit(m[1]!) === unit.canon) return true;
  return false;
}

/** The unit a shown figure's refs state in their table rows (rowUnit), when they all state the same one. */
function rowUnitOf(r: Resolved, facts: Facts): Unit | null {
  if (r.calc && r.calc.op !== "sum") return null;
  const all = refsOfRes(r).map((k) => rowUnitCached(k, facts));
  const first = all[0];
  return first && all.every((u) => u?.canon === first.canon) ? first : null;
}

/**
 * A figure that is the base of a rate, not an amount: its source writes "per" right before it ("15 dwellings per 1,000
 * a year", 17 Nov r2 deck C slide 7, where "1,000" was charted as the homes "Required"). What the source says around it.
 */
export function perBase(ref: string, facts: Facts): string | null {
  const f = facts.figures.get(ref);
  const text = f ? (facts.items.find((i) => i.id === f.itemId)?.text ?? "") : "";
  const at = text.indexOf(`[${ref}]`);
  if (at < 0) return null;
  const before = text.slice(0, at);
  const m = new RegExp(String.raw`\bper\s+${escRe(f!.written)}\s*$`, "i").exec(before);
  if (!m) return null;
  const start = Math.max(0, before.lastIndexOf(" ", Math.max(0, m.index - 24)));
  return `${before.slice(start, m.index).trim()} per ${f!.written}${text.slice(at + ref.length + 2).split(/[.;,]/)[0]}`
    .replace(/\s+/g, " ")
    .trim();
}

/** The unit a shown figure needs after it: a ref's own (after it in its source, or its column's), or a sum's parts'. */
function unitNeeded(r: Resolved, facts: Facts): Unit | null {
  const first = unitOfRefs(r, facts);
  // A figure written with its unit ("| 150 GW [P1:n12] |", 17 Nov r2 deck A slide 2) already prints it: written again
  // after it, it read "150 GW GW".
  return first && !endsWithUnit(printedText(r), first) ? first : null;
}

/** The unit a figure's refs carry (after it in its source, or its column's), whether or not its own text prints it. */
function unitOfRefs(r: Resolved, facts: Facts): Unit | null {
  if (r.calc && r.calc.op !== "sum") return null;
  const units = unitsOf(facts);
  const all = refsOfRes(r).map((k) => units.get(k) ?? columnUnit(k, facts));
  const first = all[0];
  return first && all.every((u) => u && u.canon === first.canon && u.per === first.per)
    ? first
    : null;
}

/** The text a reader sees in some HTML (an SVG's text included), each tag a space. */
const seenText = (html: string): string =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ");

/**
 * A unit, a per cent or a scale printed twice in a row, as a reader sees it ("150 GW GW", "GW gigawatts", "% %"). A
 * unit over the same unit ("kg/kg", "MWh/MWh") is a ratio, a real unit, never a doubling (G1).
 */
export function unitsTwice(html: string): string[] {
  const text = seenText(html);
  const out: string[] = [];
  const re = new RegExp(
    String.raw`(?<![\p{L}\/])(${units().UNIT}|%|million|billion|trillion|thousand)\s*(${units().UNIT}|%|million|billion|trillion|thousand)(?![\p{L}\p{N}])`,
    "giu"
  );
  for (const m of text.matchAll(re)) {
    if (canonUnit(m[1]!) === canonUnit(m[2]!) && !out.includes(m[0].trim())) out.push(m[0].trim());
  }
  return out;
}

/** A figure's own text ends with this unit, in any spelling ("150 GW", "150 gigawatts", "USD 150/kWh"). */
export function endsWithUnit(text: string, unit: Unit): boolean {
  const m = new RegExp(String.raw`(?:\/|per\s+|\s|\d)(${units().UNIT})\s*$`, "u").exec(text);
  return !!m && canonUnit(m[1]!) === unit.canon;
}

/** A shown figure as the model wrote it: "{S1:n2}", "{sum S1:n2 S1:n3}". */
const tokenOf = (r: Resolved): string =>
  r.calc ? `{${r.calc.op} ${refsOfRes(r).join(" ")}}` : `{${r.key ?? refsOfRes(r)[0] ?? ""}}`;

/* ── Code's words after a figure ────────────────────────────────── */

/** The words code writes for a figure besides its numeral: its physical unit, currency, per cent and scale. */
type OwnWords = {
  unit: Unit | null;
  /**
   * fix-walk-1207 D: the unit the figure's own table row states, when code writes no unit for it (`unit` null): a unit
   * the writer types beside it that is this one is the writer's and stays; code never writes it itself.
   */
  stated?: Unit | null;
  currency: string | null;
  percent: boolean;
  scale: string | null;
  pp: boolean;
};

const SCALE_CANON: Record<string, string> = {
  thousand: "thousand",
  million: "million",
  mn: "million",
  mln: "million",
  billion: "billion",
  bn: "billion",
  trillion: "trillion",
  tn: "trillion",
  crore: "crore",
  cr: "crore",
  lakh: "lakh",
};
const canonScale = (s: string): string => {
  const k = s.toLowerCase().replace(/s$/, "");
  return SCALE_CANON[k] ?? SCALE_CANON[s.toLowerCase()] ?? k;
};
const canonCurrency = (c: string): string =>
  CURRENCY_ISO[c.toLowerCase()] ??
  CURRENCY_ISO[c.toLowerCase().replace(/\.$/, "")] ??
  c.toUpperCase();

function ownWords(r: Resolved, facts: Facts): OwnWords {
  const m = r.measure === "pp" ? null : r.measure;
  return {
    // The figure's own unit, printed by its text or after it: typed beside it, it is code's either way.
    unit: unitOfRefs(r, facts),
    stated: rowUnitOf(r, facts),
    currency: m?.currency ? canonCurrency(m.currency) : null,
    percent: !!m?.percent,
    scale: m?.scale ? canonScale(m.scale) : null,
    pp: r.measure === "pp",
  };
}

/** A per cent, a scale word, a currency, or percentage points, after any spaces or line breaks. */
const WORD_AT = new RegExp(
  String.raw`^\s*(?:(%|per\s?cent\b|percent\b)|(thousand|millions?|billions?|trillions?|crores?|lakhs?|mln|bn|mn|tn|cr)(?![\p{L}\p{N}])|(${CURRENCY_MARKS})(?![\p{L}\p{N}])|(pp|percentage points?)(?![\p{L}\p{N}]))`,
  "iu"
);
/** A currency mark right before a figure (after any spaces or line breaks). */
const CURRENCY_BEFORE = new RegExp(String.raw`(?<![\p{L}\p{N}])(${CURRENCY_MARKS})\s*$`, "iu");

type Typed = { wrote: string; ours: boolean };

/**
 * Code's words typed at the start of `s`, right after a figure: how far they run (spaces included) and each as typed,
 * with whether it is the figure's own (the same unit in any spelling, its currency, its per cent, its scale). `ownOnly`:
 * stop at the first word that is not the figure's own (past the figure's value, a label's words are the model's).
 */
function codeWordsAt(s: string, own: OwnWords, ownOnly = false): { len: number; typed: Typed[] } {
  let at = 0;
  const typed: Typed[] = [];
  for (let k = 0; k < 4; k++) {
    const rest = s.slice(at);
    const u = units().UNIT_AT.exec(rest);
    const m = u ? null : WORD_AT.exec(rest);
    if (!u && !m) break;
    // fix-walk-1207 D: the unit the figure's row states, typed by the writer, is its words: it stays (no finding).
    if (u && !own.unit && own.stated && !u[1] && canonUnit(u[2]!) === own.stated.canon) break;
    const ours = u
      ? !!own.unit && canonUnit(u[2]!) === own.unit.canon
      : m![1]
        ? own.percent
        : m![2]
          ? canonScale(m![2]) === own.scale
          : m![3]
            ? canonCurrency(m![3]) === own.currency
            : own.pp;
    if (ownOnly && !ours) break;
    const said = (u ?? m)![0];
    typed.push({ wrote: said.trim(), ours });
    at += said.length;
  }
  return { len: at, typed };
}

/** How far the code words at the head of `s` run (a unit, a scale, "per cent"), whoever's they are (hand.ts readsAs). */
export const codeWordsLength = (s: string) =>
  codeWordsAt(s, { unit: null, currency: null, percent: false, scale: null, pp: false }).len;

/** A currency mark typed right before a figure that code writes with its currency: how long it runs, and what it is. */
function currencyBefore(s: string, own: OwnWords): { len: number; typed: Typed[] } {
  const m = CURRENCY_BEFORE.exec(s);
  if (!m) return { len: 0, typed: [] };
  return {
    len: m[0].length,
    typed: [{ wrote: m[1]!, ours: canonCurrency(m[1]!) === own.currency }],
  };
}

/** A unit typed beside a figure that is not its own: code took it out; the fix round hears of it (soft). */
function unitFinding(num: Resolved, wrote: string, where: string, facts: Facts): Failure {
  const w = checkLines();
  const own = ownWords(num, facts);
  const unit = [own.currency, own.percent ? "%" : "", own.scale, own.unit?.shown.trim()]
    .filter(Boolean)
    .join(" ");
  return {
    text: unit
      ? fill(w.unit_wrong, { where, token: tokenOf(num), wrote, unit })
      : fill(w.unit_extra, { where, token: tokenOf(num), wrote, written: num.text }),
    refs: refsOfRes(num),
    soft: "units",
  };
}

/** Inline wrappers a figure's words run on past ("<b>{ref}</b> GW"), and the display values that hold a figure. */
const INLINE_TAGS = new Set("span strong b em i small sup sub".split(" "));
const DISPLAY_VALUE = /\bss-(?:hero|tile)-value\b/;

/**
 * The text nodes after `node` in reading order, as far as its words run (past inline wrappers and a display value).
 * `beyond`: past the display value the figure is in (a label's words, where only the figure's own are code's).
 */
function* textsAfter(node: ChildNode): Generator<{ text: Text; beyond: boolean }> {
  let beyond = false;
  function* within(el: Element): Generator<{ text: Text; beyond: boolean }> {
    if (el.attribs["data-chart"] !== undefined) return;
    for (const c of el.children) {
      if (c instanceof Text) yield { text: c, beyond };
      else if (c instanceof Element) yield* within(c);
    }
  }
  for (let n: ChildNode | null = node; n; ) {
    for (let s = n.next; s; s = s.next) {
      if (s instanceof Text) yield { text: s, beyond };
      else if (s instanceof Element) yield* within(s);
    }
    const up: ParentNode | null = n.parent;
    const value: boolean = up instanceof Element && DISPLAY_VALUE.test(up.attribs.class ?? "");
    n = up instanceof Element && (INLINE_TAGS.has(up.name) || value) ? up : null;
    if (value) beyond = true;
  }
}

/**
 * After a figure that ends its text node: code's words typed in the nodes that follow it (a sibling ss-unit span, the
 * words after an inline wrapper, a block sibling) come out, since code writes them; past the display value the figure
 * is in, only the figure's own words do (a label's other words are the model's). An element left empty by that goes
 * with them: no words and nothing else in it (never a table cell, never a chart's slot). What was typed, for the soft
 * finding.
 */
function consumeAfter(node: ChildNode, own: OwnWords): Typed[] {
  const typed: Typed[] = [];
  const emptied: Text[] = [];
  let seen = 0;
  for (const { text: t, beyond } of textsAfter(node)) {
    if (++seen > 12) break;
    if (!t.data.trim()) continue;
    const c = codeWordsAt(t.data, own, beyond);
    if (!c.len) break;
    t.data = t.data.slice(c.len);
    typed.push(...c.typed);
    if (t.data.trim()) break;
    emptied.push(t);
  }
  for (const t of emptied) {
    let el: ParentNode | null = t.parent;
    while (
      el instanceof Element &&
      el.parent &&
      !KEEP_EMPTY.has(el.name) &&
      el.attribs["data-chart"] === undefined &&
      !el.children.some((c) => c instanceof Element) &&
      !textOf(el).trim()
    ) {
      const up: ParentNode | null = el.parent;
      replaceWith(el, []);
      el = up;
    }
  }
  return typed;
}

/** Cells keep their place in a table, even empty. */
const KEEP_EMPTY = new Set(["td", "th", "tr", "tbody", "thead", "tfoot", "table"]);

const textOf = (el: Element): string =>
  el.children
    .map((c) => (c instanceof Text ? c.data : c instanceof Element ? textOf(c) : ""))
    .join("");

/** A heading or a kicker: the words over a card's or a block's figures (fix-1412 S3). */
const isHead = (el: Element) =>
  /^h[1-6]$/.test(el.name) || /\bss-kicker\b/.test(el.attribs.class ?? "");
/** A card: a box whose headings speak for the figures in it (fix-1412 S3). */
const CARD_CLASS = /(?:^|\s)ss-(?:card|panel|tile|hero)(?=\s|$)/;
const isCard = (el: Element) => CARD_CLASS.test(el.attribs.class ?? "");
/** The text blocks a heading just before speaks for (never a row, a grid or a card: their own headings do). */
const UNDER_HEAD = new Set(["p", "ul", "ol"]);

/**
 * fix-1412 S3: the headings over an element's figures: a card's own headings and kickers (at any depth, but not those
 * of a card inside it: a sibling card's heading never speaks for another's figures), and for a paragraph or a list the
 * nearest heading among the siblings written before it. Each without its rates' units (fix-1412b: "Cost per GW").
 */
function headsOver(el: Element): string {
  const own: string[] = [];
  if (isCard(el)) {
    const find = (n: Element) => {
      for (const c of n.children)
        if (c instanceof Element && !isCard(c)) {
          if (isHead(c)) own.push(withoutRates(textOf(c)));
          else find(c);
        }
    };
    find(el);
  }
  if (UNDER_HEAD.has(el.name))
    for (let p = el.prev; p; p = p.prev)
      if (p instanceof Element) {
        if (isHead(p)) own.push(withoutRates(textOf(p)));
        break;
      }
  return own.join(" ");
}

/* ── Charts ─────────────────────────────────────────────────────── */

const PX_TO_PT = 0.75;

/**
 * A chart as code drew it; `data` its values as resolved (the deck's .pptx draws them as a native chart). `view`: what
 * code's own drawing was laid out from (bar rows, a line), which the .pptx lays out again in its slot, so the page and
 * the file are one layout (bars.ts, lines.ts).
 */
type Drawn = {
  svg: string;
  refs: string[];
  failures: Failure[];
  data?: BlockData;
  view?: ChartView;
};

/** What bar rows or a line chart are laid out from, as code drew them on the page, and the size (px) it drew them at. */
export type ChartView = ({ kind: "bars"; input: BarRowsIn } | { kind: "line"; input: LineIn }) & {
  size: { w: number; h: number };
};

const drawnBars = (input: BarRowsIn, size: { w: number; h: number }) => ({
  svg: barRowsSvg(input, size),
  view: { kind: "bars", input, size } as const,
});
const drawnLine = (input: LineIn, size: { w: number; h: number }) => ({
  svg: lineSvg(input, size),
  view: { kind: "line", input, size } as const,
});

/**
 * A chart code drew itself (bar rows, a line), laid out again for its .pptx slot (`slot`, px) at the size the page drew
 * it, fitted into the slot as the page's SVG is (its viewBox, "meet"): the same layout at the same scale.
 */
export function viewElements(
  view: ChartView,
  slot: { w: number; h: number },
  at: Omit<Placing, "scale">
): El[] {
  const scale = Math.min(slot.w / view.size.w, slot.h / view.size.h) * PX_TO_PT;
  const placing = { ...at, scale };
  return view.kind === "bars"
    ? barRowsElements(view.input, view.size, placing)
    : lineElements(view.input, view.size, placing);
}

/** A figure token as code reads it in a chart spec or a body (the source's id, then the figure's number). */
export const REF_TOKEN = /([A-Za-z]\d+:n\d+)/g;

/** The words of a chart spec (titles, labels, names): what the model typed, for the stray-figure check. */
function chartWords(v: unknown, key = "", out: string[] = []): string[] {
  if (typeof v === "string") {
    if (["title", "label", "name", "x_title", "y_title", "focus"].includes(key)) out.push(v);
    else if (key === "labels") out.push(v);
    return out;
  }
  if (Array.isArray(v)) v.forEach((x) => chartWords(x, key, out));
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v))
      if (k !== "value" && k !== "values" && k !== "x" && k !== "y" && k !== "size")
        chartWords(x, k, out);
  return out;
}

/** Blocks that name a figure: a qualifier at their end has no figure after it. */
const LABEL_CLASS = /\bss-(?:hero-label|tile-label|chip)\b/;
/** Blocks a reader reads on their own: one that starts on a joining word was cut from a sentence. */
const BLOCK_TAGS = new Set(["p", "li", "h2", "h3", "h4", "blockquote", "figcaption", "div"]);
/** A tile's or hero's label reads on from its value ("of global capacity"): that is the kit's, not a cut sentence. */
const READS_ON = /\bss-(?:hero-label|tile-label|unit|follow|kicker)\b/;

/**
 * What code notices in one block's words before its figures are written, hints for the reviewer (hints.ts; nothing is
 * cut): a label that ends on a qualifier with no figure after it, and a block that starts mid-sentence.
 */
export function blockFindings(node: Element, where: string): Failure[] {
  const w = checkLines();
  const cls = node.attribs.class ?? "";
  const said = textOf(node).replace(/\s+/g, " ").trim();
  const out: Failure[] = [];
  if (!said) return out;
  if (LABEL_CLASS.test(cls) || node.name === "figcaption") {
    const q = QUALIFIER_TAIL().exec(said);
    if (q)
      out.push({
        text: fill(w.label_qualifier, { where, text: clip(said), word: q[1]! }),
        soft: "hint",
      });
  }
  // Only the block whose own words start the text: a wrapper whose first child is a block is checked as that child.
  const first = node.children.find((c) => !(c instanceof Text && !c.data.trim()));
  const nested = first instanceof Element && BLOCK_TAGS.has(first.name);
  if (BLOCK_TAGS.has(node.name) && !nested && !READS_ON.test(cls) && JOINING().test(said))
    out.push({ text: fill(w.mid_sentence, { where, text: clip(said, 60) }), soft: "hint" });
  return out;
}

/** A label's words with a qualifier left at their end ("…stock, nearly"): the label, or null when it is whole. */
export function qualifierTail(label: string): string | null {
  return QUALIFIER_TAIL().exec(label.trim())?.[1] ?? null;
}

/** A chart's labels as the model wrote them: its bars', points', parts' and steps'. */
function chartLabels(block: Record<string, unknown>): string[] {
  const out: string[] = [];
  const take = (v: unknown) => {
    const label = (v as { label?: unknown } | null)?.label;
    if (typeof label === "string") out.push(label);
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  for (const s of list(block.series))
    for (const p of list((s as { points?: unknown })?.points)) take(p);
  for (const k of ["items", "parts", "steps"]) for (const p of list(block[k])) take(p);
  take(block.start);
  take(block.end);
  for (const l of list(block.labels)) if (typeof l === "string") out.push(l);
  return [...new Set(out)];
}

/**
 * A chart's words that name nothing (pass 2, item 4, 16 Nov B6): a label that ends in a qualifier ("H1 2025 · up to")
 * or names no period or thing ("Comparison baseline"), and a chart of plain counts whose title does not say what they
 * count (its unit line printed only "2025"). Hints for the reviewer: the chart is drawn.
 */
function chartLabelFailures(
  block: Record<string, unknown>,
  where: string,
  id: string,
  refs: readonly string[],
  facts: Facts,
  unit: Unit | null,
  /** The chart's figures mix a unit with figures that do not share it (chartUnit): no unit is printed. */
  mixed = false
): Failure[] {
  const w = checkLines();
  const out: Failure[] = [];
  for (const raw of chartLabels(block)) {
    const label = raw.trim();
    const q = QUALIFIER_TAIL().exec(label);
    if (q)
      out.push({
        text: fill(w.chart_label_qualifier, { where, label, word: q[1]! }),
        chart: id,
        soft: "hint",
      });
    else if (VAGUE_LABEL().test(label))
      out.push({ text: fill(w.chart_label_vague, { where, label }), chart: id, soft: "hint" });
  }
  const title = typeof block.title === "string" ? block.title : "";
  const counts = (rs: readonly string[], m: boolean) =>
    rs.length > 0 && (m || rs.every((k) => baseOf(k, facts) === "|||"));
  // A combo's columns and its line are two measures, each on its own axis: each says what it counts in its name.
  if (block.type === "combo") {
    for (const g of comboGroups(block)) {
      const u = chartUnit(g.refs, facts);
      if (!u.unit && counts(g.refs, u.mixed) && !titleCounts(g.name))
        out.push({ text: fill(w.chart_count, { where, title: g.name }), chart: id, soft: "hint" });
    }
    return out;
  }
  // Bar rows print each value's unit after it, and a scatter's axis titles name its measures.
  const plain =
    block.type !== "bar_ranked" && block.type !== "scatter" && !unit && counts(refs, mixed);
  if (plain && !titleCounts(title))
    out.push({ text: fill(w.chart_count, { where, title }), chart: id, soft: "hint" });
  return out;
}

/**
 * A chart's references by the measure each shows: a scatter's x values', y values' and sizes'; a combo's columns' and
 * its line's; any other chart's all together (one measure).
 */
function measuresOf(block: Record<string, unknown>, refs: string[]): string[][] {
  const refsIn = (x: unknown) => [...new Set(JSON.stringify(x ?? null).match(REF_TOKEN) ?? [])];
  if (block.type === "scatter") {
    const items = Array.isArray(block.items) ? (block.items as Record<string, unknown>[]) : [];
    return (["x", "y", "size"] as const)
      .map((k) => refsIn(items.map((i) => i?.[k])))
      .filter((m) => m.length > 0);
  }
  if (block.type === "combo") return comboGroups(block).map((g) => g.refs);
  return [refs];
}

/** A combo's two measures as written: its columns' references and its line's, each with the name its legend shows. */
function comboGroups(block: Record<string, unknown>): { name: string; refs: string[] }[] {
  const refsIn = (x: unknown) => [...new Set(JSON.stringify(x ?? null).match(REF_TOKEN) ?? [])];
  const named = (x: unknown) =>
    x && typeof x === "object" && typeof (x as { name?: unknown }).name === "string"
      ? (x as { name: string }).name
      : "";
  const bars = Array.isArray(block.bars) ? block.bars : [];
  return [
    { name: bars.map(named).filter(Boolean).join(", "), refs: refsIn(block.bars) },
    { name: named(block.line), refs: refsIn(block.line) },
  ].filter((g) => g.refs.length > 0);
}

/** A chart's resolved values by the measure each shows, as measuresOf splits its references. */
function measureGroupsOf(data: BlockData): Resolved[][] {
  if (data.type === "scatter")
    return [
      data.items.map((i) => i.x),
      data.items.map((i) => i.y),
      data.items.flatMap((i) => (i.size ? [i.size] : [])),
    ].filter((g) => g.length > 0);
  if (data.type === "combo")
    return [resolvedIn(data.bars), resolvedIn(data.line)].filter((g) => g.length > 0);
  return [resolvedIn(data)];
}

/** One chart drawn from its spec at its slot's size, or why it can't be. */
function drawChart(
  raw: unknown,
  facts: Facts,
  palette: DesignPalette,
  sources: ReadonlySet<string>,
  names: readonly string[] = [],
  ground: "dark" | "light" = "light"
): Drawn & { id: string } {
  const spec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const id = typeof spec.id === "string" && CHART_ID.test(spec.id) ? spec.id : "";
  const w = checkLines();
  const where = fill(w.where_chart, { id: id || "?" });
  const fail = (text: string): Drawn & { id: string } => ({
    id,
    svg: "",
    refs: [],
    failures: [{ text, chart: id }],
  });
  if (!id) return fail(w.chart_no_id);
  const { id: _id, w: slotW, h: slotH, icons: iconsAsked, ...block } = spec;
  if (!isSimpleslidesChart(block.type))
    return fail(fill(w.chart_type, { where, types: SIMPLESLIDES_CHART_KINDS.join(", ") }));
  if ("from_table" in block) return fail(fill(w.chart_table, { where }));
  const parsed = BlockSchema.safeParse(tidy(block));
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return fail(
      fill(w.chart_shape, { where, issue: i ? `${i.path.join(".")}: ${i.message}` : "" })
    );
  }
  const failures: Failure[] = [];
  const stray = chartWords(block).flatMap((t) => strayFigures(t, names));
  if (stray.length)
    failures.push({ text: fill(w.chart_words, { where, figures: quoted(stray) }), chart: id });
  const refs = [...new Set(JSON.stringify(block).match(REF_TOKEN) ?? [])];
  for (const ref of refs) {
    const fig = facts.figures.get(ref);
    if (!fig) failures.push({ text: fill(w.not_fact, { where, ref }), chart: id });
    else if (!sources.has(fig.sourceId))
      failures.push({
        text: fill(w.other_source, { where, ref, written: fig.written, source: fig.sourceId }),
        chart: id,
      });
  }
  // A chart is one measure, so its values share one unit (pass 2, item 4): a figure its source writes without the unit
  // its siblings carry ("USD 207 in the low case … USD 279/kWh") is that measure too. Code prints it on the chart's unit
  // line with the currency and scale ("USD per kWh", "GW, 2024–2030"); bar rows draw it after each value.
  // A scatter holds one measure per axis (x, y, and a bubble's size), a combo one for its columns and one for its line:
  // each is checked as a chart's one measure is.
  const measured = measuresOf(block, refs).map((m) => ({ refs: m, ...chartUnit(m, facts) }));
  const { unit, mixed } =
    block.type === "scatter" || block.type === "combo"
      ? { unit: null, mixed: measured.some((m) => m.mixed) }
      : (measured[0] ?? { unit: null, mixed: false });
  // One measure per chart (17 Nov r2 deck C slide 7: a rate per 1,000 dwellings beside the "1,000" it is per). Code
  // fails a chart only on what it can prove: a unit it reads beside one it cannot ("USD 334/kWh" and "USD 207 per
  // vehicle"), two different units, currencies or a share beside an amount (measureClash), or a rate's base shown as
  // an amount (perBase). The chart is still drawn and never taken out: the fix rounds hear of it ("check").
  const clashes = measured.map((m) => (m.unread.length ? m.unread : measureClash(m.refs, facts)));
  for (const clash of clashes)
    if (clash.length)
      failures.push({
        text: fill(w.chart_units_mixed, { where, units: clash.join(", ") }),
        chart: id,
        soft: "check",
      });
  for (const ref of refs) {
    const base = perBase(ref, facts);
    if (base)
      failures.push({
        text: fill(w.per_base, { where, ref, said: base }),
        refs: [ref],
        chart: id,
        soft: "check",
      });
  }
  // Every value carries its unit somewhere a reader sees it: a chart whose figures do not all state the unit some of
  // them carry prints none, so the writer hears of it (17 Nov r2 deck A slide 7 printed "USD" for USD/kWh).
  // Said once a chart, however many of its measures miss it.
  if (
    measured.some(
      (m, i) =>
        m.mixed &&
        !clashes[i]!.length &&
        m.refs.some((k) => unitsOf(facts).get(k) ?? columnUnit(k, facts))
    )
  )
    failures.push({ text: fill(w.chart_unit_partial, { where }), chart: id, soft: "check" });
  // Words that name nothing are hints: the chart is drawn, and the reviewer reads them.
  const soft = chartLabelFailures(block, where, id, refs, facts, unit, mixed);
  // Each measure read in its own unit (a scatter's x in USD, its y in GW), so each axis title and column header says it.
  const unitByRef = new Map(
    measured.flatMap((m) => (m.unit ? m.refs.map((k) => [k, m.unit!] as const) : []))
  );
  const r = new Resolver(unitByRef.size ? unitScopeOf(facts, unitByRef) : scopeOf(facts));
  const read = resolveBlock(r, parsed.data, where);
  for (const f of r.failures) failures.push({ text: f.reason, chart: id });
  // Code verifies the values it draws (UAE deck, 26 Nov: "around 4.4" beside "3.47" under "(mn b/d)" drew 0.0000044):
  // a value a scale step alone sets ≥1000× apart from the rest is drawn as written, in the chart's scale, and the
  // writer hears of it. Never drawn silently. The page, its labels and the .pptx's native chart all draw `data`.
  // Each measure is read against its own values only: a scatter's count of staff is never a slip beside its USD million,
  // a combo's line never beside its columns.
  const steps = (read ? measureGroupsOf(read) : [])
    .map((g) => scaleStep(g))
    .filter((x): x is NonNullable<typeof x> => !!x);
  const data = read && steps.reduce((d, step) => withScaleStep(d, step), read);
  for (const step of steps)
    failures.push({
      text: fill(w.chart_scale_step, {
        where,
        figures: quoted(step.texts),
        scale: step.scale,
      }),
      refs: step.refs,
      chart: id,
      soft: "check",
    });
  // A chart with a hard failure is not drawn; its "check" findings ride with it when it is.
  const blocked = () => failures.some((x) => !x.soft);
  const drawnWith = () => [...failures, ...soft];
  if (!data)
    return failures.length
      ? { id, svg: "", refs, failures }
      : fail(fill(w.chart_unread, { where, type: String(block.type) }));
  // An area's or a combo's series each hold one value per label: a point with no period has no place on either axis.
  if (data.type === "area" || data.type === "combo") {
    const series = data.type === "area" ? data.series : [...data.bars, data.line];
    const off = series.find((x) => x.values.length !== data.labels.length);
    if (off)
      failures.push({
        text: fill(w.chart_shape, {
          where,
          issue: `"${off.name}" has ${off.values.length} values for ${data.labels.length} labels`,
        }),
        chart: id,
      });
  }
  // A combo's line is a rate or share on its own axis (prompt:slides.WRITE), read from the values it draws (a growth
  // worked out from two amounts is a rate). A line on the columns' own measure (the same currency and unit, at any
  // scale) would set one measure on two scales, so a smaller line could stand above the columns: refused. Any other
  // amount there is drawn, and the writer hears of it.
  if (data.type === "combo") {
    const amounts = data.line.values.filter(
      (v): v is Resolved & { measure: Exclude<Resolved["measure"], "pp"> } =>
        !!v && v.measure !== "pp" && !v.measure.percent && !v.rate
    );
    const one = amounts.length
      ? oneMeasure(
          data.bars.flatMap((x) => x.values),
          data.line.values
        )
      : null;
    if (one)
      failures.push({
        text: fill(w.combo_one_measure, { where, line: data.line.name, unit: one }),
        chart: id,
      });
    else if (amounts.length && !failures.some((x) => !x.soft))
      failures.push({
        text: fill(w.combo_line_rate, { where, line: data.line.name }),
        chart: id,
        soft: "check",
      });
  }
  // A figure is never drawn without its sign (signs.ts): a chart that cannot show a value below zero is not drawn.
  for (const s of signFailures(data, (v) => !!rangeOf({ ...v, text: printedText(v) })))
    failures.push({ text: fill(w[s.key], { where, ...s.vars }), chart: id });
  // Icons beside bar labels (W2-B): bar rows only, one per bar, every one a listed icon, at most MAX_ICON_BARS bars.
  // Anything else draws none, and the reviewer hears why: the chart itself is drawn as ever.
  const icons = chartIcons(iconsAsked, data, where, id, soft);
  // The chart is drawn at the size the model gave its slot (a size that is no number is the default's).
  const box = { x: 0, y: 0, w: sizeOr(slotW, 640) * PX_TO_PT, h: sizeOr(slotH, 360) * PX_TO_PT };
  if (data.type === "bar_ranked") {
    // Each row needs room for its label and its bar: at most one row per 34px of the slot under the title.
    if (data.items.length > Math.max(1, Math.floor((box.h / PX_TO_PT - 34) / 34)))
      failures.push({
        text: fill(w.chart_room, { where, reason: `${data.items.length} bars do not fit` }),
        chart: id,
      });
    // A range is drawn low to high (bars.ts rangeOf); one whose ends code cannot read is never drawn as one bar.
    for (const it of data.items)
      if (rangeOf({ ...it.value, text: printedText(it.value) }) === false)
        failures.push({
          text: fill(w.chart_range, { where, text: printedText(it.value) }),
          chart: id,
        });
    if (blocked()) return { id, svg: "", refs, failures };
    const px = { w: box.w / PX_TO_PT, h: box.h / PX_TO_PT };
    const drawn = drawnBars(
      // Each value as code prints it (its column's currency and scale with a bare cell), the unit small after it.
      barRowsIn(
        {
          ...data,
          items: data.items.map((it) => ({
            ...it,
            value: { ...it.value, text: printedText(it.value) },
          })),
          ...(icons ? { icons } : {}),
        },
        (v) =>
          unitNeeded(v, facts)?.shown ??
          (unit && v.measure !== "pp" && v.measure.unit && !endsWithUnit(v.text, unit)
            ? unit.shown
            : "")
      ),
      px
    );
    // fix-walk-1207 C: a label that runs under its bar even a step smaller is the writer's to shorten (drawn as ever).
    if (barLabelsCut(drawn.view.input, px))
      failures.push({
        text: fill(w.chart_room, { where, reason: w.bar_label_long }),
        chart: id,
        soft: "check",
      });
    return { id, data, failures: drawnWith(), ...drawn, refs };
  }
  // A line is code's own drawing on a page (lines.ts): y labels inside the box, years spaced by time, zero on the axis
  // unless the Bench says to cut it round the data (setting:slides.line_zero), the unit in full. The shared block stays
  // the .pptx's.
  if (data.type === "line") {
    const values = data.series.flatMap((s) => s.values).filter((v): v is Resolved => !!v);
    const scales = new Set(
      values.map((v) => (v.measure === "pp" ? "pp" : (v.measure.scale ?? "")))
    );
    if (scales.size <= 1) {
      if (blocked()) return { id, svg: "", refs, failures };
      const px = { w: box.w / PX_TO_PT, h: box.h / PX_TO_PT };
      return {
        id,
        data,
        failures: drawnWith(),
        ...drawnLine(
          lineIn(
            data,
            lineUnitLine(values, unit, data.labels),
            numeralOf,
            // The axis is in the unit line's scale ("USD billion"), as the point labels are.
            (v) =>
              v.value /
              (v.measure !== "pp" && !v.measure.percent ? unitsOfValues(values).scale : 1),
            lineZero()
          ),
          px
        ),
        refs,
      };
    }
  }
  // Laid out at the kit's steps it is drawn at (KIT_BLOCK_SIZES), so the room checks measure what the page shows.
  const f = new Frame(
    ground === "dark" ? darkPalette(palette) : housePalette(palette),
    false,
    KIT_BLOCK_SIZES
  );
  drawBlock(f, data, box, "full");
  for (const o of f.over)
    failures.push({ text: fill(w.chart_room, { where, reason: o }), chart: id });
  if (blocked()) return { id, svg: "", refs, failures };
  return {
    id,
    data,
    // The words in the kit's type (chart-type.ts): a step of its scale for each size the layout set (points, so the
    // step's px times 0.75 in the drawing's viewBox), its face inherited from the page.
    svg: elementsToSvg(f.els, box, {
      font: fontStack(palette),
      id,
      kit: (pt) => sized(stepOf(pt / PX_TO_PT), "", PX_TO_PT),
    }),
    refs,
    failures: drawnWith(),
  };
}

/**
 * A chart's icons (`"icons": [...]` beside its id), when they can be drawn: on bar rows, one listed icon per bar, at most
 * MAX_ICON_BARS bars. Otherwise none, with a hint for the reviewer in `soft` (code proves the rule, but an icon is never
 * worth a fix round). Absent when the chart asks for none.
 */
function chartIcons(
  asked: unknown,
  data: BlockData,
  where: string,
  chart: string,
  soft: Failure[]
): string[] | undefined {
  if (asked === undefined) return undefined;
  const w = checkLines();
  const no = (reason: string) => {
    soft.push({ text: fill(w.chart_icons, { where, reason }), chart, soft: "hint" });
    return undefined;
  };
  if (data.type !== "bar_ranked") return no(w.icons_bars_only);
  if (!Array.isArray(asked) || asked.some((x) => typeof x !== "string")) return no(w.icons_names);
  if (asked.length !== data.items.length)
    return no(fill(w.icons_count, { n: String(asked.length), bars: String(data.items.length) }));
  if (data.items.length > MAX_ICON_BARS)
    return no(fill(w.icons_many, { max: String(MAX_ICON_BARS) }));
  const unknown = (asked as string[]).filter((x) => iconBody(x) === null);
  if (unknown.length) return no(fill(w.icon_unknown, { names: quoted(unknown) }));
  return asked as string[];
}

/**
 * A drawn chart's values laid out by the design library for PowerPoint (the deck's .pptx, export-pptx.ts): its elements
 * in points inside `box` (pt), the chart itself a native chart (its series, categories, colours and number formats,
 * editable in PowerPoint) and its title and unit lines as words, in the kit's sizes and the ground's palette. The same
 * values the page's drawing shows; bar rows and lines are drawn by the library's own blocks there.
 */
export function chartElements(
  data: BlockData,
  palette: DesignPalette,
  dark: boolean,
  box: { x: number; y: number; w: number; h: number }
): El[] {
  const f = new Frame(dark ? darkPalette(palette) : housePalette(palette), false, KIT_BLOCK_SIZES);
  drawBlock(f, data, box, "full");
  return f.els;
}

/** The theme as simpleslides charts draw in it: the house face (the run's look's, when it sets one). */
const housePalette = (p: DesignPalette): DesignPalette => ({ ...p, font: houseFace() });

/**
 * The theme's dark-ground twin, for a chart drawn on the dark ground (look study: the dark series), on the page and in
 * the deck's .pptx alike (chartElements). colour-gaps: series 2 on are the palette's `darkSeries` where it sets them
 * (each at least 3:1 on the dark ground), its light `series` past them; without it, the light series as before.
 */
function darkPalette(p: DesignPalette): DesignPalette {
  const t = tokensOf(p);
  const dark = p.darkSeries ?? [];
  return {
    ...housePalette(p),
    paper: t.darkGround,
    ink: t.darkBody,
    inkMuted: t.darkMuted,
    inkFaint: t.darkFaint,
    rule: t.darkRule,
    gridline: t.darkRule,
    titleInk: t.darkTitle,
    eyebrowInk: t.darkAccent,
    accent: t.darkAccent,
    grey: t.darkSeriesContext,
    tint: t.darkPanel,
    series: [t.darkSeriesLead, ...dark, ...p.series.slice(1 + dark.length)],
    tableRule: t.darkRule,
    tableHeadRule: t.darkTitle,
    tableHeadInk: t.darkTitle,
  };
}
/** A size the model gave in px, or the default when it gave none (no number, or not above zero). */
const sizeOr = (v: unknown, d: number): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d;

/** A chart's height in px as code draws it: its spec's (drawChart's box). */
const chartHeightOf = (spec: unknown): number =>
  sizeOr((spec as { h?: unknown } | undefined)?.h, 360);

const scopeOf = (facts: Facts): SectionContext => ({
  section: "deck",
  scope: { section: "deck", get: (ref: string) => facts.book.get(ref) },
  tables: [],
});

/** What a figure counts apart from its physical unit: its currency, per cent and scale. */
const baseOf = (ref: string, facts: Facts): string | null => {
  const m = facts.book.get(ref)?.measure;
  return m ? `${m.currency ?? ""}|${m.percent ? "%" : ""}|${m.scale ?? ""}|${m.unit ?? ""}` : null;
};

/** Two figures stated together: in one sentence of one item, or in one column of one table. */
function together(a: string, b: string, facts: Facts): boolean {
  const x = facts.figures.get(a);
  const y = facts.figures.get(b);
  if (!x || !y || x.itemId !== y.itemId) return false;
  const cell = (c: string) => c.includes(" · ");
  if (cell(x.context) !== cell(y.context)) return false;
  const norm = (c: string) =>
    cell(c) ? c.split(" · ").at(-1)!.trim() : c.replace(/\s+/g, " ").trim();
  return norm(x.context) === norm(y.context);
}

/** A "per" unit after a figure's mark that code does not read as a unit ("per vehicle", "/home"), as written. */
function unreadUnit(ref: string, facts: Facts): string | null {
  const f = facts.figures.get(ref);
  const text = f ? (facts.items.find((i) => i.id === f.itemId)?.text ?? "") : "";
  const at = text.indexOf(`[${ref}]`);
  if (at < 0) return null;
  const after = text.slice(at + ref.length + 2);
  if (units().AFTER_FIGURE.test(after)) return null;
  const m = /^\s?(\/\s?|per\s+)(\p{L}+)/u.exec(after);
  return m ? `per ${m[2]}` : null;
}

/**
 * The one physical unit a chart's figures carry: every figure that shows one agrees, at least one does, and the rest
 * count the same thing apart from it (the same currency, per cent and scale). A figure written with no unit takes its
 * siblings' only when it is stated with one of them, in its sentence or table column (A7: "USD 207 in the low case … a
 * mid case of USD 279/kWh"); else no unit is printed and the chart is `mixed` (review of #1140, H2: "45.2 GW" and "1,240
 * projects" printed "GW"). `unread`: a unit code reads and a per-unit it cannot ("USD 334/kWh" and "USD 207 per
 * vehicle" printed "USD per kWh"): the chart holds two measures, a failure.
 */
function chartUnit(
  refs: readonly string[],
  facts: Facts
): { unit: Unit | null; mixed: boolean; unread: string[] } {
  const units = refs.map((k) => unitsOf(facts).get(k) ?? columnUnit(k, facts));
  const known = units.filter((u): u is Unit => !!u);
  const first = known[0];
  const none = { unit: null, mixed: false, unread: [] as string[] };
  if (!first) return none;
  const unread = [
    ...new Set(
      refs
        .filter((_, i) => !units[i])
        .map((k) => unreadUnit(k, facts))
        .filter((u): u is string => !!u)
    ),
  ];
  if (unread.length) return { ...none, mixed: true, unread: [unitWords(first), ...unread] };
  if (!known.every((u) => u.canon === first.canon && u.per === first.per)) return none;
  const bases = new Set(refs.map((k) => baseOf(k, facts)));
  if (bases.size !== 1 || bases.has(null)) return none;
  const withUnit = refs.filter((_, i) => !!units[i]);
  const joined = refs.every((k, i) => !!units[i] || withUnit.some((j) => together(k, j, facts)));
  return joined ? { ...none, unit: first } : { ...none, mixed: true };
}

/**
 * Two measures on one chart that code can prove (one measure per chart, 17 Nov r2 deck C slide 7): two physical units
 * ("GW" and "GWh"), two currencies, or a share beside an amount. A scale ("million", "billion") is not a measure. Each
 * measure as a reader would name it; empty when the figures agree or code cannot tell.
 */
export function measureClash(refs: readonly string[], facts: Facts): string[] {
  const kinds = new Map<string, string>();
  for (const k of refs) {
    const m = facts.book.get(k)?.measure;
    if (!m) continue;
    const u = unitsOf(facts).get(k) ?? columnUnit(k, facts);
    const said = [
      m.currency ?? "",
      m.percent ? "%" : "",
      u ? unitWords(u) : m.unit && units().UNIT_ONLY.test(m.unit) ? m.unit : "",
    ];
    kinds.set(said.join("|"), said.filter(Boolean).join(" ") || "a count");
  }
  if (kinds.size < 2) return [];
  const parts = [...kinds.keys()].map((x) => x.split("|"));
  const differ = (i: number) => new Set(parts.map((p) => p[i]).filter(Boolean)).size > 1;
  const pct = parts.some((p) => p[1]) && parts.some((p) => !p[1]);
  // A unit or currency some figures state and others leave unsaid is not proof (the chart's unit line hears of it).
  return differ(0) || differ(2) || pct ? [...kinds.values()] : [];
}

/**
 * The measure a combo's columns and its line share, as a reader names it ("USD", "GW", "USD per kWh"), when every value
 * of both states the same currency and unit and none is a per cent, a rate or points. A scale ("billion", "million") is
 * not a measure. Null when they differ, or when they are plain counts (code cannot tell what each counts).
 */
function oneMeasure(
  bars: readonly (Resolved | null)[],
  line: readonly (Resolved | null)[]
): string | null {
  const all = [...bars, ...line].filter((v): v is Resolved => !!v);
  const keys = new Set(
    all.map((v) =>
      v.measure === "pp" || v.measure.percent || v.rate
        ? null
        : [v.measure.currency ?? "", v.measure.unit ?? ""].join("|")
    )
  );
  if (keys.size !== 1 || keys.has(null)) return null;
  const said = [...keys][0]!.split("|").filter(Boolean);
  return said.length ? said.join(" ") : null;
}

/** Every value a chart resolved, in its data's order (its rows, series, parts or steps). */
function resolvedIn(v: unknown, out: Resolved[] = []): Resolved[] {
  if (Array.isArray(v)) for (const x of v) resolvedIn(x, out);
  else if (isResolved(v)) out.push(v);
  else if (v && typeof v === "object") for (const x of Object.values(v)) resolvedIn(x, out);
  return out;
}

const isResolved = (v: unknown): v is Resolved =>
  !!v &&
  typeof v === "object" &&
  ["ref", "calc", "literal"].includes((v as { kind?: unknown }).kind as string) &&
  typeof (v as { value?: unknown }).value === "number" &&
  "measure" in v &&
  "text" in v;

/** How far apart two values must be before code asks whether a scale word alone set them apart. */
const SCALE_STEP_GAP = 1000;

/**
 * Values of one chart that a scale step alone sets apart from the rest (UAE deck, 26 Nov): the rest share one scale
 * ("3.47" under "(mn b/d)", 3.47 million), these carry none ("around 4.4", read 4.4), and their values are ≥1000×
 * smaller while their numerals as written are not (4.4 beside 3.47). A value written in full ("4,400,000" beside "3.47
 * million") is not one: its value and its siblings' agree. Null when there is none, the rest mix scales, or the chart is
 * of per cents or points.
 */
function scaleStep(
  values: readonly Resolved[]
): { scale: Scale; keys: Set<Resolved>; texts: string[]; refs: string[] } | null {
  const amounts = values.filter(
    (v): v is Resolved & { measure: Exclude<Resolved["measure"], "pp"> } =>
      v.measure !== "pp" && !v.measure.percent && Number.isFinite(v.value) && v.value !== 0
  );
  const scaled = amounts.filter((v) => !!v.measure.scale);
  const bare = amounts.filter((v) => !v.measure.scale);
  const scales = new Set(scaled.map((v) => v.measure.scale!));
  if (!scaled.length || !bare.length || scales.size !== 1) return null;
  const scale = [...scales][0]!;
  const k = SCALE_FACTOR[scale];
  if (k < SCALE_STEP_GAP) return null;
  const sizes = scaled.map((v) => Math.abs(v.value)).sort((a, z) => a - z);
  const mid = sizes[Math.floor(sizes.length / 2)]!;
  const slips = bare.filter((v) => {
    const gap = mid / Math.abs(v.value);
    const asWritten = (Math.abs(v.value) * k) / mid;
    return gap >= SCALE_STEP_GAP && asWritten < SCALE_STEP_GAP && asWritten > 1 / SCALE_STEP_GAP;
  });
  if (!slips.length) return null;
  return {
    scale,
    keys: new Set(slips),
    texts: [...new Set(slips.map(printedText))],
    refs: [...new Set(slips.flatMap((v) => v.refs))],
  };
}

/** The chart's data with each value of a scale step drawn as written, in the chart's scale ("4.4" as 4.4 million). */
function withScaleStep<T>(v: T, step: NonNullable<ReturnType<typeof scaleStep>>): T {
  if (Array.isArray(v)) return v.map((x) => withScaleStep(x, step)) as T;
  if (isResolved(v) && step.keys.has(v) && v.measure !== "pp")
    return {
      ...v,
      value: v.value * SCALE_FACTOR[step.scale],
      measure: { ...v.measure, scale: step.scale },
      check: true,
    } as T;
  if (v && typeof v === "object" && !isResolved(v))
    return Object.fromEntries(
      Object.entries(v).map(([key, x]) => [key, withScaleStep(x, step)])
    ) as T;
  return v;
}

/** A line chart's unit line: the currency, scale and unit in full ("USD/kWh"), then its period ("2024–2030"). */
function lineUnitLine(values: readonly Resolved[], unit: Unit | null, labels: readonly string[]) {
  const first = values[0];
  const m = first && first.measure !== "pp" ? first.measure : null;
  const u = unit ? unit.shown.trim() : "";
  const joined = u.startsWith("/") ? u : u ? ` ${u}` : "";
  const what =
    first?.measure === "pp"
      ? "percentage points"
      : m?.percent
        ? "%"
        : `${[m?.currency, m?.scale].filter(Boolean).join(" ")}${joined}`.trim();
  const periods = labels.length >= 2 && labels.every(isPeriodLabel);
  const when = periods ? `${labels[0]}–${labels[labels.length - 1]}` : "";
  return [what, when].filter(Boolean).join(", ");
}

/** A value's numeral as a point label prints it: no currency, scale or unit (the unit line says them). */
const numeralOf = (v: Resolved): string => /[-−]?\d[\d,]*(?:\.\d+)?/.exec(v.text)?.[0] ?? v.text;

/** The unit as a chart's unit line prints it after the currency and scale: "per kWh", "GW". */
const unitWords = (u: Unit): string => {
  const t = u.shown.trim().replace(/^(?:\/|per\s+|a\s+)\s*/, "");
  return u.per ? `per ${t}` : t;
};

/**
 * The facts as one chart reads them: each figure with its measure's shared physical unit set as its unit, for the unit
 * line and axis titles (a scatter's or a combo's measures each have their own).
 */
const unitScopeOf = (facts: Facts, units: ReadonlyMap<string, Unit>): SectionContext => ({
  ...scopeOf(facts),
  scope: {
    section: "deck",
    get: (ref: string) => {
      const n = facts.book.get(ref);
      const unit = units.get(ref);
      return n && unit && !n.measure.unit
        ? { ...n, measure: { ...n.measure, unit: unitWords(unit) } }
        : n;
    },
  },
});

/* ── The page ───────────────────────────────────────────────────── */

export type Assembled = {
  /** W2-A: the page's form in its deck's Style (frame.ts formOf), as it was laid out and fitted; absent: the house frame. */
  form?: PageForm;
  /** The title's HTML (escaped words and figure spans). */
  titleHtml: string;
  /** The section label, plain. */
  label: string;
  /** The body: sanitised HTML with figures and charts in place. */
  body: string;
  /** Every ref the page shows (words and charts). */
  refs: string[];
  /** The ids of the charts drawn. */
  charts: string[];
  /** The pictures its slots place (pictures.ts), in order; absent on a page code drew with none. */
  pictures?: string[];
  /**
   * Each drawn chart's values as resolved, by its id, and whether it stands on the dark ground: the deck's .pptx draws
   * them as a native chart the analyst can edit (export-pptx.ts). Absent on a page assembled before this was kept.
   */
  chartData?: Record<string, { data: BlockData; dark: boolean; view?: ChartView }>;
  /** The page's source line, by code: at most the Bench's limit of names, then "+N more" (footOf). */
  source: string;
  /** Every source the page stands for, as the line names each (pass 2, item 3): what the Sources slide lists. */
  sourceNames: string[];
  /** The same sources by what tells them apart (a URL, else the title as written): what the cover counts. */
  sourceKeys: string[];
  /** Each source once by its key, with its name, in the order the page names them: what the Sources slide lists. */
  sourceList: SourceRef[];
  /**
   * The deck numbers its foot prints, in order (every one of `sourceList`'s, never dropped). Absent: the page was drawn
   * before the deck was numbered, and its foot names its sources without numbers.
   */
  footNumbers?: number[];
  /**
   * The title's figures whose source marks code left off, by ref (a title carries none: assemblePage). Absent: none.
   * deck.ts warnSourceFaults logs them.
   */
  titleMarks?: string[];
  failures: Failure[];
  /** How the body sits in its box (fit.ts): its height, how full the box is, the scale it is drawn at. */
  fit: Fit;
  /** The ground it stands on, and what it asked for. */
  ground: {
    asked: "dark" | "light" | null;
    got: "dark" | "light";
  };
  /**
   * fix-charter-charts (A): the chart kind the page's plan row names, when the page places no chart of that kind (the
   * kinds it does place, by their spec's "type"). Absent: no kind was asked of the page (m.chart), or it draws it.
   */
  chartMiss?: { planned: string; drawn: string[] };
};

/* ── Fit ────────────────────────────────────────────────────────── */

export type Fit = {
  /** The body's height as written, in px. */
  height: number;
  /** Its box's height: BODY_H, less what a third title line takes. */
  box: number;
  /** How full the box is, 0–1: the words' height over the box's (the job records it for every page). */
  fill: number;
  /**
   * The tallest band across the body with nothing to read in it, in px (pass 2, item 1; fit.ts emptyBand): where the
   * page leaves its free space, as the browser lays it out (a strip pushed to the bottom, an exhibit row stretched).
   */
  band: number;
  /**
   * The least share of its height a stretched card has words in, 0–1 (review of #1140, M2; fit.ts hollow): present when a
   * card is stretched. A chart beside two short cards leaves no empty band across the page, but each card mostly empty.
   */
  hollow?: number;
  /** The scale the body is drawn at: 1, or less when it is too tall (never below FIT_FLOOR). */
  scale: number;
  /** Too tall even at FIT_FLOOR: the page is worth a look. */
  over?: true;
  /** Lines that may not wrap (a hero or tile value) wider than their box: how many. */
  wide?: number;
  /** The lines the foot's source line takes, as measured (frame.ts FOOT_LINES is the most it holds). */
  footLines?: number;
  /**
   * W2-A, a panel or rail page: the head of the body the frame holds (the hero; on a rail the takeaway line too,
   * frame.ts liftKind), its height there (px); absent: the body does not start with one, and the frame holds none.
   */
  side?: number;
};

/**
 * A body that needs drawing smaller than this to fit goes to the fix round first (about 14px body text, the study's
 * least); a little too tall is drawn smaller without a word. After the fix round the body is drawn smaller, uniformly,
 * down to FIT_FLOOR at most, and a page drawn below FIX_SCALE is worth a look. Its words are never taken away for fit;
 * one still too tall at the floor (`over`) runs past its box, which the frame's box clips, and is worth a look too.
 */
export const FIX_SCALE = 0.875;
/*
 * An empty band taller than a share of the box reads unfinished (pass 2, item 1; look study, density: fill 75–90%, no
 * bottom third empty), and a stretched card with words in less than a share of its height reads empty (review of #1140,
 * M2): hints for the reviewer, their thresholds Bench settings (hints.ts maxBand, minCardInk).
 */
/** The smallest a body is drawn, the last resort's: 16px text at 0.7 is 11px. */
const FIT_FLOOR_PCT = 70;
/** The floor, as the deck type sets it (G2), else 0.7. */
const fitFloor = (): number => deckLimit("shrink_floor_pct", FIT_FLOOR_PCT) / 100;
/**
 * Room kept under the box's bottom, about one line of body text: the measure matches Chromium to the pixel, but another
 * browser may wrap a line differently, and a body that ends right at the box's edge would lose that line.
 */
const FIT_HEADROOM = 20;
const measurers = new Lru<Measurer>(128);

/** The measure for a look's stylesheet (one per stylesheet and face, the most recently used kept: frame.ts Lru). */
function measurerOf(palette: DesignPalette): { css: string; mm: Measurer } {
  const css = houseCss(palette);
  const key = `${palette.font ?? ""}|${cssKey(css)}`;
  let mm = measurers.get(key);
  if (!mm) {
    mm = new Measurer(css, palette.font);
    measurers.set(key, mm);
  }
  return { css, mm };
}

/**
 * A body's words set outside the deck's type, as findings (one family set and one size scale per deck). The kit declares
 * its faces and its size steps in its stylesheet (frame.ts typeOf); code only compares, and picks neither.
 */
export function typeFindings(doc: ParentNode, palette: DesignPalette): Failure[] {
  const { css, mm } = measurerOf(palette);
  const kit = typeOf(css);
  if (!kit.families.length || !kit.sizes.length) return [];
  const w = checkLines();
  const px = (n: number) => String(Math.round(n * 100) / 100);
  return mm.offType(doc, kit).map((x) => ({
    text:
      x.family !== undefined
        ? fill(w.type_family, {
            text: clip(x.text, 40),
            family: x.family,
            families: kit.families.join(", "),
          })
        : fill(w.type_size, {
            text: clip(x.text, 40),
            size: px(x.size!),
            sizes: kit.sizes.map(px).join(", "),
          }),
    soft: "type" as const,
  }));
}

/** How the body fits its box, and the scale that makes it fit (fit.ts measures it as the browser lays it out). */
export function fitOf(
  doc: ParentNode,
  palette: DesignPalette,
  specs: ReadonlyMap<string, unknown> = new Map(),
  /** The page's title HTML: a third line takes room from the body's box. */
  titleHtml = "",
  /** W2-A: the page's form in its Style (frame.ts formOf); absent: the house frame. */
  form?: PageForm,
  /**
   * The form whose classes the page's section carries while it is measured: `form`'s, unless given. The Bench's studio
   * measures a house example in the house frame's box with its Style's form classes kept (look-studio.ts
   * formedFitCheck), so a rule the Style scopes to its form still applies.
   */
  scope: PageForm | undefined = form
): Fit {
  const { mm } = measurerOf(palette);
  return mm.inForm(scope ? formClasses(scope) : null, () => fitIn(mm, doc, specs, titleHtml, form));
}

/**
 * W2-A: the form a page is drawn in: the form its Style plans for it, unless that is a panel or rail with nothing to
 * hold: a panel whose body lifts nothing, or a rail that lifts nothing and that the deck gives no section and no
 * sections' list (`railEmpty`). Those take the fallback form (frame.ts fallbackFormOf).
 */
function drawnForm(
  planned: PageForm | undefined,
  lifted: boolean,
  railEmpty: boolean
): PageForm | undefined {
  const empty = !lifted && (planned?.frame === "panel" || (planned?.frame === "rail" && railEmpty));
  return planned && empty ? fallbackFormOf(planned) : planned;
}

/** The head of a body its form stands in the frame (frame.ts liftKind; liftEnd draws them there), in order. */
function leadLifts(doc: ParentNode, form: PageForm | undefined): Element[] {
  const out: Element[] = [];
  const taken = new Set<string>();
  for (const c of doc.children) {
    if (!(c instanceof Element)) {
      // Words before it end the head; a comment does not (frame.ts liftEnd reads past it too).
      if (c instanceof Text && c.data.trim()) break;
      continue;
    }
    const kind = liftKind(form, c.name, c.attribs.class ?? "");
    if (!kind || taken.has(kind)) break;
    taken.add(kind);
    out.push(c as Element);
  }
  return out;
}

/** fix-walk-1207 A: the smallest size code sets a rail's hero value at; past it the value is the writer's to shorten. */
const RAIL_HERO_FLOOR = 28;

/**
 * fix-walk-1207 A: a hero value lifted into a Style's rail is set at the rail's size (frame.ts RAIL.heroSize); one whose
 * words would not stand on one line there is set at the largest size on the kit's own scale (frame.ts typeOf) that
 * holds them, down to RAIL_HERO_FLOOR, as an inline size the fit, the page and both .pptx paths read. A value that does
 * not stand even at the floor stays at it and the fit counts it wide (the writer's round). Code moves no words.
 */
function railHero(doc: ParentNode, palette: DesignPalette, form: PageForm | undefined): void {
  if (form?.frame !== "rail") return;
  const parts = leadLifts(doc, form);
  const box = liftBoxOf(form);
  const values: Element[] = [];
  const walk = (e: Element) => {
    if ((e.attribs.class ?? "").split(/\s+/).includes("ss-hero-value")) values.push(e);
    else for (const c of e.children) if (c instanceof Element) walk(c);
  };
  parts.forEach(walk);
  if (!box || !values.length) return;
  const { css, mm } = measurerOf(palette);
  mm.inForm(formClasses(form), () => {
    if (mm.liftedValueWidth(parts) <= box.w + 1) return;
    const steps = typeOf(css)
      .sizes.filter((s) => s >= RAIL_HERO_FLOOR && s < RAIL.heroSize)
      .sort((a, z) => z - a);
    for (const s of steps) {
      // Only its size: any other style the writer set on the value stays.
      for (const v of values) {
        const rest = (v.attribs.style ?? "")
          .split(";")
          .map((d) => d.trim())
          .filter((d) => d && !/^font-size\s*:/i.test(d));
        v.attribs.style = [...rest, `font-size:${s}px`].join(";");
      }
      if (mm.liftedValueWidth(parts) <= box.w + 1) return;
    }
  });
}

function fitIn(
  mm: Measurer,
  doc: ParentNode,
  specs: ReadonlyMap<string, unknown>,
  titleHtml: string,
  form: PageForm | undefined
): Fit {
  const chart = (id: string) => chartHeightOf(specs.get(id));
  const width = bodyWidthOf(form);
  const titleH = titleHtml
    ? mm.titleHeight(parseDocument(titleHtml, { decodeEntities: true }), titleWidthOf(form))
    : 0;
  const box = bodyBoxFor(titleH, form);
  // W2-A: the part of the body a panel or a rail holds is measured there, not in the body.
  const own: Pick<Fit, "side"> = {};
  let body = doc;
  let heroWide = 0;
  const lifts = leadLifts(doc, form);
  const liftBox = liftBoxOf(form);
  if (lifts.length && liftBox) {
    own.side = Math.round(mm.liftedHeight(lifts, liftBox.w, form?.frame === "rail"));
    heroWide = mm.wide;
    body = {
      children: doc.children.slice(doc.children.indexOf(lifts.at(-1)!) + 1),
    } as unknown as ParentNode;
  }
  const height = Math.round(mm.bodyHeight(body, width, chart));
  const wide = mm.wide + heroWide;
  const fill = Math.round(Math.min(1, height / box) * 100) / 100;
  const band = mm.emptyBand(body, width, box, chart);
  const hollow = mm.hollow < 1 ? { hollow: Math.round(mm.hollow * 100) / 100 } : {};
  const room = box - FIT_HEADROOM;
  if (height <= room)
    return { height, box, fill, band, scale: 1, ...hollow, ...(wide ? { wide } : {}), ...own };
  const FIT_FLOOR = fitFloor();
  for (let k = 0.975; k >= FIT_FLOOR - 1e-9; k -= 0.025)
    if (mm.bodyHeight(body, width / k, chart) * k <= room)
      return {
        height,
        box,
        fill,
        band: 0,
        scale: Math.round(k * 1000) / 1000,
        ...(wide ? { wide } : {}),
        ...own,
      };
  return {
    height,
    box,
    fill,
    band: 0,
    scale: FIT_FLOOR,
    over: true,
    ...(wide ? { wide } : {}),
    ...own,
  };
}

/* ── The title's emphasis ───────────────────────────────────────── */

const EMPHASIS = /<(em|strong|b)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;

/**
 * A title's words and the key words it marks <em>…</em> (tuning pass 1): the frame shows those in the accent colour.
 * Any other markup is taken out; the words are the title.
 */
export function titleParts(raw: string): { text: string; em: boolean }[] {
  const out: { text: string; em: boolean }[] = [];
  const strip = (t: string) => t.replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
  let at = 0;
  for (const m of raw.matchAll(EMPHASIS)) {
    if (m.index > at) out.push({ text: strip(raw.slice(at, m.index)), em: false });
    out.push({ text: strip(m[2]!), em: true });
    at = m.index + m[0].length;
  }
  if (at < raw.length) out.push({ text: strip(raw.slice(at)), em: false });
  if (out.length) {
    out[0]!.text = out[0]!.text.trimStart();
    out[out.length - 1]!.text = out[out.length - 1]!.text.trimEnd();
  }
  return out.filter((x) => x.text);
}

/** The title's nodes with its key words in <em>; the plain nodes when a part cannot be written on its own. */
function emphasised(parts: { text: string; em: boolean }[], plain: ChildNode[], ctx: Ctx) {
  if (!parts.some((p) => p.em)) return plain;
  const scratch: Ctx = { ...ctx, failures: [], refs: new Set(), calcs: [], dropRefs: null };
  const out: ChildNode[] = [];
  // One emphasis per title (look study): the first marked phrase keeps it, any other reads plain.
  let seen = false;
  // A part that ends on a figure: code's words typed at the start of the next part are its ("<em>{ref}</em> GW").
  let tail: Resolved | null = null;
  for (const raw of parts) {
    const p = raw.em && seen ? { ...raw, em: false } : raw;
    if (p.em) seen = true;
    const text: string = tail
      ? p.text.slice(codeWordsAt(p.text, ownWords(tail, ctx.facts)).len)
      : p.text;
    const s: Sentence | null = text.trim()
      ? sentenceNodes(text, scratch, "")
      : { nodes: [new Text(text)], tail };
    if (!s) return plain;
    tail = s.tail;
    const nodes = s.nodes;
    if (!p.em) {
      out.push(...nodes);
      continue;
    }
    const em = new Element("em", {});
    for (const n of nodes) n.parent = em;
    em.children = nodes;
    out.push(em);
  }
  return out;
}

/** The words a slide's outline row draws on: its items' ids (for verifyFacts) and their number-bearing names. */
function rowMaterial(facts: Facts, sources: readonly string[]) {
  const set = new Set(sources);
  const items = facts.items.filter((i) => set.has(i.sourceId));
  return {
    sources: set,
    items,
    names: labelNames(items.map((i) => i.text).join("\n\n")),
  };
}

/** Words a page title carries that name no document: a search page's, a site's own. */
const GENERIC_PART =
  /^(?:search\b.*|.*\brecords?|home(?:page)?|pdf|full[- ]text|abstract|log ?in|sign ?in|untitled|document)$/i;
/** A label before a document's name: "Article …", "Review Article …", "[PDF] …". */
const LEAD_LABEL =
  /^(?:\[pdf\]\s*|(?:(?:review|research|original|feature|news)\s+)?article\s+(?=\p{Lu}))/iu;
const MAX_SOURCE_NAME = 110;

/**
 * A source's name as a slide's source line shows it (tuning pass 1 and pass 2, item 5; display only): the document's own
 * name, without a page title's site suffix ("… | MRS Communications | Springer Nature Link"), a label before it ("Article
 * …") or a search page's words ("Search for All Records | OSTI.GOV" names its site); a file's name as words ("Pump it
 * down: why heat pump sales dropped in 2024_EHPA 2025" is the document and, after the underscore, its publisher and
 * year); one language of a title given in two ("Energy Transition and Expansion of Renewable Energies Transición
 * energética y …" keeps the English); and, for a name that is only a slug ("Heatpumpmanufacturerinvestments"), the
 * page's host when it is known. The citation itself is untouched.
 */
export function sourceName(
  name: string,
  host?: string | null,
  clash = false,
  /** The Sources slide lists a name whole, wrapped as it needs; a foot cuts a long one. */
  whole = false
): string {
  let out = titleDoc(name);
  const named = host?.trim() ?? "";
  // Two slugs on one host (`clash`) keep their slug beside it, so the line still tells them apart (review of #1140).
  if (isSlug(out)) {
    const slug = out.replace(/[-_]+/g, " ");
    out = named ? (clash ? `${named} (${slug})` : named) : slug;
  } else if (isJunkName(out)) {
    // Not a document's name at all (17 Nov r3 deck A slide 6 "DISCLAIMER This report was prepared as an account of
    // work…", slide 5 a bare "osti.gov"): the name given for it, else the domain as a name, else nothing.
    out = named || (DOMAIN.test(out) ? domainAsName(out) : "");
  }
  if (!whole && out.length > MAX_SOURCE_NAME) {
    const cut = out.slice(0, MAX_SOURCE_NAME - 1);
    out = `${cut.slice(0, Math.max(cut.lastIndexOf(" "), MAX_SOURCE_NAME / 2)).replace(/[\s,;:–—-]+$/, "")}…`;
  }
  return out || (isJunkName(name) ? "" : name.trim());
}

/**
 * A title's document part as words: no site suffix after " | " and no search page's words, no label before it, a file's
 * name read as words, one language kept.
 */
function titleDoc(name: string): string {
  const parts = [
    ...new Set(
      name
        .split(/\s+\|\s+|\s+::\s+/)
        .map((p) => p.trim())
        .filter(Boolean)
    ),
  ];
  const doc = parts.find((p) => !GENERIC_PART.test(p)) ?? parts[parts.length - 1] ?? "";
  return oneLanguage(fileWords(doc.replace(LEAD_LABEL, "").replace(/\s+/g, " ").trim()));
}

/** A name that is one run of letters, a file's slug: "Heatpumpmanufacturerinvestments". */
const SLUG = /^[A-Za-z][a-z]{11,}$/;
const FILE_EXT = /\.(?:pdf|docx?|xlsx?|pptx?|html?|txt|csv)$/i;
const isSlug = (name: string): boolean => SLUG.test(name.replace(/[-_]/g, "")) && !/\s/.test(name);

/**
 * Text that is no document's name: a bare domain ("osti.gov"), a page's boilerplate (a disclaimer, a copyright, cookie,
 * privacy or terms notice, "This report was prepared as an account of…"), a run too long to be a title (a first
 * paragraph read as the title), or a sentence or quote from the page (the shared isSentenceTitle, the same rule the
 * store-time capture reads; 19 Nov deck: a source line read as a quoted sentence), or a page's bulleted list (10 Dec,
 * Nottingham: "• Mid Essex Hospital Services NHS Trust (RQ8) • North West Anglia NHS Foundation Trust (RGN) • …" read as
 * the title, so a slide named three other trusts as its source).
 */
export function isJunkName(name: string): boolean {
  const t = name.replace(/\s+/g, " ").trim();
  return (
    !t ||
    DOMAIN.test(t) ||
    BOILERPLATE.test(t) ||
    BULLETS.test(t) ||
    t.split(" ").length > MAX_SOURCE_TITLE_WORDS ||
    isSentenceTitle(t)
  );
}

/** A list's bullets: one opening the name, or three in it ("Heat pumps • Guidance • GOV.UK" is a title, not a list). */
const BULLETS = /^[•▪◦●‣]|(?:[•▪◦●‣][^•▪◦●‣]*){3}/;
/** A host standing for a title: "osti.gov", "www.ehpa.org", "OSTI.GOV". */
const DOMAIN = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i;
const BOILERPLATE = new RegExp(
  "^(?:" +
    [
      String.raw`disclaimer\b`,
      String.raw`legal notice\b`,
      String.raw`copyright\s*(?:©|\(c\)|(?:19|20)\d{2}\b)`,
      "©",
      String.raw`all rights reserved\b`,
      String.raw`terms (?:of|and) (?:use|service|conditions)\s*$`,
      String.raw`privacy (?:policy|notice|statement)\s*$`,
      String.raw`cookies? (?:policy|notice|settings|preferences)\s*$`,
      String.raw`(?:we use|this (?:site|website) uses|accept (?:all )?) cookies\b`,
      String.raw`this (?:report|document|paper|work|publication|material) (?:was|is|has been) (?:prepared|produced|funded|sponsored|provided)\b`,
      String.raw`neither the (?:united states|government|authors?|publishers?)\b`,
      String.raw`the views (?:and opinions )?expressed (?:in|here)`,
    ].join("|") +
    ")",
  "i"
);
/** A title longer than this many words is text, not a title. */
const MAX_SOURCE_TITLE_WORDS = 30;
/** A label under a country code that is not the site's own name ("gov.uk", "ac.uk", "com.au"). */
const SECOND_LEVEL = /^(?:co|com|gov|ac|org|net|edu|nhs|govt)$/i;

/**
 * A domain written as a name: its own label, in capitals when it is four letters or fewer, an acronym ("osti.gov" →
 * "OSTI", "ehpa.org" → "EHPA"); a longer label stays the domain, which is honest where a guessed name is not.
 */
export function domainAsName(domain: string): string {
  const labels = domain.replace(/^www\./i, "").split(".");
  const at =
    labels.length >= 3 && SECOND_LEVEL.test(labels[labels.length - 2] ?? "")
      ? labels.length - 3
      : labels.length - 2;
  const own = labels[Math.max(0, at)] ?? "";
  return /^[a-z]{2,4}$/i.test(own) ? own.toUpperCase() : labels.join(".");
}

/**
 * Who publishes on a host, in its own words: the site name other citations on it carry after their titles ("… -
 * European Heat Pump Association", "… | OSTI.GOV"), the commonest; else the domain as a name (domainAsName).
 */
function hostName(host: string, facts: Facts): string {
  const counts = new Map<string, number>();
  for (const [n, t] of facts.citations) {
    if (facts.citationHosts?.get(n) !== host) continue;
    const site = SITE_SUFFIX.exec(t.replace(/\s+/g, " "))?.[1]?.trim() ?? "";
    if (!site || GENERIC_PART.test(site) || site.split(/\s+/).length > 6) continue;
    if (!/^\p{Lu}/u.test(site)) continue;
    // The host's own domain as the suffix ("| OSTI.GOV") names the site: it counts as two, never a subtitle.
    const name = DOMAIN.test(site) ? domainAsName(site) : site;
    counts.set(name, (counts.get(name) ?? 0) + (DOMAIN.test(site) ? 2 : 1));
  }
  // A suffix one title carries may be a subtitle ("… - A Review"): a site name is one two titles share.
  const best = [...counts].filter(([, c]) => c >= 2).sort((a, z) => z[1] - a[1])[0];
  return best?.[0] ?? domainAsName(host);
}

/** A page title's site name after its last separator: "… - European Heat Pump Association", "… | OSTI.GOV". */
const SITE_SUFFIX = /\s[|\-–—]\s+((?:(?!\s[|\-–—]\s).)+?)\s*$/;

/**
 * A cited file's name as words, from the last piece of its address ("…/Planned-heat-pump-investments-in-Europe_up-to-
 * 2025_European-Heat-Pump-Association.pdf"): only a file (it has an extension) whose name is at least three words.
 */
function urlFileWords(url: string | undefined): string | null {
  if (!url) return null;
  let last = "";
  try {
    last = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "");
  } catch {
    return null;
  }
  if (!FILE_EXT.test(last)) return null;
  const words = fileWords(last.replace(/-+/g, " ")).replace(/\s+/g, " ").trim();
  return words.split(" ").filter((w) => /\p{L}{2,}/u.test(w)).length >= 3 && !isJunkName(words)
    ? words
    : null;
}

/**
 * A file's name as words: its extension off, and its underscores read as the file's separators. A short last piece
 * ("EHPA 2025") is the publisher and year, shown after the title in brackets; any other underscore is a space.
 */
function fileWords(name: string): string {
  const t = name.replace(FILE_EXT, "").trim();
  if (!t.includes("_")) return t;
  const pieces = t
    .split(/\s*_+\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  const last = pieces[pieces.length - 1] ?? "";
  if (
    pieces.length >= 2 &&
    /\s/.test(pieces.slice(0, -1).join(" ")) &&
    last.split(/\s+/).length <= 4 &&
    // "EHPA 2025", or a name in capitals word by word ("European Heat Pump Association", from a file's address).
    (/\p{Lu}{2,}|\b(?:19|20)\d{2}\b/u.test(last) ||
      (last.split(/\s+/).length >= 2 && last.split(/\s+/).every((w) => /^\p{Lu}/u.test(w))))
  )
    return `${pieces.slice(0, -1).join(" ")} (${last})`;
  return pieces.join(" ");
}

/** Words that mark a second language's title (Spanish, French, German, Italian, Portuguese): never an English title's. */
const FOREIGN =
  /^(?:y|de|del|la|las|el|los|en|para|por|et|le|les|des|du|und|der|die|das|di|della|e|à|em|com|una|un|une)$/i;

/**
 * A title given in two languages, the second after the first ("Energy Transition and Expansion of Renewable Energies
 * Transición energética y expansión de energías renovables"): the first. Cut only at a capitalised word that starts a
 * run with an accented letter and a second language's small words in it, after at least three plain words, so a name
 * with an accent ("Nestlé and Danone results") stays whole; and only when that run reads as the title again, about as
 * long as what comes before it with two of its small words, so a late place or name ("… in São Paulo de la Sierra")
 * is never cut off (review of #1140).
 */
function oneLanguage(name: string): string {
  const words = name.split(" ");
  const accented = (w: string) => /[À-ÖØ-öø-ÿĀ-ž]/.test(w);
  const j = words.findIndex((w, i) => i >= 3 && accented(w));
  if (j < 0) return name;
  let i = j;
  while (i > 3 && !/^\p{Lu}/u.test(words[i]!)) i--;
  const head = words.slice(0, i);
  const rest = words.slice(i);
  if (
    !/^\p{Lu}/u.test(words[i]!) ||
    head.some(accented) ||
    rest.length < 3 ||
    rest.length < head.length * 0.8 ||
    rest.length > head.length * 1.6 ||
    rest.filter((w) => FOREIGN.test(w)).length < 2
  )
    return name;
  return head.join(" ").replace(/[\s,;:–—-]+$/, "");
}

/**
 * Who the page names as its sources, as the source line shows each (sourceName): each figure's citation, else its
 * source's publisher (layoutContext's rule). Their names in order, once each.
 */
export function sourceNamesOf(refs: readonly string[], facts: Facts): string[] {
  return [...new Set(sourcesOf(refs, facts).map((s) => s.name))];
}

/**
 * The same sources by what tells them apart (review of #1140): a citation's URL, else its title as written (cleaned,
 * without the host a slug is shown as), else the source's id. Two slugs on one host are two sources; a title given in
 * two languages and the same title in one are one.
 */
export function sourceKeysOf(refs: readonly string[], facts: Facts): string[] {
  return [...new Set(sourcesOf(refs, facts).map((s) => s.key))];
}

/**
 * The sources one figure on a page stands for, as its slide's foot and the Sources page name them (sourcesOf): what the
 * public Library shows when a reader opens a figure's source.
 */
export function figureSourcesOf(ref: string, facts: Facts): SourceRef[] {
  return sourcesOf([ref], facts);
}

const slugHostsCache = new WeakMap<Facts, Map<string, Set<string>>>();
/** For each host, the slug-only titles of the citations on it: two or more clash (sourceName's `clash`). */
function slugHosts(facts: Facts): Map<string, Set<string>> {
  let out = slugHostsCache.get(facts);
  if (out) return out;
  out = new Map();
  for (const [n, t] of facts.citations) {
    const host = facts.citationHosts?.get(n);
    if (host && isSlug(titleDoc(t))) out.set(host, new Set([...(out.get(host) ?? []), t]));
  }
  slugHostsCache.set(facts, out);
  return out;
}

/**
 * A page's sources in order, once each by key: each figure's citations, else its source's publisher, else (`traced`) the
 * document it was read from. A figure shown always names one (19 Nov staging: "EUR 229–2,500", read from a simpledoc
 * paragraph that cites nothing, or a mark the Sources list has no entry for, left its slide with no foot). `traced`
 * false: only what a citation or a publisher names (a page in words picks its row's cited figures by it).
 */
export function sourcesOf(refs: readonly string[], facts: Facts, traced = true): SourceRef[] {
  const out = new Map<string, SourceRef>();
  for (const k of refs) {
    const f = facts.figures.get(k);
    // A citation whose title names nothing (boilerplate, no file, no host) is no source: the publisher stands in.
    const cited = (f?.cites ?? [])
      .flatMap((n) => citedSource(n, facts) ?? [])
      .filter((s) => s.name);
    const id = k.split(":")[0]!;
    let all = cited.length ? cited : [publisherSource(id, facts.publisher.get(id) ?? "")];
    if (traced && f && !all.some((s) => s.name)) all = [documentSource(id, facts)];
    for (const s of all) if (s.name && !out.has(s.key)) out.set(s.key, s);
  }
  return [...out.values()];
}

/**
 * The document a figure was read from, when nothing else names its source (Moe's own material, whose publisher is
 * empty): the simpledoc the deck is made from, by its title, else the part's own title. Never the deck itself: in a
 * deck's facts `title` is the deck's own title (live 23 Nov: a deck listed itself on its Sources page), so a name that
 * is the deck's title is passed over; with none left the figure names no source (it is still traced in the record).
 */
export function documentSource(id: string, facts: Facts): SourceRef {
  const part = facts.sources.find((s) => s.id === id)?.title ?? "";
  const own = sameTitle(facts.title);
  const title =
    [facts.docTitle ?? "", part].map((t) => t.trim()).find((t) => t && sameTitle(t) !== own) ?? "";
  if (!title) return { key: "d:", name: "" };
  return withFull(
    { key: `d:${title}`, name: sourceName(title) },
    sourceName(title, null, false, true)
  );
}

/** A title as two are compared: one case, one space, no closing stop. */
const sameTitle = (t: string) =>
  t
    .replace(/\s+/g, " ")
    .replace(/[.\s]+$/, "")
    .trim()
    .toLowerCase();

/**
 * One source as a page names it: what tells it apart (`key`), its name as a foot shows it (`name`, a long one cut) and,
 * when the foot cuts it, its whole name (`full`) for the Sources pages. There each entry is a row of fixed height, its
 * title on one line, so a title longer than the row ends "…" (frame.ts .ss-ref-title). This reverses the 18 Nov rule
 * that the Sources slide never cuts an entry; it stands only with the founder's yes (19 Nov review of #1187).
 */
export type SourceRef = {
  key: string;
  name: string;
  full?: string;
  /** Its address, when it is cited by one (http or https only): where the Sources page's domain links. */
  url?: string;
  /** Its short domain ("ehpa.org"), when known. */
  host?: string;
  /** Who publishes it, when known and not just the domain again: the site's own name on its citations (hostName). */
  publisher?: string;
  /**
   * Its year, when its name carries one as a file's does ("… (EHPA 2025)", fileWords), else its `date`'s: never guessed
   * from a title.
   */
  year?: string;
  /**
   * When its page says it was published ("2025-03-12", or "2025" when only the year is sure), when its citation carries
   * a date (Facts.citationDates). Absent on a deck made before: it draws as it always did.
   */
  date?: string;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A source's date as its Sources row shows it: "12 Mar 2025", or "2025" when only the year is sure. */
function sourceDateLabel(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? ""} ${m[1]}` : date.slice(0, 4);
}

/** A name followed by its date's year in brackets (" (2025)"), unless it already ends on that year. No date: the name. */
const withYear = (name: string, date: string | undefined): string => {
  const year = date?.slice(0, 4);
  return !year || new RegExp(String.raw`\b${year}\)?[.\s]*$`).test(name)
    ? name
    : `${name} (${year})`;
};

/**
 * A foot's names for its sources: once each by name, as always; then a dated citation's name carries its published year
 * (" (2025)"), before the foot is measured. A name's own year from a file name is never added again, nor any year to an
 * undated source, so a deck made before dates draws as it did.
 */
const footNames = (cited: readonly SourceRef[]): string[] => [
  ...new Map(cited.map((s) => [s.name, withYear(s.name, s.date)])).values(),
];

/**
 * A source's title on its Sources row: its whole name; a title-only row (.ss-refs-c, no meta line) adds its published
 * year when its citation is dated. The PowerPoint's Sources slide matches rows to sources by this (pptx-sources.ts).
 */
export const sourceRowTitle = (s: SourceRef, compact: boolean): string =>
  compact ? withYear(s.full ?? s.name, s.date) : (s.full ?? s.name);

/** A source's meta line before its domain: who publishes it, then its date (else its year). */
export const sourceRowMeta = (s: SourceRef): string[] =>
  [s.publisher, s.date ? sourceDateLabel(s.date) : s.year].filter((x): x is string => !!x);

const withFull = (r: Omit<SourceRef, "full">, whole: string): SourceRef => {
  const year = /\((?:[^()]*\s)?((?:19|20)\d{2})\)\s*$/.exec(whole || r.name)?.[1];
  const out: SourceRef = year ? { ...r, year } : r;
  return whole && whole !== r.name ? { ...out, full: whole } : out;
};

/** A citation's address as a link may carry it: http or https, nothing else. */
const linkOf = (url: string | undefined): string | null => {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
};

/** A source named by its publisher (a source with no citation). */
const publisherSource = (id: string, publisher: string): SourceRef =>
  withFull(
    { key: `s:${id}`, name: sourceName(publisher) },
    sourceName(publisher, null, false, true)
  );

/** One citation mark as a source line names it, and its key (its URL, else its name). Null: no such citation. */
export function citedSource(n: number, facts: Facts): SourceRef | null {
  const t = facts.citations.get(n);
  if (!t) return null;
  const host = facts.citationHosts?.get(n);
  const url = facts.citationUrls?.get(n);
  // A title that names no document (a slug, a bare domain, boilerplate) gives way to the cited file's own name, else to
  // who publishes on its host (17 Nov r3: "DISCLAIMER This report was prepared…", "osti.gov", "ehpa.org").
  const file = urlFileWords(url);
  const clash = !file && !!host && (slugHosts(facts).get(host)?.size ?? 0) > 1;
  const named = file ?? (host ? hostName(host, facts) : null);
  const site = host ? hostName(host, facts) : "";
  const link = linkOf(url);
  const short = host?.replace(/^www\./i, "") ?? "";
  const name = sourceName(t, named, clash);
  const ref = withFull(
    {
      key: url ? `u:${url.replace(/#.*$/, "").replace(/\/+$/, "")}` : `t:${sourceName(t)}`,
      name,
      ...(link ? { url: link } : {}),
      ...(short ? { host: short } : {}),
      // A site's own name only: a bare domain is the link beside it, and a name that is the entry's is said once.
      ...(site && !DOMAIN.test(site) && site !== name ? { publisher: site } : {}),
    },
    sourceName(t, named, clash, true)
  );
  const date = facts.citationDates?.get(n);
  return date ? { ...ref, year: ref.year ?? date.slice(0, 4), date } : ref;
}

/**
 * The sources a page in words draws on, from its row's material itself: the citation marks its paragraphs carry, else a
 * primary source's own name, every one (the foot names the first few, footOf). 17 Nov r2 decks A10, C8, C10: their rows
 * held cited sentences with no figure, so no figure named a source and the foot was empty.
 */
function itemSourcesOf(
  items: readonly { text: string; sourceId: string }[],
  facts: Facts
): SourceRef[] {
  const out = new Map<string, SourceRef>();
  for (const it of items) {
    const marks = citeNumbersIn(it.text.replace(/\[[A-Za-z]\d+:n\d+\]/g, ""));
    const found = marks.flatMap((n) => citedSource(n, facts) ?? []).filter((s) => s.name);
    const own = facts.publisher.get(it.sourceId) ?? "";
    const all = found.length ? found : own ? [publisherSource(it.sourceId, own)] : [];
    for (const x of all) if (x.name && !out.has(x.key)) out.set(x.key, x);
  }
  return [...out.values()];
}

/** The foot's measure: the house stylesheet's own rules for the foot, in the run's look (its kit sets the foot). */
const footMeasurers = new Lru<Measurer>(128);
const footMeasure = (): Measurer => {
  // G2: the kit sets the foot's face and size, so the measure follows the stylesheet it reads.
  const css = houseCss(paletteOf(lookIdNow()));
  const face = houseFace();
  const key = `${face}|${cssKey(css)}`;
  let m = footMeasurers.get(key);
  if (!m) footMeasurers.set(key, (m = new Measurer(css, face)));
  return m;
};

/**
 * 28 Nov (3.5.8): a chart of two bars whose gap nothing on the page names: the two figures as printed, and the worked
 * token that would name it ({pp a b} for two shares or rates, {growth a b} for one thing in two years one apart and
 * {cagr a b} in two years further apart, earlier first, else {ratio bigger smaller}). Null when the chart is not two bars, a bar is no sourced figure, code's growth label
 * names the gap, or a figure the page shows is worked out from both bars.
 */
export function unnamedGap(
  data: BlockData,
  calcs: readonly Resolved[]
): { a: string; b: string; token: string } | null {
  // Code names the gap on two ranked bars from a ratio of 1.5 up (bars.ts draws it).
  if (data.type === "bar_ranked" && data.gap) return null;
  const two =
    data.type === "bar_ranked"
      ? data.items.map((i) => i.value)
      : data.type === "column" && data.series.length === 1 && !data.annotations.length
        ? data.series[0]!.values.filter((v): v is Resolved => !!v)
        : [];
  if (two.length !== 2 || two.some((v) => v.kind !== "ref" || refsOfRes(v).length !== 1))
    return null;
  const [x, y] = two as [Resolved, Resolved];
  const [rx, ry] = [refsOfRes(x)[0]!, refsOfRes(y)[0]!];
  if (rx === ry) return null;
  if (calcs.some((c) => c.calc && refsOfRes(c).includes(rx) && refsOfRes(c).includes(ry)))
    return null;
  const pct = (v: Resolved) => v.measure === "pp" || v.measure.percent;
  let token: string;
  if (pct(x) && pct(y)) token = `{pp ${rx} ${ry}}`;
  else if (x.period && y.period && x.period.year !== y.period.year) {
    const [a, b] = x.period.year < y.period.year ? [rx, ry] : [ry, rx];
    // prelive-2 (C): code works out a growth only between a year and the year before, a CAGR between years further apart
    // (report-numbers derive.ts), so the token asked for is never refused for its years.
    const op = Math.abs(x.period.year - y.period.year) === 1 ? "growth" : "cagr";
    token = `{${op} ${a} ${b}}`;
  } else {
    const [a, b] = Math.abs(x.value) >= Math.abs(y.value) ? [rx, ry] : [ry, rx];
    token = `{ratio ${a} ${b}}`;
  }
  return { a: printedText(x), b: printedText(y), token };
}

/**
 * A drawn chart's values by series, as it draws them (never code's own annotations: a column's growth labels, two
 * ranked bars' gap), and grouped by the measure each shows: a scatter's x, y and sizes, a combo's columns and its line,
 * any other chart's series all together. `points`: the values of its first measure.
 */
function chartSeries(data: BlockData): { series: Resolved[][]; measures: Resolved[][] } {
  const vals = (xs: readonly (Resolved | null)[]) => xs.filter((v): v is Resolved => !!v);
  switch (data.type) {
    case "column":
    case "stacked":
    case "line":
    case "area": {
      const series = data.series.map((s) => vals(s.values));
      return { series, measures: [series.flat()] };
    }
    case "combo": {
      const bars = data.bars.map((s) => vals(s.values));
      const line = vals(data.line.values);
      return { series: [...bars, line], measures: [bars.flat(), line] };
    }
    case "bar_ranked": {
      const one = data.items.map((i) => i.value);
      return { series: [one], measures: [one] };
    }
    case "donut": {
      const one = data.parts.map((p) => p.value);
      return { series: [one], measures: [one] };
    }
    case "waterfall": {
      const one = [data.start.value, ...data.steps.map((s) => s.value)];
      if (data.end) one.push(data.end.value);
      return { series: [one], measures: [one] };
    }
    case "scatter": {
      const by = [
        data.items.map((i) => i.x),
        data.items.map((i) => i.y),
        data.items.flatMap((i) => (i.size ? [i.size] : [])),
      ].filter((g) => g.length > 0);
      return { series: by, measures: by };
    }
    default:
      return { series: [], measures: [] };
  }
}

/** A value's sources: each citation its refs' figures carry ("A1#2"), else their source ("A1"; a primary source). */
function valueSources(v: Resolved, facts: Facts): Set<string> {
  const out = new Set<string>();
  for (const ref of refsOfRes(v)) {
    const f = facts.figures.get(ref);
    if (!f) continue;
    if (f.cites.length) for (const c of f.cites) out.add(`${f.sourceId}#${c}`);
    else out.add(f.sourceId);
  }
  return out;
}

/**
 * fix-chart-density-2 (item 4): a drawn chart that is thin. `points`: the values of its first measure (a scatter's
 * things, a combo's columns, every bar of every series); thin below setting:slides.thin_chart_points. `mixed`: a series
 * whose values no one source stands behind (each value's citations, as its facts give them, share none: a start and an
 * end cut from two publications). Null when neither. Code only finds it: a hint for the reviewer and a log line
 * (simpleslides.page.thin_chart), never a round and never a chart taken out. prompt:slides.PLAN's chart rule is what
 * keeps a planned chart (#1405's check) off thin data.
 */
export function thinChart(
  data: BlockData,
  facts: Facts
): { kind: string; points: number; mixed: boolean } | null {
  const { series, measures } = chartSeries(data);
  if (!measures.length) return null;
  const points = measures[0]!.length;
  const mixed = series.some((s) => {
    const sets = s.map((v) => valueSources(v, facts)).filter((x) => x.size > 0);
    if (sets.length < 2) return false;
    // A source key ("A1") with no citation stands with any citation of that source ("A1#2").
    const holds = (x: Set<string>, k: string) => x.has(k) || x.has(k.split("#")[0]!);
    const keys = new Set(sets.flatMap((x) => [...x]));
    return ![...keys].some((k) => sets.every((x) => holds(x, k)));
  });
  return points < minChartPoints() || mixed ? { kind: data.type, points, mixed } : null;
}

/**
 * fix-chart-density-2 (item 6): the unit the facts state for a figure that code does not always print: a physical unit
 * (after its mark in its source, its table column's, its table row's), or a unit of time (rule:slides.DURATION_UNITS:
 * after its mark, "29 [A1:n4] weeks"; in its cell, "| 29 weeks [A1:n4] |"; its column's header, "Wait (weeks)"; its
 * row's label, "Average wait (weeks) |"). `key` tells two spellings of one unit apart from two units; `shown` is how
 * the finding names it. Null when the facts state none.
 */
function statedUnit(ref: string, facts: Facts): { key: string; shown: string } | null {
  const physical = unitsOf(facts).get(ref) ?? columnUnit(ref, facts) ?? rowUnitCached(ref, facts);
  if (physical)
    return {
      key: physical.canon,
      shown: physical.shown.trim().replace(/^(?:\/|per\s+|a\s+)\s*/i, ""),
    };
  const f = facts.figures.get(ref);
  // A share, a rate or an amount of money is never counted in a unit of time ("2.1% year on year": review of this PR).
  const m = facts.book.get(ref)?.measure;
  if (!f || f.unit || m?.percent || m?.currency) return null;
  const time = (w: string | null | undefined) => {
    const t = w ? durationUnit(w.trim()) : null;
    return t ? { key: `time:${t}`, shown: w!.trim().toLowerCase() } : null;
  };
  const head = facts.book.get(ref)?.measure.unit;
  const fromHead = time(head);
  if (fromHead) return fromHead;
  const text = facts.items.find((i) => i.id === f.itemId)?.text ?? "";
  const at = text.indexOf(`[${ref}]`);
  if (at < 0) return null;
  // "a year", "per week" or "year on year" after a figure is a rate's base, not its unit: only the bare word counts.
  const after = /^\s?(\p{L}+)(?![\p{L}\p{N}]|[\s-]+on[\s-])/u.exec(
    text.slice(at + ref.length + 2)
  )?.[1];
  const before = new RegExp(String.raw`${escRe(f.written)}\s+(\p{L}+)\s*$`, "u").exec(
    text.slice(0, at)
  )?.[1];
  const line = text.split("\n").find((l) => l.includes(`[${ref}]`) && l.trim().startsWith("|"));
  const cells = line
    ? line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim())
    : [];
  // Its row's Unit cell ("| Average wait | 2026 | 29 | weeks |"), when one cell alone names a unit of time.
  const unitCells = [...new Set(cells.filter((c) => durationUnit(c)))];
  const cell = unitCells.length === 1 ? unitCells[0] : undefined;
  const label = /\(([^()]+)\)\s*$/.exec(cells[0] ?? "")?.[1];
  return time(after) ?? time(before) ?? time(cell) ?? time(label);
}

/**
 * The units words name, as statedUnit's keys: each physical unit by the unit table's spellings, matched across the whole
 * text so a spelling with a slash or a space counts ("mb/d", "sq km", "USD/kWh"), and each unit of time.
 */
function unitKeysIn(text: string): Set<string> {
  const out = new Set<string>();
  const re = new RegExp(String.raw`(?<![\p{L}\p{N}])(${units().UNIT})(?![\p{L}\p{N}])`, "gu");
  for (const m of text.matchAll(re)) out.add(canonUnit(m[1]!));
  for (const w of text.match(/\p{L}+/gu) ?? []) {
    const t = durationUnit(w);
    if (t) out.add(`time:${t}`);
  }
  return out;
}

/**
 * fix-chart-density-2 (item 6, Charter's final walk 8 Dec: two bars "29" and "17" with no "weeks" anywhere): a drawn
 * chart whose values all carry one unit the facts state (statedUnit), where nothing the chart shows names it: its
 * title, its unit line, its axis titles, its legend, its labels and values (`seen`: the drawing's text, and the spec's
 * own words). One finding per unit, the writer's to fix (a "check": the page goes to its fix round). Code never writes
 * the unit itself. A measure some of whose values carry no unit, or a value code works out, is left to the other unit
 * checks (chart_unit_partial).
 */
export function chartUnitsUnstated(data: BlockData, seen: string, facts: Facts): string[] {
  const shown = unitKeysIn(seen);
  const out: string[] = [];
  for (const group of chartSeries(data).measures) {
    if (!group.length || group.some((v) => v.kind !== "ref" || refsOfRes(v).length !== 1)) continue;
    const stated = group.map((v) => statedUnit(refsOfRes(v)[0]!, facts));
    const first = stated[0];
    if (!first || stated.some((u) => u?.key !== first.key)) continue;
    if (!shown.has(first.key) && !out.includes(first.shown)) out.push(first.shown);
  }
  return out;
}

/**
 * A slide's foot (G1, one rule on every slide, the cover's included): the sources it stands for (the sources of the
 * figures it shows; a page in words, the sources its row's material cites), named up to the Bench's limit
 * (setting:slides.source_limit), then "+N more" (copy:slides.BUILD_LINES source_more); the deck's Sources slide lists
 * every one. Then the Bench's words for figures code worked out (copy:slides.CALC_SOURCE_LINE), as a .pptx says. The foot
 * has a fixed height: a line that needs more lines than it holds at `width` names fewer sources, the rest joining "+N
 * more", and one source still too long has its name shortened, as numberedFoot shortens them (fix-charter-r5: one long
 * name and the calculated-figures line took three lines, and the foot's two hid the last words). Code's own drawing:
 * never a finding for the writer. The names are the source-name cleaning's (sourceName).
 */
export function footOf(
  names: readonly string[],
  calcs: boolean,
  frame: { width: number; lines: number } = { width: FOOT_SOURCE_W, lines: FOOT_LINES }
): { line: string; lines: number } {
  const all = [...new Set(names.filter(Boolean))];
  const lineOf = (k: number, most: number | null = null): string => {
    const more = all.length - k;
    const shown = all.slice(0, k).map((n) => (most === null ? n : cutName(n, most)));
    // A name cut short ends "…": the line's full stop after it would read "….".
    const named = (
      more > 0
        ? fill(buildLines().source_more, { names: shown.join("; "), n: String(more) })
        : sourceLine(shown, false)
    ).replace(/…\./g, "…");
    return calcs ? `${named} ${calcSourceLine()}`.trim() : named;
  };
  const m = footMeasure();
  const over = (line: string) => m.footLines(line, frame.width) > frame.lines;
  let k = Math.min(all.length, sourceLimit());
  let line = lineOf(k);
  while (k > 1 && over(line)) line = lineOf(--k);
  // The one name left, shortened until the line holds (a name is never cut below the shortest cut).
  for (const most of FOOT_NAME_CUTS) {
    if (!over(line)) break;
    line = lineOf(k, most);
  }
  return { line, lines: m.footLines(line, frame.width) };
}

/** The names a numbered foot tries, longest first: whole, then cut to these many characters at most. */
const FOOT_NAME_CUTS = [64, 48, 40, 32, 26, 20, 16, 12, 8, 5] as const;

/** A name cut to `most` characters, at a word when one is near, ending "…". */
function cutName(name: string, most: number): string {
  if (name.length <= most) return name;
  const cut = name.slice(0, most - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at >= most / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:–—-]+$/, "")}…`;
}

/**
 * A deck-numbered foot (W1-D): every source the page stands for, each as "1. Name, 2025." by its deck number (the year
 * when its citation is dated and the name does not end on it already), in number order. A foot that runs past its lines
 * shortens the names, all alike, never a number: at the last, the numbers alone. Then the Bench's words for figures code
 * worked out, as footOf.
 */
function numberedFoot(
  cited: readonly SourceRef[],
  numbers: ReadonlyMap<string, number>,
  calcs: boolean,
  frame: { width: number; lines: number }
): { line: string; lines: number; numbers: number[] } {
  const entries = [...cited]
    .map((s) => {
      const year = s.date?.slice(0, 4);
      const dated = !!year && !new RegExp(String.raw`\b${year}\)?[.\s]*$`).test(s.name);
      return { n: numbers.get(s.key)!, name: s.name, year: dated ? year : "" };
    })
    .sort((a, z) => a.n - z.n);
  const lineOf = (most: number | null): string => {
    const named = entries.map((e) => {
      if (most === 0) return `${e.n}.`;
      const name = most === null ? e.name : cutName(e.name, most);
      // A name cut short ends "…": the entry's full stop after it would read "….".
      return `${e.n}. ${name}${e.year ? `, ${e.year}` : ""}.`.replace(/…\./g, "…");
    });
    const line = named.length
      ? `${named.length > 1 ? "Sources" : "Source"}: ${named.join(" ")}`
      : "";
    return calcs ? `${line} ${calcSourceLine()}`.trim() : line;
  };
  const m = footMeasure();
  let line = lineOf(null);
  for (const most of [...FOOT_NAME_CUTS, 0]) {
    if (m.footLines(line, frame.width) <= frame.lines) break;
    line = lineOf(most);
  }
  return { line, lines: m.footLines(line, frame.width), numbers: entries.map((e) => e.n) };
}

/**
 * A page's foot: numbered by the deck (numberedFoot) once every source it stands for has its number, else (a page drawn
 * before the deck is numbered) its names as footOf writes them.
 */
export function footFor(
  cited: readonly SourceRef[],
  calcs: boolean,
  numbers: ReadonlyMap<string, number> | undefined,
  frame: { width: number; lines: number } = { width: FOOT_SOURCE_W, lines: FOOT_LINES }
): { line: string; lines: number; numbers?: number[] } {
  return numbers && cited.length && cited.every((s) => numbers.has(s.key))
    ? numberedFoot(cited, numbers, calcs, frame)
    : footOf(footNames(cited), calcs, frame);
}

export function assemblePage(
  env: Envelope,
  m: {
    facts: Facts;
    palette: DesignPalette;
    /** The row's own title: the page's title when the model's still types or names a failing figure at the last resort. */
    rowTitle: string;
    sources: readonly string[];
    /** Figures the analyst typed by hand on this slide and kept (SimpleSlide.typed): not stray here. */
    typed?: readonly string[];
    /**
     * The pictures this page may place (the deck's, by id): a slot naming any other id is taken out. Absent: none, so
     * no slot stands.
     */
    pictures?: ReadonlySet<string>;
    /** The deck's source numbers by source key (deck.ts rebuildAs): the foot and the superscripts print them. */
    numbers?: ReadonlyMap<string, number>;
    /** W2-A: the page's slide type: the deck's Style frames it by its form for the type (frame.ts formOf). */
    type?: SlideType;
    /**
     * W2-A: the deck gives this page's rail no section, no sections' list and no label (deck.ts rebuildAs), so a rail
     * page with nothing to lift would stand empty, and is drawn in the fallback form. Absent: the rail stands (while
     * writing).
     */
    railEmpty?: boolean;
    /**
     * fix-charter-charts (A): the chart kind the page's plan row names (Wave 1 chart_kind), for a page written fresh
     * only: a page that places no chart of that kind has a "check" finding, which sends it to a fix round (the look's
     * included). Absent: none asked (no kind planned, a page changed by asking, a deck rebuilt).
     */
    chart?: string;
    /** The writer's own sentence check (Make and a change only; SentenceCheck). */
    check?: SentenceCheck;
  },
  opts: {
    /**
     * The last resort, after the fix round (dropSetOf): the failing references. Only a sentence or chart cell that holds
     * one, or fails its own figure check, is taken out; the page and everything else on it stay as written.
     */
    drop?: ReadonlySet<string> | null;
  } = {}
): Assembled {
  const material = rowMaterial(m.facts, m.sources);
  const ctx: Ctx = {
    facts: m.facts,
    ...(m.check ? { check: m.check } : {}),
    sources: material.sources,
    names: material.names,
    ...(m.typed?.length ? { typed: new Set(m.typed) } : {}),
    scope: scopeOf(m.facts),
    dropRefs: opts.drop ?? null,
    failures: [],
    refs: new Set(),
    calcs: [],
    ...(m.numbers ? { numbers: m.numbers } : {}),
  };
  const dropping = !!opts.drop;
  const w = checkLines();

  // The label: plain words, no figures. One that still types a figure at the last resort is not shown (a figure is never
  // typed on a slide: the one deletion, as for a sentence).
  let label = withoutIds(env.label ?? "", m.facts)
    .text.replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  if (label && strayFigures(label, ctx.names).length) {
    if (dropping) label = "";
    else ctx.failures.push({ text: fill(w.label, { label }) });
  }

  // The title: one unit, its key words marked <em>; past the Bench's word count, a hint. Its figures count only when it
  // is the title shown.
  // The facts' ids are never a reader's words (withoutIds): out of the title, as out of the label and the body.
  const titleIds = withoutIds(env.title, m.facts);
  const parts = titleParts(titleIds.text);
  const title = parts
    .map((p) => p.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  // A title carries no source marks (5 Dec walk: "reached 16.6⁹˒¹⁰"): its figures are written without the deck's
  // numbers, their sources stay on the page's foot, and the body's figures carry the marks (sourceMarkFaults).
  const { numbers: _marks, ...titleCtx } = ctx;
  const own: Ctx = { ...titleCtx, failures: [], refs: new Set(), calcs: [] };
  const titleNodes = sentenceNodes(title, own, w.where_title);
  const titleWords = words(title.replace(/\{[^{}]*\}/g, "x"));
  const maxWords = titleWordsMax();
  const tooLong = titleWords > maxWords;
  let titleHtml: string;
  // A title too long is a hint for the reviewer: the title stays as written.
  if (!dropping && tooLong)
    ctx.failures.push({
      text: fill(w.title_long, { n: String(titleWords), max: String(maxWords) }),
      soft: "hint",
    });
  const numbers = ctx.numbers;
  const titleMarks =
    titleNodes && numbers
      ? [...own.refs].filter((r) => numbersOf(sourcesOf([r], m.facts), numbers).length)
      : [];
  if (titleNodes) {
    titleHtml = render(emphasised(parts, titleNodes.nodes, titleCtx), { encodeEntities: "utf8" });
    for (const r of own.refs) ctx.refs.add(r);
    ctx.calcs.push(...own.calcs);
    ctx.failures.push(...own.failures);
  } else {
    ctx.failures.push(...own.failures);
    // The last resort: a title that still types a figure or names a failing one is never shown; the row's own title,
    // settled by code before the page was written (make.ts settledTitle), stands in for it.
    titleHtml = dropping ? rowTitleHtml(m.rowTitle, titleCtx) : escapeHtml(title);
  }

  // The body: parsed, sanitised, its words resolved, its chart slots marked for their drawings.
  const doc = parseDocument(env.html, { decodeEntities: true });
  sanitise(doc);

  // The ground: dark when the page asks for it.
  const asked: "dark" | "light" | null =
    typeof env.ground === "string" && env.ground.trim()
      ? /^dark$/i.test(env.ground.trim())
        ? "dark"
        : "light"
      : null;
  const ground: Assembled["ground"] = { asked, got: asked === "dark" ? "dark" : "light" };
  const specs = new Map<string, unknown>();
  for (const c of env.charts ?? []) {
    const id = (c as { id?: unknown } | null)?.id;
    if (typeof id === "string") specs.set(id, c);
  }
  const nonce = randomUUID().replace(/-/g, "");
  const marker = (id: string) => `chart-${id}-${nonce}`;
  const placed = new Map<string, string>();
  /** The kind ("type") of each chart the page places in a slot, drawn or not, in order. */
  const slotted: string[] = [];
  /** The pictures the page places, in order. */
  const pictures: string[] = [];
  /** The icon tokens the page places (W2-B), drawn after it is rendered. */
  const icons: Element[] = [];
  const chartData: NonNullable<Assembled["chartData"]> = {};
  /**
   * 28 Nov (3.5.10): a chart that shows a figure code worked out (a growth label over its columns; the gap on two bars,
   * which the .pptx draws): the page's foot says figures were calculated, as it does for one in the words. Never read as
   * sourced.
   */
  let chartCalcs = false;
  /**
   * What the page typed that is code's (an id, a source line: "words"), or about the deck rather than its subject (a
   * hint), once each.
   */
  const noted = new Set<string>();
  const note = (text: string, soft: "words" | "hint" = "words") => {
    if (dropping || noted.has(text)) return;
    noted.add(text);
    ctx.failures.push({ text, soft });
  };
  if (titleIds.cut.length) note(fill(w.ids, { where: w.where_title, ids: quoted(titleIds.cut) }));
  if (META().test(title)) note(fill(w.meta, { where: w.where_title, text: clip(title) }), "hint");
  const walk = (parent: ParentNode) => {
    for (const node of [...parent.children]) {
      if (node instanceof Text) {
        if (!node.data.trim()) continue;
        const clean = withoutIds(node.data, m.facts);
        if (clean.cut.length) {
          node.data = clean.text;
          note(fill(w.ids, { where: w.where_body, ids: quoted(clean.cut) }));
          if (!node.data.trim()) continue;
        }
        if (META().test(node.data))
          note(fill(w.meta, { where: w.where_body, text: clip(node.data) }), "hint");
        const t = textNodes(node.data, ctx, w.where_body, followingText(node));
        // Code's words typed after the figure the text ends on, in the nodes after it, are code's: they come out.
        if (t.tail) {
          const typed = consumeAfter(node, ownWords(t.tail, m.facts));
          if (!dropping)
            for (const x of typed.filter((y) => !y.ours))
              ctx.failures.push(unitFinding(t.tail, x.wrote, w.where_body, m.facts));
        }
        // A sentence taken out takes the unit span written after its figure with it (never a lone "MW").
        const next = node.next;
        if (t.dropped && next instanceof Element && /\bss-unit\b/.test(next.attribs.class ?? ""))
          replaceWith(next, []);
        replaceWith(node, t.nodes);
        continue;
      }
      if (!(node instanceof Element)) continue;
      // A picture's slot (pictures.ts): kept only for one of this deck's pictures, empty (code fills it when the page is
      // shown), as tall as the page sets it or the kit's height. Any other is taken out; the reviewer hears of it.
      const pictureId = node.attribs["data-picture"];
      if (pictureId !== undefined) {
        if (!m.pictures?.has(pictureId)) {
          replaceWith(node, []);
          if (!dropping)
            ctx.failures.push({ text: fill(w.picture_unknown, { id: pictureId }), soft: "hint" });
          continue;
        }
        node.children = [];
        node.attribs.class = [
          "ss-picture",
          ...(node.attribs.class ?? "").split(" ").filter((c) => c && c !== "ss-picture"),
        ].join(" ");
        if (!/(?:^|;)height:/.test(node.attribs.style ?? ""))
          node.attribs.style = [node.attribs.style, `height:${PICTURE_H}px`]
            .filter(Boolean)
            .join(";");
        pictures.push(pictureId);
        continue;
      }
      // An icon token (W2-B, icons.ts): an empty span naming a listed icon, drawn once the page is rendered (below). One
      // that names no listed icon is taken out, never drawn as a broken picture; the reviewer hears of it.
      if (isIconClass(node.attribs.class ?? "")) {
        const name = iconNameOf(node.attribs.class ?? "");
        // The classes on anything but an empty span (a card, a list item): its words stay, without the icon classes.
        if (
          node.name !== "span" ||
          textOf(node).trim() ||
          node.children.some((c) => c instanceof Element)
        ) {
          const rest = (node.attribs.class ?? "")
            .split(/\s+/)
            .filter((c) => c && c !== ICON_CLASS && !c.startsWith(`${ICON_CLASS}-`))
            .join(" ");
          if (rest) node.attribs.class = rest;
          else delete node.attribs.class;
          if (!dropping) ctx.failures.push({ text: w.icon_token, soft: "hint" });
        } else if (!name || iconBody(name) === null) {
          replaceWith(node, []);
          // The class as written ("ss-icon-TRUCK"), so the writer sees which name is off the list.
          const raw = (node.attribs.class ?? "")
            .split(/\s+/)
            .find((c) => c.startsWith(`${ICON_CLASS}-`));
          if (!dropping)
            ctx.failures.push({
              text: raw ? fill(w.icon_unknown, { names: quoted([raw]) }) : w.icon_unnamed,
              soft: "hint",
            });
          continue;
        } else {
          node.children = [];
          node.attribs = { class: `${ICON_CLASS} ${ICON_CLASS}-${name}`, "data-icon": nonce };
          icons.push(node);
          continue;
        }
      }
      const chartId = node.attribs["data-chart"];
      if (chartId) {
        node.children = [];
        // The last resort takes out a chart's cell that holds a failing reference (a bar, a point, a part), or the chart
        // when the cell cannot go alone.
        const spec = opts.drop ? withoutRefs(specs.get(chartId), opts.drop) : specs.get(chartId);
        const drawn = spec
          ? drawChart(
              spec,
              m.facts,
              m.palette,
              material.sources,
              material.names,
              ground.got === "dark" || ctx.dark ? "dark" : "light"
            )
          : null;
        // A chart that still fails its own figure check at the last resort is not shown: its slot goes.
        const hard = drawn ? drawn.failures.filter((f) => !f.soft) : [];
        if ((!drawn || hard.length > 0) && dropping) {
          replaceWith(node, []);
          continue;
        }
        // Its kind counts as placed: a chart that fails its own check is the writer's to fix as that finding says.
        const kind = (spec as { type?: unknown } | undefined)?.type;
        if (typeof kind === "string") slotted.push(kind);
        if (!drawn) ctx.failures.push({ text: fill(w.no_chart, { id: chartId }), chart: chartId });
        else {
          if (!dropping) ctx.failures.push(...drawn.failures);
          if (!hard.length) {
            for (const r of drawn.refs) ctx.refs.add(r);
            placed.set(chartId, drawn.svg);
            if (drawn.data) {
              chartData[chartId] = {
                data: drawn.data,
                dark: ground.got === "dark" || !!ctx.dark,
                ...(drawn.view ? { view: drawn.view } : {}),
              };
              if (resolvedIn(drawn.data).some((v) => v.kind === "calc")) chartCalcs = true;
              // fix-chart-density-2 (item 6): a chart states its figures' unit, in what it shows.
              if (!dropping) {
                const said = spec as Record<string, unknown>;
                const seen = [
                  seenText(drawn.svg),
                  // The page's own words state it too: its title, and the words beside the chart (review-1417 B1).
                  seenText(env.title),
                  seenText(env.html),
                  ...["title", "x_title", "y_title"].map((k) =>
                    typeof said[k] === "string" ? (said[k] as string) : ""
                  ),
                  ...(JSON.stringify(said).match(/"name":"[^"]*"/g) ?? []),
                  ...chartLabels(said),
                ].join(" ");
                for (const unit of chartUnitsUnstated(drawn.data, seen, m.facts))
                  ctx.failures.push({
                    text: fill(w.chart_unit_unstated, {
                      where: fill(w.where_chart, { id: chartId }),
                      unit,
                    }),
                    chart: chartId,
                    soft: "check",
                  });
              }
            }
          }
        }
        node.attribs.class = [node.attribs.class, "ss-chart"].filter(Boolean).join(" ");
        // The slot is as tall as its drawing: one written with no height is given its chart's (measured and drawn alike).
        if (!/(?:^|;)height:/.test(node.attribs.style ?? ""))
          node.attribs.style = [node.attribs.style, `height:${chartHeightOf(spec)}px`]
            .filter(Boolean)
            .join(";");
        const t = new Text(marker(chartId));
        t.parent = node;
        node.children = [t];
        continue;
      }
      // A source line the page typed ("Source: …") is code's: the foot names the page's sources (sourceOf). The writer
      // hears of it and takes it out; code never deletes it (G1: no silent edits).
      if (SOURCE_LINE_TAGS.has(node.name) && SOURCE_LINE.test(textOf(node))) note(w.source_line);
      // A kicker names the thing (pass 2, item 4): one that is only a qualifier ("Nearly") says nothing about what the
      // figure is, and its qualifier belongs with the figure. A hint for the reviewer; the kicker stays as written.
      if (!dropping && /\bss-kicker\b/.test(node.attribs.class ?? "")) {
        const said = textOf(node).replace(/\s+/g, " ").trim();
        if (QUALIFIER_ONLY().test(said))
          ctx.failures.push({ text: fill(w.kicker_qualifier, { text: said }), soft: "hint" });
      }
      // A label or caption that ends on a qualifier with no figure after it ("…installed heat-pump stock, nearly", 17
      // Nov r2 deck B cover), and a block that starts mid-sentence ("of NMC cathodes contain…", deck A slide 8): hints
      // for the reviewer; nothing is cut.
      if (!dropping) for (const f of blockFindings(node, w.where_body)) ctx.failures.push(f);
      const display = /\bss-(?:hero|tile)-value\b/.test(node.attribs.class ?? "");
      // A value at display size is a figure (G2 round 3, 18 Nov demo: stat rows drawn with "Stock" and "Risk" as their
      // giant numbers). One that holds no figure token and no digit is a word, provably: back to the writer.
      if (display && !dropping) {
        const said = textOf(node).replace(/\s+/g, " ").trim();
        if (said && !/\d/.test(said) && !/\{[^}]*\}/.test(said))
          ctx.failures.push({ text: fill(w.value_word, { text: said }), soft: "check" });
      }
      // A chart inside a dark card on a light page draws on the dark palette, as the card's own words read.
      const dark = /\bss-dark\b/.test(node.attribs.class ?? "");
      const cell = node.name === "td" || node.name === "th";
      const was = {
        display: ctx.display,
        dark: ctx.dark,
        near: ctx.near,
        cell: ctx.cell,
        heads: ctx.heads,
      };
      const heads = headsOver(node);
      if (heads) ctx.heads = [ctx.heads, heads].filter(Boolean).join(" ");
      if (display) {
        ctx.display = true;
        // Its hero's or tile's other words (its label), each child apart.
        ctx.near = (node.parent?.children ?? [])
          .filter((c) => c !== node)
          .map((c) => (c instanceof Element ? textOf(c) : c instanceof Text ? c.data : ""))
          .join(" ");
      }
      if (dark) ctx.dark = true;
      if (cell) ctx.cell = true;
      walk(node);
      ctx.display = was.display;
      ctx.dark = was.dark;
      ctx.near = was.near;
      ctx.cell = was.cell;
      ctx.heads = was.heads;
    }
  };
  walk(doc);
  // Icons out of place are taken out (as a chart's wrong icons draw none); the reviewer hears why.
  for (const f of placeIcons(icons)) if (!dropping) ctx.failures.push(f);
  if (!dropping)
    for (const id of specs.keys())
      if (!placed.has(id) && !ctx.failures.some((f) => f.chart === id))
        ctx.failures.push({ text: fill(w.no_slot, { id }), chart: id });
  // fix-charter-charts (A, reverses Wave 1's "log only"): the plan names the page's chart kind and the page places no
  // chart of it. The writer hears of it ("check"), so the page goes to its fix round, and to the look's after step D.
  const chartMiss =
    m.chart && !slotted.includes(m.chart)
      ? { planned: m.chart, drawn: [...new Set(slotted)] }
      : null;
  if (chartMiss && !dropping)
    ctx.failures.push({
      text: chartMiss.drawn.length
        ? fill(w.chart_kind_other, {
            kind: chartMiss.planned,
            drawn:
              chartMiss.drawn.length === 1
                ? fill(w.chart_kind_one, { kind: chartMiss.drawn[0]! })
                : fill(w.chart_kind_many, {
                    kinds: chartMiss.drawn
                      .map((k) => `"${k}"`)
                      .join(", ")
                      .replace(/, ([^,]*)$/, " and $1"),
                  }),
          })
        : fill(w.chart_kind_none, { kind: chartMiss.planned }),
      soft: "check",
    });

  // W3-B: a kit's Figure and Table lines go in before the fit, so the body is measured with them.
  // A line the writer wrote itself (the class is in the kit's CSS) is code's: the writer hears of it (G1: no silent
  // edits), as for a source line.
  if (slidesKit().figure_labels)
    for (const said of labelFigures(doc)) note(fill(w.figure_line, { text: clip(said) }), "hint");

  // Does the body fit its box? A little too tall is drawn smaller; more than that, the fix round hears of it first.
  // W2-A: the Style's frame holds the head of the body in a box of its own: the panel its hero (a panel with none is
  // a hint), the rail its hero and takeaway line (both optional). A frame that would stand empty is not drawn: the
  // page takes the fallback form (frame.ts fallbackFormOf), and is fitted, framed and exported in it.
  const planned = formOf(m.type);
  const lifted = !!planned && leadLifts(doc, planned).length > 0;
  const form = drawnForm(planned, lifted, !!m.railEmpty);
  railHero(doc, m.palette, form);
  const fit = fitOf(doc, m.palette, specs, titleHtml, form);
  const liftBox = liftBoxOf(form);
  if (!dropping && planned?.frame === "panel" && !lifted)
    ctx.failures.push({ text: w.panel_no_hero, soft: "hint" });
  else if (!dropping && liftBox && fit.side !== undefined && fit.side > liftBox.h)
    ctx.failures.push({
      text: fill(w.lift_tall, {
        frame: form?.frame === "rail" ? w.lift_rail : w.lift_panel,
        h: String(fit.side),
        max: String(liftBox.h),
      }),
      soft: "fit",
    });
  if (!dropping && fit.scale < FIX_SCALE)
    ctx.failures.push({
      text: fill(w.too_tall, { h: String(fit.height), max: String(fit.box) }),
      soft: "fit",
    });
  else if (!dropping && fit.wide)
    ctx.failures.push({ text: fill(w.too_wide, { n: String(fit.wide) }), soft: "fit" });
  // An empty band reads unfinished: a hint for the reviewer (a page with no body is the last resort's, not this).
  else if (!dropping && doc.children.length && fit.band > maxBand() * fit.box)
    ctx.failures.push({
      text: fill(w.too_empty, {
        h: String(fit.band),
        pct: String(Math.round((fit.band / fit.box) * 100)),
        min: String(Math.round(maxBand() * 100)),
      }),
      soft: "hint",
    });
  // Cards stretched to the strip with little in them read empty too, though no band across the page is (M2): a hint.
  else if (!dropping && fit.hollow !== undefined && fit.hollow < minCardInk())
    ctx.failures.push({
      text: fill(w.cards_hollow, {
        pct: String(Math.round(fit.hollow * 100)),
        min: String(Math.round(minCardInk() * 100)),
      }),
      soft: "hint",
    });
  // One family set and one size scale per deck: words set in a face that is not the kit's, or at a size off its scale
  // (an inline size, a Bench class outside the kit's type), are measured like the fit: the fix round hears of them when
  // one runs, and they never send a page to one on their own ("type"); code rewrites nothing.
  if (!dropping) ctx.failures.push(...typeFindings(doc, m.palette));
  // 28 Nov (3.5.8): two bars compare two figures; a page that names no gap between them hears of it (its words carry
  // the gap as a worked token, or code's growth label does). Code only finds it: the writer names it.
  if (!dropping)
    for (const [id, { data }] of Object.entries(chartData)) {
      const gap = unnamedGap(data, ctx.calcs);
      if (gap)
        ctx.failures.push({
          text: fill(w.gap_unnamed, {
            where: fill(w.where_chart, { id }),
            a: gap.a,
            b: gap.b,
            token: gap.token,
          }),
          chart: id,
          soft: "check",
        });
    }
  // fix-chart-density-2 (item 4): a thin chart (too few values, or a series no one source stands behind) is a hint for
  // the reviewer; make.ts logs it (simpleslides.page.thin_chart). Never a round, never a chart taken out.
  if (!dropping)
    for (const [id, { data }] of Object.entries(chartData)) {
      const thin = thinChart(data, m.facts);
      if (!thin) continue;
      const where = fill(w.where_chart, { id });
      if (thin.points < minChartPoints())
        ctx.failures.push({
          text: fill(w.thin_chart, {
            where,
            n: String(thin.points),
            min: String(minChartPoints()),
          }),
          chart: id,
          soft: "hint",
        });
      if (thin.mixed)
        ctx.failures.push({ text: fill(w.thin_chart_mixed, { where }), chart: id, soft: "hint" });
    }

  // A declared fact is checked against its source; the ones that pass hold for the whole set (checks.ts checkSlide).
  const refs = [...ctx.refs];
  const shown = {
    facts: env.facts ?? [],
    from: material.items.map((i) => i.id),
    shown: refs.map((r) => `{${r}}`),
  };
  // A declared label is what the cover's hero says under its figure (make.ts coverHeroOf): one that ends on a qualifier
  // ("…installed heat-pump stock, nearly", 17 Nov r2 deck B) says less than its figure: a hint for the reviewer.
  if (!dropping)
    for (const d of env.facts ?? []) {
      const label = (d as { label?: unknown } | null)?.label;
      const word = typeof label === "string" ? qualifierTail(label) : null;
      if (word)
        ctx.failures.push({
          text: fill(w.label_qualifier, {
            where: w.where_body,
            text: clip(String(label)),
            word,
          }),
          soft: "hint",
        });
    }
  const verify = verifyFacts(shown, m.facts);
  for (const d of verify.verified) m.facts.declared.set(d.ref, d);
  for (const v of verify.log)
    m.facts.factLog.set(`${v.ref}|${v.verdict}|${v.quote ?? v.reason}`, v);
  // Each failure names the one reference it is about: the ref a rejected fact is for, the sum that does not tie (its
  // token). At the last resort only what holds that reference goes (dropSetOf).
  if (!dropping) {
    for (const f of verify.failures) {
      const ref = f.match(REF_TOKEN)?.[0];
      ctx.failures.push({ text: f, refs: ref ? [ref] : [] });
    }
    for (const c of ctx.calcs)
      for (const f of tieFailures([c], m.facts)) ctx.failures.push({ text: f, refs: [tokenOf(c)] });
  }

  let body = render(doc.children, { encodeEntities: "utf8" });
  for (const [id, svg] of placed) body = body.split(marker(id)).join(svg);
  // Each icon token as code draws it: its span, with the icon's SVG in it (icons.ts iconHtml).
  if (icons.length)
    body = body.replace(
      new RegExp(
        `<span class="${ICON_CLASS} ${ICON_CLASS}-([a-z0-9-]+)" data-icon="${nonce}"></span>`,
        "g"
      ),
      (_, name: string) => iconHtml(name) ?? ""
    );
  // A slot whose chart did not draw (reported above) is left empty.
  body = body.replace(new RegExp(`chart-[A-Za-z0-9_-]+-${nonce}`, "g"), "");
  // The source line is code's, always (17 Nov deck C: a page in words had none, so the writer typed its own, with the
  // facts' paragraph ids in it). A page that shows no figure names the sources its row draws on, as their figures cite.
  // The last word on units: a unit printed twice in a row anywhere a reader sees, across spans and a drawing's text (17
  // Nov r2 deck A slide 2, "150 GW GW"), is a fault in code's own printing (unitNeeded prevents the known path): it goes
  // to the job's record, never to the writer.
  if (!dropping)
    for (const twice of unitsTwice(`${titleHtml} ${body}`))
      ctx.failures.push({
        text: fill(w.unit_twice, { where: w.where_body, text: twice }),
        soft: "code",
      });
  const named = refs.length ? refs : rowCitedRefs(material.items, m.facts);
  const cited = named.length ? sourcesOf(named, m.facts) : itemSourcesOf(material.items, m.facts);
  const names = footNames(cited);
  const foot = footFor(
    cited,
    ctx.calcs.length > 0 || chartCalcs,
    m.numbers,
    form ? { width: footSourceWidthOf(form), lines: FOOT_LINES } : undefined
  );
  return {
    ...(form ? { form } : {}),
    titleHtml,
    label,
    body,
    refs,
    charts: [...placed.keys()],
    pictures,
    chartData,
    source: foot.line,
    sourceNames: names,
    sourceKeys: [...new Set(cited.map((s) => s.key))],
    sourceList: cited,
    ...(foot.numbers ? { footNumbers: foot.numbers } : {}),
    ...(titleMarks.length ? { titleMarks } : {}),
    failures: ctx.failures,
    fit: { ...fit, footLines: foot.lines },
    ground,
    ...(chartMiss ? { chartMiss } : {}),
  };
}

/**
 * A page's icons kept only where they stand right (W2-B): an icon marks an item of a set (a pillar's card, a process
 * step's card or list item), so one outside a card or a list item (loose in the body, in a tile, a table cell or a
 * hero) is taken out, and so is every icon of a set where some items have one and others none: every item or none. A
 * card with no other item beside it (review-1392: a summary's lone "The ask" card) is no set: its icon is taken out.
 * Each rule broken is one hint for the reviewer. A page without icons is left as it is.
 */
function placeIcons(icons: readonly Element[]): Failure[] {
  if (!icons.length) return [];
  const w = checkLines();
  const out: Failure[] = [];
  const isItem = (el: Element) => el.name === "li" || /\bss-card\b/.test(el.attribs.class ?? "");
  // Not an item of a set: an icon inside one of these stands in it, whatever is around it.
  const isOther = (el: Element) =>
    el.name === "td" || el.name === "th" || /\bss-(?:tile|hero)\b/.test(el.attribs.class ?? "");
  const itemOf = (el: Element): Element | null => {
    for (let a = el.parent; a instanceof Element; a = a.parent) {
      if (isItem(a)) return a;
      if (isOther(a)) return null;
    }
    return null;
  };
  const items = icons.map(itemOf);
  if (items.some((x) => !x)) out.push({ text: w.icon_where, soft: "hint" });
  const withIcon = new Set(items.filter((x): x is Element => !!x));
  const mixed = new Set<ParentNode | null>();
  for (const set of new Set([...withIcon].map((x) => x.parent)))
    if ((set?.children ?? []).some((c) => c instanceof Element && isItem(c) && !withIcon.has(c)))
      mixed.add(set);
  if (mixed.size) out.push({ text: w.icons_some, soft: "hint" });
  // A set of one is not a set: a card whose parent holds no other item.
  const alone = new Set(
    [...withIcon].filter(
      (x) =>
        x.name !== "li" &&
        !(x.parent?.children ?? []).some((c) => c !== x && c instanceof Element && isItem(c))
    )
  );
  if (alone.size) out.push({ text: w.icon_alone, soft: "hint" });
  icons.forEach((icon, i) => {
    const item = items[i];
    if (item && !mixed.has(item.parent) && !alone.has(item)) return;
    // An element left with nothing in it once its icon is out (a paragraph that was only the icon) goes too.
    const up = icon.parent;
    replaceWith(icon, []);
    if (
      up instanceof Element &&
      !isItem(up) &&
      !up.children.some((c) => c instanceof Element || (c instanceof Text && c.data.trim()))
    )
      replaceWith(up, []);
  });
  return out;
}

/* ── The Sources slide ──────────────────────────────────────────── */

/**
 * The deck's Sources page (G1), code's own, and only one (live 23 Nov: an 11-slide deck came back with 13, its sources
 * run on over two "Appendix" pages nobody asked for): a references list of every source the deck's slides cite, once
 * each by what tells them apart (a URL, else the title), in the order the deck first names them. Each entry is a row of
 * fixed height in the kit's classes (frame.ts .ss-ref): its number, its title as captured on one line (a long one ends
 * "…"; the foot's name for it is the start of the same title), then who publishes it and its year when known, and its
 * short domain as a link. Their words are the Bench's (copy:slides.BUILD_LINES sources_label, sources_title,
 * sources_more). One column when the page holds the list, else two; then the same rows without their meta line
 * (frame.ts .ss-refs-c) in two columns, then three. The type is never drawn smaller: how many rows the page holds is
 * what the fit measures at full size. A list even three columns cannot hold lists what fits and ends on a row saying
 * how many more there are (`more`), which the job's result line says too (make.ts): never a second page.
 *
 * `numbers` (W1-D): the deck's source numbers (deck.ts rebuildAs). Each row then carries its source's deck number, the
 * one its foot entries and superscripts print, and the rows go in number order; a number no page cites any more is not
 * listed (its number is not given to another source). Absent: the rows are numbered 1, 2, 3 in the order the deck
 * first names them.
 */
export function sourcesPages(
  lists: readonly (readonly SourceRef[])[],
  palette: DesignPalette,
  numbers?: ReadonlyMap<string, number>,
  /** W2-A: the deck lists no sections, so a rail would stand empty on these pages (assemblePage `railEmpty`). */
  railEmpty = false
): (Assembled & { more?: number })[] {
  const all = new Map<string, SourceRef>();
  for (const l of lists) for (const s of l) if (s.name && !all.has(s.key)) all.set(s.key, s);
  const sources = numbers
    ? [...all.values()].sort((a, z) => (numbers.get(a.key) ?? 0) - (numbers.get(z.key) ?? 0))
    : [...all.values()];
  /** A row's number: its source's deck number, else its place in the list. */
  const numberOf = (s: SourceRef, place: number) => numbers?.get(s.key) ?? place;
  const w = buildLines();
  const title = escapeHtml(w.sources_title);
  const row = (s: SourceRef, n: number, compact: boolean) => {
    const meta = sourceRowMeta(s).map(escapeHtml);
    if (s.host)
      meta.push(
        s.url
          ? `<a class="ss-ref-link" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.host)}</a>`
          : escapeHtml(s.host)
      );
    return (
      `<li class="ss-ref"><span class="ss-ref-n">${String(n).padStart(2, "0")}</span><div class="ss-ref-main">` +
      `<div class="ss-ref-title">${escapeHtml(sourceRowTitle(s, compact))}</div>` +
      (meta.length && !compact ? `<div class="ss-ref-meta">${meta.join(" · ")}</div>` : "") +
      `</div></li>`
    );
  };
  /** The row that closes a list cut short: how many more sources there are, in the Bench's words. */
  const moreRow = (n: number) =>
    `<li class="ss-ref"><span class="ss-ref-n"></span><div class="ss-ref-main"><div class="ss-ref-title">${escapeHtml(
      fill(w.sources_more, { n: String(n) })
    )}</div></div></li>`;
  const list = (xs: readonly SourceRef[], start: number, compact: boolean, more = 0) =>
    `<ol class="${compact ? "ss-refs-c" : "ss-refs"}">${xs.map((s, i) => row(s, numberOf(s, start + i), compact)).join("")}${more ? moreRow(more) : ""}</ol>`;
  /** The list split into `cols` columns (the last one ending on the "more" row when there is one). */
  const columns = (xs: readonly SourceRef[], cols: 2 | 3, compact: boolean, more: number) => {
    const per = Math.ceil((xs.length + (more ? 1 : 0)) / cols);
    const parts: string[] = [];
    for (let c = 0; c < cols; c++) {
      const from = c * per;
      const to = Math.min(xs.length, from + per);
      const last = c === cols - 1;
      if (from >= xs.length && !(last && more)) continue;
      parts.push(list(xs.slice(from, Math.max(from, to)), from + 1, compact, last ? more : 0));
    }
    return `<div class="ss-grid-${cols} ss-refs-2">${parts.join("")}</div>`;
  };
  /** The layouts tried in order, roomiest first: each a body for `xs` with `more` left over. */
  const layouts = (xs: readonly SourceRef[], more: number): string[] => [
    ...(more ? [] : [list(xs, 1, false)]),
    ...(xs.length > 1 || more ? [columns(xs, 2, false, more)] : []),
    ...(xs.length > 1 || more
      ? [columns(xs, 2, true, more), columns(xs, 3, true, more)]
      : [list(xs, 1, true, more)]),
  ];
  // W2-A: the Sources pages take the form the deck's Style sets for their type, and are laid out in its body's box. They
  // lift nothing, so a panel (and a rail with no sections' list) falls back (drawnForm).
  const form = drawnForm(formOf("sources"), false, railEmpty);
  // A title cut with "…" is the row's own drawing, not a value run wide: the fit's `wide` is not this page's.
  const fitIn = (body: string): Fit => {
    const { wide: _wide, ...fit } = fitOf(
      parseDocument(body, { decodeEntities: true }),
      palette,
      new Map(),
      title,
      form
    );
    return fit;
  };
  /** The page for these sources: the first layout that fits at full size; null: none does (the type is never shrunk). */
  const pageOf = (xs: readonly SourceRef[], more: number) => {
    for (const body of layouts(xs, more)) {
      const fit = fitIn(body);
      if (!fit.over && fit.scale === 1) return { body, fit };
    }
    return null;
  };
  const page = (xs: readonly SourceRef[], body: string, fit: Fit, more: number) => ({
    ...(form ? { form } : {}),
    titleHtml: title,
    label: w.sources_label,
    body,
    refs: [],
    charts: [],
    source: "",
    sourceNames: xs.map((s) => s.name),
    sourceKeys: xs.map((s) => s.key),
    sourceList: [...xs],
    failures: [],
    fit,
    ground: { asked: null, got: "light" as const },
    ...(more ? { more } : {}),
  });
  const whole = pageOf(sources, 0);
  if (whole || sources.length <= 1) {
    const body = whole?.body ?? list(sources, 1, false);
    return [page(sources, body, whole?.fit ?? fitIn(body), 0)];
  }
  // The most entries the one page holds with the "more" row after them (a page holding n holds fewer): found by
  // halving, at least one.
  let lo = 1;
  let hi = sources.length - 1;
  let held = pageOf(sources.slice(0, 1), sources.length - 1);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const p = pageOf(sources.slice(0, mid), sources.length - mid);
    if (p) {
      lo = mid;
      held = p;
    } else hi = mid - 1;
  }
  const shown = sources.slice(0, lo);
  const more = sources.length - lo;
  const body = held?.body ?? columns(shown, 3, true, more);
  return [page(shown, body, held?.fit ?? fitIn(body), more)];
}

/* ── The source marks' check ────────────────────────────────────── */

/**
 * W1-D: whether a drawn page's source marks agree, read from its HTML as drawn (the title, the body, a hero figure on
 * a page and the cover's sentence; never the cover's own hero, which repeats the sentence's): each figure carries
 * exactly its sources' deck numbers as its superscript (a title's figure none); every superscript number is an entry
 * of the page's own foot (`footNumbers`); and every foot entry is cited on the page, by a figure's superscript or, where code draws none, by a
 * chart's values or a page in words' cited material. Returns what disagrees, in plain words for the job's record; empty when all agree. deck.ts rebuildAs runs it
 * on every page it draws, so every save draws through it.
 */
export function sourceMarkFaults(
  html: string,
  page: Pick<Assembled, "refs" | "sourceList" | "footNumbers">,
  facts: Facts,
  numbers: ReadonlyMap<string, number>
): string[] {
  const faults: string[] = [];
  const foot = new Set(page.footNumbers ?? []);
  const sups: number[] = [];
  const spanned = new Set<string>();
  const cited = new Set<number>();
  const isCite = (k: ChildNode): k is Element =>
    k.type === "tag" && ` ${(k as Element).attribs.class ?? ""} `.includes(" ss-cite ");
  const numsIn = (e: Element): number[] =>
    textOf(e)
      .split(",")
      .map((t) => Number(t.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  /** A figure's own superscript's numbers (its span's `sup.ss-cite`). */
  const supOf = (e: Element): number[] => e.children.filter(isCite).flatMap(numsIn);
  const walk = (n: ChildNode, on: boolean, side: boolean, title: boolean) => {
    if (n.type !== "tag") return;
    const e = n as Element;
    const cls = ` ${e.attribs.class ?? ""} `;
    const coverSide = side || cls.includes(" ss-cover-side ");
    const inTitle = title || cls.includes(" ss-title ");
    const inside =
      (on || inTitle || cls.includes(" ss-body ") || cls.includes(" ss-sub ")) &&
      !(coverSide && cls.includes(" ss-hero "));
    if (inside && isCite(e)) sups.push(...numsIn(e));
    const fig = e.attribs["data-fig"];
    if (inside && fig !== undefined && cls.includes(" fig ")) {
      const refs = fig.match(REF_TOKEN) ?? (fig ? [fig] : []);
      for (const r of refs) spanned.add(r);
      const sources = numbersOf(sourcesOf(refs, facts), numbers);
      // A title's figure carries no mark (assemblePage): its sources are cited by the foot alone.
      const want = inTitle ? [] : sources;
      const got = supOf(e);
      for (const k of sources) cited.add(k);
      if (want.join(",") !== got.join(","))
        faults.push(
          inTitle
            ? `title figure ${fig} carries [${got.join(",")}], a title carries no source marks`
            : `figure ${fig} carries [${got.join(",")}], its sources are [${want.join(",")}]`
        );
    }
    for (const k of e.children) walk(k, inside, coverSide, inTitle);
  };
  for (const n of parseDocument(html, { decodeEntities: true }).children)
    walk(n, false, false, false);
  for (const k of new Set(sups))
    if (!foot.has(k)) faults.push(`superscript ${k} has no foot entry`);
  // What draws no superscript: the sources of figures shown only in a chart, and a page in words' whole foot.
  const quiet = page.refs.length
    ? numbersOf(
        sourcesOf(
          page.refs.filter((r) => !spanned.has(r)),
          facts
        ),
        numbers
      )
    : numbersOf(page.sourceList, numbers);
  for (const k of quiet) cited.add(k);
  for (const k of foot)
    if (!cited.has(k)) faults.push(`foot entry ${k} is cited nowhere on the slide`);
  return faults;
}

/* ── The cover's sentence ───────────────────────────────────────── */

/**
 * The cover's one sentence (the outline's thesis) as the cover shows it, its figures code's like any page's (tuning
 * pass 1): a figure it types that the facts state becomes that figure's token, written by code, and the cover's source
 * line names where it comes from. The sentence is shown whole or not at all: one that still types a figure no fact
 * states, or names one that fails, is not shown (code never cuts it into clauses). Null: no sentence.
 */
export function coverSubtitle(
  thesis: string | null | undefined,
  facts: Facts,
  /** The deck's source numbers (deck.ts rebuildAs): the sentence's superscripts and the cover's foot print them. */
  numbers?: ReadonlyMap<string, number>
): {
  html: string;
  refs: string[];
  source: string;
  sourceNames: string[];
  sourceKeys: string[];
  sourceList: SourceRef[];
  footNumbers?: number[];
} | null {
  const text = (thesis ?? "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const sources = facts.sources.map((s) => s.id);
  const material = rowMaterial(facts, sources);
  const own = new Set(material.items.map((i) => i.id));
  const ctxOf = (): Ctx => ({
    facts,
    sources: material.sources,
    names: material.names,
    scope: scopeOf(facts),
    dropRefs: null,
    failures: [],
    refs: new Set(),
    calcs: [],
    ...(numbers ? { numbers } : {}),
  });
  const settle = (t: string) => {
    // Across the whole deck a typed figure binds only to the one fact that states it ("none"): a "80%" two sources
    // state would name the wrong one, so its clause goes instead.
    const typed = substituteTypedFigures({ headline: t, from: [...own] }, facts, own, "none");
    return typed ? (typed.slide as { headline: string }).headline : t;
  };
  // A clause passes when every figure in it is a token of the facts and none is typed.
  const passes = (t: string) => {
    const c = ctxOf();
    const nodes = sentenceNodes(t, c, "");
    return nodes && !strayFigures(t.replace(/\{[^{}]*\}/g, " "), material.names).length
      ? { nodes: nodes.nodes, ctx: c }
      : null;
  };
  const ok = passes(settle(text));
  if (!ok) return null;
  const refs = [...ok.ctx.refs];
  const foot = refs.length
    ? footFor(sourcesOf(refs, facts), ok.ctx.calcs.length > 0, numbers, {
        width: COVER_FOOT_W,
        lines: COVER_FOOT_LINES,
      })
    : null;
  return {
    html: render(ok.nodes, { encodeEntities: "utf8" }),
    refs,
    source: foot?.line ?? "",
    sourceNames: sourceNamesOf(refs, facts),
    sourceKeys: sourceKeysOf(refs, facts),
    sourceList: sourcesOf(refs, facts),
    ...(foot?.numbers ? { footNumbers: foot.numbers } : {}),
  };
}

/**
 * A row's title as a page title: its tokens written by code; one that still fails the checks loses the figures it types
 * (a figure is never typed on a slide), keeping its words.
 */
function rowTitleHtml(rowTitle: string, ctx: Ctx): string {
  const own: Ctx = { ...ctx, dropRefs: null, failures: [], refs: new Set(), calcs: [] };
  const s = sentenceNodes(rowTitle, own, "");
  if (s) {
    for (const r of own.refs) ctx.refs.add(r);
    ctx.calcs.push(...own.calcs);
    return render(s.nodes, { encodeEntities: "utf8" });
  }
  return escapeHtml(withoutTypedFigures(rowTitle, ctx.names));
}

/** Text with its typed figures and its tokens taken out, spaces tidied: the words a title keeps when its figures fail. */
export function withoutTypedFigures(text: string, names: readonly string[] = []): string {
  let out = text.replace(/\{[^{}]*\}/g, " ");
  for (const f of strayFigures(out, names)) out = out.split(f).join(" ");
  return out
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, "")
    .trim();
}

/* ── Code's own words the model typed: ids and the source line ───── */

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const idCache = new WeakMap<Facts, RegExp[] | null>();

/**
 * The facts' own ids as the writer reads them, in their full shape only (G1): a paragraph or table id ("P7.p1",
 * "A1.t2") or a figure's ("A1:n4"), never a source's bare id. "(S1)" in a Scope 1 deck, "the A1 road" and "supplied
 * briefing, P10" are words and stay (17 Nov deck C: "Supplied planning-reform evidence (P7.p1)"). The patterns, from the
 * facts' source ids: a full id anywhere; a bracketed list that holds at least one full id, with its brackets ("(P7,
 * P8.p2)").
 */
function idPatterns(facts: Facts): RegExp[] | null {
  if (idCache.has(facts)) return idCache.get(facts)!;
  const ids = [...new Set(facts.sources.map((s) => s.id).filter(Boolean))]
    .sort((a, z) => z.length - a.length)
    .map(escRe);
  const out = ids.length
    ? (() => {
        const src = `(?:${ids.join("|")})`;
        const full = String.raw`${src}(?:\.[pt]\d{1,3}|:n\d{1,4})`;
        const any = String.raw`${src}(?:\.[pt]\d{1,3}|:n\d{1,4})?`;
        return [
          // "(P7.p1)", "[A1:n4]", "(P7, P8.p2)": the brackets go with them.
          new RegExp(
            String.raw`\s*[([](?=[^)\]]*?(?<![\p{L}\p{N}])${full}(?![\p{L}\p{N}]))\s*${any}(?:\s*[,;]\s*${any})*\s*[)\]]`,
            "gu"
          ),
          // "P7.p1", "A1:n4" anywhere.
          new RegExp(String.raw`(?<![\p{L}\p{N}])${full}(?![\p{L}\p{N}])`, "gu"),
        ];
      })()
    : null;
  idCache.set(facts, out);
  return out;
}

/**
 * Text without the facts' ids (idPatterns), its tokens untouched; what was taken out, for the fix round's soft finding.
 * Spaces left around a cut are tidied; the text's own leading and trailing spaces stay (they sit between inline tags).
 */
export function withoutIds(text: string, facts: Facts): { text: string; cut: string[] } {
  const pats = idPatterns(facts);
  if (!pats) return { text, cut: [] };
  const cut: string[] = [];
  const out = text
    .split(/(\{[^{}]*\})/)
    .map((part, k) => {
      if (k % 2) return part;
      let p = part;
      for (const re of pats)
        p = p.replace(re, (m) => {
          cut.push(m.replace(/^[\s,;([]+|[\s)\]]+$/g, ""));
          return "";
        });
      return p;
    })
    .join("");
  if (!cut.length) return { text, cut };
  const lead = /^\s*/.exec(out)![0];
  const trail = /\s*$/.exec(out)![0];
  const mid = out
    .trim()
    .replace(/ {2,}/g, " ")
    .replace(/\s+([.,;:])/g, "$1");
  return { text: mid ? `${lead}${mid}${trail}` : out.trim() ? out : "", cut };
}

/** A line that is a source line ("Source: …", "Sources: …"): code writes the page's, in its foot. */
const SOURCE_LINE = /^\s*sources?\s*:/i;
/** Blocks a typed source line stands in (never a chart's slot, never a table's cell). */
const SOURCE_LINE_TAGS = new Set(["p", "div", "small", "span", "li", "figcaption"]);

/**
 * The row's figures that cite something, one for each source they name: a page in words stands for those sources (its
 * foot names the first few, footOf).
 */
function rowCitedRefs(items: readonly { refs: string[] }[], facts: Facts): string[] {
  const out: string[] = [];
  const keys = new Set<string>();
  for (const it of items)
    for (const r of it.refs) {
      const named = sourcesOf([r], facts, false).filter((s) => s.name && !keys.has(s.key));
      if (!named.length) continue;
      for (const s of named) keys.add(s.key);
      out.push(r);
    }
  return out;
}

/** The words that follow a text node in its page, up to a few: where a figure's unit may sit ("<b>{ref}</b> GW"). */
function followingText(node: ChildNode): string {
  let out = "";
  for (let n: ChildNode | null = node; n && out.length < 24; ) {
    for (let s = n.next; s && out.length < 24; s = s.next)
      out += s instanceof Text ? s.data : s instanceof Element ? textOf(s) : "";
    // At the end of an inline element ("<b>{ref}</b> GW"), what follows its parent.
    const up: ParentNode | null = n.parent;
    n = out.trim() || !(up instanceof Element) || !INLINE_TAGS.has(up.name) ? null : up;
  }
  return out;
}

/**
 * The failing references the last resort takes out (never for a soft failure): each hard failure's own reference, a ref
 * or a sum's token. A sentence that fails its own check goes anyway; nothing that only shares a figure with it does.
 */
export function dropSetOf(failures: readonly Failure[]): Set<string> {
  return new Set(
    failures
      .filter((f) => !f.soft)
      .flatMap((f) => f.refs ?? [])
      .filter(Boolean)
  );
}

/**
 * A chart's spec without the cells that hold a failing reference: a bar, a point, a part or a step goes; null when one
 * sits where no cell can go alone (a stacked series' values, a waterfall's start or end), and the chart goes.
 */
function withoutRefs(spec: unknown, drop: ReadonlySet<string>): unknown {
  const has = (v: unknown) =>
    (JSON.stringify(v ?? null).match(REF_TOKEN) ?? []).some((r) => drop.has(r));
  if (!spec || typeof spec !== "object" || !has(spec)) return spec;
  const out = { ...(spec as Record<string, unknown>) };
  // A list left with no cells has nothing to draw: the chart goes.
  let emptied = false;
  const cut = (v: unknown) => {
    if (!Array.isArray(v)) return v;
    const kept = v.filter((x) => !has(x));
    if (!kept.length) emptied = true;
    return kept;
  };
  for (const k of ["items", "parts", "steps"]) if (k in out) out[k] = cut(out[k]);
  if (Array.isArray(out.series))
    out.series = out.series.map((x: unknown) =>
      x && typeof x === "object" && Array.isArray((x as { points?: unknown }).points)
        ? { ...(x as object), points: cut((x as { points: unknown }).points) }
        : x
    );
  return emptied || has(out) ? null : out;
}

/**
 * One figure as code writes it at display size (the cover's hero): its numeral, its own unit small, and the unit its
 * source writes after it ("126.1 GW"). Null when the ref is not a figure of the facts.
 */
export function figureHtml(ref: string, facts: Facts): string | null {
  const n = facts.book.get(ref);
  const fig = facts.figures.get(ref);
  if (!n || !fig) return null;
  const r = fromNumber(n);
  const cut = splitUnit(oneCurrency(printedText(r)));
  const after = unitNeeded(r, facts)?.shown.trim() ?? "";
  return (
    `<span class="fig" data-fig="${escapeHtml(ref)}" data-src="${escapeHtml(fig.sourceId)}">${escapeHtml(cut.num)}` +
    (cut.unit ? `<span class="fig-u">${escapeHtml(cut.unit)}</span>` : "") +
    `</span>` +
    (after ? `<span class="ss-unit">${escapeHtml(after)}</span>` : "")
  );
}

/** The cover's hero column, inside its padding (frame.ts .ss-cover-side: 5/12 of the page, 48px a side). */
const COVER_HERO_W = Math.floor((1280 * 5) / 12) - 96;

/**
 * The largest size a cover's hero figure fits its column at (88, 64 or 48px), or null when it fits at none (review: a
 * "EUR 1,234.5 million" at 88px ran out of the column). Measured as the frame sets it: the numeral at 600 and tight, its
 * own unit and its source's at a third of the size.
 */
export function coverHeroSize(ref: string, facts: Facts): 88 | 64 | 48 | null {
  const n = facts.book.get(ref);
  if (!n) return null;
  const r = fromNumber(n);
  const cut = splitUnit(oneCurrency(printedText(r)));
  const unit = `${cut.unit}${unitNeeded(r, facts)?.shown ?? ""}`;
  const face = houseFace();
  for (const size of [88, 64, 48] as const) {
    const w =
      measureIn(face, cut.num, size, 600) -
      0.045 * size * [...cut.num].length +
      measureIn(face, unit, size * 0.34, 400);
    if (w <= COVER_HERO_W) return size;
  }
  return null;
}
