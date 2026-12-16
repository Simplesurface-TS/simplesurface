"use client";

/**
 * useVisibleModels — fetch the admin-approved model catalog from
 * `GET /api/models` (PR-5).
 *
 * The endpoint returns only models that are BOTH enabled AND user-visible
 * (admin-gated via the Moe control plane) AND have a real chat client.
 *
 * Model governance (2026-08-13 CEO ruling) — Moe's own model is admin-set,
 * not user-chosen. This hook's one remaining consumer is the Studio Agent
 * editor's model dropdown (moe-panel-studio-agents.tsx): `user_visible` is
 * now exactly "assignable to an agent". Mirrors `useAgents`
 * (AbortController + refetch-on-open).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { expectArray } from "@/lib/expect-array";

export interface VisibleModel {
  /** Canonical MODEL_REGISTRY id — saved on an agent's `model` field. */
  id: string;
  displayName: string;
  provider: string;
  /** The platform default model (moe_models.is_default). */
  isDefault: boolean;
  supportsVision: boolean;
  contextWindow: number;
}

interface ListModelsResponse {
  models: VisibleModel[];
}

export interface UseVisibleModelsResult {
  models: VisibleModel[];
  isLoading: boolean;
  error: string | null;
  refetch: () => void;
}

export function useVisibleModels(): UseVisibleModelsResult {
  const [models, setModels] = useState<VisibleModel[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;

    let cancelled = false;
    setIsLoading(true);
    setError(null);

    apiFetch<ListModelsResponse>("/api/models", { signal: controller.signal })
      .then((res) => {
        if (cancelled || controller.signal.aborted) return;
        // `apiFetch<ListModelsResponse>`'s generic is a compile-time
        // assertion only — validate the wire shape before trusting it into
        // state. A malformed response degrades to an empty list rather than
        // leaving `models` undefined for `.find()` callers downstream.
        setModels(expectArray<VisibleModel>(res, "models", { endpoint: "/api/models" }));
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Failed to load models");
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [tick]);

  const refetch = useCallback(() => setTick((t) => t + 1), []);

  return { models, isLoading, error, refetch };
}
