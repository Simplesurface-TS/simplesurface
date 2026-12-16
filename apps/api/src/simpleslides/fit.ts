/**
 * Does a page's body fit its box? (tuning pass 1, item 2.) The frame clips the body at BODY_W × BODY_H, so a body the
 * model wrote too tall lost its last words silently (15 Nov, slide 9: "connection certainty is a prerequisite for").
 * This measures the body as the browser will lay it out, with no browser: the house stylesheet's own rules (read from
 * houseCss, so the measure and the page never disagree), the model's checked inline styles, and the font's advance
 * widths (metrics.ts, the .pptx layout's measure). Block, flex row and column, grid, table and a chart slot's height;
 * greedy wrapping as the browser wraps.
 *
 * It is an estimate (checked 15 Nov against headless Chromium on the fixture's pages and three others: within 1 px):
 * the height the words need, and how full the box is (fill), which the job records for every page. Pure and
 * deterministic; it runs in the API, with no browser.
 */
import { Element, Text, type ChildNode, type ParentNode } from "domhandler";
import { fontFaceRules } from "@simplesurface/shared";
import { HOUSE_FONTS, measureIn } from "@simplesurface/shared/design";
import { ICON_PX, isIconClass } from "./icons.js";

/* ── The stylesheet, as rules ───────────────────────────────────── */

export type Decls = Record<string, string>;
export type Compound = {
  tag: string | null;
  classes: string[];
  where: boolean;
  /** W2-A: `:first-child` / `:last-child` on the compound (an element's place among its element siblings). */
  first?: true;
  last?: true;
};
export type Rule = {
  chain: { sel: Compound; comb: " " | ">" | "+" | "" }[];
  decls: Decls;
  spec: number;
};

export function parseDecls(s: string): Decls {
  const out: Decls = {};
  for (const d of s.split(";")) {
    const at = d.indexOf(":");
    if (at < 0) continue;
    out[d.slice(0, at).trim().toLowerCase()] = d.slice(at + 1).trim();
  }
  return out;
}

export function parseCompound(s: string): Compound | null {
  let where = false;
  let t = s.trim();
  const w = /^:where\((.+)\)$/.exec(t);
  if (w) {
    where = true;
    t = w[1]!.trim();
  }
  const m = /^([a-z][a-z0-9]*|\*)?((?:\.[A-Za-z0-9_-]+)*)((?::(?:first|last)-child)*)$/.exec(t);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return {
    tag: m[1] && m[1] !== "*" ? m[1] : null,
    classes: m[2] ? m[2].split(".").filter(Boolean) : [],
    where,
    ...(m[3]?.includes(":first-child") ? { first: true as const } : {}),
    ...(m[3]?.includes(":last-child") ? { last: true as const } : {}),
  };
}

/** The stylesheet's rules this measure can match: compounds of a tag and classes, joined by " ", ">" or "+". */
export function parseCss(css: string): Rule[] {
  const rules: Rule[] = [];
  for (const block of css.split("}")) {
    const at = block.indexOf("{");
    if (at < 0) continue;
    const decls = parseDecls(block.slice(at + 1));
    for (const raw of block.slice(0, at).split(",")) {
      const sel = raw.trim();
      if (!sel || sel.startsWith(":root") || sel.includes("@")) continue;
      const parts = sel
        .replace(/\s*([>+])\s*/g, " $1 ")
        .split(/\s+/)
        .filter(Boolean);
      const chain: Rule["chain"] = [];
      let comb: " " | ">" | "+" | "" = "";
      let ok = true;
      for (const p of parts) {
        if (p === ">" || p === "+") {
          comb = p;
          continue;
        }
        const c = parseCompound(p);
        if (!c) {
          ok = false;
          break;
        }
        chain.push({ sel: c, comb: chain.length ? comb || " " : "" });
        comb = "";
      }
      if (!ok || !chain.length) continue;
      const spec = chain.reduce(
        (n, { sel: c }) => (c.where ? n : n + c.classes.length * 100 + (c.tag ? 1 : 0)),
        0
      );
      rules.push({ chain, decls, spec });
    }
  }
  return rules;
}

const classesOf = (el: Element) => (el.attribs.class ?? "").split(/\s+/).filter(Boolean);

export function matchesCompound(el: Element, c: Compound): boolean {
  if (c.tag && el.name !== c.tag) return false;
  const cls = classesOf(el);
  if (!c.classes.every((k) => cls.includes(k))) return false;
  if (c.first && prevElement(el)) return false;
  if (c.last && nextElement(el)) return false;
  return true;
}

function prevElement(el: Element): Element | null {
  let p = el.prev;
  while (p && !(p instanceof Element)) p = p.prev;
  return p instanceof Element ? p : null;
}

function nextElement(el: Element): Element | null {
  let n = el.next;
  while (n && !(n instanceof Element)) n = n.next;
  return n instanceof Element ? n : null;
}

/** The body element the measured nodes sit in: their parent when the tree has none above them. */
const BODY = new Element("main", { class: "ss-body" }, []);
/**
 * W2-A: the page the body sits in while a measure runs in a form (Measurer.inForm): its section, with the form's
 * classes, so a rule keyed on the form (".ss-form-rail .ss-title") matches as it does on the page. Null: no section
 * above the body, as before forms.
 */
let SCOPE: Element | null = null;
const parentOf = (el: Element): Element | null =>
  el.parent instanceof Element ? el.parent : el === BODY ? SCOPE : el === SCOPE ? null : BODY;

const matches = (el: Element, chain: Rule["chain"]): boolean => matchesIn(el, chain, parentOf);

/**
 * Does a rule's chain match the element, reading its ancestors with `up`? (The measure's own `up` puts a body's
 * top-level nodes in the body; faces.ts walks a whole page, with the page's own parents.)
 */
export function matchesIn(
  el: Element,
  chain: Rule["chain"],
  up: (el: Element) => Element | null,
  i = chain.length - 1
): boolean {
  const link = chain[i]!;
  if (!matchesCompound(el, link.sel)) return false;
  if (i === 0) return true;
  if (link.comb === "+") {
    const p = prevElement(el);
    return !!p && matchesIn(p, chain, up, i - 1);
  }
  if (link.comb === ">") {
    const p = up(el);
    return !!p && matchesIn(p, chain, up, i - 1);
  }
  for (let a = up(el); a; a = up(a)) if (matchesIn(a, chain, up, i - 1)) return true;
  return false;
}

/* ── Computed style, as much as layout needs ────────────────────── */

type Style = {
  size: number;
  /** Line height in px; `lhf` the factor it inherits as when it was given unitless (CSS inherits the number). */
  lh: number;
  lhf: number | null;
  /** The face ("Geist", "IBM Plex Mono", "Arial") and its weight (300 … 700). */
  family: string;
  weight: number;
  /** Letter spacing in px. */
  ls: number;
  upper: boolean;
  nowrap: boolean;
  /** The face as the page names it: the first family of its font-family list, whatever it is (offType reads it). */
  face: string;
  /**
   * The size step the text stands on (px), for the type check (offType): the last size set in px, carried through the
   * stylesheet's own relative sizes (a hero's unit at .34em is the kit's ratio of the hero step, not a new size). A
   * relative size set inline is the slide's own, so it stands as the size it works out to.
   */
  step: number;
  decls: Decls;
  /** The custom properties in force (`--ss-size-m: 16px`): the stylesheet's :root ones, then each element's, inherited. */
  vars: Decls;
};

/**
 * The custom properties a stylesheet declares on :root (`:root{--ss-size-m:16px}`), the last of a name holding. The
 * kit writes its scale as these, and a page may set a size as `var(--ss-size-l)`: a measure that does not read them
 * counted a token's padding as nothing and a token's size as the parent's (19 Nov staging: a strip's last note line
 * was half cut off at the body's edge and passed the fit).
 */
export function rootVars(css: string): Decls {
  const out: Decls = {};
  for (const block of css.replace(/@font-face\{[^}]*\}/g, "").split("}")) {
    const at = block.indexOf("{");
    if (
      at < 0 ||
      !block
        .slice(0, at)
        .split(",")
        .some((x) => x.trim() === ":root")
    )
      continue;
    for (const [k, v] of Object.entries(parseDecls(block.slice(at + 1))))
      if (k.startsWith("--")) out[k] = v;
  }
  return out;
}

/** A value with every `var(--name, fallback)` replaced by what it stands for (nested fallbacks too; unknown: as written). */
export function withVars(v: string, vars: Decls): string {
  let out = v;
  for (let i = 0; i < 8 && out.includes("var("); i++) {
    const next = out.replace(
      /var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\([^()]*\))*))?\)/g,
      (all, name: string, fb: string | undefined) => vars[name] ?? fb?.trim() ?? all
    );
    if (next === out) break;
    out = next;
  }
  return out;
}

function px(v: string | undefined, base: number, size: number): number | null {
  if (!v) return null;
  const m = /^(-?\d*\.?\d+)(px|%|em|rem)?$/.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (m[2] === "%") return (n / 100) * base;
  if (m[2] === "em") return n * size;
  if (m[2] === "rem") return n * 17;
  return m[2] === "px" || n === 0 ? n : null;
}

/** "16px 20px" → [top, right, bottom, left]. */
function box(v: string | undefined, base: number, size: number): [number, number, number, number] {
  const parts = (v ?? "").trim().split(/\s+/).filter(Boolean);
  const n = parts.map((p) => px(p, base, size) ?? 0);
  if (!n.length) return [0, 0, 0, 0];
  const [t, r = t, b = t, l = r] = n as [number, number?, number?, number?];
  return [t, r, b, l];
}

const borderWidth = (v: string | undefined): number => {
  if (!v || /^(none|0)$/.test(v.trim())) return 0;
  const m = /(\d*\.?\d+)px/.exec(v);
  return m ? Number(m[1]) : 0;
};

/** How much narrower than its box a foot's source line is measured (Measurer.footLines). */
export const FOOT_SLACK = 4;

export class Measurer {
  private readonly rules: Rule[];
  /** Lines that may not wrap and run wider than their box, in the last measure. */
  wide = 0;
  /** A chart slot's height when its style gives none (its spec's, by id): set for each measure. */
  private chartHeight: (id: string) => number = () => 360;
  /** The page's own type (the stylesheet's `body` rule): what everything inherits. */
  private readonly root: Style;
  /** The upright weights the stylesheet embeds each face at (lower-case family): a face's extra weights count only here. */
  private readonly embedded = new Map<string, Set<number>>();
  constructor(css: string, font?: string) {
    this.rules = parseCss(css);
    for (const f of fontFaceRules(css))
      if (f.style === "normal" && f.weight !== null) {
        const key = f.family.toLowerCase();
        this.embedded.set(key, (this.embedded.get(key) ?? new Set()).add(f.weight));
      }
    const body: Decls = {};
    for (const r of this.rules)
      if (r.chain.length === 1 && r.chain[0]!.sel.tag === "body" && !r.chain[0]!.sel.classes.length)
        Object.assign(body, r.decls);
    const vars = rootVars(css);
    for (const [k, v] of Object.entries(body)) body[k] = withVars(v, vars);
    const size = px(body["font-size"], 16, 16) ?? 16;
    const lhf = Number(body["line-height"]) || 1.45;
    this.root = {
      size,
      lh: lhf * size,
      lhf,
      family: familyOf(body["font-family"]) ?? font ?? "Arial",
      weight: weightOf(body["font-weight"]) ?? 400,
      ls: 0,
      upper: false,
      nowrap: false,
      face: faceOf(body["font-family"]) ?? font ?? "Arial",
      step: size,
      decls: {},
      vars,
    };
  }

  private style(el: Element, parent: Style): Style {
    const hits = this.rules
      .map((r, order) => ({ r, order }))
      .filter(({ r }) => matches(el, r.chain))
      .sort((a, z) => a.r.spec - z.r.spec || a.order - z.order);
    const decls: Decls = {};
    for (const { r } of hits) Object.assign(decls, r.decls);
    const own = el.attribs.style ? parseDecls(el.attribs.style) : null;
    if (own) Object.assign(decls, own);
    // Custom properties inherit; every value is read with them in place (a token's size is its px). Resolved before
    // the size and its step are worked out, so a size written as a token stands as its px, never the parent's step.
    let vars = parent.vars;
    for (const [k, v] of Object.entries(decls))
      if (k.startsWith("--")) vars = { ...vars, [k]: withVars(v, vars) };
    for (const [k, v] of Object.entries(decls))
      if (v.includes("var(")) decls[k] = withVars(v, vars);
    const sized = px(decls["font-size"], parent.size, parent.size);
    const size = sized ?? parent.size;
    const step =
      sized === null
        ? parent.step
        : /(?:em|%)$/.test(decls["font-size"]!.trim()) && !own?.["font-size"]
          ? parent.step
          : size;
    const lhRaw = decls["line-height"]?.trim();
    // A unitless line height inherits as its number; a length inherits as it is.
    let lh = parent.lhf !== null ? parent.lhf * size : parent.lh;
    let lhf = parent.lhf;
    if (lhRaw) {
      if (/^\d*\.?\d+$/.test(lhRaw)) {
        lhf = Number(lhRaw);
        lh = lhf * size;
      } else if (lhRaw === "normal") {
        lhf = 1.15;
        lh = 1.15 * size;
      } else {
        lh = px(lhRaw, size, size) ?? lh;
        lhf = null;
      }
    }
    const family = familyOf(decls["font-family"]) ?? parent.family;
    const weight = weightOf(decls["font-weight"]) ?? parent.weight;
    // A letter spacing in em is worked out at its own size and inherited as that length.
    const ls = decls["letter-spacing"]
      ? decls["letter-spacing"].trim() === "normal"
        ? 0
        : (px(decls["letter-spacing"], size, size) ?? 0)
      : parent.ls;
    const tt = decls["text-transform"];
    const upper = tt ? tt === "uppercase" : parent.upper;
    const ws = decls["white-space"];
    const nowrap = ws ? ws === "nowrap" : parent.nowrap;
    const face = faceOf(decls["font-family"]) ?? parent.face;
    return { size, lh, lhf, family, weight, ls, upper, nowrap, face, step, decls, vars };
  }

  /**
   * The body's words set outside the deck's type (one family set and one size scale per deck): each run of text whose
   * face is none of `kit.families`, or whose size stands on none of `kit.sizes` (frame.ts typeOf reads both from the
   * stylesheet's own `--ss-font-*` and `--ss-size-*` properties). Computed as the page computes it: the stylesheet's
   * rules, then the element's inline style, inherited down. Once per face and per size, with the first words set so.
   * The browser's own defaults (a <small>, a <sup>) are not the slide's doing and are not read.
   */
  offType(
    body: ParentNode,
    kit: { families: readonly string[]; sizes: readonly number[] }
  ): { text: string; family?: string; size?: number }[] {
    const faces = new Set(kit.families.map((f) => f.toLowerCase()));
    const onScale = (n: number) => kit.sizes.some((s) => Math.abs(s - n) < 0.01);
    const out = new Map<string, { text: string; family?: string; size?: number }>();
    const walk = (nodes: ChildNode[], st: Style) => {
      for (const c of nodes) {
        if (c instanceof Text) {
          const text = c.data.replace(/\s+/g, " ").trim();
          if (!text) continue;
          if (!faces.has(st.face.toLowerCase()) && !out.has(`f:${st.face}`))
            out.set(`f:${st.face}`, { text, family: st.face });
          if (!onScale(st.step) && !out.has(`s:${st.step}`))
            out.set(`s:${st.step}`, { text, size: Math.round(st.step * 100) / 100 });
        } else if (c instanceof Element) {
          const cs = this.style(c, st);
          if (cs.decls.display !== "none") walk(c.children, cs);
        }
      }
    };
    walk(body.children, this.style(BODY, this.root));
    return [...out.values()];
  }

  /** The body's content height at `width` (its own box's inner width), in px. */
  bodyHeight(body: ParentNode, width: number, chartHeight?: (id: string) => number): number {
    this.chartHeight = chartHeight ?? (() => 360);
    this.wide = 0;
    const st = this.style(BODY, this.root);
    const gap = px(st.decls.gap ?? st.decls["row-gap"], width, st.size) ?? 0;
    return this.stack(body.children, width, st, gap);
  }

  /**
   * The tallest band of the body a reader finds nothing in (simpleslides pass 2, item 1), in px: no words and no chart
   * across the whole width, at the box's height `box`. The body is laid out as the browser lays out its flex column: the
   * free space goes to the blocks that grow (the kit's exhibit rows, frame.ts), else above a block pushed to the bottom
   * (the strip's margin-top:auto), else under the last block. Inside a block, rows stretch their items, a column shares
   * its height among the cards that grow, and a hero or tile centres what it holds. A fill is not content: three cards
   * stretched to the strip with two lines each still leave the band under the lines empty.
   */
  emptyBand(body: ParentNode, width: number, box: number, chartHeight?: (id: string) => number) {
    this.heights = new Map();
    this.gridRows = new Map();
    this.hollow = 1;
    try {
      const st = this.style(BODY, this.root);
      const gap = px(st.decls.gap ?? st.decls["row-gap"], width, st.size) ?? 0;
      const natural = this.bodyHeight(body, width, chartHeight);
      if (natural >= box) return 0;
      const kids: Kid[] = [];
      let inline: ChildNode[] = [];
      const flush = () => {
        if (!inline.length) return;
        const h = this.inlineHeight(inline, width, st);
        inline = [];
        if (h > 0) kids.push({ h, grow: 0, pushed: false, ink: () => [[0, h]] });
      };
      for (const c of body.children) {
        if (c instanceof Text) {
          inline.push(c);
          continue;
        }
        if (!(c instanceof Element)) continue;
        const cs = this.style(c, st);
        if (cs.decls.display === "none") continue;
        if (!this.isBlock(c, cs)) {
          inline.push(c);
          continue;
        }
        flush();
        kids.push(this.kid(c, cs, width));
      }
      flush();
      return Math.round(largestGap(laidOut(kids, gap, box, false), box));
    } finally {
      this.heights = null;
      this.gridRows = null;
    }
  }

  /**
   * The least share of its height a stretched card has words in, in the last emptyBand (review of #1140, M2): a chart
   * beside two two-line cards stretches the cards to the chart's height (91px to 185px), and no band across the page is
   * empty, yet each card is mostly empty. 1 when no card is stretched (STRETCHED). A hero is meant to stand tall
   * (frame.ts), so it is not counted.
   */
  hollow = 1;

  /** Natural heights (and grid rows) of everything laid out in the last measure, while emptyBand asks for them. */
  private heights: Map<Element, number> | null = null;
  private gridRows: Map<Element, number> | null = null;

  /** One block of a column: its natural height with its margins, its grow, whether it is pushed down, and its ink. */
  private kid(c: Element, cs: Style, width: number): Kid {
    const d = cs.decls;
    const [mt, , mb] = box(d.margin, width, cs.size);
    const auto =
      d["margin-top"]?.trim() === "auto" || (d.margin ?? "").trim().split(/\s+/)[0] === "auto";
    const mTop = auto ? 0 : (px(d["margin-top"], width, cs.size) ?? mt);
    const mBot = px(d["margin-bottom"], width, cs.size) ?? mb;
    const own = this.heights?.get(c) ?? this.blockHeight(c, width, cs);
    const flex = (d.flex ?? "").trim().split(/\s+/);
    const grow = Number(d["flex-grow"] ?? (/^\d*\.?\d+$/.test(flex[0] ?? "") ? flex[0] : 0)) || 0;
    return {
      h: mTop + own + mBot,
      grow,
      pushed: auto,
      ink: (H) => shift(this.ink(c, cs, Math.max(own, H - mTop - mBot)), mTop),
    };
  }

  /** Where an element laid out `H` tall has words or a chart, from its top. */
  private ink(el: Element, st: Style, H: number): Span[] {
    const spans = this.inkOf(el, st, H);
    const cls = ` ${el.attribs.class ?? ""} `;
    const natural = this.heights?.get(el);
    // Stretched: grown past half again its own height (a card a little taller than its words, as a grid evens a row out,
    // is not; the look study's p9: 91px grown to 125px).
    if (
      / ss-card /.test(cls) &&
      !/ ss-hero /.test(cls) &&
      natural !== undefined &&
      H > natural * STRETCHED
    )
      this.hollow = Math.min(this.hollow, covered(spans, H) / H);
    return spans;
  }

  private inkOf(el: Element, st: Style, H: number): Span[] {
    const h = this.heights?.get(el) ?? H;
    if (el.name === "hr") return [];
    // A chart, a table and a picture are ink across their whole height.
    if (
      el.attribs["data-chart"] !== undefined ||
      el.attribs["data-picture"] !== undefined ||
      el.name === "table"
    )
      return [[0, Math.min(h, H)]];
    const d = st.decls;
    const display = d.display ?? "";
    const items = this.elementChildren(el)
      .map((c) => ({ c, s: this.style(c, st) }))
      .filter(({ s }) => s.decls.display !== "none");
    const loose = el.children.some((c) => c instanceof Text && c.data.trim());
    if (!items.length || loose || !/flex|grid/.test(display))
      return h > 0 ? [[0, Math.min(h, H)]] : [];
    const stretch = !/^(?:start|end|center|baseline|flex-start|flex-end)$/.test(
      d["align-items"]?.trim() ?? ""
    );
    const pad = box(d.padding, 0, st.size);
    const top =
      (px(d["padding-top"], 0, st.size) ?? pad[0]) + borderWidth(d["border-top"] ?? d.border);
    const bottom =
      (px(d["padding-bottom"], 0, st.size) ?? pad[2]) + borderWidth(d["border-bottom"] ?? d.border);
    const inner = Math.max(0, H - top - bottom);
    const column = /flex/.test(display) && /column/.test(d["flex-direction"] ?? "");
    // A row: every item as tall as the row when it stretches.
    if (/flex/.test(display) && !column)
      return shift(
        items.flatMap(({ c, s }) =>
          this.ink(c, s, stretch ? inner : (this.heights?.get(c) ?? inner))
        ),
        top
      );
    const gap = px(d["row-gap"], 0, st.size) ?? px(d.gap, 0, st.size) ?? 0;
    // A grid: its rows share the height it grows by; each item as tall as its row.
    if (!column) {
      const rows = new Map<number, { c: Element; s: Style }[]>();
      for (const it of items) {
        const r = this.gridRows?.get(it.c) ?? 0;
        rows.set(r, [...(rows.get(r) ?? []), it]);
      }
      const kids: Kid[] = [...rows.values()].map((row) => ({
        h: Math.max(0, ...row.map(({ c }) => this.heights?.get(c) ?? 0)),
        grow: 1,
        pushed: false,
        ink: (R: number) =>
          row.flatMap(({ c, s }) => this.ink(c, s, stretch ? R : (this.heights?.get(c) ?? R))),
      }));
      return shift(laidOut(kids, gap, inner, false), top);
    }
    // A column: its cards that grow share the height; a centred one (a hero, a tile) centres what it holds.
    const kids = items.map(({ c, s }) => this.kid(c, s, 0));
    return shift(laidOut(kids, gap, inner, /center/.test(d["justify-content"] ?? "")), top);
  }

  /**
   * How many lines a foot's source line takes at `width`, set as the frame sets it (frame.ts .ss-foot .ss-source): the
   * foot has a fixed height, so a line that needs more names fewer sources (assemble.ts footOf).
   */
  footLines(text: string, width: number): number {
    if (!text.trim()) return 0;
    // fix-1408-followup (S3): measured FOOT_SLACK px narrower than the box. Code's glyph widths run up to about 2 px short
    // of Chromium's on a 756 px line (the review's sweep laid at the HTML-only PPTX box's width: 2 of 2,520 lines took a
    // third line code did not count), so a line that only just holds is given one name fewer.
    width -= FOOT_SLACK;
    const words = new Text(text);
    const source = new Element("div", { class: "ss-source" }, [words]);
    words.parent = source;
    const foot = new Element("footer", { class: "ss-foot" }, [source]);
    source.parent = foot;
    const st = this.style(source, this.style(foot, this.root));
    return Math.round(this.inlineHeight([words], width, st) / st.lh);
  }

  /**
   * W2-A: runs `fn` with the body (and a title) measured on a page whose section carries `classes` (a form's classes,
   * frame.ts formClasses), so the form's rules apply as on the page; null: as before forms, no section above the body.
   */
  inForm<T>(classes: readonly string[] | null, fn: () => T): T {
    if (!classes) return fn();
    const was = SCOPE;
    SCOPE = new Element("section", { class: ["ss-slide", ...classes].join(" ") }, []);
    try {
      return fn();
    } finally {
      SCOPE = was;
    }
  }

  /**
   * W2-A: the height of the head of a body a panel or rail holds, set in the frame's wrapper (frame.ts .ss-lift)
   * `width` wide. Their words stay where they are; only the ancestors the rules read are lent for the measure. In the
   * rail (`unbroken`), a hero value that would wrap there (its unit under its figure) counts in `wide`: the rail sets
   * the value at its own size (frame.ts RAIL.heroSize) to stand on one line.
   */
  liftedHeight(parts: readonly Element[], width: number, unbroken = false): number {
    const lift = new Element("div", { class: "ss-lift" }, [...parts]);
    lift.parent = BODY;
    const was = parts.map((e) => e.parent);
    for (const e of parts) e.parent = lift;
    try {
      const h = this.bodyHeight({ children: [...parts] } as unknown as ParentNode, width);
      const st = this.style(lift, this.style(BODY, this.root));
      if (unbroken) this.wide = Math.max(this.wide, this.wrappedValues(lift, st, width));
      return h;
    } finally {
      parts.forEach((e, i) => (e.parent = was[i]!));
    }
  }

  /**
   * fix-walk-1207 A: the widest hero value among the parts a form lifts into its frame, its words on one line, set as
   * the frame sets it (frame.ts .ss-lift and its rules): what the rail's size step is chosen by (assemble.ts railHero).
   */
  liftedValueWidth(parts: readonly Element[]): number {
    const lift = new Element("div", { class: "ss-lift" }, [...parts]);
    lift.parent = BODY;
    const was = parts.map((e) => e.parent);
    for (const e of parts) e.parent = lift;
    try {
      const widest = (el: Element, st: Style): number => {
        let w = 0;
        for (const c of el.children) {
          if (!(c instanceof Element)) continue;
          const cs = this.style(c, st);
          w = Math.max(
            w,
            classesOf(c).includes("ss-hero-value") ? this.maxContent(c, cs) : widest(c, cs)
          );
        }
        return w;
      };
      return widest(lift, this.style(lift, this.style(BODY, this.root)));
    } finally {
      parts.forEach((e, i) => (e.parent = was[i]!));
    }
  }

  /** The hero values under `el` whose words would not stand on one line `width` wide. */
  private wrappedValues(el: Element, st: Style, width: number): number {
    let n = 0;
    for (const c of el.children) {
      if (!(c instanceof Element)) continue;
      const cs = this.style(c, st);
      if (classesOf(c).includes("ss-hero-value")) n += this.maxContent(c, cs) > width + 1 ? 1 : 0;
      else n += this.wrappedValues(c, cs, width);
    }
    return n;
  }

  /** A page title's height (its HTML set as the frame sets it, `width` wide): the frame gives the body the rest. */
  titleHeight(titleHtml: ParentNode, width: number): number {
    const h1 = new Element("h1", { class: "ss-title" }, []);
    h1.children = titleHtml.children;
    for (const c of h1.children) c.parent = h1;
    // W2-A: in a form, the head stands where the frame puts it: on the band, else in the page.
    const scope = SCOPE ? classesOf(SCOPE) : [];
    const head = new Element(
      "header",
      { class: scope.includes("ss-form-band") ? "ss-head ss-band" : "ss-head" },
      [h1]
    );
    if (SCOPE) head.parent = SCOPE;
    h1.parent = head;
    const st = this.style(h1, this.style(head, this.root));
    const d = { ...st.decls };
    delete d.width;
    delete d["max-width"];
    return this.blockHeight(h1, width, { ...st, decls: d });
  }

  /* ── Layout ──────────────────────────────────────────────────── */

  private isBlock(el: Element, st: Style): boolean {
    // An icon is drawn on its line (icons.ts ICON_SPAN_STYLE), whatever a kit's rules say.
    if (isIconClass(el.attribs.class ?? "")) return false;
    const d = st.decls.display;
    // An inline-block sits on its parent's line (a hero's unit, a chip): measured as words on that line.
    if (d) return !/^inline(?:-block)?$/.test(d);
    return !INLINE.has(el.name);
  }

  /** Children stacked top to bottom: runs of inline content as line boxes, blocks with their margins, `gap` between. */
  private stack(children: ChildNode[], width: number, st: Style, gap: number): number {
    let h = 0;
    let items = 0;
    let inline: ChildNode[] = [];
    const flush = () => {
      if (!inline.length) return;
      const t = this.inlineHeight(inline, width, st);
      inline = [];
      if (t > 0) {
        h += (items ? gap : 0) + t;
        items++;
      }
    };
    for (const c of children) {
      if (c instanceof Text) {
        inline.push(c);
        continue;
      }
      if (!(c instanceof Element)) continue;
      const cs = this.style(c, st);
      if (cs.decls.display === "none") continue;
      if (!this.isBlock(c, cs)) {
        inline.push(c);
        continue;
      }
      flush();
      const [mt, , mb] = box(cs.decls.margin, width, cs.size);
      const mTop = px(cs.decls["margin-top"], width, cs.size) ?? mt;
      const mBot = px(cs.decls["margin-bottom"], width, cs.size) ?? mb;
      h += (items ? gap : 0) + mTop + this.blockHeight(c, width, cs) + mBot;
      items++;
    }
    flush();
    return h;
  }

  /** One element's border-box height when laid out `avail` wide (its own width when its style sets one). */
  blockHeight(el: Element, avail: number, st: Style): number {
    const d = st.decls;
    const w = this.ownWidth(el, avail, st) ?? avail;
    const pad = box(d.padding, avail, st.size);
    const padT = px(d["padding-top"], avail, st.size) ?? pad[0];
    const padR = px(d["padding-right"], avail, st.size) ?? pad[1];
    const padB = px(d["padding-bottom"], avail, st.size) ?? pad[2];
    const padL = px(d["padding-left"], avail, st.size) ?? pad[3];
    const all = borderWidth(d.border);
    const bT = d["border-top"] !== undefined ? borderWidth(d["border-top"]) : all;
    const bB = d["border-bottom"] !== undefined ? borderWidth(d["border-bottom"]) : all;
    const bL = d["border-left"] !== undefined ? borderWidth(d["border-left"]) : all;
    const bR = d["border-right"] !== undefined ? borderWidth(d["border-right"]) : all;
    const inner = Math.max(0, w - padL - padR - bL - bR);
    let content: number;
    if (el.attribs["data-chart"] !== undefined)
      content = this.chartHeight(el.attribs["data-chart"]);
    else if (el.name === "table") content = this.tableHeight(el, inner, st);
    else if (el.name === "hr") content = 0;
    else {
      const display = d.display ?? "";
      const gapAll = px(d.gap, inner, st.size);
      if (/flex/.test(display) && !/column/.test(d["flex-direction"] ?? ""))
        content = this.rowHeight(el, inner, st, px(d["column-gap"], inner, st.size) ?? gapAll ?? 0);
      else if (/grid/.test(display))
        content = this.gridHeight(
          el,
          inner,
          st,
          px(d["column-gap"], inner, st.size) ?? gapAll ?? 0,
          px(d["row-gap"], inner, st.size) ?? gapAll ?? 0
        );
      else
        content = this.stack(
          el.children,
          inner,
          st,
          /flex/.test(display) ? (px(d["row-gap"], inner, st.size) ?? gapAll ?? 0) : 0
        );
    }
    let h = content + padT + padB + bT + bB;
    // A fixed height holds a chart, a rule or an empty box; words in a box set too low run past it (the browser shows
    // them), so for words the taller of the two counts (review: a 120px box of words measured 120).
    const fixed = px(d.height, 0, st.size);
    if (fixed !== null && fixed > 0) h = el.name === "hr" ? fixed : Math.max(h, fixed);
    else if (el.name === "hr" && !h) h = 2 + 16;
    const min = px(d["min-height"], 0, st.size);
    if (min !== null) h = Math.max(h, min);
    this.heights?.set(el, h);
    return h;
  }

  private ownWidth(el: Element, avail: number, st: Style): number | null {
    const w = px(st.decls.width, avail, st.size);
    const max = px(st.decls["max-width"], avail, st.size);
    const out = w ?? null;
    if (out !== null && max !== null) return Math.min(out, max);
    if (out === null && max !== null && max < avail) return max;
    return out;
  }

  private elementChildren(el: Element): Element[] {
    return el.children.filter((c): c is Element => c instanceof Element);
  }

  /** A flex row: each item's width from its own width, its basis and its grow; the row as tall as its tallest item. */
  private rowHeight(el: Element, inner: number, st: Style, gap: number): number {
    const items = this.elementChildren(el)
      .map((c) => ({ c, s: this.style(c, st) }))
      .filter(({ s }) => s.decls.display !== "none");
    const loose = el.children.some((c) => c instanceof Text && c.data.trim());
    if (!items.length) return loose ? this.inlineHeight(el.children, inner, st) : 0;
    const free0 = inner - gap * (items.length - 1);
    const specs = items.map(({ c, s }) => {
      const d = s.decls;
      const flex = (d.flex ?? "").trim().split(/\s+/);
      const grow = Number(d["flex-grow"] ?? (/^\d/.test(flex[0] ?? "") ? flex[0] : 0)) || 0;
      // "flex: 2" is "2 1 0%": a number alone grows from nothing.
      const basisRaw =
        d["flex-basis"] ??
        (flex.length >= 3 ? flex[2] : /^\d*\.?\d+$/.test(flex[0] ?? "") ? "0" : undefined);
      const own = this.ownWidth(c, free0, s);
      const basis = own ?? (basisRaw !== undefined ? (px(basisRaw, free0, s.size) ?? null) : null);
      // fix-walk-1207 B: the item's own padding and borders, how it shrinks, and the least it shrinks to.
      const edge = this.edgeOf(s, free0);
      const shrink =
        flex[0] === "none"
          ? 0
          : Number(d["flex-shrink"] ?? (/^\d/.test(flex[1] ?? "") ? flex[1] : 1));
      const minW = px(d["min-width"], free0, s.size);
      return {
        c,
        s,
        grow,
        basis,
        edge,
        shrink: Number.isFinite(shrink) ? shrink : 1,
        minW,
        slack: 0,
      };
    });
    // fix-walk-1207 B: an item with no width and no basis starts at its content's width with its padding and borders, as
    // the browser's flex layout starts it (it was capped at an equal share, so cards of unequal words came out equal and
    // the narrowest card's extra lines went uncounted: Atlas s10 clipped at the foot); an overfull row then shrinks every
    // item in proportion to its start, never below its longest word. The +1 is slack against a line that just fits; an
    // item that shrinks gives it up (fix-1412 N1: carried through the shrink, it made a shrunk item wider than Chromium's).
    for (const x of specs)
      if (x.basis === null) {
        x.basis = this.flexContent(x.c, x.s) + x.edge + 1;
        x.slack = 1;
      }
    const used = specs.reduce((n, x) => n + x.basis!, 0);
    let free = free0 - used;
    const growSum = specs.reduce((n, x) => n + x.grow, 0);
    let widths = specs.map((x) =>
      free > 0 && growSum > 0 ? x.basis! + (free * x.grow) / growSum : x.basis!
    );
    if (free < 0) widths = this.shrinkRow(specs, free0);
    free = 0;
    return Math.max(
      0,
      ...specs.map((x, i) => {
        const [mt, , mb] = box(x.s.decls.margin, inner, x.s.size);
        // The item is laid out at its flex width (its own width rule is what made it).
        const d = { ...x.s.decls };
        delete d.width;
        delete d["max-width"];
        return mt + mb + this.blockHeight(x.c, widths[i]!, { ...x.s, decls: d });
      })
    );
  }

  private gridHeight(el: Element, inner: number, st: Style, colGap: number, rowGap: number) {
    const tracks = expandTracks(st.decls["grid-template-columns"] ?? "");
    const n = Math.max(1, tracks.length);
    const free = inner - colGap * (n - 1);
    const fixed = tracks.map((t) => (t.fr ? 0 : (px(t.size, free, st.size) ?? 0)));
    const frSum = tracks.reduce((s, t) => s + (t.fr ?? 0), 0);
    const rest = Math.max(0, free - fixed.reduce((a, b) => a + b, 0));
    const widths = tracks.length
      ? tracks.map((t, i) => (t.fr ? (rest * t.fr) / (frSum || 1) : fixed[i]!))
      : [free];
    const items = this.elementChildren(el)
      .map((c) => ({ c, s: this.style(c, st) }))
      .filter(({ s }) => s.decls.display !== "none");
    let h = 0;
    let rows = 0;
    let col = 0;
    let rowH = 0;
    for (const { c, s } of items) {
      const span = /(?:^|\/)\s*-1\s*$|span\s+(\d+)/.exec(s.decls["grid-column"] ?? "");
      const take = span ? (span[1] ? Math.min(n, Number(span[1])) : n) : 1;
      if (col + take > n) {
        h += (rows ? rowGap : 0) + rowH;
        rows++;
        col = 0;
        rowH = 0;
      }
      const w = widths.slice(col, col + take).reduce((a, b) => a + b, 0) + colGap * (take - 1);
      this.gridRows?.set(c, rows);
      rowH = Math.max(rowH, this.blockHeight(c, w, s));
      col += take;
    }
    if (col > 0) h += (rows ? rowGap : 0) + rowH;
    return h;
  }

  /** A table laid out automatically: columns in proportion to their widest line, rows as tall as their tallest cell. */
  private tableHeight(el: Element, inner: number, st: Style): number {
    const rows: Element[] = [];
    const collect = (p: Element) => {
      for (const c of this.elementChildren(p))
        if (c.name === "tr") rows.push(c);
        else if (["thead", "tbody", "tfoot"].includes(c.name)) collect(c);
    };
    collect(el);
    const cells = rows.map((r) =>
      this.elementChildren(r)
        .filter((c) => c.name === "td" || c.name === "th")
        .map((c) => ({ c, s: this.style(c, this.style(r, st)) }))
    );
    const n = Math.max(0, ...cells.map((r) => r.length));
    if (!n) return 0;
    const want = Array.from({ length: n }, (_, i) =>
      Math.max(
        24,
        ...cells.map((r) => {
          const x = r[i];
          if (!x) return 0;
          const [, pr, , pl] = box(x.s.decls.padding, inner, x.s.size);
          return this.maxContent(x.c, x.s) + pr + pl;
        })
      )
    );
    const total = want.reduce((a, b) => a + b, 0);
    const widths =
      total > inner
        ? want.map((w) => (w / total) * inner)
        : want.map((w) => w + (inner - total) / n);
    return cells.reduce(
      (h, r) => h + Math.max(0, ...r.map((x, i) => this.blockHeight(x.c, widths[i]!, x.s))),
      0
    );
  }

  /* ── Text ────────────────────────────────────────────────────── */

  /** Words with their style, in reading order; an icon as a box of its own on the line (W2-B). */
  private runs(nodes: ChildNode[], st: Style, out: Word[] = []) {
    for (const n of nodes) {
      if (n instanceof Text) {
        for (const w of n.data.split(/\s+/)) if (w) out.push({ word: w, st });
        continue;
      }
      if (!(n instanceof Element)) continue;
      if (n.name === "br") {
        out.push({ word: "", st, br: true });
        continue;
      }
      if (isIconClass(n.attribs.class ?? "")) {
        // A fixed box: the icon's, and the padding a Style's container gives it (its kit CSS).
        const cs = this.style(n, st);
        const [t, r, b, l] = box(cs.decls.padding, 0, cs.size);
        out.push({ word: "", st, icon: { w: ICON_PX + l + r, h: ICON_PX + t + b } });
        continue;
      }
      this.runs(n.children, this.style(n, st), out);
    }
    return out;
  }

  private wordWidth(word: string, st: Style): number {
    const t = st.upper ? word.toUpperCase() : word;
    return measureIn(st.family, t, st.size, st.weight, this.weightsOf(st)) + st.ls * [...t].length;
  }

  private spaceWidth(st: Style): number {
    return measureIn(st.family, " ", st.size, st.weight, this.weightsOf(st)) + st.ls;
  }

  private weightsOf(st: Style): ReadonlySet<number> | undefined {
    return this.embedded.get(st.family.toLowerCase());
  }

  /** fix-walk-1207 B: the widest word in the content (an item's min-content width, without its own padding). */
  private minContent(el: Element, st: Style): number {
    let best = 0;
    for (const r of this.runs(el.children, st))
      if (!r.br) best = Math.max(best, r.icon?.w ?? this.wordWidth(r.word, r.st));
    return best;
  }

  /**
   * The widest the content would be on one line (no wrapping): an auto column's or item's natural width. A block child
   * stands on lines of its own (fix-walk-1207 B: a card's paragraphs were run onto one line), with its padding and
   * borders.
   */
  private maxContent(el: Element, st: Style): number {
    return this.lineWidth(el.children, st);
  }

  /**
   * CSS flex's shrink of an overfull row: each unfrozen item gives up room in proportion to its flex-shrink times its
   * inner (content-box) base; an item that would go below its floor (its min-width, else its padding and borders plus its
   * longest word; padding and borders alone under min-width:0) is frozen there and the rest share what is left.
   */
  private shrinkRow(
    specs: readonly {
      c: Element;
      s: Style;
      basis: number | null;
      edge: number;
      shrink: number;
      minW: number | null;
      /** The slack added to an auto basis (rowHeight); an item that shrinks starts from its basis without it. */
      slack: number;
    }[],
    room: number
  ): number[] {
    const floor = specs.map((x) =>
      Math.max(x.edge, x.minW !== null ? x.minW : x.edge + this.minContent(x.c, x.s))
    );
    // fix-1412 N1: the browser shrinks from the content's width itself; only an item that does not shrink keeps the slack.
    const base = specs.map((x) => x.basis! - (x.shrink > 0 ? x.slack : 0));
    const out = [...base];
    const frozen = specs.map((x) => x.shrink <= 0);
    for (let pass = 0; pass < specs.length + 1; pass++) {
      const left = room - out.reduce((n, w, i) => n + (frozen[i] ? w : 0), 0);
      const open = specs.map((_, i) => i).filter((i) => !frozen[i]);
      const free = left - open.reduce((n, i) => n + base[i]!, 0);
      if (!open.length) break;
      if (free >= 0) {
        for (const i of open) out[i] = base[i]!;
        break;
      }
      const scaled = open.reduce(
        (n, i) => n + specs[i]!.shrink * Math.max(0, base[i]! - specs[i]!.edge),
        0
      );
      if (scaled <= 0) break;
      let hit = false;
      for (const i of open) {
        const x = specs[i]!;
        const w = base[i]! + (free * x.shrink * Math.max(0, base[i]! - x.edge)) / scaled;
        out[i] = w;
        if (w < floor[i]!) hit = true;
      }
      if (!hit) break;
      for (const i of open)
        if (out[i]! < floor[i]!) {
          out[i] = floor[i]!;
          frozen[i] = true;
        }
    }
    return out;
  }

  /** An element's padding and borders, left and right. */
  private edgeOf(st: Style, avail: number): number {
    const d = st.decls;
    const [, pr, , pl] = box(d.padding, avail, st.size);
    const all = borderWidth(d.border);
    return (
      (px(d["padding-left"], avail, st.size) ?? pl) +
      (px(d["padding-right"], avail, st.size) ?? pr) +
      (d["border-left"] !== undefined ? borderWidth(d["border-left"]) : all) +
      (d["border-right"] !== undefined ? borderWidth(d["border-right"]) : all)
    );
  }

  /**
   * fix-walk-1207 B: a flex item's content width as the browser takes it for its start (max-content): block children
   * each on their own line (the widest counts), a row of items (flex or grid) side by side with its gaps, and inline
   * runs on one line. Only a flex row's auto basis reads it; every other width keeps maxContent.
   */
  private flexContent(el: Element, st: Style): number {
    const kids = el.children
      .filter((c): c is Element => c instanceof Element)
      .map((c) => ({ c, s: this.style(c, st) }))
      .filter(({ s }) => s.decls.display !== "none");
    const d = st.decls;
    const across =
      (d.display === "flex" || d.display === "inline-flex") &&
      !/column/.test(d["flex-direction"] ?? "");
    const grid = d.display === "grid" || d.display === "inline-grid";
    if ((across || grid) && kids.length) {
      const gap = px(d["column-gap"] ?? d.gap?.trim().split(/\s+/).at(-1), 0, st.size) ?? 0;
      const each = kids.map(({ c, s }) => this.flexContent(c, s) + this.edgeOf(s, 0));
      return grid
        ? Math.max(...each) * Math.max(1, expandTracks(d["grid-template-columns"] ?? "").length) +
            gap * (Math.max(1, expandTracks(d["grid-template-columns"] ?? "").length) - 1)
        : each.reduce((a, b) => a + b, 0) + gap * (kids.length - 1);
    }
    if (!kids.some(({ c, s }) => this.isBlock(c, s))) return this.lineWidth(el.children, st);
    let best = 0;
    let run: ChildNode[] = [];
    const flush = () => {
      if (run.length) best = Math.max(best, this.lineWidth(run, st));
      run = [];
    };
    for (const c of el.children) {
      const cs = c instanceof Element ? this.style(c, st) : null;
      if (!(c instanceof Element) || !this.isBlock(c, cs!)) {
        run.push(c);
        continue;
      }
      if (cs!.decls.display === "none") continue;
      flush();
      best = Math.max(best, this.flexContent(c, cs!) + this.edgeOf(cs!, 0));
    }
    flush();
    return best;
  }

  /** Inline content's width on one line (a line break starts another; the widest counts). */
  private lineWidth(nodes: ChildNode[], st: Style): number {
    let best = 0;
    let line = 0;
    for (const r of this.runs(nodes, st)) {
      if (r.br) {
        best = Math.max(best, line);
        line = 0;
        continue;
      }
      line += (line ? this.spaceWidth(r.st) : 0) + (r.icon?.w ?? this.wordWidth(r.word, r.st));
    }
    return Math.max(best, line);
  }

  /** Inline content wrapped greedily at `width`: the sum of its lines' heights (each line its tallest run's). */
  private inlineHeight(nodes: ChildNode[], width: number, st: Style): number {
    const words = this.runs(nodes, st);
    if (!words.some((w) => w.word || w.icon)) return 0;
    let h = 0;
    let lineW = 0;
    let lineH = 0;
    let widest = 0;
    let open = false;
    // Every line is at least the block's own line height (CSS's strut): a hero's unit wrapped below its figure sits on a
    // line as tall as the figure's (17 Nov B8), never only its own small type's.
    const end = () => {
      h += Math.max(lineH, st.lh);
      lineW = 0;
      lineH = 0;
      open = false;
    };
    for (const r of words) {
      if (r.br) {
        end();
        continue;
      }
      const ww = r.icon?.w ?? this.wordWidth(r.word, r.st);
      const space = open ? this.spaceWidth(r.st) : 0;
      if (open && !r.st.nowrap && lineW + space + ww > width + 0.5) end();
      if (!open && ww > width && width > 0 && !r.st.nowrap) {
        // A word wider than the line breaks across lines (one that may not wrap runs on, and is counted wide).
        const lines = Math.ceil(ww / width);
        h += (lines - 1) * r.st.lh;
        lineW = ww - (lines - 1) * width;
        lineH = r.st.lh;
        open = true;
        continue;
      }
      lineW += (open ? space : 0) + ww;
      widest = Math.max(widest, lineW);
      lineH = Math.max(lineH, r.icon?.h ?? r.st.lh);
      open = true;
    }
    if (open) end();
    if (widest > width + 1 && words.some((r) => r.st.nowrap)) this.wide += 1;
    return h;
  }
}

/** The face a font-family list names first that the page embeds or measures. */
function familyOf(v: string | undefined): string | null {
  if (!v) return null;
  // G2: the first bundled face the list names (the kit picks one of them); a list naming none measures as Arial.
  for (const part of v.split(",")) {
    const name = part
      .trim()
      .replace(/^["']|["']$/g, "")
      .toLowerCase();
    const house = HOUSE_FONTS.find((f) => f.toLowerCase() === name);
    if (house) return house;
  }
  if (/mono/i.test(v)) return "IBM Plex Mono";
  return "Arial";
}

/** The first family a font-family list names, as written ("Georgia", "IBM Plex Mono"); null: none given. */
function faceOf(v: string | undefined): string | null {
  const first = (v ?? "")
    .split(",")[0]!
    .trim()
    .replace(/^["']|["']$/g, "");
  return first && first !== "inherit" ? first : null;
}

function weightOf(v: string | undefined): number | null {
  if (!v) return null;
  const t = v.trim();
  if (t === "bold") return 700;
  if (t === "normal") return 400;
  return /^\d{3}$/.test(t) ? Number(t) : null;
}

const INLINE = new Set("span strong b em i small sup sub br a".split(" "));
/** A word of inline content with its style; `icon`: an icon's box in its place (no words). */
type Word = { word: string; st: Style; br?: true; icon?: { w: number; h: number } };

/** A stretch of a box's height, from its top: [start, end] in px. */
type Span = [number, number];

/** One block of a flex column: its natural height, its grow, pushed down by margin-top:auto, its ink at a height. */
type Kid = { h: number; grow: number; pushed: boolean; ink: (H: number) => Span[] };

const shift = (spans: Span[], by: number): Span[] => spans.map(([a, z]) => [a + by, z + by]);

/**
 * A flex column's blocks laid out `H` tall: the free space to the blocks that grow (by their grow), else above the first
 * block pushed down, else centred (`centred`), else under the last. Their ink, from the column's top.
 */
function laidOut(kids: readonly Kid[], gap: number, H: number, centred: boolean): Span[] {
  if (!kids.length) return [];
  const used = kids.reduce((n, k) => n + k.h, 0) + gap * (kids.length - 1);
  const free = Math.max(0, H - used);
  const growSum = kids.reduce((n, k) => n + k.grow, 0);
  const pushed = growSum ? -1 : kids.findIndex((k) => k.pushed);
  let y = !growSum && pushed < 0 && centred ? free / 2 : 0;
  const out: Span[] = [];
  kids.forEach((k, i) => {
    if (i === pushed) y += free;
    const kh = k.h + (growSum ? (free * k.grow) / growSum : 0);
    out.push(...shift(k.ink(kh), y));
    y += kh + gap;
  });
  return out;
}

/** A card laid out taller than this many times its own height is stretched (Measurer.hollow). */
const STRETCHED = 1.5;

/** How much of [0, H] the spans cover, in px (overlaps once). */
function covered(spans: readonly Span[], H: number): number {
  let at = 0;
  let n = 0;
  for (const [a, z] of [...spans].sort((x, w) => x[0] - w[0])) {
    const from = Math.max(a, at, 0);
    const to = Math.min(z, H);
    if (to > from) n += to - from;
    at = Math.max(at, z);
  }
  return n;
}

/** The tallest stretch of [0, H] that no span covers. */
function largestGap(spans: readonly Span[], H: number): number {
  let at = 0;
  let best = 0;
  for (const [a, z] of [...spans].sort((x, w) => x[0] - w[0])) {
    if (z <= a) continue;
    best = Math.max(best, Math.min(a, H) - at);
    at = Math.max(at, z);
  }
  return Math.max(best, H - at);
}

/** "repeat(3,minmax(0,1fr))", "2fr 1fr", "60% 40%" → tracks. */
function expandTracks(v: string): { fr?: number; size?: string }[] {
  let s = v.trim();
  if (!s) return [];
  s = s.replace(/repeat\(\s*(\d+)\s*,\s*((?:[^()]|\([^()]*\))+)\)/g, (_, n: string, t: string) =>
    Array.from({ length: Math.min(12, Number(n)) }, () => t.trim()).join(" ")
  );
  const tokens = s.match(/minmax\([^()]*\)|fit-content\([^()]*\)|\S+/g) ?? [];
  return tokens.map((t) => {
    const mm = /^minmax\(\s*[^,]+,\s*([^)]+)\)$/.exec(t);
    const track = (mm ? mm[1]! : t).trim();
    const fr = /^(\d*\.?\d+)fr$/.exec(track);
    if (fr) return { fr: Number(fr[1]) };
    if (track === "auto" || track.startsWith("fit-content")) return { fr: 1 };
    return { size: track };
  });
}
