import { citeInputSchema, MOE_TOOL_DESCRIPTIONS, type CiteInput } from "@simplesurface/shared";
import type { ToolExecutionContext } from "@simplesurface/registry";
import { and, eq, inArray } from "drizzle-orm";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import { isTrustLabelingEnabled } from "../lib/trust-labeling.js";
import { moeCitations, moeSources } from "../db/schema.js";
import { withRLS } from "../db/with-rls.js";
import type { Database } from "../db/index.js";
import { pinCitedChatSources } from "../lib/pin-cited-sources.js";
import { isSoftDenyEnabled } from "../lib/soft-deny.js";
import { isOneSourcePerCiteEnabled } from "../lib/one-source-per-cite.js";

/**
 * Minimal duck-typed view of the run's in-memory SourceRegistry the
 * orchestrator threads through `context.state.sources`. web_search adds every
 * retrieved source here synchronously before returning, so a source retrieved
 * THIS run is present even if its moe_sources persist later failed — which is
 * what makes the registry check persist-failure-proof.
 */
interface SourceRegistryView {
  has(sourceId: string): boolean;
}

/**
 * Result of resolving which cited source_ids were actually retrieved.
 * `kept` are persisted/cited; `dropped` were never retrieved (fabricated) and
 * are reported back to the model. `enforced` records whether enforcement
 * actually ran (false when the flag is off OR we couldn't validate at all).
 */
interface CiteResolution {
  kept: string[];
  dropped: string[];
  enforced: boolean;
}

/**
 * Moe's `cite` tool. Originally a pure no-op that let Claude surface
 * inline-citation markers; Sprint 5 added DB persistence into `moe_citations`.
 *
 * Phase 1 (trust substrate) — cite-only-retrieved enforcement, gated behind
 * `TRUST_LABELING`. The model could previously cite ANY `sN` id, including one
 * it never retrieved (a fabricated citation — the exact thing the trust
 * substrate's one hard line forbids). When the flag is on, a cited id is kept
 * ONLY if it was actually retrieved — present in the run's in-memory
 * SourceRegistry OR in `moe_sources` for this session. Fabricated ids are
 * dropped from the persisted citations AND surfaced back to the model so it
 * re-grounds or drops the claim. Drops happen ONLY when both checks are
 * authoritative and miss, so a DB blip / missing context can never false-drop
 * a real citation.
 *
 * Falls back to the prior no-op-persist behaviour when context fields are
 * absent (unit tests) and to today's blind-persist when the flag is off.
 */
async function execute(
  input: CiteInput,
  context: ToolExecutionContext
): Promise<{
  output: { cited_source_ids: string[] };
  resultForClaude: { ok: boolean; cited?: string[]; dropped?: string[]; note?: string };
}> {
  const resolution = await resolveCitations(input.source_ids, context);

  addSpanAttributes({
    "moe.cite.source_ids_count": input.source_ids.length,
    "moe.cite.enforced": resolution.enforced,
    "moe.cite.dropped_count": resolution.dropped.length,
  });

  // Redesign PR-9 — soft-deny enforcement. A market-research-firm source is
  // usable to reason but must NEVER land in a citation (primary trumps). When
  // MOE_SOFT_DENY is on, partition the retrieved ids by tier: only 'standard'
  // ids are recorded to moe_citations; 'soft_deny' ids are surfaced back with
  // a steer to ground the claim in a primary source. Fail-open (a tier-lookup
  // miss keeps the id citable — never silently drop a citable source).
  let citable = resolution.kept;
  let softDenied: string[] = [];
  if (isSoftDenyEnabled() && resolution.kept.length > 0) {
    const partition = await partitionByTier(resolution.kept, context);
    citable = partition.standard;
    softDenied = partition.softDenied;
  }

  // Item F-2 — one source per cite. A single cite carrying several source_ids
  // renders as one "[1, 2, 3]" pill whose click only ever opened the FIRST id
  // (citation-marker.tsx), so the extra ids were non-navigable noise on the
  // claim. When MOE_ONE_SOURCE_PER_CITE is on, keep only the first citable id
  // and surface the rest back so the model re-cites each with its own call —
  // one claim → one source → one marker. Gated (behaviour-visible); off = the
  // multi-id pill persists exactly as today.
  let citeOverflow: string[] = [];
  if (isOneSourcePerCiteEnabled() && citable.length > 1) {
    citeOverflow = citable.slice(1);
    citable = citable.slice(0, 1);
  }
  addSpanAttributes({ "moe.cite.overflow_count": citeOverflow.length });

  await persistCitations(citable, context);

  // Redesign PR-8 — auto-pin the cited evidence so it never falls to the
  // ephemeral workspace_sources GC. Best-effort + fail-soft (a pin miss never
  // fails the cite). No-op when the context lacks db/identity (unit stubs).
  {
    const db = context.db as Database | undefined;
    const { userId, workspaceId, sessionId, orgId } = context;
    if (db && userId && workspaceId && sessionId && citable.length > 0) {
      await pinCitedChatSources(
        db,
        { userId, orgId: orgId ?? null },
        { workspaceId, sessionId, sourceIds: citable, logger: context.logger }
      );
    }
  }

  const notes: string[] = [];
  if (citeOverflow.length > 0) {
    notes.push(
      `Only the first source was recorded for this claim. Each cite call records ONE source, so ` +
        `these additional sources were not attached: ${citeOverflow.join(", ")}. If this claim ` +
        `genuinely rests on more than one source, make a separate cite call for each one — one ` +
        `claim, one source, one marker.`
    );
  }
  if (resolution.dropped.length > 0) {
    notes.push(
      `These source ids were NOT recorded because they were not returned by web_search in this ` +
        `conversation: ${resolution.dropped.join(", ")}. Cite ONLY the sN ids from your web_search ` +
        `results. If a claim needs support, run web_search first, then cite a real result — never ` +
        `invent a source id.`
    );
  }
  if (softDenied.length > 0) {
    notes.push(
      `These sources are market-research aggregators and were NOT recorded as citations: ` +
        `${softDenied.join(", ")}. Use them to triangulate, but ground the claim in a PRIMARY ` +
        `source (a company filing, official statistic, or trade body). If no primary source ` +
        `exists, state the figure as an assumption/derivation rather than citing the aggregator.`
    );
  }

  if (notes.length > 0) {
    return {
      output: { cited_source_ids: citable },
      resultForClaude: {
        ok: citable.length > 0,
        cited: citable,
        ...(resolution.dropped.length > 0 ? { dropped: resolution.dropped } : {}),
        note: notes.join(" "),
      },
    };
  }

  return { output: { cited_source_ids: citable }, resultForClaude: { ok: true } };
}

/**
 * Redesign PR-9 — partition retrieved source ids into citable ('standard') vs
 * 'soft_deny' by reading `moe_sources.quality_tier` for this session. Fail-open:
 * an id not found in moe_sources (registry-only, persist not yet landed) OR any
 * DB error leaves the id CITABLE — a tier miss must never silently drop a
 * source. No db/identity → everything citable (unit stubs).
 */
async function partitionByTier(
  sourceIds: string[],
  context: ToolExecutionContext
): Promise<{ standard: string[]; softDenied: string[] }> {
  const db = context.db as Database | undefined;
  const { userId, workspaceId, sessionId, orgId } = context;
  if (!db || !userId || !workspaceId || !sessionId) {
    return { standard: sourceIds, softDenied: [] };
  }
  try {
    const softSet = await withRLS(db, { userId, orgId: orgId ?? null }, async (tx) => {
      const rows = (await tx
        .select({ sourceId: moeSources.sourceId, qualityTier: moeSources.qualityTier })
        .from(moeSources)
        .where(
          and(eq(moeSources.sessionId, sessionId), inArray(moeSources.sourceId, sourceIds))
        )) as Array<{ sourceId: string; qualityTier: string }>;
      return new Set(rows.filter((r) => r.qualityTier === "soft_deny").map((r) => r.sourceId));
    });
    return {
      standard: sourceIds.filter((id) => !softSet.has(id)),
      softDenied: sourceIds.filter((id) => softSet.has(id)),
    };
  } catch (err) {
    context.logger.warn("moe cite soft-deny tier lookup failed — keeping all citable", {
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { standard: sourceIds, softDenied: [] };
  }
}

/**
 * Resolve which cited ids were actually retrieved. Registry first (cheap,
 * persist-failure-proof, this-run), then a single indexed moe_sources lookup
 * for the remainder (cross-turn). An id is DROPPED only when BOTH checks were
 * able to run authoritatively and neither found it — otherwise it is KEPT
 * (never false-drop on uncertainty).
 */
async function resolveCitations(
  sourceIds: string[],
  context: ToolExecutionContext
): Promise<CiteResolution> {
  if (!isTrustLabelingEnabled() || sourceIds.length === 0) {
    return { kept: sourceIds, dropped: [], enforced: false };
  }

  const registry = context.state?.sources as SourceRegistryView | undefined;
  const registryOk = typeof registry?.has === "function";

  const db = context.db as Database | undefined;
  const { userId, workspaceId, sessionId, orgId } = context;
  const dbOk = Boolean(db && userId && workspaceId && sessionId);

  // Can't validate either way → don't enforce (preserves today's behaviour for
  // bare-context callers, e.g. unit tests without a registry or DB).
  if (!registryOk && !dbOk) {
    return { kept: sourceIds, dropped: [], enforced: false };
  }

  const inRegistry = new Set(registryOk ? sourceIds.filter((id) => registry!.has(id)) : []);
  const needDb = sourceIds.filter((id) => !inRegistry.has(id));

  const inDb = new Set<string>();
  let dbChecked = false;
  if (dbOk && needDb.length > 0) {
    try {
      const rows = await withRLS(db!, { userId: userId!, orgId: orgId ?? null }, (tx) =>
        tx
          .select({ sourceId: moeSources.sourceId })
          .from(moeSources)
          // Scope by (workspace_id, session_id) — RLS already filters to the
          // caller's workspaces; pairing both columns is defense-in-depth and
          // hits the moe_sources_workspace_session_idx composite index.
          .where(
            and(
              eq(moeSources.workspaceId, workspaceId!),
              eq(moeSources.sessionId, sessionId!),
              inArray(moeSources.sourceId, needDb)
            )
          )
      );
      for (const r of rows) inDb.add(r.sourceId);
      dbChecked = true;
    } catch (err) {
      // Inconclusive DB check → keep the unverified remainder (never false-drop).
      context.logger.warn("moe cite-enforcement source lookup failed", {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
      dbChecked = false;
    }
  } else if (needDb.length === 0) {
    dbChecked = true; // nothing left to check — registry covered everything
  }

  const kept: string[] = [];
  const dropped: string[] = [];
  for (const id of sourceIds) {
    if (inRegistry.has(id) || inDb.has(id)) {
      kept.push(id);
      continue;
    }
    // Not found. Drop ONLY when both checks were authoritative (registry could
    // check AND the db lookup for this id actually ran). Else keep — uncertainty
    // must never strip a real citation.
    const bothAuthoritative = registryOk && dbOk && dbChecked;
    if (bothAuthoritative) dropped.push(id);
    else kept.push(id);
  }

  return { kept, dropped, enforced: true };
}

async function persistCitations(sourceIds: string[], context: ToolExecutionContext): Promise<void> {
  const db = context.db as Database | undefined;
  const { userId, workspaceId, sessionId, currentToolUseId, orgId } = context;
  if (!db || !userId || !workspaceId || !sessionId || !currentToolUseId) {
    return;
  }
  if (sourceIds.length === 0) return;
  try {
    await withRLS(db, { userId, orgId: orgId ?? null }, async (tx) => {
      await tx
        .insert(moeCitations)
        .values(
          sourceIds.map((sid) => ({
            workspaceId,
            sessionId,
            sourceId: sid,
            artifactType: "chat",
            artifactId: currentToolUseId,
          }))
        )
        .onConflictDoNothing({
          target: [
            moeCitations.workspaceId,
            moeCitations.sessionId,
            moeCitations.sourceId,
            moeCitations.artifactType,
            moeCitations.artifactId,
          ],
        });
    });
  } catch (err) {
    context.logger.warn("moe_citations persistence failed", {
      sessionId,
      artifactId: currentToolUseId,
      sourceIds,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export default {
  name: "cite",
  description: MOE_TOOL_DESCRIPTIONS.cite,
  schema: citeInputSchema,
  execute,
  metadata: {
    requires_network: false,
    idempotent: true,
  },
};
