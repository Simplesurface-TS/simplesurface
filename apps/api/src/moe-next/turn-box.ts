// The live turn box (H6, 30 Oct; audit "Top 5 root fixes" #5): what one turn read and what it did, kept for every turn
// so Check a run can show "What Moe knew" and "What Moe did", and an eval can be made from it.
//
// One moe_run_steps row per turn: seq 0 (a turn record's rows start at 1), kind `note`, label "turn box". It is written
// once, when the turn ends, outside the record's row quota and whether or not the record is on: on every service, and
// on the live-named one while setting:trace.turn_box_live is 1 (the lead's decision of 30 Oct; Joshua can switch it off
// on the Bench with no deploy). Reaped with the record (90 days, lib/moe-trace-reap.ts reaps the table by age).
// Never awaited on the answer path; a failed write logs `moe.turn_box.write_failed` and nothing else.
//
// The box holds no file contents: files by name and format, the simpledoc by its title and parts. It is capped at
// TURN_BOX_MAX_BYTES; past that the heaviest parts go first and the box says which (`cut`).
import {
  REACH_TOOL_PLACEHOLDERS,
  TURN_BOX_LABEL,
  TURN_BOX_MAX_BYTES,
  TURN_BOX_SEQ,
  reachToolKey,
  type LedgerEntry,
  type ReceiptLine,
  type TurnBox,
  type TurnBoxEarlier,
  type TurnBoxFill,
  type TurnBoxSituation,
  type TurnBoxText,
} from "@simplesurface/shared";
import { LIVE_SERVICE_NAME } from "../evals/bench/flag.js";
import { defineNumber } from "../moe-content/store.js";
import { sanitizeForJsonb } from "../lib/sanitize-jsonb.js";
import { BRIEFING_HEADERS } from "./briefing.js";
import type { HistoryItem } from "./history-did.js";
import type { MoeSituation } from "./situation.js";
import { reachLists } from "./situation.js";
import type { TraceRow, TraceStore } from "./trace.js";
import { redactErrorText } from "./trace.js";

/** On the live-named service, whether every turn keeps its box (1) or none does (0). Elsewhere it is always kept. */
const turnBoxLive = defineNumber("setting:trace.turn_box_live", 1);

/** Whether this turn's box is written here. */
export function turnBoxWanted(env: Record<string, string | undefined> = process.env): boolean {
  if (env.K_SERVICE !== LIVE_SERVICE_NAME) return true;
  return turnBoxLive() === 1;
}

const ASK_CHARS = 2_000;
const BOARD_CHARS = 8_000;

/* ───────────────────────── what Moe knew: the texts and their fills ───────────────────────── */

/** MOE_REACH as renderReach fills it, with every filled list's place: each tool line by its key. */
export function reachText(template: string, reach: MoeSituation["reach"]): TurnBoxText {
  const lists = reachLists(reach);
  let t = template;
  for (const [name, value] of Object.entries(lists))
    if (!value) t = t.replace(new RegExp(`^[ \\t]*\\{\\{${name}\\}\\}[ \\t]*\\n?`, "m"), "");
  const fills: TurnBoxFill[] = [];
  let out = "";
  let last = 0;
  for (const m of t.matchAll(/\{\{([A-Za-z0-9_]+)\}\}/g)) {
    const name = m[1]!;
    if (!Object.prototype.hasOwnProperty.call(lists, name)) continue;
    out += t.slice(last, m.index);
    last = m.index! + m[0].length;
    const value = lists[name as keyof typeof lists];
    fills.push(...listFills(name, value, out.length, reach));
    out += value;
  }
  out += t.slice(last);
  const text = out.trimEnd();
  return {
    id: "reach",
    key: "prompt:agent.MOE_REACH",
    text,
    fills: fills
      .map((f) => ({ ...f, end: Math.min(f.end, text.length) }))
      .filter((f) => f.end > f.start),
  };
}

/** One fill per line of a list: a tool's line is its key's, the notes' lines NOTES', an absent tool ABSENT's. */
function listFills(
  name: string,
  value: string,
  at: number,
  reach: MoeSituation["reach"]
): TurnBoxFill[] {
  const fills: TurnBoxFill[] = [];
  let pos = at;
  // One item per "- " line at the margin; an item's own indented lines (make_file's formats) stay with it.
  value.split(/\n(?=- )/).forEach((line, i) => {
    const tool =
      name === "tools" ? reach.offered.filter((t) => t in REACH_TOOL_PLACEHOLDERS)[i] : undefined;
    const absent = name === "absent" ? reach.absent[i] : undefined;
    const key =
      name === "tools"
        ? tool
          ? reachToolKey(tool)
          : "prompt:reach.NOTES"
        : name === "absent"
          ? "prompt:reach.ABSENT"
          : "prompt:agent.CANNOT";
    const source =
      name === "tools"
        ? tool
          ? `reach.offered: ${tool}`
          : "reach: the lines after the tools"
        : absent
          ? `reach.absent: ${absent.tool} (${absent.why})`
          : "reach.cannot";
    if (line) fills.push({ start: pos, end: pos + line.length, name, key, source, exact: true });
    pos += line.length + 1;
  });
  return fills;
}

/** The content key of the briefing block a header opens. */
const BLOCK_KEY: Record<string, string> = {
  [BRIEFING_HEADERS.images]: "prompt:briefing.IMAGES",
  [BRIEFING_HEADERS.openOffer]: "prompt:briefing.OPEN_OFFERS",
  // K8: who is in a shared workspace and what is checked out.
  [BRIEFING_HEADERS.room]: "prompt:briefing.ROOM",
};

/** Each value code put in the briefing that is still in its text, by where it came from in the situation. */
function briefingValues(s: TurnBoxSituation): { value: string; source: string; name: string }[] {
  const v: { value: string; source: string; name: string }[] = [];
  s.inventory.files.forEach((f, i) =>
    v.push({ value: f.name, source: `inventory.files[${i}].name`, name: "files" })
  );
  const doc = s.inventory.simpledoc;
  if (doc) {
    v.push({ value: doc.title, source: "inventory.simpledoc.title", name: "report" });
    doc.parts.forEach((p, i) =>
      v.push({ value: p, source: `inventory.simpledoc.parts[${i}]`, name: "report" })
    );
  }
  s.inventory.filesMade.forEach((f, i) =>
    v.push({ value: f.title, source: `inventory.filesMade[${i}].title`, name: "files_made" })
  );
  s.inventory.openOffers.forEach((o, i) =>
    v.push({ value: o.title, source: `inventory.openOffers[${i}].title`, name: "open_offer" })
  );
  s.inventory.images.forEach((im, i) => {
    v.push({ value: im.id, source: `inventory.images[${i}].id`, name: "images" });
    v.push({ value: im.alt, source: `inventory.images[${i}].alt`, name: "images" });
  });
  return v.filter((x) => x.value.trim().length >= 3);
}

/**
 * The briefing (and its IMAGES block on its own) with the situation's values marked where they occur: matched, not
 * placed (`exact: false`), and each says the block's key and the field it came from.
 */
export function briefingTexts(text: string, s: TurnBoxSituation): TurnBoxText[] {
  if (!text) return [];
  const blocks: { start: number; key: string; header: string }[] = [];
  let at = 0;
  for (const part of text.split("\n\n")) {
    const header = part.split("\n")[0]!.trim();
    blocks.push({ start: at, key: BLOCK_KEY[header] ?? "prompt:briefing.BLOCKS", header });
    at += part.length + 2;
  }
  const keyAt = (pos: number) =>
    [...blocks].reverse().find((b) => b.start <= pos)?.key ?? "prompt:briefing.BLOCKS";
  const marked = (body: string, offset: number): TurnBoxFill[] => {
    const fills: TurnBoxFill[] = [];
    for (const x of briefingValues(s)) {
      let from = 0;
      for (;;) {
        const i = body.indexOf(x.value, from);
        if (i < 0) break;
        fills.push({
          start: i,
          end: i + x.value.length,
          name: x.name,
          key: keyAt(i + offset),
          source: x.source,
          exact: false,
        });
        from = i + x.value.length;
      }
    }
    return fills;
  };
  const out: TurnBoxText[] = [
    { id: "briefing", key: "prompt:briefing.BLOCKS", text, fills: marked(text, 0) },
  ];
  const images = blocks.find((b) => b.header === BRIEFING_HEADERS.images);
  if (images) {
    const end = text.indexOf("\n\n", images.start);
    const body = text.slice(images.start, end < 0 ? undefined : end);
    out.push({ id: "images", key: images.key, text: body, fills: marked(body, images.start) });
  }
  return out;
}

/* ───────────────────────── the snapshot ───────────────────────── */

/** Earlier turns as the history held them: each ask, with what its answer's turn did and how it ended. */
function earlierOf(history: readonly HistoryItem[]): {
  turnsKept: number;
  earlier: TurnBoxEarlier[];
} {
  const earlier: TurnBoxEarlier[] = [];
  let ask = "";
  let turns = 0;
  for (const m of history) {
    if (m.role === "user") {
      ask = m.text.slice(0, ASK_CHARS);
      turns++;
    } else if (m.did) {
      earlier.push({ turn: m.did.turn, ask, ended: m.did.ended, did: [...m.did.did] });
    }
  }
  return { turnsKept: turns, earlier };
}

/** The situation as the box keeps it: plain data, copied (the record goes on changing), no file contents. */
function snapshotOf(s: MoeSituation, history: readonly HistoryItem[] = []): TurnBoxSituation {
  const doc = s.inventory.simpledoc;
  return JSON.parse(
    JSON.stringify({
      self: s.self,
      workspace: s.workspace,
      screen: s.screen,
      inventory: {
        files: s.inventory.files.map((f) => ({
          documentId: f.documentId,
          name: f.name,
          format: f.format,
          readByMoe: f.readByMoe,
        })),
        simpledoc: doc
          ? {
              documentId: doc.documentId,
              title: doc.title,
              parts: doc.parts.map((p) => p.where),
              words: doc.words,
            }
          : null,
        filesMade: s.inventory.filesMade.map((f) => ({
          kind: f.kind,
          title: f.title,
          status: f.status,
        })),
        openOffers: s.inventory.openOffers,
        canvas: { blocks: s.inventory.canvas.blocks, board: s.inventory.canvas.board },
        images: s.inventory.images,
      },
      reach: { offered: s.reach.offered, absent: s.reach.absent },
      history: earlierOf(history),
      turn: { pass: s.turn.pass },
      limits: s.limits
        ? {
            rounds: s.limits.rounds,
            searches: s.limits.searches,
            reads: s.limits.reads,
            minutes: s.limits.minutes,
          }
        : null,
      // K8: the room (people, block authors, check-outs), only in a workspace of two or more.
      ...(s.extensions ? { extensions: s.extensions } : {}),
    })
  ) as TurnBoxSituation;
}

/** What Moe knew at the start of its research: the texts as sent, and the record. */
export function knewOf(input: {
  situation: MoeSituation;
  history?: readonly HistoryItem[];
  reachTemplate: string;
  briefing: string | null | undefined;
}): NonNullable<TurnBox["knew"]> {
  const situation = snapshotOf(input.situation, input.history);
  return {
    texts: [
      reachText(input.reachTemplate, input.situation.reach),
      ...briefingTexts(input.briefing ?? "", situation),
    ],
    situation,
  };
}

const bytesOf = (v: unknown): number => Buffer.byteLength(JSON.stringify(v));

/** A block kept as where it sits and what it is, its content left out (the cap's first cut). */
const shellOf = (b: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(b).filter(([k]) =>
      ["id", "type", "x", "y", "width", "height", "title", "author"].includes(k)
    )
  );

/**
 * The box within `max` bytes: in turn the canvas blocks' content, the board text, earlier turns' entries, the texts'
 * marks, the blocks themselves and the briefing's text go, each named in `cut`.
 */
export function capBox(box: TurnBox, max = TURN_BOX_MAX_BYTES): TurnBox {
  const b = JSON.parse(JSON.stringify(box)) as TurnBox;
  const cut: string[] = [...(b.cut ?? [])];
  const knew = b.knew;
  if (!knew) return b;
  const inv = knew.situation.inventory;
  const steps: [string, () => void][] = [
    ["canvas block contents", () => (inv.canvas.blocks = inv.canvas.blocks.map(shellOf))],
    ["board", () => (inv.canvas.board = inv.canvas.board.slice(0, BOARD_CHARS))],
    ["earlier turns' actions", () => knew.situation.history.earlier.forEach((e) => (e.did = []))],
    ["marks", () => knew.texts.forEach((t) => (t.fills = []))],
    ["canvas blocks", () => (inv.canvas.blocks = [])],
    ["board", () => (inv.canvas.board = "")],
    ["texts", () => knew.texts.forEach((t) => (t.text = t.text.slice(0, 4_000)))],
  ];
  for (const [what, step] of steps) {
    if (bytesOf(b) <= max) break;
    step();
    if (!cut.includes(what)) cut.push(what);
  }
  return cut.length ? { ...b, cut } : b;
}

/** The whole box, from what the turn kept: capped and safe for jsonb. */
export function buildTurnBox(input: {
  content: TurnBox["content"];
  ask: string;
  knew: TurnBox["knew"] | null;
  ended: TurnBox["did"]["ended"];
  entries: readonly LedgerEntry[];
  receipt: readonly ReceiptLine[];
}): TurnBox {
  const box: TurnBox = {
    v: 1,
    content: {
      version: input.content.version,
      draft: input.content.draft,
      ...(input.content.keys ? { keys: input.content.keys } : {}),
    },
    ask: input.ask.slice(0, ASK_CHARS),
    knew: input.knew,
    did: { ended: input.ended, entries: [...input.entries], receipt: [...input.receipt] },
  };
  return capBox(sanitizeForJsonb(box) as TurnBox);
}

/* ───────────────────────── the row ───────────────────────── */

type TurnBoxLog = { warn(obj: Record<string, unknown>, msg: string): void };

/** The box as its moe_run_steps row: seq 0, outside any record's quota. */
export function turnBoxRow(input: {
  runId: string;
  roundId: string;
  workspaceId: string;
  startedAt: number;
  endedAt: number;
  box: TurnBox;
}): TraceRow {
  return {
    runId: input.runId,
    roundId: input.roundId,
    workspaceId: input.workspaceId,
    seq: TURN_BOX_SEQ,
    parentSeq: null,
    kind: "note",
    label: TURN_BOX_LABEL,
    startedAt: new Date(input.startedAt),
    endedAt: new Date(input.endedAt),
    ms: Math.max(0, Math.round(input.endedAt - input.startedAt)),
    model: null,
    host: null,
    tokens: null,
    usd: 0,
    input: null,
    output: { box: input.box },
  };
}

/** Writes the box. Never throws: a failure is one warning (its message only). */
export async function writeTurnBox(
  store: TraceStore,
  row: TraceRow,
  log?: TurnBoxLog
): Promise<void> {
  try {
    await store.insert([row]);
  } catch (err) {
    try {
      log?.warn(
        { message: redactErrorText(err), runId: row.runId, roundId: row.roundId },
        "moe.turn_box.write_failed"
      );
    } catch {
      // A broken logger must not break the turn.
    }
  }
}
