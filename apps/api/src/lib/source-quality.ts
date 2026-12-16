/**
 * Source quality tiering (redesign PR-9). Classifies a source URL against the
 * global, admin-editable `source_domain_tiers` registry: a market-research
 * aggregator is 'soft_deny' (usable to reason / triangulate, never a citation
 * once MOE_SOFT_DENY is on); everything else is 'standard'.
 *
 * The domain match is suffix-based so a registrable domain covers its
 * subdomains (www.grandviewresearch.com AND grandviewresearch.com match the
 * seeded 'grandviewresearch.com'). The registry is loaded once per short TTL
 * (it changes rarely — admin edits) rather than per source.
 */

import { and, eq } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { moeSources, sourceDomainTiers, type SourceQualityTier } from "../db/schema.js";
import { withRLS } from "../db/with-rls.js";

/** Extract the lowercased registrable hostname (sans leading www.) from a URL. */
export function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * PURE — is this URL's host in the given domain set? Suffix match: the host
 * equals a domain OR ends with `.<domain>` (a subdomain). Case-insensitive.
 * A malformed URL never matches (fail-open: don't over-block).
 */
export function hostInDomainSet(url: string, domains: ReadonlySet<string>): boolean {
  const host = hostnameOf(url);
  if (!host) return false;
  for (const d of domains) {
    if (host === d || host.endsWith(`.${d}`)) return true;
  }
  return false;
}

/**
 * PURE — classify a URL's host into its quality tier. `low_quality` is the
 * stricter tier and is checked first, so it wins if a domain somehow appears in
 * both lists. The low-quality set is optional; omit it (existing callers) to
 * classify only standard vs soft_deny, exactly as before.
 */
export function classifyDomainTier(
  url: string,
  softDenyDomains: ReadonlySet<string>,
  lowQualityDomains?: ReadonlySet<string>
): SourceQualityTier {
  if (lowQualityDomains && hostInDomainSet(url, lowQualityDomains)) return "low_quality";
  if (hostInDomainSet(url, softDenyDomains)) return "soft_deny";
  return "standard";
}

/* ── Cached registry loader ─────────────────────────────────────────────*/

const CACHE_TTL_MS = 5 * 60 * 1000;
let cache: { domains: Set<string>; at: number } | null = null;
let lowQualityCache: { domains: Set<string>; at: number } | null = null;

/** Clear the loader caches (tests). */
export function __resetSoftDenyCache(): void {
  cache = null;
  lowQualityCache = null;
}

/**
 * Load the soft-deny domain set from `source_domain_tiers`, cached for a short
 * TTL. Fail-soft: on a DB error (or the table absent pre-migration) returns the
 * last good cache, else an empty set — a lookup failure must never mis-tier a
 * source as soft-denied (that would silently drop a citable source). The table
 * has a `USING (true)` SELECT policy, so a plain (session-var-free) read works.
 */
export async function loadSoftDenyDomains(
  db: Database,
  opts: { now?: number } = {}
): Promise<Set<string>> {
  const now = opts.now ?? Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.domains;
  try {
    const rows = await db
      .select({ domain: sourceDomainTiers.domain })
      .from(sourceDomainTiers)
      .where(eq(sourceDomainTiers.tier, "soft_deny"));
    const domains = new Set(rows.map((r) => r.domain.toLowerCase()));
    cache = { domains, at: now };
    return domains;
  } catch {
    return cache?.domains ?? new Set<string>();
  }
}

/**
 * Load the low-quality domain set from `source_domain_tiers` (F2), cached for a
 * short TTL. Fail-soft exactly like loadSoftDenyDomains: on a DB error (or the
 * table absent) returns the last good cache, else an empty set — a lookup
 * failure must never mis-drop a legitimate source.
 */
export async function loadLowQualityDomains(
  db: Database,
  opts: { now?: number } = {}
): Promise<Set<string>> {
  const now = opts.now ?? Date.now();
  if (lowQualityCache && now - lowQualityCache.at < CACHE_TTL_MS) return lowQualityCache.domains;
  try {
    const rows = await db
      .select({ domain: sourceDomainTiers.domain })
      .from(sourceDomainTiers)
      .where(eq(sourceDomainTiers.tier, "low_quality"));
    const domains = new Set(rows.map((r) => r.domain.toLowerCase()));
    lowQualityCache = { domains, at: now };
    return domains;
  } catch {
    return lowQualityCache?.domains ?? new Set<string>();
  }
}

/**
 * The soft-denied (aggregator) moe_sources source ids for a session. The
 * scoping proposal path uses this to filter soft-denied ids out of the card's
 * citation markers (C20), mirroring the chat cite path's soft-deny split. The
 * session key is the run id (moe_sources.session_id = runId).
 */
export async function loadSoftDeniedSessionSourceIds(
  db: Database,
  ctx: { userId: string; orgId: string | null },
  sessionId: string
): Promise<Set<string>> {
  const rows = await withRLS(db, ctx, async (tx) =>
    tx
      .select({ sourceId: moeSources.sourceId })
      .from(moeSources)
      .where(and(eq(moeSources.sessionId, sessionId), eq(moeSources.qualityTier, "soft_deny")))
  );
  return new Set(rows.map((r) => r.sourceId));
}
