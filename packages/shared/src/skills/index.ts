/**
 * The product's skill loader: Agent Skills folders (agentskills.io), one `SKILL.md` each, with a
 * YAML frontmatter (`name`, `description`, optional `metadata` string map) and a markdown body.
 * Code decides which descriptions and which bodies go into a model call (progressive disclosure
 * done by code, DESIGN-LIBRARY §10); this module only reads and checks the files.
 *
 * Server-side only: `loadSkills` reads through the file system it is given (Node's
 * `fs/promises` on the server; a map in tests), so this package keeps no Node dependency.
 * `parseSkill` is pure.
 *
 *   const skills = await loadSkills("packages/shared/skills/design", nodeFs);
 */

export interface Skill {
  /** The folder's name, which `name` must match. */
  folder: string;
  name: string;
  description: string;
  /** Optional string-to-string map (`level`, `block`, `report_type`, `version`, …). */
  metadata: Record<string, string>;
  /** The markdown after the frontmatter. */
  body: string;
  /** Characters ÷ 4, a rough token count ("about"). */
  descriptionTokens: number;
  bodyTokens: number;
  /** What breaks the format's rules (name, description); empty when none. */
  problems: string[];
}

/** A rough token count: characters ÷ 4 (no tokenizer offline; expect ±15%). */
export const aboutTokens = (text: string) => Math.round(text.length / 4);

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function unquote(v: string): string {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    const inner = t.slice(1, -1);
    return t.startsWith('"')
      ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\")
      : inner.replace(/''/g, "'");
  }
  return t;
}

/**
 * The frontmatter's keys: `key: value`, a quoted value, a block scalar (`key: >` or `key: |` with
 * indented lines), and one level of nesting (`metadata:` with indented `key: value` lines).
 * That is all the skill format uses.
 */
export function parseFrontmatter(yaml: string): Record<string, string | Record<string, string>> {
  const out: Record<string, string | Record<string, string>> = {};
  const lines = yaml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, rest] = m as unknown as [string, string, string];
    if (rest === ">" || rest === "|" || rest === ">-" || rest === "|-") {
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]!) || !lines[i + 1]!.trim()))
        block.push(lines[++i]!.trim());
      out[key] = rest.startsWith(">")
        ? block.join(" ").replace(/\s+/g, " ").trim()
        : block.join("\n").trim();
      continue;
    }
    if (rest === "") {
      const map: Record<string, string> = {};
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) {
        const sub = /^\s+([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[++i]!);
        if (sub) map[sub[1]!] = unquote(sub[2]!);
      }
      out[key] = map;
      continue;
    }
    out[key] = unquote(rest);
  }
  return out;
}

/** One SKILL.md read: frontmatter, body, token estimates and any rule it breaks. */
export function parseSkill(text: string, folder = ""): Skill {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(src);
  const front = m ? parseFrontmatter(m[1]!) : {};
  const body = (m ? m[2]! : src).trim();
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const name = str(front.name);
  const description = str(front.description);
  const metadata = typeof front.metadata === "object" && front.metadata ? front.metadata : {};
  const problems: string[] = [];
  if (!m) problems.push("no frontmatter");
  if (!name) problems.push("no name");
  else {
    if (name.length > 64 || !NAME.test(name))
      problems.push("name is not 1-64 lowercase letters, digits and single hyphens");
    if (folder && name !== folder)
      problems.push(`name "${name}" does not match its folder "${folder}"`);
  }
  if (!description) problems.push("no description");
  else if (description.length > 1024) problems.push("description is over 1,024 characters");
  return {
    folder,
    name,
    description,
    metadata,
    body,
    descriptionTokens: aboutTokens(description),
    bodyTokens: aboutTokens(body),
    problems,
  };
}

/**
 * Where the skills root (this package's `skills/` folder) may sit, from any directory above the
 * code that loads it: the repository, the installed package, or a folder copied beside the app.
 */
export const SKILLS_ROOT_PLACES = [
  "packages/shared/skills",
  "node_modules/@simplesurface/shared/skills",
  "skills",
] as const;

/**
 * The skills root: walking up from `start`, the first place (SKILLS_ROOT_PLACES, in that order at
 * each level) that holds `marker` (a path under the root, e.g. "design/reading-standard/SKILL.md",
 * so an unrelated `skills` folder is passed over). Null when none does. `exists` is the caller's
 * file system (Node's existsSync on the server), so this package keeps no Node dependency.
 *
 *   locally  apps/api/src/design (tsx) or apps/api/dist/design → <repo>/…/skills
 *   image    /app/dist/design → /app/packages/shared/skills (apps/api/Dockerfile copies it there)
 */
export function findSkillsRoot(
  start: string,
  exists: (path: string) => boolean,
  marker = ""
): string | null {
  let dir = start.replace(/[\\/]+$/, "");
  for (;;) {
    for (const place of SKILLS_ROOT_PLACES) {
      const root = `${dir}/${place}`;
      if (exists(marker ? `${root}/${marker}` : root)) return root;
    }
    const up = dir.replace(/[\\/][^\\/]*$/, "");
    if (!up || up === dir) return null;
    dir = up;
  }
}

/** The file system `loadSkills` reads through. */
export interface SkillFs {
  /** Folder names directly under `dir` (an empty list when `dir` does not exist). */
  listDirs(dir: string): Promise<string[]>;
  /** A file's text, or null when it does not exist. */
  readText(path: string): Promise<string | null>;
}

/** Every `<root>/<folder>/SKILL.md`, parsed, in folder order. */
export async function loadSkills(root: string, fs: SkillFs): Promise<Skill[]> {
  const dirs = (await fs.listDirs(root)).sort();
  const out: Skill[] = [];
  for (const d of dirs) {
    const text = await fs.readText(`${root.replace(/[\\/]+$/, "")}/${d}/SKILL.md`);
    if (text !== null) out.push(parseSkill(text, d));
  }
  return out;
}
