"use client";

/**
 * useConnectors — owns the Studio's BYO-API connector server state.
 *
 * Wraps the /api/connectors routes (Phase 2):
 *   GET    /api/connectors            list (redacted — never the secret)
 *   POST   /api/connectors            create
 *   PATCH  /api/connectors/:id        update
 *   DELETE /api/connectors/:id        soft delete
 *   POST   /api/connectors/:id/test   run with sample inputs
 *
 * Raw `fetch` (not apiFetch) for the same reason as useUserApiKeys: we
 * want the structured error/result bodies, not apiFetch's flattening.
 * The Clerk token resolution mirrors that hook.
 */

import { useCallback, useEffect, useState } from "react";
import type {
  ConnectorSummary,
  CreateConnectorInput,
  UpdateConnectorInput,
  ConnectorTestResult,
} from "@simplesurface/shared";
import { API_URL } from "@/lib/api";

async function getClerkToken(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  const clerk = (
    window as unknown as { Clerk?: { session?: { getToken: () => Promise<string | null> } } }
  ).Clerk;
  if (!clerk?.session) return null;
  try {
    return await clerk.session.getToken();
  } catch {
    return null;
  }
}

async function authHeaders(json: boolean): Promise<Record<string, string>> {
  const token = (await getClerkToken()) ?? "";
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export interface UseConnectorsReturn {
  connectors: ConnectorSummary[];
  isLoading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
  createConnector: (input: CreateConnectorInput) => Promise<ConnectorSummary>;
  updateConnector: (id: string, input: UpdateConnectorInput) => Promise<ConnectorSummary>;
  removeConnector: (id: string) => Promise<void>;
  testConnector: (id: string, inputs: Record<string, string>) => Promise<ConnectorTestResult>;
}

/** Pull a human message out of a non-ok JSON body. */
async function errorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
  return body.message || body.error || `HTTP ${res.status}`;
}

export function useConnectors(): UseConnectorsReturn {
  const [connectors, setConnectors] = useState<ConnectorSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_URL}/api/connectors`, { headers: await authHeaders(false) });
      if (!res.ok) throw new Error(await errorMessage(res));
      const data = (await res.json()) as { connectors: ConnectorSummary[] };
      setConnectors(data.connectors ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load connectors");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  const createConnector = useCallback(async (input: CreateConnectorInput) => {
    const res = await fetch(`${API_URL}/api/connectors`, {
      method: "POST",
      headers: await authHeaders(true),
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error(await errorMessage(res));
    const created = (await res.json()) as ConnectorSummary;
    setConnectors((prev) => [created, ...prev]);
    return created;
  }, []);

  const updateConnector = useCallback(async (id: string, input: UpdateConnectorInput) => {
    const res = await fetch(`${API_URL}/api/connectors/${id}`, {
      method: "PATCH",
      headers: await authHeaders(true),
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error(await errorMessage(res));
    const updated = (await res.json()) as ConnectorSummary;
    setConnectors((prev) => prev.map((c) => (c.id === id ? updated : c)));
    return updated;
  }, []);

  const removeConnector = useCallback(async (id: string) => {
    const res = await fetch(`${API_URL}/api/connectors/${id}`, {
      method: "DELETE",
      headers: await authHeaders(false),
    });
    if (res.status !== 204 && res.status !== 404) {
      throw new Error(await errorMessage(res));
    }
    setConnectors((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const testConnector = useCallback(async (id: string, inputs: Record<string, string>) => {
    const res = await fetch(`${API_URL}/api/connectors/${id}/test`, {
      method: "POST",
      headers: await authHeaders(true),
      body: JSON.stringify({ inputs }),
    });
    if (!res.ok) {
      // 4xx (404/400) — surface as a failed test result rather than throwing.
      return { ok: false, error: `http_${res.status}`, message: await errorMessage(res) };
    }
    return (await res.json()) as ConnectorTestResult;
  }, []);

  return {
    connectors,
    isLoading,
    error,
    refetch,
    createConnector,
    updateConnector,
    removeConnector,
    testConnector,
  };
}
