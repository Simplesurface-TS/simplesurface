/**
 * Workspace knowledge — typed repository.
 *
 * The skill runtime + reconciliation card UI consume this typed API and
 * never bypass it (per Sprint 16 prompt hard rule #5: "no raw SQL in
 * skill code").
 *
 * Implementation notes:
 *   - Every workspace-scoped read/write runs inside an RLS-aware DB
 *     handle. Callers are expected to wrap calls in `withRLS()` from
 *     apps/api/src/db/with-rls.ts; the repository itself does not
 *     manage transactions (it would need to nest them, which postgres-js
 *     doesn't allow). This matches the existing pattern.
 *   - Predicates are READ-ONLY at runtime. The seed populates them at
 *     boot; skills look up shape via `getPredicate(id)` from the
 *     packages/knowledge/src/predicates aggregator (TS-side, no DB hit).
 *   - `recordFact` validates `claim` against the predicate's Zod schema
 *     before insert; failure throws `FactValidationError`. The runtime
 *     catches this and triggers the schema-retry path (per F2 in
 *     Phase 1.0 findings + §3.5).
 *   - `auto` superseding policy: queries for an existing active fact
 *     matching (entity_id, predicate_id, period) and sets its valid_to
 *     to now() before inserting the new one.
 *   - `manual` policy: never auto-supersede; analyst resolves via
 *     reconciliation card (§3.12).
 *   - `append-only` policy: multiple facts coexist (e.g. swot.* —
 *     there are many strengths, not one canonical).
 */

import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

import { getPredicate } from "../predicates/_index.js";
import { toTextArray } from "../sql/pg-array.js";
import {
  predicates,
  workspaceAssumptions,
  workspaceEntities,
  workspaceFacts,
  workspaceSources,
  type WorkspaceAssumptionRow,
  type WorkspaceEntityRow,
  type WorkspaceFactRow,
  type WorkspaceSourceRow,
} from "../schema.js";
import type { Confidence, EntityType, Period } from "../types.js";

// ────────────────────────────────────────────────────────────────
// Errors
// ────────────────────────────────────────────────────────────────

export class FactValidationError extends Error {
  constructor(
    public readonly predicateId: string,
    public readonly issues: readonly { path: (string | number)[]; message: string }[]
  ) {
    super(
      `fact_validation_failed: predicate=${predicateId} issues=${issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`
    );
    this.name = "FactValidationError";
  }
}

export class PredicateNotFoundError extends Error {
  constructor(public readonly predicateId: string) {
    super(`predicate_not_found: ${predicateId}`);
    this.name = "PredicateNotFoundError";
  }
}

// ────────────────────────────────────────────────────────────────
// Types (re-exported from this file for ergonomic imports)
// ────────────────────────────────────────────────────────────────

export type Entity = WorkspaceEntityRow;
export type Fact = WorkspaceFactRow;
export type Assumption = WorkspaceAssumptionRow;
export type Source = WorkspaceSourceRow;

// ────────────────────────────────────────────────────────────────
// Database handle type (loose; caller passes apps/api's Database)
// ────────────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbHandle = PostgresJsDatabase<any>;

// ────────────────────────────────────────────────────────────────
// Public interface
// ────────────────────────────────────────────────────────────────

export interface WorkspaceKnowledge {
  // Entities
  getEntity(args: { type: EntityType; nameOrAlias: string }): Promise<Entity | null>;
  listEntities(args: { type?: EntityType }): Promise<Entity[]>;
  upsertEntity(args: {
    type: EntityType;
    canonicalName: string;
    aliases?: string[];
    parentId?: string;
  }): Promise<Entity>;

  // Facts
  getFacts(query: {
    entityId?: string;
    predicateId?: string;
    period?: Period;
    minConfidence?: Confidence;
    /** Default true. */
    activeOnly?: boolean;
    /**
     * M3 (2026-05-22) — provenance filter on `created_by`.
     *
     * The `workspace_facts.created_by` column carries a structured
     * text prefix encoding who wrote the row:
     *   - `skill_run:<uuid>`  → written by a skill run
     *   - `moe:<sessionId>`   → written by Moe's `assert_fact` tool
     *                           (analyst-asserted via chat)
     *   - `user:<userId>`     → reserved for a future direct
     *                           analyst UI (not in M3)
     *
     * Default: `["skill"]` — skills only read skill-written facts so
     * analyst assertions don't auto-pollute downstream runs. Skills
     * that want to fold analyst writes in pass
     * `provenance: ["skill", "moe"]` (the run-time `includeAnalystFacts`
     * opt-in on `run_skill` threads through to this).
     *
     * Tokens:
     *   - `"skill"` → matches `skill_run:%`
     *   - `"moe"`   → matches `moe:%`
     *   - `"user"`  → matches `user:%`
     *
     * Omitting the field preserves the default (skill-only). Passing
     * `[]` returns no rows — explicit no-op, sometimes useful in
     * tests.
     */
    provenance?: ReadonlyArray<"skill" | "moe" | "user">;
  }): Promise<Fact[]>;

  recordFact(args: {
    entityId: string;
    predicateId: string;
    claim: unknown;
    sourceId: string | null;
    confidence: Confidence;
    validFrom: string;
    validTo?: string | null;
    supersedesFactId?: string | null;
    createdBy: string;
  }): Promise<Fact>;

  invalidateFact(factId: string, atTimestamp?: string): Promise<void>;

  getSupersessionChain(factId: string): Promise<Fact[]>;

  // Assumptions
  getAssumption(name: string): Promise<Assumption | null>;
  recordAssumption(args: {
    name: string;
    value: unknown;
    unit?: string;
    rationale?: string;
    createdBy: string;
  }): Promise<Assumption>;

  // Sources
  recordSource(args: {
    type: "pdf_region" | "web_url" | "user_input" | "extracted_table";
    reference: Record<string, unknown>;
    title?: string;
    contentHash?: string;
    /**
     * Sources Phase 1.5 — full markdown snapshot the scraper saw.
     * Currently populated only by web_search (web_url type) for new
     * rows. Optional; null when no snapshot was captured. Dedupe via
     * contentHash means the FIRST writer wins — re-scrapes of the
     * same URL by a later skill don't overwrite the original body.
     */
    bodyText?: string;
    /**
     * Phase 4 — the source's publication date as an ISO-8601 string,
     * when the provider surfaced one (Firecrawl page metadata). Stored
     * in `workspace_sources.published_at`. Omitted/undefined when the
     * page carried no parseable date. Like bodyText, the FIRST writer
     * wins under contentHash dedupe.
     */
    publishedAt?: string | null;
  }): Promise<Source>;
  getSource(id: string): Promise<Source | null>;
  /**
   * Citation-Parity M1 (2026-05-21) — idempotent get-or-create for a
   * `web_url` source row, keyed on `reference->>'url'`. Used by the
   * `mint_source_for_url` registry tool so Moe (or any non-skill
   * producer) can resolve a URL to a `workspace_sources.id` before
   * embedding it in a citation cell.
   *
   * The body_text isn't populated here — Phase 1.7's lazy backfill
   * (POST /sources/:id/snapshot) fires on first pane open. Keeping
   * the mint cheap is the point: Moe may call this multiple times
   * per turn while building a table; paying for Firecrawl up front
   * would be wasted spend on URLs the analyst never opens.
   *
   * Distinct from `recordSource` because:
   *   - dedupes on URL, not contentHash (no content to hash without
   *     a scrape);
   *   - always `type: "web_url"`;
   *   - safe to call repeatedly with the same URL — returns the same
   *     row id every time.
   */
  findOrCreateSourceByUrl(args: {
    url: string;
    title?: string;
    /**
     * Optional domain quality tier ('standard' | 'soft_deny'), classified by
     * the caller (which owns the soft-deny domain list). Stamped at mint so the
     * canvas soft-deny gate reads a live value; a 'soft_deny' tier also upgrades
     * an existing 'standard' row (never downgrades). Omit → defaults to
     * 'standard' (C21).
     */
    qualityTier?: string;
  }): Promise<Source>;
  /**
   * Trust-spine robustness (2026-06-17) — return the most-recent
   * `web_url` source row for `url` that carries a non-null `body_text`,
   * or null when no scraped body exists for that URL.
   *
   * Why: the skill handlers re-resolve each cited source by the model-
   * echoed `contentHash` (see `recordSource`'s first-writer-wins dedupe).
   * When that hash doesn't match the row `web_search` persisted — the
   * model paraphrased the 64-char hash, or the page's scrape was dropped
   * by Firecrawl per-page tolerance — `recordSource` mints an EMPTY-body
   * stub, and the claim⊨source verifier then marks every claim
   * `unsupported` without a judge call (its empty-body short-circuit),
   * cascading to a spurious `insufficient_public_data` refusal even on
   * well-documented mainstream topics. `web_search` always persists the
   * scraped body keyed by URL too, so resolving by URL recovers the REAL
   * body and lets verification run against the page the scraper actually
   * saw. Read-only; never mints a row (contrast `findOrCreateSourceByUrl`).
   */
  getBodiedSourceByUrl(url: string): Promise<Source | null>;
}

// ────────────────────────────────────────────────────────────────
// Factory
// ────────────────────────────────────────────────────────────────

export function createWorkspaceKnowledge(args: {
  db: DbHandle;
  workspaceId: string;
}): WorkspaceKnowledge {
  const { db, workspaceId } = args;

  return {
    // ── Entities ──────────────────────────────────────────────────
    async getEntity({ type, nameOrAlias }) {
      const rows = await db
        .select()
        .from(workspaceEntities)
        .where(
          and(
            eq(workspaceEntities.workspaceId, workspaceId),
            eq(workspaceEntities.type, type),
            sql`(${workspaceEntities.canonicalName} = ${nameOrAlias} OR ${nameOrAlias} = ANY(${workspaceEntities.aliases}))`
          )
        )
        .limit(1);
      return rows[0] ?? null;
    },

    async listEntities({ type }) {
      if (type !== undefined) {
        return db
          .select()
          .from(workspaceEntities)
          .where(
            and(eq(workspaceEntities.workspaceId, workspaceId), eq(workspaceEntities.type, type))
          )
          .orderBy(workspaceEntities.canonicalName);
      }
      return db
        .select()
        .from(workspaceEntities)
        .where(eq(workspaceEntities.workspaceId, workspaceId))
        .orderBy(workspaceEntities.canonicalName);
    },

    async upsertEntity({ type, canonicalName, aliases, parentId }) {
      // Try insert; on UNIQUE conflict, update aliases (additive merge).
      const inserted = await db
        .insert(workspaceEntities)
        .values({
          workspaceId,
          type,
          canonicalName,
          aliases: aliases ?? [],
          parentId,
        })
        .onConflictDoUpdate({
          target: [
            workspaceEntities.workspaceId,
            workspaceEntities.type,
            workspaceEntities.canonicalName,
          ],
          set: {
            // Additive merge: existing aliases ∪ new aliases. Postgres
            // `array_cat` would dupe; we use a SELECT DISTINCT trick.
            //
            // The right operand uses `toTextArray(...)` (the long-term
            // fix for the postgres-js array-binding bug class). The
            // earlier `${aliases ?? []}::text[]` cast pattern survived
            // single-test-pass conditions but failed under cycle 1 e2e
            // when Firecrawl returned actual sources and the empty
            // case fired in production: `cannot cast type record to
            // text[]`. `toTextArray` serializes to a PG array literal
            // string + `text → text[]` cast, which works uniformly
            // for empty + non-empty input. See
            // packages/knowledge/src/sql/pg-array.ts header.
            // 2026-06-04 — COALESCE guards the NOT-NULL `aliases` column.
            // `ARRAY_AGG(DISTINCT a)` over zero rows returns NULL, so when
            // BOTH the existing aliases and the new aliases are empty (the
            // common case: skills call upsertEntity with no aliases, so every
            // entity has `{}`), re-upserting the SAME entity drove
            // `aliases = NULL` → "null value in column aliases violates
            // not-null constraint", erroring the run on the 2nd+ skill run
            // over the same subject. COALESCE keeps it `{}`.
            aliases: sql`COALESCE((SELECT ARRAY_AGG(DISTINCT a) FROM UNNEST(${workspaceEntities.aliases} || ${toTextArray(aliases ?? [])}) AS a), ARRAY[]::text[])`,
            parentId: parentId ?? workspaceEntities.parentId,
          },
        })
        .returning();
      return inserted[0]!;
    },

    // ── Facts ────────────────────────────────────────────────────
    async getFacts(query) {
      const conditions = [eq(workspaceFacts.workspaceId, workspaceId)];
      if (query.entityId) conditions.push(eq(workspaceFacts.entityId, query.entityId));
      if (query.predicateId) conditions.push(eq(workspaceFacts.predicateId, query.predicateId));
      const activeOnly = query.activeOnly ?? true;
      if (activeOnly) {
        conditions.push(isNull(workspaceFacts.invalidAt));
        conditions.push(
          sql`(${workspaceFacts.validTo} IS NULL OR ${workspaceFacts.validTo} > now())`
        );
        conditions.push(sql`${workspaceFacts.validFrom} <= now()`);
      }
      // minConfidence: 'unknown' < 'low' < 'med' < 'high'
      if (query.minConfidence) {
        const order: Record<Confidence, number> = { unknown: 0, low: 1, med: 2, high: 3 };
        const min = order[query.minConfidence];
        const allowed = (Object.keys(order) as Confidence[]).filter((c) => order[c] >= min);
        // `toTextArray(...)` for the same reason as the upsertEntity
        // aliases-merge above: free-standing ANY(${...}) with no
        // column-type-inference context binds as `record` under
        // postgres-js, and `record::text[]` fails. The helper emits
        // a literal `'{...}'::text[]` which works uniformly. See
        // packages/knowledge/src/sql/pg-array.ts header.
        conditions.push(sql`${workspaceFacts.confidence} = ANY(${toTextArray(allowed)})`);
      }
      // M3 (2026-05-22) — provenance filter on `created_by` prefix.
      // Default: skill-only. The prefixes are documented on the
      // `getFacts` interface declaration above.
      const provenance = query.provenance ?? (["skill"] as const);
      if (provenance.length === 0) {
        // Explicit empty filter → return no rows. The simplest
        // expression is an always-false condition; keeps the rest of
        // the WHERE chain valid.
        conditions.push(sql`false`);
      } else {
        const prefixes = provenance.map((tok) => `${tok === "skill" ? "skill_run" : tok}:%`);
        // Use ANY(...) with LIKE-pattern array. postgres-js types
        // text-array literals correctly via `toTextArray`; see the
        // confidence filter above for the same idiom.
        conditions.push(sql`${workspaceFacts.createdBy} LIKE ANY(${toTextArray(prefixes)})`);
      }
      // period: best-effort overlap check via JSON path. Phase 1
      // implementation does period filtering at the application layer
      // for non-trivial Period kinds; the SQL filter just narrows.
      // Skipped for §3.2 — caller applies in-memory filter as needed.
      return db
        .select()
        .from(workspaceFacts)
        .where(and(...conditions))
        .orderBy(desc(workspaceFacts.validFrom));
    },

    async recordFact(args) {
      // 1. Validate claim against predicate's Zod schema.
      const predicate = getPredicate(args.predicateId);
      if (!predicate) throw new PredicateNotFoundError(args.predicateId);

      const parsed = predicate.claimSchema.safeParse(args.claim);
      if (!parsed.success) {
        throw new FactValidationError(
          args.predicateId,
          parsed.error.issues.map((i) => ({ path: i.path, message: i.message }))
        );
      }

      // 2. Auto-supersede: query for existing active fact matching
      //    (entity_id, predicate_id) and set its valid_to to now().
      //    Only fires when the predicate's policy is 'auto'.
      let supersedesId = args.supersedesFactId ?? null;
      if (predicate.supersedingPolicy === "auto" && supersedesId === null) {
        const priorActive = await db
          .select()
          .from(workspaceFacts)
          .where(
            and(
              eq(workspaceFacts.workspaceId, workspaceId),
              eq(workspaceFacts.entityId, args.entityId),
              eq(workspaceFacts.predicateId, args.predicateId),
              isNull(workspaceFacts.invalidAt),
              isNull(workspaceFacts.validTo)
            )
          )
          .orderBy(desc(workspaceFacts.validFrom))
          .limit(1);
        if (priorActive.length > 0) {
          const prior = priorActive[0]!;
          await db
            .update(workspaceFacts)
            .set({ validTo: new Date(args.validFrom) })
            .where(eq(workspaceFacts.id, prior.id));
          supersedesId = prior.id;
        }
      }

      // 3. Insert the new fact.
      const inserted = await db
        .insert(workspaceFacts)
        .values({
          workspaceId,
          entityId: args.entityId,
          predicateId: args.predicateId,
          predicateVersion: predicate.version,
          claim: parsed.data,
          sourceId: args.sourceId,
          confidence: args.confidence,
          validFrom: new Date(args.validFrom),
          validTo: args.validTo ? new Date(args.validTo) : null,
          supersedesFactId: supersedesId,
          createdBy: args.createdBy,
        })
        .returning();
      return inserted[0]!;
    },

    async invalidateFact(factId, atTimestamp) {
      await db
        .update(workspaceFacts)
        .set({ invalidAt: atTimestamp ? new Date(atTimestamp) : new Date() })
        .where(and(eq(workspaceFacts.workspaceId, workspaceId), eq(workspaceFacts.id, factId)));
    },

    async getSupersessionChain(factId) {
      // Walk backward: the given fact, its supersedes, its supersedes' supersedes, ...
      const chain: Fact[] = [];
      let current: string | null = factId;
      const seen = new Set<string>();
      while (current && !seen.has(current)) {
        seen.add(current);
        const rows: Fact[] = await db
          .select()
          .from(workspaceFacts)
          .where(and(eq(workspaceFacts.workspaceId, workspaceId), eq(workspaceFacts.id, current)))
          .limit(1);
        if (rows.length === 0) break;
        const row: Fact = rows[0]!;
        chain.push(row);
        current = row.supersedesFactId ?? null;
      }
      return chain;
    },

    // ── Assumptions ──────────────────────────────────────────────
    async getAssumption(name) {
      const rows = await db
        .select()
        .from(workspaceAssumptions)
        .where(
          and(
            eq(workspaceAssumptions.workspaceId, workspaceId),
            eq(workspaceAssumptions.name, name)
          )
        )
        .orderBy(desc(workspaceAssumptions.version))
        .limit(1);
      return rows[0] ?? null;
    },

    async recordAssumption({ name, value, unit, rationale, createdBy }) {
      // Compute next version atomically: SELECT MAX(version) ... + 1.
      // Race-prone under concurrent writes; for V3 staging that's
      // acceptable — a single skill run invokes recordAssumption serially.
      const existing = await db
        .select({ version: workspaceAssumptions.version })
        .from(workspaceAssumptions)
        .where(
          and(
            eq(workspaceAssumptions.workspaceId, workspaceId),
            eq(workspaceAssumptions.name, name)
          )
        )
        .orderBy(desc(workspaceAssumptions.version))
        .limit(1);
      const nextVersion = (existing[0]?.version ?? 0) + 1;
      const inserted = await db
        .insert(workspaceAssumptions)
        .values({
          workspaceId,
          name,
          version: nextVersion,
          value: value as object,
          unit,
          rationale,
          createdBy,
        })
        .returning();
      return inserted[0]!;
    },

    // ── Sources ──────────────────────────────────────────────────
    async recordSource({ type, reference, title, contentHash, bodyText, publishedAt }) {
      // Dedupe by content_hash if present. First writer wins —
      // re-scrapes of the same URL by a later skill (research after
      // SWOT, say) find the existing row and return it without
      // touching body_text. That preserves the original snapshot
      // text and is cheap (an indexed `contentHash` lookup).
      if (contentHash) {
        const existing = await db
          .select()
          .from(workspaceSources)
          .where(
            and(
              eq(workspaceSources.workspaceId, workspaceId),
              eq(workspaceSources.contentHash, contentHash)
            )
          )
          .limit(1);
        if (existing.length > 0) return existing[0]!;
      }
      // Phase 4 — published_at is a Date-mode timestamp column, so
      // normalize the incoming ISO string to a Date. A malformed
      // string degrades to null rather than throwing (the date is a
      // surfaced convenience, never load-bearing).
      let publishedAtDate: Date | null = null;
      if (publishedAt) {
        const ms = Date.parse(publishedAt);
        if (!Number.isNaN(ms)) publishedAtDate = new Date(ms);
      }
      const inserted = await db
        .insert(workspaceSources)
        .values({
          workspaceId,
          type,
          reference,
          title,
          contentHash,
          bodyText,
          publishedAt: publishedAtDate,
        })
        .returning();
      return inserted[0]!;
    },

    async getSource(id) {
      const rows = await db
        .select()
        .from(workspaceSources)
        .where(and(eq(workspaceSources.workspaceId, workspaceId), eq(workspaceSources.id, id)))
        .limit(1);
      return rows[0] ?? null;
    },

    async findOrCreateSourceByUrl({ url, title, qualityTier }) {
      // Look up by reference->>'url' first. jsonb_extract operator
      // is the same pattern the by-url route uses
      // (apps/api/src/routes/workspaces/workspace-sources.ts).
      const existing = await db
        .select()
        .from(workspaceSources)
        .where(
          and(
            eq(workspaceSources.workspaceId, workspaceId),
            sql`${workspaceSources.reference} ->> 'url' = ${url}`
          )
        )
        .orderBy(desc(workspaceSources.createdAt))
        .limit(1);
      if (existing.length > 0) {
        // Upgrade a stored 'standard' row to 'soft_deny' when the caller
        // (which owns the domain-tier list) classifies it so — the canvas
        // soft-deny gate reads THIS column, and a row minted before the
        // domain was tiered would otherwise stay wrongly citable (C21). Never
        // downgrade: a manual/soft_deny tier is authoritative.
        if (qualityTier === "soft_deny" && existing[0]!.qualityTier !== "soft_deny") {
          const [updated] = await db
            .update(workspaceSources)
            .set({ qualityTier })
            .where(eq(workspaceSources.id, existing[0]!.id))
            .returning();
          return updated ?? existing[0]!;
        }
        return existing[0]!;
      }
      // No row yet — insert a stub. body_text stays null; Phase 1.7's
      // lazy backfill scrapes it on first pane open if/when the
      // analyst clicks the citation pill. The caller-classified tier (C21)
      // is stamped at mint so the canvas soft-deny gate reads a live value.
      const inserted = await db
        .insert(workspaceSources)
        .values({
          workspaceId,
          type: "web_url",
          reference: { url },
          title,
          ...(qualityTier ? { qualityTier } : {}),
        })
        .returning();
      return inserted[0]!;
    },

    async getBodiedSourceByUrl(url) {
      // Most-recent row for this URL that actually carries a scraped body.
      // `isNotNull(body_text)` filters out empty stubs (minted by a
      // contentHash-miss recordSource or findOrCreateSourceByUrl) so the
      // verifier judges against the page web_search really scraped.
      const rows = await db
        .select()
        .from(workspaceSources)
        .where(
          and(
            eq(workspaceSources.workspaceId, workspaceId),
            sql`${workspaceSources.reference} ->> 'url' = ${url}`,
            isNotNull(workspaceSources.bodyText)
          )
        )
        .orderBy(desc(workspaceSources.createdAt))
        .limit(1);
      return rows[0] ?? null;
    },
  };
}

// Re-exports for caller ergonomics.
export { predicates };
