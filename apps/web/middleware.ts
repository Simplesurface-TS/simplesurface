/**
 * Next.js middleware — Sprint 7.
 *
 * Clerk's `clerkMiddleware()` gates every request that hits a
 * non-public route. The matcher below follows the Clerk docs'
 * "exclude static assets, include API + page routes" convention.
 *
 * Public routes:
 *   - `/`                       anonymous product front door on the apex;
 *                               signed-in users are bounced to dashboard
 *   - `/sign-in`, `/sign-up`    Clerk's own UI on the app host
 *   - `/onlyoffice-plugin/*`    OnlyOffice DS pulls plugin assets
 *                               with its own auth model; must not
 *                               sit behind Clerk
 *   - retired public routes     `/blog`, `/request-access`,
 *                               `/app-replica` stay public only long
 *                               enough for middleware to redirect them
 *                               (308 for a signed-out visitor) away from
 *                               the retired marketing surface
 *   - `/docs`, `/docs/<slug>`   the public docs: the help pages in
 *                               packages/shared/help (lib/public-docs.ts)
 *   - `/library`, `/library/<slug>`  the public Library: published publications,
 *                               read free and indexable on the apex
 *   - `/pricing`                live canonical pricing page — public on
 *                               every host and for both anon and signed-in
 *                               visitors (a signed-in visitor is a
 *                               prospective upgrader, not someone to bounce
 *                               to /dashboard)
 *   - `/sitemap.xml`,           public SEO metadata; robots.txt answers
 *     `/robots.txt`             per host (app/robots.ts)
 *
 * Before any of that: a request to `www.simplesurface.ai` is redirected
 * (308) to the same path and query on the apex, so the site has one
 * address.
 *   - metadata routes           `/icon`, `/apple-icon`, `/opengraph-image`,
 *                               `/twitter-image` — file-convention routes
 *                               with no file extension, so the matcher's
 *                               static-asset exclusion doesn't catch them;
 *                               they must be public so the favicon and
 *                               social cards render for anonymous visitors.
 *   - `/r/*`                    the doc-reader share surface (PR D,
 *                               doc-reader-share). Public by design —
 *                               §2's invariant is no auth wall in front
 *                               of reading, downloading, or sharing
 *                               onward. `/r/*` is NOT a root-or-retired
 *                               path, so the block above doesn't bounce
 *                               a signed-in visitor to /dashboard either
 *                               — a signed-in stranger and the sharer
 *                               both land on the same reader.
 *
 * Everything else — `/dashboard/*`, `/workspace/*`, `/admin/*`,
 * `/studio/*`, future app routes — is gated.
 */

import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { wwwRedirectTarget } from "@/lib/seo";
import {
  decideRootOrRetiredPathRoute,
  isGatedRootOrRetiredPath,
  normalizeRequestHost,
  signedInRootRedirect,
} from "@/lib/public-demo-host";

const isPublicRoute = createRouteMatcher([
  "/",
  "/app-replica(.*)",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/onlyoffice-plugin(.*)",
  // Public marketing content surface (blog / docs / pricing / legal).
  // /legal/terms and /legal/privacy are live pages (launch blocker 3).
  "/blog(.*)",
  "/docs(.*)",
  "/pricing",
  "/legal(.*)",
  // The public Library (pilot): published decks, reports and workbooks anyone reads free, indexable on the apex. Only
  // /library and /library/<slug>…: "/library(.*)" would also match any path that starts with "library".
  "/library",
  "/library/(.*)",
  "/sitemap.xml",
  "/robots.txt",
  // The PWA manifest (public/manifest.json, linked from app/layout.tsx metadata). Browsers fetch it without
  // cookies, so behind Clerk it 404'd on every page load (Home v3 re-walk).
  "/manifest.json",
  // Retired soft beta-gate email-capture page. Signup is now fully
  // open self-serve ("Start free" → Clerk /sign-up), so nothing links
  // here anymore, but the page stays public + reachable by direct URL
  // as a fallback contact path.
  "/request-access(.*)",
  // CSP violation sink (report-only rollout). Browsers POST violation
  // reports without credentials, so this must not sit behind Clerk —
  // a gated route would 401 every report. See app/api/csp-report.
  "/api/csp-report(.*)",
  // Metadata file-convention routes (favicon + social cards).
  "/icon",
  "/apple-icon",
  "/opengraph-image",
  "/twitter-image",
  // Doc-reader share links (PR D, doc-reader-share). Public — the
  // reader never gates reading/downloading/sharing onward. Only /r/<token>:
  // "/r(.*)" also matched any path starting with "r" (/reports, /research).
  "/r/(.*)",
  // Workspace invite links (API migration 0144). Only /join/<token>, which keeps the token for this tab and moves on
  // to /join, gated like every app page: the token never has to survive Clerk's sign-in or sign-up redirect in a URL.
  "/join/(.*)",
  // Visual review surface for the simple.data pane. The page has always
  // documented itself as "Public, authentication-free" but was never added
  // here, so it redirected to Clerk hosted sign-in like any gated route.
  // That is why the simple.data UI could not be reviewed without a signed-in
  // session throughout the FRED sprint — Clerk's production keys reject
  // localhost and the raw *.run.app origins outright, so a signed-in session
  // on app.simplesurface.ai was the only way to see it at all.
  //
  // Exposure is layout only, and deliberately so. The page mounts the REAL
  // <SimpleDataPane /> (its docblock still says "mock" — stale), which fetches
  // from the API service at /api/data/*. Those routes are gated inside the
  // Fastify plugin itself (`addHook("onRequest", fastify.authenticate)` at the
  // top of routes/data/index.ts, covering every route in the scope including
  // the FRED escape hatch), NOT by this middleware. So an anonymous visitor
  // renders the shell and empty/error states while every data call 401s — and
  // our FRED API key stays unreachable.
  //
  // Practical consequence: this makes chrome, layout, theming, responsive
  // behaviour and empty states reviewable without a session. Reviewing real
  // results still needs one. Approved by Joshua 2026-08-23.
  "/simple-data-preview(.*)",
]);

export default clerkMiddleware(async (auth, req) => {
  const host = normalizeRequestHost(
    req.headers.get("x-forwarded-host") ??
      req.headers.get("x-vercel-forwarded-host") ??
      req.headers.get("host")
  );
  const pathname = req.nextUrl.pathname;

  // One address for the site: www → apex, same path and query, permanently.
  const apexUrl = wwwRedirectTarget(host, pathname, req.nextUrl.search);
  if (apexUrl) return NextResponse.redirect(apexUrl, 308);

  if (isGatedRootOrRetiredPath(host, pathname)) {
    const { userId } = await auth();
    const route = decideRootOrRetiredPathRoute(host, pathname, !!userId);
    if (route.action === "redirect") {
      return NextResponse.redirect(route.url, route.permanent ? 308 : 307);
    }
    return;
  }

  // Home v3 walk S6 — `/` on every other host: a signed-in visitor goes to Home before anything paints.
  if (pathname === "/") {
    const { userId } = await auth();
    const target = signedInRootRedirect(pathname, !!userId);
    if (target) {
      const url = req.nextUrl.clone();
      url.pathname = target;
      url.search = "";
      return NextResponse.redirect(url);
    }
    return;
  }

  // Public self-serve signup (launch, 2026-06): the former apex
  // beta-gate host-guard (which bounced `simplesurface.ai/sign-up` →
  // `/request-access`) is removed. `/sign-up` is public on every host
  // now, so anyone can create an account and get the trial.
  if (isPublicRoute(req)) return;
  // `auth.protect()` throws a redirect (to the configured sign-in
  // URL) when the request isn't authenticated. Clerk's default
  // sign-in URL is `/sign-in`, which matches our route below.
  await auth.protect();
});

export const config = {
  // Skip Next.js internals and static file paths (fonts, images,
  // favicon). Apply to all API-style paths so fetch() calls to our
  // own Next.js API routes (if any) pick up the Clerk session too.
  matcher: [
    // `m?js(?!on)` excludes BOTH .js and .mjs static assets (but not
    // .json, which stays middleware-gated). The .mjs case matters for
    // the self-hosted pdf.js worker at /pdf.worker.min.mjs — without
    // this, Clerk middleware runs on it, `auth.protect()` bounces the
    // unauthenticated request, and the worker 404s (pdf.js then has no
    // worker → PDFs don't render). See the PDF viewer perf work.
    "/((?!_next|[^?]*\\.(?:html?|css|m?js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
