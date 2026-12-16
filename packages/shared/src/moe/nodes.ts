/**
 * The Moe node registry: the one vocabulary of named nodes that the Moe bench's map, its run playback, its evals and
 * (later) its config editors share. Six stages, three lanes; every node names the code it stands for.
 *
 * Move 1 (Moe bench blueprint, 19 Oct 2026): the registry is a static table plus two pure mappings over what the
 * harness already writes, so the map can be drawn and lit from real rows without touching the turn handler:
 *   - `nodeOf(row)`    — a recorded step (moe_run_steps: kind + label) → the node that wrote it;
 *   - `nodeOfFrame(f)` — a live SSE frame → the node it shows active or done.
 * The API's coverage test asserts that every literal the taps write is in `nodeOf`, so a label edit fails the build
 * instead of silently un-mapping a tile. Move 2 turns the ids into constants the taps pass themselves.
 *
 * `records: false` nodes write no rows today (pure-code modules, the Excel box, the screens); the map draws them dashed
 * and never lights them. That is the honest state, not a bug in the map. Move 2a's capture lit the filing engine, every
 * file job and the post-turn requests: their rows are written by records outside the turn (bench.ts
 * TraceRecordScope), and a row's node may depend on its record (`StepContext.recordNode`).
 *
 * Move 2a (20 Oct): a fourth lane, "On screen" (the chat's own parts: the offer card, the stopped notice, the filed
 * line, the footer, citation chips, next questions and reply chips), a `type` per node (model, code, tool, skill,
 * output, other), and each node's content slots (code, prompt, skill, copy, config) with where they live.
 */
import type { TraceRecordScope, TraceStepKind } from "./bench.js";
import {
  BUDGET_DEPTHS,
  BUDGET_LIMITS,
  BUDGET_TIERS,
  DESIGN_BLOCKS,
  SLIDE_EXAMPLES,
  slideExampleKey,
  MONEY_KEY_LIST,
  MONEY_KEYS,
  budgetKey,
} from "./content.js";
import { QUICKWIN_SLOTS } from "./quickwins/index.js";

export const MOE_STAGES = [
  { id: 1, name: "The ask" },
  { id: 2, name: "Research" },
  { id: 3, name: "Answer checks" },
  { id: 4, name: "Filing into the simpledoc" },
  { id: 5, name: "Files" },
  { id: 6, name: "Screen and money" },
] as const;
export type MoeStageId = (typeof MOE_STAGES)[number]["id"];

export const MOE_LANES = [
  { id: "skill", name: "Skills" },
  { id: "code", name: "Fixed code" },
  { id: "tool", name: "Tools" },
  { id: "render", name: "On screen" },
] as const;
export type MoeLane = (typeof MOE_LANES)[number]["id"];

/**
 * What a node is, apart from where it sits (its lane). A node that calls a model is `model` whatever its lane (the
 * research loop sits in the code lane), and every node with a `role` is one. `output` is what reaches the analyst;
 * `other` is gates, routers, loops and stores.
 */
export const MOE_NODE_TYPES = [
  { id: "model", name: "Model" },
  { id: "code", name: "Code" },
  { id: "tool", name: "Tool" },
  { id: "skill", name: "Skill" },
  { id: "output", name: "Output" },
  { id: "other", name: "Other" },
] as const;
export type MoeNodeType = (typeof MOE_NODE_TYPES)[number]["id"];

/**
 * A node's content slots (structure, Joshua 20 Oct): the named places its content lives. CONTENT fills a slot (code,
 * a prompt, a skill's text, a copy string, a config pick); the slot itself, its kind and where it lives, is the
 * registry's. Read-only on the bench for now: editing and "what made this?" come later.
 */
export const MOE_SLOT_KINDS = ["code", "prompt", "skill", "copy", "config"] as const;
export type MoeSlotKind = (typeof MOE_SLOT_KINDS)[number];

/**
 * How a slot will change once the bench edits (Joshua, 20 Oct: live content, drafted, tested and evaluated, published
 * live, rolled back; not pull requests): `content` (prompts, skills, copy, model picks, settings, rules) is edited
 * live; `scaffold` is engine code, changed in the repo; `sandboxed` is a ring-fenced code slot, of which none exists
 * yet, so every code slot is scaffold today.
 */
export const MOE_SLOT_FENCES = ["content", "scaffold", "sandboxed"] as const;
export type MoeSlotFence = (typeof MOE_SLOT_FENCES)[number];

export type MoeSlot = {
  /** "<kind>:<name>", unique within its node: what a rendered part's data-moe-slot will name. */
  id: string;
  kind: MoeSlotKind;
  fence: MoeSlotFence;
  /** Plain words. */
  label: string;
  /** The source file, from the repo root. The registry test checks it exists. */
  path: string;
  /** Text the file holds there (a function, a constant, a heading, a string): the test checks it is still in the file. */
  anchor?: string;
  /** 1-based, inclusive. When given with an anchor, the test checks the anchor is still inside the range. */
  lines?: readonly [number, number];
  /**
   * The content-store key that fills this slot (moe/content.ts MOE_CONTENT_KEYS), and for a skill section the heading
   * the editor scrolls to. Only slots with a key are editable on the bench.
   */
  content?: MoeSlotContent;
};

/**
 * Where a slot's content lives in the content store. `key` is the slot's main key; `keys` lists every key it reads when
 * there is more than one (a model pick per tier, a prompt built from several leaf texts). `section` is the heading a
 * skill slot's editor scrolls to: the store key is always the whole file.
 */
export type MoeSlotContent = { key: string; keys?: readonly string[]; section?: string };

/** The model roles of moe-next/models.ts TIERS, plus the fixed image reader. */
export type MoeModelRole =
  | "research"
  | "planner"
  | "update"
  | "voice"
  | "check"
  | "slides"
  | "maker"
  | "slides_review"
  | "slides_plan"
  | "slides_write"
  | "slides_fix"
  | "slides_look"
  | "slides_edit"
  | "image";

export type MoeNode = {
  id: string;
  stage: MoeStageId;
  lane: MoeLane;
  type: MoeNodeType;
  /** Plain words, as the map shows them. */
  label: string;
  /** The code it stands for: paths under apps/ or packages/, with the function or range where it helps. */
  path: string;
  /** One sentence on what it does. */
  what: string;
  /** The model role it runs on, when it calls a model. */
  role?: MoeModelRole;
  /** Skill texts loaded into its prompts (paths). */
  skills?: string[];
  /** Tools it offers the model (tool node ids). */
  tools?: string[];
  /** Where its content lives: every node has at least one slot. */
  slots: readonly MoeSlot[];
  /** Whether a turn writes trace rows for it today. */
  records: boolean;
};

const CHARACTER = "packages/shared/skills/chat/CHARACTER.md";
const CHAT_ROLE = "packages/shared/skills/chat/AGENT.md";
const CHAT_COMMS = "packages/shared/skills/chat/comms/SKILL.md";
const CHAT_FORMAT = "packages/shared/skills/chat/format/SKILL.md";
const CHAT_SUGGESTIONS = "packages/shared/skills/chat/suggestions/SKILL.md";
const CHAT_IMAGES = "packages/shared/skills/chat/images/SKILL.md";
const CANVAS_SKILL = "packages/shared/skills/canvas/SKILL.md";
const WRITING_STANDARD = "packages/shared/skills/report/writing-standard/SKILL.md";
const RESEARCH_TOOLS = [
  "tool.search",
  "tool.read",
  "tool.calculate",
  "tool.canvas",
  "tool.make_file",
  "tool.put_in_report",
  "tool.edit_simpledoc",
  "tool.image",
  "tool.edit_file",
  "tool.edit_simplesheet",
  "tool.rename_file",
];

// Source roots, so the slot table reads as paths a reader can open.
const API = "apps/api/src";
const WEB = "apps/web/components";
const ORCH = `${API}/routes/moe/orchestrator.ts`;
const VOICE = `${API}/moe-next/voice.ts`;
const AGENT = `${API}/moe-next/agent.ts`;
const MODELS = `${API}/moe-next/models.ts`;
const HARNESS = `${API}/routes/moe/harness-turn.ts`;
const FILE_JOBS = `${API}/lib/file-jobs.ts`;
const FILE_OFFER = `${WEB}/moe/files/file-offer.tsx`;
const FILE_WORDS = `${WEB}/moe/files/file-words.ts`;
const FILING_VIEW = `${WEB}/moe/filing/filing-view.tsx`;
const MOE_PROMPT = `${WEB}/workspace/moe-prompt.tsx`;

/** A slot of `kind`, its id "<kind>:<name>" (the id the "what made this?" markers will carry). Plain data: it goes over JSON. */
function slot(
  kind: MoeSlotKind,
  name: string,
  label: string,
  path: string,
  where: {
    anchor?: string;
    lines?: readonly [number, number];
    fence?: MoeSlotFence;
    content?: MoeSlotContent;
  } = {}
): MoeSlot {
  const { fence, ...rest } = where;
  return {
    id: `${kind}:${name}`,
    kind,
    fence: fence ?? (kind === "code" ? "scaffold" : "content"),
    label,
    path,
    ...rest,
  };
}

/** The model role's pick per tier: the config slot every model node has. */
const roleConfig = (role: MoeModelRole): MoeSlot =>
  role === "image"
    ? slot("config", "model.image", "The fixed image reader", `${API}/moe-next/vision.ts`, {
        fence: "scaffold",
      })
    : slot("config", `model.${role}`, `Model for the ${role} role, per tier`, MODELS, {
        anchor: "export const TIERS",
        content: {
          key: `model:${role}.casual`,
          keys: [`model:${role}.casual`, `model:${role}.serious`],
        },
      });

const characterSkill = slot("skill", "character", "CHARACTER.md (whole)", CHARACTER, {
  anchor: "# Moe's character",
});
const voiceSkill = slot("skill", "chat-voice", "Chat voice brief", CHAT_ROLE);
const comms = (moment: string, label: string): MoeSlot =>
  slot("skill", `comms.${moment}`, label, CHAT_COMMS, { anchor: `${moment}:` });
/** A place's paragraphs in the suggestions skill (Home, the workspace), like a comms moment. */
const suggestionsPlace = (place: string, label: string): MoeSlot =>
  slot("skill", `suggestions.${place}`, label, CHAT_SUGGESTIONS, { anchor: `${place}:` });

// --- feat/workflows: the workflow nodes (one block, so merges stay easy) ---
const WF = `${API}/workflows`;
const wfKeys = (label: string, keys: string[], kind: MoeSlotKind = "config"): MoeSlot =>
  slot(kind, keys[0]!.split(":")[1]!, label, `${WF}/keys.ts`, {
    anchor: "export const WORKFLOW_DEFAULTS",
    content: keys.length === 1 ? { key: keys[0]! } : { key: keys[0]!, keys },
  });
function WORKFLOW_NODES(): MoeNode[] {
  const wfNode = (
    id: string,
    stage: MoeStageId,
    type: MoeNodeType,
    label: string,
    file: string,
    what: string,
    slots: MoeSlot[]
  ): MoeNode => ({
    id,
    stage,
    lane: "code",
    type,
    label,
    path: `${WF}/${file}`,
    what,
    slots,
    records: true,
  });
  return [
    wfNode(
      "wf.runner",
      2,
      "code",
      "Workflow runner",
      "runner.ts",
      "Runs a workflow's steps in order, saves after every step and item, holds the spend cap and Stop.",
      [
        slot("code", "run", "runWorkflow", `${WF}/runner.ts`, {
          anchor: "export async function runWorkflow",
        }),
        wfKeys("Workflows on per tier", [
          "setting:wf.casual.enabled",
          "setting:wf.serious.enabled",
        ]),
        wfKeys(
          "Progress, done, stopped and failure lines",
          [
            "copy:wf.PROGRESS",
            "copy:wf.ITEM_DONE",
            "copy:wf.ITEM_WORKING",
            "copy:wf.ITEM_FAILED",
            "copy:wf.ITEM_NOT_STARTED",
            "copy:wf.DONE",
            "copy:wf.STOPPED",
            "copy:wf.CAPPED",
            "copy:wf.SOME_FAILED",
            "copy:wf.RESTARTED",
            "copy:wf.FAILED",
          ],
          "copy"
        ),
        wfKeys("Jobs at once per person, company and server", [
          "setting:wf.jobs.per_person",
          "setting:wf.jobs.per_company",
          "setting:wf.jobs.per_instance",
        ]),
        wfKeys(
          "What Moe is told when a workflow ends",
          [
            "prompt:wf.TOOL_JOB",
            "prompt:wf.TOOL_NO_CARD",
            "prompt:wf.HANDOFF_NEW_DOC",
            "prompt:wf.HANDOFF_GAPS",
            "prompt:wf.TOOL_FAILED",
            "prompt:wf.TOOL_STOPPED",
            "prompt:wf.TOOL_CAPPED",
          ],
          "prompt"
        ),
        wfKeys(
          "Refusal lines",
          ["copy:wf.BUSY", "copy:wf.LIMIT_PERSON", "copy:wf.LIMIT_COMPANY"],
          "copy"
        ),
      ]
    ),
    wfNode(
      "wf.helper",
      2,
      "model",
      "Helper",
      "helper.ts",
      "One model with tools (Moe's own loop), with the brief, skills, output shape and budget its workflow gives it.",
      [
        slot("code", "helper", "runHelper", `${WF}/helper.ts`, {
          anchor: "export async function runHelper",
        }),
        slot("code", "allow-list", "The helper tool allow-list", `${WF}/catalogue/tools.ts`, {
          anchor: "export function helperTools",
        }),
        slot("code", "shapes", "Output shapes", `${WF}/catalogue/shapes.ts`, {
          anchor: "const SHAPES",
        }),
        slot(
          "config",
          "model.helper",
          "Model: the tier role its workflow names (research by default)",
          MODELS,
          {
            anchor: "export const TIERS",
            content: {
              key: "model:research.casual",
              keys: [
                "model:research.casual",
                "model:research.serious",
                "model:planner.casual",
                "model:planner.serious",
              ],
            },
          }
        ),
        wfKeys("A helper's spend cap when its step sets none", ["setting:wf.helper_cents"]),
      ]
    ),
    wfNode(
      "wf.library",
      2,
      "skill",
      "Skill library",
      "library.ts",
      "Research skills as bench content; a helper names its skills, or a model picks them by their when-to-use lines.",
      [
        slot("code", "pick", "pickSkills", `${WF}/library.ts`, {
          anchor: "export async function pickSkills",
        }),
        wfKeys("The picker's prompt", ["prompt:wf.LIBRARY_PICKER"], "prompt"),
        wfKeys("Skills a helper may pick", ["setting:wf.library.at_most"]),
      ]
    ),
    wfNode(
      "wf.fanout",
      2,
      "other",
      "Fan-out",
      "runner.ts",
      "Runs one helper over every item of a list, several at once, each with its own deadline; a failed item never fails the job.",
      [
        slot("code", "fanout", "fanoutStep", `${WF}/runner.ts`, {
          anchor: "async function fanoutStep",
        }),
        wfKeys("At once and deadlines", [
          "setting:wf.fanout.at_once",
          "setting:wf.fanout.item_deadline_s",
          "setting:wf.fanout.deadline_s",
        ]),
      ]
    ),
    wfNode(
      "wf.check",
      3,
      "code",
      "Check",
      "catalogue/checks.ts",
      "Runs a code-verified check over a step's output, item by item: flag marks, gate holds back.",
      [
        slot("code", "registry", "The check targets", `${WF}/catalogue/checks.ts`, {
          anchor: "export function registerCheck",
        }),
        wfKeys("Flag or gate by default", ["setting:wf.check.gate_default"]),
      ]
    ),
    wfNode(
      "wf.merge",
      3,
      "code",
      "Merge",
      "runner.ts",
      "Joins a fan-out's items in order, sums the checks' counts, and lists what failed or did not start.",
      [slot("code", "merge", "mergeStep", `${WF}/runner.ts`, { anchor: "function mergeStep" })]
    ),
    wfNode(
      "wf.handoff",
      4,
      "output",
      "Hand-off",
      "catalogue/handoffs.ts",
      "Sends the result on: back to Moe, into a document, the canvas, or an offer of slides or a file.",
      [
        slot("code", "targets", "The hand-off targets", `${WF}/catalogue/handoffs.ts`, {
          anchor: "export function registerHandoff",
        }),
      ]
    ),
    wfNode(
      "wf.gate",
      6,
      "other",
      "Start card",
      "runner.ts",
      "The job's Start card: what it will do, how long, and a sign-off above the threshold; nothing past it runs before Start.",
      [
        slot("code", "gate", "gateStep", `${WF}/runner.ts`, { anchor: "function gateStep" }),
        wfKeys("Sign-off threshold, items per tier, cap factor, planning cap", [
          "setting:wf.signoff_cents",
          "setting:wf.casual.max_items",
          "setting:wf.serious.max_items",
          "setting:wf.cap_factor_pct",
          "setting:wf.planning_cap_cents",
        ]),
        wfKeys(
          "Start card wording",
          [
            "copy:wf.START_TITLE",
            "copy:wf.START_LINE",
            "copy:wf.SIGNOFF_LINE",
            "copy:wf.START_BUTTON",
          ],
          "copy"
        ),
      ]
    ),
  ];
}

/** The workflow runner's literal row labels (apps/api/src/workflows) → their nodes. */
const WORKFLOW_ROW_NODE: Readonly<Record<string, string>> = {
  "wf.definition": "wf.runner",
  "wf.helper": "wf.helper",
  "wf.fanout": "wf.fanout",
  "wf.item": "wf.fanout",
  "wf.check": "wf.check",
  "wf.merge": "wf.merge",
  "wf.handoff": "wf.handoff",
  "wf.gate": "wf.gate",
  "wf.skills": "wf.library",
};

const NODES: readonly MoeNode[] = [
  // 1 · The ask
  {
    id: "turn.gate",
    stage: 1,
    lane: "code",
    type: "other",
    label: "Gate",
    path: "apps/api/src/routes/moe/orchestrator.ts (the POST handler's gate region)",
    what: "Request shape, access, credits, model governance and tier; the run row and the user's message.",
    slots: [
      slot("code", "gate", "The POST handler's gate", ORCH, { anchor: "refusalReason(" }),
      slot("config", "run-limits", "Run limits", `${API}/routes/moe/refusals.ts`, {
        anchor: "export const RUN_LIMITS",
      }),
    ],
    records: true,
  },
  {
    id: "turn.brief",
    stage: 1,
    lane: "code",
    type: "code",
    label: "Workspace briefing",
    path: "apps/api/src/routes/moe/briefing.ts · apps/api/src/moe-next/briefing.ts",
    what: "What the workspace tells Moe this turn: files, simpledoc parts, open offers, canvas, thread; capped at 1,200 tokens.",
    slots: [
      slot(
        "code",
        "gather-briefing",
        "Gather the workspace facts",
        `${API}/routes/moe/briefing.ts`,
        {
          anchor: "export async function gatherBriefing",
        }
      ),
      slot("code", "format-briefing", "Write the briefing", `${API}/moe-next/briefing.ts`, {
        anchor: "export function formatBriefing",
      }),
      slot("prompt", "open-offers", "The OPEN FILE OFFER block", `${API}/moe-next/briefing.ts`, {
        anchor: "export function openOffersBlock",
      }),
    ],
    records: true,
  },
  {
    id: "turn.history",
    stage: 1,
    lane: "code",
    type: "code",
    label: "Earlier answers and sources",
    path: "apps/api/src/routes/moe/orchestrator.ts loadEarlierSources · harness-turn.ts historyFromMessages",
    what: "The thread so far and the sources earlier turns read, cut to size, so a follow-up refines instead of redoing.",
    slots: [
      slot("code", "earlier-sources", "Earlier sources", ORCH, { anchor: "loadEarlierSources" }),
      slot("code", "history", "The thread as history", HARNESS, {
        anchor: "export function historyFromMessages",
      }),
    ],
    records: false,
  },
  {
    id: "turn.ack",
    stage: 1,
    lane: "code",
    type: "model",
    label: "Opening line",
    path: "apps/api/src/moe-next/voice.ts voiceStart · orchestrator.ts sendAck",
    what: "One sentence within about a second saying what Moe is about to do; code's plain line when the model is late.",
    role: "voice",
    skills: [CHARACTER, CHAT_ROLE, CHAT_COMMS],
    slots: [
      comms("start", "comms: start"),
      voiceSkill,
      slot("prompt", "voice-brief", "The voice brief per moment", VOICE, {
        anchor: "export function voiceBrief",
      }),
      slot("code", "voice-start", "voiceStart", VOICE, {
        anchor: "export async function voiceStart",
      }),
      slot("copy", "plain-ack", "Code's plain opening line", VOICE, {
        anchor: "export const PLAIN_ACK",
      }),
      roleConfig("voice"),
    ],
    records: true,
  },
  {
    id: "turn.plan",
    stage: 1,
    lane: "code",
    type: "model",
    label: "Planner (sizes the ask)",
    path: "apps/api/src/moe-next/plan.ts planTurn",
    what: "One small-model call that picks quick, standard or deep and a few angles; on the serious tier it may ask for fewer rounds, never more.",
    role: "planner",
    slots: [
      slot("code", "plan-turn", "planTurn (prompt and parse)", `${API}/moe-next/plan.ts`, {
        anchor: "export async function planTurn",
      }),
      roleConfig("planner"),
    ],
    records: true,
  },
  {
    id: "skill.character",
    stage: 1,
    lane: "skill",
    type: "skill",
    label: "CHARACTER.md",
    path: CHARACTER,
    what: "Who Moe is. The full text goes into the research prompt; the voice and makers slices into every line the analyst reads and every file.",
    slots: [
      slot("skill", "character.cares", "What you care about, and why", CHARACTER, {
        anchor: "## What you care about, and why",
      }),
      slot("skill", "character.sound", "How you sound", CHARACTER, { anchor: "## How you sound" }),
      slot("skill", "character.uncertainty", "Uncertainty and disagreement", CHARACTER, {
        anchor: "## Uncertainty and disagreement",
      }),
      slot("skill", "character.weak-good", "Weak and good", CHARACTER, {
        anchor: "## Weak and good",
      }),
      slot("skill", "character.hard", "What stays hard", CHARACTER, {
        anchor: "## What stays hard",
      }),
    ],
    records: false,
  },
  {
    id: "skill.role",
    stage: 1,
    lane: "skill",
    type: "skill",
    label: "Role, reach and platform rules",
    path: "apps/api/src/moe-next/agent.ts MOE_ROLE · MOE_REACH · platformRules",
    what: "The brief, what Moe may do (files and filing only when asked), and the evidence and citation rules. Prompt text inside code.",
    slots: [
      slot("prompt", "moe-role", "MOE_ROLE", AGENT, { anchor: "export const MOE_ROLE" }),
      slot("prompt", "moe-reach", "MOE_REACH", AGENT, { anchor: "export const MOE_REACH" }),
      slot("prompt", "platform-rules", "platformRules", AGENT, {
        anchor: "function platformRules",
      }),
    ],
    records: false,
  },
  {
    id: "skill.format",
    stage: 1,
    lane: "skill",
    type: "skill",
    label: "Answer format",
    path: CHAT_FORMAT,
    what: "How an answer is shaped: length, structure, what a citation looks like.",
    slots: [slot("skill", "format", "Answer format", CHAT_FORMAT)],
    records: false,
  },

  // 2 · Research
  {
    id: "turn.images",
    stage: 2,
    lane: "code",
    type: "model",
    label: "Image reader",
    path: "apps/api/src/moe-next/vision.ts",
    what: "Reads attached images into citable passages before the research starts.",
    role: "image",
    slots: [
      slot("code", "read-images", "readImages", `${API}/moe-next/vision.ts`, {
        anchor: "export async function readImages",
      }),
      roleConfig("image"),
    ],
    records: true,
  },
  {
    id: "turn.research",
    stage: 2,
    lane: "code",
    type: "model",
    label: "Research loop",
    path: "apps/api/src/moe-next/run.ts runAgentTurn",
    what: "Moe calls its tools inside the budget, up to six calls a round; every passage it sees gets an evidence id.",
    role: "research",
    skills: [CHARACTER, "apps/api/src/moe-next/agent.ts", CHAT_FORMAT],
    tools: RESEARCH_TOOLS,
    slots: [
      slot("prompt", "system-prompt", "The research system prompt", AGENT, {
        anchor: "export function systemPrompt",
      }),
      characterSkill,
      slot("skill", "format", "Answer format", CHAT_FORMAT),
      slot("code", "run-agent-turn", "runAgentTurn", `${API}/moe-next/run.ts`, {
        anchor: "export async function runAgentTurn",
      }),
      roleConfig("research"),
    ],
    records: true,
  },
  {
    id: "turn.budget",
    stage: 2,
    lane: "code",
    type: "other",
    label: "Budgets per depth and tier",
    path: "apps/api/src/moe-next/models.ts TIERS · run.ts turnBoundaryUsd",
    what: "Rounds, searches, reads and minutes per depth; the $4 report ceiling; the spend boundary that stops a turn.",
    // The loop's budget notes ("This report is at its budget…", "Stopping here: …", "Research budget reached…") are its rows.
    slots: [
      slot("config", "budgets", "Budgets per tier and depth", MODELS, {
        anchor: "export const TIERS",
      }),
      slot("config", "money", "The report ceiling and the turn boundary", MODELS, {
        anchor: "export const REPORT_BUDGET_USD",
      }),
      slot("code", "boundary", "The spend boundary", MODELS, { anchor: "turnBoundaryUsd" }),
      slot("copy", "boundary-note", "The boundary note", `${API}/moe-next/run.ts`, {
        anchor: "export const BOUNDARY_NOTE",
      }),
    ],
    records: true,
  },
  {
    id: "turn.llm",
    stage: 2,
    lane: "code",
    type: "other",
    label: "Provider and fallback",
    path: "apps/api/src/moe-next/llm.ts · models.ts MODELS",
    what: "The one client for every host (Fireworks, Together, OpenAI, OpenRouter, Groq), with fallback order and prompt caching.",
    slots: [
      slot("code", "chat", "chat(): the one model call", `${API}/moe-next/llm.ts`, {
        anchor: "export async function chat",
      }),
      slot("config", "models", "Models and their hosts", MODELS, { anchor: "export const MODELS" }),
    ],
    records: false,
  },
  {
    id: "turn.evidence",
    stage: 2,
    lane: "code",
    type: "other",
    label: "Evidence store",
    path: "apps/api/src/moe-next/evidence.ts",
    what: "S, F and C ids for every passage, file and calculation; what a citation can point at.",
    slots: [
      slot("code", "evidence", "The evidence store", `${API}/moe-next/evidence.ts`, {
        anchor: "export function newEvidence",
      }),
    ],
    records: false,
  },
  {
    id: "turn.answer",
    stage: 2,
    lane: "code",
    type: "model",
    label: "The answer",
    path: "apps/api/src/moe-next/run.ts (last round, tools off; forced write at the boundary)",
    what: "Moe writes the answer with its citations; code keeps the longest draft if the model stalls.",
    role: "research",
    slots: [
      slot("prompt", "system-prompt", "The research system prompt", AGENT, {
        anchor: "export function systemPrompt",
      }),
      slot("skill", "format", "Answer format", CHAT_FORMAT),
      slot("code", "last-round", "The last round (tools off)", `${API}/moe-next/run.ts`, {
        anchor: "export async function runAgentTurn",
      }),
      roleConfig("research"),
    ],
    records: true,
  },
  {
    id: "skill.tooldesc",
    stage: 2,
    lane: "skill",
    type: "skill",
    label: "Tool descriptions",
    path: "apps/api/src/moe-next/tools.ts (specs)",
    what: "What each tool does and takes, as the model reads it.",
    slots: [
      slot(
        "prompt",
        "tool-specs",
        "search, read, calculate, read_help",
        `${API}/moe-next/tools.ts`,
        {
          anchor: "const SPECS",
        }
      ),
      slot("prompt", "make-file-spec", "make_file", `${API}/document-agents/make-file.ts`, {
        anchor: "export function makeFileSpec",
      }),
      slot("prompt", "put-in-report-spec", "put_in_report", `${API}/moe-next/put-in-report.ts`, {
        anchor: "export const PUT_IN_REPORT_SPEC",
      }),
      slot(
        "prompt",
        "canvas-spec",
        "place_on_canvas, change_on_canvas",
        `${API}/moe-next/canvas.ts`,
        {
          anchor: "export const PLACE_ON_CANVAS_SPEC",
        }
      ),
    ],
    records: false,
  },
  {
    id: "tool.search",
    stage: 2,
    lane: "tool",
    type: "tool",
    label: "search",
    path: "apps/api/src/moe-next/tools.ts → apps/api/src/lib/search-providers/exa.ts",
    what: "Exa, six results a call.",
    slots: [
      slot("code", "run-tool", "runTool", `${API}/moe-next/tools.ts`, {
        anchor: "export async function runTool",
      }),
      slot("code", "exa", "The Exa provider", `${API}/lib/search-providers/exa.ts`, {
        anchor: "export function createExaProvider",
      }),
    ],
    records: true,
  },
  {
    id: "tool.read",
    stage: 2,
    lane: "tool",
    type: "tool",
    label: "read",
    path: "apps/api/src/moe-next/tools.ts · readers/ · page-check.ts",
    what: "A web page, or a workspace file by document:// address; the page check drops walls, menus and garbled text.",
    slots: [
      slot("code", "pick-passages", "Passages handed to the model", `${API}/moe-next/tools.ts`, {
        anchor: "export function pickPassages",
      }),
      slot("code", "readers", "The readers", `${API}/moe-next/readers/index.ts`),
      slot("code", "page-check", "The page check", `${API}/moe-next/page-check.ts`, {
        anchor: "export function judgePage",
      }),
    ],
    records: true,
  },
  {
    id: "tool.calculate",
    stage: 2,
    lane: "tool",
    type: "tool",
    label: "calculate",
    path: "apps/api/src/moe-next/calc.ts · calc-check.ts",
    what: "Code's own parser; every result gets a C id.",
    slots: [
      slot("code", "calc", "The parser", `${API}/moe-next/calc.ts`, {
        anchor: "export function evaluate",
      }),
      slot("code", "calc-check", "Unit checks", `${API}/moe-next/calc-check.ts`),
    ],
    records: true,
  },
  // 13 Nov: our own help pages, the same files the web's /help shows; no model, no web.
  {
    id: "tool.read_help",
    stage: 2,
    lane: "tool",
    type: "tool",
    label: "read_help",
    path: "apps/api/src/moe-next/help.ts · packages/shared/help/",
    what: "One of our help pages by name, as the analyst sees it at /help/<name>; listed in its reach line.",
    slots: [
      slot("prompt", "help-lines", "What read_help hands back", `${API}/moe-next/help.ts`, {
        anchor: "export const HELP_LINES",
      }),
      slot("code", "help-pages", "Reading the pages", `${API}/moe-next/help.ts`, {
        anchor: "export function readHelp",
      }),
    ],
    records: true,
  },
  // deep-research (L3): the gather tool, offered to a workflow's helpers only (never Moe's own list).
  {
    id: "tool.gather",
    stage: 2,
    lane: "tool",
    type: "tool",
    label: "gather",
    path: "apps/api/src/deep-research/gather.ts · queries.ts",
    what: "Several searches at once that read every page found; passages picked by highlights, shared words or embeddings.",
    slots: [
      slot("code", "gather", "The gather call", `${API}/deep-research/gather.ts`, {
        anchor: "export async function gather",
      }),
    ],
    // A helper's turn records gather rows once L2's helper recording maps them here.
    records: false,
  },
  {
    id: "tool.canvas",
    stage: 2,
    lane: "tool",
    type: "tool",
    label: "place_on_canvas · change_on_canvas",
    path: "apps/api/src/moe-next/canvas.ts · routes/moe/canvas-placement.ts",
    what: "Text, table or note on the canvas, and edits, moves or removals of blocks there; offered whenever the workspace has a canvas.",
    skills: [CANVAS_SKILL],
    slots: [
      slot("code", "place", "placeOnCanvas", `${API}/moe-next/canvas.ts`, {
        anchor: "export async function placeOnCanvas",
      }),
      slot("code", "placer", "The canvas placer", `${API}/routes/moe/canvas-placement.ts`, {
        anchor: "export function createCanvasPlacer",
      }),
    ],
    records: true,
  },
  {
    id: "tool.image",
    stage: 2,
    lane: "tool",
    type: "tool",
    label: "generate_image",
    path: "apps/api/src/moe-next/image.ts · routes/moe/image-placement.ts",
    what: "Draws a picture into the chat (and onto the canvas when it is open); offered only while drawing is on.",
    skills: [CHAT_IMAGES],
    slots: [
      slot("skill", "images", "When to draw, and when not", CHAT_IMAGES, {
        content: { key: "skill:chat/images/SKILL.md" },
      }),
      slot("code", "generate", "generateImage", `${API}/moe-next/image.ts`, {
        anchor: "export async function generateImage",
      }),
      slot(
        "code",
        "check",
        "The picture check's call and its yes or no",
        `${API}/moe-next/image.ts`,
        {
          anchor: "export async function checkPicture",
        }
      ),
      slot("code", "drawer", "The image drawer", `${API}/routes/moe/image-placement.ts`, {
        anchor: "export function createImageDrawer",
      }),
      slot("code", "prices", "Image prices", `${API}/lib/openai-image.ts`, {
        anchor: "export const IMAGE_MODELS",
      }),
    ],
    records: true,
  },

  {
    id: "tool.edit_file",
    stage: 2,
    lane: "tool",
    type: "tool",
    label: "edit_file",
    path: "apps/api/src/moe-next/edit-file.ts · apps/web/lib/editor-moe-apply.ts",
    what: "Rewrites, adds after or deletes whole paragraphs of a DOCX; the page applies it in the editor and a code line says what changed.",
    slots: [
      slot("code", "tool", "The tool and its checks", `${API}/moe-next/edit-file.ts`, {
        anchor: "export function editFileTool",
      }),
      slot(
        "code",
        "apply",
        "The page applies it in the editor",
        "apps/web/lib/editor-moe-apply.ts",
        {
          anchor: "export async function applyMoeEdit",
        }
      ),
    ],
    records: true,
  },

  {
    id: "tool.edit_simplesheet",
    stage: 2,
    lane: "tool",
    type: "tool",
    label: "edit_simplesheet",
    path: "apps/api/src/sheets/tool.ts · apps/file-box/box/sheet_ops.mjs",
    what: "Reads a simplesheet with its computed values, explains a cell, checks its Ties; changes cells, rows or an input's source through the engine in the file box, saved as a version with Undo.",
    slots: [
      slot("code", "tool", "The tool and its checks", `${API}/sheets/tool.ts`, {
        anchor: "export function simplesheetTool",
      }),
      slot("code", "engine", "The engine applies the change", "apps/file-box/box/sheet_ops.mjs", {
        anchor: "moveRefs",
      }),
    ],
    records: true,
  },

  // 3.5.11 Name the deck: a file renamed now, in the analyst's words; a deck's cover takes the name too.
  {
    id: "tool.rename_file",
    stage: 2,
    lane: "tool",
    type: "tool",
    label: "rename_file",
    path: "apps/api/src/moe-next/rename-file.ts · apps/api/src/lib/documents/rename.ts",
    what: "Renames a file of the workspace at once, with the analyst's exact words; Moe reads back the name as saved.",
    slots: [
      slot("code", "tool", "The tool and its checks", `${API}/moe-next/rename-file.ts`, {
        anchor: "export function renameFileTool",
      }),
      slot(
        "code",
        "rename",
        "The rename, as the files list does it",
        `${API}/lib/documents/rename.ts`,
        {
          anchor: "export async function renameInWorkspace",
        }
      ),
    ],
    records: true,
  },

  // 3 · Answer checks
  {
    id: "turn.cite",
    stage: 3,
    lane: "code",
    type: "code",
    label: "Citation clean and claims",
    path: "apps/api/src/moe-next/cite.ts cleanCitations · extractClaims",
    what: "Unknown ids and leftover tags removed; the answer split into claims with their cited ids and figures.",
    slots: [
      slot("code", "clean-citations", "cleanCitations", `${API}/moe-next/cite.ts`, {
        anchor: "export function cleanCitations",
      }),
      slot("code", "extract-claims", "extractClaims", `${API}/moe-next/cite.ts`, {
        anchor: "export function extractClaims",
      }),
    ],
    records: false,
  },
  {
    id: "turn.check.claims",
    stage: 3,
    lane: "code",
    type: "model",
    label: "Claim check",
    path: "apps/api/src/moe-next/check.ts judge",
    what: "A model from another lab reads each claim against its sources: supported, partial, unsupported; code's missing numbers outrank it. Labels, never blocks.",
    role: "check",
    skills: ["apps/api/src/moe-next/check.ts (judge prompt · QUOTING_NOTE)"],
    slots: [
      slot("prompt", "judge", "The judge prompt", `${API}/moe-next/check.ts`, {
        anchor: "export async function judge",
      }),
      slot("code", "repair", "The one rewrite", `${API}/moe-next/check.ts`, {
        anchor: "export async function repair",
      }),
      roleConfig("check"),
    ],
    records: true,
  },
  {
    id: "skill.checker",
    stage: 3,
    lane: "skill",
    type: "skill",
    label: "Checker prompt",
    path: "apps/api/src/moe-next/check.ts (judge prompt · QUOTING_NOTE)",
    what: "What the checker is told to look for. Prompt text inside code.",
    slots: [
      slot("prompt", "judge", "The judge prompt", `${API}/moe-next/check.ts`, {
        anchor: "export async function judge",
      }),
      slot("prompt", "quoting-note", "QUOTING_NOTE", `${API}/moe-next/check.ts`, {
        anchor: "QUOTING_NOTE",
      }),
    ],
    records: false,
  },
  {
    id: "turn.check.doubts",
    stage: 3,
    lane: "code",
    type: "code",
    label: "Code doubts",
    path: "apps/api/src/moe-next/doubts.ts",
    what: "Entity in source, period matches, derived figure backed, ratio words: logged, never shown, never blocking.",
    slots: [
      slot("code", "claim-doubts", "claimDoubts", `${API}/moe-next/doubts.ts`, {
        anchor: "export function claimDoubts",
      }),
    ],
    records: true,
  },
  {
    id: "turn.sources",
    stage: 3,
    lane: "code",
    type: "other",
    label: "Sources stored",
    path: "apps/api/src/routes/moe/harness-turn.ts mintEvidenceSources · db/moe-sources.ts",
    what: "Sources minted with stable ids across the session and stored with their figure ledgers.",
    slots: [
      slot("code", "mint", "mintEvidenceSources", HARNESS, {
        anchor: "export function mintEvidenceSources",
      }),
      slot("code", "store", "upsertMoeSources", `${API}/db/moe-sources.ts`, {
        anchor: "export async function upsertMoeSources",
      }),
    ],
    records: true,
  },
  {
    id: "turn.persist",
    stage: 3,
    lane: "code",
    type: "other",
    label: "Answer saved",
    path: "apps/api/src/routes/moe/harness-turn.ts answerToSegments · persistence.ts",
    what: "The answer as segments with trust labels, one chip per claim; saved before anything else is said about it.",
    slots: [
      slot("code", "segments", "answerToSegments", HARNESS, {
        anchor: "export function answerToSegments",
      }),
    ],
    records: true,
  },
  {
    id: "turn.voice.round",
    stage: 3,
    lane: "code",
    type: "model",
    label: "Round line",
    path: "apps/api/src/moe-next/voice.ts voiceRound",
    what: "The one line under the strip per research round, in Moe's voice, from that round's calls and pages.",
    role: "voice",
    skills: [CHARACTER, CHAT_ROLE, CHAT_COMMS],
    slots: [
      comms("round", "comms: round"),
      voiceSkill,
      slot("code", "voice-round", "voiceRound", VOICE, {
        anchor: "export async function voiceRound",
      }),
      roleConfig("voice"),
    ],
    records: true,
  },
  {
    id: "turn.voice.sofar",
    stage: 3,
    lane: "code",
    type: "model",
    label: "So-far line",
    path: "apps/api/src/moe-next/voice.ts voiceSofar",
    what: "Every 20 seconds on a long turn: what Moe has so far, citing facts by id; code's line when the model strays.",
    role: "voice",
    skills: [CHARACTER, CHAT_ROLE, CHAT_COMMS],
    slots: [
      comms("sofar", "comms: sofar"),
      voiceSkill,
      slot("code", "voice-sofar", "voiceSofar", VOICE, {
        anchor: "export async function voiceSofar",
      }),
      slot("copy", "plain-sofar", "Code's plain so-far line", VOICE, {
        anchor: "export function plainSofar",
      }),
      roleConfig("voice"),
    ],
    records: true,
  },
  {
    id: "turn.voice.answer",
    stage: 3,
    lane: "code",
    type: "model",
    label: "Answer re-flow",
    path: "apps/api/src/moe-next/voice.ts voiceAnswer",
    what: "Tidies a broken answer (tables, run-ons, walls of text); kept only when citations, figures and length match.",
    role: "voice",
    skills: [CHARACTER, CHAT_ROLE, CHAT_FORMAT],
    slots: [
      slot("skill", "format", "Answer format", CHAT_FORMAT),
      voiceSkill,
      slot("code", "needs-reflow", "needsReflow (when it runs)", VOICE, {
        anchor: "export function needsReflow",
      }),
      slot("code", "voice-answer", "voiceAnswer", VOICE, {
        anchor: "export async function voiceAnswer",
      }),
      roleConfig("voice"),
    ],
    records: true,
  },
  {
    id: "skill.voice",
    stage: 3,
    lane: "skill",
    type: "skill",
    label: "Chat voice kit",
    path: "packages/shared/skills/chat (AGENT.md · comms/SKILL.md · format/SKILL.md)",
    what: "The one brief for everything the analyst reads around an answer: start, round, so-far, outcome.",
    slots: [
      voiceSkill,
      slot("skill", "comms", "comms/SKILL.md (every moment)", CHAT_COMMS),
      slot("skill", "format", "Answer format", CHAT_FORMAT),
    ],
    records: false,
  },

  // 4 · Filing into the simpledoc
  {
    id: "tool.put_in_report",
    stage: 4,
    lane: "tool",
    type: "tool",
    label: "put_in_report",
    path: "apps/api/src/moe-next/put-in-report.ts · routes/moe/put-in-report.ts",
    what: "Files an answer, a contents list or a chart into the simpledoc; only when the analyst asked.",
    slots: [
      slot("prompt", "spec", "The tool description", `${API}/moe-next/put-in-report.ts`, {
        anchor: "export const PUT_IN_REPORT_SPEC",
      }),
      slot("code", "route", "The tool and its results", `${API}/routes/moe/put-in-report.ts`),
      slot("copy", "put-line", "The filed line returned", `${API}/moe-next/put-in-report.ts`, {
        anchor: "export function putLine",
      }),
    ],
    records: true,
  },
  {
    id: "tool.edit_simpledoc",
    stage: 4,
    lane: "tool",
    type: "tool",
    label: "edit_simpledoc",
    path: "apps/api/src/moe-next/edit-simpledoc.ts · routes/moe/edit-simpledoc.ts · packages/simpledoc/src/blocks.ts",
    what: "Changes what the simpledoc holds (replace, insert after, delete, move), all or nothing; only when the analyst asked.",
    slots: [
      slot(
        "code",
        "route",
        "The tool, its look and its write",
        `${API}/routes/moe/edit-simpledoc.ts`
      ),
      slot(
        "code",
        "ops",
        "The four ops, the hash and caret checks, the undo",
        "packages/simpledoc/src/blocks.ts"
      ),
    ],
    records: true,
  },
  {
    id: "filing.planner",
    stage: 4,
    lane: "code",
    type: "model",
    label: "Filing planner",
    path: "apps/api/src/moe-next/update/engine.ts planUpdate · update/prompts.ts",
    what: "Picks the part and the change; the lead line's next questions and one nudge come from the same call.",
    role: "update",
    skills: [CHARACTER],
    slots: [
      slot(
        "prompt",
        "planner-message",
        "The planner's message",
        `${API}/moe-next/update/prompts.ts`,
        {
          anchor: "export function plannerUserMessage",
        }
      ),
      slot(
        "prompt",
        "planner-system",
        "The planner's system prompts",
        `${API}/moe-next/update/prompts.ts`,
        {
          anchor: "export const PLANNER_RULES",
          content: {
            key: "prompt:update.PLANNER_SYSTEM",
            keys: ["prompt:update.PLANNER_SYSTEM", "prompt:update.FILING_PLANNER_SYSTEM"],
          },
        }
      ),
      slot("code", "plan-update", "planUpdate", `${API}/moe-next/update/engine.ts`, {
        anchor: "export async function planUpdate",
      }),
      characterSkill,
      roleConfig("update"),
    ],
    records: true,
  },
  {
    id: "filing.writer",
    stage: 4,
    lane: "code",
    type: "model",
    label: "Writers",
    path: "apps/api/src/moe-next/update/engine.ts · update/prompts.ts writerSystem",
    what: "Up to four writers in parallel put the change into the live simpledoc's parts.",
    role: "update",
    skills: [CHARACTER, WRITING_STANDARD],
    slots: [
      slot("prompt", "writer-system", "writerSystem", `${API}/moe-next/update/prompts.ts`, {
        anchor: "export function writerSystem",
      }),
      slot(
        "prompt",
        "writer-message",
        "The writer's message",
        `${API}/moe-next/update/prompts.ts`,
        {
          anchor: "export function writerUserMessage",
        }
      ),
      slot("skill", "writing-standard", "Writing standard", WRITING_STANDARD),
      roleConfig("update"),
    ],
    records: true,
  },
  {
    id: "skill.writing_standard",
    stage: 4,
    lane: "skill",
    type: "skill",
    label: "Writing standard",
    path: WRITING_STANDARD,
    what: "How a part of a simpledoc is written.",
    slots: [
      slot("skill", "writing-standard", "Writing standard", WRITING_STANDARD, {
        anchor: "# Writing standard",
      }),
      slot("skill", "writing-standard.figures", "Figures", WRITING_STANDARD, {
        anchor: "## Figures",
      }),
      slot("skill", "writing-standard.tables", "Tables", WRITING_STANDARD, { anchor: "## Tables" }),
      slot(
        "skill",
        "report-agent",
        "Writer AGENT.md (simpledoc)",
        "packages/shared/skills/report/AGENT.md"
      ),
    ],
    records: false,
  },
  {
    id: "filing.guards",
    stage: 4,
    lane: "code",
    type: "code",
    label: "Guards",
    path: "apps/api/src/moe-next/update/guards.ts",
    what: "After every writer: figures must be sourceable, units consistent, citations linked, unsupported numbers dropped.",
    slots: [
      slot("code", "guards", "The guards", `${API}/moe-next/update/guards.ts`, {
        anchor: "export function dropUnsupportedNumbers",
      }),
    ],
    records: false,
  },
  {
    id: "filing.figure_check",
    stage: 4,
    lane: "code",
    type: "code",
    label: "Figure check and check notes",
    path: "apps/api/src/moe-next/filing/figure-check.ts · check-notes.ts · leave-out.ts",
    what: "Every figure in a written part looked up in its source's ledger; the source's own figure written in place, else a note or the clause left out.",
    slots: [
      slot("code", "check-figures", "checkFigures", `${API}/moe-next/filing/figure-check.ts`, {
        anchor: "export function checkFigures",
      }),
      slot("copy", "check-notes", "The check notes", `${API}/moe-next/filing/check-notes.ts`, {
        anchor: "export const MOE_ESTIMATE",
      }),
      slot("code", "leave-out", "Leaving a clause out", `${API}/moe-next/filing/leave-out.ts`),
    ],
    records: true,
  },
  {
    id: "filing.apply",
    stage: 4,
    lane: "code",
    type: "code",
    label: "Apply and Undo",
    path: "apps/api/src/moe-next/filing/engine.ts · filing/undo.ts · routes/moe/file-doc-port.ts",
    what: "The change written to the simpledoc; the analyst's own text never replaced; Undo is code only.",
    slots: [
      slot("code", "run-filing", "runFiling", `${API}/moe-next/filing/engine.ts`, {
        anchor: "export async function runFiling",
      }),
      slot("code", "undo", "Undo", `${API}/moe-next/filing/undo.ts`, {
        anchor: "export function undoFilingOnYDoc",
      }),
      slot("code", "doc-port", "The document port", `${API}/routes/moe/file-doc-port.ts`, {
        anchor: "export function inProcessFilingPort",
      }),
    ],
    records: true,
  },

  // 5 · Files
  {
    id: "tool.make_file",
    stage: 5,
    lane: "tool",
    type: "tool",
    label: "make_file",
    path: "apps/api/src/document-agents/make-file.ts",
    what: "Shows one offer under the answer; runs nothing. The analyst starts the file with one click.",
    slots: [
      slot("prompt", "spec", "The tool description", `${API}/document-agents/make-file.ts`, {
        anchor: "export function makeFileSpec",
      }),
      slot("code", "tool", "makeFileTool", `${API}/document-agents/make-file.ts`, {
        anchor: "export function makeFileTool",
      }),
    ],
    records: true,
  },
  {
    id: "job.offer",
    stage: 5,
    lane: "code",
    type: "code",
    label: "Offer and price",
    path: "apps/api/src/routes/moe/files.ts · lib/file-jobs.ts createOffer",
    what: "What the file is, from which simpledoc or answers, with its units; a 40-slide deck needs a signed cap.",
    slots: [
      slot("code", "make-file-offer", "makeFileOffer", `${API}/routes/moe/files.ts`, {
        anchor: "export async function makeFileOffer",
      }),
      slot("code", "create-offer", "createOffer", FILE_JOBS, {
        anchor: "export async function createOffer",
      }),
    ],
    records: true,
  },
  {
    id: "job.runner",
    stage: 5,
    lane: "code",
    type: "code",
    label: "Job runner",
    path: "apps/api/src/lib/file-jobs.ts",
    what: "Starts a job in the background, heartbeats, stops at 1.5× the estimate, charges once when done, never on a stop.",
    slots: [
      slot("code", "start-job", "startJob", FILE_JOBS, {
        anchor: "export async function startJob",
      }),
      slot("code", "run-file-job", "runFileJob", FILE_JOBS, {
        anchor: "export async function runFileJob",
      }),
      slot("code", "stale", "Stale jobs failed", FILE_JOBS, {
        anchor: "export async function failStaleFileJobs",
      }),
      slot("config", "stale-ms", "Heartbeat staleness", FILE_JOBS, { anchor: "const STALE_MS" }),
      slot("code", "material", "The material picked", `${API}/file-maker/material.ts`, {
        anchor: "export function pickAnswers",
      }),
    ],
    records: true,
  },
  {
    id: "job.xlsx",
    stage: 5,
    lane: "code",
    type: "model",
    label: "XLSX maker loop",
    path: "apps/api/src/file-maker/loop.ts · job.ts",
    what: "The model writes one script; the box runs and checks it; up to five rounds, under a cost and time cap.",
    role: "maker",
    skills: [CHARACTER, "apps/api/src/file-maker/skills/xlsx.ts"],
    slots: [
      slot("prompt", "system", "The maker's system prompt", `${API}/file-maker/loop.ts`, {
        anchor: "export function systemPrompt",
      }),
      slot("prompt", "user", "The maker's request", `${API}/file-maker/loop.ts`, {
        anchor: "export function userPrompt",
      }),
      slot("code", "loop", "makeFile", `${API}/file-maker/loop.ts`, {
        anchor: "export async function makeFile",
      }),
      roleConfig("maker"),
    ],
    records: true,
  },
  {
    id: "job.xlsx.box",
    stage: 5,
    lane: "code",
    type: "code",
    label: "Box: run and checks",
    path: "apps/api/src/file-maker/box.ts · apps/file-box",
    what: "A sealed server with no network runs the script and checks every figure against the material.",
    slots: [
      slot("code", "box", "The box client", `${API}/file-maker/box.ts`, {
        anchor: "export function toBoxRun",
      }),
      slot("config", "timeout", "Script time limit", `${API}/file-maker/box.ts`, {
        anchor: "export const SCRIPT_TIMEOUT_SEC",
      }),
    ],
    records: false,
  },
  {
    id: "skill.xlsx",
    stage: 5,
    lane: "skill",
    type: "skill",
    label: "XLSX skill and box rules",
    path: "apps/api/src/file-maker/skills/xlsx.ts · loop.ts BOX_RULES",
    what: "How a workbook is built: inputs marked, formulas live, totals tied. A TypeScript constant, not a SKILL.md.",
    slots: [
      slot("skill", "xlsx", "XLSX_SKILL", `${API}/file-maker/skills/xlsx.ts`, {
        anchor: "export const XLSX_SKILL",
      }),
      slot("prompt", "box-rules", "BOX_RULES", `${API}/file-maker/loop.ts`, {
        anchor: "BOX_RULES",
      }),
    ],
    records: false,
  },
  {
    id: "job.pptx",
    stage: 5,
    lane: "code",
    type: "model",
    label: "Slide maker",
    path: "apps/api/src/slide-maker/make.ts · document-agents/pptx.ts",
    what: "Plan, fill, check, fix, draw, look: one house look, every figure traced; a bad figure is removed, the slide stays.",
    role: "slides",
    skills: [CHARACTER, "packages/shared/skills/design"],
    slots: [
      slot("prompt", "section", "The outline planning prompt", `${API}/slide-maker/prompts.ts`, {
        anchor: "export function outlineMessages",
      }),
      slot("prompt", "fill", "The fill prompt", `${API}/slide-maker/prompts.ts`, {
        anchor: "export function fillMessages",
      }),
      slot("code", "make-slides", "makeSlides", `${API}/slide-maker/make.ts`, {
        anchor: "export async function makeSlides",
      }),
      slot(
        "code",
        "edit-slide",
        "editSlides (change, add, remove in place)",
        `${API}/slide-maker/edit.ts`,
        {
          anchor: "export async function editSlides",
        }
      ),
      slot("skill", "design", "Design kit", "packages/shared/skills/design/AGENT.md"),
      roleConfig("slides"),
      // simpleslides step B: the HTML deck's planner, writer and fixer, and the example slides its pages adapt.
      roleConfig("slides_plan"),
      roleConfig("slides_write"),
      roleConfig("slides_fix"),
      // simpleslides step D: the HTML deck's eyes (it reads the drawn pages; the .pptx design check keeps slides_review).
      roleConfig("slides_look"),
      // The HTML deck's editor (17 Nov): wording only, before the look.
      roleConfig("slides_edit"),
      ...SLIDE_EXAMPLES.map((e) =>
        slot(
          "skill",
          `example-${e}`,
          `Slide example: ${e}`,
          `packages/shared/skills/slides/example-${e}/SKILL.md`
        )
      ),
    ],
    records: true,
  },
  {
    id: "job.pptx.checks",
    stage: 5,
    lane: "code",
    type: "code",
    label: "Slide checks and mend",
    path: "apps/api/src/slide-maker/checks.ts · claims.ts · mend.ts",
    what: "Design checks per slide, facts verified against the material, consistency across the set, a visual look at the rendered pages.",
    slots: [
      slot("code", "check-slide", "checkSlide", `${API}/slide-maker/checks.ts`, {
        anchor: "export function checkSlide",
      }),
      slot("code", "verify-facts", "verifyFacts", `${API}/slide-maker/claims.ts`, {
        anchor: "export function verifyFacts",
      }),
      slot("code", "mend", "mendSlide", `${API}/slide-maker/mend.ts`, {
        anchor: "export function mendSlide",
      }),
      // C6: the design check, a vision model's look at every drawn page; what it finds goes to the job's outcome.
      slot("code", "design-check", "visualReview", `${API}/slide-maker/visual-review.ts`, {
        anchor: "export async function visualReview",
      }),
      roleConfig("slides_review"),
    ],
    records: true,
  },
  {
    id: "skill.design",
    stage: 5,
    lane: "skill",
    type: "skill",
    label: "Design kit",
    path: "packages/shared/skills/design (AGENT.md · reading-standard · theme · block-*)",
    what: "The reading standard in every call; a block's skill only in the slide that chose it; the theme's colours and font on every slide.",
    slots: [
      slot("skill", "design", "Design AGENT.md", "packages/shared/skills/design/AGENT.md"),
      slot(
        "skill",
        "reading-standard",
        "Reading standard",
        "packages/shared/skills/design/reading-standard/SKILL.md",
        { anchor: "# Reading standard" }
      ),
      slot(
        "skill",
        "theme",
        "Slide theme (colours and font)",
        "packages/shared/skills/design/theme/SKILL.md",
        { anchor: "# Slide theme" }
      ),
      slot(
        "skill",
        "block-table",
        "Table block",
        "packages/shared/skills/design/block-table/SKILL.md"
      ),
      ...DESIGN_BLOCKS.filter((b) => b !== "table").map((b) =>
        slot(
          "skill",
          `block-${b}`,
          `Block: ${b}`,
          `packages/shared/skills/design/block-${b}/SKILL.md`
        )
      ),
    ],
    records: false,
  },
  {
    id: "job.docx",
    stage: 5,
    lane: "code",
    type: "output",
    label: "DOCX writer",
    path: "apps/api/src/moe-next/writers/docx.ts · document-agents/docx.ts",
    what: "The simpledoc as a DOCX file, parts in order, check notes stripped, unsourced lines left out.",
    slots: [
      slot("code", "build-docx", "buildDocx", `${API}/moe-next/writers/docx.ts`, {
        anchor: "export async function buildDocx",
      }),
      slot("code", "agent", "The DOCX agent", `${API}/document-agents/docx.ts`, {
        anchor: "export const docxAgent",
      }),
      slot("skill", "word-agent", "DOCX AGENT.md", "packages/shared/skills/word/AGENT.md"),
    ],
    records: true,
  },

  // 6 · Screen and money
  {
    id: "turn.meter",
    stage: 6,
    lane: "code",
    type: "code",
    label: "Metering and settlement",
    path: "apps/api/src/routes/moe/orchestrator.ts recordMetered · harness-turn.ts meteredSteps · lib/credits",
    what: "One metered event per paid step; late steps metered on their own; the done-line price re-sent when it changes.",
    slots: [
      slot("code", "record-metered", "recordMetered", ORCH, { anchor: "recordMetered" }),
      slot("code", "metered-steps", "meteredSteps", HARNESS, {
        anchor: "export function meteredSteps",
      }),
    ],
    records: false,
  },
  {
    id: "turn.done",
    stage: 6,
    lane: "code",
    type: "code",
    label: "Done",
    path: "apps/api/src/routes/moe/orchestrator.ts (completion · run:summary · run:completed)",
    what: "The turn's summary, the price, the saved message id; the record's last row.",
    slots: [slot("code", "completed", "run:completed", ORCH, { anchor: '"run:completed"' })],
    records: true,
  },
  {
    id: "turn.error",
    stage: 6,
    lane: "code",
    type: "output",
    label: "Error path",
    path: "apps/api/src/routes/moe/orchestrator.ts (catch) · routes/moe/refusals.ts",
    what: "What the analyst reads when a turn fails, with internal detail redacted; nothing charged on an abort.",
    slots: [
      slot("copy", "refusals", "Refusal wording", `${API}/routes/moe/refusals.ts`, {
        anchor: "export function refusalReason",
      }),
      slot("code", "start-record", "The turn's catch", ORCH, { anchor: "startTurnRecord" }),
    ],
    records: true,
  },

  // The render lane: the parts of the chat screen, by what the analyst sees. None writes rows: they draw what the
  // turn, the filing and the file jobs wrote. Line ranges are pinned in the components this lane owns; moe-prompt.tsx
  // (owned and edited elsewhere) is pinned by anchor only.
  {
    id: "screen.chat",
    stage: 6,
    lane: "render",
    type: "output",
    label: "Chat shell",
    path: "apps/web/components/workspace/moe-prompt.tsx · moe-panel.tsx",
    what: "The composer, the strip, the answer and the cards under it.",
    slots: [
      slot("code", "moe-prompt", "The chat", MOE_PROMPT, { anchor: "export function MoePrompt" }),
      slot("code", "moe-panel", "The panel", `${WEB}/workspace/moe-panel.tsx`, {
        anchor: "export function MoePanel",
      }),
    ],
    records: false,
  },
  {
    id: "screen.cards",
    stage: 6,
    lane: "render",
    type: "output",
    label: "Job and done cards",
    path: "apps/web/components/moe/files/file-offer.tsx FileJobView · moe-prompt.tsx",
    what: "The job's one running line, and the finished file: its name, the count when it differs from the ask, the charge and Download.",
    slots: [
      slot("code", "job-card", "FileJobView", FILE_OFFER, {
        anchor: "export function FileJobView",
        lines: [297, 613],
      }),
      slot("copy", "file-words", "File words (kind, stopped)", FILE_WORDS, {
        anchor: "const WORDS",
        lines: [21, 45],
      }),
      slot("code", "mount", "Where the chat mounts it", MOE_PROMPT, { anchor: "<FileJobView" }),
    ],
    records: false,
  },
  {
    id: "render.citations",
    stage: 3,
    lane: "render",
    type: "output",
    label: "Citation chips",
    path: "apps/web/components/moe/citation-marker.tsx",
    what: "The [S3] chips in the answer: the source, its passage and the check's verdict on hover.",
    slots: [
      slot("code", "group", "CitationGroup", `${WEB}/moe/citation-marker.tsx`, {
        anchor: "export function CitationGroup",
        lines: [254, 583],
      }),
      slot("code", "marker", "CitationMarker", `${WEB}/moe/citation-marker.tsx`, {
        anchor: "export function CitationMarker",
        lines: [586, 601],
      }),
      slot("copy", "check-words", "The verdict words", `${WEB}/moe/citation-marker.tsx`, {
        anchor: "export const CHECK_WORDS",
      }),
    ],
    records: false,
  },
  {
    id: "render.filing",
    stage: 4,
    lane: "render",
    type: "output",
    label: "Filed line",
    path: "apps/web/components/moe/filing/filing-view.tsx EntryLine",
    what: '"Added … to … · Show · Undo" under the answer, or what could not be taken back.',
    slots: [
      slot("code", "entry-line", "EntryLine", FILING_VIEW, {
        anchor: "function EntryLine",
        lines: [56, 138],
      }),
      slot("code", "added-what", "addedWhat", `${WEB}/moe/filing/turn.ts`, {
        anchor: "export function addedWhat",
      }),
      slot("code", "mount", "Where the chat mounts it", MOE_PROMPT, { anchor: "FilingView" }),
    ],
    records: false,
  },
  {
    id: "render.offer",
    stage: 5,
    lane: "render",
    type: "output",
    label: "Offer card",
    path: "apps/web/components/moe/files/file-offer.tsx FileOfferView · file-words.ts",
    what: "The file offered under an answer: title, units, its questions and the Make button; hidden once a later message is sent.",
    slots: [
      slot("code", "offer-view", "FileOfferView", FILE_OFFER, {
        anchor: "export function FileOfferView",
        lines: [40, 246],
      }),
      slot("copy", "make", "Button and card words", FILE_WORDS, {
        anchor: "const WORDS",
        lines: [23, 48],
      }),
      slot("code", "superseded", "Which offer the chat shows", MOE_PROMPT, {
        anchor: "superseded=",
      }),
    ],
    records: false,
  },
  {
    id: "render.notice",
    stage: 5,
    lane: "render",
    type: "output",
    label: "Stopped notice",
    path: "apps/web/components/moe/files/file-offer.tsx (failed or stopped job) · card-words.ts STOPPED_WORDS",
    what: '"You stopped it. Nothing was charged. Try again · Why" for a stopped job ("You stopped it. 5¢ was charged." when it was); a failed one says what failed.',
    slots: [
      slot("code", "ended", "The failed or stopped job", FILE_OFFER, {
        anchor: 'job.status === "failed" || job.status === "stopped"',
        lines: [779, 793],
      }),
      slot("copy", "stopped", "The stopped line", `${WEB}/moe/files/card-words.ts`, {
        anchor: "export const STOPPED_WORDS",
        lines: [139, 159],
      }),
      slot("copy", "ended-note", "The Why text (endedNote)", FILE_JOBS, { anchor: "endedNote" }),
    ],
    records: false,
  },
  {
    id: "render.working",
    stage: 6,
    lane: "render",
    type: "output",
    label: "Footer line",
    path: "apps/web/components/moe/working/state.ts doneLine",
    what: '"Worked 25s · 10 searches, 4 pages · 1¢ · not charged" under a finished answer.',
    slots: [
      slot("code", "done-line", "doneLine", `${WEB}/moe/working/state.ts`, {
        anchor: "export function doneLine",
        lines: [154, 169],
      }),
      slot("code", "strip", "The working strip", `${WEB}/moe/working/working-strip.tsx`),
    ],
    records: false,
  },
  {
    id: "chat.next_questions",
    stage: 6,
    lane: "render",
    type: "model",
    label: "Next questions",
    path:
      "apps/api/src/moe-next/agent.ts MOE_CHIPS · moe-next/chips.ts · filing-view.tsx NextQuestions · " +
      "voice.ts voiceChips · routes/moe/suggestions.ts",
    what:
      "The next steps under an answer, written by Moe as its last part when it asked nothing: a go-deeper question, " +
      "at most one make step (add to the simpledoc, a deck, a spreadsheet) and a check; the chips under it. The chat voice writes the three suggestion chips on Home and in a workspace's empty document " +
      "panel, from their own skill.",
    role: "voice",
    skills: [CHARACTER, CHAT_ROLE, CHAT_SUGGESTIONS],
    slots: [
      slot("prompt", "chips", "MOE_CHIPS: when Moe offers which chips", AGENT, {
        anchor: "export const MOE_CHIPS",
      }),
      slot("code", "parse", "splitChips", `${API}/moe-next/chips.ts`, {
        anchor: "export function splitChips",
      }),
      // The Home and workspace chips' wording (Joshua, 21 Oct): its own skill, so the chat's request never changes.
      slot(
        "skill",
        "suggestions",
        "suggestions skill (whole): Home and workspace chips",
        CHAT_SUGGESTIONS,
        {
          anchor: "name: suggestions",
        }
      ),
      suggestionsPlace("workspace", "suggestions: workspace chips"),
      suggestionsPlace("home", "suggestions: Home chips"),
      slot("code", "chips", "NextQuestions", FILING_VIEW, {
        anchor: "export function NextQuestions",
        lines: [494, 538],
      }),
      slot("code", "voice-chips", "voiceChips", VOICE, {
        anchor: "export async function voiceChips",
      }),
      slot(
        "code",
        "suggestions",
        "The chips' brief, context and repair",
        `${API}/moe-next/suggestions.ts`,
        {
          anchor: "export function suggestionsBrief",
        }
      ),
      slot(
        "code",
        "suggestions-route",
        "GET and POST /moe/suggestions",
        `${API}/routes/moe/suggestions.ts`,
        {
          anchor: "/moe/suggestions",
        }
      ),
      roleConfig("voice"),
    ],
    // Moe writes the chips with its answer (moe-next/chips.ts): they are on the turn's answer row, no record of their own.
    records: false,
  },
  {
    id: "chat.replies",
    stage: 6,
    lane: "render",
    type: "model",
    label: "Reply chips",
    path: "apps/api/src/moe-next/agent.ts MOE_CHIPS · moe-next/chips.ts · filing-view.tsx ReplyChips",
    what:
      "When Moe's answer ends by asking the analyst something: two or three replies Moe wrote with it, sent with one " +
      "click. Never with the next questions.",
    role: "research",
    skills: [CHARACTER],
    slots: [
      slot("prompt", "chips", "MOE_CHIPS: when Moe offers which chips", AGENT, {
        anchor: "export const MOE_CHIPS",
      }),
      slot("code", "parse", "splitChips", `${API}/moe-next/chips.ts`, {
        anchor: "export function splitChips",
      }),
      slot("code", "save", "saveAnswerChips", `${API}/routes/moe/file-store.ts`, {
        anchor: "export async function saveAnswerChips",
      }),
      slot("code", "chips", "ReplyChips", FILING_VIEW, {
        anchor: "export function ReplyChips",
        lines: [539, 575],
      }),
      roleConfig("research"),
    ],
    // Moe writes the chips with its answer (moe-next/chips.ts): they are on the turn's answer row, no record of their own.
    records: false,
  },
  // --- feat/workflows: the workflow runtime (apps/api/src/workflows): the runner, its six blocks and the skill library.
  // A workflow's own steps (workflow content) map to these by block.
  ...WORKFLOW_NODES(),
];

const CHARACTER_KEY = "skill:chat/CHARACTER.md";
const COMMS_KEY = "skill:chat/comms/SKILL.md";
const SUGGESTIONS_KEY = "skill:chat/suggestions/SKILL.md";
const WRITING_KEY = "skill:report/writing-standard/SKILL.md";
const SLIDES = (role: string, more: string[]): MoeSlotContent => ({
  key: `prompt:slides.${role}`,
  keys: [`prompt:slides.${role}`, ...more.map((k) => `prompt:slides.${k}`)],
});

/**
 * Each content slot's store key, by slot id, or by "<node id>/<slot id>" where one slot id means different things in
 * different nodes. Model picks carry theirs in roleConfig; skill sections point at the whole file.
 */
const SLOT_CONTENT: Record<string, MoeSlotContent> = {
  "prompt:open-offers": { key: "prompt:briefing.OPEN_OFFERS" },
  "skill:chat-voice": { key: "skill:chat/AGENT.md" },
  "copy:plain-ack": { key: "copy:voice.PLAIN_ACK" },
  "skill:character": { key: CHARACTER_KEY },
  "skill:character.cares": { key: CHARACTER_KEY, section: "## What you care about, and why" },
  "skill:character.sound": { key: CHARACTER_KEY, section: "## How you sound" },
  "skill:character.uncertainty": { key: CHARACTER_KEY, section: "## Uncertainty and disagreement" },
  "skill:character.weak-good": { key: CHARACTER_KEY, section: "## Weak and good" },
  "skill:character.hard": { key: CHARACTER_KEY, section: "## What stays hard" },
  "skill:comms": { key: COMMS_KEY },
  "skill:comms.start": { key: COMMS_KEY, section: "start:" },
  "skill:comms.round": { key: COMMS_KEY, section: "round:" },
  "skill:comms.sofar": { key: COMMS_KEY, section: "sofar:" },
  "skill:comms.check": { key: COMMS_KEY, section: "check:" },
  "skill:suggestions": { key: SUGGESTIONS_KEY },
  "skill:suggestions.workspace": { key: SUGGESTIONS_KEY, section: "workspace:" },
  "skill:suggestions.home": { key: SUGGESTIONS_KEY, section: "home:" },
  "skill:format": { key: "skill:chat/format/SKILL.md" },
  "prompt:moe-role": { key: "prompt:agent.MOE_ROLE" },
  "prompt:moe-reach": { key: "prompt:agent.MOE_REACH" },
  "prompt:chips": { key: "prompt:agent.CHIPS" },
  "prompt:platform-rules": { key: "prompt:agent.PLATFORM_RULES" },

  "prompt:tool-specs": { key: "prompt:tools.SPECS" },
  "prompt:make-file-spec": { key: "prompt:make-file.SPEC" },
  "prompt:put-in-report-spec": { key: "prompt:put-in-report.SPEC" },
  "prompt:canvas-spec": { key: "prompt:canvas.SPEC" },
  "prompt:help-lines": { key: "prompt:help.LINES" },
  "tool.put_in_report/prompt:spec": { key: "prompt:put-in-report.SPEC" },
  "tool.make_file/prompt:spec": { key: "prompt:make-file.SPEC" },
  "prompt:judge": { key: "prompt:check.JUDGE_SYSTEM" },
  "prompt:quoting-note": { key: "prompt:check.QUOTING_NOTE" },
  "prompt:writer-system": {
    key: "prompt:update.WRITER_SYSTEM",
    keys: ["prompt:update.WRITER_SYSTEM", "prompt:update.TASK"],
  },
  "skill:writing-standard": { key: WRITING_KEY },
  "skill:writing-standard.figures": { key: WRITING_KEY, section: "## Figures" },
  "skill:writing-standard.tables": { key: WRITING_KEY, section: "## Tables" },

  "config:stale-ms": { key: "setting:jobs.stale_ms" },
  // Budgets are content (Joshua, 21 Oct): every research limit per tier × depth, and the money numbers.
  "turn.budget/config:budgets": {
    key: budgetKey("casual", "quick", "rounds"),
    keys: BUDGET_TIERS.flatMap((t) =>
      BUDGET_DEPTHS.flatMap((d) => BUDGET_LIMITS.map((l) => budgetKey(t, d, l)))
    ),
  },
  "turn.budget/config:money": { key: MONEY_KEYS.reportCeilingCents, keys: MONEY_KEY_LIST },
  "job.xlsx/prompt:system": { key: "prompt:file-maker.ROLE" },
  "skill:xlsx": { key: "skill:file-maker/xlsx" },
  "prompt:box-rules": { key: "prompt:file-maker.BOX_RULES" },
  "prompt:section": SLIDES("SECTION_ROLE", ["SKELETONS", "FACTS_KEY", "SLIDE_RULES", "SCOPE_RULE"]),
  "prompt:fill": SLIDES("FILL_ROLE", ["FACTS_KEY", "FACTS_RULE", "SOWHAT_RULE"]),

  "skill:reading-standard": { key: "skill:design/reading-standard/SKILL.md" },
  "skill:theme": { key: "skill:design/theme/SKILL.md" },
  ...Object.fromEntries(
    DESIGN_BLOCKS.map((b) => [`skill:block-${b}`, { key: `skill:design/block-${b}/SKILL.md` }])
  ),
  ...Object.fromEntries(
    SLIDE_EXAMPLES.map((e) => [`skill:example-${e}`, { key: slideExampleKey(e) }])
  ),
};

/**
 * Content slots moved to scaffolding in v1, with the reason: Joshua's scaffolding list (safety, the models
 * catalogue), a marker a regex parses, or a logic function that composes keyed leaf texts (ring-fenced later).
 */
export const SCAFFOLD_SLOTS: Readonly<Record<string, string>> = {
  "config:run-limits": "Safety: run limits",
  "config:timeout": "Safety: the box timeout",
  "config:models":
    "The models catalogue: host ids, prices and labs feed billing; the picks stay content",
  "config:model.image": "The fixed image reader",
  "copy:check-notes": "FLAG_RE parses it",
  "prompt:turn-facts": "Logic function; ring-fenced later",
  "prompt:planner-message": "Logic function; ring-fenced later",
  "prompt:writer-message": "Logic function; ring-fenced later",
  "prompt:user": "Logic function; ring-fenced later",
  "copy:put-line": "Logic function; ring-fenced later",
  "copy:refusals": "Logic function; ring-fenced later",
  "copy:plain-sofar": "Logic function; ring-fenced later",
  "copy:ended-note": "Logic function; ring-fenced later",
  "prompt:voice-brief": "Composition: joins chat/AGENT.md and the comms moment, both keyed",
  "prompt:system-prompt":
    "Composition: joins MOE_ROLE, MOE_REACH, the briefing and PLATFORM_RULES, all keyed",
  "copy:boundary-note": "The bench's nodeOf matches its text (turn.budget)",
  "skill:report-agent": "No prompt reads its body: an edit would change nothing",
  "skill:word-agent": "No prompt reads its body: an edit would change nothing",
  "skill:design": "No prompt reads AGENT.md's body: an edit would change nothing",
};

/** Content slots with no key in v1: web copy, editable from v1.1 (needs a client fetch and the tables in shared). */
export const DEFERRED_SLOTS: Readonly<Record<string, string>> = {
  "copy:file-words": "Web copy: v1.1",
  "copy:make": "Web copy: v1.1",
  "copy:stopped": "Web copy: v1.1",
  "copy:check-words": "Web copy: v1.1",
};

function withContent(nodeId: string, s: MoeSlot): MoeSlot {
  if (s.fence !== "content") return s;
  if (SCAFFOLD_SLOTS[s.id]) return { ...s, fence: "scaffold" };
  const c = s.content ?? SLOT_CONTENT[`${nodeId}/${s.id}`] ?? SLOT_CONTENT[s.id];
  return c ? { ...s, content: c } : s;
}

// --- content/quickwins: the slots the editability quick wins add (./quickwins), each with the keys that name it ---
function quickwinSlots(nodeId: string): MoeSlot[] {
  return QUICKWIN_SLOTS.filter((s) => s.node === nodeId && s.keys.length).map((s) =>
    slot(s.kind, s.id.slice(s.id.indexOf(":") + 1), s.label, s.path, {
      anchor: s.anchor,
      content: s.keys.length === 1 ? { key: s.keys[0]! } : { key: s.keys[0]!, keys: [...s.keys] },
    })
  );
}

export const MOE_NODES: readonly MoeNode[] = NODES.map((n) => ({
  ...n,
  slots: [...n.slots.map((s) => withContent(n.id, s)), ...quickwinSlots(n.id)],
}));

export type MoeEdge = { from: string; to: string; kind: "flow" | "loop" };

/** Flow between nodes, as the map draws it: `loop` edges go back up the pipeline. */
export const MOE_EDGES: readonly MoeEdge[] = [
  { from: "screen.chat", to: "turn.gate", kind: "flow" },
  { from: "turn.gate", to: "turn.brief", kind: "flow" },
  { from: "turn.gate", to: "turn.plan", kind: "flow" },
  { from: "turn.gate", to: "turn.history", kind: "flow" },
  { from: "turn.brief", to: "turn.ack", kind: "flow" },
  { from: "turn.brief", to: "turn.research", kind: "flow" },
  { from: "turn.history", to: "turn.research", kind: "flow" },
  { from: "turn.plan", to: "turn.budget", kind: "flow" },
  { from: "turn.budget", to: "turn.research", kind: "flow" },
  { from: "skill.character", to: "turn.research", kind: "flow" },
  { from: "skill.role", to: "turn.research", kind: "flow" },
  { from: "skill.format", to: "turn.research", kind: "flow" },
  { from: "skill.tooldesc", to: "turn.research", kind: "flow" },
  { from: "turn.llm", to: "turn.research", kind: "flow" },
  { from: "turn.images", to: "turn.research", kind: "flow" },
  { from: "turn.research", to: "tool.search", kind: "flow" },
  { from: "turn.research", to: "tool.read", kind: "flow" },
  { from: "turn.research", to: "tool.calculate", kind: "flow" },
  { from: "turn.research", to: "tool.canvas", kind: "flow" },
  { from: "turn.research", to: "tool.image", kind: "flow" },
  { from: "turn.research", to: "tool.make_file", kind: "flow" },
  { from: "turn.research", to: "tool.put_in_report", kind: "flow" },
  { from: "turn.research", to: "tool.edit_file", kind: "flow" },
  { from: "turn.research", to: "tool.edit_simplesheet", kind: "flow" },
  { from: "turn.research", to: "tool.rename_file", kind: "flow" },
  { from: "turn.research", to: "tool.edit_simpledoc", kind: "flow" },
  { from: "tool.search", to: "turn.evidence", kind: "flow" },
  { from: "tool.read", to: "turn.evidence", kind: "flow" },
  { from: "tool.calculate", to: "turn.evidence", kind: "flow" },
  { from: "tool.gather", to: "turn.evidence", kind: "flow" },
  { from: "turn.evidence", to: "turn.research", kind: "loop" },
  { from: "turn.research", to: "turn.answer", kind: "flow" },
  { from: "turn.research", to: "turn.voice.round", kind: "flow" },
  { from: "turn.research", to: "turn.voice.sofar", kind: "flow" },
  { from: "turn.answer", to: "turn.cite", kind: "flow" },
  { from: "turn.evidence", to: "turn.cite", kind: "flow" },
  { from: "turn.cite", to: "turn.check.claims", kind: "flow" },
  { from: "skill.checker", to: "turn.check.claims", kind: "flow" },
  { from: "turn.check.claims", to: "turn.check.doubts", kind: "flow" },
  { from: "turn.check.doubts", to: "turn.sources", kind: "flow" },
  { from: "turn.sources", to: "turn.persist", kind: "flow" },
  { from: "skill.voice", to: "turn.voice.round", kind: "flow" },
  { from: "skill.voice", to: "turn.voice.sofar", kind: "flow" },
  { from: "skill.voice", to: "turn.voice.answer", kind: "flow" },
  { from: "turn.persist", to: "turn.voice.answer", kind: "flow" },
  { from: "tool.put_in_report", to: "filing.planner", kind: "flow" },
  { from: "filing.planner", to: "filing.writer", kind: "flow" },
  { from: "skill.writing_standard", to: "filing.writer", kind: "flow" },
  { from: "skill.character", to: "filing.writer", kind: "flow" },
  { from: "filing.writer", to: "filing.guards", kind: "flow" },
  { from: "filing.guards", to: "filing.figure_check", kind: "flow" },
  { from: "filing.figure_check", to: "filing.apply", kind: "flow" },
  { from: "tool.make_file", to: "job.offer", kind: "flow" },
  { from: "job.offer", to: "job.runner", kind: "flow" },
  { from: "job.runner", to: "job.xlsx", kind: "flow" },
  { from: "job.runner", to: "job.pptx", kind: "flow" },
  { from: "job.runner", to: "job.docx", kind: "flow" },
  { from: "skill.xlsx", to: "job.xlsx", kind: "flow" },
  { from: "job.xlsx", to: "job.xlsx.box", kind: "flow" },
  { from: "job.xlsx.box", to: "job.xlsx", kind: "loop" },
  { from: "skill.design", to: "job.pptx", kind: "flow" },
  { from: "job.pptx", to: "job.pptx.checks", kind: "flow" },
  { from: "job.pptx.checks", to: "job.pptx", kind: "loop" },
  { from: "turn.persist", to: "turn.meter", kind: "flow" },
  { from: "job.runner", to: "turn.meter", kind: "flow" },
  { from: "turn.meter", to: "turn.done", kind: "flow" },
  { from: "turn.gate", to: "turn.error", kind: "flow" },
  { from: "turn.done", to: "screen.cards", kind: "flow" },
  { from: "job.runner", to: "screen.cards", kind: "flow" },
  // The render lane: what each screen part draws from.
  { from: "turn.cite", to: "render.citations", kind: "flow" },
  { from: "filing.apply", to: "render.filing", kind: "flow" },
  { from: "job.offer", to: "render.offer", kind: "flow" },
  { from: "job.runner", to: "render.notice", kind: "flow" },
  { from: "turn.done", to: "render.working", kind: "flow" },
  { from: "turn.persist", to: "chat.next_questions", kind: "flow" },
  { from: "skill.voice", to: "chat.next_questions", kind: "flow" },
  { from: "turn.persist", to: "chat.replies", kind: "flow" },
  { from: "skill.role", to: "chat.replies", kind: "flow" },
  // feat/workflows: the runner and its blocks.
  { from: "wf.runner", to: "wf.helper", kind: "flow" },
  { from: "wf.runner", to: "wf.fanout", kind: "flow" },
  { from: "wf.library", to: "wf.helper", kind: "flow" },
  { from: "wf.fanout", to: "wf.helper", kind: "flow" },
  { from: "wf.fanout", to: "wf.check", kind: "flow" },
  { from: "wf.check", to: "wf.merge", kind: "flow" },
  { from: "wf.merge", to: "wf.handoff", kind: "flow" },
  { from: "wf.gate", to: "wf.fanout", kind: "flow" },
];

const NODE_IDS = new Set(MOE_NODES.map((n) => n.id));

export function isMoeNodeId(id: string): boolean {
  return NODE_IDS.has(id);
}

export function moeNode(id: string): MoeNode | undefined {
  return MOE_NODES.find((n) => n.id === id);
}

/** What `nodeOf` needs to know about a recorded step besides its own kind and label. */
export type StepContext = {
  /** The row it nests under (round → activity, put_in_report → figure check / doubt). */
  parent?: { kind: TraceStepKind; label: string } | null;
  /** A record outside the turn: the node its header and `done` rows belong to (RECORD_SCOPE_NODE, or its work's). */
  recordNode?: string | null;
};

// --- content/quickwins: activity lines are mapped by a stable id, not by their words (the words are content) ---

/**
 * The stable id of each activity line whose words are a content-store key, to the node that writes it. The research
 * loop and its tools set `Activity.line`; the turn record keeps it in the row's input (`input.line`) and the live frame
 * carries it (`line`), so an edited line still lights its node. Rows recorded before the ids existed have none and are
 * mapped by their words, as before.
 */
export const ACTIVITY_LINE_NODE: Readonly<Record<string, string>> = {
  // run.ts: the files and images attached to the turn.
  "file.reading": "turn.research",
  "file.unread": "tool.read",
  "image.reading": "turn.images",
  "image.unread": "turn.images",
  // run.ts: the loop's own notes.
  "answer.kept": "turn.answer",
  "budget.research": "turn.budget",
  "budget.report": "turn.budget",
  // H3: the spend boundary line (copy:run.BOUNDARY_NOTE), by its id now that its words are content.
  "budget.boundary": "turn.budget",
  // H3: a call to a tool the turn did not offer (copy:tools.NOT_OFFERED), refused on the ledger.
  "tool.refused": "turn.research",
  // tools.ts: a workspace file read, the canvas, the file offer, the filing steps put_in_report returns.
  "file.read": "tool.read",
  "canvas.placed": "tool.canvas",
  "canvas.changed": "tool.canvas",
  "file.offered": "tool.make_file",
  "report.step": "tool.put_in_report",
  // G3: tools.ts, a search Exa refused, or one our account with Exa can't run (copy:tools.SEARCH_LINES).
  "search.refused": "tool.search",
  "search.unavailable": "tool.search",
  // deep-research/gather.ts: a gather's line.
  "gather.read": "tool.gather",
  // tools.ts FAILED: a tool that threw, by the tool.
  "failed.search": "tool.search",
  "failed.read": "tool.read",
  "failed.calculate": "tool.calculate",
  "failed.place_on_canvas": "tool.canvas",
  "failed.change_on_canvas": "tool.canvas",
  "failed.make_file": "tool.make_file",
  "failed.put_in_report": "tool.put_in_report",
  "failed.edit_simpledoc": "tool.edit_simpledoc",
  "failed.generate_image": "tool.image",
  "failed.edit_file": "tool.edit_file",
  "failed.edit_simplesheet": "tool.edit_simplesheet",
  "failed.rename_file": "tool.rename_file",
  "failed.read_help": "tool.read_help",
  "failed.step": "turn.research",
  // moe-next/image.ts: a drawn picture.
  "image.drawn": "tool.image",
  // R1: run.ts, a host was slow and the call went to the next one.
  "host.slow": "turn.research",
  // H4: run.ts, a block the page did not make (copy:receipt.CANVAS_SKIPPED); an answer kept out of time
  // (copy:run.OUT_OF_TIME_LINE); orchestrator.ts, a stopped turn's receipt (copy:receipt.STOPPED).
  "canvas.skipped": "tool.canvas",
  "answer.out_of_time": "turn.answer",
  "receipt.stopped": "turn.error",
};

/** The line id a recorded row carries in its input (`input.line`), or null. */
export function lineOf(input: unknown): string | null {
  const v =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as { line?: unknown }).line
      : undefined;
  return typeof v === "string" ? v : null;
}

/**
 * The node that wrote a recorded step, from the kind and label the taps write today (the API's coverage test keeps
 * this complete). `null` for a label no node claims: the map shows such rows under "unmapped" rather than guessing.
 * A row whose line id is known (`line`, or `input.line` on a served row) maps by the id, whatever its words say.
 */
export function nodeOf(
  row: { kind: TraceStepKind; label: string; line?: string | null; input?: unknown },
  ctx: StepContext = {}
): string | null {
  const line = row.line ?? lineOf(row.input);
  if (line && ACTIVITY_LINE_NODE[line]) return ACTIVITY_LINE_NODE[line]!;
  const { kind } = row;
  const label = row.label.trim();
  // The answer check and its correction round went on 12 Nov: their rows in records before then are unmapped.
  const research = "turn.research";
  switch (kind) {
    case "gate":
      return "turn.gate";
    case "brief":
      return "turn.brief";
    case "ack":
      return "turn.ack";
    case "plan":
      return "turn.plan";
    case "search":
      return "tool.search";
    case "read":
      return "tool.read";
    case "calc":
      return "tool.calculate";
    case "write":
      return label === "answer" ? "turn.answer" : null;
    case "report":
      if (label === "put_in_report") return "tool.put_in_report";
      if (label === "filed this answer") return "filing.apply";
      if (label === "filing.start") return "filing.planner";
      if (label === "filing.result") return "filing.apply";
      // The parts the filing touched, before and after (bench-docs.ts FILING_PARTS_LABEL).
      if (label === "filing.parts") return "filing.apply";
      return null;
    case "file":
      if (label === "make_file") return "tool.make_file";
      if (label.startsWith("offer.")) return "job.offer";
      // The slide maker's plan as checked and its result against the ask (document-agents/pptx.ts recordPlan).
      if (label === "slides.plan" || label === "slides.planned" || label === "slides.result")
        return "job.pptx";
      if (label.startsWith("job.")) return "job.runner";
      return null;
    case "source":
      return "turn.sources";
    case "error":
      return "turn.error";
    case "done":
      return ctx.recordNode ?? "turn.done";
    case "spend":
      if (label === "search cost") return "tool.search";
      if (label === "read cost") return "tool.read";
      if (label === "draw cost") return "tool.image";
      return null;
    case "model":
      switch (label) {
        case "research":
          return research;
        case "write":
          return "turn.answer";
        case "image":
          return "turn.images";
        // The picture check before a picture is drawn (moe-next/image.ts checkPicture).
        case "image.check":
          return "tool.image";
        case "plan":
          return "turn.plan";
        case "check":
        case "fix":
          return "turn.check.claims";
        case "voice.start":
          return "turn.ack";
        case "voice.round":
          return "turn.voice.round";
        case "voice.sofar":
          return "turn.voice.sofar";
        case "voice.answer":
          return "turn.voice.answer";
        // Calls written by records outside the turn (call-capture.ts recordCalls / callLabel).
        case "voice.suggest":
          return "chat.next_questions";
        case "voice.replies":
          return "chat.replies";
        case "voice.outcome":
        case "job":
          return "job.runner";
        case "filing":
        case "filing.plan":
          return "filing.planner";
        case "filing.write":
          return "filing.writer";
        case "maker":
          return "job.xlsx";
        case "docx":
          return "job.docx";
        default:
          // The slide maker's calls, by the step they are for: "slides plan", "slides fill", "slides fix round 2".
          if (label === "slides" || label.startsWith("slides "))
            return /^slides (check|fix|repair|render|review|edit fix)/.test(label)
              ? "job.pptx.checks"
              : "job.pptx";
          return null;
      }
    case "check":
      if (label === "figure check") return "filing.figure_check";
      if (label === "doubt")
        return ctx.parent?.kind === "report" ? "filing.figure_check" : "turn.check.doubts";
      if (/^Check(ing|ed) /.test(label)) return "turn.check.claims";
      return null;
    case "note":
      return nodeOfNote(label, research, ctx);
    default:
      return null;
  }
}

/**
 * A `note` row's node. The turn record stores every activity kind but search, read, calc and check as a `note` whose
 * label is the analyst-facing line (orchestrator.ts traceActivity), so the lines are mapped by the prefixes they are
 * built with in moe-next/tools.ts, run.ts and routes/moe/put-in-report.ts; the API's coverage test pins each prefix to
 * its source. A line is matched whole where it is fixed text and by its start where a name or number follows.
 */
function nodeOfNote(label: string, research: string, ctx: StepContext): string | null {
  // feat/workflows: the workflow runner's rows.
  const wf = WORKFLOW_ROW_NODE[label];
  if (wf) return wf;
  // A record's header row (bench.ts TRACE_RECORD_HEADER_LABEL) belongs to the node of its record.
  if (label === "record") return ctx.recordNode ?? null;
  // One tool call of the research loop, with its exact arguments and result (trace.ts recordToolCall), and the turn
  // ledger's entry for it (trace.ts recordLedgerEntry, H1).
  const tool = /^(?:tool|ledger) (\w+)$/.exec(label);
  if (tool) return TOOL_NODE[tool[1]!] ?? null;
  if (label === "next questions") return "chat.next_questions";
  if (label === "replies") return "chat.replies";
  if (/^round \d+/.test(label)) return research;
  if (label === "so far") return "turn.voice.sofar";
  if (label === "Working on it") return "turn.ack";
  if (label === "persisted") return "turn.persist";
  if (label === "trace truncated") return "turn.done";
  // The tools' own lines (tools.ts): the canvas, the file offer, and the filing steps put_in_report returns.
  // The canvas receipt (C6), and the per-block lines rows recorded before it still carry.
  if (/^(Placed|Changed) on the canvas: /.test(label)) return "tool.canvas";
  if (/^Placed a /.test(label)) return "tool.canvas";
  if (/^(Changed|Moved) a .+ on the canvas|^Removed a .+ from the canvas/.test(label))
    return "tool.canvas";
  if (/^Offered a file/.test(label)) return "tool.make_file";
  if (/^Drew an image/.test(label)) return "tool.image";
  if (
    /^(This answer goes into the (?:simpledoc|document|report)|Charted a table in the (?:simpledoc|document|report)|Put it into the (?:simpledoc|document|report)|Put an answer into the (?:simpledoc|document|report))/.test(
      label
    )
  )
    return "tool.put_in_report";
  // Reading what was attached (run.ts) and files read through the read tool (tools.ts).
  if (/^Reading (the attached image|\d+ attached images)/.test(label)) return "turn.images";
  if (/^Couldn't read image \d+/.test(label)) return "turn.images";
  if (/^Reading (the attached file|\d+ attached files)/.test(label)) return "turn.research";
  if (/^Couldn't read /.test(label)) return "tool.read";
  if (/^Read /.test(label)) return "tool.read";
  // The loop's budget notes (run.ts BOUNDARY_NOTE, REPORT_BUDGET_NOTE and its forced-write note).
  if (
    /^(Stopping here: this (?:answer reached its spend limit|turn reached its spend boundary)|This (?:chat|report) is at its budget|Research budget reached)/.test(
      label
    )
  )
    return "turn.budget";
  // tools.ts SEARCH_DOWN_LINE: Exa did not answer (code-owned; not a prompt seed).
  if (/^Web search is down right now/.test(label)) return "tool.search";
  if (/^Kept the full answer written with the last step/.test(label)) return "turn.answer";
  // A tool that threw (tools.ts FAILED): "A search failed", "Placing on the canvas failed", ...
  const failed = /^(.+) failed$/.exec(label);
  return failed ? (FAILED_NODE[failed[1]!] ?? null) : null;
}

/** A research tool by its name in tools.ts → its node (the `tool <name>` rows). */
const TOOL_NODE: Record<string, string> = {
  search: "tool.search",
  read: "tool.read",
  calculate: "tool.calculate",
  place_on_canvas: "tool.canvas",
  change_on_canvas: "tool.canvas",
  make_file: "tool.make_file",
  put_in_report: "tool.put_in_report",
  edit_simpledoc: "tool.edit_simpledoc",
  generate_image: "tool.image",
  edit_file: "tool.edit_file",
  edit_simplesheet: "tool.edit_simplesheet",
  rename_file: "tool.rename_file",
  read_help: "tool.read_help",
};

/**
 * The node a record outside the turn belongs to, by its scope: its header and its `done` row map here. A post-turn
 * request's is the node of its own work (next questions or replies), so it is null here and read from its rows.
 */
export const RECORD_SCOPE_NODE: Record<Exclude<TraceRecordScope, "turn">, string | null> = {
  offer: "job.offer",
  job: "job.runner",
  "job.event": "job.runner",
  filing: "filing.apply",
  post: null,
};

/** tools.ts FAILED: the chat's words for each tool that threw, to the tool's node ("A step" is a tool the table lacks). */
const FAILED_NODE: Record<string, string> = {
  "A search": "tool.search",
  "A page read": "tool.read",
  "A calculation": "tool.calculate",
  "Placing on the canvas": "tool.canvas",
  "Changing the canvas": "tool.canvas",
  "The file offer": "tool.make_file",
  "Putting it into the simpledoc": "tool.put_in_report",
  "Putting it into the document": "tool.put_in_report",
  "Putting it into the report": "tool.put_in_report",
  "Changing the simpledoc": "tool.edit_simpledoc",
  "Drawing an image": "tool.image",
  "Changing the file": "tool.edit_file",
  "Changing the simplesheet": "tool.edit_simplesheet",
  "Renaming the file": "tool.rename_file",
  "Reading a help page": "tool.read_help",
  "A step": "turn.research",
};

/** A live SSE frame, reduced to what the mapping reads. */
export type FrameShape = {
  /** The SSE event name: run:started, run:ack, activity, activity:phrased, tool_call:completed, text, citations:labeled, run:summary, run:completed, run:errored. */
  event: string;
  /** activity: the step kind the strip shows (round, search, read, calc, check, image, file, canvas, note). */
  kind?: string | null;
  /** activity: r<n>, a<n>, so<n>. */
  stepId?: string | null;
  /** activity: the analyst-facing line. */
  label?: string | null;
  /** tool_call:completed: the tool's name. */
  name?: string | null;
  /** activity: the line's stable id (ACTIVITY_LINE_NODE), when its words are content. */
  line?: string | null;
};

/** What a frame says about a node: it is running now, or it has just finished. */
export type FrameMark = { node: string; state: "active" | "done" };

/**
 * The node a live frame lights, so the canvas can show the step that is running before its row lands (rows land
 * when a step ends). Nodes with no frame of their own (the briefing, the planner, verdicts, doubts, the figure check)
 * go straight from dark to done when their row arrives. `null` for a frame that lights nothing.
 */
export function nodeOfFrame(f: FrameShape): FrameMark | null {
  const label = (f.label ?? "").trim();
  switch (f.event) {
    case "run:started":
      return { node: "turn.gate", state: "active" };
    case "run:ack":
      return { node: "turn.ack", state: "done" };
    case "activity": {
      if (f.stepId?.startsWith("so")) return { node: "turn.voice.sofar", state: "done" };
      // content/quickwins: a line with a stable id lights its node by the id, whatever its words.
      if (f.line && ACTIVITY_LINE_NODE[f.line])
        return { node: ACTIVITY_LINE_NODE[f.line]!, state: "done" };
      switch (f.kind) {
        case "round":
          return { node: "turn.research", state: "active" };
        case "search":
          return { node: "tool.search", state: "done" };
        case "read":
          return { node: "tool.read", state: "done" };
        case "calc":
          return { node: "tool.calculate", state: "done" };
        case "image":
          return { node: "turn.images", state: "done" };
        case "canvas":
          return { node: "tool.canvas", state: "done" };
        case "check":
          return {
            node: "turn.check.claims",
            state: /^Checking/.test(label) ? "active" : "done",
          };
        case "file":
          return /^Offered a file/.test(label)
            ? { node: "tool.make_file", state: "done" }
            : { node: "tool.put_in_report", state: "done" };
        case "note":
          if (label === "Working on it") return { node: "turn.ack", state: "active" };
          return null;
        default:
          return null;
      }
    }
    case "activity:phrased":
      return { node: "turn.voice.round", state: "done" };
    case "tool_call:completed":
      switch (f.name) {
        case "put_in_report":
          return { node: "tool.put_in_report", state: "done" };
        case "edit_simpledoc":
          return { node: "tool.edit_simpledoc", state: "done" };
        case "make_file":
          return { node: "tool.make_file", state: "done" };
        case "generate_image":
          return { node: "tool.image", state: "done" };
        case "edit_file":
          return { node: "tool.edit_file", state: "done" };
        case "edit_simplesheet":
          return { node: "tool.edit_simplesheet", state: "done" };
        case "rename_file":
          return { node: "tool.rename_file", state: "done" };
        case "web_search":
          return { node: "turn.sources", state: "done" };
        case "cite":
          return { node: "turn.answer", state: "done" };
        default:
          return null;
      }
    case "text":
      return { node: "turn.answer", state: "done" };
    case "citations:labeled":
      return { node: "turn.check.claims", state: "done" };
    case "run:summary":
      return { node: "turn.meter", state: "done" };
    case "run:completed":
      return { node: "turn.done", state: "done" };
    case "run:errored":
      return { node: "turn.error", state: "done" };
    default:
      return null;
  }
}
