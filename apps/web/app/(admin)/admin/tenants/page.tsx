"use client";

/**
 * /admin/tenants — Sprint 19 PR 2 (real data).
 *
 * Replaces the PR 1 hand-coded mock with a live GET /admin/tenants
 * fetch. The (admin) layout has already gated the page on admin
 * status, so by the time this page mounts we know the caller is a
 * Platform Owner and apiFetch will succeed (Clerk-hydration race
 * handled by the layout's `useAuth().isLoaded` gate — see the
 * hotfix from PR #274).
 *
 * Each row is clickable through to GET /admin/tenants/:orgId in a
 * subsequent slice (PR 2 surfaces the list + the drill-in endpoint;
 * the drill-in UI is out of scope for this PR).
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";

interface AdminTenantRow {
  id: string;
  clerkOrgId: string;
  name: string;
  plan: string;
  isPersonal: boolean;
  memberCount: number;
  workspaceCount: number;
  lastActiveAt: string | null;
  createdAt: string;
}

interface TenantsResponse {
  tenants: AdminTenantRow[];
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

export default function AdminTenantsPage() {
  // The layout already gated the route on admin status, but the
  // `useAuth().isLoaded` gate is still needed here so apiFetch
  // doesn't race Clerk's hydration on a hard-refresh of /admin/tenants
  // (the layout's effect and this effect both fire in the same tick).
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [data, setData] = useState<TenantsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    let cancelled = false;
    apiFetch<TenantsResponse>("/admin/tenants")
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load tenants");
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn]);

  return (
    <div className="p-6">
      <div className="mb-4 flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-semibold">Tenants</h1>
          <p className="mt-1 text-sm text-gray-500">
            Every organisation provisioned in this Simplesurface instance.
          </p>
        </div>
      </div>

      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : !data ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading tenants…
        </div>
      ) : data.tenants.length === 0 ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          No tenants found.
        </div>
      ) : (
        <div className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
              <tr>
                <th className="px-4 py-3 font-medium">Tenant</th>
                <th className="px-4 py-3 font-medium">Plan</th>
                <th className="px-4 py-3 font-medium text-right">Members</th>
                <th className="px-4 py-3 font-medium text-right">Workspaces</th>
                <th className="px-4 py-3 font-medium">Created</th>
                <th className="px-4 py-3 font-medium">Last active</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.tenants.map((tenant) => (
                <tr key={tenant.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <Link
                      href={`/admin/tenants/${tenant.id}`}
                      className="font-medium text-red-700 hover:underline"
                    >
                      {tenant.name}
                    </Link>
                    <div className="text-xs text-gray-500">{tenant.clerkOrgId}</div>
                  </td>
                  <td className="px-4 py-3 text-gray-700">
                    {tenant.plan}
                    {tenant.isPersonal ? (
                      <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">
                        personal
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-right text-gray-700">{tenant.memberCount}</td>
                  <td className="px-4 py-3 text-right text-gray-700">{tenant.workspaceCount}</td>
                  <td className="px-4 py-3 text-gray-700">{formatDate(tenant.createdAt)}</td>
                  <td className="px-4 py-3 text-gray-700">{formatDate(tenant.lastActiveAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
