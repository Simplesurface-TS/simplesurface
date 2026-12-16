/**
 * The turn's receipt (H5, 29 Oct): the lines under an answer that say what Moe did, written by code from the turn's
 * ledger (ledger.ts) at the end of every turn (answered, stopped, failed), in the Bench's words (the `copy:receipt.*`
 * keys). Moe's prose does not restate them. It is saved on the answer as a tool call record (`moe_receipt`, beside H2's
 * `moe_ledger`) and sent live as the same record, so the web reads one shape, the same after a reload.
 *
 * The web shows the canvas line (with Keep · Undo while the answer's changes can still be undone), the lines for blocks
 * the page did not make, and a stopped turn's line; the filed line and a picture's badge take their words from
 * `words`. The other kinds have their own card under the answer (the picture, the file offer, the workflow) and are
 * kept for the record.
 *
 * The defaults below are the keys' defaults (apps/api registers them) and the web's words for an answer saved before
 * receipts existed.
 */

/** How the turn ended. */
export type ReceiptEnd = "answered" | "stopped" | "failed";

/** The tool call record a turn's receipt is kept in, on its answer (and the live frame's name). */
export const RECEIPT_CALL = "moe_receipt";

export type ReceiptKind =
  /** What the answer placed, changed and removed on the canvas, in one line (copy:receipt.CANVAS). */
  | "canvas"
  /** A block the analyst's page did not make (copy:receipt.CANVAS_SKIPPED). */
  | "canvas_skipped"
  | "filed"
  | "simpledoc_edited"
  | "picture_drawn"
  | "file_offered"
  | "workflow_run"
  /** The turn was stopped: what landed before the Stop, or that nothing did (copy:receipt.STOPPED). */
  | "stopped";

export type ReceiptLine = {
  kind: ReceiptKind;
  text: string;
  /** What the line is about: the blocks, pictures, filings or offers. */
  ids?: string[];
};

/** The words the web fills itself, from what the page holds (the filing's parts, the canvas changes it made). */
export type ReceiptWords = {
  canvas: typeof RECEIPT_CANVAS;
  skipped: typeof RECEIPT_CANVAS_SKIPPED;
  filed: typeof RECEIPT_FILED;
  picture: typeof RECEIPT_PICTURE;
};

export type TurnReceipt = { ended: ReceiptEnd; lines: ReceiptLine[]; words: ReceiptWords };

/** copy:receipt.CANVAS: the canvas line, by kind of block, in call order. */
export const RECEIPT_CANVAS = {
  placed: "Placed on the canvas: {{kinds}}",
  changed: "Changed on the canvas: {{kinds}}",
  both: "Placed on the canvas: {{placed}}. Changed: {{changed}}",
  removed: "Removed from the canvas: {{kinds}}",
  joiner: ". ",
  // What {{kinds}} says: one block and several, by kind, in the analyst's words. Any other kind is a block.
  one_note: "a note",
  many_note: "{{count}} notes",
  one_text: "a text block",
  many_text: "{{count}} text blocks",
  one_table: "a table",
  many_table: "{{count}} tables",
  one_chart: "a chart",
  many_chart: "{{count}} charts",
  one_image: "a picture",
  many_image: "{{count}} pictures",
  one_code: "a code block",
  many_code: "{{count}} code blocks",
  one_block: "a block",
  many_block: "{{count}} blocks",
  /** Between the kinds of a list, and before its last. */
  list: ", ",
  and: " and ",
};
/** copy:receipt.CANVAS_SKIPPED: a block the analyst's page did not make (H4). */
export const RECEIPT_CANVAS_SKIPPED = {
  placed: "Not placed on the canvas: {{kind}}",
  changed: "Not changed on the canvas: {{kind}}",
};
/**
 * copy:receipt.FILED: the filed line. `line` is the receipt's own line; the others are the words the filed line under
 * the answer is written in, from the parts the filing reached (the web fills them).
 */
export const RECEIPT_FILED = {
  line: "Added to the simpledoc",
  added: "Added {{what}} to {{where}}",
  added_to: "Added to {{where}}",
  several: "Added {{count}} parts to the simpledoc: {{names}}",
  nothing_yet: "nothing yet",
  repeats: "repeats {{where}}",
  /** Added to a part: lines it already had, left out (FilingEntry.repeated). */
  repeated_one: "1 line already there, not repeated",
  repeated_many: "{{count}} lines already there, not repeated",
  and_more: "{{names}} and {{count}} more",
  /** The simpledoc it went into, when that is not the one in front of the analyst (5 Dec walk, run 2). */
  in_doc: "in {{title}}",
};
/** copy:receipt.PICTURE: pictures drawn, and the badge under a picture that is on the canvas too. */
export const RECEIPT_PICTURE = {
  drawn: "Drew a picture",
  drawn_many: "Drew {{count}} pictures",
  on_canvas: "Also on the canvas",
};
/** copy:receipt.SIMPLEDOC_EDITED */
export const RECEIPT_SIMPLEDOC_EDITED = "Changed the simpledoc";
/** copy:receipt.FILE_OFFERED */
export const RECEIPT_FILE_OFFERED = "Offered a file";
/** copy:receipt.WORKFLOW_RUN */
export const RECEIPT_WORKFLOW_RUN = "Ran {{name}}";
/** copy:receipt.STOPPED: a stopped turn's line (H4). `{{did}}` is the turn's other lines, joined. */
export const RECEIPT_STOPPED = {
  line: "Stopped. Done before the stop: {{did}}",
  none: "Stopped before Moe changed anything",
  joiner: "; ",
};

/** The words an answer without a receipt is shown in (one saved before H5). */
export const RECEIPT_WORDS_DEFAULT: ReceiptWords = {
  canvas: RECEIPT_CANVAS,
  skipped: RECEIPT_CANVAS_SKIPPED,
  filed: RECEIPT_FILED,
  picture: RECEIPT_PICTURE,
};

/** `{{name}}` placeholders filled; an unknown one is left as it is (the content store's `fill`). */
export function fillReceipt(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (m, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? vars[name]! : m
  );
}

/** What an answer placed, changed and removed on the canvas, by block kind, in call order. */
export type CanvasKinds = { placed: string[]; changed: string[]; removed?: string[] };

/**
 * Block kinds as the analyst says them, counted: "2 notes", "a note and a picture". Every entry counts: two blocks of
 * one kind are two. A kind with no words of its own is a block.
 */
export function canvasKindWords(words: typeof RECEIPT_CANVAS, kinds: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const table = words as Record<string, string>;
  const parts = [...counts].map(([kind, n]) => {
    const row = `${n === 1 ? "one" : "many"}_${kind}`;
    const word = table[row] ?? (n === 1 ? words.one_block : words.many_block);
    return fillReceipt(word, { count: String(n) });
  });
  if (parts.length < 2) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(words.list)}${words.and}${parts[parts.length - 1]}`;
}

/** The canvas line from what landed; "" when nothing did. */
export function canvasSentence(words: typeof RECEIPT_CANVAS, log: CanvasKinds): string {
  const placed = canvasKindWords(words, log.placed);
  const changed = canvasKindWords(words, log.changed);
  const removed = canvasKindWords(words, log.removed ?? []);
  const parts = [
    placed && changed
      ? fillReceipt(words.both, { placed, changed })
      : placed
        ? fillReceipt(words.placed, { kinds: placed })
        : changed
          ? fillReceipt(words.changed, { kinds: changed })
          : "",
    removed ? fillReceipt(words.removed, { kinds: removed }) : "",
  ].filter(Boolean);
  return parts.join(words.joiner);
}

const LINE_KINDS = new Set<string>([
  "canvas",
  "canvas_skipped",
  "filed",
  "simpledoc_edited",
  "picture_drawn",
  "file_offered",
  "workflow_run",
  "stopped",
]);

/** A stored or live receipt record's output as a receipt; null when it is not one. Missing words take the defaults. */
export function receiptOf(output: unknown): TurnReceipt | null {
  const o = output as { ended?: unknown; lines?: unknown; words?: unknown } | null | undefined;
  if (!o || typeof o !== "object") return null;
  if (o.ended !== "answered" && o.ended !== "stopped" && o.ended !== "failed") return null;
  const lines = (Array.isArray(o.lines) ? o.lines : []).flatMap((l): ReceiptLine[] => {
    const line = l as { kind?: unknown; text?: unknown; ids?: unknown } | null;
    if (!line || typeof line.kind !== "string" || !LINE_KINDS.has(line.kind)) return [];
    if (typeof line.text !== "string" || !line.text.trim()) return [];
    const ids = Array.isArray(line.ids)
      ? line.ids.filter((id): id is string => typeof id === "string")
      : [];
    return [{ kind: line.kind as ReceiptKind, text: line.text, ...(ids.length ? { ids } : {}) }];
  });
  const w = (o.words ?? {}) as Partial<Record<keyof ReceiptWords, unknown>>;
  const table = <T extends Record<string, string>>(given: unknown, def: T): T => {
    if (!given || typeof given !== "object") return def;
    const rows = Object.entries(given as Record<string, unknown>).filter(
      ([k, v]) => k in def && typeof v === "string"
    );
    return { ...def, ...Object.fromEntries(rows) } as T;
  };
  return {
    ended: o.ended,
    lines,
    words: {
      canvas: table(w.canvas, RECEIPT_CANVAS),
      skipped: table(w.skipped, RECEIPT_CANVAS_SKIPPED),
      filed: table(w.filed, RECEIPT_FILED),
      picture: table(w.picture, RECEIPT_PICTURE),
    },
  };
}
