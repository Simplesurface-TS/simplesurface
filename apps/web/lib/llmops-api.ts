/**
 * LLMOps v1 API client — Sprint 16.8.
 *
 * Typed fetch helpers for the persona-forks endpoint. (The per-skill
 * model-overrides surface + plan-capability gating were removed in PR-DEL
 * alongside the skills system.)
 */

import { apiFetch } from "./api";

// ── Composite persona endpoint (global body + fork in one round-trip) ──

export interface PersonaWithFork {
  name: string;
  /** Global persona version (v1 returns the constant "1.0.0"). */
  version: string;
  /** Global persona body — the on-disk markdown body below YAML frontmatter. */
  body: string;
  /** Workspace fork row, or null when no fork exists. */
  fork: PersonaFork | null;
}

export function fetchPersonaWithFork(
  workspaceId: string,
  personaName: string
): Promise<PersonaWithFork> {
  return apiFetch<PersonaWithFork>(
    `/workspaces/${workspaceId}/personas/${encodeURIComponent(personaName)}`,
    { method: "GET" }
  );
}

// ── Persona forks ───────────────────────────────────────────────────

export interface PersonaFork {
  id: string;
  workspace_id: string;
  persona_name: string;
  prompt_body: string;
  base_version: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface PersonaForksListResponse {
  forks: PersonaFork[];
}

export function fetchPersonaForks(workspaceId: string): Promise<PersonaForksListResponse> {
  return apiFetch<PersonaForksListResponse>(`/workspaces/${workspaceId}/persona-forks`, {
    method: "GET",
  });
}

/**
 * Fetch a single fork. Returns `null` when no fork exists (404 from
 * the server — caller treats this as "no fork yet, render the editor
 * with the global persona body as starting content").
 */
export async function fetchPersonaFork(
  workspaceId: string,
  personaName: string
): Promise<PersonaFork | null> {
  try {
    return await apiFetch<PersonaFork>(
      `/workspaces/${workspaceId}/persona-forks/${encodeURIComponent(personaName)}`,
      { method: "GET" }
    );
  } catch (err) {
    // The apiFetch helper throws `Error` on non-2xx; we differentiate
    // 404 from real failures by checking the error message contents.
    // Future: wire a structured-error path through apiFetch so this
    // narrow-by-message check goes away.
    if (err instanceof Error && /persona_fork_not_found|HTTP 404/i.test(err.message)) {
      return null;
    }
    throw err;
  }
}

export interface UpsertPersonaForkArgs {
  promptBody: string;
  baseVersion: string;
}

export function upsertPersonaFork(
  workspaceId: string,
  personaName: string,
  args: UpsertPersonaForkArgs
): Promise<PersonaFork> {
  return apiFetch<PersonaFork>(
    `/workspaces/${workspaceId}/persona-forks/${encodeURIComponent(personaName)}`,
    {
      method: "PUT",
      body: JSON.stringify({
        promptBody: args.promptBody,
        baseVersion: args.baseVersion,
      }),
    }
  );
}

export function deletePersonaFork(
  workspaceId: string,
  personaName: string
): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>(
    `/workspaces/${workspaceId}/persona-forks/${encodeURIComponent(personaName)}`,
    { method: "DELETE" }
  );
}
