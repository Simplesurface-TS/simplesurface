"use client";

/**
 * /admin/tenants/:orgId — organization drill-in (the "company" level of
 * the overall < company < user hierarchy).
 *
 * Consumes GET /admin/tenants/:orgId (apps/api/src/routes/admin/tenants.ts),
 * which returns the org rollup row + its workspaces (with owner) + its
 * distinct members. The endpoint shipped in Sprint 19 PR 2; this page
 * is the drill-in UI that PR explicitly deferred ("the drill-in UI is
 * out of scope for this PR").
 *
 * Member rows link down to /admin/users/:userId — the next level of the
 * drill-down.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";

interface TenantRow {
  id: string;
  clerkOrgId: string;
  name: string;
  plan: string;
  isPersonal: boolean;
  workspaceCount: number;
  memberCount: number;
  lastActiveAt: string | null;
  createdAt: string;
}

interface WorkspaceRow {
  id: string;
  name: string;
  ownerId: string;
  ownerEmail: string;
  ownerName: string | null;
  createdAt: string;
  lastActiveAt: string | null;
}

interface MemberRow {
  userId: string;
  email: string;
  name: string | null;
  role: string;
  firstJoinedAt: string;
}

interface TenantDetailResponse {
  tenant: TenantRow;
  workspaces: WorkspaceRow[];
  members: MemberRow[];
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

export default function AdminTenantDetailPage() {
  const params = useParams<{ orgId: string }>();
  const orgId = params?.orgId;
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [data, setData] = useState<TenantDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn || !orgId) return;
    let cancelled = false;
    setData(null);
    setError(null);
    apiFetch<TenantDetailResponse>(`/admin/tenants/${orgId}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load organization");
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn, orgId]);

  return (
    <div className="p-6">
      <Link href="/admin" className="text-sm text-red-700 hover:underline">
        ← Dashboard
      </Link>

      {error ? (
        <div className="mt-4 rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : !data ? (
        <div className="mt-4 rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading organization…
        </div>
      ) : (
        <div className="mt-3 space-y-6">
          <header>
            <div className="flex items-baseline gap-3">
              <h1 className="text-xl font-semibold text-gray-900">{data.tenant.name}</h1>
              <span className="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
                {data.tenant.plan}
              </span>
              {data.tenant.isPersonal ? (
                <span className="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-500">
                  personal
                </span>
              ) : null}
            </div>
            <p className="mt-1 font-mono text-xs text-gray-500">{data.tenant.clerkOrgId}</p>
            <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm text-gray-600">
              <span>{data.tenant.memberCount} members</span>
              <span>{data.tenant.workspaceCount} workspaces</span>
              <span>Created {formatDate(data.tenant.createdAt)}</span>
              <span>Last active {formatDate(data.tenant.lastActiveAt)}</span>
            </div>
          </header>

          <section className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
            <header className="border-b border-gray-100 px-4 py-3">
              <h2 className="text-sm font-semibold text-gray-900">Members</h2>
            </header>
            {data.members.length === 0 ? (
              <div className="p-6 text-sm text-gray-500">No members.</div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-500">
                  <tr>
                    <th className="px-4 py-2 font-medium">User</th>
                    <th className="px-4 py-2 font-medium">Role</th>
                    <th className="px-4 py-2 font-medium">Joined</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {data.members.map((m) => (
                    <tr key={m.userId} className="hover:bg-gray-50">
                      <td className="px-4 py-2">
                        <Link
                          href={`/admin/users/${m.userId}`}
                          className="font-medium text-red-700 hover:underline"
                        >
                          {m.name || m.email}
                        </Link>
                        <div className="text-xs text-gray-500">{m.email}</div>
                      </td>
                      <td className="px-4 py-2 text-gray-700">{m.role}</td>
                      <td className="px-4 py-2 text-gray-700">{formatDate(m.firstJoinedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
            <header className="border-b border-gray-100 px-4 py-3">
              <h2 className="text-sm font-semibold text-gray-900">Workspaces</h2>
            </header>
            {data.workspaces.length === 0 ? (
              <div className="p-6 text-sm text-gray-500">No workspaces.</div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-500">
                  <tr>
                    <th className="px-4 py-2 font-medium">Workspace</th>
                    <th className="px-4 py-2 font-medium">Owner</th>
                    <th className="px-4 py-2 font-medium">Created</th>
                    <th className="px-4 py-2 font-medium">Last active</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {data.workspaces.map((w) => (
                    <tr key={w.id} className="hover:bg-gray-50">
                      <td className="px-4 py-2 font-medium text-gray-900">{w.name}</td>
                      <td className="px-4 py-2">
                        <Link
                          href={`/admin/users/${w.ownerId}`}
                          className="text-red-700 hover:underline"
                        >
                          {w.ownerName || w.ownerEmail}
                        </Link>
                      </td>
                      <td className="px-4 py-2 text-gray-700">{formatDate(w.createdAt)}</td>
                      <td className="px-4 py-2 text-gray-700">{formatDate(w.lastActiveAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
