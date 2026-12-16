"use client";

/**
 * useAgents — fetch the authed user's Agents from `GET /api/agents`.
 *
 * Mirrors `useExperts` (AbortController + a `{ agents, isLoading, error,
 * refetch, deleteAgent }` shape) but flat: `/api/agents` returns a single
 * `AgentSummary[]`, not the official/user split experts carry. Used by the
 * chat agent-switcher and the Studio Agents section.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentSummary } from "@simplesurface/shared";
import { deleteAgent as apiDeleteAgent, listAgents } from "./agents-api";

export interface UseAgentsResult {
  agents: AgentSummary[];
  isLoading: boolean;
  error: string | null;
  refetch: () => void;
  /** Optimistically drop the row, then DELETE; refetch + rethrow on error. */
  deleteAgent: (id: string) => Promise<void>;
}

export function useAgents(): UseAgentsResult {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // `tick` is the refetch trigger — bumping it re-runs the effect.
  const [tick, setTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;

    let cancelled = false;
    setIsLoading(true);
    setError(null);

    listAgents(controller.signal)
      .then((rows) => {
        if (cancelled || controller.signal.aborted) return;
        setAgents(rows);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Failed to load agents");
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [tick]);

  const refetch = useCallback(() => setTick((t) => t + 1), []);

  const deleteAgent = useCallback(async (id: string) => {
    setAgents((prev) => prev.filter((a) => a.id !== id));
    try {
      await apiDeleteAgent(id);
    } catch (err) {
      setTick((t) => t + 1);
      throw err;
    }
  }, []);

  return { agents, isLoading, error, refetch, deleteAgent };
}
