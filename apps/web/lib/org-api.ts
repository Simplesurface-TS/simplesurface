/**
 * Org Console API client — PR2 (enterprise-readiness).
 *
 * Thin typed wrappers over `/org/*` (see
 * `apps/api/src/routes/org/index.ts` for the authorization model —
 * every read is scoped server-side by the caller's active org from
 * the verified Clerk JWT, never a client-supplied id).
 */
import { apiFetch } from "./api";

export interface OrgSpendPoint {
  date: string;
  credits: number;
}

export interface OrgSummary {
  role: "admin" | "member";
  orgName: string;
  plan: string;
  poolBalance: number;
  monthToDateSpend: number;
  seatsUsed: number;
  /** Null until PR3's storage rollup lands. */
  storageUsedBytes: number | null;
  spendSeries: OrgSpendPoint[];
  /** Launch A-N5: false until the company's shared balance exists (an admin sets it up by adding funds). */
  poolSetUp?: boolean;
  /** Launch A-N5: for a member, the admins to ask by name. */
  admins?: string[];
}

export function fetchOrgSummary(): Promise<OrgSummary> {
  return apiFetch<OrgSummary>("/org/summary", { method: "GET" });
}

export interface OrgMemberRow {
  userId: string;
  name: string;
  email: string;
  role: string;
  creditsUsedThisMonth: number;
  /** Null = pooled (no personal ceiling), NOT zero. Zero is a real, distinct "blocked" state. */
  monthlyCap: number | null;
}

export interface OrgMembersResponse {
  members: OrgMemberRow[];
}

export type OrgMemberSortKey = "name" | "email" | "role" | "creditsUsedThisMonth" | "monthlyCap";

export function fetchOrgMembers(opts: {
  sort?: OrgMemberSortKey;
  dir?: "asc" | "desc";
  q?: string;
}): Promise<OrgMembersResponse> {
  const params = new URLSearchParams();
  if (opts.sort) params.set("sort", opts.sort);
  if (opts.dir) params.set("dir", opts.dir);
  if (opts.q) params.set("q", opts.q);
  const qs = params.toString();
  return apiFetch<OrgMembersResponse>(`/org/members${qs ? `?${qs}` : ""}`, { method: "GET" });
}

export interface OrgMeResponse {
  poolBalance: number;
  monthlyCap: number | null;
  creditsUsedThisMonth: number;
}

export function fetchOrgMe(): Promise<OrgMeResponse> {
  return apiFetch<OrgMeResponse>("/org/me", { method: "GET" });
}

export interface SetMemberCapResult {
  userId: string;
  monthlyCap: number | null;
}

/** `monthlyCap: null` clears the cap (back to pooled); `0` blocks the member entirely. */
export function setOrgMemberCap(
  userId: string,
  monthlyCap: number | null
): Promise<SetMemberCapResult> {
  return apiFetch<SetMemberCapResult>(`/org/members/${userId}/cap`, {
    method: "PUT",
    body: JSON.stringify({ monthlyCap }),
  });
}

export interface OrgUsageResponse {
  series: OrgSpendPoint[];
}

export function fetchOrgUsage(days = 30): Promise<OrgUsageResponse> {
  return apiFetch<OrgUsageResponse>(`/org/usage?days=${days}`, { method: "GET" });
}
