// Deep research's bench content, registered in one place. Every one is a content-store key (metadata:
// packages/shared/src/moe/quickwins/deep-research.ts; the library entry is a dynamic `library:` key); the repo files
// and constants here are the defaults, so an empty store runs exactly this.
//
// The section recipe as content (engine-launch-scope.md §3, §6.1): what used to be GPT-Researcher's fixed recipe and
// the research loop's section_prompt (services/research-loop/loop.py) is now:
//   - two helper briefs, the job only: skill:wf/deep-research/outline/SKILL.md, …/section-writer/SKILL.md, read by
//     L2's Helper as TextRefs from the workflow definition (no front matter: the whole file is the brief);
//   - the research know-how as a library entry, library:research-coverage, which the helpers pick by its `when` line;
//   - gather's search writer: its skill, task and model per tier (queries.ts).
// Nothing here checks content; the draft → evals step does (feedback: guidance, not hard-coded checks).
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { skillsRoot } from "../document-agents/skills.js";
import { defineDynamic, defineModel, defineText, fill } from "../moe-content/store.js";
import { TIERS, type ModelKey, type Tier } from "../moe-next/models.js";

// ---------------------------------------------------------------- skills

/** The skill files, by key; the key is the file's path under packages/shared/skills. */
export const DEEP_SKILL_KEYS = {
  /** The outline helper's brief (L2 Helper `brief`). */
  outline: "skill:wf/deep-research/outline/SKILL.md",
  /** gather's search writer. */
  queries: "skill:wf/deep-research/sub-queries/SKILL.md",
  /** A section helper's brief (L2 Helper `brief`). */
  write: "skill:wf/deep-research/section-writer/SKILL.md",
} as const;
export type DeepSkill = keyof typeof DEEP_SKILL_KEYS;

function readSkillFile(path: string): string {
  const root = skillsRoot();
  if (!root) throw new Error("The skills folder was not found (packages/shared/skills)");
  return readFileSync(join(root, path), "utf8");
}

const SKILLS = Object.fromEntries(
  (Object.entries(DEEP_SKILL_KEYS) as [DeepSkill, string][]).map(([k, key]) => [
    k,
    defineText(key, readSkillFile(key.slice("skill:".length))),
  ])
) as Record<DeepSkill, () => string>;

/** A skill file as the request's content scope has it, whole. */
export const deepSkill = (k: DeepSkill): string => SKILLS[k]();

/** A skill file's body: the text after its front matter, if it has any. */
export function skillBody(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return (m ? text.slice(m[0].length) : text).trim();
}

// ---------------------------------------------------------------- the library's starter entry

/**
 * A library entry from a SKILL.md file: its front matter's `description` is the `when` line (what a picker reads), its
 * comma-separated `tags` the tags, the rest the body. One generic starter skill ships (CEO, 22 Oct); topic skills
 * are added on the bench.
 */
export function libraryEntryOf(file: string): { when: string; body: string; tags?: string[] } {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(file)?.[1] ?? "";
  const when = /^description:\s*(.+)$/m.exec(front)?.[1]?.trim() ?? "";
  const tags = /^\s*tags:\s*"?([^"\n]*)"?\s*$/m
    .exec(front)?.[1]
    ?.split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  return { when, body: skillBody(file), ...(tags?.length ? { tags } : {}) };
}

export const COVERAGE_LIBRARY_KEY = "library:research-coverage";
defineDynamic(
  COVERAGE_LIBRARY_KEY,
  libraryEntryOf(readSkillFile("library/research-coverage/SKILL.md"))
);

// ---------------------------------------------------------------- the search writer's model and task

/**
 * gather's search writer runs on its own model per tier (`model:deep.queries.<tier>`), default the tier's planner. The
 * outline and section helpers' models are their workflow steps' `model` (L2's Helper: a tier role or a model key).
 */
const QUERY_MODEL: Record<Tier, () => ModelKey> = {
  casual: defineModel<ModelKey>("model:deep.queries.casual", TIERS.casual.models.planner),
  serious: defineModel<ModelKey>("model:deep.queries.serious", TIERS.serious.models.planner),
};
export const queriesModel = (tier: Tier): ModelKey => QUERY_MODEL[tier]();

/** What the search writer is handed inside a gather call. */
export const QUERIES_TASK = defineText(
  "prompt:wf.deep-research.QUERIES_TASK",
  [
    "<query>{{query}}</query>",
    "<focus>{{focus}}</focus>",
    "The first search found:",
    "{{found}}",
    "Write {{count}} more searches. Today is {{today}}.",
  ].join("\n")
);

/** Today, as the tasks write it ("22 October 2026"). */
export const todayWords = (now = new Date()): string =>
  now.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

export { fill };
