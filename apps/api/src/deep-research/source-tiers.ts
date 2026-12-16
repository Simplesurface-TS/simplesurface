// The domain registry's tiers (lib/source-quality.ts, table source_domain_tiers, admin-edited) as one lookup a
// workflow run hands its helpers' tool context (ToolCtx.sourceTier): gather labels and orders pages by it and never
// leaves one out. Loaded once per run; fail-soft as the registry's loaders are (a lookup failure reads as standard).
import type { Database } from "../db/index.js";
import {
  classifyDomainTier,
  loadLowQualityDomains,
  loadSoftDenyDomains,
} from "../lib/source-quality.js";

export async function sourceTierLookup(
  db: Database
): Promise<(url: string) => "standard" | "soft_deny" | "low_quality"> {
  const [softDeny, lowQuality] = await Promise.all([
    loadSoftDenyDomains(db),
    loadLowQualityDomains(db),
  ]);
  return (url) => classifyDomainTier(url, softDeny, lowQuality);
}
