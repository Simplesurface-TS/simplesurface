/**
 * Workflows: the bench as an agent builder (engine-launch-scope.md v2.2, CEO decisions of 22 Oct).
 *
 * A workflow is CONTENT: a versioned `workflow:<id>` key whose value is a JSON definition, an ordered list of steps
 * built from six blocks, inputs wired by name. Moe calls a published workflow as a tool. It goes draft → evals →
 * publish → rollback like any other bench content, and the bench can create a new one with no code.
 *
 * The skill library is CONTENT too: `library:<name>` keys, each a research skill (a one-line "when to use", a body,
 * optional tags). A Helper step names its skills, or lets the model pick from the library by the descriptions alone;
 * the bodies load after the pick. Skills are guidance only: never a mode, a type or a question to the analyst.
 *
 * What code enforces at run time, whatever a definition says (and nothing else):
 *   - spend caps and billing (a step that would pass a cap does not start; a job charges what it metered, never above its cap);
 *   - Stop (reaches every step and every fan-out item, from any instance);
 *   - the helper tool allow-list (`HELPER_TOOLS`: a helper never gets make_file, put_in_report, place_on_canvas or a
 *     workflow, so no recursion and no side effects outside a hand-off).
 * Everything else is guidance in the content plus draft evals. The parse below is how the runner reads a definition:
 * a definition it cannot read fails its first step in the draft run, which is where it shows. No contract test
 * checks a definition before save or publish.
 *
 * The runtime is deliberately small: steps run in list order; a step's wires may only name `$input` or a step above
 * it; one parallel primitive (Fan-out, which runs one Helper over a list: no fan-out inside a fan-out, because a
 * fan-out's body is a helper spec, not a step); one pause (Gate, job mode). No branches, no loops.
 */

import { z } from "zod";
import type { ContentKeyMeta } from "./content.js";

// ---------------------------------------------------------------------------
// Catalogues (code-owned: adding an entry is an agent PR; using one is content)
// ---------------------------------------------------------------------------

export const WORKFLOW_BLOCKS = ["helper", "fanout", "check", "merge", "handoff", "gate"] as const;
export type WorkflowBlock = (typeof WORKFLOW_BLOCKS)[number];

/**
 * THE HELPER TOOL ALLOW-LIST (code-enforced). A helper is offered only these, and only those whose implementation
 * exists on the server (`gather` is lane L3's). Never: place_on_canvas, make_file, put_in_report, any workflow.
 */
export const HELPER_TOOLS = ["search", "read", "calculate", "gather"] as const;
export type HelperTool = (typeof HELPER_TOOLS)[number];

/**
 * Output shapes a helper can be asked for. `text` is free text (cited prose); the rest are JSON, parsed by the
 * shape's parser (apps/api/src/workflows/catalogue/shapes.ts) with one re-ask on a parse failure.
 */
export const WORKFLOW_SHAPES = [
  "text",
  "outline",
  "section",
  "list",
  "note",
  "figure_list",
] as const;
export type WorkflowShapeId = (typeof WORKFLOW_SHAPES)[number];

/**
 * Check targets (model infers, code verifies). Implementations are registered by id (apps/api/src/workflows/
 * catalogue/checks.ts `registerCheck`); lane L3 ports the number checks. A step naming an id with no registered
 * implementation fails in the draft run.
 */
export const WORKFLOW_CHECKS = ["citation", "number_grade", "notfound_cut"] as const;
export type WorkflowCheckId = (typeof WORKFLOW_CHECKS)[number];

/** Where a result goes. `moe` returns it to Moe as the tool result; the writers are registered by id. */
export const HANDOFF_TARGETS = [
  "moe",
  "simpledoc_new",
  "simpledoc_current",
  "canvas",
  "offer_slides",
  "offer_file",
] as const;
export type HandoffTargetId = (typeof HANDOFF_TARGETS)[number];

/** What Moe passes when it calls the workflow as a tool. */
export const WORKFLOW_INPUTS = ["brief", "question", "list"] as const;
export type WorkflowInputId = (typeof WORKFLOW_INPUTS)[number];

/**
 * `turn`: inside the chat turn, held to the turn's spend boundary, no Gate. `job`: a background job (Start, Stop,
 * Resume), billed like a file job; its Gate is the Start card.
 */
export const WORKFLOW_MODES = ["turn", "job"] as const;
export type WorkflowMode = (typeof WORKFLOW_MODES)[number];

export const WORKFLOW_TIERS = ["casual", "serious"] as const;

// ---------------------------------------------------------------------------
// Input shapes (what Moe passes)
// ---------------------------------------------------------------------------

export const BriefInputSchema = z.object({
  /** The analyst's ask, in Moe's words. */
  text: z.string().min(1).max(8_000),
  region: z.string().max(200).optional(),
  period: z.string().max(200).optional(),
  currency: z.string().max(40).optional(),
  must_haves: z.array(z.string().max(500)).max(50).optional(),
});
export const QuestionInputSchema = z.object({ text: z.string().min(1).max(8_000) });
export const ListInputSchema = z.object({
  items: z.array(z.string().min(1).max(500)).min(1).max(200),
  /** What to find for each item (criteria, angles). */
  about: z.array(z.string().max(500)).max(50).optional(),
  text: z.string().max(8_000).optional(),
});
export const WORKFLOW_INPUT_SCHEMAS = {
  brief: BriefInputSchema,
  question: QuestionInputSchema,
  list: ListInputSchema,
} as const;

// ---------------------------------------------------------------------------
// Output shapes (what a helper returns)
// ---------------------------------------------------------------------------

/** Generic: no fixed structures (the market/category/country blueprints were dropped, 22 Oct). */
export const OutlineShapeSchema = z.object({
  title: z.string().min(1).max(300),
  scope: z.string().max(2_000).optional(),
  sections: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        title: z.string().min(1).max(300),
        covers: z.string().max(2_000).optional(),
        tables: z.array(z.string().max(300)).max(20).optional(),
        figures: z.array(z.string().max(300)).max(40).optional(),
      })
    )
    .min(1),
});
/** Cited markdown (passage ids in square brackets) and the figures it could not find. */
export const SectionShapeSchema = z.object({
  id: z.string().max(80).optional(),
  title: z.string().max(300).optional(),
  markdown: z.string().min(1),
  not_found: z.array(z.string().max(500)).optional(),
});
export const ListShapeSchema = z.object({
  items: z.array(
    z.object({ name: z.string().min(1).max(300), note: z.string().max(2_000).optional() })
  ),
});
export const NoteShapeSchema = z.object({ text: z.string().min(1).max(8_000) });
export const FigureListShapeSchema = z.object({
  figures: z.array(
    z.object({
      label: z.string().min(1).max(300),
      value: z.string().min(1).max(100),
      unit: z.string().max(80).optional(),
      period: z.string().max(80).optional(),
      /** The passage id the value is quoted from. */
      passage: z.string().min(1).max(40),
    })
  ),
});
export const WORKFLOW_SHAPE_SCHEMAS = {
  text: z.string().min(1),
  outline: OutlineShapeSchema,
  section: SectionShapeSchema,
  list: ListShapeSchema,
  note: NoteShapeSchema,
  figure_list: FigureListShapeSchema,
} as const;

// ---------------------------------------------------------------------------
// Definitions (the value of a `workflow:<id>` key)
// ---------------------------------------------------------------------------

/** A step id: lower case, digits, underscores. */
const StepIdSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

/**
 * A wire: `$input`, `$input.<path>`, `$<step>` or `$<step>.<path>` (dot path, numeric parts index arrays). It may only
 * name `$input` or a step ABOVE the one that reads it (the runner resolves it against what has run so far, so a wire to
 * a later step or to nothing fails that step in the draft run).
 */
export const WireSchema = z.string().regex(/^\$[a-z][a-z0-9_]*(\.[A-Za-z0-9_]+)*$/);
export type Wire = z.infer<typeof WireSchema>;

/** A whole number, or a setting key whose value the runner reads in the run's content scope. */
export const NumRefSchema = z.union([
  z.number().finite(),
  z.string().regex(/^setting:[A-Za-z0-9_./-]+$/),
]);
export type NumRef = z.infer<typeof NumRefSchema>;

/**
 * Text, or a content key whose value is the text: `skill:…`, `prompt:…`, `copy:…` or `library:<name>` (the entry's
 * body). Anything else is the text itself.
 */
export const TextRefSchema = z.string().min(1).max(32_000);

export const LIBRARY_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const LibraryNameSchema = z.string().regex(LIBRARY_NAME_RE);

/**
 * A helper's skills from the library: a fixed list of entry names, or `{pick: "model"}`: one small model call reads
 * the entries' "when to use" lines (optionally only those with one of `tags`) and picks at most `at_most`; only the
 * picked bodies load into the helper's brief. The pick is recorded in the trace.
 */
export const HelperSkillsSchema = z.union([
  z.array(LibraryNameSchema).max(20),
  z
    .object({
      pick: z.literal("model"),
      tags: z.array(z.string().min(1).max(40)).max(20).optional(),
      at_most: NumRefSchema.optional(),
    })
    .strict(),
]);
export type HelperSkills = z.infer<typeof HelperSkillsSchema>;

/** Budget fields absent from a helper's budget take the tier's standard-depth budget (rounds…minutes) and the setting. */
export const HelperBudgetSchema = z
  .object({
    rounds: NumRefSchema.optional(),
    searches: NumRefSchema.optional(),
    reads: NumRefSchema.optional(),
    minutes: NumRefSchema.optional(),
    /** US cents of our cost this helper (one item, in a fan-out) may spend: a hard cap. */
    cents: NumRefSchema.optional(),
  })
  .strict();

/** One model working with tools: Moe's own loop (moe-next/run.ts runAgentTurn) with this config. */
export const HelperSpecSchema = z
  .object({
    /** The helper's brief: what it is for and how it works (TextRef). */
    brief: TextRefSchema,
    skills: HelperSkillsSchema.optional(),
    /** From HELPER_TOOLS only (the allow-list); empty = one model call, no tools. */
    tools: z.array(z.enum(HELPER_TOOLS)).max(HELPER_TOOLS.length).default([]),
    /** A model role of the tier (research, planner, …: models.ts TIERS, picked per tier on the bench) or a model key. */
    model: z.string().min(1).max(80).default("research"),
    output: z.enum(WORKFLOW_SHAPES).default("text"),
    budget: HelperBudgetSchema.default({}),
  })
  .strict();
export type HelperSpec = z.infer<typeof HelperSpecSchema>;

const base = {
  id: StepIdSchema,
  /** Plain words for the bench map; the id when absent. */
  label: z.string().max(120).optional(),
  /** false, 0, or a setting whose value is 0: the step is skipped (its output is absent; a wire to it fails). */
  enabled: z.union([z.boolean(), NumRefSchema]).optional(),
};

export const HelperStepSchema = z
  .object({
    ...base,
    block: z.literal("helper"),
    /** What the helper is given to work on (each rendered into its question). Default: `$input`. */
    in: z.array(WireSchema).max(10).optional(),
    helper: HelperSpecSchema,
  })
  .strict();

export const FanoutStepSchema = z
  .object({
    ...base,
    block: z.literal("fanout"),
    /** A list an earlier step produced (or `$input.items`): one helper per entry. */
    over: WireSchema,
    /** Shared context every item's helper also sees. */
    with: z.array(WireSchema).max(10).optional(),
    /** Items at once. Default setting:wf.fanout.at_once. */
    concurrency: NumRefSchema.optional(),
    /** Seconds per item. Default setting:wf.fanout.item_deadline_s. */
    item_deadline_s: NumRefSchema.optional(),
    /** Seconds for the whole fan-out. Default setting:wf.fanout.deadline_s. */
    deadline_s: NumRefSchema.optional(),
    /** The helper each item runs. A helper, never a step: so no fan-out inside a fan-out can be written. */
    helper: HelperSpecSchema,
  })
  .strict();

export const CheckStepSchema = z
  .object({
    ...base,
    block: z.literal("check"),
    check: z.enum(WORKFLOW_CHECKS),
    /** A step's output: a list of items (a fan-out) is checked item by item. */
    on: WireSchema,
    /** flag: mark, never drop. gate: a failing item is held back (a failing single output fails the step). Default: setting:wf.check.gate_default (0 = flag). */
    mode: z.enum(["flag", "gate"]).optional(),
    /** The thresholds the check exposes, by name. */
    params: z.record(z.union([z.number(), z.string(), z.boolean()])).optional(),
  })
  .strict();

export const MergeStepSchema = z
  .object({
    ...base,
    block: z.literal("merge"),
    /** A fan-out's items. */
    from: WireSchema,
    /** A list giving the order (entries with an `id` or `name`, or strings); unmatched items go last. */
    order_by: WireSchema.optional(),
    /** Count fields summed over the items' check counts (e.g. numbers, found, not_found). */
    totals: z.array(z.string().min(1).max(40)).max(20).optional(),
    /** Keep only items that ended done (default true: partial and failed items are listed, not merged). */
    done_only: z.boolean().optional(),
  })
  .strict();

export const HandoffStepSchema = z
  .object({
    ...base,
    block: z.literal("handoff"),
    to: z.enum(HANDOFF_TARGETS),
    from: WireSchema,
    /** The result's name (e.g. "$outline.title"): a new simpledoc is named by it. Absent: the result's own title. */
    title: WireSchema.optional(),
    /** Offers Moe makes afterwards (file jobs still start from their own Start button). */
    then: z
      .array(z.enum(["offer_slides", "offer_file"]))
      .max(2)
      .optional(),
  })
  .strict();

/**
 * The Start card (job mode). Steps above it run before Start, held to setting:wf.planning_cap_cents; the steps below
 * run after Start, held to the job's cap (the quote × setting:wf.cap_factor_pct). Its wording is copy (copy:wf.START_*).
 */
export const GateStepSchema = z
  .object({
    ...base,
    block: z.literal("gate"),
    /** What the card shows (an outline, a list). */
    shows: WireSchema,
    /** The list whose length is the job's size (items in the quote). */
    items: WireSchema,
    /** Our cost per item, US cents (the quote). */
    per_item_cents: NumRefSchema,
    /** Seconds per item at the fan-out's concurrency, for the card's time line. */
    seconds_per_item: NumRefSchema.optional(),
    cap_factor_pct: NumRefSchema.optional(),
    signoff_above_cents: NumRefSchema.optional(),
  })
  .strict();

export const WorkflowStepSchema = z.discriminatedUnion("block", [
  HelperStepSchema,
  FanoutStepSchema,
  CheckStepSchema,
  MergeStepSchema,
  HandoffStepSchema,
  GateStepSchema,
]);
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;
export type HelperStep = z.infer<typeof HelperStepSchema>;
export type FanoutStep = z.infer<typeof FanoutStepSchema>;
export type CheckStep = z.infer<typeof CheckStepSchema>;
export type MergeStep = z.infer<typeof MergeStepSchema>;
export type HandoffStep = z.infer<typeof HandoffStepSchema>;
export type GateStep = z.infer<typeof GateStepSchema>;

export const WORKFLOW_ID_RE = /^[a-z][a-z0-9-]{0,47}$/;

export const WorkflowDefinitionSchema = z
  .object({
    /** Plain words: the bench's name for it. */
    title: z.string().min(1).max(120),
    /** How Moe sees it: a tool name and description; `when` is the reach line (when to use it). */
    tool: z
      .object({
        name: z.string().regex(/^[a-z][a-z0-9_]{2,40}$/),
        description: TextRefSchema,
        when: TextRefSchema.optional(),
      })
      .strict(),
    input: z.enum(WORKFLOW_INPUTS),
    mode: z.enum(WORKFLOW_MODES),
    /** Which tiers offer it (each also needs setting:wf.<tier>.enabled). Default both. */
    tiers: z.array(z.enum(WORKFLOW_TIERS)).min(1).optional(),
    /** The analyst's word for one item and many ("section", "sections"), for the progress and stopped lines. */
    units: z
      .object({ one: z.string().min(1).max(40), many: z.string().min(1).max(40) })
      .strict()
      .optional(),
    steps: z.array(WorkflowStepSchema).min(1),
    /** Notes for whoever edits it (never shown, never sent to a model). */
    notes: z.string().max(8_000).optional(),
  })
  .strict();
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

/** The readable reason a definition does not parse (the draft run's first failed step shows it). */
export function parseWorkflowDefinition(
  value: unknown
): { ok: true; def: WorkflowDefinition } | { ok: false; why: string } {
  const r = WorkflowDefinitionSchema.safeParse(value);
  if (r.success) return { ok: true, def: r.data };
  const why = r.error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".") || "(definition)"}: ${i.message}`)
    .join("; ");
  return { ok: false, why };
}

// ---------------------------------------------------------------------------
// The skill library (the value of a `library:<name>` key)
// ---------------------------------------------------------------------------

export const LibraryEntrySchema = z
  .object({
    /** One line: when a helper should use this skill. The only part a picker reads. */
    when: z.string().min(1).max(300),
    /** The skill itself: how to research this kind of question. Loaded only once picked. */
    body: z.string().min(1).max(32_000),
    tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  })
  .strict();
export type LibraryEntry = z.infer<typeof LibraryEntrySchema>;

// ---------------------------------------------------------------------------
// Dynamic content keys: created on the bench, no code
// ---------------------------------------------------------------------------

/** Kinds whose keys the bench may create (a draft with a new name), besides editing the ones the repo seeds. */
export const DYNAMIC_CONTENT_KINDS = ["workflow", "library", "slides"] as const;
export type DynamicContentKind = (typeof DYNAMIC_CONTENT_KINDS)[number];

export const workflowKey = (id: string) => `workflow:${id}`;
export const libraryKey = (name: string) => `library:${name}`;

/** The metadata of a dynamic key (`workflow:<id>`, `library:<name>`), or undefined for anything else. */
export function dynamicKeyMeta(key: string): ContentKeyMeta | undefined {
  const i = key.indexOf(":");
  const kind = key.slice(0, i);
  const name = key.slice(i + 1);
  if (kind === "workflow" && WORKFLOW_ID_RE.test(name))
    return { key, kind: "workflow", label: `Workflow: ${name}`, value: "json" };
  if (kind === "library" && LIBRARY_NAME_RE.test(name))
    return { key, kind: "library", label: `Research skill: ${name}`, value: "json" };
  return undefined;
}

// ---------------------------------------------------------------------------
// Runtime records (what the runner saves and the bench and the chat read)
// ---------------------------------------------------------------------------

export const ITEM_STATUSES = ["done", "partial", "failed", "not_run"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

/** What a check said about one item (or the one output). Shown one layer down, never on the document's face. */
export type CheckFlag = {
  check: WorkflowCheckId;
  /** false = the check found a problem (in gate mode the item is held back). */
  ok: boolean;
  /** Plain words. */
  text: string;
  /** Counts the check reports (numbers, found, check_this, not_found, …): what a merge sums. */
  counts?: Record<string, number>;
  data?: unknown;
};

export type WorkflowItemResult = {
  /** The item's id (its `id` or `name`, else its index). */
  key: string;
  status: ItemStatus;
  value?: unknown;
  /** Plain words, when it failed or ran out (never a stack). */
  error?: string;
  usd: number;
  ms: number;
  flags?: CheckFlag[];
  /** The passages its value cites, kept so checks and a resume read them after a restart. */
  cited?: Record<string, { url?: string; title?: string; text: string }>;
};

export const STEP_STATUSES = ["done", "failed", "skipped", "stopped", "capped", "waiting"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export type WorkflowStepResult = {
  id: string;
  block: WorkflowBlock;
  status: StepStatus;
  /** A single output (helper, merge, handoff text). Fan-outs and per-item checks use `items`. */
  output?: unknown;
  items?: WorkflowItemResult[];
  flags?: CheckFlag[];
  /** Library entries a helper loaded (picked or fixed), for the trace and the bench. */
  skills?: string[];
  error?: string;
  usd: number;
  ms: number;
};

/** The Start card the Gate produces (job mode): no price on the card below the sign-off threshold. */
export type WorkflowOffer = {
  stepId: string;
  shows: unknown;
  items: number;
  /** Our cost estimate (US$), from the gate's per-item cents. */
  estimateUsd: number;
  /** The job's hard cap (US$ of our cost): estimate × cap factor. */
  capUsd: number;
  seconds: number | null;
  /** The quote is above the sign-off threshold, or the items above the tier's max: the card asks to sign off. */
  signOff: boolean;
};

export type WorkflowRunState = {
  workflow: string;
  /** The content hash of the definition the run started on (a resume refuses a changed definition). */
  defHash: string;
  steps: Record<string, WorkflowStepResult>;
  spentUsd: number;
  offer?: WorkflowOffer;
};

// ---------------------------------------------------------------------------
// The bench keys of the runtime (settings and copy): one list, appended to MOE_CONTENT_KEYS
// ---------------------------------------------------------------------------

const wfSetting = (
  name: string,
  label: string,
  min: number,
  max: number,
  unit?: ContentKeyMeta["unit"]
): ContentKeyMeta => ({
  key: `setting:wf.${name}`,
  kind: "setting",
  label,
  value: "number",
  min,
  max,
  step: 1,
  ...(unit ? { unit } : {}),
  unslotted: true,
});
const wfPrompt = (name: string, label: string, placeholders: string[]): ContentKeyMeta => ({
  key: `prompt:wf.${name}`,
  kind: "prompt",
  label,
  value: "text",
  ...(placeholders.length ? { placeholders } : {}),
  unslotted: true,
});
const wfCopy = (name: string, label: string, placeholders: string[]): ContentKeyMeta => ({
  key: `copy:wf.${name}`,
  kind: "copy",
  label,
  value: "text",
  ...(placeholders.length ? { placeholders } : {}),
  unslotted: true,
});

/**
 * Every setting, prompt and copy key the workflow runtime reads (defaults in apps/api/src/workflows/keys.ts). Settings are
 * whole numbers (money in US cents, factors in percent).
 */
export const WORKFLOW_KEYS: readonly ContentKeyMeta[] = [
  wfSetting("casual.enabled", "Workflows on for the casual tier (1 on, 0 off)", 0, 1),
  wfSetting("serious.enabled", "Workflows on for the serious tier (1 on, 0 off)", 0, 1),
  wfSetting("signoff_cents", "Sign-off card above this estimate", 50, 10_000, "cents"),
  wfSetting("casual.max_items", "Items without sign-off, casual tier", 1, 200),
  wfSetting("serious.max_items", "Items without sign-off, serious tier", 1, 200),
  wfSetting("cap_factor_pct", "A job's hard cap: its estimate times this", 100, 500, "percent"),
  wfSetting("planning_cap_cents", "What the steps before Start may spend", 1, 500, "cents"),
  wfSetting("helper_cents", "A helper's spend cap when its step sets none", 1, 500, "cents"),
  wfSetting("fanout.at_once", "Fan-out items at once (default)", 1, 24),
  wfSetting("fanout.item_deadline_s", "Seconds one fan-out item may take (default)", 10, 3_600),
  wfSetting("fanout.deadline_s", "Seconds a whole fan-out may take (default)", 30, 14_400),
  wfSetting(
    "check.gate_default",
    "Checks hold back failing items by default (1) or flag them (0)",
    0,
    1
  ),
  wfSetting("library.at_most", "Library skills a helper may pick (default)", 1, 10),
  wfSetting("jobs.per_person", "Workflow jobs at once per person", 1, 20),
  wfSetting("jobs.per_company", "Workflow jobs at once per company", 1, 100),
  wfSetting("jobs.per_instance", "Workflow jobs at once per server", 1, 50),
  {
    key: "prompt:wf.LIBRARY_PICKER",
    kind: "prompt",
    label: "Library skill picker (reads the skills' when-to-use lines)",
    value: "text",
    placeholders: ["n"],
    unslotted: true,
  },
  wfPrompt("TOOL_JOB", "What Moe is told when a job's Start card is under its answer", ["title"]),
  wfPrompt("TOOL_NO_CARD", "What Moe is told when a job's Start card cannot be shown", ["title"]),
  wfPrompt("HANDOFF_NEW_DOC", "What Moe is told when a result went into a new simpledoc", [
    "title",
  ]),
  wfPrompt(
    "HANDOFF_GAPS",
    "What Moe is told a result looked for and did not find (never on the simpledoc)",
    ["gaps"]
  ),
  wfPrompt("TOOL_FAILED", "What Moe is told when a workflow could not finish", ["title", "why"]),
  wfPrompt("TOOL_STOPPED", "What Moe is told when a workflow was stopped", []),
  wfPrompt("TOOL_CAPPED", "What Moe is told when a workflow reached the turn's spend boundary", []),
  wfCopy("PROGRESS", "Progress line", ["done", "total", "units", "elapsed"]),
  wfCopy("ITEM_DONE", "Progress row: an item done", ["name"]),
  wfCopy("ITEM_WORKING", "Progress row: an item being written", ["name"]),
  wfCopy("ITEM_FAILED", "Progress row: an item that failed", ["name", "why"]),
  wfCopy("ITEM_NOT_STARTED", "Progress row: an item not started", ["name"]),
  // Money M1: {{cost}} is what the session cost, the house way ("12¢", "12¢ · not charged").
  wfCopy("DONE", "Done line", ["done", "total", "units", "elapsed", "cost"]),
  wfCopy("STOPPED", "Stopped line (charges what was metered)", ["kept", "units", "cost"]),
  wfCopy("CAPPED", "Stopped at the cap line", ["kept", "units", "cost"]),
  wfCopy("SOME_FAILED", "Some items failed line", ["failed", "total", "units", "why"]),
  wfCopy("RESTARTED", "Server restarted line", ["kept", "units", "cost"]),
  wfCopy("FAILED", "Could not finish line (charges what was metered)", [
    "why",
    "kept",
    "units",
    "cost",
  ]),
  wfCopy("START_TITLE", "Start card: title", ["title"]),
  wfCopy("START_LINE", "Start card: size and time line", ["count", "units", "minutes"]),
  wfCopy("SIGNOFF_LINE", "Start card: sign-off line", ["cap"]),
  wfCopy("START_BUTTON", "Start card: button", []),
  wfCopy("BUSY", "Refusal: this server is full", []),
  wfCopy("LIMIT_PERSON", "Refusal: one of yours is already going", []),
  wfCopy("LIMIT_COMPANY", "Refusal: your company's limit (never shown to solo users)", ["count"]),
];
