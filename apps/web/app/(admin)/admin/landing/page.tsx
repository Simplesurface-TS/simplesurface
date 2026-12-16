"use client";

/**
 * /admin/landing — entry point for in-situ landing copy editing.
 *
 * Editing happens on the marketing page itself (`simplesurface.ai/?edit=1`).
 * Every wrapped string on that page becomes a click-to-edit target
 * once the page detects:
 *   - `?edit=1` in the URL, AND
 *   - `/admin/me` returns `{ isAdmin: true }`.
 *
 * The admin tab keeps two affordances:
 *   1. A button that opens the apex marketing page in edit mode.
 *      The button uses an absolute URL when NEXT_PUBLIC_MARKETING_URL
 *      is set (production), otherwise a relative path (local dev).
 *   2. A short reference card explaining the surface and edge cases
 *      (transient API outages, the public/admin write split, the
 *      audit log entry per edit).
 *
 * The previous form-based editor (a textarea per slug, grouped by
 * page region) is intentionally retired — Joshua's directive was
 * "in situ as much as possible", and an out-of-band form duplicated
 * the spatial reasoning that the live page already provides. The
 * audit log surface still shows every edit (action key
 * `admin.landing_copy.update`).
 */

import Link from "next/link";

/**
 * 2026-05-19 — hardcode the app host for the edit-mode link.
 *
 * The marketing landing renders at TWO hosts: `simplesurface.ai`
 * (the apex) and `app.simplesurface.ai/` (the same page, served
 * by the same Next.js app — Sprint 32 Wave C set this up). Clerk's
 * session cookie is scoped to the `app.` host, so visiting
 * `simplesurface.ai/?edit=1` shows the marketing page but the
 * `/admin/me` gate fails on the cross-host fetch — no edit
 * affordance.
 *
 * The fix: always send admins to the app host so the Clerk session
 * + the `/admin/me` check resolve in the same origin. A relative
 * `/?edit=1` would also work here (the admin tab lives at
 * `app.simplesurface.ai/admin/landing`, so the relative resolves
 * to the right host) — but hardcoding the absolute URL makes the
 * intent explicit and works even if a future refactor moves
 * `/admin` to a different host.
 *
 * Local dev: NEXT_PUBLIC_APP_URL is unset, so we fall back to
 * `/?edit=1`. That's a relative path from `/admin/landing`,
 * which resolves to `localhost:3000/?edit=1` — exactly what
 * the dev server serves.
 */
const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");

function buildEditHref(): string {
  return APP_URL ? `${APP_URL}/?edit=1` : "/?edit=1";
}

export default function AdminLandingPage() {
  const editHref = buildEditHref();

  return (
    <div className="p-8 space-y-6 max-w-3xl">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold text-gray-900">Landing copy</h1>
        <p className="text-sm text-gray-600 leading-relaxed">
          Edit body copy directly on the marketing landing page. Every wrapped string becomes a
          click-to-edit target when you open the landing with{" "}
          <code className="bg-gray-100 px-1 py-0.5 rounded text-xs">?edit=1</code> and your admin
          session is active.
        </p>
      </header>

      <Link
        href={editHref}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-2 px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700 text-sm font-medium"
      >
        Open landing in edit mode ↗
      </Link>

      {/* Content Studio launcher — the out-of-band authoring surface for
          the rest of the marketing content engine (blog, docs, legal,
          standalone pages like pricing). Separate from the in-situ
          landing-copy editor above because these are full documents, not
          single inline strings. */}
      <Link
        href="/admin/landing/content"
        className="block bg-white border border-gray-200 rounded-md p-5 hover:border-gray-300 hover:shadow-sm transition-colors"
      >
        <h2 className="font-semibold text-gray-900">Content Studio →</h2>
        <p className="mt-1 text-sm text-gray-600 leading-relaxed">
          Author and publish blog posts, docs, legal pages and standalone pages (e.g. pricing).
          Rich-text body, cover images, tags and SEO, with draft/publish control.
        </p>
      </Link>

      <div className="bg-white border border-gray-200 rounded-md p-5 space-y-3 text-sm text-gray-700">
        <h2 className="font-semibold text-gray-900">How it works</h2>
        <ul className="space-y-2 list-disc list-inside text-[13px] leading-relaxed">
          <li>
            Click any text on the page to swap it for an inline editor. Enter to save
            (Cmd/Ctrl-Enter on textareas), Esc to cancel.
          </li>
          <li>
            Hero rotating phrases and pillar bullets show an{" "}
            <span className="italic">Edit list ✎</span> affordance — click it to edit all lines at
            once.
          </li>
          <li>
            Saves go through{" "}
            <code className="bg-gray-100 px-1 py-0.5 rounded text-[11px]">
              PUT /admin/landing/copy/:slug
            </code>{" "}
            and are audited via{" "}
            <code className="bg-gray-100 px-1 py-0.5 rounded text-[11px]">
              admin.landing_copy.update
            </code>
            . The Audit Log tab surfaces every change.
          </li>
          <li>
            Reset to default removes the override row — the page renders the hardcoded fallback on
            next load. Useful for reverting an experiment without remembering the original copy.
          </li>
          <li>
            Changes are visible to all visitors within ~10 seconds (the marketing page revalidates
            its data-cache tag on save).
          </li>
        </ul>
      </div>
    </div>
  );
}
