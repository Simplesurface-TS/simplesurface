/**
 * Moe draws pictures (generate_image, 22 Oct 2026): the bench's controls on the tool.image node. Every one is a content
 * key, drafted, tested and published like the rest: the switch, the default quality, wide pictures, the price cap,
 * the limits per answer and per day, the image model and the check's model, the skill that says when to draw, the
 * tool's description, what Moe hears back and what the analyst reads.
 *
 * The defaults are apps/api/src/moe-next/image.ts's. Drawing ships switched off: it is published on per environment
 * (staging the day it lands, live once the eval set passes).
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const IMAGE = `${API}/moe-next/image.ts`;
const TOOLS = `${API}/moe-next/tools.ts`;
const NODE = "tool.image";

export const SLOTS: readonly QwSlot[] = [
  {
    node: NODE,
    id: "config:image",
    kind: "config",
    label: "Drawing: the switch, quality, size, price cap and limits",
    path: IMAGE,
    anchor: "setting:image.enabled",
  },
  {
    node: NODE,
    id: "config:image-models",
    kind: "config",
    label: "The image model, and the picture check's model",
    path: IMAGE,
    anchor: "model:image.draw",
  },
  {
    node: NODE,
    id: "prompt:image-spec",
    kind: "prompt",
    label: "The tool's description (the skill follows it)",
    path: IMAGE,
    anchor: "prompt:image.SPEC",
  },
  {
    node: NODE,
    id: "prompt:image-results",
    kind: "prompt",
    label: "What Moe hears after a draw, or a refusal",
    path: IMAGE,
    anchor: "prompt:image.RESULTS",
  },
  {
    node: NODE,
    id: "prompt:picture-check",
    kind: "prompt",
    label: "The picture check: what gets refused, and how to judge it",
    path: IMAGE,
    anchor: "prompt:image.CHECK",
  },
  {
    node: NODE,
    id: "copy:image-lines",
    kind: "copy",
    label: "What the analyst reads: the drawn line and the refusals",
    path: IMAGE,
    anchor: "copy:image.LINES",
  },
  {
    node: NODE,
    id: "copy:failed-line",
    kind: "copy",
    label: "Drawing an image failed",
    path: TOOLS,
    anchor: "copy:tools.FAILED",
    existing: ["copy:tools.FAILED"],
  },
];

const config = at(NODE, "config:image");
const model = (name: string, label: string): QwKey => ({
  key: `model:${name}`,
  kind: "model",
  label,
  value: "model",
  node: NODE,
  slot: "config:image-models",
});

export const KEYS: readonly QwKey[] = [
  { ...config.num("image.enabled", "Drawing pictures: off or on", 0, 1), choices: ["Off", "On"] },
  {
    ...config.num("image.quality", "The quality Moe draws at unless asked", 1, 3),
    choices: ["Low", "Medium", "High"],
  },
  {
    ...config.num("image.allow_wide", "Wide and tall pictures, when asked", 0, 1),
    choices: ["Squares only", "Wide and tall when asked"],
  },
  {
    ...config.num("image.max_price_cents", "The most one picture may cost us", 1, 20),
    unit: "cents",
  },
  {
    ...config.num(
      "image.check",
      "The picture check before every paid picture (OpenAI's own stays on)",
      0,
      1
    ),
    choices: ["Off", "On"],
  },
  config.num("image.per_turn", "Pictures one answer may draw", 1, 5),
  config.num(
    "image.daily_per_user",
    "Pictures one person may draw a day (0: no daily cap)",
    0,
    200
  ),
  model("image.draw", "The image model"),
  model("image.check", "The picture check's model"),
  {
    key: "skill:chat/images/SKILL.md",
    kind: "skill",
    label: "When Moe draws, and when not",
    value: "text",
    node: NODE,
    slot: "skill:images",
  },
  at(NODE, "prompt:image-spec").promptTable("image.SPEC", "generate_image tool descriptions"),
  at(NODE, "prompt:image-results").promptTable(
    "image.RESULTS",
    "What Moe hears: drawn, drawn and placed, refused (with the analyst's line), no description",
    {
      entries: {
        drawn: [],
        drawn_canvas: [],
        refused: ["line"],
        check_refused: ["why", "line"],
        no_prompt: [],
      },
    }
  ),
  at(NODE, "prompt:picture-check").prompt(
    "image.CHECK",
    "The picture check: the list of what gets refused, and how to judge each, in plain words"
  ),
  at(NODE, "copy:image-lines").copyTable(
    "image.LINES",
    "The drawn line, and the refusals Moe passes on in these words",
    {
      entries: {
        drawn: [],
        drawn_canvas: [],
        blocked: [],
        check_refused: [],
        down: [],
        budget: [],
        balance: [],
        per_turn: [],
        daily: [],
        unsaved: [],
      },
    }
  ),
];
