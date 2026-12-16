/**
 * Strip characters Postgres `jsonb` cannot store, recursively, from every
 * string leaf of a value.
 *
 * Two offenders, both common in scraped web content (Moe's `web_search`
 * persists source excerpts/bodies into `moe_messages.tool_calls`):
 *
 *   - **U+0000 (null byte)** — Postgres rejects it in text and jsonb.
 *   - **Unpaired UTF-16 surrogates** — a lone high (U+D800–U+DBFF) or low
 *     (U+DC00–U+DFFF) code unit. These are legal inside a JS string and
 *     survive `JSON.stringify`, but the resulting jsonb makes Postgres
 *     throw `invalid input syntax for type json`, which crashes the
 *     INSERT and fails the whole Moe run.
 *
 * Why jsonb only (not text columns): node-postgres encodes text params as
 * UTF-8, and the encoder silently replaces lone surrogates — so `text`
 * columns never see them. The jsonb path stringifies first, preserving the
 * `\uD835`-style escape, and Postgres' JSON parser rejects it. Observed
 * live 2026-06-22: a scraped source containing a malformed emoji (U+D835
 * with no low-surrogate partner) failed every research run that touched it.
 *
 * Pure + structure-preserving: returns a value of the same shape with only
 * string leaves cleaned; numbers, booleans, null, and undefined pass
 * through by value, objects/arrays are rebuilt. Object KEYS are left
 * untouched — our persisted keys are fixed field names, never scraped text.
 *
 * Implemented as a numeric code-unit scan (no regex / no control-char
 * literals in source) so the module stays plain ASCII text.
 */

const HIGH_MIN = 0xd800;
const HIGH_MAX = 0xdbff;
const LOW_MIN = 0xdc00;
const LOW_MAX = 0xdfff;

/**
 * Remove null bytes and unpaired UTF-16 surrogates from a single string.
 * Valid surrogate pairs (real emoji / astral characters) are preserved.
 * Returns the original reference unchanged when nothing needed cleaning.
 */
export function sanitizeStringForJsonb(s: string): string {
  let out = "";
  let changed = false;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0) {
      changed = true; // null byte — drop
      continue;
    }
    if (code >= HIGH_MIN && code <= HIGH_MAX) {
      // High surrogate — keep only if immediately followed by a low one.
      const next = s.charCodeAt(i + 1);
      if (next >= LOW_MIN && next <= LOW_MAX) {
        out += s[i] + s[i + 1];
        i++; // consumed the valid pair
      } else {
        changed = true; // lone high surrogate — drop
      }
      continue;
    }
    if (code >= LOW_MIN && code <= LOW_MAX) {
      changed = true; // lone low surrogate — drop
      continue;
    }
    out += s[i];
  }
  return changed ? out : s;
}

/**
 * Recursively sanitize every string leaf of a value so it is safe to store
 * in a Postgres `jsonb` column. Returns a new value; the input is not
 * mutated.
 */
export function sanitizeForJsonb<T>(value: T): T {
  if (typeof value === "string") {
    return sanitizeStringForJsonb(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((v) => sanitizeForJsonb(v)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeForJsonb(v);
    }
    return out as unknown as T;
  }
  return value;
}
