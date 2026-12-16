"use client";

/**
 * /admin/audit-log
 *
 * Reads the backend's paginated GET /admin/audit-log (page size 50,
 * "Load more" appends). Opens on "Changes only" (page views hidden);
 * filters: person and date-from, both applied on the server so
 * paging stays correct.
 */

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";

interface AuditEntry {
  id: string;
  createdAt: string;
  actorUserId: string;
  actorRole: string;
  actorEmail: string | null;
  actorName: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  requestId: string | null;
  ip: string | null;
  metadata: Record<string, unknown>;
}

interface AuditResponse {
  entries: AuditEntry[];
  limit: number;
  offset: number;
  hasMore: boolean;
  actors?: Array<{ id: string; email: string | null; name: string | null }>;
}

interface Filters {
  changesOnly: boolean;
  actorUserId: string;
  /** yyyy-mm-dd from a date input; empty means no limit. */
  from: string;
}

const PAGE_SIZE = 50;

function formatTimestamp(value: string): string {
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

export default function AdminAuditLogPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [filters, setFilters] = useState<Filters>({ changesOnly: true, actorUserId: "", from: "" });
  const [actors, setActors] = useState<NonNullable<AuditResponse["actors"]>>([]);

  const fetchPage = useCallback(async (f: Filters, nextOffset: number, append: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(nextOffset) });
      if (f.changesOnly) qs.set("changesOnly", "true");
      if (f.actorUserId) qs.set("actorUserId", f.actorUserId);
      if (f.from) qs.set("sinceIso", new Date(`${f.from}T00:00:00`).toISOString());
      const res = await apiFetch<AuditResponse>(`/admin/audit-log?${qs.toString()}`);
      if (!append && res.actors && res.actors.length > 0) setActors(res.actors);
      setEntries((prev) => (append ? [...prev, ...res.entries] : res.entries));
      setOffset(nextOffset + res.entries.length);
      setHasMore(res.hasMore);
    } catch (err) {
      setError((err as Error).message ?? "Failed to load audit log");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    void fetchPage(filters, 0, false);
  }, [clerkLoaded, isSignedIn, fetchPage, filters]);

  return (
    <div className="p-6">
      <div className="mb-4 flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-semibold">Audit Log</h1>
          <p className="mt-1 text-sm text-gray-500">
            Changes made by platform admins. Cloud Logging is the immutable source of truth; this
            view is the queryable index.
          </p>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-4 text-sm text-gray-700">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={filters.changesOnly}
            onChange={(e) => setFilters((f) => ({ ...f, changesOnly: e.target.checked }))}
          />
          Changes only
        </label>
        <label className="flex items-center gap-2">
          Person
          <select
            value={filters.actorUserId}
            onChange={(e) => setFilters((f) => ({ ...f, actorUserId: e.target.value }))}
            className="rounded border border-gray-300 bg-white px-2 py-1"
          >
            <option value="">Everyone</option>
            {actors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.email ?? a.name ?? a.id}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          From
          <input
            type="date"
            value={filters.from}
            onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))}
            className="rounded border border-gray-300 bg-white px-2 py-1"
          />
        </label>
      </div>

      {error ? (
        <div className="mb-4 rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      <div className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
            <tr>
              <th className="px-4 py-3 font-medium">When</th>
              <th className="px-4 py-3 font-medium">Actor</th>
              <th className="px-4 py-3 font-medium">Action</th>
              <th className="px-4 py-3 font-medium">Target</th>
              <th className="px-4 py-3 font-medium">Metadata</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {entries.length === 0 && !loading ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-sm text-gray-500">
                  Nothing matches.
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr key={entry.id} className="hover:bg-gray-50 align-top">
                  <td className="px-4 py-3 font-mono text-xs text-gray-700">
                    {formatTimestamp(entry.createdAt)}
                  </td>
                  <td className="px-4 py-3 text-gray-700">
                    <div className="text-xs">{entry.actorEmail ?? entry.actorUserId}</div>
                    {entry.actorName ? (
                      <div className="text-xs text-gray-500">{entry.actorName}</div>
                    ) : null}
                  </td>
                  <td className="px-4 py-3">
                    <code className="rounded bg-gray-100 px-2 py-0.5 text-xs">{entry.action}</code>
                  </td>
                  <td className="px-4 py-3 text-xs text-gray-700">
                    {entry.targetType ? (
                      <>
                        <span className="text-gray-500">{entry.targetType}:</span>{" "}
                        <span className="font-mono">{entry.targetId}</span>
                      </>
                    ) : (
                      <span className="text-gray-400">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-gray-500">
                    {Object.keys(entry.metadata ?? {}).length === 0
                      ? "—"
                      : JSON.stringify(entry.metadata)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex items-center justify-between">
        <div className="text-xs text-gray-500">
          {loading
            ? "Loading…"
            : entries.length > 0
              ? `Showing ${entries.length} entr${entries.length === 1 ? "y" : "ies"}`
              : ""}
        </div>
        {hasMore ? (
          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchPage(filters, offset, true)}
            className="rounded bg-white px-3 py-2 text-sm text-gray-700 shadow-sm ring-1 ring-gray-300 hover:bg-gray-50 disabled:opacity-50"
          >
            Load more
          </button>
        ) : null}
      </div>
    </div>
  );
}
