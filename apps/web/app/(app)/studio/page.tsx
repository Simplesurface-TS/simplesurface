/**
 * `/studio` route — Sprint 35 Phase C redirect shim.
 *
 * Pre-35C this page rendered <StudioHome> directly. With Sprint 35
 * Phase C the Studio surface folded into the MoePanel as a Studio
 * tab; we keep the route file so any bookmark / sidebar Link / API
 * response carrying the legacy /studio path still resolves, but it
 * now 302-redirects with a one-shot URL param the workspace page's
 * URL-param consumer reads on mount.
 *
 * Redirect target is `/dashboard?moe=studio` rather than `/?moe=…`
 * because `/` is the marketing landing for unauthenticated users;
 * `/dashboard` is the canonical authenticated entry surface and is
 * gated by clerkMiddleware. If the user has no workspace open yet,
 * they pick one from the dashboard list (the MoePanel only mounts
 * inside `/workspace/[id]`, which is where the URL-param consumer
 * actually runs). A stale `/studio` bookmark from a non-workspace
 * context therefore lands the user on the dashboard without
 * silently swallowing the intent — they can click into a workspace
 * and the next page navigation will pick up the carried params.
 *
 * Removing the route folder is a follow-up cleanup task; keeping it
 * for one release ensures we don't 404 on stale bookmarks during the
 * transition.
 *
 * Spec: docs/MOE_CONTAINER_STRATEGY.md
 */

import { redirect } from "next/navigation";

export default function StudioPage() {
  redirect("/dashboard?moe=studio");
}
