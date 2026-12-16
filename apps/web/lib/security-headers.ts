/**
 * Response headers for every web route (used by next.config.ts `headers()`).
 *
 * The API (api.simplesurface.ai) ships these via helmet; the web tier added them after the 2026-06-02 security audit.
 *
 * One route is different: the OnlyOffice bridge plugin (`/onlyoffice-plugin/*`) is loaded INSIDE the OnlyOffice
 * editor's iframe, i.e. framed by the Document Server's origin. `X-Frame-Options: SAMEORIGIN` on those files made the
 * browser refuse to show the plugin page, so the bridge never started — every editor command (Moe writing into a
 * document, "Send to doc") silently did nothing from 2026-06-02 until this was split out. Those files instead allow
 * framing by this app and the Document Server (CSP `frame-ancestors`). The browser checks `frame-ancestors` against
 * EVERY ancestor, not just the parent: the chain is app → editor → plugin, so the app itself must be listed too
 * (2026-09-13's first version listed only the Document Server, and the plugin stayed blocked).
 */

/** The OnlyOffice Document Server origin (deploy/cloudbuild.yaml `_ONLYOFFICE_URL`). */
export const ONLYOFFICE_ORIGIN = "https://onlyoffice-staging.simplesurface.ai";

export const PLUGIN_ROUTE_PREFIX = "/onlyoffice-plugin/";

// Content-Security-Policy — shipped in REPORT-ONLY mode (2026-06-02 security-audit follow-up). Report-only does NOT
// block anything; the browser POSTs a violation report to /api/csp-report (app/api/csp-report/route.ts) whenever a
// resource WOULD be blocked. That lets us build a complete allowlist — Clerk (auth), Razorpay (payments), the
// OnlyOffice editor iframe, GCS images, fonts — from real traffic BEFORE switching to an enforcing policy, instead of
// finding gaps by breaking auth/checkout/editor in production.
//
// 'unsafe-inline' + 'unsafe-eval' are retained: Next.js (streaming / RSC hydration), Clerk, and Razorpay all inject
// inline scripts and there is no nonce pipeline yet. This rollout validates the ORIGIN allowlist; inline-script
// hardening (nonce middleware) is a later, separate step. Hosts are the prod set: Clerk uses the custom domain
// clerk.simplesurface.ai (pk_live), with *.clerk.* kept as a fallback for staging/preview keys.
const cspReportOnly = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'unsafe-eval' https://clerk.simplesurface.ai https://*.clerk.accounts.dev https://*.clerk.com https://challenges.cloudflare.com https://checkout.razorpay.com ${ONLYOFFICE_ORIGIN}`,
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  // The API origin per environment: production (api.simplesurface.ai) and staging (api-staging.simplesurface.ai, the
  // preview trigger's _WEB_API_URL). Review S7: staging's was missing, so every staging API call filed a report.
  "img-src 'self' data: blob: https://clerk.simplesurface.ai https://img.clerk.com https://storage.googleapis.com https://api.simplesurface.ai https://api-staging.simplesurface.ai https://*.run.app https://checkout.razorpay.com",
  // `wss://` to the API origin — the simple.docs collaborative editor opens a WebSocket to the embedded Hocuspocus
  // server (GET /collab/simpledoc/:id). CSP source expressions are scheme-specific, so `https://api.simplesurface.ai`
  // does NOT cover `wss://api.simplesurface.ai` — it needs its own entry.
  `connect-src 'self' https://api.simplesurface.ai wss://api.simplesurface.ai https://api-staging.simplesurface.ai wss://api-staging.simplesurface.ai https://*.run.app wss://*.run.app https://clerk.simplesurface.ai https://*.clerk.accounts.dev https://*.clerk.com https://*.razorpay.com ${ONLYOFFICE_ORIGIN} https://storage.googleapis.com https://eu.i.posthog.com https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io`,
  `frame-src 'self' https://clerk.simplesurface.ai https://*.clerk.accounts.dev https://*.clerk.com https://challenges.cloudflare.com https://checkout.razorpay.com https://api.razorpay.com ${ONLYOFFICE_ORIGIN}`,
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self' https://clerk.simplesurface.ai https://*.clerk.accounts.dev https://api.razorpay.com",
  // Same-origin sink; see app/api/csp-report (added to middleware's public routes so credential-less browser reports
  // aren't 401'd).
  "report-uri /api/csp-report",
].join("; ");

type Header = { key: string; value: string };

const baseline: Header[] = [
  // Enforce HTTPS for a year incl. subdomains — the app is HTTPS-only.
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  // Block MIME-type sniffing.
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Send only the origin (not the full path) on cross-origin nav.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Deny powerful features the app doesn't use.
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  },
  // Report-only CSP (see cspReportOnly above).
  { key: "Content-Security-Policy-Report-Only", value: cspReportOnly },
];

/** Every route except the plugin files: clickjacking protection — the app frames itself (editor) but must not be
 *  framed by third parties. */
const appHeaders: Header[] = [...baseline, { key: "X-Frame-Options", value: "SAMEORIGIN" }];

/** The plugin files: framed by the editor, which is itself framed by this app — both must be allowed. */
const pluginHeaders: Header[] = [
  ...baseline,
  { key: "Content-Security-Policy", value: `frame-ancestors 'self' ${ONLYOFFICE_ORIGIN}` },
];

export function headerRoutes() {
  return [
    {
      source: "/pdf.worker.min.mjs",
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    },
    // Everything that is not a plugin file (path-to-regexp group = plain regex).
    { source: "/((?!onlyoffice-plugin/).*)", headers: appHeaders },
    { source: `${PLUGIN_ROUTE_PREFIX}:path*`, headers: pluginHeaders },
  ];
}
