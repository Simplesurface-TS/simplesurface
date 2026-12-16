/**
 * Sprint 27.1 — Block-as-context contract for canvas-driven Moe runs.
 *
 * Implements ADR-0009. Codifies the read-side projection any canvas
 * block produces when the analyst clicks "Ask Moe" (single-block) or
 * "Ask Moe with N" (multi-block selection).
 *
 * Critical de-risking insight: the analyst-to-Moe-with-block-context
 * flow already works end-to-end via `triggerBlockId` → server-side
 * `read_block`. Sprint 27.1 is polish + visibility (pre-fill the
 * textarea with a deterministic preview the analyst can edit), NOT a
 * new orchestrator path. So this type is consumed entirely on the
 * frontend — never persisted, never sent over the wire to the API.
 *
 * # Determinism contract
 *
 * `buildBlockContext(block)` MUST be pure: same `block.data` → same
 * `text`, byte-for-byte. No clock reads, no I/O, no LLM calls. This
 * is the eval-harness gate (Sprint 23 will hash MultiBlockContext for
 * replay fingerprinting).
 *
 * # Token-budget approximation
 *
 * `approxTokens` uses 4-chars-per-token heuristic — fast and
 * within ±15% of the real Anthropic tokenizer for English text.
 * Used only by the multi-block aggregator's budget guard; not the
 * orchestrator's actual count.
 *
 * # Skill-aware payload
 *
 * For `table` blocks with `aiProvenance` set, `payload` carries the
 * skill-shaped extras (perRowReasoning for research, methodology for
 * market-sizing, subject for swot) so a downstream skill can chain
 * without re-parsing the text. The text projection is still
 * authoritative for human reading.
 */

import type {
  BlockSummary,
  BlockTag,
  BlockType,
  CanvasBlock,
  ChartBlockData,
  GroupBlockData,
  ImageBlockData,
  NoteBlockData,
  ResearchPromptBlockData,
  SkillRefusalBlockData,
  TableAIProvenance,
  TableBlockData,
  TableColumn,
  TableRow,
  TextBlockData,
} from "./canvas.js";

/* ── Projection-driven tags (Sprint 27.2.4) ─────────────────── */

/**
 * Tags the projection layer attaches to a `BlockContext` based on
 * how the source content was condensed. Distinct from user-facing
 * `BlockTag` values (draft / verified / etc.) — these communicate
 * to downstream consumers (Moe + the eval harness) that the text
 * field is NOT a faithful representation of the full block.
 *
 * - `"truncated"` — the projection cut content to fit a per-variant
 *   cap (existing Sprint 27.1 behavior). Moe sees the head of the
 *   block plus a "[truncated; N chars total]" marker.
 * - `"summarized"` — the projection used a fresh `BlockSummary` from
 *   the cached block data (Sprint 27.2.4). Moe sees an LLM-generated
 *   condensed prose digest in lieu of the truncation tail.
 */
export type ProjectionTag = "truncated" | "summarized";

/* ── BlockContext (single block) ──────────────────────────────── */

export interface BlockContext {
  /** Schema version. v1 is baseline. Bumped if the contract changes
   *  in a way evals can't tolerate. */
  version: 1;

  /** The block this context was derived from. */
  blockId: string;
  blockType: BlockType;

  /** A structured, deterministic text projection Moe ingests. */
  text: string;

  /** Optional structured payload for skills that want to read the
   *  block natively rather than re-parse `text`. */
  payload?: Record<string, unknown>;

  /** Source ids the block is anchored to (block.sourceIds). */
  sourceIds: string[];

  /**
   * Tags attached to the projection. Carries both the user-facing
   * `BlockTag` values copied from `block.tags` (draft / verified /
   * needs-review / client-ready / stale) AND, when applicable, the
   * projection-driven `ProjectionTag` values ("truncated" /
   * "summarized") that reveal whether the `text` field is a faithful
   * representation of the full block.
   *
   * Sprint 27.2.4 — projection tags appended at the end of the array
   * after user tags so existing assertions on user tags stay stable
   * when no projection collapse occurred.
   */
  tags: (BlockTag | ProjectionTag)[];

  /** AI-provenance metadata when the block is a skill result. */
  aiProvenance?: TableAIProvenance;

  /** Token estimate for `text` (4 chars/token approximation). */
  approxTokens: number;
}

/* ── MultiBlockContext (N blocks selected) ───────────────────── */

export interface MultiBlockContext {
  /** Schema version. */
  version: 1;

  /** Per-block contexts that fit within the token budget, ordered
   *  spatial top-to-bottom (then left-to-right at same Y). */
  blocks: BlockContext[];

  /** True when one or more blocks were dropped due to budget. */
  truncated: boolean;

  /** When `truncated` is true, this carries the count of dropped
   *  blocks (analyst-facing surface: "8 of 20 blocks attached").
   *  When false, equals 0. */
  droppedCount: number;

  /** Unique source ids across all included blocks (deduped). */
  sourceIds: string[];

  /** Combined text projection for prompt pre-fill. Sections separated
   *  by `\n\n---\n\n` so the analyst sees clear block boundaries and
   *  Moe's tokenizer doesn't merge them. */
  aggregateText: string;
}

/* ── Token estimate ──────────────────────────────────────────── */

/**
 * Approximate token count for a text string. 4 chars/token is the
 * standard rule of thumb for English; for non-English / code-heavy
 * text this under- or over-counts by ~15%. Fast (no tokenizer
 * import) and good enough for budget-guard purposes.
 */
export function approximateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/* ── Staleness gate (Sprint 27.2.4) ──────────────────────────── */

/**
 * Current summarization model identifier. Mirrors `SUMMARIZE_MODEL`
 * exported by `apps/api/src/lib/summarize/index.ts` (Sprint 27.2.2).
 *
 * MUST stay byte-equal to the api-side constant. The two are kept
 * in sync deliberately by code review (no shared import — the api
 * side imports the Anthropic SDK and we do not want that pulled
 * into the web bundle via packages/shared). If the api-side bumps
 * its `SUMMARIZE_MODEL`, this constant MUST be bumped in the same
 * PR or every cached summary projects as fresh against the wrong
 * model identifier.
 *
 * Per `docs/SPRINT_27_2_DESIGN.md` §3.4 staleness gate: a cached
 * `BlockSummary` is FRESH (consumable) iff
 *   `summary.model === SUMMARIZE_MODEL_CURRENT`
 *   AND `summary.promptVersion === SUMMARIZE_PROMPT_VERSION_CURRENT`
 *   AND `summary.sourceHash === computeSourceHash(currentSourceText)`.
 * Any mismatch falls back to truncation; the trigger (Sprint 27.2.3)
 * recomputes on the next edit cycle.
 */
export const SUMMARIZE_MODEL_CURRENT = "claude-haiku-4-5";

/**
 * Current summarization prompt template version. Mirrors
 * `SUMMARIZE_PROMPT_VERSION` from `apps/api/src/lib/summarize/index.ts`.
 * MUST stay in sync with the api-side constant — see the JSDoc for
 * `SUMMARIZE_MODEL_CURRENT` above for the rationale.
 */
export const SUMMARIZE_PROMPT_VERSION_CURRENT = "1.0.0";

/**
 * Length of the SHA-256 hex prefix retained as the `sourceHash`.
 * MUST equal `SOURCE_HASH_HEX_LEN` in `apps/api/src/lib/summarize/index.ts`
 * — the projection-side staleness check compares against the api-side
 * write directly. 16 hex chars = 64 bits; sufficient for staleness
 * bucketing (we are not defending against adversarial collisions).
 */
const SOURCE_HASH_HEX_LEN = 16;

/* ── SHA-256 (pure JS, sync, browser+Node) ────────────────────── */

/**
 * Pure-JS synchronous SHA-256. Lifted into packages/shared because the
 * staleness check is invoked synchronously from `buildBlockContext`
 * (which has a determinism + sync contract per Sprint 27.1) and runs
 * in BOTH the Node API runtime AND the Next.js browser bundle. We
 * deliberately avoid:
 *   - `node:crypto` — Node-only, breaks the web bundle without a
 *     Webpack polyfill.
 *   - `globalThis.crypto.subtle.digest()` — async, would force every
 *     `projectText` / `projectTable` / `projectNote` (and transitively
 *     `buildBlockContext`) onto a Promise return type, breaking the
 *     determinism contract.
 *
 * The implementation follows FIPS 180-4 §6.2 (SHA-256). Exposed as
 * a private module helper; consumers call `computeSourceHash()` only.
 *
 * MUST produce byte-identical output to the api-side
 * `computeSourceHash()` in `apps/api/src/lib/summarize/index.ts` for
 * the same input string — that function uses `node:crypto`'s
 * SHA-256 + `.slice(0, SOURCE_HASH_HEX_LEN)`. Verified by the
 * deterministic-hash unit tests below.
 */
// TextEncoder is a runtime global in both Node 18+ and modern browsers.
// `packages/shared` deliberately doesn't pull in `@types/node` (cross-runtime
// neutrality) and doesn't add `"DOM"` to its tsconfig lib (avoids leaking
// browser globals into api code). Declaring the minimum surface inline is
// the smallest fix; the runtime contract is unchanged.
declare const TextEncoder: {
  new (): { encode(input: string): Uint8Array };
};

function sha256Hex(input: string): string {
  // SHA-256 round constants (first 32 bits of the fractional parts
  // of the cube roots of the first 64 primes 2..311).
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  // Initial hash values (first 32 bits of the fractional parts of
  // the square roots of the first 8 primes 2..19).
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  // UTF-8 encode. Both Node and modern browsers expose TextEncoder.
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;

  // Pad the message: append 0x80, then zeros until length ≡ 56 (mod 64),
  // then 8 bytes big-endian bit length.
  const padLen = (bytes.length % 64 < 56 ? 56 : 120) - (bytes.length % 64);
  const padded = new Uint8Array(bytes.length + padLen + 8);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  // Bit length as 64-bit big-endian. Lengths > 2^32 bits won't happen
  // for canvas blocks (cap is in millions of chars, well under 2^29
  // bits), so the high 4 bytes are always zero.
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 4, bitLen >>> 0, false);
  // High 32 bits: zero (string lengths small)
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x1_0000_0000) >>> 0, false);

  // Process each 512-bit (64-byte) chunk.
  const W = new Uint32Array(64);
  for (let chunk = 0; chunk < padded.length; chunk += 64) {
    for (let i = 0; i < 16; i++) {
      W[i] = dv.getUint32(chunk + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15]!, 7) ^ rotr(W[i - 15]!, 18) ^ (W[i - 15]! >>> 3);
      const s1 = rotr(W[i - 2]!, 17) ^ rotr(W[i - 2]!, 19) ^ (W[i - 2]! >>> 10);
      W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) >>> 0;
    }

    let a = H[0]!,
      b = H[1]!,
      c = H[2]!,
      d = H[3]!,
      e = H[4]!,
      f = H[5]!,
      g = H[6]!,
      h = H[7]!;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i]! + W[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const mj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + mj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    H[0] = (H[0]! + a) >>> 0;
    H[1] = (H[1]! + b) >>> 0;
    H[2] = (H[2]! + c) >>> 0;
    H[3] = (H[3]! + d) >>> 0;
    H[4] = (H[4]! + e) >>> 0;
    H[5] = (H[5]! + f) >>> 0;
    H[6] = (H[6]! + g) >>> 0;
    H[7] = (H[7]! + h) >>> 0;
  }

  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += H[i]!.toString(16).padStart(8, "0");
  }
  return hex;
}

function rotr(n: number, bits: number): number {
  return ((n >>> bits) | (n << (32 - bits))) >>> 0;
}

/**
 * Compute the projection-side `sourceHash` for a candidate text. The
 * input MUST be the same canonical text the api-side `summarizeBlock`
 * passed to its `computeSourceHash()` (i.e., the projection of the
 * block-data variant to its summarization input — see the per-variant
 * helpers below: `textSummaryInput`, `tableSummaryInput`,
 * `noteSummaryInput`).
 *
 * Returns the same `SHA-256(...).slice(0, 16)` hex prefix the api-side
 * helper produces. If they ever diverge, every cached summary will
 * project as stale and the trigger will needlessly re-summarize on
 * every read — the regression is loud (cost spike + telemetry) rather
 * than silent.
 */
export function computeSourceHash(text: string): string {
  return sha256Hex(text).slice(0, SOURCE_HASH_HEX_LEN);
}

/**
 * Returns true if the given `BlockSummary` is fresh against the
 * projection-side current model + prompt version + a freshly-computed
 * `sourceHash` of the supplied current source text. Any mismatch on
 * any of the three legs returns false, and the projection falls back
 * to truncation (existing Sprint 27.1 behavior). The Sprint 27.2.3
 * trigger eventually recomputes the summary on a subsequent edit.
 *
 * Pure: no I/O, no clock reads, deterministic.
 */
export function isSummaryFresh(summary: BlockSummary, currentText: string): boolean {
  return (
    summary.model === SUMMARIZE_MODEL_CURRENT &&
    summary.promptVersion === SUMMARIZE_PROMPT_VERSION_CURRENT &&
    summary.sourceHash === computeSourceHash(currentText)
  );
}

/* ── Per-variant summarization input helpers ─────────────────── */

/**
 * Project a TextBlockData to the canonical text the api-side
 * `summarizeBlock` hashes. MUST stay in sync with
 * `apps/api/src/lib/summarize/index.ts` — its `projectBlockToText`
 * for the "text" branch returns `data.content ?? ""` exactly.
 */
function textSummaryInput(d: TextBlockData): string {
  return d.content ?? "";
}

/**
 * Project a NoteBlockData to the canonical text the api-side
 * `summarizeBlock` hashes. MUST stay in sync with the api-side
 * `projectBlockToText` for the "note" branch (returns
 * `data.content ?? ""`).
 */
function noteSummaryInput(d: NoteBlockData): string {
  return d.content ?? "";
}

/**
 * Project a TableBlockData to the canonical text the api-side
 * `summarizeBlock` hashes.
 *
 * MUST stay in sync with `apps/api/src/lib/summarize/index.ts`'s
 * `projectBlockToText` for the "table" branch, byte-for-byte:
 *
 *   1. CSV-like header: column names joined with ", ".
 *   2. Each row: cells joined with ", " in column order.
 *   3. Header + rows joined with "\n".
 *   4. When `aiProvenance` is set, prepend
 *      "${title} (${skillName})\n".
 *
 * If the api-side flatten ever changes, this MUST change too or
 * every legacy summary will project as stale (loud regression).
 */
function tableSummaryInput(d: TableBlockData): string {
  const headerLine = d.columns.map((c) => c.name).join(", ");
  const rowLines = d.rows.map((r) => d.columns.map((c) => r.cells[c.id] ?? "").join(", "));
  const body = [headerLine, ...rowLines].join("\n");
  return d.aiProvenance ? `${d.aiProvenance.title} (${d.aiProvenance.skillName})\n${body}` : body;
}

/* ── Per-block-type text projections ─────────────────────────── */

const TABLE_PREFILL_ROW_LIMIT = 8;
const TEXT_PREFILL_CHAR_LIMIT = 1200;

/**
 * Internal projection-result shape — Sprint 27.2.4 added the
 * `projectionTags` field so the caller (`buildBlockContext`) knows
 * whether to append `"truncated"` or `"summarized"` to the merged
 * `BlockContext.tags` array. Returning a tuple from each projection
 * keeps the projection-vs-tag knowledge co-located and avoids a
 * second round of post-projection inspection.
 */
interface ProjectionResult {
  text: string;
  projectionTags: ProjectionTag[];
}

/**
 * Format a summarized projection. Wraps the cached summary text in
 * the `[summary; full content: N chars]` annotation the design
 * doc (§3.8) requires, so Moe sees that the projection is a digest
 * rather than the full source. Without the annotation Moe might
 * confidently mis-cite or under-count.
 *
 * The annotation string is locked down as the single source of
 * truth — eval-harness fingerprints rely on it being byte-stable.
 */
function summarizedProjection(
  summary: BlockSummary,
  fullContentLengthChars: number
): ProjectionResult {
  const annotation = `\n[summary; full content: ${fullContentLengthChars} chars]`;
  return {
    text: `${summary.text}${annotation}`,
    projectionTags: ["summarized"],
  };
}

/**
 * Cheap "does this look like markup" check — TipTap's `getHTML()` always
 * wraps content in block tags (`<p>`, `<h1-3>`, `<ul><li>…`), so a leading
 * `<...>` is a reliable signal without a full parser.
 */
function looksLikeHtml(s: string): boolean {
  const t = s.trimStart();
  return t.startsWith("<") && t.includes(">");
}

const HTML_SCRIPT_OR_STYLE_RE = /<(script|style)[^>]*>[\s\S]*?<\/\1>/gi;
const HTML_SELF_CLOSING_BREAK_RE = /<(?:br|hr)\s*\/?>/gi;
const HTML_DOUBLE_NEWLINE_CLOSE_RE = /<\/(?:p|blockquote|h[1-6])>/gi;
const HTML_SINGLE_NEWLINE_CLOSE_RE = /<\/(?:li|div|tr|pre)>/gi;

/**
 * DOM-free HTML → readable text. `block-context.ts` must stay pure and
 * environment-agnostic (no `DOMParser` guarantee), so this can't reuse the
 * browser-only walker `block-clipboard.ts` uses for the identical job —
 * it inserts newlines at block boundaries via regex instead of a real DOM
 * walk. Lossy on malformed/deeply-nested markup, but TipTap's own output is
 * always well-formed, flat block tags.
 *
 * Without this, `TextBlockData.content` (TipTap's raw `getHTML()` — the
 * type comment's "or plain text" is legacy; every current writer emits
 * HTML) leaked literal `<h2>`/`<li>` tags into the analyst-visible "Ask
 * Moe" pre-fill textarea.
 */
function htmlToReadableText(html: string): string {
  if (!looksLikeHtml(html)) return html;
  return (
    html
      .replace(HTML_SCRIPT_OR_STYLE_RE, "")
      .replace(HTML_SELF_CLOSING_BREAK_RE, "\n")
      .replace(HTML_DOUBLE_NEWLINE_CLOSE_RE, "\n\n")
      .replace(HTML_SINGLE_NEWLINE_CLOSE_RE, "\n")
      .replace(/<\/?[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      // FIXES-AUDIT-2026-07-10 PR 5 (#646) — &amp; MUST decode LAST. These are
      // chained replaces, so decoding &amp; first can synthesize a NEW &lt;/
      // &gt;/&quot;/&#39; token that the later replace then wrongly decodes a
      // second time: literal user text "&lt;" is stored as "&amp;lt;"; decoding
      // &amp; first turns it into "&lt;", which the &lt; replace then turns into
      // "<" — a double-decode. Decoding the other entities first (they can't
      // match inside "&amp;...", which has no bare "&" of its own) and &amp;
      // last leaves "&amp;lt;" untouched until the final step, where it
      // correctly becomes the literal text "&lt;".
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

function projectText(d: TextBlockData): ProjectionResult {
  // Sprint 27.2.4 — when a fresh cached summary exists, project it
  // in lieu of the truncation tail. The staleness gate (model +
  // promptVersion + sourceHash) drops back to the legacy truncation
  // path on any mismatch so a stale cache never silently misleads.
  if (d.summary) {
    const sourceText = textSummaryInput(d);
    if (isSummaryFresh(d.summary, sourceText)) {
      return summarizedProjection(d.summary, d.content.length);
    }
  }

  const plain = htmlToReadableText(d.content);
  const truncated = plain.length > TEXT_PREFILL_CHAR_LIMIT;
  const body = truncated
    ? `${plain.slice(0, TEXT_PREFILL_CHAR_LIMIT)}…\n[truncated; ${plain.length} chars total]`
    : plain;
  const text = d.caption ? `${body}\n— ${d.caption}` : body;
  return {
    text,
    projectionTags: truncated ? ["truncated"] : [],
  };
}

function projectTable(d: TableBlockData): ProjectionResult {
  // Sprint 27.2.4 — fresh cached summary takes precedence over the
  // row-truncation path. The summary's input string is the same
  // CSV-like flatten the api-side summarizeBlock hashes (see
  // `tableSummaryInput` JSDoc); any divergence in the flatten
  // surfaces as a hash mismatch and falls back to truncation.
  if (d.summary) {
    const sourceText = tableSummaryInput(d);
    if (isSummaryFresh(d.summary, sourceText)) {
      return summarizedProjection(d.summary, sourceText.length);
    }
  }

  // Skip citation columns — their cell value is just "[N]" rank
  // labels; the source metadata isn't useful in a prompt pre-fill
  // (Moe gets the source-id resolved server-side via read_block).
  const visibleCols = d.columns.filter((c: TableColumn) => c.type !== "citation");
  if (visibleCols.length === 0 || d.rows.length === 0) {
    return { text: "[empty table]", projectionTags: [] };
  }

  const provHeader = d.aiProvenance ? `${d.aiProvenance.title}\n` : "";

  if (d.dataLayout === "grid" && d.gridConfig) {
    // Grid mode (SWOT 2x2). Group by quadrant.
    const groupCol = d.gridConfig.groupColId;
    let gridTruncated = false;
    const sections = d.gridConfig.groups.map((g) => {
      const groupRows = d.rows.filter((r) => r.cells[groupCol] === g.key);
      if (groupRows.length > TABLE_PREFILL_ROW_LIMIT) {
        gridTruncated = true;
      }
      const bullets = groupRows
        .slice(0, TABLE_PREFILL_ROW_LIMIT)
        .map((r) => {
          const parts = visibleCols
            .filter((c) => c.id !== groupCol)
            .map((c) => r.cells[c.id] || "")
            .filter(Boolean)
            .join(" · ");
          return `  - ${parts}`;
        })
        .join("\n");
      return `${g.title}:\n${bullets || "  (no items)"}`;
    });
    return {
      text: `${provHeader}${sections.join("\n\n")}`,
      projectionTags: gridTruncated ? ["truncated"] : [],
    };
  }

  // Flat table.
  const rowsToShow = d.rows.slice(0, TABLE_PREFILL_ROW_LIMIT);
  const truncated = d.rows.length > TABLE_PREFILL_ROW_LIMIT;
  const moreRows = truncated ? `\n[${d.rows.length - TABLE_PREFILL_ROW_LIMIT} more rows…]` : "";
  const headers = visibleCols.map((c) => c.name).join(" | ");
  const rows = rowsToShow
    .map((r: TableRow) => visibleCols.map((c) => r.cells[c.id] || "").join(" | "))
    .join("\n");
  return {
    text: `${provHeader}${headers}\n${rows}${moreRows}`,
    projectionTags: truncated ? ["truncated"] : [],
  };
}

function projectNote(d: NoteBlockData): ProjectionResult {
  // Sprint 27.2.4 — fresh cached summary takes precedence; otherwise
  // we project the full content (notes are typically short, so
  // there is no truncation cap on the legacy path).
  if (d.summary) {
    const sourceText = noteSummaryInput(d);
    if (isSummaryFresh(d.summary, sourceText)) {
      return summarizedProjection(d.summary, d.content.length);
    }
  }

  const title = d.title ? `${d.title} ` : "";
  return {
    text: `[${d.category}] ${title}${d.content}`.trim(),
    projectionTags: [],
  };
}

function projectGroup(d: GroupBlockData): ProjectionResult {
  return {
    text: `Group "${d.label}" — ${d.childIds.length} child block${
      d.childIds.length === 1 ? "" : "s"
    }`,
    projectionTags: [],
  };
}

function projectResearchPrompt(d: ResearchPromptBlockData): ProjectionResult {
  const skill = d.skillName ?? "research";
  return {
    text: `Research-prompt block (skill: ${skill}, status: ${d.status})\n${d.prompt}`,
    projectionTags: [],
  };
}

function projectSkillRefusal(d: SkillRefusalBlockData): ProjectionResult {
  const sugg = d.refusal.suggestions?.length
    ? `\nSuggestions:\n${d.refusal.suggestions.map((s) => `  - ${s}`).join("\n")}`
    : "";
  const clarif = d.refusal.clarification ? `\n${d.refusal.clarification}` : "";
  return {
    text: `${d.skillName} refused — ${d.refusal.reason}${clarif}${sugg}`,
    projectionTags: [],
  };
}

function projectImage(d: ImageBlockData): ProjectionResult {
  const parts: string[] = [];
  if (d.alt) parts.push(`[Image: ${d.alt}]`);
  else parts.push("[Image extracted from PDF]");
  if (d.caption) parts.push(`— ${d.caption}`);
  parts.push(`(${d.widthPx}×${d.heightPx}px)`);
  return { text: parts.join(" "), projectionTags: [] };
}

/**
 * Sprint 37B — chart block projection.
 *
 * Renders a textual digest of a chart so Moe can read its data in a
 * follow-up turn (e.g. "what's the YoY growth in this chart?") without
 * needing the SVG. We dump the title + kind + per-series points,
 * capped at 12 points per series so a chart with 60 monthly points
 * doesn't blow the context budget.
 */
function projectChart(d: ChartBlockData): ProjectionResult {
  const titleLine = d.title ? `${d.title} (${d.kind} chart)` : `${d.kind} chart`;
  const seriesLines = d.series.map((s) => {
    const head = s.values
      .slice(0, 12)
      .map((p) => `${p.x}=${p.y}`)
      .join(", ");
    const tail = s.values.length > 12 ? ` …(+${s.values.length - 12} more)` : "";
    return `  ${s.name}: ${head}${tail}`;
  });
  const provHeader = d.aiProvenance
    ? `${d.aiProvenance.title} (${d.aiProvenance.skillName})\n`
    : "";
  return {
    text: `${provHeader}${titleLine}\n${seriesLines.join("\n")}`,
    projectionTags: [],
  };
}

/* ── buildBlockContext ───────────────────────────────────────── */

/**
 * Build a `BlockContext` from a canvas block. Pure function — same
 * input always produces same output. Throws on never-types so a
 * future block type addition gets a hard compile error here rather
 * than silently producing empty context.
 */
export function buildBlockContext(block: CanvasBlock): BlockContext {
  let projection: ProjectionResult;
  let payload: Record<string, unknown> | undefined;
  let aiProvenance: TableAIProvenance | undefined;

  const d = block.data;
  switch (d.type) {
    case "text":
      projection = projectText(d);
      break;
    case "table":
      projection = projectTable(d);
      if (d.aiProvenance) {
        aiProvenance = d.aiProvenance;
        // Forward skill-specific extras as the structured payload
        // so a downstream skill (Forecast reading market-sizing
        // tier extras, e.g.) can avoid re-parsing the text.
        if (d.aiProvenance.extras) {
          payload = { ...d.aiProvenance.extras };
        }
      }
      break;
    case "note":
      projection = projectNote(d);
      break;
    case "group":
      projection = projectGroup(d);
      payload = { childIds: d.childIds };
      break;
    case "researchPrompt":
      projection = projectResearchPrompt(d);
      payload = {
        prompt: d.prompt,
        status: d.status,
        ...(d.skillName ? { skillName: d.skillName } : {}),
        resultBlockIds: d.resultBlockIds,
      };
      break;
    case "skillRefusal":
      projection = projectSkillRefusal(d);
      payload = {
        skillRunId: d.skillRunId,
        skillName: d.skillName,
        reason: d.refusal.reason,
      };
      break;
    case "image":
      projection = projectImage(d);
      payload = {
        gcsPath: d.gcsPath,
        widthPx: d.widthPx,
        heightPx: d.heightPx,
      };
      break;
    case "code":
      // Code blocks: project the content with language tag for downstream consumers.
      projection = {
        text: `\`\`\`${d.language ?? "plaintext"}\n${d.content ?? ""}\n\`\`\``,
        projectionTags: [],
      };
      payload = {
        language: d.language ?? "plaintext",
        content: d.content ?? "",
        ...(d.filename ? { filename: d.filename } : {}),
      };
      break;
    case "chart":
      projection = projectChart(d);
      // Forward the chart's structured shape as the payload so a
      // downstream skill chained off this block can re-read the
      // points without parsing the text projection.
      payload = {
        kind: d.kind,
        ...(d.title ? { title: d.title } : {}),
        series: d.series,
      };
      if (d.aiProvenance) {
        aiProvenance = d.aiProvenance;
      }
      break;
    default: {
      // Exhaustiveness check — adding a new BlockData variant
      // without extending the switch above produces a TS error here.
      const _exhaustive: never = d;
      throw new Error(
        `buildBlockContext: unhandled block-data type ${JSON.stringify(_exhaustive)}`
      );
    }
  }

  // Sprint 27.2.4 — merge user tags (block.tags) with projection
  // tags ("truncated" / "summarized") emitted by the per-variant
  // projector. User tags come first so existing assertions on user
  // tags stay stable when no projection collapse occurred; the
  // projection tag (if any) is appended.
  const tags: (BlockTag | ProjectionTag)[] = [...block.tags, ...projection.projectionTags];

  return {
    version: 1,
    blockId: block.id,
    blockType: block.type,
    text: projection.text,
    ...(payload ? { payload } : {}),
    sourceIds: block.sourceIds ?? [],
    tags,
    ...(aiProvenance ? { aiProvenance } : {}),
    approxTokens: approximateTokens(projection.text),
  };
}

/* ── Multi-block aggregation ─────────────────────────────────── */

/**
 * Default token budget for the multi-block aggregator. 8000 tokens
 * leaves ~190K of the 200K Sonnet/Opus context window for: the system
 * prompt (~3K), tool definitions (~2K), chat history (variable), the
 * analyst's typed prompt, and Moe's reply. Well under the cliff.
 *
 * Exposed as a const so tests can override + future tuning is one
 * edit. NOT a runtime-tunable env var — eval determinism requires
 * a fixed budget.
 */
export const MULTI_BLOCK_TOKEN_BUDGET = 8000;

/**
 * Aggregate N block contexts into a single MultiBlockContext.
 *
 * Order: spatial top-to-bottom, ties broken left-to-right. This is
 * the analyst's natural reading order on a canvas. Doing it
 * deterministically (rather than analyst's selection-click order)
 * keeps the eval harness fingerprintable.
 *
 * Budget: drop blocks from the END of the ordered list when the
 * cumulative token count exceeds `MULTI_BLOCK_TOKEN_BUDGET`. Never
 * truncate mid-block — the per-block text projection already does
 * its own row-limit / char-limit truncation.
 */
export function buildMultiBlockContext(blocks: CanvasBlock[]): MultiBlockContext {
  if (blocks.length === 0) {
    return {
      version: 1,
      blocks: [],
      truncated: false,
      droppedCount: 0,
      sourceIds: [],
      aggregateText: "",
    };
  }

  // Sort first (spatial reading order), then build contexts. Doing
  // it in this order means the budget guard drops the bottom-right
  // blocks first, which matches "the analyst put the more important
  // stuff at the top" intuition.
  const sortedBlocks = [...blocks].sort((a, b) => {
    if (a.y !== b.y) return a.y - b.y;
    return a.x - b.x;
  });

  const allContexts = sortedBlocks.map(buildBlockContext);

  const fitted: BlockContext[] = [];
  let used = 0;
  for (const ctx of allContexts) {
    if (used + ctx.approxTokens > MULTI_BLOCK_TOKEN_BUDGET) break;
    fitted.push(ctx);
    used += ctx.approxTokens;
  }

  // Dedupe sources across the fitted blocks, preserving first-seen
  // order so the citation pill ordering stays stable per call.
  const seenSources = new Set<string>();
  const sourceIds: string[] = [];
  for (const ctx of fitted) {
    for (const sid of ctx.sourceIds) {
      if (!seenSources.has(sid)) {
        seenSources.add(sid);
        sourceIds.push(sid);
      }
    }
  }

  const aggregateText = fitted.map((c) => c.text).join("\n\n---\n\n");

  return {
    version: 1,
    blocks: fitted,
    truncated: fitted.length < allContexts.length,
    droppedCount: allContexts.length - fitted.length,
    sourceIds,
    aggregateText,
  };
}

/* ── Pre-fill string formatters ──────────────────────────────── */

/**
 * Format a single-block context as a Moe textarea pre-fill. The
 * analyst sees this in the input field on Ask-Moe click; they can
 * edit, append, or delete before sending.
 *
 * Format:
 *   Context from canvas block "{label}":
 *   {projection.text}
 *
 * (One blank line follows so the analyst's typing starts cleanly
 * below the context block.)
 */
export function formatBlockContextPrefill(ctx: BlockContext, label: string): string {
  return `Context from canvas block "${label}":\n${ctx.text}\n\n`;
}

/**
 * Format a multi-block context as a pre-fill. Includes a count line
 * and a truncation note when blocks were dropped.
 */
export function formatMultiBlockContextPrefill(ctx: MultiBlockContext): string {
  if (ctx.blocks.length === 0) return "";
  const truncationNote = ctx.truncated
    ? ` (${ctx.droppedCount} additional block${
        ctx.droppedCount === 1 ? "" : "s"
      } trimmed for context budget)`
    : "";
  return `Context from ${ctx.blocks.length} canvas block${
    ctx.blocks.length === 1 ? "" : "s"
  }${truncationNote}:\n${ctx.aggregateText}\n\n`;
}
