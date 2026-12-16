import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs";
import bundleAnalyzer from "@next/bundle-analyzer";
import { appRedirects } from "./lib/app-redirects";
import { headerRoutes } from "./lib/security-headers";

// Enabled by `pnpm build:analyze` — produces an HTML bundle map
// at .next/analyze/. Off by default so production builds aren't
// slowed by the visualization.
const withBundleAnalyzer = bundleAnalyzer({ enabled: process.env.ANALYZE === "true" });

// NEXT_SKIP_BUILD_CHECKS=1 skips the lint and type check `next build` runs on its own. Only CI's quality job sets it
// (.github/workflows/ci.yml): that job lints the whole repo before the build and typechecks it after, so the
// typecheck also covers the route types the build writes to .next/types. Unset everywhere else, including the
// deploy's Docker builds, which keep checking until CI can be a required check on staging and main.
const skipBuildChecks = process.env.NEXT_SKIP_BUILD_CHECKS === "1";

const nextConfig: NextConfig = {
  devIndicators: false,
  allowedDevOrigins: ["127.0.0.1:3002", "localhost:3002"],
  // Don't advertise the framework — drops the `x-powered-by: Next.js` header.
  poweredByHeader: false,
  transpilePackages: ["@simplesurface/ui", "@simplesurface/shared"],
  // Standalone output for Docker/Cloud Run production builds (Linux only).
  // Disabled locally on Windows due to symlink permission requirements.
  // Docker builds explicitly set this via NEXT_OUTPUT_STANDALONE=1.
  ...(process.env.NEXT_OUTPUT_STANDALONE === "1" && { output: "standalone" }),
  eslint: { ignoreDuringBuilds: skipBuildChecks },
  typescript: { ignoreBuildErrors: skipBuildChecks },
  /**
   * When this build was made, inlined at build: the sitemap's last-modified date for the home page and pricing, which
   * carry no date of their own (app/sitemap.ts is drawn per request, so a `new Date()` there would be each request's).
   */
  env: { SITEMAP_BUILT_AT: new Date().toISOString() },
  /**
   * Hotfix — auth-route aliases. Clerk's sign-in / sign-up surfaces
   * live at `/sign-in` and `/sign-up` (the `/sign-in/[[...rest]]/page.tsx`
   * + `/sign-up/[[...rest]]/page.tsx` catch-all routes). Users + email
   * links + muscle memory routinely hit `/login`, `/signin`,
   * `/signup`, `/logout` instead — pre-hotfix all of these 404'd.
   *
   * Permanent (308) redirects so the alias is reflected in browser
   * history + bookmarks; the analyst sees the canonical URL on
   * landing. Permanent vs temporary keeps Clerk's documented sign-in
   * URL (`/sign-in`) the canonical one for the rest of the app.
   *
   * `/logout` redirects to `/sign-in` because Clerk handles sign-out
   * via the UserButton menu in the AppHeader; a manual GET-to-logout
   * route doesn't exist (and shouldn't — sign-out needs the Clerk
   * session token, not a URL hit). Sending logout-typers to sign-in
   * is the closest meaningful affordance.
   */
  async redirects() {
    return [...appRedirects];
  },
  /**
   * Security headers on every response, the long cache for the self-hosted pdf.js worker, and the one exception to
   * X-Frame-Options (the OnlyOffice bridge plugin, framed by the Document Server). See lib/security-headers.ts.
   */
  async headers() {
    return headerRoutes();
  },
  webpack: (config, { isServer, webpack }) => {
    if (!isServer) {
      // pptxgenjs references node:fs in its ESM bundle but never calls it
      // in the browser. Strip the node: scheme so webpack resolves it as
      // a normal module, then provide an empty fallback.
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(/^node:/, (resource: { request: string }) => {
          resource.request = resource.request.replace(/^node:/, "");
        })
      );
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
      };
    }
    return config;
  },
};

// Sentry is wrapped at the Next config layer so source maps get
// uploaded automatically on build (when SENTRY_AUTH_TOKEN is set)
// and errors are auto-tagged with the release.
//
// When no DSN is configured, the Sentry SDK inits as a no-op and
// the withSentryConfig wrapper is effectively a no-op too — so
// this is safe to leave enabled in dev without noise.
export default withSentryConfig(withBundleAnalyzer(nextConfig), {
  // Upstream org + project are supplied via env vars so the build
  // is portable across Sentry workspaces (SaaS / self-hosted).
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,

  // Disable source-map upload locally. CI sets SENTRY_AUTH_TOKEN
  // when the release is publishable; otherwise we skip.
  silent: !process.env.CI,
  widenClientFileUpload: true,

  // Hide Sentry infra endpoints from the client bundle analyzer.
  hideSourceMaps: true,

  // Don't upload source maps when no DSN is configured — saves
  // build time and prevents confusing errors on un-provisioned
  // environments.
  sourcemaps: {
    disable: !process.env.NEXT_PUBLIC_SENTRY_DSN,
  },

  disableLogger: true,
});
