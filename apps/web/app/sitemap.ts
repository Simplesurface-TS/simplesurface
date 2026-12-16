/**
 * /sitemap.xml: every page a search engine should know (23 Nov 2026 audit: it listed the home page only). Home,
 * pricing, the docs index and each docs page, the legal pages, and the Library: its index and each published
 * publication (read from the API at most once a minute, lib/library.ts readPublications, and left out if the API can't
 * be reached). /blog is retired and stays out.
 *
 * Drawn when it is asked for, never at build (as /library since 27 Nov): prerendered, it was the build's own copy, read
 * before a new publication existed (or with the API out of reach), so a piece published after a deploy stayed out of
 * the sitemap until the next one.
 *
 * Last-modified dates: a docs page's is its help file's `updated:` day, the index's is the latest of those, a legal
 * page's is its "Last updated" day. The home page and pricing change with most releases and carry no date of their
 * own, so theirs is the day this build was made (stamped at build in next.config.ts, not each request's time).
 */
import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { LEGAL_DOCUMENTS } from "@/lib/legal";
import { readPublications } from "@/lib/library";
import { publicDocs, publicDocsUpdated } from "@/lib/public-docs";
import { canonicalUrl, legalDate } from "@/lib/seo";

const day = (value: string | null): Date | undefined =>
  value ? new Date(`${value}T00:00:00Z`) : undefined;

/** When this build was made (next.config.ts `env`): the release's own date for the pages that carry none. */
function builtAt(): Date {
  const at = process.env.SITEMAP_BUILT_AT ? new Date(process.env.SITEMAP_BUILT_AT) : null;
  return at && !Number.isNaN(at.getTime()) ? at : new Date();
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const built = builtAt();
  const publications = await readPublications();
  const latest = publications[0]?.publishedAt;
  return [
    { url: `${canonicalUrl("/")}/`, lastModified: built },
    { url: canonicalUrl("/pricing"), lastModified: built },
    { url: canonicalUrl("/docs"), lastModified: day(publicDocsUpdated()) },
    ...publicDocs().map((d) => ({
      url: canonicalUrl(`/docs/${d.slug}`),
      lastModified: day(d.updated),
    })),
    ...Object.values(LEGAL_DOCUMENTS).map((doc) => ({
      url: canonicalUrl(`/legal/${doc.slug}`),
      lastModified: legalDate(doc.lastUpdated),
    })),
    { url: canonicalUrl("/library"), lastModified: latest ? new Date(latest) : built },
    ...publications.map((p) => ({
      url: canonicalUrl(`/library/${p.slug}`),
      lastModified: new Date(p.publishedAt),
    })),
  ];
}
