// Reads a simpleslides deck (the HTML deck Moe makes, stored as one JSON file) into passages Moe can quote: one or more
// per slide, each starting "Slide 3: Market size:". Per slide its number, its title and the words a reader sees on it —
// the body's text, its figures (chart labels and values included) and its source line — with the markup stripped. The
// label row's page number and the page mark ("03 / 11") are left out: the passage's label already says where it sits.
import { readSimpleDeck, type SimpleDeck, type SimpleSlide } from "@simplesurface/shared";
import { Parser } from "htmlparser2";
import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS, type FileReader } from "./types.js";

const CANT_OPEN = "Moe couldn't open this deck. Its file may be damaged.";
const NO_SLIDES = "This deck has no slides yet.";
const NO_TEXT = "This deck has no words Moe can read.";

/** Elements whose start or end begins a new line of text. */
const BLOCK = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "ol",
  "p",
  "section",
  "svg",
  "table",
  "tr",
  "ul",
]);
/** Elements whose text is never shown. */
const HIDDEN = new Set(["style", "script", "noscript", "template", "title", "desc", "metadata"]);
/** Table cells and chart labels sit side by side: a gap, not a new line. */
const CELL = new Set(["td", "th", "text", "tspan"]);

/** Where a piece of text sits on the page. */
type Zone = "title" | "body" | "source" | "skip";

/** The classes that name a part of the house frame (simpleslides/frame.ts). */
function zoneOf(cls: string): Zone | null {
  const c = ` ${cls} `;
  if (c.includes(" ss-title ")) return "title";
  if (c.includes(" ss-source ")) return "source";
  // The page mark ("03 / 11") and the label row's number say what the passage's label already says.
  if (c.includes(" ss-page ") || c.includes(" ss-n ")) return "skip";
  return null;
}

export type SlideText = {
  /** The slide's place in the deck, 1 for the cover. */
  n: number;
  title: string;
  /** The words a reader sees on it, line by line: its label, its body, its figures. */
  lines: string[];
  /** Its source line, when it has one. */
  source: string;
};

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** One slide's visible words, from its HTML: title, body lines and source line, the markup stripped. */
export function slideText(html: string, n: number): SlideText {
  const title: string[] = [];
  const source: string[] = [];
  const lines: string[] = [];
  let line = "";
  const flush = () => {
    const t = squash(line);
    if (t) lines.push(t);
    line = "";
  };
  // One entry per open element: the zone it starts (or null) and whether it hides its text.
  const stack: { name: string; zone: Zone | null; hidden: boolean }[] = [];
  const zone = (): Zone => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].zone) return stack[i].zone!;
    return "body";
  };
  const hidden = () => stack.some((e) => e.hidden);
  const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "wbr", "col", "source"]);

  const parser = new Parser(
    {
      onopentag(name, attrs) {
        const z = zoneOf(attrs.class ?? "");
        if (BLOCK.has(name)) flush();
        else if (CELL.has(name)) line += " ";
        // A picture's words, when it has any, stand for it.
        if (name === "img" && attrs.alt && zone() === "body" && !hidden()) line += ` ${attrs.alt} `;
        if (VOID.has(name)) return;
        // A figure's deck source number (sup.ss-cite) is not a word of the slide: the source line numbers its sources.
        const cite = /(?:^|\s)ss-cite(?:\s|$)/.test(attrs.class ?? "");
        stack.push({
          name,
          zone: z,
          hidden: HIDDEN.has(name) || attrs["aria-hidden"] === "true" || cite,
        });
      },
      ontext(text) {
        if (hidden()) return;
        const z = zone();
        if (z === "title") title.push(text);
        else if (z === "source") source.push(text);
        else if (z === "body") line += text;
      },
      onclosetag(name) {
        if (VOID.has(name)) return;
        // Close up to and including the nearest open element of this name (htmlparser2 closes implied tags too).
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].name === name) {
            stack.length = i;
            break;
          }
        }
        if (BLOCK.has(name)) flush();
        else if (CELL.has(name)) line += " ";
      },
    },
    { decodeEntities: true, lowerCaseTags: true, recognizeSelfClosing: true }
  );
  parser.write(html);
  parser.end();
  flush();

  const t = squash(title.join(""));
  // The title can also be set in the body (a cover's kicker beside it is fine); a line that only repeats it goes.
  const kept = lines.filter((l) => l.toLowerCase() !== t.toLowerCase());
  return { n, title: t, lines: kept, source: squash(source.join("")) };
}

/** Cuts text into pieces of at most `room` characters at a line break or space, so a figure is not cut in half. */
function splitLong(text: string, room: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > room) {
    const head = rest.slice(0, room);
    let cut = head.lastIndexOf("\n");
    if (cut <= room / 2) cut = head.lastIndexOf(" ");
    if (cut <= room / 2) cut = room;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/** One slide as passages, each at most PASSAGE_CHARS and each starting "Slide 3: Title". */
export function slidePassages(s: SlideText): string[] {
  const label = s.title ? `Slide ${s.n}: ${s.title.slice(0, 120)}` : `Slide ${s.n}`;
  const room = PASSAGE_CHARS - label.length - 2;
  // The frame's source line usually says "Source: …" itself; one that doesn't is named as one.
  const source = !s.source
    ? []
    : /^sources?\b/i.test(s.source)
      ? [s.source]
      : [`Source: ${s.source}`];
  const body = [...s.lines, ...source].join("\n");
  if (!body) return s.title ? [label] : [];
  return splitLong(body, room).map((b) => `${label}: ${b}`);
}

/** The deck's slides as text, in order. */
export function deckText(deck: SimpleDeck): SlideText[] {
  return deck.slides.map((s: SimpleSlide, i) => slideText(s.html, i + 1));
}

export const readSimpleSlides: FileReader = async ({ bytes }) => {
  let deck: SimpleDeck | null;
  try {
    deck = readSimpleDeck(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    deck = null;
  }
  if (!deck) return { ok: false, reason: CANT_OPEN };
  if (!deck.slides.length) return { ok: false, reason: NO_SLIDES };

  const slides = deckText(deck);
  const passages: string[] = [];
  let lastSlide = 0;
  for (const s of slides) {
    const mine = slidePassages(s);
    if (passages.length + mine.length > MAX_PASSAGES_PER_FILE) {
      if (!passages.length) {
        passages.push(...mine.slice(0, MAX_PASSAGES_PER_FILE));
        lastSlide = s.n;
      }
      break;
    }
    passages.push(...mine);
    lastSlide = s.n;
  }
  if (!passages.length) return { ok: false, reason: NO_TEXT };
  const total = slides.length;
  if (lastSlide < total)
    return {
      ok: true,
      passages,
      note:
        lastSlide === 1 ? `Read slide 1 of ${total}.` : `Read slides 1–${lastSlide} of ${total}.`,
    };
  return { ok: true, passages };
};
