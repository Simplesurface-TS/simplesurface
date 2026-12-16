/**
 * The public docs (simplesurface.ai/docs): the help pages in packages/shared/help, the same files the app's /help
 * shows and Moe answers from, so the docs change whenever the product's help does. Read at build time only (the docs
 * routes are static), through lib/help-content.ts.
 *
 * What a signed-out reader gets differs from the app's help in two ways:
 *   - a page that is only listed while a switch is on (`needs: collab`, working with colleagues) is left out, since
 *     the public site cannot know whether a reader's account has it;
 *   - links between help pages (/help/<slug>) point at /docs/<slug>; a link to a page that is left out becomes plain
 *     text;
 *   - a passage between `<!-- app-only -->` and `<!-- /app-only -->` is left out (29 Nov): words the app's help and Moe
 *     need that the public copy rules keep off the website (a button named with an internal term). Markdown renders
 *     the two comments as nothing in the app.
 */
import { isPublicHelpPage, releaseDay, type HelpPage } from "@simplesurface/shared/help";
import { helpPages, helpReleases } from "./help-content";

export interface PublicDoc {
  slug: string;
  title: string;
  group: string;
  /** One line: under the title on the index, and the page's meta description. */
  summary: string;
  /** `YYYY-MM-DD` from the help file's `updated:` line, when it has one. */
  updated: string | null;
  /**
   * The live release this text shipped in (`live-YYYY-MM-DD`, packages/shared/help/releases.json); null while it has
   * not shipped (a staging build of a page edited since its last release).
   */
  release: string | null;
  /** Markdown, with help links pointing at /docs. */
  body: string;
}

/** Why a help page is not published; null when it is. */
export function skipReason(page: Pick<HelpPage, "needs">): string | null {
  if (!isPublicHelpPage(page))
    return "shown in the app only while working with colleagues is switched on";
  return null;
}

/** A page's Markdown without its app-only passages (and the blank lines they leave). */
export function withoutAppOnly(markdown: string): string {
  return markdown
    .replace(/<!--\s*app-only\s*-->[\s\S]*?<!--\s*\/app-only\s*-->/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Help links to /docs links; a link to a page that is not published keeps its words and loses the link. */
export function toDocsLinks(markdown: string, published: ReadonlySet<string>): string {
  return markdown.replace(
    /\[([^\]]+)\]\(\/help(?:\/([a-z0-9-]+))?\)/g,
    (_all, text: string, slug: string | undefined) => {
      if (!slug) return `[${text}](/docs)`;
      return published.has(slug) ? `[${text}](/docs/${slug})` : text;
    }
  );
}

export function toPublicDocs(
  pages: readonly HelpPage[],
  releases: ReadonlyMap<string, string | null> = new Map()
): PublicDoc[] {
  const kept = pages.filter((p) => skipReason(p) === null);
  const published = new Set(kept.map((p) => p.slug));
  return kept.map((p) => ({
    slug: p.slug,
    title: p.title,
    group: p.group,
    summary: p.summary,
    updated: p.updated,
    release: releases.get(p.slug) ?? null,
    body: toDocsLinks(withoutAppOnly(p.body), published),
  }));
}

let cache: PublicDoc[] | null = null;

/** Every published docs page, in help-file order. */
export function publicDocs(): PublicDoc[] {
  if (!cache) cache = toPublicDocs(helpPages(), helpReleases());
  return cache;
}

export function publicDoc(slug: string): PublicDoc | null {
  return publicDocs().find((d) => d.slug === slug) ?? null;
}

/** The index: groups in the order their first page comes (the app's help headings), each with its pages. */
export function publicDocGroups(): { name: string; docs: PublicDoc[] }[] {
  const groups: { name: string; docs: PublicDoc[] }[] = [];
  for (const d of publicDocs()) {
    const g = groups.find((x) => x.name === d.group);
    if (g) g.docs.push(d);
    else groups.push({ name: d.group, docs: [d] });
  }
  return groups;
}

/** The latest `updated` day across the docs (the index page's last-modified date). */
export function publicDocsUpdated(): string | null {
  return (
    publicDocs()
      .map((d) => d.updated)
      .filter((d): d is string => d !== null)
      .sort()
      .at(-1) ?? null
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-11-23` → `23 Nov 2026`. */
export function docsDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${d} ${MONTHS[m! - 1]} ${y}`;
}

/**
 * The stamp under a docs page's title: the day its text last changed and the release that shipped it. Null when it has
 * neither. A page not yet in a release (a staging build) says so.
 */
export function docsStamp(doc: Pick<PublicDoc, "updated" | "release">): string | null {
  const parts: string[] = [];
  if (doc.updated) parts.push(`Updated ${docsDay(doc.updated)}`);
  if (doc.release) {
    const day = releaseDay(doc.release);
    parts.push(day ? `Shipped in the ${docsDay(day)} release` : `Shipped in ${doc.release}`);
  } else if (doc.updated) parts.push("Not in a release yet");
  return parts.length ? parts.join(" · ") : null;
}

export const DOCS_INDEX_TITLE = "Docs — Simplesurface";
export const DOCS_INDEX_DESCRIPTION =
  "A quick tour of the workspace: research, the simpledoc, decks, the canvas, and DOCX and XLSX files.";

export const docTitle = (doc: Pick<PublicDoc, "title">): string =>
  `${doc.title} — Simplesurface Docs`;
