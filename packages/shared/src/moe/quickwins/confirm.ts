/**
 * H4 (29 Oct 2026): every action confirmed, and Stop means stop. The words and the one setting around it: how long a
 * canvas action waits for the analyst's page to say it applied it, what Moe hears when the page did not (or has not
 * yet), the strip's line for a block not made, what Moe hears when its call did not run because the turn was stopped,
 * the stopped turn's receipt, and the line under an answer kept when the turn ran out of time.
 *
 * The defaults are apps/api's: an empty store gives the same turn.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const PLACEMENT = `${API}/routes/moe/canvas-placement.ts`;
const CANVAS = `${API}/moe-next/canvas.ts`;
const TOOLS = `${API}/moe-next/tools.ts`;
const RUN = `${API}/moe-next/run.ts`;
// H5: the receipt's words live with the receipt (moe-next/receipt.ts).
const RECEIPT = `${API}/moe-next/receipt.ts`;

export const SLOTS: readonly QwSlot[] = [
  {
    node: "tool.canvas",
    id: "config:confirm-wait",
    kind: "config",
    label: "How long a canvas action waits for the page to confirm it",
    path: PLACEMENT,
    anchor: "setting:canvas.confirm_wait_ms",
  },
  {
    node: "tool.canvas",
    id: "prompt:page-said",
    kind: "prompt",
    label: "What Moe hears when the page did not make a block, or has not confirmed it",
    path: CANVAS,
    anchor: "prompt:canvas.PAGE_SAID",
  },
  {
    node: "tool.canvas",
    id: "copy:canvas-skipped",
    kind: "copy",
    label: "Not placed / not changed on the canvas",
    path: RECEIPT,
    anchor: "copy:receipt.CANVAS_SKIPPED",
  },
  {
    node: "turn.research",
    id: "prompt:tool-stopped",
    kind: "prompt",
    label: "What Moe hears when its call did not run because the turn was stopped",
    path: TOOLS,
    anchor: "prompt:tools.STOPPED",
  },
  {
    node: "turn.answer",
    id: "copy:out-of-time",
    kind: "copy",
    label: "The line under an answer kept when the turn ran out of time",
    path: RUN,
    anchor: "copy:run.OUT_OF_TIME_LINE",
  },
  {
    node: "turn.error",
    id: "copy:stopped-receipt",
    kind: "copy",
    label: "A stopped turn's receipt: what landed before the Stop",
    path: RECEIPT,
    anchor: "copy:receipt.STOPPED",
  },
];

export const KEYS: readonly QwKey[] = [
  at("tool.canvas", "config:confirm-wait").num(
    "canvas.confirm_wait_ms",
    "How long a placement or change waits for the analyst's page to confirm it (ms); no word in time leaves it pending",
    0,
    30_000,
    500
  ),
  at("tool.canvas", "prompt:page-said").promptTable(
    "canvas.PAGE_SAID",
    "What Moe hears when the page did not make a block (skipped, with why) or has not confirmed it (pending)",
    {
      entries: {
        skipped: ["why"],
        pending: ["what"],
        gone: [],
        changed: [],
        refused: [],
      },
    }
  ),
  at("tool.canvas", "copy:canvas-skipped").copyTable(
    "receipt.CANVAS_SKIPPED",
    "The strip's line when the page did not make a block Moe placed or changed",
    { entries: { placed: ["kind"], changed: ["kind"] } }
  ),
  at("turn.research", "prompt:tool-stopped").prompt(
    "tools.STOPPED",
    "What Moe hears when its call did not run because the turn was stopped",
    { placeholders: ["name"] }
  ),
  at("turn.answer", "copy:out-of-time").copy(
    "run.OUT_OF_TIME_LINE",
    "The line under an answer kept when the turn ran out of time before its checks"
  ),
  at("turn.error", "copy:stopped-receipt").copyTable(
    "receipt.STOPPED",
    "A stopped turn's receipt: what landed before the Stop (the receipt's own lines), or that nothing did",
    {
      entries: {
        line: ["did"],
        none: [],
        joiner: [],
      },
    }
  ),
];
