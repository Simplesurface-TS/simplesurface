/**
 * What POST /render takes, and the bounds it holds every request to. Checked before a browser is touched, so a refused
 * request costs nothing.
 *
 *   { css: string, slides: [{ html: string }, ...] }
 *
 * The bounds sit well above a real deck (a deck's stylesheet with its embedded fonts is ~80 KB; a page's HTML is the
 * model's envelope, at most 60 000 characters, inside the house frame) and well under what Cloud Run accepts
 * (32 MiB per HTTP/1 request).
 */

/** Most pages one request may draw: a deck is far shorter, and the API can split a longer one. */
export const MAX_SLIDES = 60;
/** The deck's stylesheet, embedded fonts included. */
export const MAX_CSS_CHARS = 2_000_000;
/** One page's HTML. */
export const MAX_SLIDE_HTML_CHARS = 400_000;
/** The whole request body as bytes; checked while it is read, before it is parsed. */
export const MAX_BODY_BYTES = 24 * 1024 * 1024;

/** `icons`: report each page's icons as items of their own (POST /layout, W2-B); absent, none are. */
export type RenderRequest = { css: string; slides: { html: string }[]; icons?: true };

/** A refusal says whether the request broke a size bound (413) or was malformed (400). */
type Parsed = { ok: true; req: RenderRequest } | { ok: false; error: string; tooLarge: boolean };

const bad = (error: string): Parsed => ({ ok: false, error, tooLarge: false });
const big = (error: string): Parsed => ({ ok: false, error, tooLarge: true });

/** The request, or why it is refused. Extra fields are ignored; css, each page's html and `icons: true` are kept. */
export function parseRenderRequest(body: unknown): Parsed {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return bad("the body must be a JSON object");
  const b = body as { css?: unknown; slides?: unknown };
  if (typeof b.css !== "string") return bad("css must be a string");
  if (b.css.length > MAX_CSS_CHARS) return big(`css is over ${MAX_CSS_CHARS} characters`);
  if (!Array.isArray(b.slides)) return bad("slides must be an array");
  if (b.slides.length === 0) return bad("slides is empty");
  if (b.slides.length > MAX_SLIDES)
    return big(`${b.slides.length} slides is over the limit of ${MAX_SLIDES}`);
  const slides: { html: string }[] = [];
  for (let i = 0; i < b.slides.length; i++) {
    const s = b.slides[i] as { html?: unknown } | null;
    if (!s || typeof s !== "object" || typeof s.html !== "string")
      return bad(`slide ${i + 1} has no html string`);
    if (s.html.length > MAX_SLIDE_HTML_CHARS)
      return big(`slide ${i + 1} is over ${MAX_SLIDE_HTML_CHARS} characters`);
    slides.push({ html: s.html });
  }
  return {
    ok: true,
    req: {
      css: b.css,
      slides,
      ...((body as { icons?: unknown }).icons === true ? { icons: true } : {}),
    },
  };
}
