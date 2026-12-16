/**
 * Where a sign-up came from (23 Nov 2026): the campaign tags on the link a person followed, the site that referred
 * them and the first page they opened. Kept in the browser's sessionStorage until they sign up
 * (apps/web/lib/signup-attribution.ts), then sent once and stored on their users row (`signup_attribution`,
 * POST /user/attribution). Nothing is recorded for a visitor who never signs up.
 *
 * The same cleaning runs in the browser and on the server: short plain strings only, a bare host, a bare path.
 */

export interface SignupAttribution {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  /** The referring site's host, e.g. "www.google.com". Never a full URL, never one of our own hosts. */
  referrerHost: string | null;
  /**
   * The first page opened: its section only (no query, no token or id), e.g. "/pricing", "/docs/asking-moe", "/r".
   */
  landingPath: string | null;
}

export const SIGNUP_ATTRIBUTION_FIELDS = [
  "utmSource",
  "utmMedium",
  "utmCampaign",
  "utmContent",
  "referrerHost",
  "landingPath",
] as const satisfies readonly (keyof SignupAttribution)[];

/** Longest value kept for any field. */
export const SIGNUP_ATTRIBUTION_MAX = 200;

const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // One line of printable characters: anything else (line breaks, tabs, control characters) becomes a space.
  const cleaned = Array.from(value, (ch) => (ch < " " || ch === "\u007f" ? " " : ch))
    .join("")
    .trim()
    .slice(0, SIGNUP_ATTRIBUTION_MAX);
  return cleaned || null;
}

function host(value: unknown): string | null {
  const cleaned = text(value)?.toLowerCase() ?? null;
  return cleaned && HOST.test(cleaned) ? cleaned : null;
}

/** Public sections whose second segment is a page name (/docs/<slug>, /legal/<slug>), never a token or an id. */
const NAMED_PAGE_SECTIONS = new Set(["docs", "legal"]);

/**
 * The landing page's section, never a token or an id: `/r/<share token>` → `/r`, `/join/<invite token>` → `/join`,
 * `/workspace/<id>/…` → `/workspace`. Only /docs and /legal keep their page name (`/docs/asking-moe`).
 */
function path(value: unknown): string | null {
  const cleaned = text(value);
  if (!cleaned || !cleaned.startsWith("/") || cleaned.startsWith("//")) return null;
  const segments = (cleaned.split(/[?#]/)[0] ?? "").split("/").filter(Boolean);
  if (segments.length === 0) return "/";
  const kept = NAMED_PAGE_SECTIONS.has(segments[0]!) ? segments.slice(0, 2) : segments.slice(0, 1);
  return `/${kept.join("/")}`;
}

/**
 * A record with every field cleaned, or null when the input is not an object or nothing usable is in it. Unknown
 * keys are dropped.
 */
export function cleanSignupAttribution(input: unknown): SignupAttribution | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const record: SignupAttribution = {
    utmSource: text(raw.utmSource),
    utmMedium: text(raw.utmMedium),
    utmCampaign: text(raw.utmCampaign),
    utmContent: text(raw.utmContent),
    referrerHost: host(raw.referrerHost),
    landingPath: path(raw.landingPath),
  };
  return SIGNUP_ATTRIBUTION_FIELDS.some((f) => record[f] !== null) ? record : null;
}

/** One line for a list: "google / cpc / launch", else the referring host, else the landing path, else "". */
export function signupAttributionLabel(record: SignupAttribution | null | undefined): string {
  if (!record) return "";
  const utm = [record.utmSource, record.utmMedium, record.utmCampaign].filter(Boolean).join(" / ");
  return utm || record.referrerHost || record.landingPath || "";
}
