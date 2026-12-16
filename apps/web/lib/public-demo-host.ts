const APEX_HOSTS = new Set(["simplesurface.ai", "www.simplesurface.ai"]);
const APP_HOSTS = new Set(["app.simplesurface.ai"]);

// /legal is live again (launch blocker 3): /legal/terms and /legal/privacy
// are the real Terms and Privacy pages the footer and Clerk link to.
// /docs is live again (23 Nov 2026): it renders the help pages (lib/public-docs.ts) and is no longer retired.
const RETIRED_PUBLIC_PREFIXES = ["/blog", "/request-access"] as const;
const RETIRED_PUBLIC_EXACT = new Set(["/app-replica"]);

export function normalizeRequestHost(rawHost: string | null | undefined): string | null {
  if (!rawHost) return null;
  const firstHost = rawHost.split(",")[0]?.trim().toLowerCase();
  if (!firstHost) return null;
  return firstHost.replace(/:\d+$/, "");
}

export function isApexHost(rawHost: string | null | undefined): boolean {
  const host = normalizeRequestHost(rawHost);
  return !!host && APEX_HOSTS.has(host);
}

export function isAppHost(rawHost: string | null | undefined): boolean {
  const host = normalizeRequestHost(rawHost);
  return !!host && APP_HOSTS.has(host);
}

export function isRetiredPublicPath(pathname: string): boolean {
  if (RETIRED_PUBLIC_EXACT.has(pathname)) return true;
  return RETIRED_PUBLIC_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function marketingUrl(path: string): string {
  const base =
    process.env.NEXT_PUBLIC_MARKETING_URL?.replace(/\/$/, "") || "https://simplesurface.ai";
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

export function appUrl(path: string): string {
  const base =
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || "https://app.simplesurface.ai";
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

/**
 * True when the middleware's root/retired-path host guard applies to this
 * request — i.e. it's the apex/app-host front door (`/`) or a genuinely
 * retired path (`/blog`, `/request-access`,
 * `/app-replica`). Live marketing routes like `/pricing` are NOT gated
 * here; they're served via the middleware's separate `isPublicRoute`
 * matcher regardless of auth state.
 */
export function isGatedRootOrRetiredPath(
  rawHost: string | null | undefined,
  pathname: string
): boolean {
  const isKnownPublicHost = isApexHost(rawHost) || isAppHost(rawHost);
  const isRootOrRetiredPublicPath = pathname === "/" || isRetiredPublicPath(pathname);
  return isKnownPublicHost && isRootOrRetiredPublicPath;
}

/**
 * Home v3 walk S6 — `/` on any other host (local, staging, preview) for a
 * signed-in visitor goes straight to Home, server-side, instead of painting
 * the public page's "Sign in" header for a few seconds first. The apex/app
 * hosts keep their own rule above.
 */
export function signedInRootRedirect(pathname: string, isSignedIn: boolean): string | null {
  return pathname === "/" && isSignedIn ? "/dashboard" : null;
}

export type RootOrRetiredPathRoute =
  | { action: "serve" }
  | { action: "redirect"; url: string; permanent: boolean };

/**
 * Only meaningful when {@link isGatedRootOrRetiredPath} is true for the
 * same (host, pathname). Signed-in visitors are always sent to the app
 * dashboard; anonymous visitors get the apex homepage itself, or are
 * bounced to the marketing homepage from any other gated path/host.
 *
 * `permanent` (a 308) only for a signed-out visitor on a retired path:
 * that address is gone for good, and a search engine should drop it. The
 * redirects that depend on who is asking (`/` on the app host, anything
 * for a signed-in visitor) stay temporary.
 */
export function decideRootOrRetiredPathRoute(
  rawHost: string | null | undefined,
  pathname: string,
  isSignedIn: boolean
): RootOrRetiredPathRoute {
  if (isSignedIn) {
    return { action: "redirect", url: appUrl("/dashboard"), permanent: false };
  }
  if (isApexHost(rawHost) && pathname === "/") {
    return { action: "serve" };
  }
  return { action: "redirect", url: marketingUrl("/"), permanent: isRetiredPublicPath(pathname) };
}
