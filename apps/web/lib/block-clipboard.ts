/**
 * Block ↔ OS clipboard interop (Sprint 12).
 *
 * Canvas blocks copy OUT as rich clipboard payloads (text/plain +
 * text/html) that paste sensibly into both external tools (Word,
 * Excel, Gmail) and our own OnlyOffice editor (DOCX/XLSX/PPTX).
 * Symmetrically, external clipboard content (Excel selection, Word
 * paragraph, OnlyOffice cell range) can paste IN and become canvas
 * blocks — table for <table> / TSV, text for <p>/<h1-3>.
 *
 * Why this module exists:
 *   - Hero Workflow #1 in the PRD: open DOCX → copy table → paste into
 *     canvas → trigger Moe → copy updated artifact → paste back into
 *     DOCX. Native browser clipboard is the entire interaction; the
 *     CTPO has explicitly rejected a "Send to..." picker UI.
 *   - Keeping all (de)serialization logic in one module means the
 *     block-shell floating panel (post-Phase 3), the Ctrl+C handler, and the paste
 *     interceptor all share one definition of "what is this block's
 *     clipboard representation?" — no drift across entry points.
 *
 * Design choices worth knowing (Sprint 12 locks):
 *   - text/plain + text/html only. No custom MIME types — we lose
 *     interop with anything that isn't Blitz, and OnlyOffice's HTML-
 *     paste handler does the OOXML mapping for us.
 *   - Inline styles preferred over class names — OOXML has no class
 *     concept, so inline `style="..."` is the right vehicle for
 *     borders/font weight/alignment.
 *   - Images copy as base64 inline `data:` URLs (CTPO direction):
 *     downloaded DOCX must be self-contained — analysts open files
 *     weeks later, on planes, in offline meetings. A signed URL that
 *     expires between paste and presentation is the demo-killer bug.
 *     Hard cap 2MB — over that we skip with a discreet toast.
 *   - Image PASTE into canvas is deferred to Sprint 12.X. When pasting
 *     HTML that contains <img>, we silently skip the image and keep
 *     the surrounding text/tables. Network upload on Ctrl-V brings
 *     async state, error UX, and GCS quota concerns that aren't
 *     gating the demo.
 *   - Notes are stored as markdown (textarea + react-markdown render).
 *     They convert to HTML with `marked` (GFM), so tables, lists, links
 *     and bold/italic paste as real structure.
 *   - TSV (not CSV) for table plain text. Excel/Google Sheets handle
 *     TSV natively with no import dialog; CSV would prompt. Cells
 *     containing literal tabs or newlines are NOT quoted (TSV has no
 *     official escape syntax) — they're replaced with single spaces,
 *     matching Excel's own copy-out behavior.
 *
 * Latent Pass 15 bug fixed inline: text-block content is Tiptap's
 * `editor.getHTML()` output (HTML), but the old `extractTiptapText`
 * helper only recognised JSON. The fallback path emitted raw HTML
 * tags as "plain text" — visible to anyone who pasted a text block
 * into a terminal or notepad. Now we DOM-parse and walk text nodes
 * so plain output is genuinely plain regardless of storage shape.
 */

import { Marked } from "marked";
import type {
  BlockData,
  CanvasBlock,
  CitationCellData,
  NoteBlockData,
  TableBlockData,
  TableColumn,
  TableRow,
  TextBlockData,
} from "@simplesurface/shared";

/**
 * What one "copy a canvas block" operation produces. `plain` is always
 * present; `html` is present whenever we have a meaningful rich
 * representation. `description` is the user-facing toast line — short
 * enough to fit a subtle toast without truncation.
 */
export interface ClipboardPayload {
  plain: string;
  html?: string;
  description: string;
}

/**
 * Discriminated result of `blockToClipboard`. The async path needs to
 * differentiate between "ok, here's the payload", "skipped because the
 * source is over-cap or unsupported but the user should know why", and
 * "block type has no clipboard representation". The two callers
 * (BlockFrame Copy button + Ctrl+C handler) each toast based on the
 * variant — silent skips would feel like the action did nothing.
 */
export type ClipboardResult =
  | { kind: "ok"; payload: ClipboardPayload }
  | { kind: "skip"; toast: string }
  | { kind: "unsupported" };

/**
 * Self-paste dedupe marker (filed-bug fix, 2026-05).
 *
 * When the user Ctrl+C's a canvas block and Ctrl+V's onto the same
 * canvas, the paste handler used to call `parseClipboardToBlocks` on
 * its own emitted HTML and spawn a *duplicate* block — block A still
 * exists, block B is created. Visual duplicate, bad UX.
 *
 * Fix: every block we emit prepends an HTML comment marker
 *   <!-- blitz:block-source=<blockId>:<workspaceId> -->
 * to its `text/html` payload. On the paste side, `parseClipboardToBlocks`
 * scans for the marker and surfaces it as `sourceBlockId` /
 * `sourceWorkspaceId` on each parsed item; the canvas paste handler
 * then skips items whose source still lives on the current canvas.
 *
 * External paste (Word, Excel, OnlyOffice tables → canvas blocks)
 * is unaffected — those payloads never carry the marker, so they fall
 * through to the existing create-new-block path. Hero Workflow #1
 * (DOCX → canvas → edit → DOCX) is preserved.
 *
 * The marker is wrapped in an HTML comment so it's invisible when this
 * clipboard payload is pasted into Word/Excel/OnlyOffice — comments
 * don't render. Only OUR paste handler scans for it.
 */
export const BLITZ_BLOCK_SOURCE_MARKER_PREFIX = "<!-- blitz:block-source=";
const BLITZ_BLOCK_SOURCE_MARKER_RE =
  /<!--\s*blitz:block-source=([A-Za-z0-9_-]+)(?::([A-Za-z0-9_-]*))?\s*-->/;

/**
 * One unit of "what kind of canvas block(s) should this paste become?"
 * Returned in the order the source HTML had them so multi-element
 * pastes can stack vertically on the canvas.
 *
 * - `table`: emit a TableBlockData — `parseHtmlTable` / `parseTsv`
 *   already produce the column/row shape.
 * - `text`: emit a TextBlockData with `content` set to a Tiptap-
 *   compatible HTML string. Tiptap accepts arbitrary HTML on init
 *   and downgrades unknown tags, so we don't need a strict
 *   sanitizer — just an allowed-tags allowlist that strips <img>
 *   (per Sprint 12 lock) and stylistic noise from MS-Word HTML.
 */
export type ParsedBlock = (
  | { kind: "table"; columns: string[]; rows: string[][] }
  | { kind: "text"; html: string }
) & {
  /**
   * When the clipboard HTML carried a self-paste marker, these surface
   * the originating block + workspace so the canvas paste handler can
   * decide whether to dedupe (block still on canvas → skip) or create
   * (block was deleted / pasted into a different workspace → recreate).
   * Undefined for external paste (no marker present).
   */
  sourceBlockId?: string;
  sourceWorkspaceId?: string;
};

/**
 * A table parsed out of pasted clipboard content (HTML or TSV).
 * Kept as a separate alias so `parseClipboardToTable` callers don't
 * have to discriminate on a union when they've narrowed to "looking
 * for tables only".
 */
export interface ParsedTable {
  columns: string[];
  rows: string[][];
}

/* ── Image paste helper (Sprint 37C) ──────────────────────── */

/**
 * Pull every `image/*` File off a clipboard items list.
 *
 * The canvas-area paste handler (Sprint 37C) uses this to spawn
 * image blocks when the user pastes a screenshot from Snipping Tool /
 * macOS Screenshot / "Copy image" out of a browser / a Word inline
 * image. The original Sprint 12 handler only read text/html + text/plain
 * and silently dropped image bytes.
 *
 * - Skips non-`file`-kind entries (text, html, uri-list).
 * - Skips file items whose MIME type doesn't start with `image/`
 *   (e.g. a PDF dragged from a file manager — drag-drop has its
 *   own path through apiUploadFile; paste only ever handles images).
 * - Preserves clipboard order so the paste handler's horizontal
 *   stagger reads left-to-right matching what the user copied.
 *
 * Returns `[]` for `null` / `undefined` / empty input — Safari has
 * historically delivered `null` for `clipboardData.items` on some
 * keyboard pastes, and the caller must not throw on that path.
 */
export function extractImageFilesFromClipboard(
  items: DataTransferItemList | null | undefined
): File[] {
  if (!items || items.length === 0) return [];
  const out: File[] = [];
  // Array.from is the cross-browser way to iterate a DataTransfer-
  // ItemList; older Safari + Firefox don't support for…of on it.
  for (const item of Array.from(items)) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const f = item.getAsFile();
      if (f) out.push(f);
    }
  }
  return out;
}

/* ── Async dispatcher ─────────────────────────────────────── */

/**
 * Top-level async copy entry point. Use this when you have a
 * full CanvasBlock and need to write to the OS clipboard — including
 * for `file` blocks where image bytes need fetching for base64
 * embedding.
 *
 * For sync pure-data callers (tests, renderer-side previews), use
 * `blockDataToClipboard(data)` directly.
 */
export async function blockToClipboard(
  block: CanvasBlock,
  opts?: {
    /**
     * Workspace id for `apiDownloadFile`. Required when copying
     * `file` blocks; ignored otherwise. Pass undefined for non-file
     * blocks and the file path will return `unsupported`.
     */
    workspaceId?: string;
    /**
     * Override the bytes fetcher (tests inject a stub here so they
     * don't need a running API). Defaults to the lazy-imported
     * `apiDownloadFile`.
     */
    fetchBytes?: (workspaceId: string, fileId: string) => Promise<ArrayBuffer>;
  }
): Promise<ClipboardResult> {
  const data = block.data;

  // Sprint 12.6 (D2.9): file blocks retired. Every block type now
  // has a synchronous clipboard representation; the async file/image
  // path was deleted with FileBlockNode.
  const payload = blockDataToClipboard(data);
  if (payload === null) return { kind: "unsupported" };

  // Self-paste dedupe (2026-05): stamp the HTML payload with the
  // origin block id (and workspace id when available). On Ctrl+V back
  // onto the same canvas, the paste handler scans for this marker and
  // skips items whose source block is still present. External paste
  // is untouched — the marker only appears when WE emitted the
  // clipboard. See BLITZ_BLOCK_SOURCE_MARKER_PREFIX docs above.
  //
  // Only HTML carries the marker — text/plain is the "interop" path
  // (terminals, plain editors) and prepending a comment-looking string
  // there would leak into pasted plain output. HTML comments stay
  // invisible in Word/Excel/OnlyOffice paste.
  if (payload.html) {
    const wsId = opts?.workspaceId ?? "";
    const marker = `${BLITZ_BLOCK_SOURCE_MARKER_PREFIX}${block.id}:${wsId} -->\n`;
    return { kind: "ok", payload: { ...payload, html: marker + payload.html } };
  }
  return { kind: "ok", payload };
}

/* ── Several blocks at once ───────────────────────────────── */

/** Blocks whose tops are within this many px count as one row. */
const READING_ROW_TOLERANCE_PX = 40;

/**
 * Put blocks in reading order: top to bottom, then left to right. Blocks
 * whose tops are within ~40px of the row's first block share a row. Blocks
 * inside a group carry group-relative coordinates, so those are shifted by
 * their group's position (looked up in `allBlocks`) first.
 */
export function orderBlocksForReading(
  blocks: CanvasBlock[],
  allBlocks: CanvasBlock[] = blocks
): CanvasBlock[] {
  const byId = new Map(allBlocks.map((b) => [b.id, b]));
  const abs = (b: CanvasBlock) => {
    const parent = b.parentId ? byId.get(b.parentId) : undefined;
    return { x: b.x + (parent?.x ?? 0), y: b.y + (parent?.y ?? 0) };
  };
  const placed = blocks.map((b) => ({ b, ...abs(b) })).sort((a, c) => a.y - c.y || a.x - c.x);

  const rows: (typeof placed)[] = [];
  let rowTop = Number.NEGATIVE_INFINITY;
  for (const p of placed) {
    if (rows.length === 0 || p.y - rowTop > READING_ROW_TOLERANCE_PX) {
      rows.push([p]);
      rowTop = p.y;
    } else {
      rows[rows.length - 1].push(p);
    }
  }
  return rows.flatMap((row) => row.sort((a, c) => a.x - c.x).map((p) => p.b));
}

type MultiClipboardResult =
  | {
      kind: "ok";
      payload: ClipboardPayload;
      /** Blocks that made it into the payload. */
      copied: number;
      /** Image blocks left out (they copy one at a time). */
      skippedImages: number;
    }
  | { kind: "none"; skippedImages: number };

/**
 * Build ONE clipboard payload for several blocks, in reading order. Each
 * block uses the same HTML / plain builders as a single copy; their HTML is
 * laid end to end (so each pastes as its own paragraph or table, tables
 * keeping their Sources list) and their plain text is split by a blank
 * line. Images and other blocks with no text form (charts, groups) are
 * skipped.
 */
export async function blocksToClipboard(
  blocks: CanvasBlock[],
  opts?: { workspaceId?: string; allBlocks?: CanvasBlock[] }
): Promise<MultiClipboardResult> {
  const ordered = orderBlocksForReading(blocks, opts?.allBlocks);
  const parts: { plain: string; html?: string }[] = [];
  let skippedImages = 0;
  for (const block of ordered) {
    if (block.data.type === "image") {
      skippedImages++;
      continue;
    }
    const result = await blockToClipboard(block, { workspaceId: opts?.workspaceId });
    if (result.kind !== "ok") continue;
    parts.push({ plain: result.payload.plain, html: result.payload.html });
  }
  if (parts.length === 0) return { kind: "none", skippedImages };

  // Word merges two tables that touch, so keep a blank line between them.
  const html = parts
    .map((p, i) => {
      const chunk = p.html ?? `<p>${escapeHtml(p.plain)}</p>`;
      return i < parts.length - 1 && chunk.trimEnd().endsWith("</table>")
        ? `${chunk}<p>&nbsp;</p>`
        : chunk;
    })
    .join("");
  const plain = parts.map((p) => p.plain).join("\n\n");
  return {
    kind: "ok",
    payload: {
      plain,
      html,
      description: `${parts.length} ${parts.length === 1 ? "block" : "blocks"}`,
    },
    copied: parts.length,
    skippedImages,
  };
}

/* ── Serialize: block → ClipboardPayload (sync) ───────────── */

export function blockDataToClipboard(data: BlockData): ClipboardPayload | null {
  switch (data.type) {
    case "table":
      return tableToPayload(data);
    case "note":
      return noteToPayload(data);
    case "text":
      return textToPayload(data);
    case "group":
    case "researchPrompt":
      return null;
    // Sprint 26.2 — `researchResultTable` / `marketSizingResultTable` /
    // `swotResultTable` cases removed. Skill-result blocks now use the
    // unified `type: "table" + aiProvenance` shape, which routes through
    // the `case "table"` branch above (tableToPayload produces TSV+HTML
    // exactly the same as analyst-built tables — the aiProvenance
    // metadata is invisible to the clipboard surface). The drag-to-doc
    // path with full citation round-trip remains the analyst's primary
    // route for using AI results in a downstream doc.
    // Sprint 16.5 §3.5 Day 4 — refusals are diagnostic surfaces, not
    // analyst-output to copy elsewhere. The clarification text is
    // already discoverable in chat (Moe summarises post-refusal); the
    // canvas block exists for visual transparency, not export.
    case "skillRefusal":
      return null;
    // Sprint 15 — image blocks (extracted PDF regions) carry binary
    // bytes referenced by GCS path, NOT a synchronous clipboard
    // representation. Falling through to null marks them as
    // "unsupported" by sync clipboard; the canvas → external-tool
    // image-paste flow is deferred (filed as 15.X.N if surfaced).
    case "image":
      return null;
    // Sprint 37B — chart blocks render Recharts SVG; the canonical
    // export path is the chat-artifact-preview's "Insert into doc"
    // (which snapshots SVG → PNG) or canvas drag-out (Sprint 38+).
    // Plain copy-to-clipboard isn't meaningful for a chart — fall
    // through to null so the BlockFrame surfaces "can't be copied".
    case "chart":
      return null;
    // Sprint AC1 — code blocks copy as plain text (the source code)
    // with a minimal HTML wrapping so paste into a doc preserves
    // monospace styling but doesn't drag syntax highlighting that
    // wouldn't survive most editors anyway.
    case "code": {
      const content = data.content ?? "";
      const lang = data.language ?? "plaintext";
      return {
        plain: content,
        html: `<pre><code class="language-${lang}">${escapeHtmlForCodeBlock(content)}</code></pre>`,
        description: `Code (${lang})`,
      };
    }
  }
}

function escapeHtmlForCodeBlock(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Sprint 3 (Item D) — citation-aware cell rendering.
 *
 * Pre-Sprint-3, `tableToPayload` read only `row.cells[colId]` — a
 * citation column's cell text is blank (the pill's rank/URL live in
 * the parallel `row.citations[colId]` map, see canvas.ts), so copying
 * a table with cited columns pasted out with the Sources column
 * silently empty. This resolves each citation cell to its `[rank]`
 * marker (plain) or a real `<a href>` (HTML) — the same information
 * the on-canvas `CitationPill` shows — and returns it alongside
 * whether a citation was actually rendered, so the caller can collect
 * the set used across the whole table for the footer.
 */
function renderTableCell(
  row: TableRow,
  col: TableColumn
): { plain: string; html: string; citation?: CitationCellData } {
  const citation = col.type === "citation" ? row.citations?.[col.id] : undefined;
  if (citation) {
    const marker = `[${citation.rank}]`;
    return {
      plain: marker,
      html: `<a href="${escapeAttr(citation.sourceUrl)}" style="color:#2563eb">${escapeHtml(marker)}</a>`,
      citation,
    };
  }
  const text = row.cells[col.id] || "";
  // `text/plain` (TSV) always keeps the raw string — it's the interop-safe
  // flavor other tools/tests depend on. Only the HTML branch gets a real
  // `<a href>` so pasting into Word/Excel yields a live hyperlink instead
  // of literal `[label](url)` / bare-URL text.
  if (col.type === "url") {
    return { plain: text, html: renderUrlCellHtml(text) };
  }
  return { plain: text, html: renderCellLinksHtml(text) };
}

const CELL_HTTP_URL_RE = /^https?:\/\/\S+$/i;
const CELL_MARKDOWN_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

/** HTML for a `url`-type cell: a real anchor when the value is a genuine
 * http(s) URL, escaped plain text otherwise (a `url` column can still hold
 * non-URL text and that must not be forced into a dead link). */
function renderUrlCellHtml(text: string): string {
  const trimmed = text.trim();
  if (!CELL_HTTP_URL_RE.test(trimmed)) return escapeHtml(text);
  return `<a href="${escapeAttr(trimmed)}">${escapeHtml(trimmed)}</a>`;
}

/** HTML for a plain text cell: escape it, but turn any embedded
 * `[label](url)` markdown link into a real anchor first. */
function renderCellLinksHtml(text: string): string {
  if (!text) return "";
  CELL_MARKDOWN_LINK_RE.lastIndex = 0;
  if (!CELL_MARKDOWN_LINK_RE.test(text)) return escapeHtml(text);
  CELL_MARKDOWN_LINK_RE.lastIndex = 0;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = CELL_MARKDOWN_LINK_RE.exec(text)) !== null) {
    out += escapeHtml(text.slice(last, m.index));
    out += `<a href="${escapeAttr(m[2])}">${escapeHtml(m[1])}</a>`;
    last = CELL_MARKDOWN_LINK_RE.lastIndex;
  }
  out += escapeHtml(text.slice(last));
  return out;
}

function tableToPayload(data: TableBlockData): ClipboardPayload {
  const { columns, rows } = data;
  if (columns.length === 0) {
    return { plain: "", description: "Empty table" };
  }

  // TSV: header row + body rows. Sanitize per-cell (tabs → spaces)
  // so we never produce a corrupt TSV that shifts columns or rows.
  // Citation cells resolve to `[rank]` (see renderTableCell) instead
  // of the blank `row.cells` value.
  const tsvHeader = columns.map((c) => sanitizeTsvCell(c.name)).join("\t");
  // Sprint 3 (Item D) — citations actually rendered, keyed by sourceId
  // so a source cited in multiple rows/columns only appears once in
  // the footer, in first-seen (== reading) order.
  const usedCitations = new Map<string, CitationCellData>();
  const tsvRows = rows.map((row) =>
    columns
      .map((c) => {
        const { plain, citation } = renderTableCell(row, c);
        if (citation && !usedCitations.has(citation.sourceId)) {
          usedCitations.set(citation.sourceId, citation);
        }
        return sanitizeTsvCell(plain);
      })
      .join("\t")
  );
  const citationList = [...usedCitations.values()].sort((a, b) => a.rank - b.rank);
  const plainFooter =
    citationList.length > 0
      ? "\n\nSources:\n" +
        citationList.map((c) => `[${c.rank}] ${c.sourceTitle} — ${c.sourceUrl}`).join("\n")
      : "";
  const plain = [tsvHeader, ...tsvRows].join("\n") + plainFooter;

  // HTML: <thead>/<tbody> with inline borders so OOXML's HTML-paste
  // handler reads them as <w:tblBorders>. Without inline styles, OOXML
  // emits a borderless table that looks naked in Word. Class-based
  // styling (e.g. `class="bordered"`) doesn't survive the paste.
  const cellStyle = "border:1px solid #ccc;padding:4px 8px";
  const thStyle = `${cellStyle};font-weight:bold;background:#f5f5f5`;
  const htmlHeader =
    "<thead><tr>" +
    columns.map((c) => `<th style="${thStyle}">${escapeHtml(c.name)}</th>`).join("") +
    "</tr></thead>";
  const htmlBody =
    "<tbody>" +
    rows
      .map(
        (row) =>
          "<tr>" +
          columns
            .map((c) => `<td style="${cellStyle}">${renderTableCell(row, c).html}</td>`)
            .join("") +
          "</tr>"
      )
      .join("") +
    "</tbody>";
  const htmlFooter =
    citationList.length > 0
      ? `<p style="margin-top:8px"><strong>Sources</strong></p><ol>${citationList
          .map(
            (c) =>
              `<li><a href="${escapeAttr(c.sourceUrl)}" style="color:#2563eb">${escapeHtml(
                c.sourceTitle
              )}</a></li>`
          )
          .join("")}</ol>`
      : "";
  const html = `<table style="border-collapse:collapse">${htmlHeader}${htmlBody}</table>${htmlFooter}`;

  return {
    plain,
    html,
    description: `${rows.length} ${rows.length === 1 ? "row" : "rows"} × ${columns.length} ${
      columns.length === 1 ? "column" : "columns"
    }`,
  };
}

function noteToPayload(data: NoteBlockData): ClipboardPayload {
  // Plain text first — the "always works anywhere" path. Includes the
  // optional title since it's a meaningful piece of the note even when
  // the target ignores formatting.
  const titlePart = data.title?.trim() ? `${data.title.trim()}\n\n` : "";
  const body = data.content.trim();
  const plain = (titlePart + body).trim();

  // HTML: render the markdown body, optionally prefixed with the title
  // as an <h3>. <h3> over <h2> because notes are typically embedded
  // somewhere inside a document — h2 would compete with the document's
  // own headings.
  const htmlTitle = data.title?.trim() ? `<h3>${escapeHtml(data.title.trim())}</h3>` : "";
  const htmlBody = markdownToHtml(body);
  const html = htmlTitle + htmlBody;

  return {
    plain,
    html,
    description: describeText(plain),
  };
}

function textToPayload(data: TextBlockData): ClipboardPayload {
  const content = data.content || "";

  // Pass 15 leak fix: the old extractor only handled Tiptap JSON. Real
  // text blocks store editor.getHTML() output (HTML). Detect-and-strip
  // means plain output is genuinely plain regardless of storage shape.
  const looksLikeJson = content.trim().startsWith("{") || content.trim().startsWith("[");
  let plain: string;
  if (looksLikeJson) {
    plain = extractTiptapJsonText(content) ?? content;
  } else if (looksLikeHtml(content)) {
    plain = htmlToPlainText(content);
  } else {
    plain = content;
  }

  // HTML output: pass through Tiptap HTML directly when present —
  // it's already in the "<p><strong>…</strong></p>" shape that maps
  // cleanly to OOXML. Sanitize through an allowed-tags pass to drop
  // anything Tiptap shouldn't have emitted (defensive — we control
  // both ends but pasting upstream might one day come from elsewhere).
  let html: string | undefined;
  if (looksLikeHtml(content)) {
    html = sanitizeHtmlForPaste(content);
  } else if (!looksLikeJson && plain.length > 0) {
    // Plain string content (e.g. legacy blocks pre-Tiptap). Wrap in
    // <p> so paste targets get paragraph structure, not run-on text.
    html = `<p>${escapeHtml(plain)}</p>`;
  }

  return {
    plain,
    html,
    description: describeText(plain),
  };
}

/* ── File / image (async) — Sprint 12.6 (D2.9) ────────────────
 *
 * The fileToClipboardAsync helper + IMAGE_INLINE_BASE64_CAP_BYTES
 * constant + arrayBufferToBase64 lived here pre-12.6 for the
 * (now-retired) FileBlockNode clipboard path. Removed wholesale —
 * file blocks no longer exist on the canvas (files live in the
 * sidebar only). If the image-clipboard path comes back in a
 * different shape (e.g. for Moe-attached screenshots) it can
 * reuse arrayBufferToBase64 from a more general helper module.
 */

/* ── Write: ClipboardPayload → OS clipboard ──────────────── */

/**
 * Write a payload to the OS clipboard. Uses navigator.clipboard.write
 * with a ClipboardItem when both plain + html are present so rich
 * targets (Word, Plate, Notion) get the table and plain-text targets
 * (Terminal, ssh session) get the TSV. Falls back to writeText on
 * older browsers / insecure contexts.
 *
 * Throws on permission denied / unsupported browser. Callers should
 * catch and surface a toast — never let a clipboard failure take
 * out the page.
 */
export async function writeClipboard(payload: ClipboardPayload): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.clipboard) {
    throw new Error("Clipboard API not available");
  }

  // Prefer the rich path when we have HTML. ClipboardItem needs
  // Blobs, one per MIME type.
  if (payload.html && typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
    const items = [
      new ClipboardItem({
        "text/plain": new Blob([payload.plain], { type: "text/plain" }),
        "text/html": new Blob([payload.html], { type: "text/html" }),
      }),
    ];
    await navigator.clipboard.write(items);
    return;
  }

  // Plain-text-only fallback. Also the path for payloads without HTML.
  await navigator.clipboard.writeText(payload.plain);
}

/* ── Image bytes → OS clipboard (async) — Sprint 15.X ──────────
 *
 * Image blocks carry their pixels behind a GCS reference (signed URL
 * for pdf-extract blocks; the authed `/api/images/:id` proxy for
 * user-upload / moe-generated), so they have no synchronous clipboard
 * representation — `blockDataToClipboard` returns null for them. The
 * canvas copy path (copyBlockToClipboard) fetches the bytes itself and
 * hands the resulting Blob here to put NATIVE image bytes on the OS
 * clipboard, so the analyst can paste the figure straight into Word /
 * Slides / Slack / an image editor.
 */

/**
 * Re-encode an arbitrary image Blob as PNG. `navigator.clipboard.write`
 * only reliably accepts `image/png` — Chrome throws
 * "Type image/jpeg not supported" for JPEG/WebP/GIF — so anything that
 * isn't already PNG is decoded and redrawn through a canvas. PNG blobs
 * pass through untouched (no needless re-encode / quality loss).
 */
async function toPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") {
    // No decode pipeline available (non-browser / jsdom). Best effort:
    // hand back the original; the write may still succeed if it's PNG-ish.
    return blob;
  }
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2d canvas context unavailable for PNG transcode");
    ctx.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    );
    if (!png) throw new Error("PNG encode failed");
    return png;
  } finally {
    // Free the decoded bitmap promptly — large figures are heavy.
    bitmap.close();
  }
}

/**
 * Write an image Blob to the OS clipboard as `image/png`. Transcodes
 * non-PNG inputs first (see toPngBlob). Throws when the async Clipboard
 * API / ClipboardItem isn't available (older browser, insecure context)
 * or on permission denial — callers catch and toast, never let a
 * clipboard failure take out the canvas.
 */
export async function writeImageBlobToClipboard(blob: Blob): Promise<void> {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard ||
    !navigator.clipboard.write ||
    typeof ClipboardItem === "undefined"
  ) {
    throw new Error("Clipboard image write not supported");
  }
  const png = await toPngBlob(blob);
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

/* ── Parse: external clipboard → ParsedBlock[] ────────────── */

/**
 * Try to interpret clipboard content as one or more canvas blocks.
 * Returns an empty array when the input doesn't look like anything we
 * can faithfully turn into a block — callers should fall back to the
 * default paste behavior (usually: ignore, since the canvas has no
 * text surface).
 *
 * Dispatch:
 *   - HTML with one or more `<table>` AND/OR `<p>`/`<h1-3>` → mixed
 *     ParsedBlock list, in document order. <img> is skipped silently
 *     per Sprint 12 lock (deferred to 12.X).
 *   - HTML with no recognized structure → empty list (don't fabricate
 *     a "block" from random div/span markup).
 *   - Plain TSV (≥2 lines, ≥1 tab in header) → single table block.
 *   - Plain prose without tabs → empty list (avoid "I pasted a
 *     paragraph and got a 1-cell weird table" footgun).
 */
export function parseClipboardToBlocks(
  html: string | null | undefined,
  plain: string | null | undefined
): ParsedBlock[] {
  // Scan for the self-paste marker BEFORE parsing the HTML body. The
  // marker is an HTML comment we prepended in blockToClipboard; the
  // DOMParser-based body walker below ignores comment nodes, so we
  // pull the metadata out of the raw string here. Caller (canvas paste
  // handler) decides whether to dedupe or fall through.
  let sourceBlockId: string | undefined;
  let sourceWorkspaceId: string | undefined;
  if (html) {
    const m = BLITZ_BLOCK_SOURCE_MARKER_RE.exec(html);
    if (m) {
      sourceBlockId = m[1];
      sourceWorkspaceId = m[2] || undefined;
    }
  }

  const attach = (blocks: ParsedBlock[]): ParsedBlock[] => {
    if (!sourceBlockId) return blocks;
    return blocks.map((b) => ({ ...b, sourceBlockId, sourceWorkspaceId }));
  };

  if (html && typeof DOMParser !== "undefined") {
    const blocks = parseHtmlToBlocks(html);
    if (blocks.length > 0) return attach(blocks);
  }
  if (plain) {
    const t = parseTsv(plain);
    if (t) return attach([{ kind: "table", columns: t.columns, rows: t.rows }]);
  }
  return [];
}

/**
 * Backward-compatible single-table parse. Returns the first table
 * found (HTML preferred over TSV) or null if none. Existing callers
 * that only know how to handle tables can keep using this.
 *
 * Note this DOESN'T just call parseClipboardToBlocks and pluck the
 * first table — the multi-block parser, finding HTML with no table
 * but with paragraphs, would return a text block and prevent fallback
 * to TSV. The back-compat contract is "HTML table OR TSV table" so
 * we evaluate them in that order directly.
 */
export function parseClipboardToTable(
  html: string | null | undefined,
  plain: string | null | undefined
): ParsedTable | null {
  if (html) {
    const t = parseHtmlTable(html);
    if (t) return t;
  }
  if (plain) {
    const t = parseTsv(plain);
    if (t) return t;
  }
  return null;
}

/**
 * Parse a single HTML <table> out of markup. Returns null if there's
 * no table or the table has no rows. Excel + Sheets both produce a
 * single-table fragment; nested tables we ignore (read only outermost).
 *
 * Exported separately so unit tests can target table parsing in
 * isolation without going through the multi-block dispatcher.
 */
export function parseHtmlTable(html: string): ParsedTable | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const table = doc.querySelector("table");
  if (!table) return null;
  return tableElementToParsed(table);
}

/**
 * Parse TSV (tab-separated values) text into a table. Returns null
 * if the input has fewer than two rows or no tabs — we don't want to
 * fabricate a 1-row "table" from an ordinary paragraph.
 */
export function parseTsv(text: string): ParsedTable | null {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const nonEmpty = lines.filter((line, i) => i === 0 || line.length > 0);
  if (nonEmpty.length < 2) return null;

  const headerCells = nonEmpty[0].split("\t");
  if (headerCells.length < 2) return null;

  const columns = headerCells.map((c, i) => c.trim() || `Col ${i + 1}`);
  const rows = nonEmpty.slice(1).map((line) => {
    const cells = line.split("\t");
    while (cells.length < columns.length) cells.push("");
    return cells.slice(0, columns.length);
  });

  return { columns, rows };
}

/* ── Internals: HTML → ParsedBlock[] ──────────────────────── */

/**
 * Walk the HTML document body in document order, collecting tables
 * and text-block-shaped fragments. Top-level elements that aren't
 * recognized (e.g. <div>, <span>) are recursed into so we don't drop
 * content nested inside a wrapper. <img> is silently skipped per the
 * Sprint 12 lock — image paste-into-canvas is 12.X.
 *
 * Tolerant: MS-Word HTML with `<o:p>`, `<font>`, namespaced classes,
 * style="mso-…" all gets normalized through the same pass since we
 * only look at tag names and recurse children.
 */
function parseHtmlToBlocks(html: string): ParsedBlock[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  // MS-Word + Excel sometimes wrap content in <body><div ...>; walking
  // body's descendants in document order via a TreeWalker is reliable.
  const out: ParsedBlock[] = [];

  /**
   * Buffer for consecutive text-shaped elements (<p>, <h1-3>, <ul>,
   * <ol>, <blockquote>, <pre>) so a paste like "<h2>Title</h2><p>One</p>
   * <p>Two</p>" produces ONE text block, not three. We flush the buffer
   * whenever we hit a table or finish walking.
   */
  let textBuffer: string[] = [];
  const flushText = () => {
    if (textBuffer.length === 0) return;
    const html = textBuffer.join("");
    out.push({ kind: "text", html: sanitizeHtmlForPaste(html) });
    textBuffer = [];
  };

  const visit = (el: Element) => {
    const tag = el.tagName.toLowerCase();

    if (tag === "table") {
      flushText();
      const t = tableElementToParsed(el);
      if (t && t.rows.length > 0) {
        out.push({ kind: "table", columns: t.columns, rows: t.rows });
      }
      return;
    }

    if (TEXT_BLOCK_TAGS.has(tag)) {
      textBuffer.push(el.outerHTML);
      return;
    }

    // Recurse into wrappers (div, section, body-ish containers). We
    // stop at <img> + <script> + <style> so embedded images don't
    // contribute text content via their alt attribute and stylesheet
    // text doesn't leak into a text block.
    if (tag === "img" || tag === "script" || tag === "style") return;

    for (const child of Array.from(el.children)) visit(child);
  };

  for (const child of Array.from(doc.body.children)) visit(child);
  flushText();

  return out;
}

const TEXT_BLOCK_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "blockquote",
  "pre",
]);

function tableElementToParsed(table: Element): ParsedTable | null {
  const trs = Array.from(table.querySelectorAll("tr"));
  if (trs.length === 0) return null;

  // A row counts as a "header row" if EVERY cell is a <th>. This
  // matches Excel's copy (which emits <th> for column labels only
  // when the first row is actually headers, not data).
  const firstRow = trs[0];
  const firstCells = Array.from(firstRow.children).filter(
    (el) => el.tagName === "TH" || el.tagName === "TD"
  );
  const firstRowAllTh = firstCells.length > 0 && firstCells.every((el) => el.tagName === "TH");

  let columns: string[];
  let bodyRows: Element[];
  if (firstRowAllTh) {
    columns = firstCells.map((el) => (el.textContent || "").trim());
    bodyRows = trs.slice(1);
  } else {
    columns = firstCells.map((_, i) => `Col ${i + 1}`);
    bodyRows = trs;
  }

  const rows = bodyRows.map((tr) => {
    const cells = Array.from(tr.children).filter(
      (el) => el.tagName === "TH" || el.tagName === "TD"
    );
    return columns.map((_, i) => (cells[i]?.textContent || "").trim());
  });

  return { columns, rows };
}

/* ── HTML sanitization (allowed-tags + strip <img>) ─────── */

const ALLOWED_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "strike",
  "del",
  "code",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "a",
  "br",
  "hr",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "span",
  "div",
]);

const ALLOWED_ATTRS_BY_TAG: Record<string, Set<string>> = {
  a: new Set(["href"]),
  th: new Set(["style", "colspan", "rowspan"]),
  td: new Set(["style", "colspan", "rowspan"]),
  table: new Set(["style"]),
  span: new Set(["style"]),
};

/**
 * Filter HTML to the allowed-tags subset before pasting. We don't
 * need a full XSS-grade sanitizer here — content originates from
 * Tiptap's getHTML() (which we control) or from external HTML that's
 * about to land in a contenteditable Tiptap editor (which has its
 * own sanitization on init). The point of this pass is to:
 *
 *   - Strip <img>, <script>, <style>, MS-Word <o:p> / <font>, etc.
 *   - Drop class= and inline javascript: URLs.
 *   - Keep style only on cells/spans/tables (where it carries meaning
 *     for paste targets — borders, font-weight, alignment).
 */
function sanitizeHtmlForPaste(html: string): string {
  if (typeof DOMParser === "undefined") return stripImgTags(html);
  const doc = new DOMParser().parseFromString(html, "text/html");
  const root = doc.body;
  walkAndSanitize(root);
  return root.innerHTML;
}

function walkAndSanitize(el: Element): void {
  const children = Array.from(el.children);
  for (const child of children) {
    const tag = child.tagName.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      // Replace disallowed tags with their text content (so we keep
      // the words, drop the markup). <img>/<script>/<style> get
      // removed entirely — replacing with text would leak alt/source.
      if (tag === "img" || tag === "script" || tag === "style") {
        child.remove();
        continue;
      }
      const replacement = el.ownerDocument.createTextNode(child.textContent || "");
      child.replaceWith(replacement);
      continue;
    }

    // Strip disallowed attributes. We don't pre-allow class= anywhere
    // because OOXML doesn't honor classes — inline style is the only
    // styling vehicle that survives the paste.
    const allowed = ALLOWED_ATTRS_BY_TAG[tag] ?? new Set<string>();
    for (const attr of Array.from(child.attributes)) {
      if (!allowed.has(attr.name)) {
        child.removeAttribute(attr.name);
      } else if (attr.name === "href") {
        // Defang javascript:/data: URLs at the link level — paste targets
        // shouldn't honor a script-execute URL just because we said
        // <a href="...">. http(s)/mailto/relative are fine.
        const v = attr.value.trim().toLowerCase();
        if (v.startsWith("javascript:") || v.startsWith("data:")) {
          child.removeAttribute("href");
        }
      }
    }

    walkAndSanitize(child);
  }
}

function stripImgTags(html: string): string {
  return html.replace(/<img\b[^>]*>/gi, "");
}

/* ── Markdown → HTML (marked, GFM) ───────────────────────── */

/**
 * Notes are stored as markdown. `marked` (already a web dependency) turns
 * them into HTML with GFM, so pipe tables, lists, links and bold/italic all
 * paste as real structure. Raw HTML typed into a note is escaped, not
 * interpreted (the canvas shows it as text too), and the result goes through
 * the same allowed-tags pass as text blocks, which also defangs
 * `javascript:` / `data:` links.
 */
const noteMarked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html: ({ text }) => escapeHtml(text),
  },
});

const NOTE_TABLE_CELL_STYLE = "border:1px solid #ccc;padding:4px 8px";

function markdownToHtml(md: string): string {
  if (!md.trim()) return "";
  const raw = noteMarked.parse(md, { async: false });
  // Compact: no newlines between tags (keeps the output the same shape as
  // the other blocks' HTML).
  const compact = raw.replace(/>\s*\n\s*</g, "><").trim();
  return (
    sanitizeHtmlForPaste(compact)
      // Inline borders so Word / OnlyOffice keep the grid, as tableToPayload does.
      .replace(/<table>/g, '<table style="border-collapse:collapse">')
      .replace(/<th>/g, `<th style="${NOTE_TABLE_CELL_STYLE};font-weight:bold;background:#f5f5f5">`)
      .replace(/<td>/g, `<td style="${NOTE_TABLE_CELL_STYLE}">`)
  );
}

/* ── Helpers ──────────────────────────────────────────────── */

function sanitizeTsvCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, " ");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value);
}

function looksLikeHtml(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  // A markup-shaped string starts with `<` and contains a closing `>`
  // somewhere. Cheap heuristic — full HTML detection isn't needed
  // because the only ambiguity is "is this Tiptap output or plain
  // prose?" and Tiptap always wraps in <p> / <h1-3>.
  return t.startsWith("<") && t.includes(">");
}

function htmlToPlainText(html: string): string {
  if (typeof DOMParser === "undefined") {
    // SSR / very old browser: regex-strip tags. Lossy but predictable.
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<\/?[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out: string[] = [];
  walkPlainText(doc.body, out);
  // Collapse 3+ newlines to 2, strip leading/trailing whitespace.
  return out
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const BLOCK_LEVEL_HTML_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "blockquote",
  "div",
  "tr",
  "br",
  "hr",
  "pre",
]);

function walkPlainText(node: Node, out: string[]): void {
  if (node.nodeType === 3 /* TEXT_NODE */) {
    out.push(node.textContent || "");
    return;
  }
  if (node.nodeType !== 1 /* ELEMENT_NODE */) return;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (tag === "script" || tag === "style") return;

  for (const child of Array.from(el.childNodes)) walkPlainText(child, out);

  if (BLOCK_LEVEL_HTML_TAGS.has(tag)) {
    out.push("\n");
    if (tag === "p" || tag === "blockquote" || /^h[1-6]$/.test(tag)) {
      out.push("\n");
    }
  }
}

function extractTiptapJsonText(content: string): string | null {
  const trimmed = content.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    const doc = JSON.parse(trimmed) as unknown;
    const out: string[] = [];
    walkTiptapJson(doc, out);
    return out.join("").trim();
  } catch {
    return null;
  }
}

function walkTiptapJson(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") return;
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (typeof n.text === "string") out.push(n.text);
  if (Array.isArray(n.content)) {
    for (let i = 0; i < n.content.length; i++) {
      walkTiptapJson(n.content[i], out);
      if (i < n.content.length - 1 && isTiptapBlockNode(n.content[i])) {
        out.push("\n\n");
      }
    }
  }
}

function isTiptapBlockNode(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const t = (node as { type?: string }).type;
  return (
    t === "paragraph" ||
    t === "heading" ||
    t === "blockquote" ||
    t === "bulletList" ||
    t === "orderedList" ||
    t === "listItem"
  );
}

function describeText(plain: string): string {
  const n = plain.length;
  return `${n} ${n === 1 ? "character" : "characters"}`;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  // btoa needs a binary string. We chunk to avoid stack-blowing
  // String.fromCharCode(...largeArray) on big images.
  const bytes = new Uint8Array(buf);
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, i + CHUNK);
    binary += String.fromCharCode.apply(null, Array.from(slice) as number[]);
  }
  return btoa(binary);
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
