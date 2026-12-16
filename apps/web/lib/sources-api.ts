"use client";

/**
 * Sprint 5 client wrappers for the citation read endpoints.
 *
 *   GET  /workspaces/:wsid/sessions/:sid/sources     → SessionSource[]
 *   GET  /workspaces/:wsid/sessions/:sid/citations   → SessionCitation[]
 *
 * Wrapped around `apiFetch` so Bearer-token attach + 401 logout
 * behaviour stays consistent with every other API call in the app.
 *
 * NOTE: the write wrapper (`postCitationEdges` → POST /…/citations)
 * was removed 2026-05-23. It was retired in Sprint 12.5g — citation
 * edges are now persisted server-side by the `cite` tool's executor
 * (uniformly for any artifact: block / document / sheet / slide / chat),
 * so the frontend no longer POSTs edges per mutation. The wrapper had
 * been dead (no call sites) since that change.
 */

import { apiFetch } from "./api";

/** Row shape returned by `GET /…/sessions/:sid/sources`. */
export interface SessionSource {
  id: string;
  source_id: string; // `s\d+`
  url: string;
  title: string;
  published_at: string | null;
  excerpt: string;
  created_at: string;
}

export type CitationArtifactType = "block" | "document" | "sheet" | "slide" | "chat";

/** Row shape returned by `GET /…/sessions/:sid/citations`. */
export interface SessionCitation {
  id: string;
  source_id: string;
  artifact_type: CitationArtifactType;
  artifact_id: string;
  created_at: string;
}

export function fetchSessionSources(
  workspaceId: string,
  sessionId: string
): Promise<SessionSource[]> {
  return apiFetch<SessionSource[]>(`/workspaces/${workspaceId}/sessions/${sessionId}/sources`);
}

export function fetchSessionCitations(
  workspaceId: string,
  sessionId: string,
  filter?: { artifact_type?: CitationArtifactType; artifact_id?: string }
): Promise<SessionCitation[]> {
  const qs = new URLSearchParams();
  if (filter?.artifact_type) qs.set("artifact_type", filter.artifact_type);
  if (filter?.artifact_id) qs.set("artifact_id", filter.artifact_id);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<SessionCitation[]>(
    `/workspaces/${workspaceId}/sessions/${sessionId}/citations${suffix}`
  );
}
