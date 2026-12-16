/**
 * The faces one page draws in (lighter frames): of the @font-face rules a deck's stylesheet embeds (frame.ts kitFaces),
 * the ones a page's text can be set in, so each page's frame embeds those and no others (shared slideCss). Every frame
 * on screen (the editor's strip, the chat card's pages, the big slide) embeds its own copy of the faces, as its CSP
 * allows fonts from data: URIs only: a page with no italic, or no light title, need not carry them.
 *
 * Worked out with fit.ts's cascade (its rules, selectors and declarations): the stylesheet's rules, the browser's own
 * (b and strong bolder, em and i italic, headings and th bold), an SVG chart's presentation attributes, then the
 * element's inline style, inherited down. Every element counts (a line's strut is set in its block's face, a list's
 * marker in its item's), not only those with text. Then each face the page asks for is matched to an embedded rule as
 * the browser matches (CSS Fonts 4 §5.2: the style first, then the nearest weight in the browser's order), so the
 * page keeps exactly the face the browser picks for each glyph from the whole set.
 *
 * It never leaves out a face the page may use: where this cascade can't tell (a selector it can't match exactly, a
 * var() with more than one value), it keeps every value the rule might give; where it can't read something at all (an
 * at-rule block, !important, a `font` it can't parse, a <style> in the page) the page keeps every face (null).
 */
import { createHash } from "node:crypto";
import { parseDocument } from "htmlparser2";
import { Element, type ChildNode } from "domhandler";
import { fontFaceRules, type FaceRule, type SimpleSlide } from "@simplesurface/shared";
import {
  matchesCompound,
  matchesIn,
  parseCompound,
  parseCss,
  parseDecls,
  type Compound,
  type Decls,
  type Rule,
} from "./fit.js";
import { cssKey, Lru } from "./frame.js";

type FontState = {
  families: ReadonlySet<string>;
  weights: ReadonlySet<number>;
  styles: ReadonlySet<string>;
};

/** The browser's own rules that set a face (its UA stylesheet), under every rule of the page's own. */
const UA_FONT_CSS =
  "b,strong{font-weight:bolder}em,i,cite,var,dfn,address{font-style:italic}" +
  "h1,h2,h3,h4,h5,h6,th{font-weight:bold}code,kbd,pre,samp,tt{font-family:monospace}";

const FONT_PROPS = ["font-family", "font-weight", "font-style", "font"];
const setsFace = (d: Decls) => FONT_PROPS.some((p) => p in d);

/** Something this cascade can't read: the page keeps every face. */
class Unread extends Error {}

const bolder = (w: number) => (w < 350 ? 400 : w < 550 ? 700 : w < 900 ? 900 : w);
const lighter = (w: number) => (w < 100 ? w : w < 550 ? 100 : w < 750 ? 400 : 700);

type FaceRuleOf = {
  /** The chain when fit.ts's cascade matches the selector exactly, else null (a loose rule). */
  chain: Rule["chain"] | null;
  /** A loose rule's subject with what can't be tested left out; null: it may match any element. */
  loose: Compound | null;
  decls: Decls;
  spec: number;
  order: number;
};

/** A selector list split at its top-level commas (`:is(a, b)` stays whole). */
function selectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let at = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      out.push(list.slice(at, i));
      at = i + 1;
    }
  }
  out.push(list.slice(at));
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * A selector this cascade can't match exactly (a pseudo-class or -element, an attribute, `~`, an id), as its subject's
 * compound with every condition it can't test left out: it matches at least every element the real selector does.
 */
function looseSubject(sel: string): Compound | null {
  let s = sel;
  for (let i = 0; i < 4; i++) s = s.replace(/::?[a-z-]+\((?:[^()]|\([^()]*\))*\)/gi, " ");
  s = s
    .replace(/::?[a-z-]+/gi, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/#[\w-]+/g, "");
  const parts = s.replace(/[>+~]/g, " ").trim().split(/\s+/).filter(Boolean);
  const last = parts[parts.length - 1];
  return last ? parseCompound(last) : null;
}

function rulesFrom(css: string): FaceRuleOf[] {
  const out: FaceRuleOf[] = [];
  css.split("}").forEach((block, order) => {
    const at = block.indexOf("{");
    if (at < 0) return;
    const decls = parseDecls(block.slice(at + 1));
    if (!setsFace(decls)) return;
    for (const sel of selectors(block.slice(0, at))) {
      // :root is the html element, as a class is in specificity.
      const exact = sel === ":root" ? null : (parseCss(`${sel}{x:y}`)[0] ?? null);
      if (sel === ":root")
        out.push({
          chain: [{ sel: { tag: "html", classes: [], where: false }, comb: "" }],
          loose: null,
          decls,
          spec: 100,
          order,
        });
      else if (exact && exact.chain.length)
        out.push({ chain: exact.chain, loose: null, decls, spec: exact.spec, order });
      else out.push({ chain: null, loose: looseSubject(sel), decls, spec: 0, order });
    }
  });
  return out.sort((a, z) => a.spec - z.spec || a.order - z.order);
}

/** Every value each custom property is given anywhere in the stylesheet (any selector) or the page's inline styles. */
function varsIn(css: string, into = new Map<string, Set<string>>()) {
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) {
    const set = into.get(m[1]!) ?? new Set<string>();
    set.add(m[2]!.trim());
    into.set(m[1]!, set);
  }
  return into;
}

type Sheet = {
  ua: FaceRuleOf[];
  rules: FaceRuleOf[];
  vars: Map<string, Set<string>>;
  faces: FaceRule[];
};
const sheets = new Lru<Sheet | null>(32);

/** A stylesheet's rules that set a face, and the faces it embeds; null when it holds what this cascade won't read. */
function sheetOf(css: string): Sheet | null {
  const key = cssKey(css);
  const hit = sheets.get(key);
  if (hit !== undefined) return hit;
  const faces = fontFaceRules(css);
  const rules = css.replace(/@font-face\{[^}]*\}/g, "");
  const out =
    /@(media|supports|layer|import|container|scope|font-feature-values)\b|!important/i.test(
      rules
    ) || faces.some((f) => f.key === null)
      ? null
      : { ua: rulesFrom(UA_FONT_CSS), rules: rulesFrom(rules), vars: varsIn(rules), faces };
  sheets.set(key, out);
  return out;
}

/** A value with each var() replaced by every value it may stand for (its fallback too); none left unread. */
function expand(v: string, vars: Map<string, Set<string>>, depth = 0): string[] {
  const m = /var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\([^()]*\))*))?\)/.exec(v);
  if (!m) return [v];
  if (depth > 6) throw new Unread("var depth");
  const options = [...(vars.get(m[1]!) ?? []), ...(m[2] !== undefined ? [m[2].trim()] : [])];
  // An unset property with no fallback: invalid at computed-value time, so the property is unset (inherits).
  if (!options.length) return ["unset"];
  const out = options.flatMap((o) => expand(v.replace(m[0], o), vars, depth + 1));
  if (out.length > 32) throw new Unread("var fan-out");
  return out;
}

const familiesIn = (list: string) =>
  list
    .split(",")
    .map((f) =>
      f
        .trim()
        .replace(/^["']|["']$/g, "")
        .toLowerCase()
    )
    .filter(Boolean);

/** A `font` shorthand as its three longhands (the ones it leaves out reset to normal). */
function shorthand(v: string): Decls {
  const t = v.trim().toLowerCase();
  if (/^(inherit|initial|unset|revert)$/.test(t))
    return { "font-family": t, "font-weight": t, "font-style": t };
  const m =
    /^((?:\S+\s+)*?)(\d*\.?\d+(?:px|em|rem|%|pt|vw|vh)|xx-small|x-small|small|medium|large|x-large|xx-large|larger|smaller)(?:\s*\/\s*\S+)?\s+(.+)$/.exec(
      v.trim()
    );
  if (!m) throw new Unread(`font: ${v}`);
  const out: Decls = { "font-family": m[3]!, "font-weight": "normal", "font-style": "normal" };
  for (const tok of m[1]!.trim().split(/\s+/).filter(Boolean)) {
    if (/^(italic|oblique)$/.test(tok)) out["font-style"] = tok;
    else if (/^(bold|bolder|lighter|\d{3})$/.test(tok)) out["font-weight"] = tok;
    else if (
      !/^(normal|small-caps|ultra-condensed|extra-condensed|condensed|semi-condensed|semi-expanded|expanded|extra-expanded|ultra-expanded)$/.test(
        tok
      )
    )
      throw new Unread(`font: ${v}`);
  }
  return out;
}

/** What a rule's (or a style's) declarations make of the face, given the parent's; only the properties they set. */
function declared(d: Decls, parent: FontState, vars: Map<string, Set<string>>): Partial<FontState> {
  // A `font` shorthand gives all three; with a longhand beside it in the same block, both are kept (either may win).
  const fonts = d.font !== undefined ? expand(d.font, vars).map(shorthand) : [];
  const values = (p: string) => [
    ...(d[p] !== undefined ? expand(d[p]!, vars) : []),
    ...fonts.map((f) => f[p]!),
  ];
  const sets = (p: string) => d[p] !== undefined || fonts.length > 0;
  const inherits = (t: string) => t === "inherit" || t === "unset" || t === "revert";
  const out: { families?: Set<string>; weights?: Set<number>; styles?: Set<string> } = {};
  if (sets("font-family")) {
    const s = new Set<string>();
    for (const v of values("font-family")) {
      const t = v.trim().toLowerCase();
      if (inherits(t)) parent.families.forEach((f) => s.add(f));
      else if (t !== "initial") familiesIn(v).forEach((f) => s.add(f));
    }
    out.families = s;
  }
  if (sets("font-weight")) {
    const s = new Set<number>();
    for (const v of values("font-weight")) {
      const t = v.trim().toLowerCase();
      if (inherits(t)) parent.weights.forEach((w) => s.add(w));
      else if (t === "initial" || t === "normal") s.add(400);
      else if (t === "bold") s.add(700);
      else if (t === "bolder") parent.weights.forEach((w) => s.add(bolder(w)));
      else if (t === "lighter") parent.weights.forEach((w) => s.add(lighter(w)));
      else if (/^\d*\.?\d+$/.test(t)) s.add(Number(t));
      else throw new Unread(`font-weight: ${v}`);
    }
    out.weights = s;
  }
  if (sets("font-style")) {
    const s = new Set<string>();
    for (const v of values("font-style")) {
      const t = v.trim().toLowerCase();
      if (inherits(t)) parent.styles.forEach((x) => s.add(x));
      else if (t === "initial" || t === "normal") s.add("normal");
      else if (t === "italic") s.add("italic");
      else if (t.startsWith("oblique")) s.add("oblique");
      else throw new Unread(`font-style: ${v}`);
    }
    out.styles = s;
  }
  return out;
}

const union = <T>(a: ReadonlySet<T>, b: ReadonlySet<T> | undefined) =>
  b ? new Set([...a, ...b]) : a;

/** The SVG presentation attributes that set a face, as declarations. */
function presentation(el: Element): Decls {
  const out: Decls = {};
  for (const p of ["font-family", "font-weight", "font-style"])
    if (el.attribs[p] !== undefined) out[p] = el.attribs[p]!;
  return out;
}

const upOf = (el: Element): Element | null => (el.parent instanceof Element ? el.parent : null);

/** The face an element may draw in: the browser's rules, an SVG's attributes, the page's rules, its style; then loose ones. */
function stateOf(el: Element, parent: FontState, sheet: Sheet, svg: boolean): FontState {
  if (el.name === "font" || el.name === "style" || el.name === "link") throw new Unread(el.name);
  let s: FontState = parent;
  const apply = (d: Decls) => {
    const got = declared(d, parent, sheet.vars);
    s = {
      families: got.families ?? s.families,
      weights: got.weights ?? s.weights,
      styles: got.styles ?? s.styles,
    };
  };
  for (const r of sheet.ua) if (matchesIn(el, r.chain!, upOf)) apply(r.decls);
  if (svg) apply(presentation(el));
  for (const r of sheet.rules) if (r.chain && matchesIn(el, r.chain, upOf)) apply(r.decls);
  if (el.attribs.style) apply(parseDecls(el.attribs.style));
  // A rule this cascade can't match exactly: what it would set is kept beside what the element has.
  for (const r of sheet.rules) {
    if (r.chain || (r.loose && !matchesCompound(el, r.loose))) continue;
    const got = declared(r.decls, parent, sheet.vars);
    s = {
      families: union(s.families, got.families),
      weights: union(s.weights, got.weights),
      styles: union(s.styles, got.styles),
    };
  }
  return s;
}

const STYLE_ORDER: Record<string, string[]> = {
  italic: ["italic", "oblique", "normal"],
  oblique: ["oblique", "italic", "normal"],
  normal: ["normal", "oblique", "italic"],
};

/** The embedded rule the browser picks for this weight and style from a family's rules (CSS Fonts 4 §5.2). */
export function matchFace(
  rules: readonly FaceRule[],
  weight: number,
  style: string
): FaceRule | null {
  for (const st of STYLE_ORDER[style] ?? STYLE_ORDER.normal!) {
    const group = rules.filter((r) => r.style === st);
    if (!group.length) continue;
    const at = (w: number) => group.find((r) => r.weight === w);
    const ws = [...new Set(group.map((r) => r.weight!))];
    const exact = at(weight);
    if (exact) return exact;
    const below = ws.filter((w) => w < weight).sort((a, z) => z - a);
    const above = ws.filter((w) => w > weight).sort((a, z) => a - z);
    let order: number[];
    if (weight >= 400 && weight <= 500)
      order = [...above.filter((w) => w <= 500), ...below, ...above.filter((w) => w > 500)];
    else if (weight < 400) order = [...below, ...above];
    else order = [...above, ...below];
    return at(order[0]!) ?? null;
  }
  return null;
}

/**
 * The keys (shared faceKey) of the embedded faces a page's HTML draws in, under the deck's stylesheet; null when the
 * page must keep every face (something here could not be read).
 */
export function pageFaces(css: string, html: string): string[] | null {
  const key = createHash("sha256").update(cssKey(css)).update("\u0000").update(html).digest("hex");
  const hit = pages.get(key);
  if (hit !== undefined) return hit;
  const out = facesOfPage(css, html);
  pages.set(key, out);
  return out;
}
const pages = new Lru<string[] | null>(512);

/** A page with the faces it draws in (`faces`), or as it is when it must keep every face. */
export function withFaces<S extends SimpleSlide>(css: string, slide: S): S {
  const { faces: _was, ...rest } = slide;
  const faces = pageFaces(css, slide.html);
  return (faces ? { ...rest, faces } : rest) as S;
}

function facesOfPage(css: string, html: string): string[] | null {
  const sheet = sheetOf(css);
  if (!sheet) return null;
  if (/<style|<link/i.test(html)) return null;
  const vars = new Map([...sheet.vars].map(([k, v]) => [k, new Set(v)]));
  for (const m of html.matchAll(/style="([^"]*)"/g)) varsIn(m[1]!.replace(/&quot;/g, '"'), vars);
  const page = { ...sheet, vars };
  const doc = parseDocument(html);
  const root = new Element("html", {}, []);
  const body = new Element("body", {}, []);
  body.parent = root;
  root.children = [body];
  const states: FontState[] = [];
  const visit = (el: Element, parent: FontState, svg: boolean) => {
    const inSvg = svg || el.name === "svg";
    const st = stateOf(el, parent, page, inSvg);
    states.push(st);
    for (const c of el.children) if (c instanceof Element) visit(c, st, inSvg);
  };
  try {
    // The initial face is the browser's default family (none embedded), normal, 400.
    const initial: FontState = {
      families: new Set(),
      weights: new Set([400]),
      styles: new Set(["normal"]),
    };
    const rootState = stateOf(root, initial, page, false);
    states.push(rootState);
    const top = doc.children.filter((c): c is Element => c instanceof Element);
    // The page's nodes are the body's children (simpleSlideDoc).
    body.children = doc.children as ChildNode[];
    for (const c of doc.children) c.parent = body;
    const bodyState = stateOf(body, rootState, page, false);
    states.push(bodyState);
    for (const el of top) visit(el, bodyState, false);
  } catch (err) {
    if (err instanceof Unread) return null;
    throw err;
  }
  const byFamily = new Map<string, FaceRule[]>();
  for (const f of sheet.faces) {
    const k = f.family.toLowerCase();
    byFamily.set(k, [...(byFamily.get(k) ?? []), f]);
  }
  const used = new Set<string>();
  for (const st of states)
    for (const fam of st.families) {
      const rules = byFamily.get(fam);
      if (!rules) continue;
      for (const w of st.weights)
        for (const style of st.styles) {
          const hit = matchFace(rules, w, style);
          if (hit?.key) used.add(hit.key);
        }
    }
  return sheet.faces.flatMap((f) => (f.key && used.has(f.key) ? [f.key] : []));
}
