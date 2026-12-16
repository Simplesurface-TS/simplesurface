/**
 * Docs index (Server Component, static): the help pages in packages/shared/help, grouped under the app's help
 * headings (lib/public-docs.ts). The same files the app's /help shows and Moe answers from, so the docs change
 * whenever the product's help does.
 */

import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/marketing/site-chrome";
import { DOCS_INDEX_DESCRIPTION, DOCS_INDEX_TITLE, publicDocGroups } from "@/lib/public-docs";
import { publicPageMetadata } from "@/lib/seo";

export const dynamic = "force-static";

export const metadata: Metadata = publicPageMetadata({
  title: DOCS_INDEX_TITLE,
  description: DOCS_INDEX_DESCRIPTION,
  path: "/docs",
});

export default function DocsIndexPage() {
  return (
    <section className="px-5 pb-14 pt-10 md:px-8 md:pb-[80px] md:pt-[60px]">
      <div className="mx-auto max-w-[760px]">
        <PageHeader
          kicker="Docs"
          title="How Simplesurface works"
          standfirst="Simplesurface is an AI-native workspace for analyst work in real DOCX, XLSX, and PPTX files, in your browser. Nothing is converted, and the formatting survives."
        />

        <div className="flex flex-col gap-10">
          {publicDocGroups().map((group) => (
            <section
              key={group.name}
              className="border-t border-paper-parchment/70 pt-7"
              data-testid="docs-group"
            >
              <h2 className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-medium">
                {group.name}
              </h2>
              <ul className="mt-4 flex list-none flex-col gap-5 p-0">
                {group.docs.map((doc) => (
                  <li key={doc.slug}>
                    <Link
                      href={`/docs/${doc.slug}`}
                      className="font-display text-[18px] tracking-[-0.005em] text-ink-black no-underline transition-colors hover:text-accent-amber-dark md:text-[20px]"
                    >
                      {doc.title}
                    </Link>
                    {doc.summary ? (
                      <p className="mt-1 max-w-[600px] text-[15px] leading-[1.55] text-ink-medium">
                        {doc.summary}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </section>
  );
}
