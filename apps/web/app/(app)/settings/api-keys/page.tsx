/**
 * `/settings/api-keys` route — the BYOK Keys & spend page is hidden (launch B-1, 22 Oct 2026; ruling b: no BYOK for
 * now). Keys handed over here had no effect, so the route sends an old bookmark to Billing instead. The page component
 * (`components/moe-studio/settings-byok-page.tsx`) and its no-op paths are deleted in a later batch (plan D-9).
 *
 * Auth is gated at the edge by `clerkMiddleware()` in `middleware.ts`, like every other `(app)` route.
 */

import { redirect } from "next/navigation";

export default function SettingsApiKeysPage() {
  redirect("/settings/billing");
}
