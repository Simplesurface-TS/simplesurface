/**
 * The skill library: research skills as bench content (`library:<name>`, shared moe/workflow.ts LibraryEntrySchema).
 * The bench ADDS one by saving a draft under a new name; it is tried in the docked chat and evals, then published,
 * versioned and rolled back like any key. No code.
 *
 * A helper's skills are a fixed list, or picked by a model from the entries' "when to use" lines alone (progressive
 * disclosure, as the design kit's block skills): only the picked bodies load into the helper's brief. Skills are
 * guidance for the helper. They are never a mode or a type, and the analyst is never asked to pick one.
 */
import { LibraryEntrySchema, type HelperSkills, type LibraryEntry } from "@simplesurface/shared";
import { chatJSON, type CallResult } from "../moe-next/llm.js";
import type { ModelKey } from "../moe-next/models.js";
import { dynamicKeys, dynamicValue } from "../moe-content/store.js";
import { num } from "./wires.js";
import { wfCopy, wfSetting } from "./keys.js";

export type LibrarySkill = LibraryEntry & { name: string };

/** One entry in the current content scope (draft, live, or repo seed), or null when absent or unreadable. */
export function librarySkill(name: string): LibrarySkill | null {
  const r = LibraryEntrySchema.safeParse(dynamicValue(`library:${name}`));
  return r.success ? { ...r.data, name } : null;
}

/** Every readable entry in the current content scope, by name. */
export function libraryList(): LibrarySkill[] {
  return dynamicKeys("library:")
    .map((k) => librarySkill(k.slice("library:".length)))
    .filter((e): e is LibrarySkill => !!e);
}

export type SkillPick = {
  /** The entries loaded, in order. */
  skills: LibrarySkill[];
  /** Names asked for that are not in the library (a fixed list naming a missing entry). */
  missing: string[];
  /** The picker's call, when the model picked. */
  call?: CallResult;
  /** What the picker was shown: the candidates' names. */
  offered?: string[];
};

/**
 * The helper's skills. A fixed list loads as named. `{pick: "model"}` shows the picker model the task and the
 * candidates' "when" lines (only those with one of `tags`, when given) and loads the bodies of what it picks.
 */
export async function pickSkills(
  spec: HelperSkills | undefined,
  task: string,
  opts: { model: ModelKey; signal: AbortSignal }
): Promise<SkillPick> {
  if (!spec) return { skills: [], missing: [] };
  if (Array.isArray(spec)) {
    const skills: LibrarySkill[] = [];
    const missing: string[] = [];
    for (const n of spec) {
      const e = librarySkill(n);
      if (e) skills.push(e);
      else missing.push(n);
    }
    return { skills, missing };
  }
  const tags = spec.tags?.length ? new Set(spec.tags) : null;
  const pool = libraryList().filter((e) => !tags || e.tags?.some((t) => tags.has(t)));
  if (!pool.length) return { skills: [], missing: [], offered: [] };
  const atMost = Math.max(1, Math.round(num(spec.at_most, () => wfSetting("library.at_most"))));
  const listing = pool.map((e) => `- ${e.name}: ${e.when}`).join("\n");
  const { data, calls } = await chatJSON<{ skills: string[] }>({
    model: opts.model,
    messages: [
      { role: "system", content: wfCopy("LIBRARY_PICKER", { n: atMost }, "prompt") },
      { role: "user", content: `Task:\n${task.slice(0, 6_000)}\n\nSkills:\n${listing}` },
    ],
    maxTokens: 400,
    lane: "helpers",
    signal: opts.signal,
  });
  const byName = new Map(pool.map((e) => [e.name, e]));
  const picked = (Array.isArray(data.skills) ? data.skills : [])
    .filter((n): n is string => typeof n === "string" && byName.has(n))
    .slice(0, atMost);
  return {
    skills: [...new Set(picked)].map((n) => byName.get(n)!),
    missing: [],
    call: calls[calls.length - 1],
    offered: pool.map((e) => e.name),
  };
}

/** The skills' bodies as they join the helper's brief. */
export function skillsBrief(skills: readonly LibrarySkill[]): string {
  if (!skills.length) return "";
  return [
    "RESEARCH SKILLS (guidance for how to work; follow what fits the task)",
    ...skills.map((s) => `## ${s.name}\n${s.body.trim()}`),
  ].join("\n\n");
}
