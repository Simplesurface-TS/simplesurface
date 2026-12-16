"use client";

import { useEffect } from "react";
import { useAuth } from "@clerk/nextjs";
import { registerClerkTokenGetter } from "@/lib/api";
import { forgetSuggestionState } from "@/lib/home/suggestions";

/**
 * Wires `lib/api.ts`'s `apiFetch` token source to Clerk's own readiness
 * signal (`useAuth().isLoaded`) instead of `apiFetch` polling
 * `window.Clerk` itself — see `getActiveClerkToken`'s docstring in
 * api.ts for the cold-load bug this replaces.
 *
 * Mounted once, inside `<ClerkProvider>`, in the root layout (same
 * pattern as `DarkModeSync` / `CheckoutReconciliationSync`). Renders
 * nothing.
 *
 * Re-registers on every `isLoaded` / `isSignedIn` / `getToken` change so
 * a sign-in or sign-out mid-session immediately updates which getter
 * `apiFetch` defers to — a stale signed-out `null` getter surviving
 * past an actual sign-in would silently strip auth from every request
 * until the next full reload.
 */
export function ClerkTokenBridge(): null {
  const { isLoaded, isSignedIn, getToken } = useAuth();

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      registerClerkTokenGetter(async () => null);
      // Signed out: Home's chips (the analyst's workspace subjects) leave this browser, and no request in flight
      // is shared with the next account.
      forgetSuggestionState();
      return;
    }
    registerClerkTokenGetter((opts) => getToken(opts?.skipCache ? { skipCache: true } : undefined));
  }, [isLoaded, isSignedIn, getToken]);

  return null;
}
