/**
 * /library/<slug> — one published Library publication (Library pilot). Server-rendered and indexable: its own canonical
 * address on the marketing host, in the sitemap, open to search engines in robots.txt there only (lib/seo.ts), with
 * Article structured data and its own preview picture (./preview-image: the deck's first page).
 *
 * What a search engine and a reader without scripts get: the title, the one-line finding, the summary, and the deck's
 * slide titles and the workbook's sheets. In the browser, the reader (components/library/publication-reader.tsx):
 * move through the slides, open any figure's source, read the workbook, and "Open in Simplesurface" per item.
 *
 * Unknown or unpublished: a 404. Re-read from the API at most once a minute.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/marketing/site-chrome";
import { PublicationReader } from "@/components/library/publication-reader";
import { readPublication, type LibraryPublication } from "@/lib/library";
import { canonicalUrl, publicPageMetadata } from "@/lib/seo";
import { jsonLdScript } from "@/lib/structured-data";

export const revalidate = 60;

type Props = { params: Promise<{ slug: string }> };

const dateLine = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** The page's description: the finding, then what the page offers (search results show about 155 characters). */
function description(p: LibraryPublication): string {
  const tail =
    " Every figure links to its source. Read free, or open your own copy in Simplesurface.";
  const room = 300 - tail.length;
  const finding =
    p.finding.length > room ? `${p.finding.slice(0, room - 1).trimEnd()}…` : p.finding;
  return `${finding}${tail}`;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const p = await readPublication(slug);
  if (!p) return { title: "Not found — Simplesurface", robots: { index: false, follow: false } };
  const path = `/library/${p.slug}`;
  const base = publicPageMetadata({
    title: `${p.title} — Simplesurface Library`,
    description: description(p),
    path,
  });
  // The picture on the marketing host's own address (share-image lesson, #1247: the app host's robots.txt keeps
  // LinkedIn out).
  const image = {
    url: `${canonicalUrl(path)}/preview-image`,
    width: 1200,
    height: 630,
    alt: p.title,
  };
  return {
    ...base,
    robots: { index: true, follow: true },
    openGraph: {
      ...base.openGraph,
      type: "article",
      publishedTime: p.firstPublishedAt,
      modifiedTime: p.publishedAt,
      section: p.topic || undefined,
      images: [image],
    },
    twitter: { ...base.twitter, images: [image] },
  };
}

function articleJsonLd(p: LibraryPublication) {
  const url = canonicalUrl(`/library/${p.slug}`);
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: p.title,
    description: p.finding,
    abstract: p.summary || p.finding,
    datePublished: p.firstPublishedAt,
    dateModified: p.publishedAt,
    ...(p.topic ? { articleSection: p.topic, keywords: p.topic } : {}),
    mainEntityOfPage: url,
    url,
    image: `${url}/preview-image`,
    isAccessibleForFree: true,
    author: { "@type": "Organization", name: "Simplesurface", url: canonicalUrl("/") },
    publisher: { "@type": "Organization", name: "Simplesurface", url: canonicalUrl("/") },
  };
}

export default async function LibraryPublicationPage({ params }: Props) {
  const { slug } = await params;
  const p = await readPublication(slug);
  if (!p) notFound();
  const deck = p.items.find((i) => i.role === "deck");
  const workbook = p.items.find((i) => i.role === "workbook");

  return (
    <article className="px-5 pb-14 pt-10 md:px-8 md:pb-[80px] md:pt-[60px]">
      <script
        type="application/ld+json"
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: jsonLdScript(articleJsonLd(p)) }}
      />
      <div className="mx-auto max-w-[980px]">
        <PageHeader
          kicker={p.topic ? `Library · ${p.topic}` : "Library"}
          title={p.title}
          standfirst={p.finding}
          meta={`Published ${dateLine(p.firstPublishedAt)}${
            p.edition > 1 ? ` · Edition ${p.edition}, ${dateLine(p.publishedAt)}` : ""
          }`}
        />
        {p.summary ? (
          <p className="-mt-4 mb-8 max-w-[680px] text-[16px] leading-[1.6] text-ink-dark md:-mt-6">
            {p.summary}
          </p>
        ) : null}

        <PublicationReader publication={p} />

        <p className="mt-6 max-w-[680px] text-[13px] leading-[1.55] text-ink-medium">
          Reading is free. Opening your own copy is free too: change any figure or cell, add your
          own sources, and take it further. Only asking the assistant to do work for you costs.
        </p>

        <section className="mt-12 grid gap-10 border-t border-paper-parchment/70 pt-8 md:grid-cols-2">
          {deck?.outline?.length ? (
            <div>
              <h2 className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-medium">
                In the deck
              </h2>
              <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[15px] leading-[1.5] text-ink-dark">
                {deck.outline.filter(Boolean).map((t, k) => (
                  <li key={k}>{t}</li>
                ))}
              </ol>
            </div>
          ) : null}
          {workbook?.sheets?.length ? (
            <div>
              <h2 className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-medium">
                In the workbook
              </h2>
              <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[15px] leading-[1.5] text-ink-dark">
                {workbook.sheets.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>

        <nav aria-label="More" className="mt-12 border-t border-paper-parchment pt-6">
          <Link
            href="/library"
            className="py-2 font-mono text-[12px] uppercase tracking-[0.12em] text-ink-medium no-underline hover:text-ink-black"
          >
            &larr; The Library
          </Link>
        </nav>
      </div>
    </article>
  );
}
