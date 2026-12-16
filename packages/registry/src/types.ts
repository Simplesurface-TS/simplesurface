import type { z } from "zod";

/**
 * A loaded persona — markdown file at `personas/<name>.md` with YAML
 * frontmatter parsed into structured fields, plus the raw body text
 * that Moe injects into its system prompt when the persona is selected.
 *
 * Sprint 16 §3.3 rename note: this type was previously named `Skill`.
 * "Persona" is now the canonical name for Moe-internal system-prompt
 * fragments (the existing thing) so the new typed-callable thing in
 * `apps/api/src/skills/` can keep the `Skill` name without overload.
 * Persona = Moe persona; Skill = analyst-facing typed workflow.
 */
export interface Persona {
  /** Unique identifier (kebab- or snake-case); must match the filename stem. */
  name: string;
  /** One-line human-readable description; Moe reads it at persona-selection time. */
  description: string;
  /** Optional keywords that help Moe route a user intent to this persona. */
  trigger_keywords: string[];
  /** Tool names this persona is allowed to invoke. Policy gate. */
  allowed_tools: string[];
  /** Org IDs permitted to use this persona, or the literal "*" for all. */
  allowed_orgs: string[] | "*";
  /** Markdown body below the frontmatter — Moe's system-prompt fragment. */
  systemPromptFragment: string;
  /** Absolute path the persona was loaded from. Useful for debug + hot-reload. */
  sourcePath: string;
}

/**
 * Opaque DB client handle. The registry is framework-agnostic, so
 * we keep this `unknown` and let the calling app cast to its actual
 * client type (Drizzle `Database`, Prisma, etc.) inside each tool.
 */
export type DbClient = unknown;

/**
 * Runtime context passed to a tool's `execute()` function.
 *
 * Shape lifted from the Sprint-3 Moe orchestrator; every field is
 * either something at least one of the 11 Moe tools reads today or
 * a slot reserved for Sprint-4 work (BYOK credentials, cost routing,
 * cooperative cancellation). Only `logger` is required — tools
 * outside Moe that don't touch the DB or identity can leave the
 * rest empty.
 */
export interface ToolExecutionContext {
  /** Structured logger — prefer over console.*; Fastify's pino satisfies this. */
  logger: RegistryLogger;
  /** Opaque DB client; tools cast to their schema type. Drizzle for Moe. */
  db?: DbClient;
  /** Tenant identifier reserved for Sprint-4 billing/BYOK; not yet used by Moe tools. */
  orgId?: string;
  /** Workspace this run is scoped to — gates Drizzle queries + RLS. */
  workspaceId?: string;
  /**
   * The document the analyst EXPLICITLY put in scope this turn — an
   * @-Documents mention or an "Ask Moe about this doc" trigger. `read_document`
   * prefers this when the model calls it without an explicit `document_id`.
   */
  triggerDocumentId?: string;
  /**
   * The analyst's currently-open document tab, sent every turn as a silent
   * fallback. `read_document` uses it only when there's no explicit target
   * (no `document_id`, no `triggerDocumentId`) — so a read never silently
   * lands on the wrong (first-by-position) doc. Does NOT steer the model on
   * its own (unlike `triggerDocumentId`).
   */
  activeDocumentId?: string;
  /** Authenticated caller — passed to `withRLS` for row-level-security scoping. */
  userId?: string;
  /** Moe run/session ID so tools can correlate multi-turn state. */
  sessionId?: string;
  /** Per-HTTP-request ID from Fastify's `genReqId`; surfaces in logs. */
  requestId?: string;
  /** Cooperative cancellation — long-running tools should respect this. */
  abortSignal?: AbortSignal;
  /**
   * Per-service clients the orchestrator initialised (Tavily, Firecrawl,
   * GCS Storage, etc.). Opaque to the registry so the package doesn't
   * take a dep on every integration; tools cast to the expected client
   * type at their own boundary.
   */
  services?: Record<string, unknown>;
  /**
   * Cross-tool state for one run. `web_search` uses this to stash
   * the session-scoped `SourceRegistry` so later `create_block`
   * calls can cite s1/s2/s3 IDs.
   */
  state?: Record<string, unknown>;
  /**
   * Anthropic `tool_use.id` for the CURRENT dispatch. Set by the
   * orchestrator just before `tool.execute(...)` so the `cite`
   * tool can record the edge as `artifact_id = <this>` in
   * `moe_citations`. Unset for tools that don't need it (every
   * other Moe tool just ignores this field). Sprint 5.
   */
  currentToolUseId?: string;
  /**
   * Phase 5 / Inc 5.3 — the workspace's confidential-term denylist,
   * loaded once per run and threaded to egress tools (`web_search`) so
   * `assertOutboundTextAllowed({ denyTerms })` blocks any of these terms
   * before the wire. Undefined/empty = PII floor only.
   */
  denyTerms?: string[];
}

/**
 * Declarative metadata on a tool. Surfaces policy + cost signals
 * without requiring enforcement in this sprint — downstream sprints
 * (credits, BYOK, caching) read these fields; the registry itself
 * only stores them.
 */
export interface ToolMetadata {
  /** Tool reaches external network? Gates offline/test modes. */
  requires_network: boolean;
  /** Tool is safe to retry with the same input? Gates retry policy. */
  idempotent: boolean;
}

/**
 * A loaded tool — TypeScript module at `tools/<name>.ts` that exports
 * (via default export) a manifest matching this shape.
 */
export interface Tool<TInput = unknown, TOutput = unknown> {
  /** Unique identifier (kebab- or snake-case); must match the filename stem. */
  name: string;
  description: string;
  /** Zod schema validating the tool's input before execute() is called. */
  schema: z.ZodType<TInput>;
  /**
   * Tool implementation. Receives the parsed input and a rich runtime
   * context. Return shape is tool-specific; Moe tools return
   * `{ output, resultForClaude }` so the orchestrator can emit the
   * SSE event and the next Claude turn's tool_result separately.
   */
  execute: (input: TInput, context: ToolExecutionContext) => Promise<TOutput>;
  metadata: ToolMetadata;
  /** Absolute path the tool was loaded from. */
  sourcePath: string;
}

/**
 * Context accompanying a `registry.getTool()` call. Used to enforce
 * the owning persona's `allowed_tools` whitelist — intentionally narrow
 * (no services, no DB), so authorization checks stay separable from
 * tool-execution wiring.
 */
export interface PersonaContext {
  personaName: string;
  orgId?: string;
}

/**
 * Runtime mode controls loader strictness.
 *
 * - `production` — malformed persona/tool is a hard startup failure.
 * - `development` — malformed files log a warning and are skipped so
 *   hot-reload during editing doesn't crash the dev server.
 */
export type RegistryMode = "production" | "development";

export interface LoadOptions {
  personasDir: string;
  toolsDir: string;
  mode?: RegistryMode;
  /** Optional logger; falls back to console. Fastify's pino works. */
  logger?: RegistryLogger;
}

export interface RegistryLogger {
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
}
