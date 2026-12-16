/**
 * simpleslides editing, phase 1: words typed by hand, put back into a slide's written form (PLAN.md 2.3, 5.2).
 *
 * The browser never sends HTML. It reads the drawn page's words as runs (shared slideRuns): the title's runs, then the
 * body's, in reading order, never inside a chart, inline emphasis (`<b>`, `<em>`…) read through so a line with a bold
 * clause is one run. In a drawn page a figure is code's span, locked and never typeable, so the browser sends each run
 * as the words between its figures, as drawn (`was`) and as typed now (`now`). Code reads the written form the same
 * way (writtenRuns: the same slideRuns over the written tree, where a figure is a token inside the words), and one
 * run's words may sit in several text nodes. The drawn page's runs are the written form's in order, less those code
 * took out when it drew the page, so run `k` of the drawn page is not always run `k` of the written form.
 *
 * Code maps each run back onto its piece of the written form and keeps every token where it was:
 *   - a run is placed by the drawn page the editor typed on (the slide's stored html at the version it sent): the
 *     drawn run at its place must read as the words it was typed over, and it goes to the piece that drawn run was
 *     drawn from (drawnPlaces), or is refused. Only a slide whose stored page reads no runs falls back to matching by
 *     words: its own place, else the one piece whose words match, else refused (putRuns);
 *   - a stretch of words is replaced whole when it reads as written; otherwise only the typed change is carried over,
 *     found in the written words by the words around it (a drawn page shows the unit code writes after a figure, which
 *     the written form may not hold). A change that cannot be placed exactly is refused, never guessed;
 *   - no `<` or `>` (words only); the figures' tokens are never in what the browser sends, so none can be typed over;
 *   - a run with no figure is never typed empty: it would leave the page for good (removing a line is Moe's);
 *   - the run's new words go back into its own text nodes (spread): every element (a `<b>`, an `<em>`) stays where
 *     it is, the words that still read as written stay in their node, a change goes into the node whose words it
 *     replaces, and a token never leaves its node: only the words between tokens are ever spread.
 *
 * A figure typed by hand ("grew 40%") is kept (founder, 17 Nov) and listed on the slide as typed (SimpleSlide.typed):
 * the guard lets it stand on that slide, the editor marks it "typed by hand, no source", a client never sees the mark.
 * The page is then drawn again by code through the same guard (deck.ts rebuildDeck), which the route runs.
 */
import { DomUtils, parseDocument } from "htmlparser2";
import render from "dom-serializer";
import { Document, Element, Text, type ChildNode } from "domhandler";
import { strayFigures } from "@simplesurface/shared/design";
import { slideRuns, type SimpleDeck, type SimpleSlidesWordsPiece } from "@simplesurface/shared";
import { codeWordsLength, SENTENCE, type Envelope } from "./assemble.js";
import { wordsOf } from "./edit.js";

/** Why typed words were refused (copy:slides.CHANGE_LINES keys). */
type HandRefusal =
  | "not_found"
  | "cover"
  | "sources_slide"
  | "words_tags"
  | "words_unmatched"
  | "words_empty";

/** The most runs one save may carry, and the longest stretch of words. */
const MAX_PIECES = 200;
const MAX_WORDS = 4_000;

const TOKENS = /\{[^{}]*\}/g;
/** A piece of the written form split at its tokens: the words between them, and the tokens. */
const splitPiece = (s: string) => ({
  words: s.split(TOKENS),
  tokens: s.match(TOKENS) ?? [],
});

/** Words compared as a reader sees them: spaces run together, ends trimmed. */
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** The runs a request's body carries, or null when they are not runs (wrong shapes, too many, too long). */
export function piecesOf(v: unknown): SimpleSlidesWordsPiece[] | null {
  if (!Array.isArray(v) || !v.length || v.length > MAX_PIECES) return null;
  const strs = (a: unknown): a is string[] =>
    Array.isArray(a) &&
    a.length > 0 &&
    a.length <= 60 &&
    a.every((x) => typeof x === "string" && x.length <= MAX_WORDS);
  const out: SimpleSlidesWordsPiece[] = [];
  for (const p of v) {
    const o = p && typeof p === "object" ? (p as Record<string, unknown>) : null;
    if (!o || !Number.isInteger(o.k) || (o.k as number) < 0) return null;
    if (!strs(o.was) || !strs(o.now) || o.was.length !== o.now.length) return null;
    out.push({ k: o.k as number, was: o.was, now: o.now });
  }
  return out;
}

/**
 * The words as written with one typed change carried over: `drawn` is the stretch as the page showed it, `typed` as it
 * reads now. When the written stretch reads as drawn, the typed words replace it whole (its spaces at the ends kept).
 * Otherwise the change (what differs between drawn and typed) is placed in the written words by the drawn words around
 * it, and only where they occur once. Null when it cannot be placed exactly.
 */
export function spliceWords(written: string, drawn: string, typed: string): string | null {
  if (drawn === typed) return written;
  const lead = /^\s*/.exec(written)![0];
  const trail = /\s*$/.exec(written)![0];
  if (norm(written) === norm(drawn)) {
    const t = norm(typed);
    // A space typed at an end is the analyst's (staging walk, 26 Nov: a word typed over, then a space for the next
    // word, lost its space on the pause's save): kept when the drawn words had none there.
    const space = (re: RegExp, own: string) =>
      own || (re.test(typed) && !re.test(drawn) ? " " : "");
    return t ? `${space(/^\s/, lead)}${t}${space(/\s$/, trail)}` : lead || trail ? " " : "";
  }
  // What changed: the drawn words less what they share with the typed ones at each end.
  let p = 0;
  while (p < drawn.length && p < typed.length && drawn[p] === typed[p]) p++;
  let s = 0;
  while (
    s < drawn.length - p &&
    s < typed.length - p &&
    drawn[drawn.length - 1 - s] === typed[typed.length - 1 - s]
  )
    s++;
  const cut = drawn.slice(p, drawn.length - s);
  const put = typed.slice(p, typed.length - s);
  // The drawn words are code's unit after a figure and then the written ones (" GW" + " rose"): a change after the
  // unit goes into the written words at the same place; a change to the unit is code's to make, never typed.
  if (drawn.endsWith(written)) {
    const unit = drawn.length - written.length;
    if (p < unit) return null;
    return `${written.slice(0, p - unit)}${put}${written.slice(p - unit + cut.length)}`;
  }
  // The written words, spaces run together, with where each of their characters came from.
  const at: number[] = [];
  let flat = "";
  for (let i = 0; i < written.length; i++) {
    const ws = /\s/.test(written[i]!);
    if (ws && flat.endsWith(" ")) continue;
    flat += ws ? " " : written[i];
    at.push(i);
  }
  const once = (needle: string): number => {
    if (!needle) return -1;
    const first = flat.indexOf(needle);
    return first >= 0 && flat.indexOf(needle, first + 1) < 0 ? first : -1;
  };
  const sq = (x: string) => x.replace(/\s+/g, " ");
  // The most context first: the change with the drawn words on both sides, then on one side, shorter each time.
  for (let n = 40; n >= 0; n--) {
    for (const [l, r] of [
      [Math.min(p, n), Math.min(s, n)],
      [Math.min(p, n), 0],
      [0, Math.min(s, n)],
    ] as const) {
      const left = sq(drawn.slice(p - l, p));
      const mid = sq(cut);
      const right = sq(drawn.slice(drawn.length - s, drawn.length - s + r));
      const i = once(left + mid + right);
      if (i < 0) continue;
      const from = i + left.length;
      const to = from + mid.length;
      const a = from < at.length ? at[from]! : written.length;
      const z = to < at.length ? at[to]! : written.length;
      return `${written.slice(0, a)}${put}${written.slice(z)}`;
    }
  }
  return null;
}

/* ── The written form's runs, and words put back into their text nodes ────────────────────────── */

/**
 * One run of the written form: its words as written (tokens inside), and the text nodes they are read from, in order.
 * `cuts[j]` is how many of node `j`'s first characters its words leave out (the space after an icon, shared slideRuns).
 */
export type WrittenRun = { text: string; nodes: Text[]; cuts: number[] };

/**
 * The written form's runs (title's, then body's), read with the shared slideRuns as the browser reads the drawn page:
 * inline emphasis read through, a chart's slot never read. A figure is a token inside the words here, so each run is
 * one stretch of words.
 */
export function writtenRuns(title: Document, body: Document): WrittenRun[] {
  return slideRuns<ChildNode | Document>([title, body], {
    kids: (n) => ("children" in n ? (n.children as ChildNode[]) : []),
    text: (n) => (n instanceof Text ? n.data : null),
    attr: (n, name) => (n instanceof Element ? (n.attribs[name] ?? null) : null),
    cls: (n) => (n instanceof Element ? (n.attribs.class ?? "") : ""),
    tag: (n) => (n instanceof Element ? n.name.toLowerCase() : null),
  }).map((r) => {
    const read = r.nodes.flatMap((x) =>
      "seg" in x && x.node instanceof Text ? [{ node: x.node, cut: x.cut ?? 0 }] : []
    );
    return {
      text: read.map((x) => x.node.data.slice(x.cut)).join(""),
      nodes: read.map((x) => x.node),
      cuts: read.map((x) => x.cut),
    };
  });
}

/** A string as units: each run of spaces one unit (any spaces match any others), every other character one. */
const unitsOf = (s: string) => s.match(/\s+|[\s\S]/gu) ?? [];
const sameUnit = (a: string, b: string) => a === b || (/^\s/.test(a) && /^\s/.test(b));

type Change = { from: number; to: number; put: string };

/** A stretch of words as tokens for the diff: runs of spaces, words (letters and digits), and each other character. */
const tokensOf = (s: string) => s.match(/\s+|[\p{L}\p{N}]+|[\s\S]/gu) ?? [];
/** The most token pairs the word-by-word diff compares; past it, the change is taken as one stretch. */
const DIFF_MAX = 250_000;

/**
 * What changed between two stretches of words, as changes to `was` ([from, to) replaced by `put`), in order and apart:
 * word by word (a longest common run of words), spaces compared as spaces however they are written. Two words changed
 * far apart are two changes, so the words between them (a bold clause's end, the plain words after it) stay where they
 * are. Empty when they read the same.
 */
export function changesOf(was: string, now: string): Change[] {
  const a = unitsOf(was);
  const b = unitsOf(now);
  let p = 0;
  while (p < a.length && p < b.length && sameUnit(a[p]!, b[p]!)) p++;
  let s = 0;
  while (
    s < a.length - p &&
    s < b.length - p &&
    sameUnit(a[a.length - 1 - s]!, b[b.length - 1 - s]!)
  )
    s++;
  if (p === a.length && p === b.length) return [];
  const len = (u: readonly string[]) => u.reduce((n, x) => n + x.length, 0);
  const from = len(a.slice(0, p));
  const to = was.length - len(a.slice(a.length - s));
  const bFrom = len(b.slice(0, p));
  const bTo = now.length - len(b.slice(b.length - s));
  const x = tokensOf(was.slice(from, to));
  const y = tokensOf(now.slice(bFrom, bTo));
  if (!x.length || !y.length || x.length * y.length > DIFF_MAX)
    return [{ from, to, put: now.slice(bFrom, bTo) }];
  // Longest common run of tokens, from the end (lcs[i][j]: of x[i..] and y[j..]).
  const w = y.length + 1;
  const lcs = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      lcs[i * w + j] = sameUnit(x[i]!, y[j]!)
        ? lcs[(i + 1) * w + j + 1]! + 1
        : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
  const out: Change[] = [];
  let i = 0;
  let j = 0;
  let at = from;
  let open: Change | null = null;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && sameUnit(x[i]!, y[j]!)) {
      if (open) out.push(open);
      open = null;
      at += x[i]!.length;
      i++;
      j++;
    } else if (j < y.length && (i >= x.length || lcs[i * w + j + 1]! >= lcs[(i + 1) * w + j]!)) {
      open ??= { from: at, to: at, put: "" };
      open.put += y[j]!;
      j++;
    } else {
      open ??= { from: at, to: at, put: "" };
      at += x[i]!.length;
      open.to = at;
      i++;
    }
  }
  if (open) out.push(open);
  return out;
}

/**
 * The words of `parts` that a change replaces, one part per node, given the words that replace them all (`put`):
 * a part whose words are still there whole, at one place, keeps them; what is left between goes into the part around
 * it. When no part's words can be found again, the change goes into the part that held most of the words it replaces.
 */
function fit(parts: readonly string[], put: string): string[] {
  const n = parts.length;
  if (n === 1) return [put];
  if (!put) return parts.map(() => "");
  const last = parts[n - 1]!;
  if (last.trim() && put.endsWith(last))
    return [...fit(parts.slice(0, -1), put.slice(0, put.length - last.length)), last];
  const first = parts[0]!;
  if (first.trim() && put.startsWith(first))
    return [first, ...fit(parts.slice(1), put.slice(first.length))];
  for (let j = 1; j < n - 1; j++) {
    const w = parts[j]!;
    if (!w.trim()) continue;
    const i = put.indexOf(w);
    if (i < 0 || put.indexOf(w, i + 1) >= 0) continue;
    return [
      ...fit(parts.slice(0, j), put.slice(0, i)),
      w,
      ...fit(parts.slice(j + 1), put.slice(i + w.length)),
    ];
  }
  const most = parts.reduce((m, w, j) => (w.trim().length > parts[m]!.trim().length ? j : m), 0);
  return parts.map((_, j) => (j === most ? put : ""));
}

/**
 * Nodes' words with one change made: the words of `datas` (read one after another) from `from` to `to` replaced by
 * `put`. Nodes outside the change keep their words exactly. Words typed in between two nodes go with the word they
 * continue: into the node before when they carry on its last word, else the node after when they run into its first.
 */
function placeChange(datas: readonly string[], from: number, to: number, put: string): string[] {
  const out = [...datas];
  const starts: number[] = [];
  let at = 0;
  for (const d of datas) {
    starts.push(at);
    at += d.length;
  }
  const end = (i: number) => starts[i]! + datas[i]!.length;
  const hit = datas.flatMap((d, i) => (d.length && starts[i]! < to && end(i) > from ? [i] : []));
  if (!hit.length) {
    // Typed in: inside one node, or between two.
    const inside = datas.findIndex((d, i) => starts[i]! < from && from < end(i));
    let i = inside;
    if (i < 0) {
      let before = -1;
      datas.forEach((d, j) => {
        if (d.length > 0 && end(j) === from) before = j;
      });
      const after = datas.findIndex((d, j) => d.length > 0 && starts[j] === from);
      const word = (c: string | undefined) => !!c && !/\s/.test(c);
      if (before >= 0 && word(datas[before]!.at(-1)) && word(put[0])) i = before;
      else if (after >= 0 && word(datas[after]![0]) && word(put.at(-1))) i = after;
      else i = before >= 0 ? before : after >= 0 ? after : Math.max(0, datas.length - 1);
    }
    if (!datas.length) return out;
    const o = from - starts[i]!;
    out[i] = `${datas[i]!.slice(0, o)}${put}${datas[i]!.slice(o)}`;
    return out;
  }
  const lo = (i: number) => Math.max(from, starts[i]!) - starts[i]!;
  const hi = (i: number) => Math.min(to, end(i)) - starts[i]!;
  const parts = fit(
    hit.map((i) => datas[i]!.slice(lo(i), hi(i))),
    put
  );
  hit.forEach((i, j) => {
    out[i] = `${datas[i]!.slice(0, lo(i))}${parts[j]}${datas[i]!.slice(hi(i))}`;
  });
  return out;
}

/**
 * A run's new words put back into its text nodes: `was` is the run's stretches of words as written (around its
 * tokens), `now` the same stretches as they read now. Each stretch's change is made on its own, from the last to the
 * first (and each change in it from the last), so a token never moves out of its node and nodes outside a change
 * keep their words exactly.
 */
export function spread(
  datas: readonly string[],
  was: readonly string[],
  tokens: readonly string[],
  now: readonly string[]
): string[] {
  let out = [...datas];
  const starts: number[] = [];
  let at = 0;
  was.forEach((w, j) => {
    starts.push(at);
    at += w.length + (tokens[j]?.length ?? 0);
  });
  for (let j = was.length - 1; j >= 0; j--) {
    const cs = changesOf(was[j]!, now[j]!);
    for (let c = cs.length - 1; c >= 0; c--)
      out = placeChange(out, starts[j]! + cs[c]!.from, starts[j]! + cs[c]!.to, cs[c]!.put);
  }
  return out;
}

/** The longest unit code writes after a figure, as drawn (" billion tonnes"). */
const UNIT_MAX = 24;

/** Whether `drawn` is the written words with whole sentences taken out, in order (the guard drops a failing one). */
function lessSentences(written: string, drawn: string): boolean {
  const all = written.split(SENTENCE).map((x) => norm(x).toLowerCase());
  const kept = drawn.split(SENTENCE).map((x) => norm(x).toLowerCase());
  if (!kept[0] || kept.length >= all.length) return false;
  let at = 0;
  for (const k of kept) {
    while (at < all.length && all[at] !== k) at++;
    if (at++ >= all.length) return false;
  }
  return true;
}

const WORDLIKE = /[\p{L}\p{N}]/u;

/**
 * Whether the written words' first `cut` characters (spaces and case evened out) lie inside the code words at their
 * head ("GW ", "per cent ", "billion tonnes "), cut on a word's edge: what consumeAfter may take out of a label.
 */
function unitHead(written: string, cut: number): boolean {
  const w = written.replace(/^\s+/, "");
  const head = norm(w.slice(0, codeWordsLength(w)));
  const a = norm(written).toLowerCase();
  const edge = !WORDLIKE.test(a[cut - 1] ?? "") || !WORDLIKE.test(a[cut] ?? "");
  // The space after the code words is evened out of `head` but still cut.
  return cut > 0 && cut <= head.length + 1 && edge;
}

/**
 * Whether a drawn stretch is the written one as drawn: the same words, spaces and case evened out, or the written words
 * with a failing sentence taken out whole (the guard drops it when the page is drawn). Only a stretch next to a figure
 * (`byFigure`) may also read as one inside the other: code writes a figure's unit after it and takes a typed one out,
 * and a stretch written empty after a figure may show its unit. Anywhere else "inside" would match a short line to a
 * longer one ("Risks" to "Risks to growth") and type over it (review-1379-r2 S2). A figureless stretch right after a
 * piece that ends on a figure, or on one and its unit (`afterFigure`, a tile's label), may show its written words with
 * code words taken off their head: code takes the figure's unit out of the next text node when it draws the page
 * (assemble.ts consumeAfter). That is a suffix test cut inside those code words, on a word's edge, not "inside", so
 * "Beta" still never reads as "Beta two" (review-1379-r3 B1).
 */
function readsAs(written: string, drawn: string, byFigure: boolean, afterFigure: boolean): boolean {
  const a = norm(written).toLowerCase();
  const b = norm(drawn).toLowerCase();
  if (a === b) return true;
  if (!byFigure && afterFigure && b && a.endsWith(b) && unitHead(written, a.length - b.length))
    return true;
  if (!byFigure) return lessSentences(written, drawn);
  if (!a) return b.length <= UNIT_MAX;
  return b.includes(a) || (!!b && a.includes(b)) || lessAfterUnit(written, drawn);
}

/**
 * Whether a stretch next to a figure is drawn as its written words with a failing sentence taken out whole, as written
 * or after the code words code writes at its head (" GW"): the guard drops the sentence whatever stands before it.
 * Only those code words are cut, so words of the line itself never go to make it read as another (review-1422 B1).
 */
function lessAfterUnit(written: string, drawn: string): boolean {
  const d = drawn.replace(/^\s+/, "");
  const cut = codeWordsLength(d);
  return lessSentences(written, d) || (cut > 0 && lessSentences(written, d.slice(cut)));
}

/** Whether a stretch next to a figure reads as written only with a sentence taken out (lessAfterUnit), not as itself. */
function onlyLess(written: string, drawn: string): boolean {
  const a = norm(written).toLowerCase();
  const b = norm(drawn).toLowerCase();
  return !!a && !!b && !b.includes(a) && !a.includes(b) && lessAfterUnit(written, drawn);
}

/** Whether a piece ends on a figure, or on a figure and the code words written after it ("{S7:n1} GW"). */
function endsOnFigure(piece: string | undefined): boolean {
  const at = piece?.lastIndexOf("}") ?? -1;
  if (at < 0) return false;
  const tail = piece!.slice(at + 1).replace(/^\s+/, "");
  return !norm(tail.slice(codeWordsLength(tail)));
}

/**
 * Whether a run is this piece of the written form: as many figures, and every stretch of words reading as drawn.
 * `before` is the piece before it, to tell a label that follows a figure (consumeAfter reads on into it).
 */
const runIs = (piece: string, run: SimpleSlidesWordsPiece, before: string | undefined) => {
  const { words, tokens } = splitPiece(piece);
  const afterFigure = endsOnFigure(before);
  // Every stretch of a piece with a figure sits next to one (before it, after it, or between two).
  return (
    words.length === run.was.length &&
    words.every((w, i) => readsAs(w, run.was[i]!, tokens.length > 0, i === 0 && afterFigure))
  );
};

/** The figures typed in words outside any token, as the guard quotes them ("40%"), each as often as it is typed. */
const strays = (pieces: readonly string[]) => pieces.flatMap((p) => strayFigures(p));

/** `a` less `b`, counting repeats (["40%", "40%"] less ["40%"] is ["40%"]). */
function less(a: readonly string[], b: readonly string[]): string[] {
  const left = [...b];
  return a.filter((x) => {
    const i = left.indexOf(x);
    if (i < 0) return true;
    left.splice(i, 1);
    return false;
  });
}

/**
 * A drawn page's runs of words, each as its stretches between figures, read as the editor reads them (the web's
 * words.ts wordRuns): the title (h1.ss-title), then the body (main.ss-body), or on the cover its sentence.
 */
function drawnRuns(html: string): string[][] {
  const doc = parseDocument(html, { decodeEntities: true });
  const has = (e: Element, c: string) => (e.attribs.class ?? "").split(/\s+/).includes(c);
  const find = (test: (e: Element) => boolean, nodes: ChildNode[] = doc.children) =>
    DomUtils.findOne(test, nodes, true);
  const cover = find((e) => has(e, "ss-cover"));
  const title = find((e) => e.name === "h1" && has(e, "ss-title"));
  const body =
    find((e) => e.name === "main" && has(e, "ss-body")) ??
    (cover ? find((e) => has(e, "ss-sub"), cover.children) : null);
  return slideRuns<ChildNode>([title, body], {
    kids: (n) => (n instanceof Element ? n.children : []),
    text: (n) => (n instanceof Text ? n.data : null),
    attr: (n, name) => (n instanceof Element ? (n.attribs[name] ?? null) : null),
    cls: (n) => (n instanceof Element ? (n.attribs.class ?? "") : ""),
    tag: (n) => (n instanceof Element ? n.name.toLowerCase() : null),
  }).map((r) => r.segs);
}

/**
 * Whether a run's words as the editor sent them are a drawn run's: as many stretches, each the same words, spaces and
 * case evened out (the editor's own rule when it moves typed words onto a page read again: hand-editor.tsx readsAs).
 */
const sameDrawn = (was: readonly string[], drawn: readonly string[]) =>
  was.length === drawn.length &&
  was.every((w, i) => norm(w).toLowerCase() === norm(drawn[i]!).toLowerCase());

/**
 * The drawn page laid over the written form: for each drawn run, the written piece it was drawn from, or -1 when the
 * page can be read two ways there. Code draws the written runs in order and only ever takes some out (a paragraph or
 * a sentence the guard drops, the unit after a figure), so the drawn runs are the written ones in order, each reading
 * as its piece (runIs). Of every way to lay the drawn runs over the pieces in order that matches the most of them, a
 * drawn run is placed only when all of them put it on the same piece; when one leaves it out, or another puts it on
 * another piece, it is -1. A line whose words also start a neighbour is so placed by the lines around it, never by its
 * own words (review-1379-r3 S2).
 */
function drawnPlaces(drawn: readonly string[][], pieces: readonly string[]): number[] {
  const m = drawn.length;
  const n = pieces.length;
  const memo = new Map<number, boolean>();
  const fit = (i: number, j: number) => {
    const at = i * n + j;
    let f = memo.get(at);
    if (f === undefined) {
      const segs = drawn[i]!;
      f = runIs(pieces[j]!, { k: i, was: [...segs], now: [...segs] }, pieces[j - 1]);
      memo.set(at, f);
    }
    return f;
  };
  // When every drawn run has a piece, drawn run i can only lie on pieces i to i + n - m: try that band first (a page
  // of hundreds of runs reads few pairs), and the whole table only when it does not lay every run.
  const band = n >= m ? layOver(m, n, (i, j) => j >= i && j - i <= n - m && fit(i, j)) : null;
  return band && band.most === m ? band.places : layOver(m, n, fit).places;
}

/**
 * The drawn runs (m) laid over the pieces (n) in order, by which pairs fit: the most that can be laid, and each drawn
 * run's piece when every laying of that many puts it on that one piece (never one that leaves it out), else -1.
 */
function layOver(
  m: number,
  n: number,
  fit: (i: number, j: number) => boolean
): { most: number; places: number[] } {
  const w = n + 1;
  // ahead[i*w+j]: the most drawn runs of the first i laid over the first j pieces; behind: of those from i, from j.
  const ahead = new Uint16Array((m + 1) * w);
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      ahead[i * w + j] = Math.max(
        ahead[(i - 1) * w + j]!,
        ahead[i * w + j - 1]!,
        fit(i - 1, j - 1) ? ahead[(i - 1) * w + j - 1]! + 1 : 0
      );
  const behind = new Uint16Array((m + 1) * w);
  for (let i = m - 1; i >= 0; i--)
    for (let j = n - 1; j >= 0; j--)
      behind[i * w + j] = Math.max(
        behind[(i + 1) * w + j]!,
        behind[i * w + j + 1]!,
        fit(i, j) ? behind[(i + 1) * w + j + 1]! + 1 : 0
      );
  const most = ahead[m * w + n]!;
  const places = Array.from({ length: m }, (_, i) => {
    const on: number[] = [];
    for (let j = 0; j < n; j++)
      if (fit(i, j) && ahead[i * w + j]! + 1 + behind[(i + 1) * w + j + 1]! === most) on.push(j);
    let left = false;
    for (let j = 0; j <= n && !left; j++)
      left = ahead[i * w + j]! + behind[(i + 1) * w + j]! === most;
    return on.length === 1 && !left ? on[0]! : -1;
  });
  return { most, places };
}

/**
 * Typed runs put into the written form's runs (their text nodes changed in place), or why not; every token stays in
 * its node. With the drawn page the editor typed on (`drawn`, the stored slide.html's runs at the version it sent), a
 * run is placed by the page: the drawn run at its place must read as the words it was typed over (else they are
 * words the page does not show there: a save sent over words already saved, or a line the polish cut), and it goes to
 * the piece that drawn run was drawn from (drawnPlaces), or is refused. With no drawn page (a slide whose stored page
 * reads no runs: a deck written but never drawn), its own place first, else the one piece whose words are its words.
 */
function putRuns(
  written: WrittenRun[],
  runs: readonly SimpleSlidesWordsPiece[],
  drawn: readonly string[][]
): { refused: HandRefusal } | null {
  const pieces = written.map((r) => r.text);
  const places = drawn.length ? drawnPlaces(drawn, pieces) : null;
  const taken = new Set<number>();
  for (const run of runs) {
    if (run.was.every((w, j) => w === run.now[j])) continue;
    let k = -1;
    if (places) {
      if (run.k < drawn.length && sameDrawn(run.was, drawn[run.k]!)) k = places[run.k]!;
    } else {
      // Its own place first; else the one piece of the written form whose words are the run's. Nothing finer: an
      // exact piece elsewhere is as often the wrong line as the right one (review-1379-r4); only the drawn page tells.
      k = run.k < pieces.length && runIs(pieces[run.k]!, run, pieces[run.k - 1]) ? run.k : -1;
      if (k < 0) {
        const hits = pieces.flatMap((p, j) => (runIs(p, run, pieces[j - 1]) ? [j] : []));
        k = hits.length === 1 ? hits[0]! : -1;
      }
    }
    if (k < 0 || taken.has(k)) return { refused: "words_unmatched" };
    taken.add(k);
    const { words, tokens } = splitPiece(pieces[k]!);
    const typed: string[] = [];
    for (let j = 0; j < words.length; j++) {
      const w = spliceWords(words[j]!, run.was[j]!, run.now[j]!);
      if (w === null) return { refused: "words_unmatched" };
      // A stretch next to a figure read as its piece only with a sentence taken out must still read so once typed: a
      // word typed at the end of the kept words would run into the dropped sentence and be dropped with it.
      if (tokens.length && onlyLess(words[j]!, run.was[j]!) && !lessAfterUnit(w, run.now[j]!))
        return { refused: "words_unmatched" };
      typed.push(w);
    }
    const next = typed.map((w, j) => `${w}${tokens[j] ?? ""}`).join("");
    // A run with no figure typed empty would leave the page for good (the written form keeps no empty piece).
    if (!tokens.length && !next.trim()) return { refused: "words_empty" };
    // Back into the run's own text nodes: every element kept, every token in its node.
    const { nodes, cuts } = written[k]!;
    // Each node's words as the run reads them (a space it leaves out after an icon stays in the node, untouched).
    const read = nodes.map((n, j) => n.data.slice(cuts[j]));
    const datas = spread(read, words, tokens, typed);
    if (datas.join("") !== next) return { refused: "words_unmatched" };
    const toks = (x: string) => x.match(TOKENS) ?? [];
    if (datas.some((d, j) => toks(d).join("\0") !== toks(read[j]!).join("\0")))
      return { refused: "words_unmatched" };
    nodes.forEach((n, j) => (n.data = `${n.data.slice(0, cuts[j])}${datas[j]!}`));
  }
  return null;
}

/** The cover's longest title and sentence typed by hand. */
const COVER_TITLE_MAX = 200;
const COVER_SENTENCE_MAX = 600;

/**
 * Typed words on the cover (staging walk, 26 Nov: the cover could not be typed on at all): its title (the deck's) and
 * its one sentence, the runs the drawn cover shows (h1.ss-title, then .ss-sub), put back the same way as a page's.
 * Both are plain words as written (the sentence's figures tokens of the facts, locked); the kicker, the date and the
 * meta rows are code's. The caller draws the deck again and refuses a sentence the guard no longer draws.
 */
function applyCoverWords(
  deck: SimpleDeck,
  runs: readonly SimpleSlidesWordsPiece[],
  drawn: readonly string[][]
): { deck: SimpleDeck; typed: string[] } | { refused: HandRefusal } {
  const cover = deck.slides[0]!;
  const form = cover.cover!;
  const title = new Document([new Text(deck.title)]);
  const sentence = new Document(form.sentence ? [new Text(form.sentence)] : []);
  const refused = putRuns(writtenRuns(title, sentence), runs, drawn);
  if (refused) return refused;
  const textOf = (d: Document) => d.children.map((c) => (c instanceof Text ? c.data : "")).join("");
  const nextTitle = textOf(title).replace(/\s+/g, " ").trim();
  const nextSentence = form.sentence === null ? null : textOf(sentence).replace(/\s+/g, " ").trim();
  if (!nextTitle || nextTitle.length > COVER_TITLE_MAX) return { refused: "words_empty" };
  if (nextSentence !== null && (!nextSentence || nextSentence.length > COVER_SENTENCE_MAX))
    return { refused: "words_empty" };
  const slides = [...deck.slides];
  slides[0] = { ...cover, cover: { ...form, sentence: nextSentence }, by: "hand" };
  return { deck: { ...deck, title: nextTitle, slides }, typed: [] };
}

/**
 * Typed words put into one slide's written form (not drawn: the caller draws it with rebuildDeck). Returns the deck,
 * and the figures typed by hand in this change, or why it was refused. The slide is marked changed by hand; the figures
 * typed by hand on it are those it had that are still in its words, and the new ones. The cover's title and sentence
 * are typed the same way (applyCoverWords). `shown` is the deck as the editor was shown it, whose page places the runs
 * (the route's: its charts drawn again when code now reads them differently; store.ts readShownDeck).
 */
export function applyWords(
  deck: SimpleDeck,
  slideId: string,
  runs: readonly SimpleSlidesWordsPiece[],
  shown: SimpleDeck = deck
): { deck: SimpleDeck; typed: string[] } | { refused: HandRefusal } {
  const i = deck.slides.findIndex((s) => s.id === slideId);
  if (i < 0) return { refused: "not_found" };
  const slide = deck.slides[i]!;
  // The page the editor typed on: the slide as the reader was shown it.
  const drawn = drawnRuns(shown.slides.find((s) => s.id === slideId)?.html ?? "");
  // The Sources slide is code's, drawn from the deck's slides (G1): no words of its own to type.
  if (slide.end) return { refused: "sources_slide" };
  if (runs.some((r) => r.now.some((w) => /[<>]/.test(w)))) return { refused: "words_tags" };
  if (i === 0) return slide.cover ? applyCoverWords(deck, runs, drawn) : { refused: "cover" };
  if (!slide.env) return { refused: "cover" };
  const env = slide.env as Envelope;
  const t = parseDocument(env.title, { decodeEntities: true });
  const b = parseDocument(env.html, { decodeEntities: true });
  const refused = putRuns(writtenRuns(t, b), runs, drawn);
  if (refused) return refused;
  const out = (d: Document) => render(d.children, { encodeEntities: "utf8" });
  const changed: Envelope = { ...env, title: out(t), html: out(b) };
  const now = wordsOf(changed);
  const fresh = less(strays(now), strays(wordsOf(env)));
  // The slide's typed figures: those still in its words, then the new ones, once each.
  const still = strays(now);
  const typed = [...new Set([...(slide.typed ?? []).filter((t) => still.includes(t)), ...fresh])];
  const slides = [...deck.slides];
  const { typed: _was, ...rest } = slide;
  slides[i] = { ...rest, env: changed, by: "hand", ...(typed.length ? { typed } : {}) };
  return { deck: { ...deck, slides }, typed: fresh };
}

/** Whether a change of typed words drew the slide smaller than it was before (a body drawn smaller, fit.ts). */
export function longerNow(before: number, now: number): boolean {
  return now < 1 && now < before - 0.001;
}
