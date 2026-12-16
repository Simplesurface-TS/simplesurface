"use client";

/**
 * /admin/users — Sprint 19 PR 2 (real data) + PR 3 (impersonate button).
 *
 * Live GET /admin/users with the same Clerk-load gate as the
 * tenants page. Each row carries an "Impersonate" button that opens
 * a read-only session and reloads — the redirect-to-dashboard
 * surfaces the impersonation banner in the analyst shell.
 *
 * The drill-in (GET /admin/users/:userId) returns BYOK + demo +
 * recent runs; surfacing it as a clickable row → side-panel is a
 * Sprint 20 polish item.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { signupAttributionLabel, type SignupAttribution } from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";
import { startImpersonation } from "./impersonate";
import { UserHealthPanel } from "./user-health-panel";
import { CohortCsvDownload } from "./cohort-csv-download";

interface AdminUserRow {
  id: string;
  email: string;
  name: string;
  role: string;
  isAdmin: boolean;
  createdAt: string;
  /** Where the sign-up came from (campaign tags, referring host, landing path); null when nothing was sent. */
  signupAttribution: SignupAttribution | null;
  workspaceCount: number;
  primaryOrgId: string | null;
  primaryOrgName: string | null;
  lastActiveAt: string | null;
}

interface UsersResponse {
  users: AdminUserRow[];
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

export default function AdminUsersPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [data, setData] = useState<UsersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [impersonatingId, setImpersonatingId] = useState<string | null>(null);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    let cancelled = false;
    apiFetch<UsersResponse>("/admin/users")
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load users");
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn]);

  // "See as this user" (shared with the person page): on success the page navigates to /dashboard.
  async function onImpersonate(userId: string) {
    if (impersonatingId) return;
    setImpersonatingId(userId);
    setError(null);
    setError(await startImpersonation(userId));
    setImpersonatingId(null);
  }

  return (
    <div className="p-6">
      <div className="mb-4 flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-semibold">Users</h1>
          <p className="mt-1 text-sm text-gray-500">
            Cross-tenant user directory. Primary tenant is the org with the most workspace
            memberships.
          </p>
        </div>
        <CohortCsvDownload />
      </div>

      <UserHealthPanel />

      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : !data ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading users…
        </div>
      ) : data.users.length === 0 ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          No users found.
        </div>
      ) : (
        <div className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
              <tr>
                <th className="px-4 py-3 font-medium">User</th>
                <th className="px-4 py-3 font-medium">Primary tenant</th>
                <th className="px-4 py-3 font-medium">Role</th>
                <th className="px-4 py-3 font-medium text-right">Workspaces</th>
                <th className="px-4 py-3 font-medium">Came from</th>
                <th className="px-4 py-3 font-medium">Last active</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.users.map((user) => (
                <tr key={user.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <div className="font-medium text-gray-900">
                      <Link
                        href={`/admin/users/${user.id}`}
                        className="text-red-700 hover:underline"
                      >
                        {user.name || user.email}
                      </Link>
                      {user.isAdmin ? (
                        <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700">
                          admin
                        </span>
                      ) : null}
                    </div>
                    <div className="text-xs text-gray-500">{user.email}</div>
                  </td>
                  <td className="px-4 py-3 text-gray-700">
                    {user.primaryOrgId ? (
                      <Link
                        href={`/admin/tenants/${user.primaryOrgId}`}
                        className="text-red-700 hover:underline"
                      >
                        {user.primaryOrgName ?? "—"}
                      </Link>
                    ) : (
                      (user.primaryOrgName ?? "—")
                    )}
                  </td>
                  <td className="px-4 py-3 text-gray-700">{user.role}</td>
                  <td className="px-4 py-3 text-right text-gray-700">{user.workspaceCount}</td>
                  <td
                    className="px-4 py-3 text-gray-700"
                    title={user.signupAttribution?.landingPath ?? undefined}
                  >
                    {signupAttributionLabel(user.signupAttribution) || "—"}
                  </td>
                  <td className="px-4 py-3 text-gray-700">{formatDate(user.lastActiveAt)}</td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      disabled={impersonatingId !== null}
                      onClick={() => void onImpersonate(user.id)}
                      className="rounded bg-amber-600 px-2 py-1 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                      title="Open a 15-minute read-only impersonation session as this user."
                    >
                      {impersonatingId === user.id ? "Starting…" : "Impersonate"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
