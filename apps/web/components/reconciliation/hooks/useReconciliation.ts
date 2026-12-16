"use client";

/**
 * useReconciliation — Sprint 16 §3.12.
 *
 * Posts the analyst's resolution choice to
 *   POST /workspaces/:wsid/facts/:factId/reconcile
 * and returns the request lifecycle state. The card collapses to a
 * badge on success; the badge expands back to the full card on
 * click + a fresh useReconciliation can be issued (creating another
 * supersession edge in the chain).
 */

import { useCallback, useState } from "react";

import { apiFetch } from "../../../lib/api";

export interface ReconcileBody {
  claim: unknown;
  confidence: "high" | "med" | "low" | "unknown";
  /** UUID of a workspace_sources row, or null for override-with-custom. */
  sourceId: string | null;
  /** Optional override rationale (analyst free-text). */
  note?: string;
}

export interface ReconcileResponse {
  id: string;
  workspace_id: string;
  entity_id: string;
  predicate_id: string;
  predicate_version: number;
  claim: unknown;
  source_id: string | null;
  confidence: string;
  valid_from: string;
  valid_to: string | null;
  invalid_at: string | null;
  supersedes_fact_id: string | null;
  created_by: string;
  created_at: string;
}

export interface UseReconciliationResult {
  /** Issue the POST. Returns the new fact on success; throws on error. */
  reconcile: (body: ReconcileBody) => Promise<ReconcileResponse>;
  loading: boolean;
  error: Error | null;
  /** The most recently recorded fact, if any. */
  data: ReconcileResponse | null;
}

export function useReconciliation(workspaceId: string, factId: string): UseReconciliationResult {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [data, setData] = useState<ReconcileResponse | null>(null);

  const reconcile = useCallback(
    async (body: ReconcileBody) => {
      setLoading(true);
      setError(null);
      try {
        const result = await apiFetch<ReconcileResponse>(
          `/workspaces/${workspaceId}/facts/${factId}/reconcile`,
          {
            method: "POST",
            body: JSON.stringify(body),
          }
        );
        setData(result);
        return result;
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        setError(e);
        throw e;
      } finally {
        setLoading(false);
      }
    },
    [workspaceId, factId]
  );

  return { reconcile, loading, error, data };
}
