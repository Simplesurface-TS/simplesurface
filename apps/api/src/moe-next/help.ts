/**
 * Moe knows the product from our own help pages (13 Nov): the same files the web's /help pages show
 * (packages/shared/help, read by the shared parser), never a second copy. Its reach line lists them, one line each
 * (situation.ts, prompt:reach.TOOL.read_help), and the read_help tool hands back one page's Markdown: no model, no web,
 * no cost. A page about working with colleagues (`needs: collab`) is listed and read only while that is switched on,
 * as the web lists it.
 *
 * Found walking up from this file (findHelpRoot): the repository locally, `/app/packages/shared/help` in the API image
 * (apps/api/Dockerfile copies it there). Read once per process.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  findHelpRoot,
  helpDocsPath,
  pickHelpPages,
  readHelpPages,
  shownHelpPages,
  type HelpPage,
} from "@simplesurface/shared/help";
import { readFigures } from "./numbers.js";
import { collabEnabled } from "../moe-content/collab.js";
import { defineTable, fill } from "../moe-content/store.js";
import type { Claim } from "./cite.js";

export const HELP_TOOL = "read_help";

/** The help folder, walking up from `from` (this module's folder by default). */
export function helpRoot(from: string = dirname(fileURLToPath(import.meta.url))): string | null {
  return findHelpRoot(from, existsSync);
}

let cache: HelpPage[] | null = null;

/** Every help page, in file order. Throws when the folder is missing: a build that lost it fails loudly. */
export function allHelpPages(): HelpPage[] {
  if (!cache) {
    const root = helpRoot();
    if (!root) throw new Error("The help pages were not found (packages/shared/help)");
    cache = readHelpPages(readdirSync(root), (f) => readFileSync(join(root, f), "utf8"));
  }
  return cache;
}

/** The pages Moe may name this turn: what the web's index shows (collaboration's pages only while it is on). */
export function helpPagesNow(pages: readonly HelpPage[] = allHelpPages()): HelpPage[] {
  return shownHelpPages(pages, collabEnabled() === 1);
}

/**
 * The pages the turn's question is about (docs system, 23 Nov; shared help/retrieve.ts), among those Moe may name this
 * turn, most likely first. Empty when it is about none of them.
 */
export function helpPagesFor(ask: string, pages: readonly HelpPage[] = helpPagesNow()): string[] {
  return pickHelpPages(ask, pages);
}

/**
 * The index in read_help's reach line, one indented line per page. Without `picked` (a run that has no question):
 * every page with its summary. With it (docs system, 23 Nov): the picked pages first with their summaries, then every
 * other page by its name alone, so each page is still one read_help call away and the line costs a third of the
 * tokens (docs/DOCS-SYSTEM.md has the measurement).
 */
export function helpIndex(
  pages: readonly HelpPage[] = helpPagesNow(),
  picked?: readonly string[]
): string {
  const line = (p: HelpPage) => `  - ${p.slug}: ${p.summary || p.title}`;
  if (!picked) return pages.map(line).join("\n");
  const first = picked.flatMap((s) => pages.filter((p) => p.slug === s));
  const rest = pages.filter((p) => !picked.includes(p.slug)).map((p) => `  - ${p.slug}`);
  return [...first.map(line), ...rest].join("\n");
}

/**
 * What read_help hands back, besides the page (code fills the names). `{{docs}}` is the page's address to link: its
 * public /docs page, or the app's /help page for one the public docs leave out (shared help/publish.ts helpDocsPath).
 * Until 23 Nov the line spelled `/help/{{slug}}`; the words are the same, code now fills the address.
 */
export const HELP_LINES = {
  page: "Help page: {{title}} ({{docs}})",
  unknown: 'There is no help page called "{{page}}". The pages are: {{pages}}.',
  collab_off:
    "Working with colleagues isn't available on this account yet, so its help page isn't shown here.",
};
const helpLines = defineTable("prompt:help.LINES", HELP_LINES);

/** read_help: one page's Markdown under a line naming it, or a plain refusal for a name that is not a page. */
export function readHelp(args: Record<string, unknown>, read?: string[]): string {
  const asked = String(args.page ?? "")
    .trim()
    .replace(/^\/?help\//, "")
    .replace(/\.md$/, "")
    .toLowerCase();
  const all = allHelpPages();
  const shown = helpPagesNow(all);
  const w = helpLines();
  const page = shown.find((p) => p.slug === asked);
  if (!page) {
    if (all.some((p) => p.slug === asked)) return w.collab_off;
    return fill(w.unknown, { page: asked, pages: shown.map((p) => p.slug).join(", ") });
  }
  read?.push(page.body);
  return `${fill(w.page, { title: page.title, slug: page.slug, docs: helpDocsPath(page) })}\n\n${page.body}`;
}

/**
 * A help page's own figures are not uncited ones: what the product costs or allows is stated by the page Moe read this
 * turn and names, not by a source to cite ([S…] ids are for research). Like a document under review (check.ts
 * settleQuotes), a figure the page states as written leaves the claim's uncited list, so the repair round never
 * rewrites "Up to $1.20 for 8 slides" into "could not be confirmed". A figure matches only with its value and its unit
 * ("8 slides" on a page never clears an uncited "8%"); figures no page read states stay.
 */
export function settleHelpFigures(claims: Claim[], read: readonly string[]): void {
  if (!read.length) return;
  const key = (f: { value: number; unit: string | null }) => `${f.value}|${f.unit ?? ""}`;
  const stated = new Set(readFigures(read.join("\n"), { every: true }).map(key));
  const onPage = (fig: string) => {
    const f = readFigures(fig, { every: true })[0];
    return f !== undefined && stated.has(key(f));
  };
  for (const c of claims)
    if (c.uncitedNumbers.length) c.uncitedNumbers = c.uncitedNumbers.filter((f) => !onPage(f));
}
