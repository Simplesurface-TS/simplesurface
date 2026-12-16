/**
 * Moe's canvas tools, shell side. The engine (`moe-next/canvas.ts`) hands over a placement whose citations are
 * already resolved to the pages Moe read; this turns it into a canvas block. It also reads the canvas for the board
 * Moe sees, and makes Moe's changes to blocks already there (C2).
 *
 * Each page a table cites becomes a workspace source through `mint_source_for_url` (idempotent on URL): that row is
 * what the canvas source pill opens. A new block then goes through the canvas tool `spawn_canvas_block` unchanged: its
 * validator, its durable record in `moe_run_spawn_artifacts` (which a reloaded or resumed run drains to replay the
 * block), the auto-pin of cited sources, and the `canvas:block-spawned` event the web adds to the canvas.
 *
 * A change rides the same rail: the web's canvas store owns the canvas and saves it, so the server never writes
 * `canvas_states` itself (a second writer would race the store's version). The shell checks, against the canvas as
 * saved now, that Moe may change the block (its own, or one the analyst's message points at) and that it has not
 * changed since Moe read it; then it sends `canvas:block-changed`, which the web applies, into the analyst's undo.
 */
import {
  blockFirstLine,
  blockHash,
  blockMadeByMoe,
  blockText,
  blockTitle,
  chartFromTable,
  isGhostBlockType,
  migrateBlocks,
  type CanvasBlock,
  type CitationCellData,
  type TableBlockData,
} from "@simplesurface/shared";
import type { ToolExecutionContext } from "@simplesurface/registry";
import { and, eq } from "drizzle-orm";
import spawnCanvasBlock, {
  refuseCitedSources,
  validateContent,
} from "../../registry-tools/spawn_canvas_block.js";
import mintSourceForUrl from "../../registry-tools/mint_source_for_url.js";
import {
  boardText,
  canvasMessages,
  mayChange,
  mayPlace,
  type BoardEntry,
  type CanvasBoard,
  type CanvasChange,
  type CanvasPlacement,
  type CanvasSource,
  type ChangeResult,
  type PageWord,
  type PlaceOnCanvas,
  type PlaceResult,
} from "../../moe-next/canvas.js";
import type { TurnGuard } from "../../moe-next/turn-guard.js";
import type { CanvasConfirm } from "./canvas-outcome.js";
import { defineNumber } from "../../moe-content/store.js";
import { withRLS } from "../../db/with-rls.js";
import { canvasStates, images } from "../../db/schema.js";
import type { Database } from "../../db/index.js";
import { collectCitedSourceIds, pinWorkspaceSourceIds } from "../../lib/pin-cited-sources.js";
import { placedSharedBlocks } from "../../lib/collab/room.js";
import { authorOf, isColleagueBlock } from "../../moe-next/room.js";
import { isShortYes } from "../../moe-next/asks.js";

/** A turn that asks for more blocks than this is told no; an answer rarely needs more than one or two. */
export const MAX_BLOCKS_PER_TURN = 5;
const maxBlocksPerTurn = defineNumber("setting:canvas.max_blocks", MAX_BLOCKS_PER_TURN);
/**
 * H4: how long a placement or a change waits for the analyst's page to say it applied it (or skipped it), when a page
 * is listening. No word in time: the action stays pending, never claimed as done.
 */
export const CONFIRM_WAIT_MS = 5_000;
const confirmWaitMs = defineNumber("setting:canvas.confirm_wait_ms", CONFIRM_WAIT_MS);
/** How many blocks the board lists; the rest are counted. */
export const BOARD_BLOCKS = 40;
const boardBlocks = defineNumber("setting:canvas.board_blocks", BOARD_BLOCKS);
/**
 * How much of a block's words the board gives Moe (characters): a note or a paragraph up to this reads whole, a longer
 * one is cut with "…". Before, the board gave the first line cut at 100, and Moe could not shorten a colleague's note
 * it had seen only the start of.
 */
export const BOARD_TEXT_CHARS = 600;
const boardTextChars = defineNumber("setting:canvas.board_text_chars", BOARD_TEXT_CHARS);

/** Page URL → workspace source id. */
export type MintSource = (
  url: string,
  title: string
) => Promise<{ ok: true; id: string } | { ok: false; message: string }>;

const mintWithTool =
  (context: ToolExecutionContext): MintSource =>
  async (url, title) => {
    const { output } = await mintSourceForUrl.execute(
      { url, title: title.slice(0, 500) || undefined },
      context
    );
    return output.ok && output.source_id
      ? { ok: true, id: output.source_id }
      : { ok: false, message: output.message ?? "the source could not be saved" };
  };

type TableContent = {
  columns: { id: string; type?: string }[];
  rows: {
    id: string;
    cells: Record<string, string>;
    citations?: Record<string, CitationCellData>;
    /** Value column id → the id Moe cited for the figure (C4); becomes `citations` and is not kept. */
    cites?: Record<string, string>;
  }[];
};

/**
 * Citation cells hold the id Moe cited (S3.1); each becomes a source pill numbered in order of first appearance of its
 * page. A row's `cites` does the same for a value column, without touching the cell's text: the figure keeps its
 * words and carries a source marker with the quote (C4).
 */
async function citeTable(
  table: TableContent,
  sources: Record<string, CanvasSource>,
  mint: MintSource
): Promise<{ ok: true; content: TableContent } | { ok: false; message: string }> {
  const sourceCols = table.columns.filter((c) => c.type === "citation").map((c) => c.id);
  const citedIn = (row: TableContent["rows"][number]) => [
    ...sourceCols.map((col) => [col, row.cells[col]] as const),
    ...Object.entries(row.cites ?? {}),
  ];
  // One rank and one mint per page, whatever number of its passages the table cites.
  const order: string[] = [];
  for (const row of table.rows)
    for (const [, id] of citedIn(row)) {
      const url = id ? sources[id]?.url : undefined;
      if (url && !order.includes(url)) order.push(url);
    }
  const minted = new Map<string, string>();
  for (const url of order) {
    const page = Object.values(sources).find((s) => s.url === url)!;
    const res = await mint(page.url, page.title);
    if (!res.ok)
      return { ok: false, message: `the source ${page.url} could not be saved (${res.message})` };
    minted.set(url, res.id);
  }
  const rows = table.rows.map(({ cites: _cites, ...row }, i) => {
    const cells = { ...row.cells };
    const citations = { ...(row.citations ?? {}) };
    const own = new Set(sourceCols);
    for (const [col, id] of citedIn(table.rows[i]!)) {
      const page = id ? sources[id] : undefined;
      const sourceId = page ? minted.get(page.url) : undefined;
      if (!page || !sourceId) continue;
      citations[col] = {
        sourceId,
        sourceUrl: page.url,
        sourceTitle: page.title.slice(0, 500) || page.url,
        rank: Math.min(order.indexOf(page.url) + 1, 99),
        ...(page.excerpt ? { excerpt: page.excerpt } : {}),
      };
      // A source column shows its pill, not its text; the text is what a copy or export carries.
      if (own.has(col)) cells[col] = page.site || page.title;
    }
    return Object.keys(citations).length ? { ...row, cells, citations } : { ...row, cells };
  });
  return { ok: true, content: { ...table, rows: rows as TableContent["rows"] } };
}

/**
 * The canvas as saved now, as the web draws it (old shapes migrated, blocks of retired types left out). K8: with the
 * colleagues' shared blocks the asker put on it, at the asker's place for them (lib/collab/room.ts); a canvas with
 * none (every canvas of a workspace of one) reads as before.
 */
export async function readCanvasBlocks(
  db: Database,
  who: { userId: string; orgId: string | null },
  workspaceId: string
): Promise<CanvasBlock[] | null> {
  try {
    const blocks = await withRLS(db, who, async (tx) => {
      const rows = await tx
        .select({ blocks: canvasStates.blocks, placements: canvasStates.sharedPlacements })
        .from(canvasStates)
        // K4 — the asker's own canvas (one per person).
        .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, who.userId)))
        .limit(1);
      const own = (Array.isArray(rows[0]?.blocks) ? rows[0]!.blocks : []) as CanvasBlock[];
      const placements = Array.isArray(rows[0]?.placements) ? rows[0]!.placements : [];
      if (!placements.length) return own;
      const ownIds = new Set(own.map((b) => b.id));
      const shared = await placedSharedBlocks(tx, { workspaceId, userId: who.userId, placements });
      return [...own, ...shared.filter((b) => !ownIds.has(b.id))];
    });
    return migrateBlocks(blocks).filter(
      (b) => !isGhostBlockType(b.type) && !isGhostBlockType(b.data?.type ?? "")
    );
  } catch {
    return null;
  }
}

/** A stored picture, as an image block shows it. */
export type StoredPicture = {
  gcsPath: string;
  widthPx: number;
  heightPx: number;
  mimeType: string;
};
/** Reads a picture of the workspace by id; null when there is none. */
export type ReadPicture = (imageId: string) => Promise<StoredPicture | null>;

/** H5: the workspace's stored picture (the `images` row Moe's drawing wrote), under the turn's row-level security. */
const readPictureWith =
  (context: ToolExecutionContext): ReadPicture =>
  async (imageId) => {
    const db = context.db as Database | undefined;
    if (!db || !context.userId || !context.workspaceId) return null;
    const rows = await withRLS(db, { userId: context.userId, orgId: context.orgId ?? null }, (tx) =>
      tx
        .select({
          gcsPath: images.gcsPath,
          widthPx: images.widthPx,
          heightPx: images.heightPx,
          mimeType: images.mimeType,
        })
        .from(images)
        .where(and(eq(images.id, imageId), eq(images.workspaceId, context.workspaceId!)))
        .limit(1)
    );
    return rows[0] ?? null;
  };

/** What the board needs from the chat route. */
export type BoardInput = {
  /** The canvas as saved when the turn started. */
  blocks: readonly CanvasBlock[];
  /** The canvas as saved now; null when it cannot be read. */
  reread: () => Promise<CanvasBlock[] | null>;
  /** The blocks the analyst's message selects: the canvas selection and the block they asked Moe about. */
  selected: readonly string[];
  /** The analyst's message. */
  message: string;
  /** Moe's previous answer in this chat ("" for a first message). */
  lastAnswer: string;
  /**
   * Whether a page is listening to this turn now: the tab that asked, or a reader that resumed the turn (H4: one notion
   * for placements and changes). A change reaches the canvas only through it; a placement waits for the page's word
   * only while one listens.
   */
  connected: () => boolean | Promise<boolean>;
  /** Blocks the board lists (default: the bench's setting:canvas.board_blocks). */
  maxShown?: number;
  /**
   * C3 — the analyst asked from the canvas, about these blocks (their selection), as this user. New blocks land as
   * drafts beside them, carrying who asked; the board tells Moe which blocks the ask is about.
   */
  ask?: { blockIds: readonly string[]; askedBy: string };
  /**
   * K8: a colleague's first name by user id, for the author mark on their shared blocks (the room's names; absent in
   * a workspace of one). A colleague's block is never Moe's to change, whatever this knows.
   */
  authorName?: (userId: string) => string | undefined;
};

/** Every block's board id (B1, B2…), in reading order: top to bottom, then left to right. */
export function boardRefs(blocks: readonly CanvasBlock[]): Map<string, string> {
  const sorted = [...blocks].sort((a, b) => a.y - b.y || a.x - b.x);
  return new Map(sorted.map((b, i) => [b.id, `B${i + 1}`]));
}

type Entry = BoardEntry & {
  /** The block's hash as Moe read it; null for a block Moe placed or changed this turn (no saved copy to check). */
  seenHash: string | null;
  category?: string;
  /** A table Moe placed or changed this turn, as written: a chart of it this turn reads this (the save may not have landed). */
  table?: Pick<TableBlockData, "columns" | "rows">;
  /** K8: a colleague's shared block: its author. Moe never changes it. */
  authorId?: string;
};

/** K8: who a block on the asker's canvas is by, when it is a colleague's: their user id and name. */
type Colleague = { authorId: string; name: string } | null;

const colleagueOf = (
  b: CanvasBlock,
  me: string | undefined,
  nameOf?: (userId: string) => string | undefined
): Colleague => {
  if (!me || !isColleagueBlock(b, me)) return null;
  const authorId = authorOf(b);
  return { authorId, name: nameOf?.(authorId) ?? "" };
};

const entryOf = (b: CanvasBlock, ref: string, colleague: Colleague = null): Entry => ({
  ref,
  id: b.id,
  type: b.type,
  title: blockTitle(b),
  text: blockText(b, boardTextChars()),
  x: b.x,
  y: b.y,
  width: b.width,
  height: b.height,
  // A colleague's block is theirs even when their Moe made it.
  byMoe: colleague ? false : blockMadeByMoe(b),
  ...(colleague ? { by: colleague.name, authorId: colleague.authorId } : {}),
  seenHash: blockHash(b),
  ...(b.data.type === "note" ? { category: b.data.category } : {}),
});

type Send = (event: Record<string, unknown>) => void;
type Services = { send?: Send; getAssistantSequenceNum?: () => number | undefined };

/**
 * The turn's canvas tools: the placer, and (with `board`) the board Moe reads and the way to change its blocks. One
 * per turn. `context` is the turn's tool context: the workspace, the run (as `sessionId`) and the SSE `send` plus the
 * assistant message's sequence number in `services`. Placements and changes share one count per answer.
 */
export function createCanvasTools(
  context: ToolExecutionContext,
  opts: {
    mint?: MintSource;
    maxBlocks?: number;
    board?: BoardInput;
    /** H4: the channel the analyst's page answers on (applied / skipped). Absent: no word is waited for. */
    confirm?: CanvasConfirm;
    /** H4: the turn's one guard, asked at the moment a block would be written or a change sent. */
    guard?: TurnGuard;
    /** H5: reads a stored picture for an image block (default: the workspace's `images` row). */
    readPicture?: ReadPicture;
  } = {}
): { place: PlaceOnCanvas; board?: CanvasBoard } {
  const mint = opts.mint ?? mintWithTool(context);
  const readPicture = opts.readPicture ?? readPictureWith(context);
  const maxBlocks = opts.maxBlocks ?? maxBlocksPerTurn();
  /** H4: whether a page listens now (the board's notion; with no board, a placement has no page to wait for). */
  const listening = async () => (opts.board ? await opts.board.connected() : false);
  /**
   * H4: what the page said of one action: waited for while a page listens, up to the bench's setting. Absent without a
   * channel; `said: null` when no page listens or none answered in time.
   */
  const pageWord = async (confirm: string): Promise<PageWord | undefined> => {
    if (!opts.confirm) return undefined;
    if (!(await listening())) return { confirm, said: null };
    const r = await opts.confirm.wait(confirm, confirmWaitMs()).catch(() => null);
    if (!r) return { confirm, said: null };
    return { confirm, said: r.outcome, ...(r.reason ? { why: r.reason } : {}) };
  };
  let changes = 0;
  let used = 0;
  // Counted before the first await: tool calls of one round run in parallel.
  const take = (): string | null => {
    if (used >= maxBlocks) return `${maxBlocks} blocks is the most for one answer.`;
    used++;
    return null;
  };

  // The board: every block a board id, in reading order (top to bottom, then left to right).
  const byRef = new Map<string, Entry>();
  const blocks = opts.board?.blocks ?? [];
  const refs = boardRefs(blocks);
  const me = context.userId;
  const nameOf = opts.board?.authorName;
  for (const b of blocks)
    byRef.set(refs.get(b.id)!, entryOf(b, refs.get(b.id)!, colleagueOf(b, me, nameOf)));
  let nextRef = blocks.length + 1;
  const ask = opts.board?.ask;
  const selected = new Set([...(opts.board?.selected ?? []), ...(ask?.blockIds ?? [])]);
  // The blocks an ask from the canvas is about, as board ids in reading order.
  const askedAbout = ask
    ? [...byRef.values()].filter((e) => ask.blockIds.includes(e.id)).map((e) => e.ref)
    : [];

  /** The content a block's change carries, ready for the canvas: validated, its citations made pills. */
  async function contentFor(
    kind: string,
    p: CanvasPlacement
  ): Promise<{ ok: true; content: Record<string, unknown> } | { ok: false; message: string }> {
    // A row's `cites` (a value column's source) is not part of the canvas's row: it is set aside, validated around
    // and turned into the cell's citation after the pages are minted.
    const rawRows = kind === "table" && Array.isArray(p.content.rows) ? p.content.rows : null;
    const cites = (rawRows ?? []).map(
      (r) => (r as { cites?: Record<string, string> } | null)?.cites
    );
    const bare = rawRows
      ? {
          ...p.content,
          rows: rawRows.map((r) => {
            const { cites: _c, ...row } = (r ?? {}) as Record<string, unknown>;
            return row;
          }),
        }
      : p.content;
    const checked = validateContent(kind as CanvasPlacement["kind"], bare);
    if (!checked.ok) return { ok: false, message: checked.reason };
    let content = checked.content;
    if (kind === "table") {
      const table = content as unknown as TableContent;
      const cited = await citeTable(
        { ...table, rows: table.rows.map((r, i) => ({ ...r, cites: cites[i] })) },
        p.sources,
        mint
      );
      if (!cited.ok) return cited;
      content = cited.content as unknown as Record<string, unknown>;
    }
    return { ok: true, content };
  }

  /**
   * A chart's content: the table it is drawn from, read as it is now, drawn by the same function the chart's
   * Regenerate button uses. Moe names the table; it never types the points.
   */
  async function chartContent(
    p: CanvasPlacement
  ): Promise<
    | { ok: true; content: Record<string, unknown>; title?: string; note?: string }
    | { ok: false; message: string }
  > {
    const spec = p.content as {
      from: string;
      x?: string;
      y?: string[];
      chart?: "bar" | "line" | "pie";
    };
    const from = byRef.get(spec.from);
    if (!from) return { ok: false, message: canvasMessages.noBlock(spec.from) };
    if (from.type !== "table")
      return { ok: false, message: canvasMessages.notATable(from.ref, from.type) };
    let data: Pick<TableBlockData, "columns" | "rows" | "title"> | undefined = from.table;
    if (!data) {
      const blocks = (await opts.board?.reread()) ?? opts.board?.blocks ?? [];
      const live = blocks.find((b) => b.id === from.id)?.data;
      if (live?.type === "table") data = live;
    }
    if (!data) return { ok: false, message: canvasMessages.tableUnread(from.ref) };
    const drawn = chartFromTable(data, { x: spec.x, y: spec.y, kind: spec.chart });
    if (!drawn.ok) return { ok: false, message: drawn.message };
    const { chart } = drawn;
    const checked = validateContent("chart", {
      kind: chart.kind,
      series: chart.series,
      ...(chart.yAxisLabel ? { yAxisLabel: chart.yAxisLabel } : {}),
      ...(chart.sourceCitation ? { sourceCitation: chart.sourceCitation } : {}),
      ...(chart.sources.length ? { sources: chart.sources } : {}),
      fromTable: {
        blockId: from.id,
        ...(spec.x ? { x: spec.x } : {}),
        ...(spec.y?.length ? { y: spec.y } : {}),
      },
    });
    if (!checked.ok) return { ok: false, message: checked.reason };
    const title = p.title ?? (("title" in data && data.title) || from.title || undefined);
    return { ok: true, content: checked.content, title, note: drawn.note };
  }

  // T12: with the chat's board (every chat turn), a block goes on the canvas only when the analyst asked for the
  // canvas or is working on it (canvas.ts mayPlace). The placer alone (no board) is the tests' and keeps placing.
  const turnBoard = opts.board;
  const mayPlaceNow =
    !turnBoard ||
    mayPlace({
      fromCanvas: !!ask,
      selected,
      message: turnBoard.message,
      lastAnswer: turnBoard.lastAnswer,
      titles: [...byRef.values()].map((e) => e.title),
      shortYes: isShortYes(turnBoard.message),
    });

  const place: PlaceOnCanvas = async (p) => {
    // A chart is drawn from a table already on the board (chartContent), so it works on the board by its nature.
    if (!mayPlaceNow && p.kind !== "chart")
      return { ok: false, message: canvasMessages.notAsked() };
    const refused = take();
    if (refused) return { ok: false, message: refused };
    const res = await placeOne(p);
    if (!res.ok) used--;
    return res;
  };

  async function placeOne(p: CanvasPlacement): Promise<PlaceResult> {
    // An ask from the canvas: beside the first block it is about, unless Moe names another.
    const near = p.near ? byRef.get(p.near) : askedAbout[0] ? byRef.get(askedAbout[0]) : undefined;
    if (p.near && !near) return { ok: false, message: canvasMessages.noBlock(p.near) };
    let title = p.title;
    let note: string | undefined;
    let built: Awaited<ReturnType<typeof contentFor>>;
    if (p.kind === "chart") {
      const chart = await chartContent(p);
      if (!chart.ok) return chart;
      built = chart;
      title = chart.title;
      note = chart.note;
    } else if (p.kind === "image") {
      // H5: the picture as stored when it was drawn; the block is the one generate_image places.
      const imageId = String(p.content.imageId ?? "");
      const stored = await readPicture(imageId).catch(() => null);
      if (!stored) return { ok: false, message: canvasMessages.noPicture() };
      const checked = validateContent("image", {
        imageId,
        ...stored,
        ...(typeof p.content.alt === "string" ? { alt: p.content.alt } : {}),
      });
      built = checked.ok
        ? { ok: true, content: checked.content }
        : { ok: false, message: checked.reason };
    } else built = await contentFor(p.kind, p);
    if (!built.ok) return built;
    const content = built.content;
    // H4: nothing lands after Stop.
    await opts.guard?.();
    const { resultForClaude } = await spawnCanvasBlock.execute(
      {
        blockType: p.kind,
        title,
        content,
        ...(near ? { nearBlockId: near.id } : {}),
        ...(ask ? { ask: { askedBy: ask.askedBy } } : {}),
      },
      context
    );
    const out = resultForClaude as {
      ok?: boolean;
      blockId?: string;
      reason?: string;
      message?: string;
    };
    if (!out.ok || !out.blockId)
      return {
        ok: false,
        message: out.reason ?? out.message ?? "the canvas did not accept the block",
      };
    // H4: the page's word on it (a placement is reported by its block id).
    const page = await pageWord(out.blockId);
    if (!opts.board)
      return {
        ok: true,
        blockId: out.blockId,
        ...(note ? { note } : {}),
        ...(page ? { page } : {}),
      };
    // A block the page did not take is not on the board.
    if (page?.said === "skipped") return { ok: true, blockId: out.blockId, page };
    // On the board from now on, so Moe can change it or place beside it later in this answer.
    const ref = `B${nextRef++}`;
    byRef.set(ref, {
      ref,
      id: out.blockId,
      type: p.kind,
      title: title ?? "",
      ...(p.kind === "table" ? { table: content as unknown as Entry["table"] } : {}),
      text: "",
      x: near?.x ?? 0,
      y: near?.y ?? 0,
      width: 0,
      height: 0,
      byMoe: true,
      seenHash: null,
    });
    return {
      ok: true,
      blockId: out.blockId,
      ref,
      ...(note ? { note } : {}),
      ...(page ? { page } : {}),
    };
  }

  if (!opts.board) return { place };
  const input = opts.board;
  const turn = { selected, message: input.message, lastAnswer: input.lastAnswer };

  async function changeOne(c: CanvasChange, e: Entry): Promise<ChangeResult> {
    const services = (context.services ?? {}) as Services;
    if (typeof services.send !== "function" || !(await listening()))
      return { ok: false, message: canvasMessages.notConnected() };
    // Changed since Moe read it? Checked against the canvas as saved now; the web checks again on the live block.
    if (e.seenHash) {
      const now = await input.reread();
      if (!now) return { ok: false, message: canvasMessages.unread() };
      const live = now.find((b) => b.id === e.id);
      if (!live) {
        byRef.delete(e.ref);
        return { ok: false, message: canvasMessages.gone(e.ref) };
      }
      if (blockHash(live) !== e.seenHash) {
        // Moe now knows the block as it is: a second try is checked against this.
        byRef.set(e.ref, entryOf(live, e.ref, colleagueOf(live, me, nameOf)));
        return { ok: false, message: canvasMessages.changedSince(e.ref, blockFirstLine(live)) };
      }
    }
    const event: Record<string, unknown> = {
      type: "canvas:block-changed",
      blockId: e.id,
      action: c.action,
      blockType: e.type,
      expectHash: e.seenHash,
    };
    let title = e.title;
    let table: Entry["table"];
    if (c.action === "edit") {
      const p = c.placement;
      const withCategory =
        e.type === "note" && p.content.category === undefined && e.category
          ? { ...p, content: { ...p.content, category: e.category } }
          : p;
      const built = await contentFor(e.type, withCategory);
      if (!built.ok) return built;
      const refused = await refuseCitedSources(context, built.content);
      if (refused) return { ok: false, message: refused.message };
      title = p.title ?? e.title;
      event.title = title;
      event.content = built.content;
      if (e.type === "table") table = built.content as unknown as Entry["table"];
      const db = context.db as Database | undefined;
      const cited = collectCitedSourceIds(built.content);
      if (db && context.userId && context.workspaceId && cited.length)
        await pinWorkspaceSourceIds(
          db,
          { userId: context.userId, orgId: context.orgId ?? null },
          { workspaceId: context.workspaceId, sourceIds: cited, logger: context.logger }
        );
    } else if (c.action === "move") {
      const near = byRef.get(c.near);
      if (!near) return { ok: false, message: canvasMessages.noBlock(c.near) };
      event.nearBlockId = near.id;
    }
    const seq = services.getAssistantSequenceNum?.();
    // H4: nothing lands after Stop. The page reports the change by this id (a block may change twice in one answer).
    await opts.guard?.();
    const confirm = `${e.id}#${++changes}`;
    services.send({
      ...event,
      confirmId: confirm,
      changedAt: new Date().toISOString(),
      ...(typeof seq === "number" ? { sourceMessageSequenceNum: seq } : {}),
      ...(typeof context.sessionId === "string" && context.sessionId
        ? { sessionId: context.sessionId }
        : {}),
    });
    if (c.action === "remove") byRef.delete(e.ref);
    else byRef.set(e.ref, { ...e, title, seenHash: null, ...(table ? { table } : {}) });
    const page = await pageWord(confirm);
    return {
      ok: true,
      text: canvasMessages.done(c),
      kind: e.type,
      title,
      action: c.action,
      blockId: e.id,
      ...(page ? { page } : {}),
    };
  }

  const board: CanvasBoard = {
    text: () => {
      const all = [...byRef.values()];
      const max = input.maxShown ?? boardBlocks();
      if (all.length <= max) return boardText(all, all.length, askedAbout);
      // Too many to list: the selected ones, then the most recently changed.
      const recent = [...input.blocks]
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
        .map((b) => b.id);
      const rank = (e: Entry) => (selected.has(e.id) ? -1 : recent.indexOf(e.id));
      const keep = new Set(
        [...all]
          .sort((a, b) => rank(a) - rank(b))
          .slice(0, max)
          .map((e) => e.ref)
      );
      return boardText(
        all.filter((e) => keep.has(e.ref)),
        all.length,
        askedAbout
      );
    },
    typeOf: (ref) => byRef.get(ref)?.type ?? null,
    change: async (c) => {
      const e = byRef.get(c.ref);
      if (!e) return { ok: false, message: canvasMessages.noBlock(c.ref) };
      // K8: a colleague's shared block's words are theirs, whatever the analyst asks: Moe puts its version beside it.
      // Its place on the analyst's canvas is the analyst's: a move changes their placement, a removal sends it back
      // to the Shared list (the web's canvas store does both, as for the analyst; it is never unshared).
      if (e.authorId !== undefined && c.action === "edit")
        return { ok: false, message: canvasMessages.colleaguesBlock(c.ref, e.by ?? "") };
      // Whose block: code's rule, not the model's reading of the wording. A colleague's block moves or leaves only
      // when the analyst's message is about it, as the analyst's own blocks do.
      if (!mayChange(e, turn))
        return {
          ok: false,
          message:
            e.authorId !== undefined
              ? canvasMessages.askFirstShared(c.ref, e.by ?? "")
              : canvasMessages.askFirst(c.ref),
        };
      const refused = take();
      if (refused) return { ok: false, message: refused };
      const res = await changeOne(c, e);
      if (!res.ok) used--;
      return res;
    },
  };
  return { place, board };
}

/** The placer alone, for a turn with no board (and the tests that drive it directly). */
export function createCanvasPlacer(
  context: ToolExecutionContext,
  opts: { mint?: MintSource; maxBlocks?: number } = {}
): PlaceOnCanvas {
  return createCanvasTools(context, opts).place;
}
