/**
 * Sprint M2 / PR M2-A leg 3 — deterministic strip of a leaked tool/block
 * directive lead-in from Moe chat prose.
 *
 * WHY. Live-observed in production: a Moe answer rendered
 *   `table:Now let me add a supplementary table...`
 * as chat prose. Recon traced this to the MODEL echoing the staged-execution
 * steer (`buildStageBrief` appends "materialize it as a table block via
 * spawn_canvas_block (blockType:'table')", scoping-execute.ts) back as a
 * directive-style lead-in before its preamble. No code concatenates a block
 * kind onto the text channel — every text writer forwards model text verbatim —
 * so the correct fix is a deterministic strip of the leaked directive, applied
 * at the message head.
 *
 * SIGNATURE of the leak (drives the regex, keeps false-positives near-zero):
 *   - lowercase block kind (echoes the lowercase `blockType:'table'` steer),
 *   - a colon with NO space after it, glued to the next word (`table:Now`),
 *   - at the very START of the assistant's text.
 * Legitimate prose labels are capitalized and/or spaced ("Note: ...",
 * "Table: Q4 revenue"), so requiring lowercase + no-space + head-only spares
 * them while catching the leak.
 *
 * Shared (not duplicated) so the server strip (orchestrator, new runs) and the
 * client hydration strip (message-segments, already-persisted rows) can never
 * drift apart.
 */

/**
 * Leading directive lead-in: a lowercase block kind + `:` glued to the next
 * non-space character, anchored at string start. `image` is included because
 * generate_image shares the same "put it on the canvas" steer surface.
 */
const LEADING_BLOCK_DIRECTIVE_RE = /^(?:text|table|note|code|image):(?=\S)/;

/**
 * Strip a single leaked block-directive lead-in from the START of a chat text
 * string. No-op when the string doesn't start with the lowercase, no-space
 * directive shape. Only ever removes the prefix token itself (`table:`), never
 * the following prose.
 */
export function stripLeadingBlockDirective(text: string): string {
  if (!text) return text;
  return text.replace(LEADING_BLOCK_DIRECTIVE_RE, "");
}

/** True iff `text` begins with a leaked block-directive lead-in. */
export function hasLeadingBlockDirective(text: string): boolean {
  return LEADING_BLOCK_DIRECTIVE_RE.test(text);
}
