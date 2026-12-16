/**
 * /library — the public Library's index (Library pilot): every published publication, newest first, each with its
 * finding and what it holds. Server-rendered and indexable on the marketing host (robots.txt opens it there only).
 *
 * Rendered when it is asked for, never at build (walk 27 Nov: the index said "The first publications are on their way"
 * while a piece was public). Prerendered, the page was the build's own copy: read before anything was published (or with
 * the API out of reach) and served to the first visitor of every new server instance until it was redrawn behind them.
 * The publications are still read from the API at most once a minute (lib/library.ts readPublications), like the piece
 * pages, which have always been drawn on request.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { PageHeader } from "@/components/marketing/site-chrome";
import { itemsLine, readPublications } from "@/lib/library";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata({
  title: "Library — sourced decks, reports and workbooks | Simplesurface",
  description:
    "Free, sourced analysis you can read now: decks, reports and workbooks where every figure links to its source. Open any of them in Simplesurface to make it your own.",
  path: "/library",
});

export default async function LibraryIndexPage() {
  await connection();
  const pubs = await readPublications();
  return (
    <section className="px-5 pb-14 pt-10 md:px-8 md:pb-[80px] md:pt-[60px]">
      <div className="mx-auto max-w-[760px]">
        <PageHeader
          kicker="Library"
          title="Sourced work you can read, check and make your own"
          standfirst="Decks, reports and workbooks where every figure links to its source. Read them free; open any one in Simplesurface to change it."
        />
        {pubs.length ? (
          <ul className="flex list-none flex-col gap-8 p-0" data-testid="library-index">
            {pubs.map((p) => (
              <li key={p.slug} className="border-t border-paper-parchment/70 pt-6">
                <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-medium">
                  {[p.topic, itemsLine(p.items)].filter(Boolean).join(" · ")}
                </p>
                <Link
                  href={`/library/${p.slug}`}
                  className="mt-2 block font-display text-[20px] tracking-[-0.005em] text-ink-black no-underline transition-colors hover:text-accent-amber-dark md:text-[24px]"
                >
                  {p.title}
                </Link>
                <p className="mt-1.5 max-w-[640px] text-[15px] leading-[1.55] text-ink-dark">
                  {p.finding}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[15px] text-ink-medium">The first publications are on their way.</p>
        )}
      </div>
    </section>
  );
}
