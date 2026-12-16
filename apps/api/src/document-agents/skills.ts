/**
 * A document sub-agent's files: its `AGENT.md` (name, description, model, tools in `metadata`, and a role under 150
 * words as the body) and the skills beside it, one `SKILL.md` per folder (DOC-ENGINE.md §1 opinion 6).
 *
 *   packages/shared/skills/<folder>/AGENT.md
 *   packages/shared/skills/<folder>/<skill>/SKILL.md
 *
 * Found with the shared loader (`findSkillsRoot` walking up from this file: the repository locally, the copied
 * `packages/shared/skills` in the API image) or `DOCUMENT_SKILLS_DIR`. Read once per process. A kit that breaks the
 * format throws before any model call, so a broken prompt surface never reaches a model or costs anything.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findSkillsRoot, loadSkills, parseSkill, type Skill } from "@simplesurface/shared/skills";
import { contentKeyMeta } from "@simplesurface/shared";
import { defineText, derive } from "../moe-content/store.js";

export type AgentKit = {
  folder: string;
  /** AGENT.md: `name`, `description`, `metadata.model`, `metadata.tools`; the body is the role. */
  agent: Skill;
  skills: Skill[];
};

/** Every kit's folder holds an AGENT.md; this one is checked to find the root. */
const MARKER = "word/AGENT.md";

export function skillsRoot(
  from: string = dirname(fileURLToPath(import.meta.url)),
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (env.DOCUMENT_SKILLS_DIR) return resolve(env.DOCUMENT_SKILLS_DIR);
  return findSkillsRoot(resolve(from), existsSync, MARKER);
}

const nodeFs = {
  listDirs: async (dir: string) => {
    try {
      return (await readdir(dir, { withFileTypes: true }))
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch {
      return [];
    }
  },
  readText: async (file: string) => {
    try {
      return await readFile(file, "utf8");
    } catch {
      return null;
    }
  },
};

/** Reads one kit. Throws when AGENT.md is missing or any file breaks the skill format. */
export async function readAgentKit(root: string, folder: string): Promise<AgentKit> {
  const dir = join(root, folder);
  const text = await nodeFs.readText(join(dir, "AGENT.md"));
  if (text === null) throw new Error(`No AGENT.md in ${dir}`);
  const agent = parseSkill(text);
  const skills = await loadSkills(dir, nodeFs);
  const broken = [agent, ...skills].filter((s) => s.problems.length);
  if (broken.length)
    throw new Error(
      `The ${folder} agent's files break the format: ${broken
        .map((s) => `${s.folder || "AGENT.md"} (${s.problems.join("; ")})`)
        .join(", ")}`
    );
  return { folder, agent, skills };
}

/**
 * The kits whose files are content-store keys (`skill:<folder>/<file>`, moe-content/store.ts). Read from disk once, at
 * load: the files are the store's defaults, and a request reads each one as its content scope resolves it. `slides` holds
 * the simpleslides example slides (simpleslides/examples.ts).
 */
const STORE_KITS = ["design", "report", "word", "slides"] as const;

/** One kit's files as read at load: its folder names (sorted), and each file's text or its store getter. */
type KitFiles = { dirs: string[]; files: Map<string, () => string | null> };

function loadKitFiles(root: string, folder: string): KitFiles {
  const dir = join(root, folder);
  let dirs: string[] = [];
  try {
    dirs = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch {
    dirs = [];
  }
  const files = new Map<string, () => string | null>();
  for (const rel of ["AGENT.md", ...dirs.map((d) => `${d}/SKILL.md`)]) {
    let text: string | null = null;
    try {
      text = readFileSync(join(dir, rel), "utf8");
    } catch {
      text = null;
    }
    const key = `skill:${folder}/${rel}`;
    if (text !== null && contentKeyMeta(key)) {
      const get = defineText(key, text);
      files.set(rel, get);
    } else files.set(rel, () => text);
  }
  return { dirs, files };
}

const LOAD_ROOT = skillsRoot();
const KIT_FILES = new Map<string, KitFiles>(
  LOAD_ROOT ? STORE_KITS.map((f) => [f, loadKitFiles(LOAD_ROOT, f)]) : []
);

/** The kit from its files as the scope resolves them: the same checks and order as readAgentKit (loadSkills). */
function kitFromFiles(folder: string, k: KitFiles): AgentKit {
  const text = k.files.get("AGENT.md")?.() ?? null;
  if (text === null) throw new Error(`No AGENT.md in ${join(LOAD_ROOT ?? "", folder)}`);
  const agent = parseSkill(text);
  const skills: Skill[] = [];
  for (const d of k.dirs) {
    const t = k.files.get(`${d}/SKILL.md`)?.() ?? null;
    if (t !== null) skills.push(parseSkill(t, d));
  }
  const broken = [agent, ...skills].filter((s) => s.problems.length);
  if (broken.length)
    throw new Error(
      `The ${folder} agent's files break the format: ${broken
        .map((s) => `${s.folder || "AGENT.md"} (${s.problems.join("; ")})`)
        .join(", ")}`
    );
  return { folder, agent, skills };
}

const cache = new Map<string, Promise<AgentKit>>();

/**
 * The kit in `<skills root>/<folder>`. The design, report and word kits are parsed once per version of their files in
 * the request's content scope (derive); any other kit is read once per process (a failed read is retried next time).
 */
export function agentKit(folder: string): Promise<AgentKit> {
  const files = KIT_FILES.get(folder);
  if (files) {
    const keys = [...files.files.keys()]
      .map((rel) => `skill:${folder}/${rel}`)
      .filter((k) => contentKeyMeta(k));
    try {
      return Promise.resolve(derive(`agentKit:${folder}`, keys, () => kitFromFiles(folder, files)));
    } catch (err) {
      return Promise.reject(err);
    }
  }
  let kit = cache.get(folder);
  if (!kit) {
    const root = skillsRoot();
    kit = root
      ? readAgentKit(root, folder)
      : Promise.reject(
          new Error("The document agents' skills were not found (packages/shared/skills)")
        );
    cache.set(folder, kit);
    kit.catch(() => cache.delete(folder));
  }
  return kit;
}

/**
 * A store kit's folders (sorted), as read at load: the slides kit (simpleslides step B) has no AGENT.md, only its example
 * folders, so it is read through these and kitFileText, never agentKit.
 */
export function kitDirs(folder: string): readonly string[] {
  return KIT_FILES.get(folder)?.dirs ?? [];
}

/**
 * One kit file's text as the request's content scope resolves it (a draft on the bench, the published value, or the
 * repo file), read synchronously: for code that uses a file as data rather than as a prompt (the slide theme,
 * slide-maker/theme.ts). Null when the kit or the file is not there.
 */
export function kitFileText(folder: string, rel: string): string | null {
  return KIT_FILES.get(folder)?.files.get(rel)?.() ?? null;
}
