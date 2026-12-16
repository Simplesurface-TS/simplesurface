/**
 * @simplesurface/knowledge — public surface.
 *
 * Sprint 16 Phase 1 §3.2 deliverable. Exports:
 *
 *   - Types (MoneyValue, Period, PctValue, Confidence, Geography,
 *     SourceRef, Refusal, predicate-id branded type, entity-type union)
 *     used by skills, repository, validators
 *   - Predicate registry (5 namespaces × ~45 predicates total) with
 *     Zod-validated claim schemas
 *   - Drizzle table schemas for the workspace knowledge layer (entities,
 *     sources, facts, assumptions, predicates, skill_runs)
 *   - Repository factory + interface (WorkspaceKnowledge); skills
 *     consume the typed API and never bypass it
 *   - Currency normalization + period rendering helpers
 *
 * Boundary discipline (per Sprint 16 prompt hard rule #5): no raw SQL
 * in skill code. Skills go through `WorkspaceKnowledge`.
 */

// Types
export type {
  Confidence,
  EntityType,
  Geography,
  MoneyValue,
  Period,
  PctValue,
  PredicateId,
  Refusal,
  RefusalReason,
  SourceRef,
  Iso3166,
  Iso4217,
  Iso8601,
  Uuid,
} from "./types.js";

// Zod schemas — re-exported for skill-side input/output validation. Kept
// distinct from the type-only block above because skills (and any
// downstream Zod-consuming code, e.g. tool input schemas) need the value
// at runtime, not just the inferred type.
export {
  ConfidenceSchema,
  EntityTypeSchema,
  formatGeographyScope,
  GeographySchema,
  GLOBAL_GEOGRAPHY,
  isGlobalGeography,
  Iso3166Schema,
  Iso4217Schema,
  MagnitudeSchema,
  MoneyValueSchemaConcrete,
  PctValueSchema,
  PeriodSchema,
  RefusalReasonSchema,
  RefusalSchema,
  SourceRefSchema,
} from "./types.js";

// Predicate registry
export {
  predicateRegistry,
  getPredicate,
  listPredicateIds,
  type PredicateDef,
} from "./predicates/_index.js";

// Drizzle schemas — re-exported for apps/api/src/db/schema.ts
export {
  workspaceEntities,
  workspaceSources,
  workspaceFacts,
  workspaceAssumptions,
  // Phase 5 / Inc 5.3 — per-workspace confidential-term denylist (egress gateway).
  workspaceEgressDenyterms,
  predicates,
  // Sprint 16.8 LLMOps v1 — per-workspace persona forks.
  workspacePersonaForks,
  // Moe Studio v1 — BYOK key store.
  userApiKeys,
  // Phase 2 — BYO-API connectors.
  connectors,
  // Agents — user-authored conversational personas (inhabit the Moe chat).
  agents,
  // Agent config version snapshots (Studio versioning + rollback, Inc 7.2f).
  agentsHistory,
  // Agent readiness-check results (Studio, Inc 7.2g).
  agentEvalRuns,
  type WorkspaceEntityRow,
  type WorkspaceSourceRow,
  type WorkspaceFactRow,
  type WorkspaceAssumptionRow,
  type WorkspaceEgressDenytermRow,
  type PredicateRow,
  type WorkspacePersonaForkRow,
  type UserApiKeyRow,
  type UserApiKeyProvider,
  type ConnectorRow,
  type ConnectorMethod,
  type ConnectorAuthType,
  type AgentRow,
  type NewAgentRow,
  type AgentHistoryRow,
  type NewAgentHistoryRow,
  type AgentEvalRunRow,
  type NewAgentEvalRunRow,
} from "./schema.js";

// Repository
export { createWorkspaceKnowledge, type WorkspaceKnowledge } from "./repository/index.js";

// Units
export { normalizeToUsd, type NormalizationResult } from "./units/currency.js";
export { renderPeriod, periodToIsoRange, fiscalYearStart } from "./units/period.js";

// SQL helpers — postgres-js + Drizzle binding shims. See
// src/sql/pg-array.ts header for the rationale (Sprint 16 P2 D3
// cycle 1 audit fix). Use these instead of `${jsArr}::text[]` for
// any JS-array → PG-array binding.
export { toPgArrayLiteral, toTextArray } from "./sql/pg-array.js";
