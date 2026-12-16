import {
  PersonaNotAllowedError,
  PersonaNotFoundError,
  RegistryLoadError,
  ToolNotAllowedError,
  ToolNotFoundError,
} from "./errors.js";
import { loadPersonaFile, loadToolFile, scanDirectories } from "./loader.js";
import type {
  LoadOptions,
  Persona,
  PersonaContext,
  RegistryLogger,
  RegistryMode,
  Tool,
} from "./types.js";

/**
 * In-memory store of loaded personas + tools.
 *
 * Swappable atomically — `loadAll()` builds fresh Maps off to the
 * side and only replaces the live references once loading has
 * succeeded. Hot-reload handlers do the same per-file so a consumer
 * reading mid-swap never sees a half-loaded state.
 */
export class Registry {
  private personas = new Map<string, Persona>();
  private tools = new Map<string, Tool>();
  private mode: RegistryMode = "production";
  private opts: LoadOptions | null = null;
  private readonly logger: RegistryLogger;

  constructor(logger?: RegistryLogger) {
    this.logger = logger ?? defaultLogger;
  }

  /**
   * Filesystem scan of personas/ + tools/. Called once at boot; also
   * called by the hot-reload watcher when it can't tell whether a
   * single-file reload is safe (e.g. a rename).
   *
   * Error handling:
   *  - production: throws the first RegistryLoadError encountered.
   *  - development: logs each error and skips the bad file.
   */
  async loadAll(opts: LoadOptions): Promise<void> {
    this.opts = opts;
    this.mode = opts.mode ?? "production";
    const scanLogger = opts.logger ?? this.logger;

    const { personas, tools } = await scanDirectories(opts);

    if (this.mode === "production") {
      const firstErr = [...personas.errors, ...tools.errors][0];
      if (firstErr) throw firstErr;
    } else {
      for (const err of [...personas.errors, ...tools.errors]) {
        scanLogger.warn(`[registry] skipping malformed file`, {
          sourcePath: err.sourcePath,
          error: err.message,
        });
      }
    }

    const nextPersonas = new Map<string, Persona>();
    for (const persona of personas.entries) {
      if (nextPersonas.has(persona.name)) {
        const dup = new RegistryLoadError(
          `duplicate persona name "${persona.name}"`,
          persona.sourcePath
        );
        if (this.mode === "production") throw dup;
        scanLogger.warn(`[registry] ${dup.message}`);
        continue;
      }
      nextPersonas.set(persona.name, persona);
    }

    const nextTools = new Map<string, Tool>();
    for (const tool of tools.entries) {
      if (nextTools.has(tool.name)) {
        const dup = new RegistryLoadError(`duplicate tool name "${tool.name}"`, tool.sourcePath);
        if (this.mode === "production") throw dup;
        scanLogger.warn(`[registry] ${dup.message}`);
        continue;
      }
      nextTools.set(tool.name, tool);
    }

    this.personas = nextPersonas;
    this.tools = nextTools;
  }

  /**
   * List personas visible to the given org. `orgId` undefined returns
   * the full set — used by admin/debug paths, never by tenant code.
   */
  listPersonas(orgId?: string): Persona[] {
    const all = [...this.personas.values()];
    if (!orgId) return all;
    return all.filter((p) => isOrgAllowed(p, orgId));
  }

  /**
   * Fetch one persona, enforcing the policy gate when orgId is given.
   * Throws NotFound before NotAllowed so the caller doesn't leak
   * persona existence to unauthorized orgs via error-message inference.
   */
  getPersona(name: string, orgId?: string): Persona {
    const persona = this.personas.get(name);
    if (!persona) throw new PersonaNotFoundError(name);
    if (orgId && !isOrgAllowed(persona, orgId)) {
      throw new PersonaNotAllowedError(name, orgId);
    }
    return persona;
  }

  /**
   * List tools, optionally filtered to the ones a specific persona is
   * allowed to invoke. When `personaName` is given, this is the exact
   * set the persona will be able to fetch via `getTool()`.
   */
  listTools(personaName?: string): Tool[] {
    const all = [...this.tools.values()];
    if (!personaName) return all;
    const persona = this.personas.get(personaName);
    if (!persona) return [];
    const allowed = new Set(persona.allowed_tools);
    return all.filter((t) => allowed.has(t.name));
  }

  /**
   * Fetch one tool, enforcing the owning persona's allowed_tools gate.
   * Throws ToolNotFoundError before ToolNotAllowedError so the same
   * principle as getPersona() applies: a caller trying `web-search`
   * when it doesn't exist at all gets a NotFound, not a leak about
   * which tools other personas happen to have.
   */
  getTool(name: string, context: PersonaContext): Tool {
    const tool = this.tools.get(name);
    if (!tool) throw new ToolNotFoundError(name);
    const persona = this.personas.get(context.personaName);
    if (!persona) throw new PersonaNotFoundError(context.personaName);
    if (!persona.allowed_tools.includes(name)) {
      throw new ToolNotAllowedError(name, context.personaName);
    }
    return tool;
  }

  /**
   * List tools whose name is in an explicit allow-list — the allowlist-keyed
   * counterpart to `listTools(personaName)`. Used by the Agents runtime,
   * where the allowed-tool set is composed from a DB-defined agent rather
   * than a file-defined persona's `allowed_tools`.
   */
  listAllowedTools(allowed: readonly string[]): Tool[] {
    const allow = new Set(allowed);
    return [...this.tools.values()].filter((t) => allow.has(t.name));
  }

  /**
   * Fetch one tool, enforcing an explicit allow-list — the allowlist-keyed
   * counterpart to `getTool`. `label` names the caller in the not-allowed
   * error (an agent id, say). Throws ToolNotFoundError before
   * ToolNotAllowedError, the same leak-prevention ordering as `getTool`:
   * a caller asking for a tool that doesn't exist gets NotFound, not a
   * signal about which tools other callers happen to have.
   */
  getAllowedTool(name: string, allowed: readonly string[], label = "agent"): Tool {
    const tool = this.tools.get(name);
    if (!tool) throw new ToolNotFoundError(name);
    if (!allowed.includes(name)) {
      throw new ToolNotAllowedError(name, label);
    }
    return tool;
  }

  /** Registry-wide counts; boot log uses this. */
  size(): { personas: number; tools: number } {
    return { personas: this.personas.size, tools: this.tools.size };
  }

  /** Used by the hot-reload watcher to refresh one changed file. */
  async reloadPersona(absPath: string): Promise<void> {
    try {
      const persona = await loadPersonaFile(absPath);
      this.personas.set(persona.name, persona);
      this.logger.info(`[registry] persona reloaded`, {
        name: persona.name,
        sourcePath: absPath,
      });
    } catch (err) {
      this.handleHotReloadError(err, absPath, "persona");
    }
  }

  async reloadTool(absPath: string): Promise<void> {
    try {
      const tool = await loadToolFile(absPath);
      this.tools.set(tool.name, tool);
      this.logger.info(`[registry] tool reloaded`, { name: tool.name, sourcePath: absPath });
    } catch (err) {
      this.handleHotReloadError(err, absPath, "tool");
    }
  }

  /**
   * Drop entries loaded from the given path. Called when chokidar
   * emits unlink — we scan by name because the path-to-name mapping
   * is enforced at load time, but the path is what the watcher tells
   * us changed.
   */
  removeByPath(absPath: string): void {
    for (const [name, persona] of this.personas) {
      if (persona.sourcePath === absPath) {
        this.personas.delete(name);
        this.logger.info(`[registry] persona removed`, { name, sourcePath: absPath });
        return;
      }
    }
    for (const [name, tool] of this.tools) {
      if (tool.sourcePath === absPath) {
        this.tools.delete(name);
        this.logger.info(`[registry] tool removed`, { name, sourcePath: absPath });
        return;
      }
    }
  }

  /** Exposed for tests; returns the directory roots this registry watches. */
  getLoadOptions(): LoadOptions | null {
    return this.opts;
  }

  private handleHotReloadError(err: unknown, absPath: string, kind: "persona" | "tool"): void {
    // Hot-reload is dev-only in practice (we don't spawn watchers in
    // prod), so a reload error always logs-and-continues. If we ever
    // call reload in prod we'd rethink, but the Fastify plugin gates
    // watcher startup on NODE_ENV.
    const msg = err instanceof Error ? err.message : String(err);
    this.logger.warn(`[registry] ${kind} hot-reload failed`, {
      sourcePath: absPath,
      error: msg,
    });
  }
}

function isOrgAllowed(persona: Persona, orgId: string): boolean {
  if (persona.allowed_orgs === "*") return true;
  return persona.allowed_orgs.includes(orgId);
}

const defaultLogger: RegistryLogger = {
  info: (msg, meta) => console.log(msg, meta ?? ""),
  warn: (msg, meta) => console.warn(msg, meta ?? ""),
  error: (msg, meta) => console.error(msg, meta ?? ""),
};

/**
 * Convenience entry point used by the Fastify plugin — constructs a
 * Registry, runs loadAll(), and returns it ready to serve.
 */
export async function loadRegistry(opts: LoadOptions): Promise<Registry> {
  const reg = new Registry(opts.logger);
  await reg.loadAll(opts);
  return reg;
}
