/**
 * Editing on the slide: where a drawn page puts each run of words, each figure and each chart, so the app can lay
 * click targets and an editor over the slide's picture while the slide itself stays fully sandboxed.
 *
 * Two halves:
 *   - `dumpPage` reads the drawn page (the same simpleSlideDoc, the same stylesheet, the same 1280x720 viewport as
 *     /render) into a plain tree: every node under the title (`h1.ss-title`) and the body (`main.ss-body`; on the
 *     cover, its sentence `.ss-sub`), each text
 *     node with the boxes of its lines (a DOM Range's client rects), each element with its box, its `data-fig` /
 *     `data-chart` marks and the font its words are drawn in. It only reads: it adds, removes and changes nothing, and
 *     it is never a script in the page. Playwright sends it to the browser over its own protocol and runs it from
 *     outside, in a context whose JavaScript is off (render.ts), so the page has no script that could see it.
 *   - `boxesOf` reads that tree in Node with the shared slideRuns (the reader the editor and the API use), so every
 *     run's boxes carry the same place (`k`) and the same words the server accepts.
 */
import {
  slideRuns,
  type SlideBoxes,
  type SlideRect,
  type SlideRunBox,
  type SlideRunFont,
  type SlideRunMark,
  type SlideRunsReader,
} from "@simplesurface/shared";

/** The font an element draws its own words in, as the browser computed it; `scale` is a smaller-drawn body's. */
export type DumpStyle = {
  size: number;
  lh: number;
  align: string;
  color: string;
  bg: string | null;
  family: string;
  weight: number;
  italic: boolean;
  ls: number;
  tt: string;
  scale: number;
};

export type DumpNode =
  | { t: string; r: SlideRect[] }
  | {
      e: 1;
      /** Its tag name, lower case (slideRuns reads inline emphasis through); absent from an older dump. */
      tag?: string;
      cls: string;
      fig: string | null;
      chart: string | null;
      box: SlideRect;
      /** Its line boxes (client rects): a figure that wraps takes two. */
      r: SlideRect[];
      s: DumpStyle;
      k: DumpNode[];
    }
  | { o: 1 };

export type PageDump = { title: DumpNode | null; body: DumpNode | null };

/**
 * Runs inside the browser, from outside the page (Playwright's evaluate, with the page's JavaScript off). Written with
 * no closure over this module and no helper a compiler could add, since only its source is sent. Reads only.
 */
function dumpPage(): PageDump {
  const round = (v: number) => Math.round(v * 100) / 100;
  const rect = (r: { left: number; top: number; width: number; height: number }) => ({
    x: round(r.left),
    y: round(r.top),
    w: round(r.width),
    h: round(r.height),
  });
  const px = (v: string, fallback: number) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const clear = (c: string) => c === "transparent" || /rgba\([^)]*,\s*0\)$/.test(c);
  const ser = (n: Node): DumpNode => {
    if (n.nodeType === 3) {
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = Array.from(range.getClientRects())
        .filter((x) => x.width > 0 && x.height > 0)
        .map(rect);
      range.detach();
      return { t: n.nodeValue ?? "", r };
    }
    if (n.nodeType !== 1) return { o: 1 };
    const el = n as HTMLElement;
    const cs = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    let bg: string | null = null;
    for (let a: Element | null = el; a && !bg; a = a.parentElement) {
      const c = getComputedStyle(a).backgroundColor;
      if (c && !clear(c)) bg = c;
    }
    const size = px(cs.fontSize, 16);
    return {
      e: 1,
      tag: el.localName.toLowerCase(),
      cls: el.getAttribute("class") ?? "",
      fig: el.getAttribute("data-fig"),
      chart: el.getAttribute("data-chart"),
      box: rect(b),
      r: Array.from(el.getClientRects())
        .filter((x) => x.width > 0 && x.height > 0)
        .map(rect),
      s: {
        size,
        lh: px(cs.lineHeight, size * 1.2),
        align: cs.textAlign,
        color: cs.color,
        bg,
        family: cs.fontFamily,
        weight: px(cs.fontWeight, 400),
        italic: cs.fontStyle === "italic" || cs.fontStyle.startsWith("oblique"),
        ls: px(cs.letterSpacing, 0),
        tt: cs.textTransform,
        // A body drawn smaller is scaled as a whole (frame.ts .ss-fit); its computed sizes are before the scale.
        scale: el.offsetWidth > 0 ? round(b.width / el.offsetWidth) : 1,
      },
      k: Array.from(el.childNodes).map(ser),
    };
  };
  const title = document.querySelector("h1.ss-title");
  // On the cover, its one sentence stands where a page's body is (the words the editor types there).
  const body =
    document.querySelector("main.ss-body") ?? document.querySelector(".ss-cover .ss-sub");
  return { title: title ? ser(title) : null, body: body ? ser(body) : null };
}

/**
 * What the renderer sends to the browser: dumpPage's source, called at once. A compiler that keeps function names
 * (esbuild's keepNames, as tsx and some test runners use) wraps them in a `__name` helper the browser doesn't have, so
 * the source runs with a local `__name` that hands each function back unchanged. Nothing is defined in the page.
 */
export const DUMP_PAGE = `((__name) => (${dumpPage.toString()})())((f) => f)`;

type El = Extract<DumpNode, { e: 1 }>;
const isEl = (n: DumpNode): n is El => "e" in n;

const reader: SlideRunsReader<DumpNode> = {
  kids: (n) => (isEl(n) ? n.k : []),
  text: (n) => ("t" in n ? n.t : null),
  attr: (n, name) =>
    isEl(n) ? (name === "data-fig" ? n.fig : name === "data-chart" ? n.chart : null) : null,
  cls: (n) => (isEl(n) ? n.cls : ""),
  tag: (n) => (isEl(n) ? (n.tag ?? null) : null),
};

const round = (v: number) => Math.round(v * 100) / 100;

/** The smallest box around all of `rs` (none: an empty box at 0, 0). */
function union(rs: readonly SlideRect[]): SlideRect {
  if (!rs.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  const r = Math.max(...rs.map((q) => q.x + q.w));
  const b = Math.max(...rs.map((q) => q.y + q.h));
  return { x: round(x), y: round(y), w: round(r - x), h: round(b - y) };
}

/**
 * Boxes on the same line joined into one: two boxes share a line when each one's middle falls inside the other's
 * height. Lines in reading order, top to bottom.
 */
export function mergeLines(rs: readonly SlideRect[]): SlideRect[] {
  const groups: SlideRect[][] = [];
  for (const r of [...rs]
    .filter((q) => q.w > 0 && q.h > 0)
    .sort((a, b) => a.y - b.y || a.x - b.x)) {
    const mid = r.y + r.h / 2;
    const g = groups.find((gr) => {
      const u = union(gr);
      return mid >= u.y && mid <= u.y + u.h && u.y + u.h / 2 >= r.y && u.y + u.h / 2 <= r.y + r.h;
    });
    if (g) g.push(r);
    else groups.push([r]);
  }
  return groups.map(union).sort((a, b) => a.y - b.y || a.x - b.x);
}

const ALIGN: Record<string, SlideRunFont["align"]> = {
  left: "left",
  start: "left",
  right: "right",
  end: "right",
  center: "center",
  justify: "justify",
};
const TRANSFORM = new Set(["uppercase", "lowercase", "capitalize"]);

function fontOf(s: DumpStyle): SlideRunFont {
  const k = s.scale > 0 && s.scale <= 1 ? s.scale : 1;
  return {
    size: round(s.size * k),
    lineHeight: round(s.lh * k),
    align: ALIGN[s.align] ?? "left",
    color: s.color,
    bg: s.bg,
    family: s.family,
    weight: s.weight,
    italic: s.italic,
    letterSpacing: round(s.ls * k),
    transform: (TRANSFORM.has(s.tt) ? s.tt : "none") as SlideRunFont["transform"],
  };
}

/** Every text node's element, from a dump's tree. */
function parentsOf(dump: PageDump): Map<DumpNode, El> {
  const out = new Map<DumpNode, El>();
  const walk = (n: DumpNode | null) => {
    if (!n || !isEl(n)) return;
    for (const c of n.k) {
      out.set(c, n);
      walk(c);
    }
  };
  walk(dump.title);
  walk(dump.body);
  return out;
}

/**
 * A run's stretches' marks: each text node drawn in another weight, style or colour than the run's own element (inline
 * emphasis read through), as ranges of its stretch's characters; touching ranges drawn alike are one.
 */
function marksOf(
  run: { segs: string[]; nodes: { node: DumpNode; seg?: number; cut?: number }[] },
  parent: El | null,
  parents: Map<DumpNode, El>
): SlideRunMark[][] {
  const marks: SlideRunMark[][] = run.segs.map(() => []);
  const at = run.segs.map(() => 0);
  for (const p of run.nodes) {
    if (p.seg === undefined || !("t" in p.node)) continue;
    const from = at[p.seg]!;
    const to = from + p.node.t.length - (p.cut ?? 0);
    at[p.seg] = to;
    const el = parents.get(p.node);
    if (!el || !parent || el === parent || from === to) continue;
    const s = el.s;
    if (s.weight === parent.s.weight && s.italic === parent.s.italic && s.color === parent.s.color)
      continue;
    const list = marks[p.seg]!;
    const last = list[list.length - 1];
    if (
      last &&
      last.to === from &&
      last.weight === s.weight &&
      last.italic === s.italic &&
      last.color === s.color
    )
      last.to = to;
    else list.push({ from, to, weight: s.weight, italic: s.italic, color: s.color });
  }
  return marks;
}

/** The page's runs, figures and charts with their boxes, read with the shared slideRuns from a dump of the page. */
export function boxesOf(dump: PageDump): SlideBoxes {
  const parents = parentsOf(dump);
  const inTitle = slideRuns([dump.title], reader).length;
  const runs: SlideRunBox[] = [];
  const figs: SlideBoxes["figs"] = [];
  for (const run of slideRuns([dump.title, dump.body], reader)) {
    const segRects: SlideRect[][] = run.segs.map(() => []);
    const figRects: SlideRect[][] = run.figs.map(() => []);
    for (const p of run.nodes) {
      if ("seg" in p) {
        if ("t" in p.node) segRects[p.seg]!.push(...p.node.r);
      } else if (isEl(p.node))
        figRects[p.fig]!.push(...(p.node.r.length ? p.node.r : [p.node.box]));
    }
    const figLines = figRects.map(mergeLines);
    figLines.forEach((lines, i) =>
      figs.push({ k: run.k, i, text: run.figs[i]!, box: union(lines), lines })
    );
    const lines = mergeLines([...segRects.flat(), ...figLines.flat()]);
    const parent = isEl(run.parent) ? run.parent : null;
    const marks = marksOf(
      {
        segs: run.segs,
        nodes: run.nodes.map((n) =>
          "seg" in n ? { node: n.node, seg: n.seg, cut: n.cut } : { node: n.node }
        ),
      },
      parent,
      parents
    );
    runs.push({
      k: run.k,
      title: run.k < inTitle,
      segs: run.segs,
      figs: run.figs,
      box: union(lines),
      lines,
      segLines: segRects.map(mergeLines),
      font: parent
        ? fontOf(parent.s)
        : fontOf({
            size: 16,
            lh: 19.2,
            align: "left",
            color: "rgb(0, 0, 0)",
            bg: null,
            family: "sans-serif",
            weight: 400,
            italic: false,
            ls: 0,
            tt: "none",
            scale: 1,
          }),
      ...(marks.some((m) => m.length) ? { marks } : {}),
    });
  }
  const charts: SlideBoxes["charts"] = [];
  const findCharts = (n: DumpNode | null) => {
    if (!n || !isEl(n)) return;
    if (n.chart !== null) charts.push({ box: n.box });
    else n.k.forEach(findCharts);
  };
  findCharts(dump.title);
  findCharts(dump.body);
  return { runs, figs, charts };
}
