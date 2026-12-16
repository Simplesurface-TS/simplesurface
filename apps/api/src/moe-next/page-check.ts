// Did a page read actually bring back the page? A cookie wall, sign-in screen, paywall teaser, "enable JavaScript"
// stub or a bot check is not the article, and Moe must not cite it as if it were. Plain rules, no model.
import { defineNumber } from "../moe-content/store.js";
import { definePatternsRule } from "../moe-content/rules.js";

export type PageVerdict =
  | { ok: true }
  | { ok: false; why: "empty" | "short" | "wall" | "menus" | "garbled" };

/** Below this many characters of text there is no article, whatever it says. */
export const THIN_CHARS = 300;
/** Wall phrases only count on short pages: a long article may mention "sign in" in its footer. */
const WALL_ONE_PHRASE_MAX = 1200;
const WALL_TWO_PHRASES_MAX = 3000;
/** A page this short with almost no sentences in it is menus and links, not an article. */
const MENUS_MAX = 3000;
const MENUS_PROSE_MIN = 300;

// Tell-tale phrases of pages that stand in for the real content.
const WALL_PHRASES: RegExp[] = [
  /enable javascript/,
  /javascript (is )?(is )?(disabled|required|not enabled|turned off)/,
  /you need to enable (javascript|cookies)/,
  /please enable cookies/,
  /subscribe (now )?to (continue|keep reading|read|unlock|access)/,
  /subscribers? (only|can read)|exclusive to subscribers|for subscribers only/,
  /(sign|log) ?in to (continue|read|view|see|access|unlock)/,
  /(sign|log) ?in (or|and) (subscribe|register|create)/,
  /create (a |an )?(free )?account to (continue|read|view|see|access)/,
  /register (for free )?to (continue|read|view|access)/,
  /(free )?(article|story|read)s? (limit|remaining)|reached your (free )?(article|monthly|story) limit/,
  /access denied/,
  /\b403 forbidden\b|\b401 unauthorized\b/,
  /are you a (robot|human|bot)|verify (that )?you are (a )?(human|not a robot)|prove you are human/,
  /checking your browser|just a moment\.\.\.|attention required|\bray id\b/,
  /\bcaptcha\b/,
  /unusual (traffic|activity)/,
  /request (was )?blocked|has been blocked|automated (access|requests)/,
  /not available in your (region|country|location)/,
  /accept (all )?cookies|manage (your )?cookie (preferences|settings)|we use cookies/,
];

// content/quickwins: the thresholds and the wall phrases (tool.read), read once a check.
const thinChars = defineNumber("setting:page-check.thin_chars", THIN_CHARS);
const wallOneMax = defineNumber("setting:page-check.wall_one_max_chars", WALL_ONE_PHRASE_MAX);
const wallTwoMax = defineNumber("setting:page-check.wall_two_max_chars", WALL_TWO_PHRASES_MAX);
const menusMax = defineNumber("setting:page-check.menus_max_chars", MENUS_MAX);
const menusProseMin = defineNumber("setting:page-check.menus_prose_min_chars", MENUS_PROSE_MIN);
const wallPhrases = definePatternsRule("rule:page-check.WALL_PHRASES", WALL_PHRASES);

/** Counts the distinct tell-tale phrases in a text (lower-cased inside). */
export function wallPhraseCount(text: string): number {
  const t = text.toLowerCase();
  return wallPhrases().reduce((n, re) => n + (re.test(t) ? 1 : 0), 0);
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Page text with link markup reduced to the link's words, and blank space collapsed. */
function plain(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\r/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

/** Characters inside lines that read like sentences (seven words or more). */
function proseChars(text: string): number {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => words(l) >= 7)
    .reduce((n, l) => n + l.length, 0);
}

export function judgePage(rawText: string): PageVerdict {
  const text = plain(rawText || "");
  if (!text) return { ok: false, why: "empty" };

  let junk = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0xfffd || (c < 32 && c !== 9 && c !== 10 && c !== 13)) junk++;
  }
  if (text.length >= 40 && junk / text.length > 0.1) return { ok: false, why: "garbled" };

  const walls = wallPhraseCount(text);
  if (walls >= 1 && text.length < wallOneMax()) return { ok: false, why: "wall" };
  if (walls >= 2 && text.length < wallTwoMax()) return { ok: false, why: "wall" };

  if (text.length < thinChars()) return { ok: false, why: "short" };

  if (text.length < menusMax()) {
    const digits = (text.match(/\d/g) || []).length;
    // A short page of figures (a table) is real content even without sentences.
    if (digits / text.length < 0.1 && proseChars(text) < menusProseMin())
      return { ok: false, why: "menus" };
  }
  return { ok: true };
}

const FILE_LINK = /\.(pdf|docx?|pptx?|xlsx?|xlsm|csv|tsv)(?=$|[?#])/i;

/** "DOCX", "PPTX" … when the link's path ends in a document file; null for ordinary pages. */
export function fileLinkKind(url: string): "PDF" | "DOCX" | "PPTX" | "spreadsheet" | null {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    /* keep the raw string */
  }
  const ext = FILE_LINK.exec(path)?.[1]?.toLowerCase();
  if (!ext) return null;
  if (ext === "pdf") return "PDF";
  if (ext.startsWith("doc")) return "DOCX";
  if (ext.startsWith("ppt")) return "PPTX";
  return "spreadsheet";
}

/** Plain words for Exa's error tags, so Moe never repeats a code to the user. */
export function readErrorWords(tag: string | undefined): string {
  const t = (tag || "").toUpperCase();
  if (t.includes("NOT_FOUND")) return "the page was not found";
  if (t.includes("TIMEOUT")) return "the page took too long to load";
  if (t.includes("UNSUPPORTED")) return "this kind of link cannot be read";
  if (t.includes("NOT_AVAILABLE") || t.includes("BLOCK") || t.includes("FORBIDDEN"))
    return "the site did not allow it to be read";
  return "the page could not be opened";
}
