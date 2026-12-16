/**
 * Egress gateway — inbound boundary for external content.
 *
 *   - `sanitize-markdown` — inbound auto-fetch exfil neutralization (Inc 5.2)
 */

export { neutralizeMarkdownExfil } from "./sanitize-markdown.js";
