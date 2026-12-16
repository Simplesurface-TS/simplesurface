/**
 * What search engines and link previews are told about each public page (23 Nov 2026 audit: the site had no
 * robots.txt, a one-line sitemap, and every page but the home page inherited the root layout's og:url).
 *
 * The public site is the apex (simplesurface.ai). The same pages are also reachable on the app host and on staging,
 * so every public page names its apex address as canonical and as og:url; robots.txt (app/robots.ts) keeps every
 * other host out of search engines altogether.
 */
import type { Metadata, MetadataRoute } from "next";
import { marketingUrl } from "./public-demo-host";

/** The one host search engines may index. */
export const PUBLIC_SITE_HOST = "simplesurface.ai";

/** The duplicate host: every request to it is redirected to the apex (middleware.ts). */
const WWW_HOST = `www.${PUBLIC_SITE_HOST}`;

/** A public page's address on the apex. The home page has no trailing slash (as the landing's canonical). */
export function canonicalUrl(path: string): string {
  return path === "/" || path === "" ? marketingUrl("/").replace(/\/$/, "") : marketingUrl(path);
}

/**
 * Title, description, canonical and matching Open Graph / Twitter text for one public page. A page that sets
 * `openGraph` replaces the root layout's whole block, so site name and type are repeated here.
 */
export function publicPageMetadata(page: {
  /** The full <title>. */
  title: string;
  description: string;
  /** The page's path on the apex, e.g. "/pricing". */
  path: string;
}): Metadata {
  const url = canonicalUrl(page.path);
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: url },
    openGraph: {
      type: "website",
      siteName: "Simplesurface",
      title: page.title,
      description: page.description,
      url,
    },
    twitter: { card: "summary_large_image", title: page.title, description: page.description },
  };
}

/**
 * Where the redirect for a request to the www host goes: the same path and query on the apex. Null for any other
 * host. Built from the fixed apex name, never from the request's own URL (behind the load balancer that can be an
 * internal address).
 */
export function wwwRedirectTarget(
  host: string | null,
  pathname: string,
  search: string
): string | null {
  if (host !== WWW_HOST) return null;
  return `https://${PUBLIC_SITE_HOST}${pathname}${search}`;
}

/**
 * Paths no search engine should fetch: the signed-in app, the API, share links and the sign-in pages. The retired
 * paths (/blog and the rest) are left fetchable on purpose, so a crawler sees their permanent redirect.
 */
export const ROBOTS_DISALLOW = [
  "/dashboard",
  "/workspace",
  "/organization",
  "/settings",
  "/studio",
  "/help",
  "/admin",
  "/api/",
  "/r/",
  "/sign-in",
  "/sign-up",
  "/preview",
  "/simple-data-preview",
] as const;

/**
 * The bots that fetch a link to draw its preview card (LinkedIn, X, Facebook, WhatsApp, Slack, Discord, Telegram,
 * iMessage, Reddit). 24 Nov 2026 hotfix: robots.txt closed `/r/` to every bot, so LinkedIn's Post Inspector refused
 * share links ("blocked by rules set in robots.txt") and no share link got a preview card anywhere. These bots may
 * fetch share links (`/r/<token>` and its `/r/<token>/preview-image`); the share page and its image still answer
 * noindex, nofollow, so nothing is indexed. Applebot draws iMessage's previews, and is also Apple's search crawler:
 * that noindex keeps share links out of its index too.
 */
export const LINK_PREVIEW_BOTS = [
  "LinkedInBot",
  "Twitterbot",
  "facebookexternalhit",
  "Facebot",
  "WhatsApp",
  "Slackbot-LinkExpanding",
  "Slackbot",
  "Discordbot",
  "TelegramBot",
  "Applebot",
  "redditbot",
] as const;

/** The path link-preview bots may fetch on every host: share links and their preview image. */
const SHARE_PATH = "/r/";

/**
 * robots.txt for one host: the public rules on the apex, "stay out" everywhere else (staging, the app host), and on
 * every host share links open to the link-preview bots. A bot obeys only the most specific group naming it, so each
 * bot gets a group of its own that repeats everything it must keep to: on the apex the public rules with share links
 * open; elsewhere share links only.
 */
export function robotsFor(host: string | null): MetadataRoute.Robots {
  const apex = host === PUBLIC_SITE_HOST;
  const previewBots: MetadataRoute.Robots["rules"] = LINK_PREVIEW_BOTS.map((userAgent) =>
    apex
      ? {
          userAgent,
          allow: ["/", SHARE_PATH],
          disallow: ROBOTS_DISALLOW.filter((path) => path !== SHARE_PATH),
        }
      : { userAgent, allow: SHARE_PATH, disallow: "/" }
  );
  if (!apex) {
    return { rules: [{ userAgent: "*", disallow: "/" }, ...previewBots] };
  }
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: [...ROBOTS_DISALLOW] }, ...previewBots],
    sitemap: canonicalUrl("/sitemap.xml"),
  };
}

/** "12 November 2026" (a legal document's `lastUpdated`) as a date; undefined when it does not read as one. */
export function legalDate(lastUpdated: string): Date | undefined {
  const d = new Date(`${lastUpdated} UTC`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}
