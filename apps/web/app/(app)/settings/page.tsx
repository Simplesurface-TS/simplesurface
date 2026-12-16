/**
 * `/settings` route — Settings landing.
 *
 * Billing is the one Settings surface while BYOK keys are hidden (launch
 * B-1, 22 Oct 2026), so `/settings` itself is a redirect into it. A real
 * Settings landing with multiple sub-tabs lands when there is more than
 * one page to show.
 *
 * Auth gating: `clerkMiddleware()` in `middleware.ts` already gates
 * every `(app)` route at the edge — an unauthenticated user never
 * reaches this page (same pattern as /studio and /dashboard).
 *
 * Spec: docs/MOE_STUDIO_SPEC.md §6 S7
 * Build plan: docs/MOE_STUDIO_BUILD_PLAN.md §2 PR-A5
 */

import { redirect } from "next/navigation";

export default function SettingsLandingPage() {
  redirect("/settings/billing");
}
