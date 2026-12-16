/**
 * Help (Comms): one help page, from packages/shared/help/NN-<slug>.md. Static: every page is built at build time and any
 * other slug is a 404. `params` is a Promise in Next 15.
 */

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CollabOnly, HelpMarkdown, NOT_SWITCHED_ON } from "@/components/help/help-body";
import { helpPage, helpPages } from "@/lib/help-content";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return helpPages().map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const page = helpPage((await params).slug);
  return { title: `${page?.title ?? "Help"} · Simplesurface` };
}

export default async function HelpPage({ params }: { params: Promise<{ slug: string }> }) {
  const page = helpPage((await params).slug);
  if (!page) notFound();
  return (
    <div className="min-h-full bg-paper-cream">
      <main className="mx-auto max-w-[720px] px-5 py-8 md:px-8">
        <Link
          href="/help"
          className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-medium no-underline hover:text-ink-dark"
        >
          &larr; Help · {page.group}
        </Link>
        <h1 className="mb-6 mt-3 font-display text-2xl text-ink-black">{page.title}</h1>
        <CollabOnly
          needs={page.needs}
          fallback={<p className="text-[14.5px] text-ink-dark">{NOT_SWITCHED_ON}</p>}
        >
          <HelpMarkdown source={page.body} />
        </CollabOnly>
      </main>
    </div>
  );
}
