import { LandingPagePreview } from "@/components/marketing/landing-page-preview";

/**
 * Preview route for the marketing landing page.
 *
 * Renders an isolated copy of `<LandingPage>` so the original at `/`
 * stays untouched while we iterate on the rebrand. The component is
 * `landing-page-preview.tsx` — a verbatim copy of `landing-page.tsx`
 * at the time of creation, with the export renamed to avoid a name
 * collision when both are imported in the same dev build.
 *
 * Once we're happy with the changes, swap this file's import (or move
 * the contents of `landing-page-preview.tsx` over `landing-page.tsx`
 * and delete this route).
 */
export default function PreviewPage() {
  return <LandingPagePreview />;
}
