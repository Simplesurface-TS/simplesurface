/**
 * simpleslides editing, phase 1: a slide's words as the hand editor shows them.
 *
 * Fallback (b) of PLAN.md 5.1, for every browser: the slide is never loosened. It stays a fully sandboxed picture
 * (`sandbox=""`), and the analyst types in the app, beside it. In WebKit a script-free sandboxed frame never runs the
 * app's listeners (phase 1's run of SECURITY-FRAME.md's test), so typing inside the slide could neither be heard nor
 * kept to plain text there.
 *
 * The words are read from the slide's own HTML (the server's sanitised page) with the browser's DOMParser: an inert
 * document that runs no script and loads nothing, and that never enters the app's page. Only its text and the
 * `data-fig` / `data-chart` marks are read, through the same reader the API checks against (shared slideRuns).
 */

import { SLIDE_RUN_INLINE_TAGS, slideRuns } from "@simplesurface/shared";

/**
 * An element's words as a reader reads them: without its figures' source numbers (`sup.ss-cite`), so a figure drawn as
 * "USD 207²/kWh" reads "USD 207/kWh", never "USD 2072/kWh". Read from a copy; the page is left as it is.
 */
export function textWithoutMarks(el: Element): string {
  if (!el.querySelector("sup.ss-cite")) return el.textContent ?? "";
  const copy = el.cloneNode(true) as Element;
  for (const mark of copy.querySelectorAll("sup.ss-cite")) mark.remove();
  return copy.textContent ?? "";
}

/** A stretch's words from `from` to `to` set inside inline emphasis on the page (`tag`: its innermost emphasis). */
type TagMark = { from: number; to: number; tag: string };

/**
 * One run of words: its place, its stretches of words, the figures between them (locked), whether it is the title, and
 * each stretch's words set in bold or emphasis on the page (`tags[i]` for `segs[i]`).
 */
type WordRun = { k: number; segs: string[]; figs: string[]; title: boolean; tags: TagMark[][] };

/**
 * A slide's runs: the title's first, then the body's (on the cover, its one sentence); empty when the page has none (a
 * page not parsed).
 */
export function wordRuns(html: string): WordRun[] {
  if (typeof DOMParser === "undefined" || !html) return [];
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}`, "text/html");
  const title = doc.querySelector("h1.ss-title");
  const body = doc.querySelector("main.ss-body") ?? doc.querySelector(".ss-cover .ss-sub");
  const reader = {
    kids: (n: Node) => [...n.childNodes],
    text: (n: Node) => (n.nodeType === 3 ? (n.nodeValue ?? "") : null),
    attr: (n: Node, name: string) => (n.nodeType === 1 ? (n as Element).getAttribute(name) : null),
    cls: (n: Node) => (n.nodeType === 1 ? ((n as Element).getAttribute("class") ?? "") : ""),
    tag: (n: Node) => (n.nodeType === 1 ? (n as Element).localName.toLowerCase() : null),
  };
  const inTitle = slideRuns<Node>([title], reader).length;
  return slideRuns<Node>([title, body], reader).map((r) => ({
    k: r.k,
    segs: r.segs,
    figs: r.figs,
    title: r.k < inTitle,
    tags: tagsOf(r, reader),
  }));
}

/**
 * Each run's figures as refs (3.5.14): `figureRefs(html)[k][i]` is the `data-fig` ref of run `k`'s figure `i`, in the
 * same runs and places the server measures (shared slideRuns), so a measured figure box finds the figure it is.
 */
export function figureRefs(html: string): string[][] {
  if (typeof DOMParser === "undefined" || !html) return [];
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}`, "text/html");
  const title = doc.querySelector("h1.ss-title");
  const body = doc.querySelector("main.ss-body") ?? doc.querySelector(".ss-cover .ss-sub");
  return slideRuns<Node>([title, body], {
    kids: (n: Node) => [...n.childNodes],
    text: (n: Node) => (n.nodeType === 3 ? (n.nodeValue ?? "") : null),
    attr: (n: Node, name: string) => (n.nodeType === 1 ? (n as Element).getAttribute(name) : null),
    cls: (n: Node) => (n.nodeType === 1 ? ((n as Element).getAttribute("class") ?? "") : ""),
    tag: (n: Node) => (n.nodeType === 1 ? (n as Element).localName.toLowerCase() : null),
  }).map((r) =>
    r.figs.map((_, i) => {
      for (const p of r.nodes)
        if ("fig" in p && p.fig === i) {
          const ref = (p.node as Element).getAttribute?.("data-fig");
          if (ref) return ref;
        }
      return "";
    })
  );
}

/**
 * Each figure of a slide's runs as code drew it (3.5.13, a figure picked to swap): run `k`'s figure `i`, its ref as the
 * page's `data-fig` names it, and its place among that ref's figures on the slide (`nth`, in the runs' reading order:
 * the title's, then the body's, as the API counts the written form's tokens). Empty when the page has none.
 */
export function figurePlaces(html: string): { k: number; i: number; ref: string; nth: number }[] {
  if (typeof DOMParser === "undefined" || !html) return [];
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}`, "text/html");
  const title = doc.querySelector("h1.ss-title");
  const body = doc.querySelector("main.ss-body") ?? doc.querySelector(".ss-cover .ss-sub");
  const attr = (n: Node, name: string) =>
    n.nodeType === 1 ? (n as Element).getAttribute(name) : null;
  const runs = slideRuns<Node>([title, body], {
    kids: (n: Node) => [...n.childNodes],
    text: (n: Node) => (n.nodeType === 3 ? (n.nodeValue ?? "") : null),
    attr,
    cls: (n: Node) => (n.nodeType === 1 ? ((n as Element).getAttribute("class") ?? "") : ""),
    tag: (n: Node) => (n.nodeType === 1 ? (n as Element).localName.toLowerCase() : null),
  });
  const seen = new Map<string, number>();
  const out: { k: number; i: number; ref: string; nth: number }[] = [];
  for (const r of runs)
    for (const p of r.nodes) {
      if (!("fig" in p)) continue;
      const ref = attr(p.node, "data-fig");
      if (ref === null) continue;
      const nth = seen.get(ref) ?? 0;
      seen.set(ref, nth + 1);
      out.push({ k: r.k, i: p.fig, ref, nth });
    }
  return out;
}

/** Each stretch's words inside inline emphasis (`<b>`, `<em>`…) below the run's own element, as character ranges. */
function tagsOf(
  run: {
    segs: string[];
    parent: Node;
    nodes: ({ node: Node; seg: number; cut?: number } | { node: Node; fig: number })[];
  },
  reader: { tag: (n: Node) => string | null }
): TagMark[][] {
  const out: TagMark[][] = run.segs.map(() => []);
  const at = run.segs.map(() => 0);
  for (const p of run.nodes) {
    if (!("seg" in p) || p.node.nodeType !== 3) continue;
    const from = at[p.seg]!;
    const to = from + (p.node.nodeValue ?? "").length - (p.cut ?? 0);
    at[p.seg] = to;
    let tag: string | null = null;
    for (let a = p.node.parentNode; a && a !== run.parent && !tag; a = a.parentNode) {
      const t = reader.tag(a);
      if (t && SLIDE_RUN_INLINE_TAGS.has(t)) tag = t;
    }
    if (!tag || from === to) continue;
    const list = out[p.seg]!;
    const last = list[list.length - 1];
    if (last && last.to === from && last.tag === tag) last.to = to;
    else list.push({ from, to, tag });
  }
  return out;
}

/** The charts a slide draws (locked: a chart is Moe's to change). */
export function chartCount(html: string): number {
  if (typeof DOMParser === "undefined" || !html) return 0;
  return new DOMParser()
    .parseFromString(`<!doctype html><body>${html}`, "text/html")
    .querySelectorAll("[data-chart]").length;
}

/**
 * Where a selection typed over should end so the space after its word stays (staging walk, 26 Nov: a double-click on
 * Windows takes the word with the space after it, and the word typed over it ran into the next one). Only spaces at
 * the selection's end are left; a selection of spaces alone is typed over as it is.
 */
export function typedOverEnd(value: string, start: number, end: number): number {
  if (end <= start) return end;
  const picked = value.slice(start, end);
  const trail = /\s+$/.exec(picked)?.[0].length ?? 0;
  return trail && trail < picked.length ? end - trail : end;
}
