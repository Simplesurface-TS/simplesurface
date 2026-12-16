/**
 * Admin write helpers for the marketing content engine. Client-side
 * only — every call authenticates via `apiFetch` (Clerk Bearer) against
 * the audited `/admin/content/*` routes, which are gated by
 * `requirePlatformAdmin` on the API.
 *
 * Contract note: the API validates authorable fields with zod
 * `.strict()` + `.optional()` — optional fields must be OMITTED, never
 * sent as `null` (a `null` fails the string schema). The Content Studio
 * builds inputs accordingly (drop empties rather than nulling them).
 */

import { apiFetch, API_URL } from "@/lib/api";
import type { MarketingContentKind } from "@/lib/marketing-content";

export type ContentStatus = "draft" | "published";

/** Row from `GET /admin/content` — list projection (no body). */
export interface AdminContentListRow {
  id: string;
  kind: MarketingContentKind;
  slug: string;
  title: string;
  excerpt: string | null;
  coverImageUrl: string | null;
  tags: string[];
  status: ContentStatus;
  publishedAt: string | null;
  docGroup: string | null;
  sortOrder: number;
  updatedAt: string;
  updatedByEmail: string;
  updatedByName: string | null;
}

/** Full row from `GET /admin/content/:id` — includes the editor JSON. */
export interface AdminContentRow {
  id: string;
  kind: MarketingContentKind;
  slug: string;
  title: string;
  excerpt: string | null;
  bodyJson: Record<string, unknown>;
  bodyHtml: string;
  coverImageUrl: string | null;
  tags: string[];
  status: ContentStatus;
  publishedAt: string | null;
  docGroup: string | null;
  sortOrder: number;
  seoTitle: string | null;
  seoDescription: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Authorable fields. Optional fields are OMITTED, not nulled. */
export interface ContentInput {
  kind: MarketingContentKind;
  slug: string;
  title: string;
  excerpt?: string;
  bodyJson: Record<string, unknown>;
  bodyHtml: string;
  coverImageUrl?: string;
  tags?: string[];
  docGroup?: string;
  sortOrder?: number;
  seoTitle?: string;
  seoDescription?: string;
}

export async function adminListContent(params?: {
  kind?: MarketingContentKind;
  status?: ContentStatus;
}): Promise<AdminContentListRow[]> {
  const qs = new URLSearchParams();
  if (params?.kind) qs.set("kind", params.kind);
  if (params?.status) qs.set("status", params.status);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const { rows } = await apiFetch<{ rows: AdminContentListRow[] }>(`/admin/content${suffix}`);
  return rows;
}

export async function adminGetContent(id: string): Promise<AdminContentRow> {
  const { row } = await apiFetch<{ row: AdminContentRow }>(`/admin/content/${id}`);
  return row;
}

export async function adminCreateContent(input: ContentInput): Promise<AdminContentRow> {
  const { row } = await apiFetch<{ row: AdminContentRow }>(`/admin/content`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return row;
}

export async function adminUpdateContent(
  id: string,
  input: Partial<ContentInput>
): Promise<AdminContentRow> {
  const { row } = await apiFetch<{ row: AdminContentRow }>(`/admin/content/${id}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return row;
}

export async function adminPublishContent(id: string): Promise<AdminContentRow> {
  const { row } = await apiFetch<{ row: AdminContentRow }>(`/admin/content/${id}/publish`, {
    method: "POST",
  });
  return row;
}

export async function adminUnpublishContent(id: string): Promise<AdminContentRow> {
  const { row } = await apiFetch<{ row: AdminContentRow }>(`/admin/content/${id}/unpublish`, {
    method: "POST",
  });
  return row;
}

export async function adminDeleteContent(id: string): Promise<void> {
  await apiFetch<{ removed: number }>(`/admin/content/${id}`, { method: "DELETE" });
}

export interface ContentImageUploadResult {
  id: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  widthPx: number;
  heightPx: number;
}

/**
 * Upload an image for use in content (cover or, later, inline). Uses a
 * raw multipart `fetch` rather than `apiFetch` because `apiFetch`
 * forces `Content-Type: application/json` whenever a body is present —
 * which would clobber the multipart boundary the browser sets for
 * `FormData`. Mirrors `apiUploadImage` in lib/api.ts.
 */
export async function adminUploadContentImage(file: File): Promise<ContentImageUploadResult> {
  const token = await readClerkToken();
  const formData = new FormData();
  formData.append("file", file);
  const res = await fetch(`${API_URL}/admin/content/images`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: "image_upload_failed" }));
    throw new Error((err as { error?: string }).error || `HTTP ${res.status}`);
  }
  return res.json();
}

async function readClerkToken(): Promise<string | null> {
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
