/**
 * Which help pages a question is about (docs system, 23 Nov): code picks them, so Moe's prompt lists the pages that may
 * answer in full and names the rest, instead of every page's summary on every turn (docs/DOCS-SYSTEM.md).
 *
 * Plain lexical ranking (BM25 over a page's name, title, summary, headings and body, the first four weighted up),
 * with a small table of words people use for a thing the pages call something else. No model, no I/O, the same answer
 * for the same question. It decides only what the index shows in full: every page stays readable by name, so a page it
 * misses is one read_help call away, never out of reach.
 */
import type { HelpPage } from "./index.js";

/** Words that say nothing about which page: question words, pronouns, the product's own name. */
const STOP = new Set(
  (
    "a an the and or but if then so to of in on at by for from with without into onto out up down over under about " +
    "is are was were be been being am do does did done doing have has had having can could will would shall should " +
    "may might must i me my mine we us our you your yours he she it its they them their this that these those there " +
    "here what which who whom whose when where why how not no yes all any some each every more most other such only " +
    "own same than too very just also get got make made want need way thing things please thanks thank hi hello " +
    "moe moes one ones s t don dont doesn isnt cant"
  ).split(" ")
);

/** One word to its stem: plurals, -ing, -ed and a few endings, so "sharing", "shared" and "shares" meet. */
export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length > 5 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith("es") && /(ch|sh|x|ss)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1);
  // "shar" (sharing) and "share" (→ "shar"); "edit" and "edit"; doubled ends: "plann" → "plan".
  if (w.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(w)) w = w.slice(0, -1);
  return w;
}

/** A text's stems, stop words left out. */
export function terms(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9$]+/g) ?? [])
    .filter((w) => !STOP.has(w) && (w.length > 1 || w === "$"))
    .map(stem);
}

/**
 * Words people use for what the pages name otherwise, each to the page words it means. Code's data (which page holds
 * a thing), never words Moe says. Keys and values are plain words; both are stemmed.
 */
export const HELP_SYNONYMS: Readonly<Record<string, string>> = {
  colleague: "people roles invite",
  coworker: "people roles invite colleague",
  teammate: "people roles invite colleague",
  team: "people roles colleague",
  collaborate: "people roles colleague",
  permission: "roles can edit view",
  access: "roles invite link",
  price: "cost pay",
  pricing: "cost pay",
  expensive: "cost",
  charge: "cost pay",
  charged: "cost pay",
  money: "pay balance funds",
  credit: "balance funds",
  credits: "balance funds",
  topup: "adding funds balance",
  refund: "pay balance",
  card: "pay funds billing",
  invoice: "billing",
  subscription: "billing pay",
  plan: "pay billing",
  deck: "slide",
  presentation: "slide deck",
  powerpoint: "pptx",
  ppt: "pptx",
  slides: "slide deck",
  look: "style",
  looks: "style",
  word: "docx",
  excel: "xlsx",
  spreadsheet: "xlsx",
  sheet: "xlsx",
  export: "download",
  save: "download saving",
  print: "download pdf",
  send: "share link",
  report: "simpledoc",
  document: "simpledoc docx",
  doc: "simpledoc docx",
  history: "past conversations chats",
  chat: "conversations",
  chats: "conversations",
  thread: "conversations",
  undo: "rolling back",
  revert: "rolling back",
  upload: "attach adding files",
  attach: "files",
  pdf: "pdfs",
  citation: "sources citations",
  cite: "sources citations",
  reference: "sources citations",
  source: "sources citations",
  board: "canvas",
  whiteboard: "canvas",
  block: "canvas blocks",
  project: "workspace",
  folder: "workspace",
  password: "sign-in settings account",
  email: "account sign-in",
  login: "sign-in account",
  account: "settings",
  delete: "deleting",
  remove: "deleting delete",
  cancel: "stop",
  faster: "everyday in-depth",
  deeper: "in-depth",
  thorough: "in-depth",
  app: "simplesurface",
  product: "simplesurface",
  new: "start first",
  start: "first",
  begin: "first start",
  tutorial: "first start",
};

type Field = { weight: number; text: (p: HelpPage) => string };

/** Where a page's words come from, and how much a match in each counts. */
const FIELDS: readonly Field[] = [
  { weight: 4, text: (p) => `${p.slug.replace(/-/g, " ")} ${p.title}` },
  { weight: 2, text: (p) => p.summary },
  { weight: 1.5, text: (p) => (p.body.match(/^#{1,6} .*$/gm) ?? []).join(" ") },
  { weight: 1, text: (p) => p.body },
];

const K1 = 1.2;
const B = 0.75;

/** One field of every page: its term counts and length, and the field's average length. */
type FieldIndex = { tf: Map<string, number>[]; len: number[]; avg: number };
type Index = { fields: FieldIndex[]; idf: Map<string, number> };

function indexPages(pages: readonly HelpPage[]): Index {
  const fields = FIELDS.map((f) => {
    const tf = pages.map((p) => {
      const m = new Map<string, number>();
      for (const t of terms(f.text(p))) m.set(t, (m.get(t) ?? 0) + 1);
      return m;
    });
    const len = tf.map((m) => [...m.values()].reduce((a, b) => a + b, 0));
    return { tf, len, avg: len.reduce((a, b) => a + b, 0) / Math.max(1, len.length) || 1 };
  });
  // A term's rarity across pages, counting a page once whichever field holds it.
  const df = new Map<string, number>();
  pages.forEach((_, i) => {
    const seen = new Set<string>();
    for (const f of fields) for (const t of f.tf[i]!.keys()) seen.add(t);
    for (const t of seen) df.set(t, (df.get(t) ?? 0) + 1);
  });
  const n = pages.length;
  const idf = new Map<string, number>();
  for (const [t, k] of df) idf.set(t, Math.log(1 + (n - k + 0.5) / (k + 0.5)));
  return { fields, idf };
}

const memo = new WeakMap<readonly HelpPage[], Index>();

/** The question's terms, each word's synonyms added at half weight. */
function queryTerms(ask: string): Map<string, number> {
  const q = new Map<string, number>();
  const add = (t: string, w: number) => q.set(t, Math.max(q.get(t) ?? 0, w));
  const words = ask.toLowerCase().match(/[a-z0-9$-]+/g) ?? [];
  for (const raw of words) {
    for (const part of raw.split("-")) for (const t of terms(part)) add(t, 1);
    const syn = HELP_SYNONYMS[raw] ?? HELP_SYNONYMS[raw.replace(/-/g, "")];
    if (syn) for (const t of terms(syn)) add(t, 0.5);
  }
  return q;
}

export type HelpScore = { slug: string; score: number };

/** Every page with its score for the question, highest first (ties in file order). */
export function scoreHelpPages(ask: string, pages: readonly HelpPage[]): HelpScore[] {
  let ix = memo.get(pages);
  if (!ix) {
    ix = indexPages(pages);
    memo.set(pages, ix);
  }
  const { fields, idf } = ix;
  const q = queryTerms(ask);
  return pages
    .map((page, i) => {
      let score = 0;
      for (const [t, w] of q) {
        const rare = idf.get(t);
        if (!rare) continue;
        fields.forEach((f, k) => {
          const c = f.tf[i]!.get(t);
          if (!c) return;
          const norm = c + K1 * (1 - B + (B * f.len[i]!) / f.avg);
          score += FIELDS[k]!.weight * w * rare * ((c * (K1 + 1)) / norm);
        });
      }
      return { slug: page.slug, score, i };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ slug, score }) => ({ slug, score }));
}

/** How many pages the index shows in full at most, and how close to the best a page must score to be one of them. */
export const HELP_PICK = { max: 3, minScore: 1.5, ofBest: 0.4 } as const;

/**
 * The pages a question is about, most likely first: at most HELP_PICK.max, each scoring at least HELP_PICK.minScore
 * and at least HELP_PICK.ofBest of the best. None when the question is not about the product (or says nothing).
 */
export function pickHelpPages(ask: string, pages: readonly HelpPage[]): string[] {
  const scored = scoreHelpPages(ask, pages);
  const best = scored[0]?.score ?? 0;
  if (best < HELP_PICK.minScore) return [];
  return scored
    .filter((s) => s.score >= HELP_PICK.minScore && s.score >= best * HELP_PICK.ofBest)
    .slice(0, HELP_PICK.max)
    .map((s) => s.slug);
}
