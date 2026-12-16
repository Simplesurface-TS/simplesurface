/**
 * Where a sign-up came from, without tracking visitors (23 Nov 2026).
 *
 * On a visitor's first page in a tab, the campaign tags on the link (utm_source, utm_medium, utm_campaign,
 * utm_content), the referring site's host and the path they landed on are put in sessionStorage. No cookie, no
 * third-party script, and nothing leaves the browser: a visitor who never signs up is never recorded anywhere.
 * When someone finishes signing up, the record is sent once (POST /user/attribution) and the server stores it on
 * their users row; components/shell/signup-attribution.tsx does both halves.
 *
 * Two hosts: the public site is simplesurface.ai and sign-up links go to the app host, which has its own
 * sessionStorage. A link from one to the other therefore carries the record in the URL fragment (`#ssa=…`). A
 * fragment is never sent to a server; the app host reads it into its own sessionStorage and removes it from the
 * address bar.
 */
import { cleanSignupAttribution, type SignupAttribution } from "@simplesurface/shared";
import { PUBLIC_SITE_HOST } from "./seo";

export const ATTRIBUTION_KEY = "simplesurface:signup-attribution";
/** Stored in place of the record once it has been sent (or was not needed), so a tab never sends twice. */
export const ATTRIBUTION_DONE = "done";
/** The fragment key a cross-host link carries the record under. */
const ATTRIBUTION_FRAGMENT = "ssa";

/** A sign-up counts as new for this long after the account was made; an older account is never attributed. */
const NEW_ACCOUNT_WINDOW_MS = 24 * 60 * 60 * 1000;

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

const isOwnHost = (host: string, currentHost: string): boolean =>
  host === currentHost || host === PUBLIC_SITE_HOST || host.endsWith(`.${PUBLIC_SITE_HOST}`);

function carried(hash: string): SignupAttribution | null {
  const value = new URLSearchParams(hash.replace(/^#/, "")).get(ATTRIBUTION_FRAGMENT);
  if (!value) return null;
  try {
    return cleanSignupAttribution(JSON.parse(value));
  } catch {
    return null;
  }
}

/**
 * The record for an arrival at `href` from `referrer`. A record carried in the fragment (the visitor's real first
 * page was on our other host) wins over what this page can see.
 */
export function arrivalRecord(href: string, referrer: string): SignupAttribution | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const fromOtherHost = carried(url.hash);
  if (fromOtherHost) return fromOtherHost;

  let referrerHost: string | null = null;
  try {
    const host = referrer ? new URL(referrer).hostname.toLowerCase() : "";
    if (host && !isOwnHost(host, url.hostname.toLowerCase())) referrerHost = host;
  } catch {
    referrerHost = null;
  }
  return cleanSignupAttribution({
    utmSource: url.searchParams.get("utm_source"),
    utmMedium: url.searchParams.get("utm_medium"),
    utmCampaign: url.searchParams.get("utm_campaign"),
    utmContent: url.searchParams.get("utm_content"),
    referrerHost,
    landingPath: url.pathname,
  });
}

/** `href` without the carried record in its fragment (other fragment parts are kept). */
export function withoutCarriedRecord(href: string): string {
  const url = new URL(href);
  const parts = new URLSearchParams(url.hash.replace(/^#/, ""));
  if (!parts.has(ATTRIBUTION_FRAGMENT)) return href;
  parts.delete(ATTRIBUTION_FRAGMENT);
  const rest = parts.toString();
  url.hash = rest ? `#${rest}` : "";
  return url.toString();
}

/**
 * First arrival in this tab: keep the record. A later page in the same tab changes nothing (first touch), and a tab
 * that has already sent its record stays done. Storage that is blocked or full is passed over.
 */
export function captureArrival(storage: Storage, href: string, referrer: string): void {
  try {
    if (storage.getItem(ATTRIBUTION_KEY) !== null) return;
    const record = arrivalRecord(href, referrer);
    storage.setItem(ATTRIBUTION_KEY, record ? JSON.stringify(record) : ATTRIBUTION_DONE);
  } catch {
    // No storage: this visit is not attributed.
  }
}

/** The record waiting to be sent, or null (none kept, already sent, or unreadable). */
export function pendingRecord(storage: Storage): SignupAttribution | null {
  try {
    const raw = storage.getItem(ATTRIBUTION_KEY);
    if (!raw || raw === ATTRIBUTION_DONE) return null;
    return cleanSignupAttribution(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function markDone(storage: Storage): void {
  try {
    storage.setItem(ATTRIBUTION_KEY, ATTRIBUTION_DONE);
  } catch {
    // Nothing to do.
  }
}

/**
 * A link's address with the record in its fragment, when the link leaves this origin for our app origin (which
 * cannot read this origin's sessionStorage). Any other link, or one that already has a fragment, is returned as is.
 */
export function carryToAppHost(
  href: string,
  record: SignupAttribution | null,
  currentOrigin: string,
  appOrigin: string
): string {
  if (!record || !appOrigin) return href;
  let url: URL;
  try {
    url = new URL(href, currentOrigin);
  } catch {
    return href;
  }
  if (url.origin !== appOrigin || url.origin === currentOrigin || url.hash) return href;
  url.hash = new URLSearchParams({ [ATTRIBUTION_FRAGMENT]: JSON.stringify(record) }).toString();
  return url.toString();
}

/** Whether an account made at `createdAt` is a new sign-up (so its arrival record should be sent). */
export function isNewAccount(
  createdAt: Date | null | undefined,
  now: number = Date.now()
): boolean {
  if (!createdAt) return false;
  const age = now - createdAt.getTime();
  return age >= 0 && age <= NEW_ACCOUNT_WINDOW_MS;
}
