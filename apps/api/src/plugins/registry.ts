import fp from "fastify-plugin";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  loadRegistry,
  startWatcher,
  type Registry,
  type RegistryLogger,
  type WatcherHandle,
} from "@simplesurface/registry";
import { timingSafeEqualStr } from "../lib/timing-safe-compare.js";

/**
 * Register the personas/tools registry on the Fastify instance.
 *
 * Boot behaviour:
 *  - scan `<api-root>/personas/` and `<api-root>/registry-tools/`
 *  - production: any malformed file throws, Cloud Run restarts the
 *    container, CI catches the regression before it ships
 *  - development: malformed files log a warning and are skipped
 *  - dev also starts a chokidar watcher that reloads per file change
 *
 * Sprint 42 — `personas/` and `registry-tools/` now live INSIDE the
 * api workspace package (`apps/api/src/`) so `pnpm --filter @simplesurface/api
 * deploy --prod` ships them in the runtime image. The plugin resolves
 * the api root from this file's own `import.meta.url` — works in dev
 * (apps/api/src/plugins → apps/api/src) and prod (apps/api/dist/plugins
 * → apps/api/dist) without any CWD walks or env-var switches. The old
 * `findRepoRoot` walker (which looked for `pnpm-workspace.yaml +
 * personas/ + tools/` at repo root) is gone — that layout no longer
 * exists.
 *
 * Sprint 16 §3.3 rename note: `skills/` → `personas/` directory.
 * "Persona" = Moe-internal system-prompt fragment (this thing);
 * "Skill" = analyst-facing typed callable workflow (apps/api/src/skills/).
 */

declare module "fastify" {
  interface FastifyInstance {
    registry: Registry;
    requireInternalToken: (request: FastifyRequest, reply: FastifyReply) => Promise<void> | void;
  }
}

export interface RegistryPluginOptions {
  /** Absolute path to the api package root (the dir containing personas/ + registry-tools/). Defaults to an auto-detected one. */
  apiRoot?: string;
}

async function registryPlugin(
  fastify: FastifyInstance,
  opts: RegistryPluginOptions
): Promise<void> {
  const apiRoot = opts.apiRoot ?? findApiRoot();
  const personasDir = path.join(apiRoot, "personas");
  const toolsDir = path.join(apiRoot, "registry-tools");
  const isProd = process.env.NODE_ENV === "production";

  const logger: RegistryLogger = {
    info: (msg, meta) => fastify.log.info(meta ?? {}, msg),
    warn: (msg, meta) => fastify.log.warn(meta ?? {}, msg),
    error: (msg, meta) => fastify.log.error(meta ?? {}, msg),
  };

  const registry = await loadRegistry({
    personasDir,
    toolsDir,
    mode: isProd ? "production" : "development",
    logger,
  });

  const { personas, tools } = registry.size();
  fastify.log.info(
    { personas, tools, personasDir, toolsDir },
    `[registry] loaded ${personas} personas, ${tools} tools from ${apiRoot}`
  );
  fastify.log.info(
    {
      personaNames: registry.listPersonas().map((p) => p.name),
      toolNames: registry.listTools().map((t) => t.name),
    },
    `[registry] entries: personas=${registry
      .listPersonas()
      .map((p) => p.name)
      .join(",")} tools=${registry
      .listTools()
      .map((t) => t.name)
      .join(",")}`
  );

  // Fail-closed boot guard (2026-06-18 prod-down RCA). The Moe
  // orchestrator loads the `moe-analyst` persona on EVERY run; if the
  // build ships no personas (e.g. the dist/personas asset-copy step in
  // copy-skill-assets.mjs regresses, as it did when #492 deleted it),
  // the run throws PersonaNotFoundError AFTER the SSE stream has opened
  // and hangs silently — invisible to /health, /ready, and e2e. In
  // production, refuse to boot a build that would hang every run:
  // Cloud Run then keeps the prior healthy revision and the breakage is
  // visible at deploy time instead of to users. Dev/test never trip it.
  if (isProd && !registry.listPersonas().some((p) => p.name === "moe-analyst")) {
    throw new Error(
      `[registry] FATAL: required persona "moe-analyst" not loaded in production ` +
        `(${personas} personas found in ${personasDir}). Refusing to boot a build that ` +
        `would hang every Moe run — check the dist/personas asset-copy build step.`
    );
  }

  fastify.decorate("registry", registry);

  // Dev-only: watch for file changes so authors see edits without
  // restarting the server. Production boots once and never reloads.
  let watcher: WatcherHandle | undefined;
  if (!isProd) {
    watcher = startWatcher({
      registry,
      personasDir,
      toolsDir,
      logger,
    });
    fastify.log.info({ personasDir, toolsDir }, "[registry] hot-reload watcher started");
  }

  fastify.addHook("onClose", async () => {
    if (watcher) await watcher.close();
  });

  // Shared-secret gate for the /internal/registry/* debug routes.
  // Matches the production deploy pattern where internal routes are
  // only reachable from operator tooling carrying a secret header —
  // never exposed to end users, so a single gate is sufficient.
  fastify.decorate("requireInternalToken", async (request: FastifyRequest, reply: FastifyReply) => {
    const expected = process.env.INTERNAL_API_TOKEN;
    if (!expected) {
      // Fail closed: missing env var means the gate was never
      // configured. Production deploys MUST set this; dev can too.
      return reply.status(503).send({ error: "internal_api_token_unset" });
    }
    const provided = request.headers["x-internal-token"];
    if (typeof provided !== "string" || !timingSafeEqualStr(provided, expected)) {
      return reply.status(401).send({ error: "unauthorized" });
    }
  });
}

/**
 * Resolve the api package's root directory from this file's own
 * location. Works in dev (apps/api/src/plugins → apps/api/src) and
 * prod (apps/api/dist/plugins → apps/api/dist) without env-var
 * switches or CWD walks. Replaces the pre-Sprint-42 findRepoRoot
 * which walked up from CWD looking for pnpm-workspace.yaml +
 * personas/ + tools/ at the repo root — a layout that no longer
 * exists since Sprint 42 moved those directories into apps/api/src/.
 */
function findApiRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // here = apps/api/src/plugins (dev) or apps/api/dist/plugins (prod)
  return path.resolve(here, "..");
}

export default fp(registryPlugin, { name: "registry" });
