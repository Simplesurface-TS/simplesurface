/**
 * One docs page (Server Component, static): a help page from packages/shared/help (lib/public-docs.ts), stamped with
 * the day its text last changed and the live release that shipped it (docsStamp). Every published page is built at
 * build time and any other slug is a 404. `params` is a Promise in Next 15.
 */

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { DocsMarkdown } from "@/components/marketing/docs-markdown";
import { PageHeader } from "@/components/marketing/site-chrome";
import { docsStamp, docTitle, publicDoc, publicDocs } from "@/lib/public-docs";
import { publicPageMetadata } from "@/lib/seo";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return publicDocs().map((d) => ({ slug: d.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const doc = publicDoc((await params).slug);
  if (!doc) return { title: "Not found — Simplesurface" };
  return publicPageMetadata({
    title: docTitle(doc),
    description: doc.summary,
    path: `/docs/${doc.slug}`,
  });
}

const NAV_LINK =
  "font-mono text-[12px] uppercase tracking-[0.12em] text-ink-medium no-underline transition-colors hover:text-ink-black";

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const docs = publicDocs();
  const at = docs.findIndex((d) => d.slug === slug);
  const doc = docs[at];
  if (!doc) notFound();
  const next = docs[at + 1];

  return (
    <article className="px-5 pb-14 pt-10 md:px-8 md:pb-[80px] md:pt-[60px]">
      <div className="mx-auto max-w-[760px]">
        <PageHeader
          kicker={`Docs · ${doc.group}`}
          title={doc.title}
          standfirst={doc.summary || undefined}
          meta={docsStamp(doc) ?? undefined}
        />

        <DocsMarkdown source={doc.body} />

        <nav
          aria-label="More docs"
          className="mt-12 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-3 border-t border-paper-parchment pt-6"
        >
          <Link href="/docs" className={`${NAV_LINK} py-2`}>
            &larr; All docs
          </Link>
          {next ? (
            <Link href={`/docs/${next.slug}`} className={`${NAV_LINK} py-2`}>
              Next: {next.title} &rarr;
            </Link>
          ) : null}
        </nav>
      </div>
    </article>
  );
}
