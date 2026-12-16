/**
 * Marketing content client — the web side of the unified content
 * engine (blog posts, docs, legal pages, standalone pages like
 * pricing). Mirrors the landing-copy data flow:
 *
 *   - Public reads go through the cached API (`GET /content/:kind`,
 *     `GET /content/:kind/:slug`) from Server Components, tagged so the
 *     admin save path can `revalidateTag('marketing-content')` to
 *     publish edits within seconds. A transient API outage fails safe
 *     to an empty list / null detail — the route renders an empty
 *     state, never a 500.
 *   - Admin writes go through `apiFetch` (Clerk-authenticated) against
 *     the audited `/admin/content/*` routes. Those live in
 *     `marketing-content-admin.ts` so Server Components never pull the
 *     client write helpers into their bundle.
 *
 * The API gates published-vs-draft at the DB (RLS): the public routes
 * only ever return published, non-deleted rows, so the web layer never
 * has to filter status itself.
 */

import { API_URL } from "@/lib/api";

export type MarketingContentKind = "post" | "doc" | "legal" | "page";

export const MARKETING_CONTENT_KINDS: readonly MarketingContentKind[] = [
  "post",
  "doc",
  "legal",
  "page",
];

/** Light projection returned by the list endpoint (no body). */
export interface MarketingContentListItem {
  id: string;
  kind: MarketingContentKind;
  slug: string;
  title: string;
  excerpt: string | null;
  coverImageUrl: string | null;
  tags: string[];
  publishedAt: string | null;
  docGroup: string | null;
  sortOrder: number;
}

/** Full detail returned by the slug endpoint (adds the rendered body). */
export interface MarketingContentDetail extends MarketingContentListItem {
  bodyHtml: string;
  seoTitle: string | null;
  seoDescription: string | null;
}

/** Cache tag for the whole content surface. */
export const MARKETING_CONTENT_TAG = "marketing-content";

/**
 * Resolve a stored content image URL to something the browser can
 * load. Cover/inline images are served by the API's public proxy as a
 * relative `/content-images/:id` path; the web app runs on a different
 * origin, so we prefix the API base. Absolute URLs pass through.
 */
export function resolveContentImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^https?:\/\//.test(url)) return url;
  return `${API_URL}${url}`;
}

/**
 * Fetch the published list for a kind. Server-Component only (uses the
 * Next data cache via `next.tags`). Fails safe to `[]`.
 */
export async function getContentList(
  kind: MarketingContentKind
): Promise<MarketingContentListItem[]> {
  try {
    const res = await fetch(`${API_URL}/content/${kind}`, {
      next: { tags: [MARKETING_CONTENT_TAG, `${MARKETING_CONTENT_TAG}:${kind}`], revalidate: 60 },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: MarketingContentListItem[] };
    return data.items ?? [];
  } catch {
    return [];
  }
}

/**
 * Fetch one published item by kind + slug. Server-Component only.
 * Returns `null` when absent (unpublished / wrong slug) or on a
 * transient API error — the caller renders a 404 / not-found state.
 */
export async function getContentDetail(
  kind: MarketingContentKind,
  slug: string
): Promise<MarketingContentDetail | null> {
  try {
    const res = await fetch(`${API_URL}/content/${kind}/${encodeURIComponent(slug)}`, {
      next: { tags: [MARKETING_CONTENT_TAG, `${MARKETING_CONTENT_TAG}:${kind}`], revalidate: 60 },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { item?: MarketingContentDetail };
    return data.item ?? null;
  } catch {
    return null;
  }
}
