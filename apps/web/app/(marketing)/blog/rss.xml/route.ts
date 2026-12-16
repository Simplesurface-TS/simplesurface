/**
 * RSS 2.0 feed for the blog. GET route handler returning
 * `application/rss+xml`, built from the published post list. Mirrors
 * the data layer's cache window (the helper already tags
 * marketing-content, so an admin publish invalidates this too); the
 * 300s revalidate is the belt-and-braces ceiling.
 */

import { getContentList } from "@/lib/marketing-content";

export const revalidate = 300;

const BASE_URL =
  process.env.NEXT_PUBLIC_MARKETING_URL?.replace(/\/$/, "") || "https://simplesurface.ai";

/** Escape the five XML predefined entities for text/attribute content. */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function GET() {
  const posts = await getContentList("post");

  const items = posts
    .map((post) => {
      const link = `${BASE_URL}/blog/${post.slug}`;
      const pubDate = post.publishedAt ? new Date(post.publishedAt).toUTCString() : "";
      return [
        "    <item>",
        `      <title>${escapeXml(post.title)}</title>`,
        `      <link>${escapeXml(link)}</link>`,
        `      <guid isPermaLink="true">${escapeXml(link)}</guid>`,
        pubDate ? `      <pubDate>${pubDate}</pubDate>` : "",
        `      <description>${escapeXml(post.excerpt || "")}</description>`,
        "    </item>",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Simplesurface Blog</title>
    <link>${escapeXml(`${BASE_URL}/blog`)}</link>
    <description>Notes on AI-native research, documents and the analyst workflow from the Simplesurface team.</description>
${items}
  </channel>
</rss>`;

  return new Response(xml, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
  });
}
