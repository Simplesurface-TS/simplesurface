/**
 * The help pages (Comms): one Markdown file per page in this package's `help/` folder, read by the web's /help pages
 * (apps/web/lib/help-content.ts) and by Moe (apps/api/src/moe-next/help.ts), so both read the same files.
 *
 * Each file is `NN-slug.md`: the number orders the pages (and, by the first page of each, the index's groups), the rest
 * is the page's address, /help/<slug>. It starts with a few `key: value` lines between `---` fences:
 *   title    the page's title
 *   group    the index heading it is listed under
 *   summary  one line under its title on the index
 *   needs    optional: `collab` lists the page only while working with colleagues is switched on
 *   updated  optional: the day the page's text last changed, `YYYY-MM-DD`. The public site's /docs pages are these
 *            same files (apps/web/lib/public-docs.ts): each shows this day and the release it shipped in
 *            (releases.ts), and the sitemap tells search engines the day. Change it when you change the page: the docs
 *            drift check (drift.ts) fails a PR that changes a page's text without moving it forward.
 * and the rest is Markdown.
 *
 * The rest of the docs system is beside this file: which pages a question is about (retrieve.ts), the release each
 * page shipped in (releases.ts), the /docs address and the README's list (publish.ts) and the drift guard (drift.ts);
 * docs/DOCS-SYSTEM.md maps them.
 *
 * Pure: the caller reads the files (Node's fs on the server, at build time on the web), so this package keeps no Node
 * dependency.
 */

export interface HelpPage {
  slug: string;
  title: string;
  group: string;
  summary: string;
  needs: "collab" | null;
  /** `YYYY-MM-DD`, or null when the header has none (or not a real date). */
  updated: string | null;
  body: string;
}

/** A help page's file name, `NN-slug.md`; group 1 is the slug. */
export const HELP_FILE = /^\d+-([a-z0-9-]+)\.md$/;

function isDay(value: string | undefined): value is string {
  return (
    !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  );
}

export function parseHelpPage(slug: string, source: string): HelpPage {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source);
  if (!m) throw new Error(`help page ${slug}: no --- header`);
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0) meta[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  if (!meta.title || !meta.group) throw new Error(`help page ${slug}: needs a title and a group`);
  return {
    slug,
    title: meta.title,
    group: meta.group,
    summary: meta.summary ?? "",
    needs: meta.needs === "collab" ? "collab" : null,
    updated: isDay(meta.updated) ? meta.updated : null,
    body: m[2]!.trim(),
  };
}

/** The pages from a folder's file names, in file order; `read` gives a file's text. Other files are passed over. */
export function readHelpPages(
  names: readonly string[],
  read: (name: string) => string
): HelpPage[] {
  return names
    .filter((f) => HELP_FILE.test(f))
    .sort()
    .map((f) => parseHelpPage(HELP_FILE.exec(f)![1]!, read(f)));
}

/** The pages someone sees: a `needs: collab` page only while working with colleagues is switched on. */
export function shownHelpPages(pages: readonly HelpPage[], collabOn: boolean): HelpPage[] {
  return pages.filter((p) => p.needs !== "collab" || collabOn);
}

/**
 * Where the help folder may sit, from any directory above the code that reads it: the repository, the installed
 * package, or the folder copied beside the app (apps/api/Dockerfile).
 */
export const HELP_ROOT_PLACES = [
  "packages/shared/help",
  "node_modules/@simplesurface/shared/help",
] as const;

/** Every help folder holds this page; it is checked so an unrelated `help` folder is passed over. */
export const HELP_MARKER = "01-what-simplesurface-is.md";

/**
 * The help folder: walking up from `start`, the first place (HELP_ROOT_PLACES, in order at each level) that holds
 * HELP_MARKER. Null when none does. `exists` is the caller's file system.
 *
 *   locally  apps/web (next build), apps/api/src/moe-next or apps/api/dist/moe-next → <repo>/packages/shared/help
 *   image    /app/dist/moe-next → /app/packages/shared/help (apps/api/Dockerfile copies it there)
 */
export function findHelpRoot(start: string, exists: (path: string) => boolean): string | null {
  let dir = start.replace(/[\\/]+$/, "");
  for (;;) {
    for (const place of HELP_ROOT_PLACES) {
      const root = `${dir}/${place}`;
      if (exists(`${root}/${HELP_MARKER}`)) return root;
    }
    const up = dir.replace(/[\\/][^\\/]*$/, "");
    if (!up || up === dir) return null;
    dir = up;
  }
}

export * from "./retrieve.js";
export * from "./releases.js";
export * from "./publish.js";
export * from "./drift.js";
export * from "./questions.js";
