/**
 * Identifies browsers embedded by a small set of consumer apps.
 *
 * This deliberately fails open: an unfamiliar user agent is treated as a
 * normal browser. A false positive would deny a working authentication flow,
 * while a false negative only leaves the existing Google error in place.
 */
export type InAppBrowser = "youtube" | "instagram" | "facebook" | "linkedin" | "tiktok" | "x";

export function detectInAppBrowser(userAgent: string | null | undefined): InAppBrowser | null {
  if (!userAgent) return null;

  if (/com\.google\.ios\.youtube|youtube/i.test(userAgent)) return "youtube";
  if (/instagram/i.test(userAgent)) return "instagram";
  if (/fb_iab|fban|fbav|fbios|messenger/i.test(userAgent)) return "facebook";
  if (/linkedinapp|linkedin\//i.test(userAgent)) return "linkedin";
  if (/tiktok/i.test(userAgent)) return "tiktok";
  if (/twitter for|twitter(?:android|ios)|x-twitter/i.test(userAgent)) return "x";

  return null;
}

export function inAppBrowserName(browser: InAppBrowser): string {
  const names: Record<InAppBrowser, string> = {
    youtube: "YouTube",
    instagram: "Instagram",
    facebook: "Facebook or Messenger",
    linkedin: "LinkedIn",
    tiktok: "TikTok",
    x: "X",
  };

  return names[browser];
}
