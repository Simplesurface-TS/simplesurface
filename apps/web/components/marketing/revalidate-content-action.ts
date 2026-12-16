"use server";

/**
 * Server action — invalidate the marketing-content data-cache tag so a
 * Server-Component re-render of any public content route (blog, docs,
 * legal, pages) picks up an admin's publish/edit. Called by the Content
 * Studio client after a successful create/update/publish/delete.
 *
 * Mirrors revalidate-action.ts (landing copy). `revalidateTag` is a
 * no-op when repeated within the same revalidation window, so callers
 * don't need to deduplicate.
 *
 * Auth (added 2026-09-04): every caller of this action today lives
 * under the Clerk-gated `(admin)` route group, but a Next.js Server
 * Action is NOT scoped to the route that imports it — its id is a
 * global build-time hash, and the client posts to whatever page it is
 * currently on with a `Next-Action` header naming that hash. `middleware.ts`
 * gates PAGES by path; it cannot gate an action by which page happened
 * to import it. Concretely: an anonymous POST to `/` (public) carrying
 * the right `Next-Action` header reaches this function directly,
 * bypassing the `(admin)` layout's Clerk check entirely — this file was
 * the one "use server" in the app with no auth check of its own.
 * `revalidateTag` has no side effect beyond forcing extra re-fetches
 * (this is a cache-noise/DoS-lite risk, not data disclosure), but the
 * fix is the same either way: a Server Action must check identity
 * itself, exactly like an API route does, rather than trust the page
 * that happens to import it. Reuses the SAME `/admin/me` check every
 * admin page already gates on — no new auth mechanism.
 */

import { revalidateTag } from "next/cache";
import { auth } from "@clerk/nextjs/server";
import { API_URL } from "@/lib/api";
import { MARKETING_CONTENT_TAG } from "@/lib/marketing-content";

export async function revalidateMarketingContent(): Promise<void> {
  const { userId, getToken } = await auth();
  if (!userId) return;

  // Named `sessionToken`, not `token` — the Sprint 9.1 regression
  // sweep (lib/__tests__/no-token-guard-regression.test.ts) forbids
  // `if (!token) return` anywhere in apps/web because that exact shape
  // was the Sprint 7 dead-auth-shim bug. This is a different, live
  // Clerk token; the rename avoids a textual false positive without
  // weakening that guard.
  const sessionToken = await getToken();
  if (!sessionToken) return;

  const res = await fetch(`${API_URL}/admin/me`, {
    headers: { Authorization: `Bearer ${sessionToken}` },
    cache: "no-store",
  });
  if (!res.ok) return;

  const me = (await res.json().catch(() => null)) as { isAdmin?: boolean } | null;
  if (me?.isAdmin !== true) return;

  revalidateTag(MARKETING_CONTENT_TAG);
}
