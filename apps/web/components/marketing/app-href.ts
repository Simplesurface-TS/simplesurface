const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");

/**
 * Resolve an app-subdomain path (sign-in / sign-up) against
 * NEXT_PUBLIC_APP_URL. Marketing routes (e.g. pricing CTAs) point at the
 * real Clerk routes in prod while falling back to a same-origin path locally.
 */
export function appHref(path: string): string {
  return APP_URL ? `${APP_URL}${path}` : path;
}
