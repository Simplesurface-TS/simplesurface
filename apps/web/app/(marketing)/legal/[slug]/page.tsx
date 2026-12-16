/**
 * Legal pages (Server Component): /legal/terms and /legal/privacy
 * (launch blocker 3). Rendered from ONE source file each
 * (lib/legal/terms.ts, lib/legal/privacy.ts), the same files the apex
 * home's Terms / Privacy panels render, so the two never disagree. The
 * old Content Studio "legal" rows are no longer read here. Any other
 * slug is a 404. `params` is a Promise in Next 15.
 */

import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { LegalDocumentBody } from "@/components/marketing/legal-document";
import { PageHeader } from "@/components/marketing/site-chrome";
import { LEGAL_DOCUMENTS, getLegalDocument } from "@/lib/legal";
import { publicPageMetadata } from "@/lib/seo";

export function generateStaticParams() {
  return Object.keys(LEGAL_DOCUMENTS).map((slug) => ({ slug }));
}

export const dynamicParams = false;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const doc = getLegalDocument(slug);
  if (!doc) return { title: "Not found — Simplesurface" };
  return publicPageMetadata({
    title: `${doc.title} — Simplesurface`,
    description: doc.summary,
    path: `/legal/${doc.slug}`,
  });
}

export default async function LegalPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const doc = getLegalDocument(slug);
  if (!doc) notFound();

  return (
    <article className="pt-10 pb-14 px-5 md:pt-[60px] md:pb-[80px] md:px-8">
      <div className="max-w-[760px] mx-auto">
        <PageHeader kicker="Legal" title={doc.title} standfirst={doc.standfirst} />
        <LegalDocumentBody doc={doc} />
      </div>
    </article>
  );
}
