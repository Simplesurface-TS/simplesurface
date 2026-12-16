/**
 * "Put on canvas": a finished Moe answer as blocks on the workspace canvas.
 *
 * The answer's prose becomes one text block; each markdown table becomes a table block. The blocks are built by the
 * same builder Moe's own `spawn_canvas_block` events use (`buildCanvasBlockFromSpawnEvent`) and added through the
 * canvas store's `addBlock`, so they autosave exactly like any other block. Nothing here has its own save path.
 *
 * Numbers and labels come from `moe-report` / `moe-copy`'s source: `citeNumbering` gives the `[N]` the analyst saw in
 * the chat, and a claim the checker could not fully support keeps its dagger. Where a citation sits inside a table
 * row it becomes that row's citation pill (a trailing "Source" column). Sources the answer cites are also listed
 * under the prose, so a number in the text block resolves without opening the chat.
 */
import { placeNear, type CanvasBlock, type CitationCellData } from "@simplesurface/shared";
import type { MessageSegment } from "@/components/workspace/moe-prompt";
import type { SessionSource } from "@/lib/sources-api";
import { fetchSessionDetail } from "@/lib/sessions-api";
import type { CanvasBlockSpawnedPayload } from "@/lib/moe-run";
import { sanitizeChatMarkdown } from "@/lib/html-to-markdown";
import {
  DAGGER,
  DAGGER_NOTE,
  citeIsUnsupported,
  citeMarkNumbers,
  citeMarkUrls,
  citeNumbering,
  reportTitle,
  type LabelFor,
} from "@/lib/moe-report";
import { buildCanvasBlockFromSpawnEvent } from "@/lib/canvas-block-spawn-handler";
import { useCanvasStore } from "@/lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

/* ── Reading the answer ────────────────────────────────────── */

const CITE_OPEN = "\uE000";
const CITE_CLOSE = "\uE001";
const CITE_RE = /\uE000(\d+)\uE001/g;

/** One cite chip in the answer: the numbers it shows, and whether it carries a dagger. */
interface CiteMark {
  /** Source ids this cite points at, in the order the model gave them. */
  sourceIds: string[];
  /** The display numbers (`[N]`), ascending. */
  marks: number[];
  dagger: boolean;
}

export interface CanvasTableDraft {
  title?: string;
  columns: { id: string; name: string; type: "text" | "citation" }[];
  rows: {
    id: string;
    cells: Record<string, string>;
    citations?: Record<string, CitationCellData>;
  }[];
}

export interface CanvasAnswerDraft {
  /** The prose (and the Sources list), as markdown. Null when the answer has neither. */
  text: { title: string; markdown: string } | null;
  tables: CanvasTableDraft[];
}

const SEPARATOR_ROW_RE = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function stripCites(line: string): string {
  return line.replace(CITE_RE, "");
}

function isTableLine(line: string): boolean {
  return stripCites(line).trim().startsWith("|");
}

/** The cells of one table row, with each cell's cite indexes kept apart from its text. */
function splitRow(line: string): { text: string; cites: number[] }[] {
  let body = line.trim();
  // A cite can sit before the leading pipe or after the closing one; both belong to this row.
  const edge: number[] = [];
  body = body.replace(CITE_RE, (_m, i: string) => {
    edge.push(Number(i));
    return "";
  });
  body = body.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = body.split(/(?<!\\)\|/).map((raw) => {
    const cites: number[] = [];
    const text = cleanCell(
      raw.replace(CITE_RE, (_m, i: string) => {
        cites.push(Number(i));
        return "";
      })
    );
    return { text, cites };
  });
  if (edge.length && cells.length) cells[cells.length - 1]!.cites.push(...edge);
  return cells;
}

/** A cell as plain text: the emphasis, code ticks and link syntax a table cell can't render are dropped. */
function cleanCell(raw: string): string {
  return raw
    .replace(/\\\|/g, "|")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\[([^\]]+)\]\((?:<[^>]*>|[^)]*)\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(?<![\w*])\*([^*]+)\*(?![\w*])/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Last heading or bold-only line above a table, used as its title. */
function titleFromLines(lines: string[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = stripCites(lines[i]!).trim();
    if (!line) continue;
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) return cleanCell(heading[1]!) || undefined;
    const bold = /^\*\*(.+)\*\*:?$/.exec(line);
    if (bold) return cleanCell(bold[1]!) || undefined;
    return undefined;
  }
  return undefined;
}

/**
 * Splits an answer into its prose and its tables.
 *
 * Exported for tests. Pure: the sources and labels are passed in, nothing is read from a store.
 */
export function answerToCanvasDraft(input: {
  segments: MessageSegment[];
  sources: SessionSource[];
  labelFor?: LabelFor;
  question?: string;
}): CanvasAnswerDraft {
  const numbers = citeNumbering(input.segments);
  const urls = citeMarkUrls(numbers, input.sources);
  const byId = new Map(input.sources.map((s) => [s.source_id, s]));
  const firstTextIndex = input.segments.findIndex((s) => s.type === "text");

  // 1. The answer as markdown, with each cite chip held as a placeholder where it sits.
  const cites: CiteMark[] = [];
  let body = "";
  input.segments.forEach((segment, i) => {
    if (segment.type === "text") {
      body += sanitizeChatMarkdown(segment.text, { isMessageHead: i === firstTextIndex });
      return;
    }
    const marks = citeMarkNumbers(segment, numbers);
    if (!marks.length) return;
    cites.push({
      sourceIds: segment.sourceIds,
      marks,
      dagger: citeIsUnsupported(segment, input.labelFor),
    });
    body += `${CITE_OPEN}${cites.length - 1}${CITE_CLOSE}`;
  });

  // 2. Tables out, prose left.
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const prose: string[] = [];
  const tables: CanvasTableDraft[] = [];
  let anyDagger = false;
  /** True from the end of a table until the next line of real prose. */
  let afterTable = false;

  for (let i = 0; i < lines.length; ) {
    const header = lines[i]!;
    // A chip on its own line under a table has no cell to belong to. It stays out of the prose (its number is in
    // the Sources list), but its dagger still counts.
    if (afterTable && !stripCites(header).trim()) {
      for (const m of header.matchAll(CITE_RE)) if (cites[Number(m[1])]?.dagger) anyDagger = true;
      i++;
      continue;
    }
    afterTable = false;
    const sep = lines[i + 1];
    if (isTableLine(header) && sep !== undefined && SEPARATOR_ROW_RE.test(stripCites(sep).trim())) {
      let end = i + 2;
      while (end < lines.length && isTableLine(lines[end]!)) end++;
      const head = splitRow(header);
      const columns: CanvasTableDraft["columns"] = head.map((cell, c) => ({
        id: `c${c + 1}`,
        name: cell.text || `Column ${c + 1}`,
        type: "text",
      }));
      const rows: CanvasTableDraft["rows"] = [];
      const rowSources: (CitationCellData | null)[] = [];
      for (let r = i + 2; r < end; r++) {
        const cells = splitRow(lines[r]!);
        const record: Record<string, string> = {};
        let cited: CitationCellData | null = null;
        columns.forEach((col, c) => {
          const cell = cells[c];
          let text = cell?.text ?? "";
          for (const idx of cell?.cites ?? []) {
            const cite = cites[idx];
            if (!cite) continue;
            if (cite.dagger) {
              anyDagger = true;
              text = `${text} ${DAGGER}`.trim();
            }
            if (cited) continue;
            // One pill per row: the first cited source that actually loaded, lowest number first.
            const sourceId = [...cite.sourceIds]
              .filter((id) => byId.has(id) && numbers.has(id))
              .sort((a, b) => numbers.get(a)! - numbers.get(b)!)[0];
            const source = sourceId ? byId.get(sourceId) : undefined;
            if (sourceId && source) {
              cited = {
                sourceId,
                sourceUrl: source.url,
                sourceTitle: source.title.trim() || source.url,
                rank: numbers.get(sourceId)!,
              };
            }
          }
          record[col.id] = text;
        });
        rows.push({ id: crypto.randomUUID(), cells: record });
        rowSources.push(cited);
      }
      if (rowSources.some(Boolean)) {
        columns.push({ id: "source", name: "Source", type: "citation" });
        rows.forEach((row, r) => {
          const cite = rowSources[r];
          row.cells.source = "";
          if (cite) row.citations = { source: cite };
        });
      }
      const title = titleFromLines(prose);
      tables.push({ ...(title ? { title } : {}), columns, rows });
      afterTable = true;
      i = end;
      continue;
    }
    prose.push(header);
    i++;
  }

  // 3. The prose, with each remaining chip as `[n]` — a link to its source when the source loaded.
  const rendered = prose
    .join("\n")
    .replace(CITE_RE, (_m, idx: string, offset: number, whole: string) => {
      const cite = cites[Number(idx)];
      if (!cite) return "";
      if (cite.dagger) anyDagger = true;
      const marks = cite.marks
        .map((n) => {
          const url = urls.get(n);
          return url ? `[[${n}]](${url.replace(/[\s()]/g, encodeURIComponent)})` : `[${n}]`;
        })
        .join(" ");
      const lead = offset === 0 || /\s/.test(whole[offset - 1]!) ? "" : " ";
      return `${lead}${marks}${cite.dagger ? DAGGER : ""}`;
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // 4. What the numbers mean — the cited sources that loaded.
  const sourceLines = [...numbers.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([id, n]) => {
      const source = byId.get(id);
      if (!source) return null;
      const title = (source.title.trim() || source.url).replace(/[[\]]/g, "");
      const url = source.url.trim();
      return url && /^https?:\/\//i.test(url) && !/[\s)]/.test(url)
        ? `- [${n}] [${title}](${url})`
        : `- [${n}] ${title}`;
    })
    .filter((line): line is string => line !== null);

  const parts: string[] = [];
  if (rendered) parts.push(rendered);
  if (sourceLines.length) parts.push(`## Sources\n\n${sourceLines.join("\n")}`);
  if (anyDagger && parts.length) parts.push(DAGGER_NOTE);

  return {
    text: parts.length
      ? {
          title: input.question?.trim() ? reportTitle(input.question) : "Moe's answer",
          markdown: parts.join("\n\n"),
        }
      : null,
    tables,
  };
}

/* ── Where the blocks go ───────────────────────────────────── */

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const GAP = 32;
const PAD = 40;

/** Rough heights: the canvas blocks scroll, so these only need to be close enough to keep neighbours apart. */
function textHeight(markdown: string): number {
  const lines = markdown.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 58)), 0);
  return Math.min(640, Math.max(200, lines * 22 + 60));
}

function tableSize(table: CanvasTableDraft): { width: number; height: number } {
  return {
    width: Math.min(900, Math.max(480, table.columns.length * 170)),
    height: Math.min(560, Math.max(200, 64 + (table.rows.length + 1) * 36)),
  };
}

/**
 * The part of the canvas the analyst is looking at, in canvas coordinates — read from the live React Flow
 * viewport, which is where pan and zoom actually live. Null when there is no canvas on the page (or it has not
 * drawn yet), and callers fall back to a default spot.
 */
export function visibleCanvasRect(): Rect | null {
  if (typeof document === "undefined") return null;
  const viewport = document.querySelector<HTMLElement>(".react-flow__viewport");
  const transform = viewport?.style.transform ?? "";
  const match = /translate\(\s*(-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*scale\(\s*([\d.]+)\s*\)/.exec(
    transform
  );
  if (!match) return null;
  const tx = Number(match[1]);
  const ty = Number(match[2]);
  const zoom = Number(match[3]);
  if (!Number.isFinite(tx) || !Number.isFinite(ty) || !(zoom > 0)) return null;
  const pane = document.querySelector<HTMLElement>(".react-flow__pane")?.getBoundingClientRect();
  // A hidden canvas measures 0 x 0; borrow the window's size so the blocks still land in a sensible place.
  const width = pane && pane.width > 0 ? pane.width : window.innerWidth * 0.55;
  const height = pane && pane.height > 0 ? pane.height : window.innerHeight * 0.85;
  return { x: -tx / zoom, y: -ty / zoom, width: width / zoom, height: height / zoom };
}

function overlaps(a: Rect, b: Rect): boolean {
  return !(
    b.x >= a.x + a.width ||
    b.x + b.width <= a.x ||
    b.y >= a.y + a.height ||
    b.y + b.height <= a.y
  );
}

/**
 * Lays the sizes out as rows that wrap at `maxWidth`, starting at (0, 0). Returns each block's offset and the
 * bounding box of the whole arrangement.
 */
export function flowLayout(
  sizes: { width: number; height: number }[],
  maxWidth: number
): { offsets: { x: number; y: number }[]; width: number; height: number } {
  const offsets: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let width = 0;
  for (const size of sizes) {
    if (x > 0 && x + size.width > maxWidth) {
      x = 0;
      y += rowHeight + GAP;
      rowHeight = 0;
    }
    offsets.push({ x, y });
    x += size.width + GAP;
    rowHeight = Math.max(rowHeight, size.height);
    width = Math.max(width, x - GAP);
  }
  return { offsets, width, height: y + rowHeight };
}

/**
 * The top-left of the arrangement: the corner of what the analyst can see, moved clear of blocks that are already
 * there (to the right of whatever is in the way, then below the lot).
 */
export function chooseOrigin(
  size: { width: number; height: number },
  visible: Rect | null,
  existing: readonly Pick<CanvasBlock, "x" | "y" | "width" | "height">[]
): { x: number; y: number } {
  const start = visible ? { x: visible.x + PAD, y: visible.y + PAD } : { x: 200, y: 200 };
  let at = start;
  for (let attempt = 0; attempt < 12; attempt++) {
    const rect = { ...at, ...size };
    const hit = existing.find((b) => overlaps(rect, b));
    if (!hit) return at;
    at = { x: hit.x + hit.width + GAP, y: at.y };
  }
  const bottom = existing.reduce((max, b) => Math.max(max, b.y + b.height), start.y);
  return { x: start.x, y: bottom + GAP };
}

/* ── Putting them there ────────────────────────────────────── */

export interface PutOnCanvasInput {
  segments: MessageSegment[];
  sources: SessionSource[];
  labelFor?: LabelFor;
  question?: string;
  /**
   * The Moe run the answer came from, and the answer's message number in it. Both are required: they are what makes
   * the block Moe's answer block (its header, "Find in chat") and what finds it again after a reload, when the ids the
   * chat remembered are gone. A block without them would look plain and be put on the canvas a second time.
   */
  sessionId: string;
  sequenceNum: number;
}

export type PutOnCanvasResult =
  | { ok: true; blockIds: string[] }
  | { ok: false; reason: "empty" | "loading" };

/**
 * Adds the answer to the canvas as blocks, shows the canvas if it was hidden, and centres on the first block.
 * Synchronous: the store has the blocks (and has scheduled its normal autosave) by the time this returns.
 */
export function putAnswerOnCanvas(input: PutOnCanvasInput): PutOnCanvasResult {
  // Only onto a loaded canvas: before the saved blocks are in ("idle" or "loading") the answer's earlier blocks can't
  // be seen, so it would go on a second time.
  if (useCanvasStore.getState().fetchStatus !== "ok") return { ok: false, reason: "loading" };

  const draft = answerToCanvasDraft(input);
  const now = new Date().toISOString();
  const common = {
    createdAt: now,
    geometry: { x: 0, y: 0, width: 0, height: 0 },
    sessionId: input.sessionId,
    sourceMessageSequenceNum: input.sequenceNum,
  };

  const question = input.question?.trim();
  const tableTitle = (table: CanvasTableDraft) =>
    table.title ?? draft.text?.title ?? (question ? reportTitle(question) : undefined);

  const built: CanvasBlock[] = [];
  const sizes: { width: number; height: number }[] = [];

  if (draft.text) {
    const event: CanvasBlockSpawnedPayload = {
      ...common,
      blockId: crypto.randomUUID(),
      blockType: "text",
      title: draft.text.title,
      content: { text: draft.text.markdown },
    };
    const block = buildCanvasBlockFromSpawnEvent(event);
    if (block) {
      built.push(block);
      sizes.push({ width: 480, height: textHeight(draft.text.markdown) });
    }
  }
  for (const table of draft.tables) {
    const event: CanvasBlockSpawnedPayload = {
      ...common,
      blockId: crypto.randomUUID(),
      blockType: "table",
      // A table with no heading of its own takes the answer's title (the question), so its header always names it.
      ...(tableTitle(table) ? { title: tableTitle(table) } : {}),
      content: { columns: table.columns, rows: table.rows },
    };
    const block = buildCanvasBlockFromSpawnEvent(event);
    if (block) {
      built.push(block);
      sizes.push(tableSize(table));
    }
  }
  if (!built.length) return { ok: false, reason: "empty" };

  // The blocks are positioned here, together, rather than one by one by the spawn handler's per-block search.
  const store = useCanvasStore.getState();
  const visible = visibleCanvasRect();
  const layout = flowLayout(
    sizes,
    Math.max(visible ? visible.width - PAD * 2 : 0, ...sizes.map((s) => s.width))
  );
  const origin = chooseOrigin(layout, visible, store.blocks);
  built.forEach((block, i) => {
    const offset = layout.offsets[i]!;
    const size = sizes[i]!;
    store.addBlock({
      ...block,
      x: Math.round(origin.x + offset.x),
      y: Math.round(origin.y + offset.y),
      width: size.width,
      height: size.height,
    });
  });

  showBlocks(built[0]!.id);
  return { ok: true, blockIds: built.map((b) => b.id) };
}

/** An answer in the chat, as "Put on canvas" knows it. */
export interface ChatAnswerRef {
  workspaceId: string | null | undefined;
  /** The chat (Moe run) it is in. */
  runId: string | null | undefined;
  /** Its message number, when the chat has it (a reloaded chat). A live answer has only its saved id. */
  sequenceNum?: number;
  /** Its saved row's id (`run:completed` names it). */
  messageId?: string;
  /** It is the newest answer in the chat: one re-attached after a reload may have no saved id yet. */
  newest: boolean;
  /** The saved ids and message numbers the chat's other messages already hold. */
  held?: { messageIds: readonly string[]; maxSequenceNum: number | null };
}

export type PutSavedAnswerResult =
  | { ok: true; blockIds: string[]; sequenceNum: number }
  | { ok: false; reason: "empty" | "loading" | "unsaved" | "busy" };

/** Answers being put on the canvas right now, so a second press while the first waits adds nothing. */
const putting = new Set<string>();

/**
 * The answer's message number, read from the saved chat. A live answer is saved before its run says it completed,
 * so the row is there by the time "Put on canvas" can be pressed. Matched by its saved id. An answer with none (a
 * re-attached one) takes the saved chat's newest answer only when it is the newest one here too and the chat does not
 * already hold that row (by id, or a number at or below one already shown): a stopped turn not saved yet must not
 * borrow the answer before it. Null when it can't be read.
 */
async function savedSequenceNum(
  ref: Pick<ChatAnswerRef, "workspaceId" | "runId" | "messageId" | "newest" | "held">
): Promise<number | null> {
  if (!ref.workspaceId || !ref.runId) return null;
  if (!ref.messageId && !ref.newest) return null;
  try {
    const { messages } = await fetchSessionDetail(ref.workspaceId, ref.runId);
    if (ref.messageId) {
      const row = messages.find((m) => m.id === ref.messageId);
      return row?.role === "assistant" ? row.sequence_num : null;
    }
    const row = [...messages].reverse().find((m) => m.role === "assistant");
    if (!row) return null;
    const held = ref.held;
    if (held?.messageIds.includes(row.id)) return null;
    if (held?.maxSequenceNum != null && row.sequence_num <= held.maxSequenceNum) return null;
    return row.sequence_num;
  } catch {
    return null;
  }
}

/**
 * "Put on canvas" for an answer in the chat: works out the answer's run and message number (reading the saved chat
 * when the live message doesn't carry the number), then puts it on the canvas with both. Nothing goes on the canvas
 * without them: an answer that can't be placed in its saved chat yet says so, and a press while one is in flight is
 * ignored.
 */
export async function putChatAnswerOnCanvas(
  answer: Omit<PutOnCanvasInput, "sessionId" | "sequenceNum">,
  ref: ChatAnswerRef
): Promise<PutSavedAnswerResult> {
  const runId = ref.runId;
  if (!runId) return { ok: false, reason: "unsaved" };
  const key = `${runId}:${ref.sequenceNum ?? ref.messageId ?? "newest"}`;
  if (putting.has(key)) return { ok: false, reason: "busy" };
  putting.add(key);
  try {
    const sequenceNum = ref.sequenceNum ?? (await savedSequenceNum(ref));
    if (typeof sequenceNum !== "number") return { ok: false, reason: "unsaved" };
    const result = putAnswerOnCanvas({ ...answer, sessionId: runId, sequenceNum });
    return result.ok ? { ...result, sequenceNum } : result;
  } finally {
    putting.delete(key);
  }
}

/** A picture Moe drew, as the chat holds it. */
type ChatPicture = { imageId: string; alt: string; widthPx: number; heightPx: number };

/**
 * H5 — "Put on canvas" under a picture Moe drew: the picture as an image block on the analyst's own canvas, the same
 * block Moe's place_on_canvas makes. H7: the analyst placed it, so it is theirs: no `sessionId` on the block (Moe's
 * chip reads that), and the store stamps them as its author. `chatLink` (the message it came from) is kept apart, so
 * the block can still say "Find in chat" without being Moe's. It goes beside the last block, the canvas open or closed, on top of
 * nothing. Shows the canvas if it was hidden.
 */
export function putPictureOnCanvas(
  picture: ChatPicture,
  chatLink?: { runId: string; sequenceNum: number }
): PutOnCanvasResult {
  const store = useCanvasStore.getState();
  if (store.fetchStatus === "loading" || store.fetchStatus === "error" || !store.workspaceId)
    return { ok: false, reason: "loading" };
  // Sized as the server sizes the picture it places (spawn_canvas_block.ts): a wide picture gets more width.
  const width = picture.widthPx > picture.heightPx ? 480 : 360;
  const size = { width, height: Math.round((width * picture.heightPx) / picture.widthPx) };
  const event: CanvasBlockSpawnedPayload = {
    blockId: crypto.randomUUID(),
    blockType: "image",
    ...(picture.alt ? { title: picture.alt } : {}),
    content: {
      imageId: picture.imageId,
      // Where Moe's drawing stored it (apps/api lib/image-storage.ts imageGcsPath: Moe's pictures are PNGs); the
      // block shows the picture by its id.
      gcsPath: `images/${store.workspaceId}/${picture.imageId}.png`,
      widthPx: picture.widthPx,
      heightPx: picture.heightPx,
      mimeType: "image/png",
      ...(picture.alt ? { alt: picture.alt } : {}),
    },
    geometry: { x: 0, y: 0, ...size },
    createdAt: new Date().toISOString(),
  };
  const block = buildCanvasBlockFromSpawnEvent(event);
  if (!block) return { ok: false, reason: "empty" };
  const at = placeNear(size, store.blocks);
  store.addBlock({
    ...block,
    data: chatLink ? ({ ...block.data, chatLink } as typeof block.data) : block.data,
    x: Math.round(at.x),
    y: Math.round(at.y),
    ...size,
  });
  showBlocks(block.id);
  return { ok: true, blockIds: [block.id] };
}

/** Shows the canvas (it may be hidden, or behind the full-screen editor) and centres on one block. */
export function showBlocks(focusId: string): void {
  const workspace = useWorkspaceStore.getState();
  if (workspace.fullScreenEditor) workspace.setFullScreenEditor(false);
  if (!useWorkspaceStore.getState().canvasVisible) {
    useWorkspaceStore.getState().setCanvasVisible(true);
  }
  useCanvasStore.getState().focusBlock(focusId);
}

/* ── Is it already there? ──────────────────────────────────── */

/**
 * The blocks on the canvas that came from this answer, in canvas order. An answer put on the canvas in this
 * conversation is found by the ids the chat remembered; one from a reloaded conversation is found by the run and
 * message number the blocks carry. Blocks the analyst has since deleted are simply not in the list.
 */
export function findAnswerBlocks(
  blocks: readonly CanvasBlock[],
  ref: { blockIds?: readonly string[]; sessionId?: string | null; sequenceNum?: number }
): string[] {
  const remembered = new Set(ref.blockIds ?? []);
  const canMatchByMessage = Boolean(ref.sessionId) && typeof ref.sequenceNum === "number";
  return blocks
    .filter((b) => {
      if (remembered.has(b.id)) return true;
      if (!canMatchByMessage) return false;
      const data = b.data as { sessionId?: string; sourceMessageSequenceNum?: number };
      return data.sessionId === ref.sessionId && data.sourceMessageSequenceNum === ref.sequenceNum;
    })
    .map((b) => b.id);
}
