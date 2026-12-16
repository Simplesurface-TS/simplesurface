/**
 * Marketing labels that both server and client components read. They live in a plain module because a value
 * exported from a "use client" file reaches a server component as a client reference, not as its string.
 * account-links.tsx and marketing-chrome.tsx re-export them for their existing importers.
 */

// TODO(copy): Joshua's wording.
export const OPEN_APP_LABEL = "Open the app";

/** Exact trademark notice — the one allowed "Moe" mention in pre-auth chrome. */
export const TRADEMARK_NOTICE =
  "Simplesurface and Moe, their names and logos, are trademarks of Joshua Soans.";

/**
 * The signed-out home's footer line (review decision on the v9 PR, 24 Nov 2026): no personal name on the
 * public page; the full ownership notice stays in the Terms.
 */
export const LANDING_FOOTER_NOTICE = "© 2026 Simplesurface · Simplesurface and Moe are trademarks.";
