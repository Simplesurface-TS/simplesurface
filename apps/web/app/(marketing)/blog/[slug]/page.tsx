/**
 * Blog post page (Server Component). Renders one published post from
 * the unified content engine: mono meta row, display title, optional
 * cover, sanitized body, back link. `params` is a Promise in Next 15.
 */

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/marketing/site-chrome";
import { SafeHtml } from "@/components/marketing/SafeHtml";
import { getContentDetail, resolveContentImageUrl } from "@/lib/marketing-content";

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = await getContentDetail("post", slug);
  if (!post) return { title: "Post not found — Simplesurface" };

  const title = post.seoTitle || post.title;
  const description = post.seoDescription || post.excerpt || undefined;
  const cover = resolveContentImageUrl(post.coverImageUrl);

  return {
    title: `${title} — Simplesurface`,
    description,
    openGraph: {
      title,
      description,
      type: "article",
      ...(cover ? { images: [cover] } : {}),
    },
  };
}

export default async function BlogPostPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const post = await getContentDetail("post", slug);
  if (!post) notFound();

  const cover = resolveContentImageUrl(post.coverImageUrl);
  const dateline = post.publishedAt ? formatDate(post.publishedAt) : null;

  return (
    <article className="pt-[60px] pb-[80px] px-8">
      <div className="max-w-[760px] mx-auto">
        <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-light mb-6">
          <Link href="/blog" className="hover:text-ink-medium transition-colors no-underline">
            Blog
          </Link>
          {dateline && (
            <>
              <span className="mx-2 text-ink-light/50">/</span>
              <span>{dateline}</span>
            </>
          )}
        </div>

        <PageHeader kicker="Launch" title={post.title} standfirst={post.excerpt ?? undefined} />

        {cover && (
          <img
            src={cover}
            alt=""
            className="mb-10 w-full rounded-md border border-paper-parchment object-cover"
          />
        )}

        <SafeHtml html={post.bodyHtml} />

        <p className="mt-12 border-t border-paper-parchment pt-5 font-mono text-[10px] tracking-[0.16em] uppercase text-ink-light">
          <span className="text-ink-medium">Simplesurface</span>
          <span className="mx-2 text-ink-light/50">·</span>
          <span className="text-accent-salmon">Ed.&nbsp;III</span>
          {dateline && (
            <>
              <span className="mx-2 text-ink-light/50">·</span>
              {dateline}
            </>
          )}
          <span className="mx-2 text-ink-light/50">·</span>
          Live from Bengaluru
        </p>

        <div className="mt-10">
          <Link
            href="/blog"
            className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-medium no-underline transition-colors hover:text-ink-dark"
          >
            &larr; Back to blog
          </Link>
        </div>
      </div>
    </article>
  );
}
