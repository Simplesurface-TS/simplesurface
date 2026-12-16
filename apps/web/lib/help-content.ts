/**
 * Help pages (Comms): read from packages/shared/help/*.md, the one copy Moe reads too (apps/api/src/moe-next/help.ts),
 * so they are edited without code. The file format and its parser are shared (@simplesurface/shared/help). Read at
 * build time only: the help routes are static (generateStaticParams).
 */

import fs from "node:fs";
import path from "node:path";
import {
  findHelpRoot,
  HELP_FILE,
  HELP_RELEASES_FILE,
  helpReleaseOf,
  parseHelpReleases,
  readHelpPages,
  type HelpPage,
} from "@simplesurface/shared/help";

export { parseHelpPage } from "@simplesurface/shared/help";

/** The shared help folder, found walking up from the web app (next build runs in apps/web). */
function helpDir(): string {
  const dir = findHelpRoot(process.cwd(), fs.existsSync);
  if (!dir) throw new Error("The help pages were not found (packages/shared/help)");
  return dir;
}

let cache: HelpPage[] | null = null;

/** Every help page, in file order. */
export function helpPages(): HelpPage[] {
  if (!cache) {
    const dir = helpDir();
    cache = readHelpPages(fs.readdirSync(dir), (f) => fs.readFileSync(path.join(dir, f), "utf8"));
  }
  return cache;
}

let releases: Map<string, string | null> | null = null;

/**
 * The release each page's text shipped to live in (shared help/releases.ts): by slug, null for a page whose text no
 * release has stamped yet (edited on staging since). Read from releases.json beside the pages; none when it is missing.
 */
export function helpReleases(): ReadonlyMap<string, string | null> {
  if (!releases) {
    const dir = helpDir();
    const file = path.join(dir, HELP_RELEASES_FILE);
    const stamps = fs.existsSync(file) ? parseHelpReleases(fs.readFileSync(file, "utf8")) : {};
    releases = new Map(
      fs
        .readdirSync(dir)
        .filter((f) => HELP_FILE.test(f))
        .map((f) => {
          const slug = HELP_FILE.exec(f)![1]!;
          return [slug, helpReleaseOf(slug, fs.readFileSync(path.join(dir, f), "utf8"), stamps)];
        })
    );
  }
  return releases;
}

export function helpPage(slug: string): HelpPage | null {
  return helpPages().find((p) => p.slug === slug) ?? null;
}

/** The index: groups in the order their first page comes, each with its pages. */
export function helpGroups(): { name: string; pages: HelpPage[] }[] {
  const groups: { name: string; pages: HelpPage[] }[] = [];
  for (const p of helpPages()) {
    const g = groups.find((x) => x.name === p.group);
    if (g) g.pages.push(p);
    else groups.push({ name: p.group, pages: [p] });
  }
  return groups;
}
