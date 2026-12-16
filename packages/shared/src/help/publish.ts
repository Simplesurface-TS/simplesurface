/**
 * Where the help pages are published besides the app's /help (docs system, 23 Nov; docs/DOCS-SYSTEM.md): the public
 * /docs, the address Moe links, and the docs list in the repository's README. All three come from the same files.
 */
import type { HelpPage } from "./index.js";

/** A page is on the public /docs unless it is only listed while a switch is on (`needs: collab`). */
export function isPublicHelpPage(page: Pick<HelpPage, "needs">): boolean {
  return page.needs !== "collab";
}

/** The address of a page to link: /docs/<slug> when it is public, the app's /help/<slug> when it is not. */
export function helpDocsPath(page: Pick<HelpPage, "slug" | "needs">): string {
  return isPublicHelpPage(page) ? `/docs/${page.slug}` : `/help/${page.slug}`;
}

/** The README's generated docs list sits between these two lines. */
export const HELP_README_START =
  "<!-- help-docs:start (written by `pnpm help:readme` from packages/shared/help; edit the pages, not this list) -->";
export const HELP_README_END = "<!-- help-docs:end -->";

/**
 * The README's docs list: one heading per group, in page order, each page linked to its file with its summary. A page
 * shown only while a switch is on says so.
 */
export function helpReadmeList(
  files: readonly { file: string; page: HelpPage }[],
  dir = "packages/shared/help"
): string {
  const out: string[] = [];
  let group: string | null = null;
  for (const { file, page } of files) {
    if (page.group !== group) {
      if (group !== null) out.push("");
      out.push(`### ${page.group}`, "");
      group = page.group;
    }
    const note = isPublicHelpPage(page) ? "" : " (in the app while working with colleagues is on)";
    out.push(`- [${page.title}](${dir}/${file})${page.summary ? ` — ${page.summary}` : ""}${note}`);
  }
  return out.join("\n");
}

/** The README with its docs list replaced. Throws when the README has no markers, so a lost list is noticed. */
export function withHelpReadmeList(readme: string, list: string): string {
  const a = readme.indexOf(HELP_README_START);
  const b = readme.indexOf(HELP_README_END);
  if (a < 0 || b < a) throw new Error("README.md has no help-docs markers");
  return `${readme.slice(0, a + HELP_README_START.length)}\n\n${list}\n\n${readme.slice(b)}`;
}
