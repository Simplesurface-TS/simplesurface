/**
 * FIXES 2026-08-09 (2b) — one shared hostname helper; four unsafe copies.
 *
 * Every hand-rolled `shortDomain`/`hostOf` in the web app fell back to the
 * RAW URL on a parse failure (`catch { return url; }`). That's how a Bing
 * redirect string (`/goto?url=CAESkQEB7keq…`, ~200 chars, no scheme) became
 * the visible chip label instead of failing safe — the one correct copy
 * (SourcePane's `librarySubLabel`) already fell back to `"web"`.
 *
 * Shared so the server-side URL-hygiene fix (web_search.ts rejecting
 * non-absolute URLs before mint) and the client-side display fallback can't
 * drift back apart the next time someone adds a source renderer.
 */
/** #53 (Joshua, 7 Oct): what an Exa library page is called wherever a source is named. */
export const EXA_LIBRARY_LABEL = "Exa library summary, original not linked";

/**
 * True for a page in Exa's own library (exa.ai/library/publication/…, exa.ai/library/organization/…).
 * Exa's "publication" and "company" searches return these: a title and a date, no text and no link to
 * the original publisher. They stay as sources (#53) but are always labelled, so the analyst knows the
 * number cannot be opened at its source.
 */
export function isExaLibraryUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /^(?:www\.)?exa\.ai$/i.test(u.hostname) && /^\/library\//i.test(u.pathname);
  } catch {
    return false;
  }
}

export function safeHostname(url: string): string {
  // An image the user attached to a Moe question (attachment://<run>/<message>/<n>) has no host to show.
  if (url.startsWith("attachment://")) return "attached image";
  // A workspace file Moe read (document://<documentId>) opens as a document tab, not a page.
  if (url.startsWith("document://")) return "attached file";
  if (isExaLibraryUrl(url)) return EXA_LIBRARY_LABEL;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "web";
  }
}

/**
 * A source's publisher host for the chat (`Source.site`): "statista.com" for a web page, null for anything without a
 * publisher (a workspace file, an attached image, an address that does not parse).
 */
export function sourceSite(url: string): string | null {
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}
