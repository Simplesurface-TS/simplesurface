import { detectInAppBrowser } from "./in-app-browser";

/**
 * Server-side kill switch for the embedded-browser auth guard. Enabled by
 * default because Google OAuth is categorically unsupported in these user
 * agents; set this to `false` for an immediate rollback without changing
 * Clerk or Google configuration.
 */
export function isInAppBrowserAuthGuardEnabled(): boolean {
  return process.env.IN_APP_BROWSER_AUTH_GUARD_ENABLED !== "false";
}

/** Reads the server-rendered feature flag from the document in client code. */
export function isInAppBrowserAuthGuardEnabledInBrowser(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.inAppBrowserAuthGuardEnabled === "true";
}

export function shouldGuardInAppBrowser(userAgent: string | null | undefined): boolean {
  return isInAppBrowserAuthGuardEnabled() && detectInAppBrowser(userAgent) !== null;
}

export function shouldGuardCurrentBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    isInAppBrowserAuthGuardEnabledInBrowser() && detectInAppBrowser(navigator.userAgent) !== null
  );
}
