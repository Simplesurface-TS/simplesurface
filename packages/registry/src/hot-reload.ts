import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import type { Registry } from "./registry.js";
import type { RegistryLogger } from "./types.js";

export interface WatcherHandle {
  close: () => Promise<void>;
  /** Exposed for tests — poll to await "initial scan done". */
  ready: Promise<void>;
}

interface StartWatcherOptions {
  registry: Registry;
  personasDir: string;
  toolsDir: string;
  logger?: RegistryLogger;
}

/**
 * Dev-only file watcher. Production calls registry.loadAll() at boot
 * and never reloads — a hot file swap in prod would be a deploy
 * smell, not a feature.
 *
 * On `change` the corresponding reload method is called; the
 * registry validates the new content and swaps atomically. On `add`
 * we also reload (a newly-created file should appear without a
 * server restart). On `unlink` we drop the entry.
 */
export function startWatcher(opts: StartWatcherOptions): WatcherHandle {
  const { registry, personasDir, toolsDir } = opts;
  const logger = opts.logger ?? defaultLogger;

  // Pass directories (not globs) to chokidar because glob strings with
  // Windows-style backslashes fail to match on Windows; directory
  // watches + extension filtering in handlers is portable.
  const watcher: FSWatcher = chokidar.watch([personasDir, toolsDir], {
    ignoreInitial: true,
    depth: 0,
    awaitWriteFinish: {
      // Many editors write-then-rename, producing a burst of events.
      // Waiting for the file to settle avoids reloading an empty
      // temp-state during the save.
      stabilityThreshold: 100,
      pollInterval: 50,
    },
  });

  const isInPersonasDir = (abs: string) => isAncestor(personasDir, abs);
  const isInToolsDir = (abs: string) => isAncestor(toolsDir, abs);
  const isTool = (abs: string) => /\.(ts|js|mjs|cjs)$/.test(abs) && !abs.endsWith(".d.ts");
  const isPersona = (abs: string) => abs.endsWith(".md");

  const route = (filePath: string, action: "add" | "change" | "unlink") => {
    const abs = path.resolve(filePath);
    if (isInPersonasDir(abs) && isPersona(abs)) {
      if (action === "unlink") registry.removeByPath(abs);
      else void registry.reloadPersona(abs);
      return;
    }
    if (isInToolsDir(abs) && isTool(abs)) {
      if (action === "unlink") registry.removeByPath(abs);
      else void registry.reloadTool(abs);
      return;
    }
    // Non-matching extension inside a watched dir; ignore silently.
  };

  watcher.on("add", (p) => route(p, "add"));
  watcher.on("change", (p) => route(p, "change"));
  watcher.on("unlink", (p) => route(p, "unlink"));
  watcher.on("error", (err) => {
    logger.warn(`[registry] watcher error`, { error: (err as Error).message });
  });

  const ready = new Promise<void>((resolve) => watcher.once("ready", () => resolve()));

  return {
    close: () => watcher.close(),
    ready,
  };
}

function isAncestor(dir: string, candidate: string): boolean {
  const rel = path.relative(dir, candidate);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

const defaultLogger: RegistryLogger = {
  info: (msg, meta) => console.log(msg, meta ?? ""),
  warn: (msg, meta) => console.warn(msg, meta ?? ""),
  error: (msg, meta) => console.error(msg, meta ?? ""),
};
