/**
 * The deck's PowerPoint download, placed where the browser draws (POST /layout): a drawn page read into its parts. Every
 * painted box (fill, gradient, borders), every block of words with its runs in the faces, sizes and colours the browser
 * computed and the lines it broke them into, every table cell by cell, every chart's slot, the label row, the foot and
 * the cover included. The shapes in the .pptx are then placed from these boxes, not from an estimate.
 *
 * As measure.ts: `layoutPage` runs in the browser from outside the page (Playwright's evaluate, the page's JavaScript
 * off), reads only, and changes nothing; `layoutOf` tidies its answer in Node (each block's lines joined per line).
 */
import type { LayoutItem, DrawnPage, SlideRect } from "@simplesurface/shared";
import { mergeLines } from "./measure.js";

/** What the browser hands back: a DrawnPage with each block's line boxes not yet joined per line. */
export type RawLayout = DrawnPage;

/**
 * Runs inside the browser, from outside the page. Written with no closure over this module and no helper a compiler
 * could add, since only its source is sent. Reads only: it adds, removes and changes nothing in the page.
 */
function layoutPage(icons: boolean): RawLayout {
  const R = (v: number) => Math.round(v * 100) / 100;
  const rect = (r: { left: number; top: number; width: number; height: number }) => ({
    x: R(r.left),
    y: R(r.top),
    w: R(r.width),
    h: R(r.height),
  });
  const px = (v: string | null | undefined) => {
    const n = parseFloat(v ?? "");
    return Number.isFinite(n) ? n : 0;
  };
  const clear = (c: string | null | undefined) =>
    !c || c === "transparent" || /rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(c);
  const first = (stack: string) =>
    (stack.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "") || "sans-serif";
  const ALIGN: Record<string, "left" | "center" | "right" | "justify"> = {
    left: "left",
    start: "left",
    right: "right",
    end: "right",
    center: "center",
    justify: "justify",
  };
  const TT = new Set(["uppercase", "lowercase", "capitalize"]);

  /** The scale an element is drawn at: every transform above it (a body drawn smaller, .ss-fit). */
  const scaleCache = new Map<Element, number>();
  const scaleOf = (el: Element | null): number => {
    if (!el) return 1;
    const known = scaleCache.get(el);
    if (known !== undefined) return known;
    const t = getComputedStyle(el).transform;
    const m = t && t !== "none" ? /matrix\(\s*([-\d.e]+)/.exec(t) : null;
    const k = (m ? parseFloat(m[1]!) || 1 : 1) * scaleOf(el.parentElement);
    scaleCache.set(el, k);
    return k;
  };

  const gradientOf = (img: string) => {
    if (!img || !img.startsWith("linear-gradient")) return null;
    const a = /(-?[\d.]+)deg/.exec(img);
    const stops = img.match(/rgba?\([^)]*\)/g) ?? [];
    return stops.length ? { angle: a ? parseFloat(a[1]!) : 180, stops } : null;
  };

  const edge = (cs: CSSStyleDeclaration, side: "Top" | "Right" | "Bottom" | "Left", k: number) => {
    const w = px(cs.getPropertyValue(`border-${side.toLowerCase()}-width`));
    const style = cs.getPropertyValue(`border-${side.toLowerCase()}-style`);
    const color = cs.getPropertyValue(`border-${side.toLowerCase()}-color`);
    return w > 0 && style !== "none" && style !== "hidden" && !clear(color)
      ? { w: R(w * k), color }
      : null;
  };
  const edgesOf = (cs: CSSStyleDeclaration, k: number) => ({
    t: edge(cs, "Top", k),
    r: edge(cs, "Right", k),
    b: edge(cs, "Bottom", k),
    l: edge(cs, "Left", k),
  });

  const fontOf = (el: Element) => {
    const cs = getComputedStyle(el);
    const k = scaleOf(el);
    const va = cs.verticalAlign;
    let underline = false;
    for (let a: Element | null = el; a && !underline; a = a.parentElement) {
      const d = getComputedStyle(a).display;
      if (getComputedStyle(a).textDecorationLine.includes("underline")) underline = true;
      if (d !== "inline") break;
    }
    return {
      family: first(cs.fontFamily),
      size: R(px(cs.fontSize) * k),
      weight: px(cs.fontWeight) || 400,
      italic: cs.fontStyle !== "normal",
      color: cs.color,
      letterSpacing: R((cs.letterSpacing === "normal" ? 0 : px(cs.letterSpacing)) * k),
      transform: (TT.has(cs.textTransform) ? cs.textTransform : "none") as
        | "none"
        | "uppercase"
        | "lowercase"
        | "capitalize",
      underline,
      shift: (va === "super" ? "super" : va === "sub" ? "sub" : "none") as "none" | "super" | "sub",
    };
  };

  /** Whether an element's box is shown at all. */
  const shown = (el: Element) => {
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && cs.visibility !== "collapse";
  };
  /** Flows with the words around it: inline, and inline-block (a chip, a unit), whose words are words of the line. */
  const flows = (n: Node) => {
    if (n.nodeType === 3) return true;
    if (n.nodeType !== 1) return false;
    const el = n as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "svg" || tag === "img" || tag === "table" || el.hasAttribute("data-chart"))
      return false;
    const d = getComputedStyle(el).display;
    return d === "inline" || d === "inline-block" || tag === "br";
  };

  /**
   * The part of a text node the page shows: all of it, unless a box above it hides its overflow and it runs past that
   * box (an ellipsis, a source line cut at its lines). Then each character whose middle is inside the box.
   */
  const visibleText = (t: Text): { text: string; cut: boolean; ellipsis: boolean } => {
    const raw = t.nodeValue ?? "";
    let clip: { l: number; t: number; r: number; b: number } | null = null;
    let ellipsis = false;
    // An absolutely placed box is clipped only from its containing block up (its nearest positioned ancestor): the
    // static boxes between hide nothing of it, as the browser draws it (W2-A: a panel's hero stands outside a body
    // that hides its overflow). `escaped`: the containing block the walk is climbing to; null for a fixed box.
    let escaped: Element | null | undefined;
    for (let a = t.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const between = escaped !== undefined && a !== escaped;
      if (a === escaped) escaped = undefined;
      if (between) continue;
      if (cs.position === "absolute") escaped = (a as HTMLElement).offsetParent;
      else if (cs.position === "fixed") escaped = null;
      if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      if (a.scrollWidth <= a.clientWidth + 1 && a.scrollHeight <= a.clientHeight + 1) continue;
      const b = a.getBoundingClientRect();
      const c = { l: b.left, t: b.top, r: b.right, b: b.bottom };
      clip = clip
        ? {
            l: Math.max(clip.l, c.l),
            t: Math.max(clip.t, c.t),
            r: Math.min(clip.r, c.r),
            b: Math.min(clip.b, c.b),
          }
        : c;
      if (cs.textOverflow === "ellipsis") ellipsis = true;
    }
    if (!clip) return { text: raw, cut: false, ellipsis: false };
    let out = "";
    let cut = false;
    const range = document.createRange();
    for (let i = 0; i < raw.length; i++) {
      range.setStart(t, i);
      range.setEnd(t, i + 1);
      const r = range.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) {
        out += raw[i];
        continue;
      }
      const mx = r.left + r.width / 2;
      const my = r.top + r.height / 2;
      if (mx >= clip.l && mx <= clip.r && my >= clip.t && my <= clip.b) out += raw[i];
      else cut = true;
    }
    range.detach();
    return { text: out, cut, ellipsis: cut && ellipsis };
  };

  /**
   * The drawn shape an element is (W2-C), from its own `--ss-shape` (the house's shape markup and any kit rule set it:
   * "ball-3", "chevron", "grid-12"); null when it sets none, or only inherits its parent's (the words in a chevron).
   */
  const shapeOf = (el: Element) => {
    const v = getComputedStyle(el).getPropertyValue("--ss-shape").trim();
    if (!v) return null;
    const p = el.parentElement;
    if (p && getComputedStyle(p).getPropertyValue("--ss-shape").trim() === v) return null;
    const m = /^(ball|chevron|pentagon|circle|grid)(?:-(\d{1,2}))?$/.exec(v);
    if (!m) return null;
    const form = m[1] as "ball" | "chevron" | "pentagon" | "circle" | "grid";
    // A ball's quarters (0 to 4), a grid's columns (1 to 12); no count for the others.
    const n = m[2] ? Number(m[2]) : 0;
    return {
      form,
      n: form === "ball" ? Math.min(4, n) : form === "grid" ? Math.min(12, Math.max(1, n)) : 0,
    };
  };

  type Run = { text: string; font: ReturnType<typeof fontOf>; br?: boolean };
  /**
   * The runs of a stretch of flowing nodes, in the fonts they are drawn in; spaces as the browser collapses them. `skip`:
   * elements whose words are left out; `recolor`: elements whose words take another colour.
   */
  const runsOf = (
    nodes: Node[],
    markLines = false,
    skip?: ReadonlySet<Element>,
    recolor?: { els: ReadonlySet<Element>; color: string }
  ) => {
    const runs: Run[] = [];
    let br = false;
    /** The colour the words being read are set in instead of their own, inside an element of `recolor`. */
    let over: string | null = null;
    let clipped = false;
    /**
     * The middle and size of the last word read, when the block keeps the browser's line breaks (a balanced title): a
     * word lower by half a line starts a new one. Read at the middle and the larger size, so a superscript, its glyphs
     * smaller and raised, stays on its line.
     */
    let last: { mid: number; size: number } | null = null;
    const spacer = (el: Element, w: number, hard = false) => {
      // A gap the page draws as a margin or padding ("02  Capacity outlook"): spaces of the element's own size. `hard`:
      // no-break spaces, which the block's ends keep (an icon's room at the start of its line), counted at the width the
      // element's own face gives one (a mono kicker's is twice a text face's, and its letter spacing adds to each).
      if (w < 2) return;
      const f = fontOf(el);
      let unit = f.size * 0.28;
      if (hard) {
        const ctx = document.createElement("canvas").getContext("2d");
        if (ctx) {
          const cs = getComputedStyle(el);
          ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${f.size}px ${cs.fontFamily}`;
          unit = ctx.measureText("\u00a0").width + f.letterSpacing;
        }
      }
      const n = Math.max(1, Math.round(w / Math.max(1, unit)));
      runs.push({ text: (hard ? "\u00a0" : " ").repeat(n), font: f });
    };
    const walk = (n: Node) => {
      if (n.nodeType === 3) {
        const parent = (n as Text).parentElement;
        if (!parent || !shown(parent)) return;
        const ws = getComputedStyle(parent).whiteSpace;
        const vis = visibleText(n as Text);
        if (vis.cut) clipped = true;
        let text = ws.startsWith("pre") ? vis.text : vis.text.replace(/[\t\n\r ]+/g, " ");
        if (vis.ellipsis) text = `${text.replace(/\s+$/, "")}…`;
        if (!text) return;
        const font = over ? { ...fontOf(parent), color: over } : fontOf(parent);
        if (markLines && !vis.cut) {
          // Each word's first letter: a word lower than the last starts a new line, as the browser broke it.
          const raw = (n as Text).nodeValue ?? "";
          const range = document.createRange();
          let piece = "";
          let from = 0;
          for (const m of raw.matchAll(/\S+/g)) {
            range.setStart(n, m.index!);
            range.setEnd(n, m.index! + 1);
            const r = range.getBoundingClientRect();
            const mid = r.top + r.height / 2;
            // A letter drawn with no box (a zero-width mark) says nothing about its line.
            const drawn = r.height > 0;
            const next =
              drawn && last !== null && mid > last.mid + Math.max(font.size, last.size) * 0.5;
            if (drawn) last = { mid, size: font.size };
            const seg = raw.slice(from, m.index! + m[0].length);
            from = m.index! + m[0].length;
            if (next) {
              if (piece)
                runs.push({
                  text: piece.replace(/[\t\n\r ]+/g, " "),
                  font,
                  ...(br ? { br: true } : {}),
                });
              br = true;
              piece = seg.replace(/^[\t\n\r ]+/, "");
            } else piece += seg;
          }
          range.detach();
          piece += raw.slice(from);
          if (piece)
            runs.push({
              text: piece.replace(/[\t\n\r ]+/g, " "),
              font,
              ...(br ? { br: true } : {}),
            });
          br = false;
          return;
        }
        runs.push({ text, font, ...(br ? { br: true } : {}) });
        br = false;
        return;
      }
      if (n.nodeType !== 1) return;
      const el = n as Element;
      const tag = el.tagName.toLowerCase();
      if (tag === "br") {
        br = true;
        return;
      }
      if (
        tag === "script" ||
        tag === "style" ||
        tag === "svg" ||
        tag === "img" ||
        !shown(el) ||
        skip?.has(el)
      )
        return;
      // An icon on the line (W2-B): the room it takes, as spaces, so the words after it start past it; the icon itself is
      // an item of its own (below).
      if (icons && el.classList.contains("ss-icon")) {
        const b = el.getBoundingClientRect();
        const ics = getComputedStyle(el);
        spacer(
          el.parentElement ?? el,
          b.width + (px(ics.marginLeft) + px(ics.marginRight)) * scaleOf(el),
          true
        );
        return;
      }
      const cs = getComputedStyle(el);
      const k = scaleOf(el);
      const inlineBlock = cs.display === "inline-block";
      // A shape in the words (a harvey ball) is drawn as a shape of its own: the words keep its room, in spaces that
      // no trim takes (it often leads its block).
      if (inlineBlock && shapeOf(el)) {
        const f = fontOf(el);
        const w = el.getBoundingClientRect().width + (px(cs.marginLeft) + px(cs.marginRight)) * k;
        runs.push({
          text: "\u00a0".repeat(Math.max(1, Math.round(w / Math.max(1, f.size * 0.28)))),
          font: f,
        });
        return;
      }
      spacer(
        el,
        (px(cs.marginLeft) + (inlineBlock ? px(cs.paddingLeft) + px(cs.borderLeftWidth) : 0)) * k
      );
      const was = over;
      if (recolor?.els.has(el)) over = recolor.color;
      el.childNodes.forEach(walk);
      over = was;
      spacer(
        el,
        (px(cs.marginRight) + (inlineBlock ? px(cs.paddingRight) + px(cs.borderRightWidth) : 0)) * k
      );
    };
    nodes.forEach(walk);
    // Collapse spaces across runs, as the browser does, and trim the block's ends.
    for (let i = 1; i < runs.length; i++)
      if (/ $/.test(runs[i - 1]!.text) && /^ /.test(runs[i]!.text) && !runs[i]!.br)
        runs[i]!.text = runs[i]!.text.replace(/^ +/, "");
    if (runs.length) {
      runs[0]!.text = runs[0]!.text.replace(/^ +/, "");
      runs[runs.length - 1]!.text = runs[runs.length - 1]!.text.replace(/ +$/, "");
    }
    return { runs: runs.filter((r) => r.text || r.br), clipped };
  };

  const linesOf = (nodes: Node[]) => {
    const out: { x: number; y: number; w: number; h: number }[] = [];
    if (!nodes.length) return out;
    const range = document.createRange();
    range.setStartBefore(nodes[0]!);
    range.setEndAfter(nodes[nodes.length - 1]!);
    for (const r of Array.from(range.getClientRects()))
      if (r.width > 0 && r.height > 0) out.push(rect(r));
    range.detach();
    return out;
  };

  const roleOf = (el: Element): "title" | "label" | "marker" | "source" | "page" | null => {
    if (el.closest("h1.ss-title")) return "title";
    if (el.closest(".ss-lab")) return "label";
    if (el.closest(".ss-marker")) return "marker";
    if (el.closest(".ss-source")) return "source";
    if (el.closest(".ss-page")) return "page";
    return null;
  };

  const items: LayoutItem[] = [];

  /** The content box: the border box less its borders and padding (scaled). */
  const contentBox = (el: Element) => {
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const k = scaleOf(el);
    const l = (px(cs.borderLeftWidth) + px(cs.paddingLeft)) * k;
    const r = (px(cs.borderRightWidth) + px(cs.paddingRight)) * k;
    const t = (px(cs.borderTopWidth) + px(cs.paddingTop)) * k;
    const bt = (px(cs.borderBottomWidth) + px(cs.paddingBottom)) * k;
    return {
      x: R(b.left + l),
      y: R(b.top + t),
      w: R(Math.max(0, b.width - l - r)),
      h: R(Math.max(0, b.height - t - bt)),
    };
  };

  const textItem = (el: Element, nodes: Node[], whole: boolean) => {
    const cs = getComputedStyle(el);
    const tw = `${cs.getPropertyValue("text-wrap")} ${cs.getPropertyValue("text-wrap-style")}`;
    const balanced = tw.includes("balance");
    const { runs, clipped } = runsOf(nodes, balanced);
    if (!runs.some((r) => r.text.trim())) return;
    const k = scaleOf(el);
    const lines = linesOf(nodes);
    const size = px(cs.fontSize);
    let box = whole ? contentBox(el) : null;
    if (!box) {
      const x = Math.min(...lines.map((r) => r.x));
      const y = Math.min(...lines.map((r) => r.y));
      box = {
        x: R(x),
        y: R(y),
        w: R(Math.max(...lines.map((r) => r.x + r.w)) - x),
        h: R(Math.max(...lines.map((r) => r.y + r.h)) - y),
      };
    }
    items.push({
      k: "text",
      box,
      lines,
      align: ALIGN[cs.textAlign] ?? "left",
      lineHeight: R((cs.lineHeight === "normal" ? size * 1.2 : px(cs.lineHeight)) * k),
      nowrap: cs.whiteSpace === "nowrap" || cs.whiteSpace === "pre",
      balanced,
      clipped,
      runs,
      role: roleOf(el),
      cls: el.getAttribute("class") ?? "",
    });
  };

  /** A list item's marker or a counter the page draws before it (::before "01"), as a block of its own. */
  const leadOf = (el: Element) => {
    const pcs = getComputedStyle(el, "::before");
    const content = pcs.content;
    const li = el.tagName.toLowerCase() === "li";
    const index = li
      ? Array.from(el.parentElement?.children ?? [])
          .filter((c) => c.tagName === "LI")
          .indexOf(el) + Number(el.parentElement?.getAttribute("start") ?? "1")
      : 1;
    const b = el.getBoundingClientRect();
    const k = scaleOf(el);
    let text = "";
    if (content && content !== "none" && content !== "normal") {
      const quoted = /^"(.*)"$/.exec(content);
      if (quoted) text = quoted[1]!;
      else if (/counter\(/.test(content))
        text = /decimal-leading-zero/.test(content)
          ? String(index).padStart(2, "0")
          : String(index);
      if (!text) return;
      const left = pcs.position === "absolute" ? px(pcs.left) * k : 0;
      const top = pcs.position === "absolute" ? px(pcs.top) * k : 0;
      const size = px(pcs.fontSize) * k;
      const lh = pcs.lineHeight === "normal" ? size * 1.2 : px(pcs.lineHeight) * k;
      const f = {
        family: first(pcs.fontFamily),
        size: R(size),
        weight: px(pcs.fontWeight) || 400,
        italic: pcs.fontStyle !== "normal",
        color: pcs.color,
        letterSpacing: R((pcs.letterSpacing === "normal" ? 0 : px(pcs.letterSpacing)) * k),
        transform: "none" as const,
        underline: false,
        shift: "none" as const,
      };
      const w = Math.max(size * text.length * 0.8, px(getComputedStyle(el).paddingLeft) * k);
      items.push({
        k: "text",
        box: { x: R(b.left + left), y: R(b.top + top), w: R(w), h: R(lh) },
        lines: [],
        align: "left",
        lineHeight: R(lh),
        nowrap: true,
        balanced: false,
        clipped: false,
        runs: [{ text, font: f }],
        role: "lead",
        cls: "",
      });
      return;
    }
    const cs = getComputedStyle(el);
    if (
      cs.display !== "list-item" ||
      cs.listStyleType === "none" ||
      cs.listStylePosition !== "outside"
    )
      return;
    const marker =
      cs.listStyleType === "decimal"
        ? `${index}.`
        : cs.listStyleType === "decimal-leading-zero"
          ? `${String(index).padStart(2, "0")}.`
          : cs.listStyleType === "circle"
            ? "◦"
            : cs.listStyleType === "square"
              ? "▪"
              : "•";
    const f = fontOf(el);
    const lh = (cs.lineHeight === "normal" ? px(cs.fontSize) * 1.2 : px(cs.lineHeight)) * k;
    const cb = contentBox(el);
    const w = f.size * (marker.length * 0.6 + 0.6);
    items.push({
      k: "text",
      box: { x: R(cb.x - w - f.size * 0.3), y: R(cb.y), w: R(w), h: R(lh) },
      lines: [],
      align: "right",
      lineHeight: R(lh),
      nowrap: true,
      balanced: false,
      clipped: false,
      runs: [{ text: marker, font: f }],
      role: "lead",
      cls: "",
    });
  };

  /** A drawn shape where the browser put it: a ball's ring and filled part, a step's or a disc's fill, a grid's lines. */
  const shapeItem = (el: Element, s: NonNullable<ReturnType<typeof shapeOf>>) => {
    const cs = getComputedStyle(el);
    const k = scaleOf(el);
    const b = el.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) return;
    const bg = clear(cs.backgroundColor) ? null : cs.backgroundColor;
    const ring = edge(cs, "Top", k);
    const line =
      s.form === "grid"
        ? { w: R(Math.max(0.5, px(cs.getPropertyValue("--ss-line")) || 1) * k), color: cs.color }
        : s.form === "ball" || s.form === "circle"
          ? ring
          : null;
    const fill = s.form === "ball" ? (ring?.color ?? cs.color) : s.form === "grid" ? null : bg;
    if (!fill && !line) return;
    items.push({
      k: "shape",
      form: s.form,
      box: rect(b),
      fill,
      line,
      n:
        s.form === "ball"
          ? Math.min(4, s.n)
          : s.form === "grid"
            ? Math.max(1, s.n)
            : s.form === "circle"
              ? 0
              : R(px(cs.getPropertyValue("--ss-point")) * k),
      cls: el.getAttribute("class") ?? "",
    });
  };

  /** The elements a box item was read for (an icon's container is read once). */
  const boxed = new Set<Element>();
  const boxItem = (el: Element) => {
    boxed.add(el);
    const shape = shapeOf(el);
    if (shape) {
      shapeItem(el, shape);
      return;
    }
    const cs = getComputedStyle(el);
    const k = scaleOf(el);
    const fill = clear(cs.backgroundColor) ? null : cs.backgroundColor;
    const gradient = gradientOf(cs.backgroundImage);
    const edges = edgesOf(cs, k);
    if (!fill && !gradient && !edges.t && !edges.r && !edges.b && !edges.l) return;
    const b = el.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) return;
    items.push({
      k: "box",
      box: rect(b),
      fill,
      gradient,
      edges,
      radius: R(px(cs.borderTopLeftRadius) * k),
      cls: el.getAttribute("class") ?? "",
    });
  };

  /** An inline-block that paints its own ground (a chip such as ss-chip ss-good: white words on the accent). */
  const paintsOwnGround = (el: Element) => {
    const cs = getComputedStyle(el);
    return (
      cs.display === "inline-block" &&
      (!clear(cs.backgroundColor) || !!gradientOf(cs.backgroundImage))
    );
  };

  const tableItem = (table: HTMLTableElement) => {
    const rows: Extract<LayoutItem, { k: "table" }>["rows"] = [];
    const xs = new Set<number>();
    // A cell's chips that paint their own ground: a table cell holds one fill and words, so in the cell a chip's colour
    // sat on the row's tint alone (27 Nov walk: "Fastest rise", white on pale green, unreadable). In a cell of chips
    // alone, each is drawn over the table (its box, then its words) and its words leave the cell's. In a cell with other
    // words, PowerPoint lays the cell's words out by the cell's alignment, so a chip drawn where the browser put it could
    // sit on them: its words stay the cell's, in the cell's own colour.
    const chips: Element[] = [];
    for (const tr of Array.from(table.rows)) {
      if (!shown(tr)) continue;
      const trBg = getComputedStyle(tr).backgroundColor;
      const cells = Array.from(tr.cells)
        .filter(shown)
        .map((td) => {
          const cs = getComputedStyle(td);
          const k = scaleOf(td);
          const b = td.getBoundingClientRect();
          const own = new Set(
            Array.from(td.querySelectorAll("*")).filter((e) => shown(e) && paintsOwnGround(e))
          );
          const nodes = Array.from(td.childNodes);
          const rest = own.size ? runsOf(nodes, false, own).runs : null;
          const lifted = !!rest && !rest.some((r) => r.text.trim());
          // The outermost of chips set one in another: its words hold the inner one's.
          if (lifted)
            for (const e of own) {
              let inner = false;
              for (let a = e.parentElement; a && a !== td; a = a.parentElement)
                if (own.has(a)) inner = true;
              if (!inner) chips.push(e);
            }
          xs.add(Math.round(b.left * 2) / 2);
          xs.add(Math.round(b.right * 2) / 2);
          const size = px(cs.fontSize);
          const va = cs.verticalAlign;
          return {
            box: rect(b),
            colspan: td.colSpan || 1,
            rowspan: td.rowSpan || 1,
            runs: lifted
              ? rest!
              : runsOf(
                  nodes,
                  false,
                  undefined,
                  own.size ? { els: own, color: cs.color } : undefined
                ).runs,
            align: ALIGN[cs.textAlign] ?? "left",
            valign: (va === "middle" ? "middle" : va === "bottom" ? "bottom" : "top") as
              | "top"
              | "middle"
              | "bottom",
            pad: [
              R(px(cs.paddingTop) * k),
              R(px(cs.paddingRight) * k),
              R(px(cs.paddingBottom) * k),
              R(px(cs.paddingLeft) * k),
            ] as [number, number, number, number],
            lineHeight: R((cs.lineHeight === "normal" ? size * 1.2 : px(cs.lineHeight)) * k),
            fill: !clear(cs.backgroundColor) ? cs.backgroundColor : !clear(trBg) ? trBg : null,
            edges: edgesOf(cs, k),
            head: td.tagName === "TH",
          };
        });
      if (cells.length) rows.push({ box: rect(tr.getBoundingClientRect()), cells });
    }
    const edges = [...xs].sort((a, b) => a - b);
    const cols: { x: number; w: number }[] = [];
    for (let i = 0; i + 1 < edges.length; i++)
      if (edges[i + 1]! - edges[i]! >= 1)
        cols.push({ x: edges[i]!, w: R(edges[i + 1]! - edges[i]!) });
    items.push({ k: "table", box: rect(table.getBoundingClientRect()), cols, rows });
    for (const chip of chips) {
      boxItem(chip);
      textItem(chip, Array.from(chip.childNodes), true);
    }
    // A cell's drawn shapes (a harvey ball beside its words): a cell holds words only, so each is drawn over the table.
    for (const e of Array.from(table.querySelectorAll("td *, th *")))
      if (shown(e) && !chips.includes(e) && shapeOf(e)) boxItem(e);
  };

  const visit = (el: Element) => {
    if (!shown(el)) return;
    const tag = el.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "img" || tag === "svg") return;
    const chart = el.getAttribute("data-chart");
    if (chart !== null) {
      items.push({ k: "chart", id: chart, box: rect(el.getBoundingClientRect()) });
      return;
    }
    if (el !== section) boxItem(el);
    if (tag === "table") {
      tableItem(el as HTMLTableElement);
      return;
    }
    leadOf(el);
    const kids = Array.from(el.childNodes);
    const whole = kids.length > 0 && kids.every(flows);
    // Inline-blocks inside the words paint their own box (a chip): drawn behind the words. A drawn shape (W2-C) is
    // drawn wherever it sits in the words, inside an inline element too, and with no words beside it.
    const paintFlow = (nodes: Node[], words: boolean) => {
      for (const n of nodes) {
        if (n.nodeType !== 1) continue;
        const e = n as Element;
        if (getComputedStyle(e).display === "inline-block" && (words || shapeOf(e))) boxItem(e);
        for (const x of Array.from(e.querySelectorAll("*")))
          if (getComputedStyle(x).display === "inline-block" && shapeOf(x)) boxItem(x);
      }
    };
    if (whole) {
      paintFlow(kids, true);
      textItem(el, kids, true);
      return;
    }
    let group: Node[] = [];
    const flush = () => {
      const words = group.some((n) => (n.textContent ?? "").trim());
      paintFlow(group, words);
      if (words) textItem(el, group, false);
      group = [];
    };
    for (const n of kids) {
      if (flows(n)) {
        group.push(n);
        continue;
      }
      flush();
      if (n.nodeType === 1) visit(n as Element);
    }
    flush();
  };

  const section = document.querySelector(".ss-slide");
  const root = section ?? document.body;
  const rcs = getComputedStyle(root);
  visit(root);
  // Icons (W2-B), when the caller asks for them: each one's container (a Style's fill or border, once) and its SVG's box,
  // name, colour and line width, over the page's other parts.
  if (icons)
    for (const el of Array.from(root.querySelectorAll(".ss-icon"))) {
      const svg = el.querySelector("svg");
      const name = Array.from(el.classList)
        .map((c) => /^ss-icon-([a-z0-9-]+)$/.exec(c)?.[1])
        .find((n) => n && n !== "svg");
      if (!svg || !name || !shown(el)) continue;
      const b = svg.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0) continue;
      if (!boxed.has(el)) boxItem(el);
      const scs = getComputedStyle(svg);
      items.push({
        k: "icon",
        name,
        box: rect(b),
        color: scs.stroke.startsWith("rgb") ? scs.stroke : scs.color,
        stroke: R(px(scs.strokeWidth) || 2),
      });
    }
  return {
    ground: clear(rcs.backgroundColor) ? "rgb(255, 255, 255)" : rcs.backgroundColor,
    groundGradient: gradientOf(rcs.backgroundImage),
    cover: !!section?.classList.contains("ss-cover"),
    dark: !!section?.classList.contains("ss-ground-dark"),
    items,
  };
}

/** What the renderer sends to the browser (as DUMP_PAGE): layoutPage's source, called at once. */
export const LAYOUT_PAGE = `((__name) => (${layoutPage.toString()})(false))((f) => f)`;
/** The same, with the page's icons reported (W2-B: the request asked for them). */
export const LAYOUT_PAGE_ICONS = `((__name) => (${layoutPage.toString()})(true))((f) => f)`;

/** The browser's answer tidied: each block's line boxes joined per line, in reading order. */
export function layoutOf(raw: RawLayout): DrawnPage {
  return {
    ...raw,
    items: raw.items.map((it) =>
      it.k === "text" ? { ...it, lines: mergeLines(it.lines as SlideRect[]) } : it
    ),
  };
}
