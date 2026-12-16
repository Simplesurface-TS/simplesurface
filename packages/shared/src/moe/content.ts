/**
 * The Moe content store: one contract shared by the API (store, loader, `/admin/moe/bench/content/*`) and the web
 * bench (Edit → Publish).
 *
 * - A key is `<kind>:<source>`, named by its source, never by its node: keys are many-to-one with registry slots.
 * - CONTENT is the leaf text a function joins (a prompt, a skill file, a copy string), a model pick or a setting. The
 *   joining function, the JSON shapes a parser reads and every marker a regex matches stay code (scaffold).
 * - Today's constants stay in the repo as the defaults. An empty store returns them byte for byte.
 *
 * Metadata only here: the defaults themselves live in the API, where each site registers its constant.
 */

import { z } from "zod";
import type { EvalArmDocument } from "./bench-docs.js";
// --- content/quickwins: the editability quick wins' keys live in ./quickwins (one folder, so merges stay easy) ---
import { QUICKWIN_HOME, QUICKWIN_KEYS } from "./quickwins/index.js";
// B3: where each key shows up, for the Bench's key list.
import { keyPlace, type ContentGroup } from "./key-place.js";
// --- feat/workflows: the workflow runtime's keys, and the kinds the bench creates at runtime (./workflow.ts) ---
import { WORKFLOW_KEYS, dynamicKeyMeta } from "./workflow.js";
// Founder alerts (23 Nov): one on/off switch per kind of email the founder gets (./founder-alerts.ts).
import { FOUNDER_ALERT_KEYS } from "./founder-alerts.js";
// --- G2: the simpleslides catalogue's dynamic keys (`slides:piece/<id>`, …, `slides:kit`) ---
import { slidesKeyMeta } from "./slides-bench.js";

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/**
 * `workflow` and `library` (feat/workflows) are DYNAMIC: their keys are not listed below; the bench creates them by name
 * (a draft for `workflow:<id>` or `library:<name>`), and their metadata comes from workflow.ts dynamicKeyMeta.
 */
export const CONTENT_KINDS = [
  "skill",
  "prompt",
  "copy",
  "model",
  "setting",
  "rule",
  "workflow",
  "library",
  // G2 (18 Nov): the simpleslides catalogue, created on the bench by name (./slides-bench.ts).
  "slides",
] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

export const ContentKeySchema = z
  .string()
  .regex(/^(skill|prompt|copy|model|setting|rule|workflow|library|slides):[A-Za-z0-9_./-]+$/);
export type ContentKey = string;

/** The shape of a key's value: what the editor shows and what the contract checks. */
export const CONTENT_VALUE_TYPES = ["text", "list", "table", "model", "number", "json"] as const;
export type ContentValueType = (typeof CONTENT_VALUE_TYPES)[number];

export type ContentKeyMeta = {
  key: string;
  kind: ContentKind;
  /** Plain words. */
  label: string;
  value: ContentValueType;
  /** Prompts: the override's length cap. Default max(2 × the default's length, 2000), capped at 32 KB. */
  maxChars?: number;
  /** Prompts: a token cap, counted as chars ÷ 4. */
  maxTokens?: number;
  /** Prompts: the `{{name}}` variables the text must fill: none missing, none unknown. */
  placeholders?: string[];
  /** Text the value must still contain (a phrase code or the analyst relies on). */
  anchors?: string[];
  /** Settings: inclusive range and step. */
  min?: number;
  max?: number;
  step?: number;
  /** Settings: how the editor shows the number (a money key is stored in whole US cents). */
  unit?: "cents" | "percent" | "minutes";
  /**
   * Settings: a name for each value from `min` up, so the editor offers a pick (Off / On, Low / Medium / High) instead
   * of a number. The value stored is still the number.
   */
  choices?: readonly string[];
  /** Not used by any registry slot (the settings, except jobs.stale_ms which job.runner's slot names). */
  unslotted?: boolean;
  /** The Bench's key-list group: where the key shows up for the analyst (key-place.ts). Set on every key. */
  group?: ContentGroup;
  /** One plain sentence: where the key shows up ("Shows up in every deck."). Set on every key. */
  where?: string;
  /** Shown on the Bench but never edited there: saving a draft of it and publishing it are refused. */
  readOnly?: boolean;
};

const skill = (path: string, label: string): ContentKeyMeta => ({
  key: `skill:${path}`,
  kind: "skill",
  label,
  value: "text",
});
const prompt = (
  name: string,
  label: string,
  more: Partial<Omit<ContentKeyMeta, "key" | "kind" | "label">> = {}
): ContentKeyMeta => ({ key: `prompt:${name}`, kind: "prompt", label, value: "text", ...more });
const model = (role: string, tier: string): ContentKeyMeta => ({
  key: `model:${role}.${tier}`,
  kind: "model",
  label: `Model for the ${role} role, ${tier} tier`,
  value: "model",
});
const setting = (
  name: string,
  label: string,
  min: number,
  max: number,
  step: number
): ContentKeyMeta => ({
  key: `setting:${name}`,
  kind: "setting",
  label,
  value: "number",
  min,
  max,
  step,
  unslotted: true,
});

/**
 * Moe's budgets (Joshua, 21 Oct: budgets are content, not scaffold). One setting per number:
 *
 * - research limits per tier × depth × limit (`setting:budget.<tier>.<depth>.<limit>`), the table models.ts TIERS
 *   holds as defaults;
 * - the report ceiling (models.ts REPORT_BUDGET_USD), in whole cents;
 * - the turn boundary's inputs: each tier's planned cost per report (cents), the turns a report takes, and the boundary
 *   as a percentage of one turn's share. The boundary itself is derived (turnBoundaryUsdOf), because today's serious
 *   boundary ($4 / 12 × 2 = $0.6667) is no whole number of cents: keying the inputs keeps it exact.
 *
 * Ranges (hard: an out-of-range value blocks publish), wide enough for today's defaults and a real change:
 * - rounds 1–48: 2× the largest default (serious deep, 24);
 * - searches 1–81 and reads 1–63: 3× the largest default (27 and 21). The floor is 1, not 0: clampBudget floors every
 *   limit at 1, so a stored 0 would act as 0 on one path and 1 on the planner's;
 * - minutes 1–30;
 * - money in cents 50–2000 ($0.50–$20); turns per report 1–40; the boundary 100–1000% of a turn's share.
 * Cross-key (contract.ts): quick ≤ standard ≤ deep for every limit, and each tier's turn boundary ≤ the report ceiling.
 */
export const BUDGET_TIERS = ["casual", "serious"] as const;
export type BudgetTier = (typeof BUDGET_TIERS)[number];
export const BUDGET_DEPTHS = ["quick", "standard", "deep", "review"] as const;
export type BudgetDepth = (typeof BUDGET_DEPTHS)[number];
/** The depths a question is sized to, shallow to deep: a deeper one is never smaller on any limit. */
export const BUDGET_ORDERED_DEPTHS = ["quick", "standard", "deep"] as const;
export const BUDGET_LIMITS = ["rounds", "searches", "reads", "minutes"] as const;
export type BudgetLimit = (typeof BUDGET_LIMITS)[number];
export const BUDGET_LIMIT_RANGE: Readonly<Record<BudgetLimit, readonly [number, number]>> = {
  rounds: [1, 48],
  searches: [1, 81],
  reads: [1, 63],
  minutes: [1, 30],
};
export const budgetKey = (tier: BudgetTier, depth: BudgetDepth, limit: BudgetLimit): string =>
  `setting:budget.${tier}.${depth}.${limit}`;
const BUDGET_KEY_RE =
  /^setting:budget\.(casual|serious)\.(quick|standard|deep|review|correction)\.(rounds|searches|reads|minutes)$/;
/** A research-limit key's parts, or null for any other key. */
export function budgetKeyParts(
  key: string
): { tier: BudgetTier; depth: BudgetDepth; limit: BudgetLimit } | null {
  const m = BUDGET_KEY_RE.exec(key);
  return m
    ? { tier: m[1] as BudgetTier, depth: m[2] as BudgetDepth, limit: m[3] as BudgetLimit }
    : null;
}
export const MONEY_RANGE_CENTS = [50, 2_000] as const;
export const MONEY_KEYS = {
  reportCeilingCents: "setting:budget.report_ceiling_cents",
  allowanceCents: (t: BudgetTier) => `setting:budget.${t}.report_allowance_cents`,
  turnsPerReport: (t: BudgetTier) => `setting:budget.${t}.turns_per_report`,
  boundaryPct: "setting:budget.turn_boundary_pct",
} as const;
/** Every money key, in the editor's order. */
export const MONEY_KEY_LIST: readonly string[] = [
  MONEY_KEYS.reportCeilingCents,
  ...BUDGET_TIERS.map(MONEY_KEYS.allowanceCents),
  ...BUDGET_TIERS.map(MONEY_KEYS.turnsPerReport),
  MONEY_KEYS.boundaryPct,
];
/** One turn's share of a report (US$): the tier's planned cost per report over the turns a report takes. */
export const turnAllowanceUsdOf = (allowanceCents: number, turnsPerReport: number): number =>
  allowanceCents / 100 / turnsPerReport;
/** The spend past which a turn starts no new research round (US$): its share times the boundary percentage. */
export const turnBoundaryUsdOf = (
  allowanceCents: number,
  turnsPerReport: number,
  boundaryPct: number
): number => turnAllowanceUsdOf(allowanceCents, turnsPerReport) * (boundaryPct / 100);

const budgetSettings = (): ContentKeyMeta[] => [
  ...BUDGET_TIERS.flatMap((t) =>
    BUDGET_DEPTHS.flatMap((d) =>
      BUDGET_LIMITS.map(
        (l): ContentKeyMeta => ({
          key: budgetKey(t, d, l),
          kind: "setting",
          label: `Research ${l} at most, ${d} depth, ${t} tier`,
          value: "number",
          min: BUDGET_LIMIT_RANGE[l][0],
          max: BUDGET_LIMIT_RANGE[l][1],
          step: 1,
          ...(l === "minutes" ? { unit: "minutes" as const } : {}),
        })
      )
    )
  ),
  {
    ...setting(
      "budget.report_ceiling_cents",
      "Simpledoc ceiling: what one simpledoc may cost us",
      MONEY_RANGE_CENTS[0],
      MONEY_RANGE_CENTS[1],
      1
    ),
    unit: "cents",
    unslotted: false,
  },
  ...BUDGET_TIERS.map(
    (t): ContentKeyMeta => ({
      ...setting(
        `budget.${t}.report_allowance_cents`,
        `What a ${t} simpledoc is planned to cost us (sizes each turn's share)`,
        MONEY_RANGE_CENTS[0],
        MONEY_RANGE_CENTS[1],
        1
      ),
      unit: "cents",
      unslotted: false,
    })
  ),
  ...BUDGET_TIERS.map(
    (t): ContentKeyMeta => ({
      ...setting(`budget.${t}.turns_per_report`, `Turns a ${t} simpledoc takes`, 1, 40, 1),
      unslotted: false,
    })
  ),
  {
    ...setting(
      "budget.turn_boundary_pct",
      "Turn boundary: no new round past this share of a turn's allowance",
      100,
      1_000,
      1
    ),
    unit: "percent",
    unslotted: false,
  },
];

/** The design kit's block skills (packages/shared/skills/design/block-<name>). */
export const DESIGN_BLOCKS = [
  "bar-ranked",
  "column",
  "donut",
  "flow",
  "kpi-tiles",
  "line",
  "matrix-2x2",
  "points",
  "profile",
  "scatter",
  "stacked",
  "table",
  "timeline",
  "two-sided",
  "waterfall",
] as const;

/**
 * simpleslides step B (16 Nov): the example slides a page is written from (packages/shared/skills/slides/example-<name>),
 * one Bench skill each. The planner reads each one's name and "when"; a page's call reads the full example its plan row
 * names. The two cover examples guide only the cover's sentence (the cover itself is code's).
 */
export const SLIDE_EXAMPLES = [
  "bluf",
  "bridge",
  "cards-accent",
  "chart-reading-note",
  "chart-side-claims",
  "closer",
  "cover-meta",
  "cover-picture",
  "cover-split",
  "dark-turn",
  "decision-gates",
  "framework-2x2",
  "hero-exhibit",
  "hero-exhibit-panel",
  "hero-exhibit-rail",
  "hero-number",
  "key-figures-panel",
  "kpi-band",
  "ledger",
  "numbered-findings",
  "options-recommended",
  "process-rail",
  "quote-objection",
  "risk-register",
  "scorecard-chips",
  "section-divider",
  "sources-method",
  "statement",
  "text-picture",
  "two-column",
] as const;
/** An example's store key. */
export const slideExampleKey = (name: string): string => `skill:slides/example-${name}/SKILL.md`;

/** The model roles a pick exists for (moe-next/models.ts TIERS), and the tiers. */
export const CONTENT_MODEL_ROLES = [
  "research",
  "planner",
  "update",
  "voice",
  "check",
  "slides",
  "maker",
  // C6 (3 Nov): the design check's eyes (slide-maker/visual-review.ts); a pick must read images (the contract).
  "slides_review",
  // simpleslides step B (16 Nov): the HTML deck's planner, writer and fixer (the .pptx path keeps `slides`).
  "slides_plan",
  "slides_write",
  "slides_fix",
  // simpleslides step D (16 Nov): the HTML deck's eyes (simpleslides/look.ts); a pick must read images (the contract).
  "slides_look",
  // The HTML deck's editor (17 Nov, simpleslides/edit.ts): wording only, checked by code slide by slide.
  "slides_edit",
] as const;
export const CONTENT_MODEL_TIERS = ["casual", "serious"] as const;

/**
 * Eval sets edited on the bench (22 Oct, the CEO): each holds a bench eval set as JSON (`BenchSetSchema`), checked on
 * save; the API's TypeScript set is the seed. No prompt reads them, so they sit in no registry slot.
 */
export const EVAL_SET_KEYS: readonly ContentKeyMeta[] = [
  {
    key: "rule:evalset.golden-conversations",
    kind: "rule",
    label: "Eval set: golden conversations",
    value: "json",
    unslotted: true,
  },
  // Phase 0 (5 Nov): the cut-offs that turn a deck's code measures into rubric rows 3, 7 and 8 (a bench rule, like the
  // sets above: no prompt reads it, and the deck score rows read it at grade time).
  {
    key: "rule:decks.SCORE_THRESHOLDS",
    kind: "rule",
    label: "Deck score: row 3, 7 and 8 cut-offs",
    value: "json",
    unslotted: true,
  },
  // Phase 1 S5: which blocks fit which kind of point; read by code only (a note on the job and the deck measures).
  {
    key: "rule:slides.MESSAGE_BLOCKS",
    kind: "rule",
    label: "Deck: blocks that fit each kind of point",
    value: "json",
    unslotted: true,
  },
  // Phase 0 slice D (5 Nov): the deck titles judge's prompt (evals/bench/judge.ts); only the bench's grader reads it.
  {
    key: "prompt:bench.DECK_TITLES_JUDGE",
    kind: "prompt",
    label: "Bench: deck titles judge (rubric rows 1 and 2)",
    value: "text",
    unslotted: true,
  },
  // Phase 1 S7 (7 Nov): the outline titles judge's prompt (evals/bench/judge.ts); only the bench's grader reads it.
  {
    key: "prompt:bench.OUTLINE_TITLES_JUDGE",
    kind: "prompt",
    label: "Bench: outline titles judge (rubric rows 1 and 2, at the card)",
    value: "text",
    unslotted: true,
  },
  // F2 (18 Nov): the shared number reader's tables, read by code only (packages/shared/src/figures/styles.ts, units.ts;
  // the API hands their getters to the reader in moe-content/numbers.ts).
  {
    key: "rule:numbers.STYLES",
    kind: "rule",
    label:
      "Numbers: how each language writes them (group and decimal marks, cue words, scale words)",
    value: "json",
    unslotted: true,
  },
  {
    key: "rule:units",
    kind: "rule",
    label: "Units: every unit a figure is written with, its spellings and kind",
    value: "json",
    unslotted: true,
  },
  {
    key: "rule:evalset.decks-design",
    kind: "rule",
    label: "Eval set: decks design",
    value: "json",
    unslotted: true,
  },
  // Phase 0 slice E (5 Nov): the deck look judge's prompt (evals/bench/look-judge.ts); only the bench's grader reads it.
  {
    key: "prompt:bench.DECK_LOOK_JUDGE",
    kind: "prompt",
    label: "Bench: deck look judge (rubric rows 4 to 7)",
    value: "text",
    unslotted: true,
  },
];

/**
 * simpleslides step B (16 Nov) added the 21 slide examples (skills) and 6 model picks (slides_plan, slides_write,
 * slides_fix per tier).
 *
 * The key list: 118 keys (24 skills, 26 prompts, 1 copy, 16 models, 51 settings: 5, plus the 46 budgets added
 * 21 Oct). Metadata only. The 23rd skill (21 Oct) is the suggestion chips' wording on Home and the workspace.
 * Not keys (coordinator, 21 Oct): the report, word and design AGENT.md files (no prompt reads their bodies, so an edit
 * would change nothing). run.ts BOUNDARY_NOTE is a key since H3 (copy:run.BOUNDARY_NOTE, line id budget.boundary).
 */
const LISTED_KEYS: readonly ContentKeyMeta[] = [
  // Skills (23): the whole file is the value; sections are views.
  skill("chat/CHARACTER.md", "Moe's character"),
  skill("chat/AGENT.md", "Chat voice brief"),
  skill("chat/comms/SKILL.md", "Chat moments (comms)"),
  skill("chat/format/SKILL.md", "Chat answer format"),
  skill("chat/suggestions/SKILL.md", "Suggestion chips (Home and workspace)"),
  skill("report/writing-standard/SKILL.md", "Simpledoc writing standard"),
  skill("design/reading-standard/SKILL.md", "Design reading standard"),
  // The slide theme (22 Oct): colours and font, read by code as written (slide-maker/theme.ts); no model reads it.
  skill("design/theme/SKILL.md", "Slide theme: colours and font"),
  ...DESIGN_BLOCKS.map((b) => skill(`design/block-${b}/SKILL.md`, `Design block: ${b}`)),
  // simpleslides step B: the example slides (21).
  ...SLIDE_EXAMPLES.map((e) =>
    skill(`slides/example-${e}/SKILL.md`, `Slide example: ${e.replace(/-/g, " ")}`)
  ),
  skill("file-maker/xlsx", "XLSX workbook skill"),

  // Prompts (27)
  prompt("agent.MOE_ROLE", "Moe's role (research loop)"),
  // H3: a template; code fills the three lists (moe-next/situation.ts), and none may be dropped.
  prompt("agent.MOE_REACH", "What Moe can do", { placeholders: ["tools", "absent", "cannot"] }),
  prompt("agent.CHIPS", "Chips under the answer (Reply with, Next steps)"),
  prompt("agent.PLATFORM_RULES", "Platform rules", { placeholders: ["today", "format"] }),
  // content/quickwins: the button's name is the placeholder {{button}} (copy:files.BUTTON_NAME), so no anchor.
  prompt("briefing.OPEN_OFFERS", "Open file offer note", {
    placeholders: ["lines", "button"],
  }),
  prompt("tools.SPECS", "Research tool descriptions", { value: "table" }),
  prompt("make-file.SPEC", "make_file tool descriptions", { value: "table" }),
  prompt("put-in-report.SPEC", "Filing tool descriptions", { value: "table" }),
  prompt("canvas.SPEC", "Canvas tool descriptions", { value: "table" }),
  // 13 Nov: what read_help hands back besides the page (apps/api moe-next/help.ts).
  prompt("help.LINES", "read_help: the page's heading line and its refusals", {
    value: "table",
    // 23 Nov: docs, the page's address to link (/docs/<slug>, or /help/<slug> for a page the public docs leave out),
    // takes the place of the line's "/help/{{slug}}".
    placeholders: ["title", "docs", "page", "pages"],
  }),
  prompt("check.JUDGE_SYSTEM", "Figure judge system prompt", { placeholders: ["note"] }),
  prompt("check.QUOTING_NOTE", "Figure judge quoting note"),
  prompt("update.PLANNER_SYSTEM", "Update planner (simpledoc)"),
  prompt("update.FILING_PLANNER_SYSTEM", "Filing planner"),
  prompt("update.WRITER_SYSTEM", "Section writer (simpledoc)", {
    placeholders: ["task", "standard"],
  }),
  prompt("update.TASK", "Writer tasks", { value: "table" }),
  prompt("file-maker.ROLE", "File maker role"),
  prompt("file-maker.BOX_RULES", "File maker box rules"),
  prompt("slides.SECTION_ROLE", "Slides: outline planning role"),
  prompt("slides.FILL_ROLE", "Slides: fill role"),
  // The layout menu follows the layouts in code (design-gap §5): an edit would silently turn decks into `panel`.
  prompt("slides.SKELETONS", "Slides: layout menu", { value: "list", readOnly: true }),
  prompt("slides.SOWHAT_RULE", "Slides: so-what rule"),
  prompt("slides.SCOPE_RULE", "Slides: scope rule"),
  prompt("slides.FACTS_KEY", "Slides: facts key"),
  prompt("slides.FACTS_RULE", "Slides: facts rule"),
  prompt("slides.SLIDE_RULES", "Slides: slide rules (first 5)", { value: "list" }),

  // Copy on the API side (1)
  { key: "copy:voice.PLAIN_ACK", kind: "copy", label: "Plain acknowledgement", value: "text" },

  // Models (16)
  ...CONTENT_MODEL_ROLES.flatMap((r) => CONTENT_MODEL_TIERS.map((t) => model(r, t))),

  // Settings (5)
  {
    ...setting("jobs.stale_ms", "A file job is stale after (ms)", 30_000, 600_000, 1_000),
    unslotted: false,
  },
  // content/quickwins: the four settings are slotted on their nodes now (turn.voice.sofar, chat.replies, turn.history).
  {
    ...setting("voice.sofar_every_ms", "So-far line every (ms)", 5_000, 120_000, 1_000),
    unslotted: false,
  },
  { ...setting("voice.sofar_min_rounds", "So-far line after rounds", 1, 10, 1), unslotted: false },
  { ...setting("voice.max_replies", "Chips under an answer at most", 0, 5, 1), unslotted: false },
  {
    ...setting("quotes.history_chars", "Quote length kept in history (chars)", 100, 2_000, 1),
    unslotted: false,
  },

  // Budgets (46): 40 research limits, the report ceiling and the turn boundary's 5 inputs.
  ...budgetSettings(),

  // --- content/quickwins: every setting, rule and copy row of the node editability audit (./quickwins) ---
  ...QUICKWIN_KEYS,

  // Eval sets edited on the bench (22 Oct): counted on their own, like the quick wins.
  ...EVAL_SET_KEYS,

  // --- feat/workflows: the workflow runtime's settings and copy (./workflow.ts WORKFLOW_KEYS) ---
  ...WORKFLOW_KEYS,

  // --- founder alerts: the switches of the emails the founder gets (./founder-alerts.ts FOUNDER_ALERT_KEYS) ---
  ...FOUNDER_ALERT_KEYS,
];

/** A key's metadata with its group and where-line (key-place.ts). */
function placed(meta: ContentKeyMeta): ContentKeyMeta {
  const place = keyPlace(meta.key, QUICKWIN_HOME[meta.key]?.node);
  return place ? { ...meta, ...place } : meta;
}

export const MOE_CONTENT_KEYS: readonly ContentKeyMeta[] = LISTED_KEYS.map(placed);

const META_BY_KEY = new Map(MOE_CONTENT_KEYS.map((m) => [m.key, m]));

/** The metadata of `key` (a listed key, or a dynamic `workflow:` / `library:` key), or undefined. */
export const contentKeyMeta = (key: string): ContentKeyMeta | undefined => {
  const listed = META_BY_KEY.get(key);
  if (listed) return listed;
  const dynamic = dynamicKeyMeta(key) ?? slidesKeyMeta(key);
  return dynamic ? placed(dynamic) : undefined;
};

/** The kind of a key string, from its prefix. */
export const contentKindOf = (key: string): ContentKind | null => {
  const k = key.slice(0, key.indexOf(":"));
  return (CONTENT_KINDS as readonly string[]).includes(k) ? (k as ContentKind) : null;
};

// ---------------------------------------------------------------------------
// Values and request bodies
// ---------------------------------------------------------------------------

export const ContentValueSchema = z.union([
  z.string().max(65_536),
  z.array(z.string().max(4_000)).max(50),
  z.record(z.string().max(4_000)),
  z.number().int(),
  z.record(z.unknown()),
]);
export type ContentValue = z.infer<typeof ContentValueSchema>;

export const SaveDraftBodySchema = z.union([
  z.object({ value: ContentValueSchema }),
  z.object({ reset: z.literal(true) }),
]);
export type SaveDraftBody = z.infer<typeof SaveDraftBodySchema>;

export const PublishBodySchema = z.object({
  expectedVersion: z.number().int().min(0),
  keys: z.array(ContentKeySchema).optional(),
  note: z.string().max(500).default(""),
  evalId: z.string().uuid().optional(),
});
export type PublishBody = z.infer<typeof PublishBodySchema>;

export const RollbackBodySchema = z.object({
  expectedVersion: z.number().int().min(0),
  note: z.string().max(500).default(""),
});
export type RollbackBody = z.infer<typeof RollbackBodySchema>;

export const StartEvalBodySchema = z.object({
  sourceChatId: z.string().uuid(),
  n: z.number().int().min(1).max(10),
  capUsd: z.number().min(0.05).max(20),
  mode: z.enum(["both", "vs_recording"]).default("both"),
  /**
   * One recorded turn of the source chat (its round): the plan is that turn only, never other chats that open the same
   * way (the Bench's "Run again with my drafts", B4).
   */
  roundId: z.string().uuid().optional(),
});
export type StartEvalBody = z.infer<typeof StartEvalBodySchema>;

export const EvalTurnBodySchema = z.object({
  arm: z.enum(["draft", "live"]),
  item: z.number().int().min(0),
  turn: z.number().int().min(0),
  runId: z.string().uuid(),
  roundId: z.string().uuid(),
});
export type EvalTurnBody = z.infer<typeof EvalTurnBodySchema>;

/**
 * The field each Moe entry-point body gains (turn, next questions, replies, update plan, file start/redo/edit).
 * Honoured only with `bench: true` from a platform admin; anything else is ignored and logged.
 */
export const ContentModeSchema = z.enum(["draft"]).optional();
export type ContentMode = z.infer<typeof ContentModeSchema>;

// ---------------------------------------------------------------------------
// Route shapes (prefix /admin/moe/bench/content)
// ---------------------------------------------------------------------------

export type ContentTestResult = { id: string; ok: boolean; warn?: boolean; why?: string };

/** A registry slot a key fills (keys are many-to-one with slots). */
export type ContentSlotRef = { nodeId: string; slotId: string; section?: string };

export type ContentDraft = {
  /** null = reset to the repo default. */
  value: unknown | null;
  baseVersion: number;
  /** The key's live hash at first save (null = the default was live). */
  baseHash: string | null;
  /** True when live moved under the draft since it was first saved: "changed live since your draft". */
  changedLive: boolean;
  tests: ContentTestResult[];
  updatedAt: string;
};

export type ContentKeyRow = ContentKeyMeta & {
  slots: ContentSlotRef[];
  default: unknown;
  /** The live override, or null when the default is live. */
  live: unknown | null;
  liveHash: string;
  liveVersion: number;
  draft?: ContentDraft;
  /** The live override's base no longer matches today's repo default (a deploy changed it underneath). */
  defaultDrift: boolean;
  /**
   * A model key only: the models a pick can name, as the contract's checks pass them in this environment (known, a
   * host with a key here, images read where the step needs them). The Bench offers exactly these.
   */
  models?: string[];
};

/** GET /keys */
export type ContentKeysResponse = {
  liveVersion: number;
  /** False when MOE_CONTENT_STORE=0: every read is the default; publish and rollback return 409 store_off. */
  storeOn: boolean;
  /** False when the caller lacks the publish permission: Publish and Roll back are hidden, the API answers 403. */
  canPublish: boolean;
  keys: ContentKeyRow[];
};

/** PUT /drafts/:key */
export type DraftRow = { key: string } & ContentDraft;

/** POST /tests */
export type TestsResponse = {
  /** False when any test fails (warnings don't count). */
  passed: boolean;
  keys: { key: string; tests: ContentTestResult[] }[];
};

export type ContentChange = { key: string; before: string | null; after: string | null };

export type EvalArmCount = { passed: number; total: number };
export type EvalSummary = {
  live: EvalArmCount | null;
  draft: EvalArmCount;
  usd: number;
  /** What the drafts do to the money: draft against live (or the recording) per graded turn and in total. */
  cost?: EvalCostDiff;
  /** Set when the eval is invalid (status "failed"): e.g. a draft arm turn ran without the drafts. */
  invalid?: string;
};

/**
 * What content a turn ran on, as its trace's gate step records it (`input.content`, written by the entry point from
 * its resolved scope): the published version it was pinned to, and whether the admin's drafts were applied.
 */
export type TurnContentRecord = {
  version: number;
  draft: boolean;
  keys?: string[];
  /** The request asked for the drafts (`content: "draft"`) but the server ran it on live content (B4, 28 Oct). */
  askedDraft?: boolean;
};

/** GET /versions */
export type VersionRow = {
  version: number;
  prevVersion: number | null;
  /** Who published it: their name when the account has one, and their email. */
  who: { id: string; email: string | null; name?: string | null } | null;
  at: string;
  note: string;
  changes: ContentChange[];
  evalId: string | null;
  evalSummary: EvalSummary | null;
  rolledBackFrom: number | null;
};
export type VersionsResponse = { liveVersion: number; versions: VersionRow[] };

/** GET /versions/diff?a=&b=: the keys whose resolved values differ, defaults filled in. */
export type DiffResponse = {
  a: number;
  b: number;
  keys: { key: string; a: unknown; b: unknown }[];
};

/** POST /publish and POST /versions/:v/rollback */
export type PublishResponse = {
  version: number;
  /** Rollback only: restored overrides whose repo default changed since they were published. */
  defaultDrift?: string[];
};
export type PublishConflict = { error: "version_moved"; liveVersion: number; conflicts: string[] };
export type PublishTestsFailed = { error: "tests_failed"; keys: TestsResponse["keys"] };
export type ContentStoreOff = { error: "store_off" };

// Evals ---------------------------------------------------------------------

export const EVAL_STATUSES = ["running", "done", "capped", "stopped", "failed"] as const;

/**
 * The workspace an eval arm replays in. The server reads the arm from this name: a live arm never gets drafts, a turn
 * is graded only from its own arm's workspace, and the eval's spend is everything run in its workspaces.
 */
export const evalWorkspaceName = (evalId: string, arm: "draft" | "live", item: number): string =>
  `bench eval ${evalId.slice(0, 8)} ${arm} ${item}`;
export const EVAL_WORKSPACE_RE = /^bench eval ([0-9a-f]{8}) (draft|live) (\d+)$/;
export type EvalStatus = (typeof EVAL_STATUSES)[number];

export type EvalPlanItem = {
  sourceRunId: string;
  tier: string;
  /** The user messages up to the deepest picked turn. */
  messages: string[];
  /** 0-based indexes into `messages` whose answers are graded. */
  gradeTurns: number[];
  /** Per graded turn: its recorded round and reply, and what it cost as metered (absent on plans made before). */
  recorded: Record<string, { roundId: string; reply: string; usd?: number | null }>;
};

/** One graded turn's cost in each arm (US$ of our cost); null where that arm has not run it (or nothing says). */
export type EvalTurnCost = {
  item: number;
  turn: number;
  draft: number | null;
  live: number | null;
  /** draft − live, when both are known. */
  deltaUsd: number | null;
};
/**
 * The money effect of a draft set, before publish (Joshua, 21 Oct: a budget change shows its cost first). Totals are
 * over the turns both sides have (`paired`), so a half-run eval compares like with like.
 */
export type EvalCostDiff = {
  /** What the draft is compared with: the live arm re-run (mode both), or the recorded turn (vs_recording). */
  against: "live" | "recording";
  turns: EvalTurnCost[];
  paired: number;
  draftUsd: number;
  liveUsd: number;
  deltaUsd: number;
};

const roundUsd = (n: number) => Math.round(n * 10_000) / 10_000;

/** The draft-vs-live cost per graded turn and in total, from an eval's plan and graded rows. Pure. */
export function evalCostDiff(
  mode: "both" | "vs_recording" | string,
  plan: readonly EvalPlanItem[],
  results: readonly (Pick<EvalResultRow, "arm" | "item" | "turn" | "usd"> &
    Partial<Pick<EvalResultRow, "draftApplied">>)[]
): EvalCostDiff {
  const against = mode === "both" ? "live" : "recording";
  const of = (arm: "draft" | "live", item: number, turn: number): number | null => {
    const r = results.find((x) => x.arm === arm && x.item === item && x.turn === turn);
    // A turn that did not run on its arm's content (a draft arm without the drafts, a live arm with them) says nothing
    // about the drafts' cost.
    if (r && r.draftApplied !== undefined && r.draftApplied !== (arm === "draft")) return null;
    return r && Number.isFinite(r.usd) ? r.usd : null;
  };
  const turns: EvalTurnCost[] = [];
  plan.forEach((p, item) => {
    for (const turn of p.gradeTurns) {
      const draft = of("draft", item, turn);
      const recorded = p.recorded[String(turn)]?.usd;
      const live =
        against === "live"
          ? of("live", item, turn)
          : typeof recorded === "number" && Number.isFinite(recorded)
            ? recorded
            : null;
      turns.push({
        item,
        turn,
        draft,
        live,
        deltaUsd: draft !== null && live !== null ? roundUsd(draft - live) : null,
      });
    }
  });
  const both = turns.filter((t) => t.deltaUsd !== null);
  const draftUsd = roundUsd(both.reduce((n, t) => n + t.draft!, 0));
  const liveUsd = roundUsd(both.reduce((n, t) => n + t.live!, 0));
  return {
    against,
    turns,
    paired: both.length,
    draftUsd,
    liveUsd,
    deltaUsd: roundUsd(draftUsd - liveUsd),
  };
}

export type EvalCheck = { id: string; passed: boolean; detail?: string };
export type EvalResultRow = {
  arm: "draft" | "live";
  item: number;
  turn: number;
  passed: boolean;
  checks: EvalCheck[];
  usd: number;
  /** ≤ 8 KB. */
  reply: string;
  draftApplied: boolean;
  contentVersion: number | null;
  /**
   * The document the turn wrote: the parts its filings touched, after them (bench-docs.ts). Null when it filed
   * nothing; absent on rows graded before this existed, and once past the turn record's 90-day retention.
   */
  document?: EvalArmDocument | null;
};

/** POST /evals */
export type StartEvalResponse = { id: string; plan: EvalPlanItem[] };
/** POST /evals/:id/turns */
export type EvalTurnResponse = {
  spentUsd: number;
  stop: boolean;
  /**
   * Whether the graded turn ran with the drafts. The draft arm must be true and the live arm false; otherwise the eval
   * is marked invalid (status "failed", summary.invalid) and the turn is not graded.
   */
  draftApplied: boolean;
  /** The published version the turn was pinned to; null when its record says nothing. */
  contentVersion: number | null;
};
/** GET /evals/:id */
export type EvalResponse = {
  id: string;
  status: EvalStatus;
  mode: "both" | "vs_recording";
  capUsd: number;
  spentUsd: number;
  draftHash: string;
  liveVersion: number;
  /** The caller's drafts changed since the eval started. */
  stale: boolean;
  plan: EvalPlanItem[];
  results: EvalResultRow[];
  summary: EvalSummary;
  createdAt: string;
};

// ---------------------------------------------------------------------------
// The read-only code view (NEEDS API 4): GET /admin/moe/bench/code?path=&from=&to=
// ---------------------------------------------------------------------------

/** A registry code slot's path and an optional line range (1-based, inclusive). Only registry code paths are served. */
export const MoeCodeViewQuerySchema = z.object({
  path: z.string().min(1).max(300),
  from: z.coerce.number().int().min(1).optional(),
  to: z.coerce.number().int().min(1).optional(),
});
export type MoeCodeViewQuery = z.infer<typeof MoeCodeViewQuerySchema>;

export type MoeCodeViewResponse = {
  path: string;
  /** The deployed build's commit (COMMIT_SHA), or the one the bundle recorded; null when nothing says. */
  commit: string | null;
  /** `bundle`: the source built into this image; `working-tree`: a local server reading the checkout. */
  source: "bundle" | "working-tree";
  /** Lines in the whole file. */
  total: number;
  from: number;
  to: number;
  lines: string[];
};
