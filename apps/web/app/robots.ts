/**
 * /robots.txt, answered per host (23 Nov 2026 audit: it was a 404).
 *
 * Only the apex (simplesurface.ai) is the public site. There, the public pages are open and the app, the API, share
 * links and the sign-in pages are not. Every other host (staging, previews, the app host, a raw Cloud Run address)
 * tells crawlers to stay out entirely, so a copy of the site never competes with the real one. On every host the
 * link-preview bots (LinkedIn, X, WhatsApp, Slack and the rest) may fetch share links, so a shared link gets its card
 * (24 Nov 2026 hotfix; the share page itself still answers noindex).
 */
import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { normalizeRequestHost } from "@/lib/public-demo-host";
import { robotsFor } from "@/lib/seo";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const h = await headers();
  return robotsFor(
    normalizeRequestHost(
      h.get("x-forwarded-host") ?? h.get("x-vercel-forwarded-host") ?? h.get("host")
    )
  );
}
