/**
 * Per-response source numbering.
 *
 * The `[N]` markers inside a Moe answer's prose are numbered per response
 * (first cited source is `[1]` in THAT answer), not per session. This module
 * owns that mapping.
 *
 * S4 UI hygiene (2026-09-20): the horizontally-scrolling strip of source chips
 * that used to sit under each answer was removed — the inline `[N]` links and
 * the "N sources found" collapsible row already carry the sources, and the
 * strip was a third copy of the same list. Only the numbering helper remains,
 * shared by the marker renderer (moe-prompt) and the report export
 * (lib/moe-report).
 */

/**
 * Build a per-response source-id → display-number map from a sequence of cite
 * source_id arrays. First occurrence wins. Pure helper — every consumer must
 * pass the SAME map so the numbers agree wherever they are rendered.
 */
export function buildResponseSourceMap(citeSourceIdLists: string[][]): Map<string, number> {
  const map = new Map<string, number>();
  let next = 1;
  for (const list of citeSourceIdLists) {
    for (const sid of list) {
      if (!map.has(sid)) {
        map.set(sid, next);
        next++;
      }
    }
  }
  return map;
}
