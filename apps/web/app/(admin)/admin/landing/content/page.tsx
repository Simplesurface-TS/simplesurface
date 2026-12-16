"use client";

/**
 * /admin/landing/content — Content Studio LIST.
 *
 * The hub for the unified marketing content engine: blog posts, docs,
 * legal pages and standalone pages (e.g. pricing). Lists every authored
 * row (draft + published) with inline publish / unpublish / delete and
 * an Edit link through to the per-row editor.
 *
 * The (admin) layout already gates this whole surface on platform-admin
 * status, so there is no auth gate here. We still defer the first fetch
 * until Clerk has hydrated (`useAuth().isLoaded`) — both the layout's
 * gate effect and this page's effect fire in the same tick on a hard
 * refresh, and apiFetch needs the session token to be present (mirrors
 * /admin/tenants).
 *
 * Every mutation calls the matching admin helper, then awaits
 * `revalidateMarketingContent()` so the public routes pick up the
 * change, then re-loads the list so the row reflects new state.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import {
  adminListContent,
  adminPublishContent,
  adminUnpublishContent,
  adminDeleteContent,
  type AdminContentListRow,
  type ContentStatus,
} from "@/lib/marketing-content-admin";
import { revalidateMarketingContent } from "@/components/marketing/revalidate-content-action";
import { MARKETING_CONTENT_KINDS, type MarketingContentKind } from "@/lib/marketing-content";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

type KindFilter = MarketingContentKind | "all";
type StatusFilter = ContentStatus | "all";

const KIND_LABEL: Record<MarketingContentKind, string> = {
  post: "Blog post",
  doc: "Doc",
  legal: "Legal",
  page: "Page",
};

function shortDate(value: string): string {
  try {
    return new Date(value).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return value;
  }
}

export default function ContentStudioListPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [rows, setRows] = useState<AdminContentListRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  // Per-row in-flight flag so the action buttons disable while a
  // publish/delete round-trip is pending.
  const [busyId, setBusyId] = useState<string | null>(null);
  /** Row awaiting an in-app delete confirm (null = no dialog open). */
  const [pendingDelete, setPendingDelete] = useState<AdminContentListRow | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await adminListContent();
      setRows(data);
    } catch (err) {
      setError((err as Error).message ?? "Failed to load content");
    }
  }, []);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    void load();
  }, [clerkLoaded, isSignedIn, load]);

  const filtered = useMemo(() => {
    if (!rows) return [];
    return rows.filter(
      (r) =>
        (kindFilter === "all" || r.kind === kindFilter) &&
        (statusFilter === "all" || r.status === statusFilter)
    );
  }, [rows, kindFilter, statusFilter]);

  const handlePublishToggle = useCallback(
    async (row: AdminContentListRow) => {
      setBusyId(row.id);
      setError(null);
      try {
        if (row.status === "published") {
          await adminUnpublishContent(row.id);
        } else {
          await adminPublishContent(row.id);
        }
        await revalidateMarketingContent();
        await load();
      } catch (err) {
        setError((err as Error).message ?? "Action failed");
      } finally {
        setBusyId(null);
      }
    },
    [load]
  );

  // Delete asks first — in our own dialog, never window.confirm
  // (house rule, 2026-09-20). `pendingDelete` holds the row awaiting
  // confirmation; null means no dialog.
  const handleDelete = useCallback(
    async (row: AdminContentListRow) => {
      setPendingDelete(null);
      setBusyId(row.id);
      setError(null);
      try {
        await adminDeleteContent(row.id);
        await revalidateMarketingContent();
        await load();
      } catch (err) {
        setError((err as Error).message ?? "Delete failed");
      } finally {
        setBusyId(null);
      }
    },
    [load]
  );

  return (
    <div className="p-6 space-y-5">
      <header className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Content Studio</h1>
          <p className="mt-1 text-sm text-gray-500">
            Author and publish blog posts, docs, legal pages and standalone pages.
          </p>
        </div>
        <Link
          href="/admin/landing/content/new"
          className="inline-flex items-center gap-1.5 rounded bg-gray-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-gray-700"
        >
          + New content
        </Link>
      </header>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-sm text-gray-600">
          <span>Kind</span>
          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as KindFilter)}
            className="rounded border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900"
          >
            <option value="all">All</option>
            {MARKETING_CONTENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-sm text-gray-600">
          <span>Status</span>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="rounded border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900"
          >
            <option value="all">All</option>
            <option value="draft">Draft</option>
            <option value="published">Published</option>
          </select>
        </label>
      </div>

      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      {rows === null ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading content…
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          {rows.length === 0
            ? "No content yet. Create your first post, doc, legal page or standalone page."
            : "No content matches the current filters."}
        </div>
      ) : (
        <div className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
              <tr>
                <th className="px-4 py-3 font-medium">Title</th>
                <th className="px-4 py-3 font-medium">Kind</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Last edited</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filtered.map((row) => {
                const busy = busyId === row.id;
                return (
                  <tr key={row.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3">
                      <div className="font-medium text-gray-900">{row.title}</div>
                      <div className="text-xs text-gray-500">/{row.slug}</div>
                    </td>
                    <td className="px-4 py-3 text-gray-700">{KIND_LABEL[row.kind]}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${
                          row.status === "published"
                            ? "bg-green-100 text-green-800"
                            : "bg-gray-100 text-gray-700"
                        }`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-gray-700">
                      <div>{shortDate(row.updatedAt)}</div>
                      <div className="text-xs text-gray-500">
                        by {row.updatedByName || row.updatedByEmail}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-2">
                        <Link
                          href={`/admin/landing/content/${row.id}`}
                          className="rounded border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100"
                        >
                          Edit
                        </Link>
                        <button
                          type="button"
                          onClick={() => handlePublishToggle(row)}
                          disabled={busy}
                          className="rounded border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50"
                        >
                          {row.status === "published" ? "Unpublish" : "Publish"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDelete(row)}
                          disabled={busy}
                          className="rounded border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Delete “${pendingDelete?.title ?? ""}”`}
        description="This cannot be undone."
        confirmLabel="Delete"
        onConfirm={() => {
          if (pendingDelete) void handleDelete(pendingDelete);
        }}
        onCancel={() => setPendingDelete(null)}
        testId="admin-content-delete-confirm"
      />
    </div>
  );
}
