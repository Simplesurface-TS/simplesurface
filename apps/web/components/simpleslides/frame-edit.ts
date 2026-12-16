/**
 * simpleslides editing, phase 0: the frame spike (PLAN.md 5.1 (a); the review is SECURITY-FRAME.md in the plan's folder).
 *
 * Editing needs the app to see clicks inside a page and make its words typeable. Every page is drawn in a frame with no
 * permissions (`sandbox=""`), whose opaque origin keeps the app out. The spike loosens only the large slide, only while
 * editing, to `sandbox="allow-same-origin"`: scripts stay off (no `allow-scripts`), forms, pop-ups and top navigation
 * stay off, and the page's own CSP still allows no script, no network and no form. The app then reaches into the page
 * from outside: it outlines a part on hover, selects it on a click, and makes the words of the title and the body's text
 * blocks typeable, with every figure and chart locked (contenteditable=false). It reads plain text back, never HTML.
 *
 * Behind NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME=1 (the staging web build sets it via the preview trigger; live does not): off, every page is drawn exactly as before. Typed
 * words are not saved in this phase (phase 1 sends them to the server, which runs them through the guard).
 */

import { textWithoutMarks } from "./words";

/** The spike's flag, read at call time so tests can switch it. Off unless the web build sets it to "1". */
export const editFrameSpikeOn = (): boolean =>
  process.env.NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME === "1";

/** A part of a page: the title ("t"), a body block ("b2"), a figure ("fig:A2:n7") or a chart ("chart:c1"). */
export type FramePart = {
  key: string;
  kind: "title" | "text" | "table" | "figure" | "chart";
  /** Its words as plain text (a figure's as written by code). */
  text: string;
};

export type EditFrameEvents = {
  /** A part was clicked. */
  select?: (part: FramePart) => void;
  /** The words of a part changed: its key and its plain text now. */
  words?: (part: { key: string; text: string }) => void;
};

/**
 * Wire a page's document for editing (the page is the server's HTML inside the frame; the frame runs no script, so
 * everything here runs in the app). Returns the undo: listeners off, the page's attributes as they were.
 *
 * Self-contained on purpose (no import, nothing from module scope): the spike's browser test runs this very function
 * inside a real frame (frame-edit.chromium.test.ts).
 */
export function wireEditFrame(doc: Document, on: EditFrameEvents = {}): () => void {
  const TEXT = "p, li, h2, h3, h4, td, th, figcaption, blockquote";
  // An icon (W2-B) is never typed in or over.
  const LOCKED = "[data-fig], [data-chart], .ss-icon";
  const isEl = (n: unknown): n is Element =>
    !!n && typeof n === "object" && (n as Node).nodeType === 1;

  /** The part an element is in: a figure or a chart first, then its body block, then the title. */
  const partOf = (el: Element | null): { el: Element; part: FramePart } | null => {
    if (!el) return null;
    const fig = el.closest("[data-fig]");
    if (fig)
      return {
        el: fig,
        part: {
          key: `fig:${fig.getAttribute("data-fig")}`,
          kind: "figure",
          text: textWithoutMarks(fig),
        },
      };
    const chart = el.closest("[data-chart]");
    if (chart)
      return {
        el: chart,
        part: { key: `chart:${chart.getAttribute("data-chart")}`, kind: "chart", text: "" },
      };
    const block = el.closest("[data-part]");
    if (block)
      return {
        el: block,
        part: {
          key: block.getAttribute("data-part") ?? "",
          kind: block.tagName === "TABLE" || block.querySelector("table") ? "table" : "text",
          text: textWithoutMarks(block),
        },
      };
    const title = el.closest("h1.ss-title");
    if (title)
      return { el: title, part: { key: "t", kind: "title", text: textWithoutMarks(title) } };
    return null;
  };

  // The outlines: a style element the app adds (the page's CSP allows inline style, never script).
  const style = doc.createElement("style");
  style.textContent =
    "[data-ss-hover]{outline:1px solid rgba(100,116,139,.7);outline-offset:2px}" +
    "[data-ss-selected]{outline:2px solid #d97706;outline-offset:2px}" +
    "[contenteditable=true]{cursor:text}[data-fig],[data-chart]{cursor:default}" +
    "[contenteditable=true]:focus{outline:2px solid #d97706}";
  doc.head.appendChild(style);

  // Words are typeable; figures and charts are locked, inside typeable words too.
  const typeable = [
    ...doc.querySelectorAll("h1.ss-title"),
    ...[...doc.querySelectorAll(TEXT)].filter((e) => !e.closest("[data-chart]")),
  ];
  for (const e of typeable) e.setAttribute("contenteditable", "true");
  const locked = [...doc.querySelectorAll(LOCKED)];
  for (const e of locked) e.setAttribute("contenteditable", "false");

  let hovered: Element | null = null;
  let selected: Element | null = null;
  const mark = (attr: string, now: Element | null, was: Element | null) => {
    was?.removeAttribute(attr);
    now?.setAttribute(attr, "");
    return now;
  };
  const over = (e: Event) => {
    hovered = mark("data-ss-hover", partOf(isEl(e.target) ? e.target : null)?.el ?? null, hovered);
  };
  const out = () => {
    hovered = mark("data-ss-hover", null, hovered);
  };
  const click = (e: Event) => {
    // Nothing in a page navigates or submits from a click (the sanitiser keeps no link and no form; this is the second lock).
    e.preventDefault();
    const hit = partOf(isEl(e.target) ? e.target : null);
    selected = mark("data-ss-selected", hit?.el ?? null, selected);
    if (hit) on.select?.(hit.part);
  };
  // Pasted or dropped content is plain text only: never markup, a picture or a link from the clipboard.
  const paste = (e: Event) => {
    e.preventDefault();
    const text = (e as ClipboardEvent).clipboardData?.getData("text/plain") ?? "";
    if (text) doc.execCommand("insertText", false, text.replace(/\s+/g, " "));
  };
  const drop = (e: Event) => e.preventDefault();
  // One block holds one run of words: Enter does not start another.
  const key = (e: Event) => {
    if ((e as KeyboardEvent).key === "Enter") e.preventDefault();
  };
  const input = (e: Event) => {
    const hit = partOf(isEl(e.target) ? e.target : null);
    const piece = isEl(e.target) ? e.target.closest("[contenteditable=true]") : null;
    if (hit && piece) on.words?.({ key: hit.part.key, text: textWithoutMarks(piece) });
  };
  const listeners: [string, (e: Event) => void][] = [
    ["mouseover", over],
    ["mouseleave", out],
    ["click", click],
    ["paste", paste],
    ["drop", drop],
    ["keydown", key],
    ["input", input],
  ];
  for (const [type, fn] of listeners) doc.addEventListener(type, fn, true);

  return () => {
    for (const [type, fn] of listeners) doc.removeEventListener(type, fn, true);
    for (const e of typeable) e.removeAttribute("contenteditable");
    for (const e of locked) e.removeAttribute("contenteditable");
    mark("data-ss-hover", null, hovered);
    mark("data-ss-selected", null, selected);
    style.remove();
  };
}
