/**
 * The bench's workflow and skill-library lists (the Workflows tab): pure helpers over the content store's rows.
 * A workflow is a `workflow:<id>` key whose value is its JSON definition; a library skill is a `library:<name>` key.
 * The step list edits only the `steps` array of the definition (add, remove, reorder); everything else is edited in
 * the content editor's JSON. Nothing here validates: a broken definition saves and fails its draft run.
 */
import {
  LIBRARY_NAME_RE,
  SLIDE_SLUG_RE,
  WORKFLOW_BLOCKS,
  WORKFLOW_ID_RE,
  type ContentKeyRow,
  type WorkflowBlock,
} from "@simplesurface/shared";

import { currentValue } from "@/lib/moe-bench/content-api";

export type DynamicKind =
  | "workflow"
  | "library"
  // G2: the simpleslides catalogue (slides:piece/<id>, …), created by name like a workflow.
  | "slides:piece"
  | "slides:example"
  | "slides:section"
  | "slides:deck"
  // S6: a deck's look (slides:look/<id>), also imported many at a time in the new Bench's Looks studio.
  | "slides:look";

/** The slides catalogue's kinds, in the order the panel lists them. */
export const SLIDE_KINDS = [
  "slides:deck",
  "slides:section",
  "slides:piece",
  "slides:example",
  "slides:look",
] as const;

export const WORKFLOWS_COPY = {
  tab: "Workflows",
  workflows: "Workflows",
  library: "Skill library",
  newWorkflow: "New workflow",
  newSkill: "New skill",
  kinds: {
    workflow: "Workflows",
    library: "Skill library",
    "slides:deck": "Deck types",
    "slides:section": "Slide sections",
    "slides:piece": "Slide pieces",
    "slides:example": "Slide examples",
    "slides:look": "Looks",
  },
  newOf: {
    workflow: "New workflow",
    library: "New skill",
    "slides:deck": "New deck type",
    "slides:section": "New section",
    "slides:piece": "New piece",
    "slides:example": "New example",
    "slides:look": "New look",
  },
  namePlaceholder: {
    workflow: "deep-research",
    library: "market-size",
    "slides:deck": "pricing-study",
    "slides:section": "pricing",
    "slides:piece": "funnel",
    "slides:example": "example-funnel",
    "slides:look": "harbour",
  },
  badName: {
    workflow: "Lower-case letters, digits and dashes, starting with a letter.",
    library: "Lower-case letters, digits and dashes.",
    "slides:deck": "Lower-case letters, digits and dashes.",
    "slides:section": "Lower-case letters, digits and dashes.",
    "slides:piece": "Lower-case letters, digits and dashes.",
    "slides:example": "Lower-case letters, digits and dashes, starting with example-.",
    "slides:look": "Lower-case letters, digits and dashes.",
  },
  taken: "That name is taken.",
  create: "Create draft",
  cancel: "Cancel",
  none: {
    workflow: "No workflows yet.",
    library: "No skills yet.",
    "slides:deck": "No deck types yet.",
    "slides:section": "No sections yet.",
    "slides:piece": "No pieces yet.",
    "slides:example": "No examples yet.",
    "slides:look": "No looks yet.",
  },
  pick: "Pick a workflow, a skill or a slides record, or make a new one.",
  /** The one slides kit (`slides:kit`): listed, edited and reset like a record, never made by name. */
  kit: "Slide kit",
  search: "Find a workflow, skill or slides record",
  nothingFound: "Nothing matches.",
  steps: "Steps",
  addStep: "Add step",
  up: "Move up",
  down: "Move down",
  remove: "Remove",
  map: "Map",
  definition: "Definition",
  unreadable: "This definition has no step list the bench can read; edit its JSON below.",
  draft: "draft",
  live: "live",
  seed: "default",
  removed: "removed in draft",
  watchOnly: "Switch to Build to edit.",
  saveStep: "Save step",
  openStep: "Open step",
  stepJson: "Lists and objects are JSON.",
  badField: "is not valid JSON",
} as const;

export const BLOCK_WORDS: Record<WorkflowBlock, string> = {
  helper: "Helper",
  fanout: "Fan-out",
  check: "Check",
  merge: "Merge",
  handoff: "Hand-off",
  gate: "Start card",
};

export const kindOfKey = (key: string): DynamicKind | null => {
  if (key.startsWith("workflow:")) return "workflow";
  if (key.startsWith("library:")) return "library";
  const m = /^(slides:(?:piece|example|section|deck|look))\//.exec(key);
  return m ? (m[1] as DynamicKind) : null;
};

/** True when `row` matches the search words: its name, its key or its label. Empty words match everything. */
export function rowMatches(row: ContentKeyRow, words: string): boolean {
  const q = words.trim().toLowerCase();
  return !q || `${nameOfKey(row.key)} ${row.key} ${row.label}`.toLowerCase().includes(q);
}

/** A key's name: after the kind ("workflow:x" → "x"; "slides:piece/bars" → "bars"). */
export const nameOfKey = (key: string): string =>
  key.startsWith("slides:") ? key.slice(key.indexOf("/") + 1) : key.slice(key.indexOf(":") + 1);

/** The key a new record of `kind` named `name` gets. */
export const keyOf = (kind: DynamicKind, name: string): string =>
  kind.startsWith("slides:") ? `${kind}/${name}` : `${kind}:${name}`;

/** The rows of one dynamic kind, by name. */
export function rowsOfKind(rows: readonly ContentKeyRow[], kind: DynamicKind): ContentKeyRow[] {
  return rows.filter((r) => kindOfKey(r.key) === kind).sort((a, b) => (a.key < b.key ? -1 : 1));
}

/** Where a row's value comes from now: a draft, a live publish, or the repo's seed. */
export function sourceOf(row: ContentKeyRow): "draft" | "live" | "seed" | "removed" {
  if (row.draft) return row.draft.value === null && row.default === null ? "removed" : "draft";
  return row.live !== null ? "live" : "seed";
}

export function nameError(
  kind: DynamicKind,
  name: string,
  rows: readonly ContentKeyRow[]
): string | null {
  const re =
    kind === "workflow" ? WORKFLOW_ID_RE : kind === "library" ? LIBRARY_NAME_RE : SLIDE_SLUG_RE;
  if (!re.test(name)) return WORKFLOWS_COPY.badName[kind];
  if (kind === "slides:example" && !name.startsWith("example-"))
    return WORKFLOWS_COPY.badName[kind];
  if (rows.some((r) => r.key === keyOf(kind, name))) return WORKFLOWS_COPY.taken;
  return null;
}

/** A new workflow's first draft: one helper answering, handed back to Moe. Edit everything from here. */
export function newWorkflow(id: string): Record<string, unknown> {
  return {
    title: id.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()),
    tool: {
      name: id.replace(/-/g, "_"),
      description: "Say what this does and when Moe should use it.",
    },
    input: "question",
    mode: "turn",
    steps: [
      {
        id: "answer",
        block: "helper",
        helper: { brief: "Say what this helper does and how it works.", tools: ["search", "read"] },
      },
      { id: "back", block: "handoff", to: "moe", from: "$answer" },
    ],
  };
}

/**
 * G2: a new slides record's first draft, saved as a draft record (never offered until `draft` is taken off): the
 * fields the save check needs, to edit from here. An example starts from the file format of today's examples.
 */
export function newSlidesRecord(kind: DynamicKind, name: string): Record<string, unknown> {
  const title = name
    .replace(/^example-/, "")
    .replace(/-/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
  switch (kind) {
    case "slides:deck":
      return {
        id: name,
        name: title,
        when: "One line: who reads it and what they must decide.",
        sections: [
          { section: "bluf", required_from: 1 },
          { section: "sources", outside_count: true },
        ],
        examples: "sections",
        plan_sections: true,
        plan_lines: "",
        write_lines: "",
        look_lines: "",
        edit_style: "",
        draft: true,
      };
    case "slides:section":
      return {
        id: name,
        name: title,
        question: "The question this section answers.",
        pieces: ["findings"],
        draft: true,
      };
    case "slides:look":
      return {
        name: title,
        when: "One line: which decks this look suits.",
        tags: [],
        palette: {},
        kit: {},
        draft: true,
      };
    case "slides:piece":
      return {
        id: name,
        name: title,
        family: "text",
        role: "main",
        shows: "What it shows.",
        use_when: "When to use it.",
        shape: "claims",
        renderer: "kit:ss-card",
        draft: true,
      };
    default:
      return {
        text: [
          "---",
          `name: ${name}`,
          "description: What this slide shows.",
          "when: When to use it.",
          "words: 120-180",
          "ground: light",
          "---",
          `# ${title}`,
          "",
          "Why it works.",
          "",
          "```label",
          title,
          "```",
          "```title",
          "The slide's point as a sentence",
          "```",
          "```html",
          "<p>The body.</p>",
          "```",
          "```charts",
          "[]",
          "```",
          "```facts",
          '{"sources": [{"id": "A1", "title": "A source", "text": "The source text."}]}',
          "```",
        ].join("\n"),
        pieces: { main: "findings" },
        draft: true,
      };
  }
}

/** A new library skill's first draft. */
export function newSkill(): Record<string, unknown> {
  return {
    when: "One line: when a helper should use this skill.",
    body: "How to research this kind of question: where to look, what to check, what to leave out.",
    tags: [],
  };
}

type Step = { id?: unknown; block?: unknown; [k: string]: unknown };

/** The definition's steps, or null when it has no readable step list. */
export function stepsOf(value: unknown): Step[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const steps = (value as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return null;
  return steps.map((s) => (s && typeof s === "object" ? (s as Step) : { id: String(s) }));
}

const withSteps = (value: unknown, steps: Step[]): Record<string, unknown> => ({
  ...(value as Record<string, unknown>),
  steps,
});

/** One field of a step's small form: its path ("label", "helper.brief") and its value as text. */
export type StepField = {
  path: string;
  text: string;
  kind: "string" | "number" | "boolean" | "json";
};

const fieldOf = (path: string, v: unknown): StepField => ({
  path,
  kind:
    typeof v === "string"
      ? "string"
      : typeof v === "number"
        ? "number"
        : typeof v === "boolean"
          ? "boolean"
          : "json",
  text: typeof v === "string" ? v : JSON.stringify(v),
});

/**
 * A step's small form: every field but `id` and `block`, the helper's fields one by one. Scalars are plain text; lists
 * and objects are JSON. Nothing is validated here: a broken step saves and fails its draft run, as the JSON does.
 */
export function stepFields(step: Step): StepField[] {
  const out: StepField[] = [];
  for (const [k, v] of Object.entries(step)) {
    if (k === "id" || k === "block") continue;
    if (k === "helper" && v && typeof v === "object" && !Array.isArray(v))
      for (const [hk, hv] of Object.entries(v)) out.push(fieldOf(`helper.${hk}`, hv));
    else out.push(fieldOf(k, v));
  }
  return out;
}

/** The fields read back into the step: numbers and booleans as such, JSON parsed. Throws the path that does not read. */
export function applyStepFields(step: Step, fields: readonly StepField[]): Step {
  const next: Step = { ...step };
  const helper: Record<string, unknown> =
    step.helper && typeof step.helper === "object" ? { ...(step.helper as object) } : {};
  for (const f of fields) {
    let v: unknown = f.text;
    if (f.kind === "number") v = f.text.trim() === "" ? f.text : Number(f.text);
    if (f.kind === "number" && Number.isNaN(v)) v = f.text;
    if (f.kind === "boolean") v = f.text.trim() === "true";
    if (f.kind === "json")
      try {
        v = JSON.parse(f.text);
      } catch {
        throw new Error(`${f.path} ${WORKFLOWS_COPY.badField}`);
      }
    if (f.path.startsWith("helper.")) helper[f.path.slice("helper.".length)] = v;
    else next[f.path] = v;
  }
  if (step.helper && typeof step.helper === "object") next.helper = helper;
  return next;
}

export function replaceStep(
  value: unknown,
  index: number,
  step: Step
): Record<string, unknown> | null {
  const steps = stepsOf(value);
  return steps && steps[index]
    ? withSteps(
        value,
        steps.map((s, i) => (i === index ? step : s))
      )
    : null;
}

/** The workflows Moe offers outside the bench (published, or the repo's default), with their live definitions. */
export function publishedWorkflows(
  rows: readonly ContentKeyRow[]
): { key: string; title: string; value: unknown }[] {
  return rowsOfKind(rows, "workflow").flatMap((r) => {
    const value = r.live ?? r.default;
    if (value === null || value === undefined) return [];
    const t = (value as { title?: unknown }).title;
    return [{ key: r.key, title: typeof t === "string" && t ? t : nameOfKey(r.key), value }];
  });
}

/** The registry nodes a workflow runs through: the runner, one node per block it uses, the library when it picks skills. */
export function workflowNodeIds(value: unknown): Set<string> {
  const ids = new Set<string>(["wf.runner"]);
  for (const s of stepsOf(value) ?? []) {
    if (typeof s.block !== "string") continue;
    ids.add(`wf.${s.block}`);
    const helper = s.helper as { skills?: unknown } | undefined;
    if (s.block === "fanout") ids.add("wf.helper");
    if (helper?.skills) ids.add("wf.library");
  }
  return ids;
}

/** A step id not yet used: `<block>`, then `<block>_2`, … */
function freeId(steps: readonly Step[], block: WorkflowBlock): string {
  const used = new Set(steps.map((s) => String(s.id)));
  if (!used.has(block)) return block;
  for (let n = 2; ; n++) if (!used.has(`${block}_${n}`)) return `${block}_${n}`;
}

/** A new step of `block`, wired to the step above it (or `$input`). Starting fields only: edit them in the JSON. */
export function stepTemplate(block: WorkflowBlock, steps: readonly Step[]): Step {
  const id = freeId(steps, block);
  const prev = steps.length ? `$${String(steps[steps.length - 1]!.id)}` : "$input";
  switch (block) {
    case "helper":
      return { id, block, in: [prev], helper: { brief: "Say what this helper does." } };
    case "fanout":
      return {
        id,
        block,
        over: `${prev}.items`,
        helper: { brief: "Say what each item's helper does.", tools: ["search", "read"] },
      };
    case "check":
      return { id, block, check: "citation", on: prev, mode: "flag" };
    case "merge":
      return { id, block, from: prev };
    case "handoff":
      return { id, block, to: "moe", from: prev };
    case "gate":
      return { id, block, shows: prev, items: `${prev}.items`, per_item_cents: 10 };
  }
}

export function addStep(value: unknown, block: WorkflowBlock): Record<string, unknown> | null {
  const steps = stepsOf(value);
  return steps ? withSteps(value, [...steps, stepTemplate(block, steps)]) : null;
}

export function removeStep(value: unknown, index: number): Record<string, unknown> | null {
  const steps = stepsOf(value);
  return steps
    ? withSteps(
        value,
        steps.filter((_, i) => i !== index)
      )
    : null;
}

export function moveStep(
  value: unknown,
  index: number,
  by: -1 | 1
): Record<string, unknown> | null {
  const steps = stepsOf(value);
  const to = index + by;
  if (!steps || to < 0 || to >= steps.length) return null;
  const next = [...steps];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return withSteps(value, next);
}

/** One tile of the workflow's map: a step, a fan-out drawn once with its "×N" badge. */
export type MapTile = { id: string; block: string; label: string; badge: string | null };

export function mapTiles(value: unknown): MapTile[] {
  return (stepsOf(value) ?? []).map((s) => {
    const block = typeof s.block === "string" ? s.block : "?";
    return {
      id: String(s.id ?? "?"),
      block,
      label: typeof s.label === "string" && s.label ? s.label : String(s.id ?? "?"),
      badge: block === "fanout" ? "×N" : null,
    };
  });
}

export const isBlock = (b: string): b is WorkflowBlock =>
  (WORKFLOW_BLOCKS as readonly string[]).includes(b);

/** A row's value as the step list reads it: the draft, else live, else the seed. */
export const valueOf = (row: ContentKeyRow): unknown => currentValue(row);
