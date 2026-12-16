import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import matter from "gray-matter";
import { RegistryLoadError } from "./errors.js";
import type { LoadOptions, Persona, RegistryLogger, Tool } from "./types.js";
import { personaFrontmatterSchema, toolManifestSchema } from "./validators.js";

/**
 * Result of a directory scan. Keeping errors alongside the loaded
 * entries lets the caller decide to abort (production) or log-and-
 * continue (development) without the loader needing to know the mode.
 */
export interface LoadResult<T> {
  entries: T[];
  errors: RegistryLoadError[];
}

const PERSONA_EXT = ".md";
/**
 * Accept both `.ts` (dev/test via tsx/vitest) and `.js` (compiled
 * output). Shipping production from tsc output is a downstream-sprint
 * concern — for now the loader is agnostic so both work.
 */
const TOOL_EXTS = new Set([".ts", ".js", ".mjs", ".cjs"]);

/**
 * Filename stems we never want to treat as a loadable tool. Keeping
 * this tight because the tools/ directory is authored code and we
 * don't want a stray `index.ts` or test fixture to be interpreted as
 * a registered tool.
 */
const TOOL_FILENAME_IGNORE = new Set(["index.ts", "index.js"]);

export async function loadPersonasFromDir(
  dir: string,
  logger: RegistryLogger
): Promise<LoadResult<Persona>> {
  const entries: Persona[] = [];
  const errors: RegistryLoadError[] = [];

  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch (err) {
    // Missing dir = zero personas. Not an error at this layer — the
    // caller decides whether zero-personas is acceptable.
    logger.warn(`[registry] personas directory not readable`, {
      dir,
      error: (err as Error).message,
    });
    return { entries, errors };
  }

  for (const file of files) {
    if (!file.endsWith(PERSONA_EXT)) continue;
    const absPath = path.resolve(dir, file);
    try {
      const persona = await loadPersonaFile(absPath);
      entries.push(persona);
    } catch (err) {
      errors.push(toLoadError(err, absPath, "failed to load persona"));
    }
  }

  return { entries, errors };
}

export async function loadToolsFromDir(
  dir: string,
  logger: RegistryLogger
): Promise<LoadResult<Tool>> {
  const entries: Tool[] = [];
  const errors: RegistryLoadError[] = [];

  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch (err) {
    logger.warn(`[registry] tools directory not readable`, {
      dir,
      error: (err as Error).message,
    });
    return { entries, errors };
  }

  for (const file of files) {
    const ext = path.extname(file);
    if (!TOOL_EXTS.has(ext)) continue;
    if (TOOL_FILENAME_IGNORE.has(file)) continue;
    if (file.endsWith(".d.ts") || file.endsWith(".test.ts")) continue;

    const absPath = path.resolve(dir, file);
    try {
      const tool = await loadToolFile(absPath);
      entries.push(tool);
    } catch (err) {
      errors.push(toLoadError(err, absPath, "failed to load tool"));
    }
  }

  return { entries, errors };
}

/**
 * Parse one persona .md file into a validated Persona object. Rejects
 * files whose filename stem doesn't match the frontmatter `name` so
 * humans scanning the directory can trust the URL == the identity.
 */
export async function loadPersonaFile(absPath: string): Promise<Persona> {
  const raw = await fs.readFile(absPath, "utf8");
  const parsed = matter(raw);
  const fm = personaFrontmatterSchema.parse(parsed.data);

  const stem = path.basename(absPath, PERSONA_EXT);
  if (stem !== fm.name) {
    throw new RegistryLoadError(
      `persona filename "${stem}" does not match frontmatter name "${fm.name}"`,
      absPath
    );
  }

  return {
    name: fm.name,
    description: fm.description,
    trigger_keywords: fm.trigger_keywords,
    allowed_tools: fm.allowed_tools,
    allowed_orgs: fm.allowed_orgs,
    systemPromptFragment: parsed.content.trim(),
    sourcePath: absPath,
  };
}

/**
 * Dynamically import a tool module and validate its default export
 * against the manifest schema. Bust the Node module cache on each
 * call so hot-reload picks up file edits.
 */
let cacheBustCounter = 0;

export async function loadToolFile(absPath: string): Promise<Tool> {
  const url = pathToFileURL(absPath).href;
  // Cache-busting query param forces re-evaluation on hot-reload.
  // Without it, Node's ESM loader happily returns the stale module.
  // Counter + timestamp combined so two reloads within the same ms
  // still get distinct URLs.
  const cacheBust = `${url}?t=${Date.now()}-${cacheBustCounter++}`;
  const mod = (await import(cacheBust)) as { default?: unknown };
  const manifest = mod.default;
  if (!manifest) {
    throw new RegistryLoadError(`tool module has no default export`, absPath);
  }
  const parsed = toolManifestSchema.parse(manifest);

  const stem = path.basename(absPath, path.extname(absPath));
  if (stem !== parsed.name) {
    throw new RegistryLoadError(
      `tool filename "${stem}" does not match manifest name "${parsed.name}"`,
      absPath
    );
  }

  return {
    name: parsed.name,
    description: parsed.description,
    schema: parsed.schema,
    execute: parsed.execute as Tool["execute"],
    metadata: parsed.metadata,
    sourcePath: absPath,
  };
}

function toLoadError(err: unknown, absPath: string, prefix: string): RegistryLoadError {
  if (err instanceof RegistryLoadError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  return new RegistryLoadError(`${prefix}: ${msg}`, absPath, err);
}

export async function scanDirectories(opts: LoadOptions): Promise<{
  personas: LoadResult<Persona>;
  tools: LoadResult<Tool>;
}> {
  const logger = opts.logger ?? consoleLogger;
  const [personas, tools] = await Promise.all([
    loadPersonasFromDir(opts.personasDir, logger),
    loadToolsFromDir(opts.toolsDir, logger),
  ]);
  return { personas, tools };
}

export const consoleLogger: RegistryLogger = {
  info: (msg, meta) => console.log(msg, meta ?? ""),
  warn: (msg, meta) => console.warn(msg, meta ?? ""),
  error: (msg, meta) => console.error(msg, meta ?? ""),
};
