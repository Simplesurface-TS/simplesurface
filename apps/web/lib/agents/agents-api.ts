"use client";

/**
 * Agents API client (PR-A2) — thin imperative wrappers over the
 * `/api/agents` CRUD surface, mirroring the Experts data layer's house
 * style (`apiFetch` from `@/lib/api`, leading-slash paths, token resolved
 * internally, errors bubble as `Error` with a `.status`).
 *
 * An Agent is a user-authored conversational persona that inhabits the Moe
 * chat in place of the default Moe. The wire shape (`AgentSummary`) is flat
 * — no steps/variables — so unlike experts there's no draft→wire reshape.
 */

import { apiFetch } from "@/lib/api";
import { expectArray } from "@/lib/expect-array";
import type { AgentSummary } from "@simplesurface/shared";

export type { AgentSummary } from "@simplesurface/shared";

interface ListAgentsResponse {
  agents: AgentSummary[];
}

/** GET /api/agents — the caller's agents, newest-edited first. */
export async function listAgents(signal?: AbortSignal): Promise<AgentSummary[]> {
  const res = await apiFetch<ListAgentsResponse>("/api/agents", { signal });
  // `apiFetch<T>`'s generic is a compile-time assertion only — a malformed
  // response degrades to [] rather than leaving `agents` undefined for the
  // `.find()` consumers downstream (moe-ribbon.tsx's agent switcher).
  return expectArray<AgentSummary>(res, "agents", { endpoint: "/api/agents" });
}

/** GET /api/agents/:id */
export function getAgent(id: string, signal?: AbortSignal): Promise<AgentSummary> {
  return apiFetch<AgentSummary>(`/api/agents/${id}`, { signal });
}

/** DELETE /api/agents/:id (soft delete; 204 → void). */
export function deleteAgent(id: string): Promise<void> {
  return apiFetch<void>(`/api/agents/${id}`, { method: "DELETE" });
}
