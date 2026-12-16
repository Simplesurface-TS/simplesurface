import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "../styles/globals.css";
import { ClerkProvider } from "@clerk/nextjs";
import { Toaster } from "@simplesurface/ui";
import { DarkModeSync } from "@/components/shell/dark-mode-sync";
import { CheckoutReconciliationSync } from "@/components/shell/checkout-reconciliation-sync";
import { ClerkTokenBridge } from "@/components/shell/clerk-token-bridge";
import { SignupAttribution } from "@/components/shell/signup-attribution";
import { isInAppBrowserAuthGuardEnabled } from "@/lib/in-app-browser-auth-guard";
import { PRE_SIGNIN_DESCRIPTION, PRE_SIGNIN_TITLE } from "@/lib/pre-signin-metadata";

// Sprint 32 (rebrand) — Blitz → Simplesurface metadata. Title +
// description come from lib/pre-signin-metadata.ts (one source for every signed-out page). metadataBase resolves the
// auto-served favicon / OG / Twitter routes against the public
// origin so absolute URLs in social previews are correct even
// before Wave C wires up the DNS mapping. The icons + manifest
// fields opt in to the colocated metadata files (icon.svg,
// apple-icon.tsx, opengraph-image.tsx, twitter-image.tsx,
// public/manifest.json) — Next picks them up by convention but
// being explicit avoids relying on filesystem detection at edge.
export const metadata: Metadata = {
  metadataBase: new URL("https://app.simplesurface.ai"),
  title: PRE_SIGNIN_TITLE,
  description: PRE_SIGNIN_DESCRIPTION,
  applicationName: "Simplesurface",
  manifest: "/manifest.json",
  icons: {
    icon: [{ url: "/icon", type: "image/svg+xml" }],
    apple: [{ url: "/apple-icon", sizes: "180x180", type: "image/png" }],
  },
  openGraph: {
    type: "website",
    siteName: "Simplesurface",
    title: PRE_SIGNIN_TITLE,
    description: PRE_SIGNIN_DESCRIPTION,
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: PRE_SIGNIN_TITLE,
    description: PRE_SIGNIN_DESCRIPTION,
  },
};

// Sprint 32 (rebrand) — themeColor lives on `viewport` in Next 15
// (the field was deprecated on `metadata` in Next 14.2). Set to
// the canvas paper-cream so the mobile address-bar tints to match
// the in-app shell on first paint.
export const viewport: Viewport = {
  themeColor: "#f5edde",
};

/**
 * Sprint 28.F — display-face brand decision.
 *
 * Pre-28.F the display face was Instrument Serif (a Didone-influenced
 * literary display serif). 28.A landed the Tailwind-v4 build-pipeline
 * fix that finally got it loading on staging — at which point the
 * founder review (2026-05-05) flagged the rendered result as too
 * "vintage bookish / FT weekend supplement," not the "modern,
 * performant, minimalist" voice the product wants.
 *
 * Decision: drop the serif from the display role. Use Geist Sans
 * (Vercel's open-source grotesque) for display and editorial moments.
 * It's architectural without being austere, sits comfortably next to
 * Inter at body size, and signals "modern developer-tool" rather than
 * "literary editorial." Inter remains the body face; JetBrains Mono
 * keeps the keyboard-shortcut + numeric chrome role.
 *
 * `next/font/local` over the `@fontsource/*` npm packages self-hosts all
 * of them, so we get no Google CDN dependency at runtime or at build
 * time (the build used to fetch from Google Fonts, which broke Cloud
 * Build on 22 Oct 2026), no PostCSS-pipeline silent stripping, and
 * deterministic preload behavior on Cloud Run. Each face exposes a
 * CSS variable (`--ff-display`, `--ff-body`, `--ff-mono`) wired onto
 * the <html> element and consumed by the Tailwind-v4 @theme tokens
 * + the broadsheet.css tokens.
 *
 * Italic affordances pre-28.F leaned on Instrument Serif italic 400
 * for the editorial-note voice ("Click to insert · Enter to run").
 * Geist Sans italic still reads as italic-text (not editorial), so
 * the typography voice for those affordances loses its distinct
 * register in this PR.
 *
 * Sprint 28.D resolution (PR #103 design, this PR wires it):
 * Option B′ — Newsreader Italic via `next/font/local`. A contemporary
 * editorial transitional serif designed for screen reading at 12-16px,
 * which is exactly Blitz's italic-affordance usage range (hint strips,
 * citation source-name secondaries, AI rationale, empty-state asides,
 * landing-page pull quote). Ships through the same self-hosted pipeline
 * as Geist/Inter/JetBrains Mono — fourth `next/font/local` family,
 * no public/fonts/ asset, no license-renewal trail. Exposes the
 * `--ff-italic` CSS variable that broadsheet.css + the @theme block
 * in globals.css promote to the `--font-italic` token, consumed by
 * the seven inventoried surfaces (see docs/SPRINT_28_D_DESIGN.md §2).
 * Decision is reversible: a future Series-A brand refresh can swap
 * to `next/font/local` Reckless without touching the token or any
 * consuming component.
 */
const geistDisplay = localFont({
  src: [
    {
      path: "../node_modules/@fontsource/geist/files/geist-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/geist/files/geist-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/geist/files/geist-latin-600-normal.woff2",
      weight: "600",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/geist/files/geist-latin-700-normal.woff2",
      weight: "700",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/geist/files/geist-latin-800-normal.woff2",
      weight: "800",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/geist/files/geist-latin-900-normal.woff2",
      weight: "900",
      style: "normal",
    },
  ],
  variable: "--ff-display",
  display: "swap",
  adjustFontFallback: "Arial",
});

const inter = localFont({
  src: [
    {
      path: "../node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/inter/files/inter-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/inter/files/inter-latin-600-normal.woff2",
      weight: "600",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/inter/files/inter-latin-700-normal.woff2",
      weight: "700",
      style: "normal",
    },
  ],
  variable: "--ff-body",
  display: "swap",
  adjustFontFallback: "Arial",
});

const jetbrainsMono = localFont({
  src: [
    {
      path: "../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
  ],
  variable: "--ff-mono",
  display: "swap",
  adjustFontFallback: false,
});

/**
 * Sprint 28.D — italic-serif voice. Newsreader Italic 400/500 (Latin
 * subset). Loaded as italic-only since this face exists *exclusively*
 * to carry the editorial register; we never set it upright. Bound to
 * `--ff-italic` and promoted to `--font-italic` by the broadsheet.css
 * + @theme tokens. Consumers reach it via `var(--font-italic)` (inline
 * style on canvas-node surfaces) or the `font-italic` Tailwind utility
 * (mirrors `font-display` / `font-body` / `font-mono`). See
 * docs/SPRINT_28_D_DESIGN.md §8 for the seven inventoried surfaces.
 */
const newsreaderItalic = localFont({
  src: [
    {
      path: "../node_modules/@fontsource/newsreader/files/newsreader-latin-400-italic.woff2",
      weight: "400",
      style: "italic",
    },
    {
      path: "../node_modules/@fontsource/newsreader/files/newsreader-latin-500-italic.woff2",
      weight: "500",
      style: "italic",
    },
  ],
  variable: "--ff-italic",
  display: "swap",
  adjustFontFallback: "Times New Roman",
});

/**
 * Sprint 7: Clerk wraps the entire app so client components can call
 * `useAuth()` / `useUser()` / `<UserButton />` without each layout
 * re-registering the provider. The `afterSignOutUrl` steers users
 * back to the landing page rather than `/sign-in` — the landing page
 * is public and has its own sign-in call-to-action.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // Sprint 33.2 polish — Clerk Appearance overrides the default
    // purple gradient on the UserButton avatar bubble. The hex below
    // is `--color-accent-amber` from apps/web/styles/globals.css
    // (light theme, line 22) — Clerk's `variables` doesn't accept CSS
    // custom-property references, so we mirror the design token's
    // value literally and pin it in this comment for traceability.
    <ClerkProvider
      afterSignOutUrl="/"
      appearance={{
        variables: {
          colorPrimary: "#d4a843",
        },
      }}
    >
      <html
        lang="en"
        suppressHydrationWarning
        data-in-app-browser-auth-guard-enabled={isInAppBrowserAuthGuardEnabled() ? "true" : "false"}
        className={`${geistDisplay.variable} ${inter.variable} ${jetbrainsMono.variable} ${newsreaderItalic.variable}`}
      >
        <body
          className="bg-paper-white text-ink-black font-body text-base antialiased"
          suppressHydrationWarning
        >
          <DarkModeSync />
          <CheckoutReconciliationSync />
          <ClerkTokenBridge />
          <SignupAttribution />
          {children}
          <Toaster />
        </body>
      </html>
    </ClerkProvider>
  );
}
