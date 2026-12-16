# Marketing Landing Components

This folder is the canonical production source for the signed-out marketing
landing and related canvas/marketing helpers.

## Signed-out home (v9)

- Entry: `apps/web/app/page.tsx` → `landing-page.tsx` (metadata, JSON-LD,
  hidden SEO text) → `LandingV9.tsx`
- Design source of truth (layout, copy, section order): `docs/design/landing-v9.html`
  on branch `design/landing-v9` (founder-approved 24 Nov 2026)
- `LandingV9.tsx` renders on the server. Client islands:
  - `HeroAsk.tsx`: the question box
  - `Storyboard.tsx`: the eight-step loop of the app (markup + the design's script, ported)
  - `BoardReveal.tsx`: the board's one-time rise-in
  - `AuthSlot` (`../account-links.tsx`): Sign in / Start with $2, or "Open the app"
- Styles: `landing-v9.module.css`, the design's CSS with every rule scoped under the
  page root. The theme follows the app's `html.dark` class. The storyboard's one
  keyframe (`lp9-sb-in`) lives in `styles/globals.css`.
- Fonts: `landing-font.ts` adds Geist 300 for the big headlines (loads on `/` only);
  everything else uses the app's `--font-*` tokens from the root layout.
- Words: `landing-v9-copy.ts` (page), `landing-copy.ts` (shared with the sign-up
  sheet and the open-source block). Dollar amounts come from `../pricing-copy.ts`.
  Comments in `landing-v9-copy.ts` mark each place the wording differs from the
  design file because the product cannot back the design's line yet.
- Example work (storyboard, slide wall, board) carries `EXAMPLE_LABEL`:
  "Example workspace. Figures are illustrative."

The ask box opens a sign-up sheet (or creates a workspace when already signed
in). The question is stored in `sessionStorage` via
`lib/public-demo-prompt-intent.ts` and auto-sent once on `/dashboard` after
sign-up.

## Other files in this folder

`landing-canvas-hero.tsx`, `landing-content-pages.tsx`, and `canvas-artifacts.tsx`
still feed the in-app / public-demo canvas landing content and Content Studio
rows. Do not delete them when changing the signed-out home page.
