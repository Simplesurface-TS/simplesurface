/**
 * Moe's canvas foundations (C2, 28 Oct 2026): the bench's controls on the tool.canvas node that C2 adds. The skill
 * that says how Moe uses the canvas (its real words are package C5; the repo default is a short placeholder) and how
 * much of the board Moe reads each turn. The tools' words are prompt:canvas.SPEC, what Moe hears back is
 * prompt:canvas.MESSAGES and the blocks per answer is setting:canvas.max_blocks (research.ts).
 *
 * The defaults are apps/api/src/moe-next/canvas.ts's and apps/api/src/routes/moe/canvas-placement.ts's.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const CANVAS = `${API}/moe-next/canvas.ts`;
const PLACER = `${API}/routes/moe/canvas-placement.ts`;
const NODE = "tool.canvas";

export const SLOTS: readonly QwSlot[] = [
  {
    node: NODE,
    id: "skill:canvas",
    kind: "skill",
    label: "How Moe uses the canvas",
    path: CANVAS,
    anchor: "skill:canvas/SKILL.md",
  },
  {
    node: NODE,
    id: "config:canvas-board",
    kind: "config",
    label: "How much of the canvas Moe reads",
    path: PLACER,
    anchor: "setting:canvas.board_blocks",
  },
];

export const KEYS: readonly QwKey[] = [
  {
    key: "skill:canvas/SKILL.md",
    kind: "skill",
    label: "How Moe uses the canvas",
    value: "text",
    node: NODE,
    slot: "skill:canvas",
  },
  at(NODE, "config:canvas-board").num(
    "canvas.board_blocks",
    "Blocks of the canvas Moe reads each turn (the rest are counted, not listed)",
    5,
    200,
    5
  ),
  at(NODE, "config:canvas-board").num(
    "canvas.board_text_chars",
    "How much of each block's words Moe reads (characters; a longer block is cut with …)",
    100,
    2_000,
    50
  ),
];
