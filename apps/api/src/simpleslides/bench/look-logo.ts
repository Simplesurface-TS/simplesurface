/**
 * Looks S7: the template logo of the look a run is drawn in, as the element the frame places on the cover and the foot
 * (the look's kit CSS `.ss-look-logo` sizes it). Empty outside a workspace look, or for a look with no logo: every
 * other deck's HTML is exactly as before.
 */
import { lookNow } from "./looks.js";
import { workspaceLook } from "./workspace-looks.js";

const DATA_URI = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

/** True for a logo the frame may place: a PNG data: URI (the frame's CSP allows img-src data: only). */
export const isLookLogo = (v: unknown): v is string => typeof v === "string" && DATA_URI.test(v);

/**
 * The template logo of a workspace look now in scope (`ws-…`), or undefined: what a deck made or switched into that
 * look freezes into its kit (deck.ts), so it keeps its logo when the template's look is later deleted.
 */
export function scopeLogoOf(id: string | null | undefined): string | undefined {
  const logo = workspaceLook(id)?.logo;
  return isLookLogo(logo) ? logo : undefined;
}

/** `<img class="ss-look-logo">` for the run's look's logo (the deck's frozen one, else its scope's), or "". */
export function lookLogoHtml(): string {
  const now = lookNow();
  const logo = now?.logo ?? workspaceLook(now?.id)?.logo;
  return logo && DATA_URI.test(logo) ? `<img class="ss-look-logo" alt="" src="${logo}">` : "";
}
