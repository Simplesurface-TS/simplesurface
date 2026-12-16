/**
 * Blog index (Server Component). Lists every published post from the
 * unified content engine as an editorial card stack — cover, mono
 * dateline, display title, excerpt, mono tag chips. The (marketing)
 * layout supplies nav/footer/background; this page is the reading
 * column only.
 */

import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/marketing/site-chrome";
import { getContentList, resolveContentImageUrl } from "@/lib/marketing-content";

export const metadata: Metadata = {
  title: "Blog — Simplesurface",
  description: "Notes from us on building a human-first workspace.",
};

/** Render a published date as a mono dateline, e.g. "May 23, 2026". */
function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export default async function BlogIndexPage() {
  const posts = await getContentList("post");

  return (
    <section className="pt-[60px] pb-[80px] px-8">
      <div className="max-w-[760px] mx-auto">
        <PageHeader
          kicker="Blog"
          title="Dispatches"
          standfirst="Notes from us on building a human-first, LLM-in-the-loop workspace."
        />

        {posts.length === 0 ? (
          <p className="font-italic text-[18px] italic text-ink-medium">No posts yet.</p>
        ) : (
          <div className="flex flex-col">
            {posts.map((post) => {
              const cover = resolveContentImageUrl(post.coverImageUrl);
              return (
                <Link
                  key={post.id}
                  href={`/blog/${post.slug}`}
                  className="group block border-t border-paper-parchment/70 py-8 no-underline"
                >
                  {post.publishedAt && (
                    <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-light mb-3">
                      {formatDate(post.publishedAt)}
                    </div>
                  )}
                  <h2 className="font-display text-[26px] sm:text-[30px] leading-[1.15] tracking-[-0.015em] text-ink-black group-hover:text-accent-amber-dark transition-colors mb-3">
                    {post.title}
                  </h2>
                  {post.excerpt && (
                    <p className="text-[15.5px] leading-[1.6] text-ink-medium max-w-[600px] mb-4">
                      {post.excerpt}
                    </p>
                  )}
                  {cover && (
                    // Plain <img> (not next/image) so cover URLs from the
                    // API origin need no next.config remote-pattern entry.
                    <img
                      src={cover}
                      alt=""
                      loading="lazy"
                      className="aspect-[16/10] w-full max-w-[600px] rounded-md border border-paper-parchment object-cover mb-4"
                    />
                  )}
                  <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-accent-cobalt">
                    Read&nbsp;&rarr;
                  </span>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
