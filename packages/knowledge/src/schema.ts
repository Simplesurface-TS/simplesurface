/**
 * Drizzle schemas for the workspace knowledge layer.
 *
 * Migration 0024 (apps/api/drizzle/0024_workspace_knowledge.sql) creates
 * these tables; this file is the Drizzle-side mirror used by the
 * repository at runtime. The migration enables RLS + FORCE on every
 * workspace-scoped table; repository queries run inside `withRLS()`
 * so the policies see the correct `app.current_user_id` setting.
 *
 * Tables defined here:
 *   - workspace_entities  — the things a skill talks about (companies, markets, segments, geos, products)
 *   - workspace_sources   — provenance rows (PDF region, web URL, user input, extracted table)
 *   - workspace_facts     — bi-temporal claim store (the heart of the knowledge layer)
 *   - workspace_assumptions — versioned analyst-stated or skill-derived inputs
 *   - predicates          — global registry; populated at app boot from packages/knowledge/src/predicates
 *   - skill_runs          — one row per skill execution (input, output|refusal|error, cost, latency, langfuse trace)
 */

import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

// ────────────────────────────────────────────────────────────────
// Predicates (global registry — populated by seed-predicates.ts at boot)
// ────────────────────────────────────────────────────────────────

export const predicates = pgTable("predicates", {
  id: text("id").primaryKey(),
  version: integer("version").notNull().default(1),
  description: text("description").notNull(),
  /** TEXT[] in Postgres; Drizzle stores via custom shaping. */
  appliesTo: text("applies_to").array().notNull(),
  claimSchema: jsonb("claim_schema").notNull(),
  unitKind: text("unit_kind"),
  periodKind: text("period_kind"),
  confidenceFloor: text("confidence_floor"),
  supersedingPolicy: text("superseding_policy").notNull().default("auto"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type PredicateRow = typeof predicates.$inferSelect;

// ────────────────────────────────────────────────────────────────
// Workspace entities (companies, markets, segments, geos, products)
// ────────────────────────────────────────────────────────────────

export const workspaceEntities = pgTable(
  "workspace_entities",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id").notNull(),
    /** One of: 'company' | 'market' | 'segment' | 'geography' | 'product'. */
    type: varchar("type", { length: 20 }).notNull(),
    canonicalName: text("canonical_name").notNull(),
    /** TEXT[] of aliases for fuzzy lookup. */
    aliases: text("aliases")
      .array()
      .notNull()
      .default(sql`ARRAY[]::TEXT[]`),
    /** Optional parent — e.g. a segment's parent market. */
    parentId: uuid("parent_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("workspace_entities_canonical_unique").on(
      table.workspaceId,
      table.type,
      table.canonicalName
    ),
    index("workspace_entities_lookup").on(table.workspaceId, table.type),
  ]
);

export type WorkspaceEntityRow = typeof workspaceEntities.$inferSelect;

// ────────────────────────────────────────────────────────────────
// Workspace sources (provenance rows)
// ────────────────────────────────────────────────────────────────

export const workspaceSources = pgTable(
  "workspace_sources",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id").notNull(),
    /** One of: 'pdf_region' | 'web_url' | 'user_input' | 'extracted_table'. */
    type: varchar("type", { length: 20 }).notNull(),
    /** Type-specific reference shape. See repository docs. */
    reference: jsonb("reference").notNull(),
    title: text("title"),
    /** Populated for `web_url` to dedupe via UNIQUE(workspace_id, content_hash). */
    contentHash: text("content_hash"),
    retrievedAt: timestamp("retrieved_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /**
     * Sources Phase 1 (migration 0042). Set when the analyst pinned
     * this row to their workspace library; NULL = ephemeral
     * (Moe-ingested but not kept). The workspace tree's Sources
     * group lists rows where this is NOT NULL, ordered by saved_at
     * DESC. The 30-day GC sweep deletes unpinned ephemeral rows;
     * pinned rows are never auto-deleted.
     */
    savedAt: timestamp("saved_at", { withTimezone: true }),
    /**
     * Sources Phase 1.5 (migration 0043). The full scraped markdown
     * body for `type='web_url'` sources, as returned by Firecrawl
     * via the web_search tool (capped at the per-source trim, ~2KB).
     * Null when no snapshot was captured (any non-web_url type, or
     * pre-Phase-1.5 rows). The WebUrlSourceRenderer displays this
     * so the analyst can re-read what the skill saw rather than
     * re-fetching the live URL — live pages go stale; the snapshot
     * is the provenance.
     */
    bodyText: text("body_text"),
    /**
     * Sources Phase 1.7 (migration 0044). Provenance timestamp for
     * lazily-backfilled snapshot bodies.
     *
     * Null means body_text (if set) was captured at the original
     * scrape via web_search's eager recordSource path — `retrievedAt`
     * IS the snapshot date. Non-null means body_text was filled by
     * a later POST /sources/:sid/snapshot call (analyst opened a
     * pre-Phase-1.5 source whose body_text was NULL; the renderer
     * auto-fires the backfill on mount). The renderer reads this to
     * pick the right "captured at scrape time" vs "fetched <date>"
     * label, preserving the provenance distinction Phase 1.5 set up.
     */
    bodyTextFetchedAt: timestamp("body_text_fetched_at", { withTimezone: true }),
    /**
     * Phase 4 (migration 0062). The source's PUBLICATION date, when the
     * provider surfaced it — Firecrawl page metadata (og/article/JSON-LD
     * publish time) for skill `web_url` rows, Tavily `publishedDate` for
     * the Moe chat path. NULL when the provider returned no parseable
     * date (the common case for undated pages) or for non-web sources
     * (pdf_region / user_input / extracted_table).
     *
     * This is the honest freshness signal the source surfaces to the
     * analyst — the real publication date, NOT a fabricated composite
     * "quality score". The Sources pane shows it ("Published <date>");
     * recency-weighting lives in the GROUNDING path (the model receives
     * published_at on every web_search result so it can weigh/caveat
     * stale evidence), NOT in the library list sort (whose saved_at /
     * created_at order is preserved). E-E-A-T / authority scoring is
     * deliberately NOT a column: the domain itself is the transparent
     * authority signal, and the skeptical analyst is the credibility
     * judge. Only TRUE publication-time metadata populates this (never a
     * modified/updated time — see extractPublishedAt).
     */
    publishedAt: timestamp("published_at", { withTimezone: true }),
    /**
     * Redesign PR-9 (migration 0088) — source quality tier. 'standard' or
     * 'soft_deny' (a market-research aggregator: usable to reason, never a
     * citation once MOE_SOFT_DENY is on). Mirrors moe_sources.quality_tier.
     */
    qualityTier: text("quality_tier").notNull().default("standard"),
  },
  (table) => [
    index("workspace_sources_workspace_idx").on(table.workspaceId),
    /** Library list + GC sweep both hit this. Migration 0042. */
    index("workspace_sources_saved_idx").on(table.workspaceId, table.savedAt),
  ]
);

export type WorkspaceSourceRow = typeof workspaceSources.$inferSelect;

// ────────────────────────────────────────────────────────────────
// Workspace facts (the bi-temporal store)
// ────────────────────────────────────────────────────────────────

export const workspaceFacts = pgTable(
  "workspace_facts",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id").notNull(),
    entityId: uuid("entity_id").notNull(),
    predicateId: text("predicate_id").notNull(),
    predicateVersion: integer("predicate_version").notNull().default(1),
    claim: jsonb("claim").notNull(),
    /** Nullable for synthesis facts (swot.*, forecast.scenario.value). */
    sourceId: uuid("source_id"),
    /** One of: 'high' | 'med' | 'low' | 'unknown'. */
    confidence: varchar("confidence", { length: 10 }).notNull(),
    /** When the claim became true in the world. */
    validFrom: timestamp("valid_from", { withTimezone: true }).notNull(),
    /** Null = still valid OR claim about a past instant that never expires. */
    validTo: timestamp("valid_to", { withTimezone: true }),
    /** Null = our knowledge is current. Set when we discovered the claim was wrong. */
    invalidAt: timestamp("invalid_at", { withTimezone: true }),
    /** FK back into workspace_facts; null = first assertion of this claim. */
    supersedesFactId: uuid("supersedes_fact_id"),
    /** 'skill_run:<id>' or 'user:<email>'. */
    createdBy: text("created_by").notNull(),
    /**
     * Redesign PR-10 (migration 0089) — three-state provenance:
     * 'found' | 'derived' | 'assumed'. NULL = legacy (treated as Found).
     */
    provenance: varchar("provenance", { length: 10 }),
    /** For a 'derived' fact — { formula, inputs[], computedAt } from compute_metric. */
    derivation: jsonb("derivation"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("workspace_facts_primary_lookup").on(
      table.workspaceId,
      table.entityId,
      table.predicateId,
      table.validFrom
    ),
    index("workspace_facts_active").on(
      table.workspaceId,
      table.entityId,
      table.predicateId,
      table.validTo
    ),
  ]
);

export type WorkspaceFactRow = typeof workspaceFacts.$inferSelect;

// ────────────────────────────────────────────────────────────────
// Workspace assumptions (named, versioned)
// ────────────────────────────────────────────────────────────────

export const workspaceAssumptions = pgTable(
  "workspace_assumptions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id").notNull(),
    name: text("name").notNull(),
    version: integer("version").notNull().default(1),
    value: jsonb("value").notNull(),
    unit: text("unit"),
    rationale: text("rationale"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("workspace_assumptions_unique").on(table.workspaceId, table.name, table.version),
    index("workspace_assumptions_lookup").on(table.workspaceId, table.name),
  ]
);

export type WorkspaceAssumptionRow = typeof workspaceAssumptions.$inferSelect;

// ────────────────────────────────────────────────────────────────
// Egress denylist (Phase 5 / Inc 5.3) — per-workspace, analyst-editable
// confidential terms that must NEVER reach a third party's wire. Fed
// into the egress gateway's `assertOutboundTextAllowed({ denyTerms })`
// for both chat web_search and the skills Firecrawl path (the PII regex
// is the always-on floor; this denylist is opt-in config). Workspace-
// membership RLS — any workspace member can manage it (no org-admin RBAC).
// ────────────────────────────────────────────────────────────────

export const workspaceEgressDenyterms = pgTable(
  "workspace_egress_denyterms",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id").notNull(),
    /** The confidential string. Matched case-insensitively as a substring at egress. */
    term: text("term").notNull(),
    /** The workspace member who added the term (audit). */
    createdByUserId: uuid("created_by_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("workspace_egress_denyterms_workspace_idx").on(table.workspaceId),
    // One row per (workspace, term) — case-insensitive dedupe is enforced
    // in the route (lower(term)) since a functional unique index is harder
    // to express in drizzle; the index here guards exact duplicates.
    uniqueIndex("workspace_egress_denyterms_unique").on(table.workspaceId, table.term),
  ]
);

export type WorkspaceEgressDenytermRow = typeof workspaceEgressDenyterms.$inferSelect;

// ────────────────────────────────────────────────────────────────
// skill_runs + workspace_model_overrides are LIVE database tables
// (created in migrations 0024 and 0027; no migration has ever
// dropped them). PR-DEL removed only their Drizzle mirrors and app
// code, so they have no schema definition here — but they still
// hold per-user data and are deleted by raw SQL in the DPDP account
// erasure engine (apps/api/src/lib/erase-user.ts). Do NOT treat
// them as gone: dropping the tables or removing those erase-user
// deletes would regress account erasure.
// ────────────────────────────────────────────────────────────────

/**
 * Per-workspace persona body fork.
 *
 * Replaces the GLOBAL persona body verbatim when present (Sprint
 * 16.8 §5 lock #2 — analyst owns the full surface when they fork;
 * merge-with-base lands later if needed). The `baseVersion` lets
 * the LLMOps panel surface an "out of date" warning if the global
 * base bumps.
 */
export const workspacePersonaForks = pgTable(
  "workspace_persona_forks",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id").notNull(),
    personaName: text("persona_name").notNull(),
    promptBody: text("prompt_body").notNull(),
    baseVersion: text("base_version").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("workspace_persona_forks_lookup").on(table.workspaceId, table.personaName)]
);

export type WorkspacePersonaForkRow = typeof workspacePersonaForks.$inferSelect;

// ────────────────────────────────────────────────────────────────
// Moe Studio v1 — BYOK / Connectors / Agents
// ────────────────────────────────────────────────────────────────
//
// Per-user account surfaces for the Studio build: the BYOK key store,
// BYO-API connectors, and user-authored conversational agents.
//
// RLS posture (per Sprint 16.6 §6 lock #1 carried forward):
//   - `user_api_keys` is per-user. Policy: user_id = app_current_user_id().
//   - The actual ENABLE + FORCE + CREATE POLICY statements live in
//     the SQL migration; this file is the Drizzle-side mirror.

/**
 * Per-user BYOK API key store.
 *
 * Mirrors the `workspace_persona_forks` pattern: DB-backed overlay
 * keyed on (userId, provider) with `validatedAt` + `validationError`
 * for the test-call dance.
 *
 * `encryptedKey` is JSONB (not bytea) so the column accommodates both:
 *   - single-string keys: `{ "key": "sk-..." }` (Anthropic / OpenAI /
 *     Groq / Fireworks / Perplexity)
 *   - service-account JSON blobs (Gemini via Vertex AI): the whole
 *     SA JSON wrapped in the envelope shape.
 *
 * KMS encryption + secret-rotation envelope happens in B4; v1 of this
 * column just needs to accommodate either shape.
 */
export const userApiKeys = pgTable(
  "user_api_keys",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    /**
     * No DB FK to `users` (lives in apps/api schema). RLS gates access
     * on `user_id = app_current_user_id()`.
     */
    userId: uuid("user_id").notNull(),
    /**
     * One of: 'anthropic' | 'openai' | 'gemini' | 'groq' | 'fireworks'
     * | 'perplexity'. CHECK constraint in the migration; widened here
     * so adding a provider is a migration-only change.
     */
    provider: varchar("provider", { length: 20 }).notNull(),
    /** Encrypted payload — see column comment above. */
    encryptedKey: jsonb("encrypted_key").notNull(),
    /** Set when a test API call against the provider succeeds. */
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    validationError: text("validation_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("user_api_keys_user_provider_unique").on(table.userId, table.provider),
    index("user_api_keys_user_idx").on(table.userId),
  ]
);

export type UserApiKeyRow = typeof userApiKeys.$inferSelect;
export type UserApiKeyProvider =
  | "anthropic"
  | "openai"
  | "gemini"
  | "groq"
  | "fireworks"
  | "perplexity";

/**
 * Moe Studio Connector (Phase 2) — a user-registered HTTP API that can
 * be invoked as a `kind='tool'` Expert step (`toolId = connector:<id>`).
 *
 * This is the "bring your own API" surface: an analyst registers any
 * HTTP endpoint (method + URL / headers / body templates + their own
 * secret key) and uses it as a workflow step alongside first-party
 * tools like `firecrawl.search`. The generic executor
 * (apps/api/src/lib/connectors/execute.ts) renders the templates against
 * the step's mapped inputs, passes the URL through the SSRF/egress
 * guard, injects the decrypted secret, maps the response into the step
 * output, and wraps it as untrusted content before it chains into the
 * next step via `{{step_N_output}}`.
 *
 * Per-user ownership (v1): RLS gates every row on
 * `owner_user_id = app_current_user_id()`, matching `moe_experts`. The
 * `org_id` column is reserved for v2 org-shared connectors (NULL in v1).
 *
 * Secret-at-rest: `auth_secret_ref` holds the AES-256-GCM envelope
 * (the `EncryptedKeyBlob` shape from `byok-crypto.ts`) of the user's
 * API key. The plaintext NEVER lands in this column and is NEVER
 * returned by the API (GET redacts to a `hasSecret` boolean). NULL when
 * `auth_type='none'`.
 *
 * Confidentiality posture: unlike the Firecrawl path (public_only),
 * connectors intentionally call the user's OWN API, so they are NOT
 * auto-blocked on private terms; instead each connector carries an
 * explicit `sends_data_externally_ack` the user must set, and the UI
 * marks the connector as sending data to an external service.
 *
 * Soft-delete: `deleted_at` lets a connector be removed without
 * orphaning Expert steps that still reference its id; CRUD reads filter
 * `WHERE deleted_at IS NULL`, and the dispatcher treats a soft-deleted
 * or disabled connector as not-found at run time.
 */
export const connectors = pgTable(
  "connectors",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    /** Clerk-managed owner FK; no DB FK (knowledge-package boundary). RLS gate. */
    ownerUserId: uuid("owner_user_id").notNull(),
    /** Reserved for v2 org-shared connectors. NULL = personal (v1 default). */
    orgId: uuid("org_id"),
    name: varchar("name", { length: 60 }).notNull(),
    description: varchar("description", { length: 280 }).notNull().default(""),
    /** HTTP method. One of 'GET' | 'POST'. CHECK in migration. */
    method: varchar("method", { length: 8 }).notNull().default("GET"),
    /**
     * URL template with `{{input_name}}` placeholders. The egress guard
     * requires the rendered URL to be https + a public host.
     */
    urlTemplate: text("url_template").notNull(),
    /** Record<string,string> of header name → templated value. */
    headersTemplate: jsonb("headers_template")
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Request body template (POST only). NULL for GET. */
    bodyTemplate: text("body_template"),
    /** One of 'none' | 'bearer' | 'header_key' | 'query_key'. CHECK in migration. */
    authType: varchar("auth_type", { length: 16 }).notNull().default("none"),
    /**
     * Auth placement config: `{ paramName }` — the header name for
     * `header_key`, or the query-param name for `query_key`. NULL for
     * 'none' / 'bearer' (Bearer uses the Authorization header).
     */
    authConfig: jsonb("auth_config"),
    /**
     * AES-256-GCM `EncryptedKeyBlob` envelope of the user's secret.
     * Plaintext NEVER lands here. NULL when `auth_type='none'`.
     */
    authSecretRef: jsonb("auth_secret_ref"),
    /** Array<{ name, label, description, required }> — declared inputs. */
    inputSchema: jsonb("input_schema")
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** `{ kind: 'raw' | 'json_field', jsonPath? }` — response → text mapping. */
    outputMapping: jsonb("output_mapping")
      .notNull()
      .default(sql`'{"kind":"raw"}'::jsonb`),
    /** Explicit user ack that this connector sends inputs to an external service. */
    sendsDataExternallyAck: boolean("sends_data_externally_ack").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    /** Soft-delete; CRUD reads filter `WHERE deleted_at IS NULL`. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [index("connectors_owner_idx").on(table.ownerUserId, table.deletedAt)]
);

export type ConnectorRow = typeof connectors.$inferSelect;
export type ConnectorMethod = "GET" | "POST";
export type ConnectorAuthType = "none" | "bearer" | "header_key" | "query_key";

// ────────────────────────────────────────────────────────────────
// Agents (Moe Studio) — user-authored conversational personas.
// ────────────────────────────────────────────────────────────────

/**
 * Agent — a user-authored, conversational persona that inhabits the Moe
 * chat in place of the default Moe.
 *
 * An Agent carries its own instructions (system prompt body), a chosen
 * subset of skills it may invoke implicitly (the run_skill gate), and a
 * chosen set of tools it may call (first-party tool ids + `connector:<uuid>`
 * references to the owner's connectors). The chat orchestrator loads the row
 * for a conversation's `agentId` and builds an ad-hoc persona from it:
 *   - `instructions`  → the persona's systemPromptFragment
 *   - `allowedTools`  → the registry tool gate (listTools / getTool)
 *   - `allowedSkills` → the run_skill gate
 *
 * Replaces the multi-step "Expert" pipeline (moeExperts + moeSteps + …) as
 * the unit of customization: where an Expert was a fixed ordered list of
 * LLM/tool steps, an Agent is a persona you converse with.
 *
 * Moe itself is NOT a row here — it stays the file-based default persona
 * (apps/api/src/personas/moe-analyst.md). A NULL `agentId` on a conversation
 * = the default Moe; a set `agentId` = load this row.
 *
 * v1 is single-owner (no sharing); `orgId` is reserved for v2 org-shared
 * agents and is NULL for every v1 row. RLS gates every row on
 * `owner_user_id = app_current_user_id()` (same posture as connectors /
 * moeExperts). Soft-delete via `deletedAt`; the SQL migration (0057) owns the
 * ENABLE + FORCE + CREATE POLICY statements — this is the Drizzle mirror.
 */
export const agents = pgTable(
  "agents",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    /** Clerk-managed owner FK; no DB FK (knowledge-package boundary). RLS gate. */
    ownerUserId: uuid("owner_user_id").notNull(),
    /** Reserved for v2 org-shared agents. NULL = personal (v1 default). */
    orgId: uuid("org_id"),
    name: varchar("name", { length: 60 }).notNull(),
    /** One-line summary shown under the name in the chat switcher + Studio card. */
    description: varchar("description", { length: 140 }).notNull().default(""),
    /**
     * The agent's system prompt body — authored as "Instructions" in the
     * Studio agent editor. Loaded as the persona's systemPromptFragment.
     */
    instructions: text("instructions").notNull().default(""),
    /**
     * Canonical model id (model-registry.ts) the agent's chat turns run on.
     * Custom agents run on the owner's BYOK key for this provider.
     */
    model: varchar("model", { length: 64 }).notNull().default("claude-sonnet-4-6"),
    /**
     * Skill ids this agent may invoke implicitly via run_skill — a subset of
     * the skill registry (e.g. 'research' | 'market-sizing' | 'swot'). Empty =
     * the agent has no skills (run_skill is not offered to it).
     */
    allowedSkills: text("allowed_skills")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * Tool ids this agent may call: first-party ids (e.g. 'web_search') and
     * `connector:<uuid>` references to the owner's connectors. Empty = no
     * tools. Dangling connector refs are treated as not-found at run time
     * (same as soft-deleted / disabled connectors).
     */
    allowedTools: text("allowed_tools")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    enabled: boolean("enabled").notNull().default(true),
    /**
     * Publish state — 'draft' | 'published'. 'published' = live + runnable by
     * the chat orchestrator; 'draft' = held back (e.g. blocked by the
     * design-time publish-gate) and NOT run. Backfilled to 'published' for
     * every pre-7.2a row so existing agents stay live. The CHECK constraint
     * restricting the value to those two literals lives in migration 0065
     * (the SQL owns the constraint; this is the column mirror).
     */
    status: varchar("status", { length: 16 }).notNull().default("published"),
    /**
     * Monotonic config version (>= 1), bumped on each successful (gated)
     * publish. The snapshot-on-publish history lands in a later slice.
     */
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    /** Soft-delete; CRUD reads filter `WHERE deleted_at IS NULL`. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [index("agents_owner_idx").on(table.ownerUserId, table.deletedAt)]
);

export type AgentRow = typeof agents.$inferSelect;
export type NewAgentRow = typeof agents.$inferInsert;

/**
 * Per-agent config version snapshots (Studio versioning + rollback, Inc 7.2f).
 *
 * A snapshot of an agent's config as it was at a given `version`, taken just
 * before that version was superseded by an edit. Owner-scoped RLS, same
 * posture as `agents` (migration 0066 owns ENABLE + FORCE + the owner policy;
 * this is the Drizzle mirror). `agentId` is FK-less (knowledge-package
 * boundary); `ownerUserId` is denormalised from the parent agent for the RLS
 * gate. The config columns mirror `agents` 1:1 so a restore is a field copy.
 */
export const agentsHistory = pgTable(
  "agents_history",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    /** The agent this snapshot belongs to. FK-less; RLS + owner filter gate it. */
    agentId: uuid("agent_id").notNull(),
    /** Denormalised owner for the RLS gate (matches the parent agent). */
    ownerUserId: uuid("owner_user_id").notNull(),
    /** The agent's `version` at the time this snapshot was taken. */
    version: integer("version").notNull(),
    name: varchar("name", { length: 60 }).notNull(),
    description: varchar("description", { length: 140 }).notNull().default(""),
    instructions: text("instructions").notNull().default(""),
    model: varchar("model", { length: 64 }).notNull(),
    allowedSkills: text("allowed_skills")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    allowedTools: text("allowed_tools")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: varchar("status", { length: 16 }).notNull(),
    /** When the snapshot was taken (i.e. when this version was superseded). */
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("agents_history_agent_idx").on(table.agentId, table.version),
    // Mirrors migration 0066's unique index — one snapshot per (agent, version).
    uniqueIndex("agents_history_agent_version_uniq").on(table.agentId, table.version),
  ]
);

export type AgentHistoryRow = typeof agentsHistory.$inferSelect;
export type NewAgentHistoryRow = typeof agentsHistory.$inferInsert;

/**
 * Agent "readiness check" results (Studio, Inc 7.2g). One row per on-demand
 * check: static config checks + a cheap LLM-assisted skill-reachability review,
 * stored so the editor shows the latest verdict and diffs against the prior
 * run for regressions. Owner-scoped RLS, same posture as `agents` (migration
 * 0067 owns ENABLE + FORCE + the owner policy; this is the Drizzle mirror).
 * `report` holds the full structured result; `score` is the traffic-light.
 */
export const agentEvalRuns = pgTable(
  "agent_eval_runs",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    agentId: uuid("agent_id").notNull(),
    ownerUserId: uuid("owner_user_id").notNull(),
    /** 'green' | 'amber' | 'red' — the headline readiness verdict. */
    score: varchar("score", { length: 8 }).notNull(),
    /** Full structured report (static checks + per-skill assessments + notes). */
    report: jsonb("report").notNull(),
    /** LLM spend for this run (classify-only; typically a cent or two). */
    costUsd: numeric("cost_usd", { precision: 10, scale: 4 }).notNull().default("0"),
    ranAt: timestamp("ran_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("agent_eval_runs_agent_idx").on(table.agentId, table.ranAt)]
);

export type AgentEvalRunRow = typeof agentEvalRuns.$inferSelect;
export type NewAgentEvalRunRow = typeof agentEvalRuns.$inferInsert;
