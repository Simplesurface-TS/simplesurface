"use client";

/**
 * /admin/landing/content/[id] — edit one content row.
 *
 * Fetches the full row (incl. bodyJson) on mount, hydrates the shared
 * ContentForm + Tiptap editor, and saves via PUT. Publish / Unpublish /
 * Delete sit alongside the form, each followed by a content-cache
 * revalidation so the public routes update. A "View live" link to the
 * public route appears once the row is published.
 *
 * Next 15 — `params` is a Promise. This is a client component, so we
 * unwrap it with React.use(params) (the documented client pattern;
 * `await params` is only for async server components like
 * (app)/studio/expert/[id]/page.tsx). We defer the fetch until Clerk
 * has hydrated so apiFetch carries the session token (mirrors
 * /admin/tenants).
 */

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { ContentForm } from "@/components/marketing/studio/content-form";
import { revalidateMarketingContent } from "@/components/marketing/revalidate-content-action";
import {
  adminGetContent,
  adminUpdateContent,
  adminPublishContent,
  adminUnpublishContent,
  adminDeleteContent,
  type AdminContentRow,
  type ContentInput,
} from "@/lib/marketing-content-admin";
import type { MarketingContentKind } from "@/lib/marketing-content";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

/** Public route for a published row, by kind. */
function publicHref(kind: MarketingContentKind, slug: string): string {
  switch (kind) {
    case "post":
      return `/blog/${slug}`;
    case "doc":
      return `/docs/${slug}`;
    case "legal":
      return `/legal/${slug}`;
    case "page":
      // Standalone pages map to a top-level route by slug (e.g. pricing).
      return `/${slug}`;
  }
}

export default function EditContentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();

  const [row, setRow] = useState<AdminContentRow | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  /** True while the in-app delete confirm is open (house rule: our own
   *  dialogs, never window.confirm). */
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setRow(await adminGetContent(id));
    } catch (err) {
      setLoadError((err as Error).message ?? "Failed to load content");
    }
  }, [id]);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    void load();
  }, [clerkLoaded, isSignedIn, load]);

  const handleSave = async (input: ContentInput) => {
    try {
      const updated = await adminUpdateContent(id, input);
      await revalidateMarketingContent();
      setRow(updated);
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      if (status === 409) {
        throw new Error("That slug is already taken — choose a different one.");
      }
      throw err;
    }
  };

  const handlePublishToggle = useCallback(async () => {
    if (!row) return;
    setBusy(true);
    setActionError(null);
    try {
      const updated =
        row.status === "published"
          ? await adminUnpublishContent(row.id)
          : await adminPublishContent(row.id);
      await revalidateMarketingContent();
      setRow(updated);
    } catch (err) {
      setActionError((err as Error).message ?? "Action failed");
    } finally {
      setBusy(false);
    }
  }, [row]);

  const handleDelete = useCallback(async () => {
    if (!row) return;
    setConfirmingDelete(false);
    setBusy(true);
    setActionError(null);
    try {
      await adminDeleteContent(row.id);
      await revalidateMarketingContent();
      router.push("/admin/landing/content");
    } catch (err) {
      setActionError((err as Error).message ?? "Delete failed");
      setBusy(false);
    }
  }, [row, router]);

  return (
    <div className="mx-auto max-w-3xl p-6">
      <nav className="mb-4 text-sm text-gray-500">
        <Link href="/admin/landing/content" className="hover:text-gray-900 hover:underline">
          ← Content Studio
        </Link>
      </nav>

      {loadError ? (
        <div className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {loadError}
        </div>
      ) : !row ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading content…
        </div>
      ) : (
        <>
          <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold text-gray-900">Edit content</h1>
              <div className="mt-1 flex items-center gap-2 text-sm text-gray-500">
                <span
                  className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${
                    row.status === "published"
                      ? "bg-green-100 text-green-800"
                      : "bg-gray-100 text-gray-700"
                  }`}
                >
                  {row.status}
                </span>
                {row.status === "published" ? (
                  <a
                    href={publicHref(row.kind, row.slug)}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-gray-900 hover:underline"
                  >
                    View live ↗
                  </a>
                ) : null}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePublishToggle}
                disabled={busy}
                className="rounded border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50"
              >
                {row.status === "published" ? "Unpublish" : "Publish"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmingDelete(true)}
                disabled={busy}
                className="rounded border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                Delete
              </button>
            </div>
          </header>

          {actionError ? (
            <div className="mb-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {actionError}
            </div>
          ) : null}

          {/* key on id so navigating between rows remounts the form +
              editor with fresh hydrated state. */}
          <ContentForm key={row.id} initial={row} submitLabel="Save" onSubmit={handleSave} />
        </>
      )}

      <ConfirmDialog
        open={confirmingDelete}
        title={`Delete “${row?.title ?? ""}”`}
        description="This cannot be undone."
        confirmLabel="Delete"
        busy={busy}
        onConfirm={() => void handleDelete()}
        onCancel={() => setConfirmingDelete(false)}
        testId="admin-content-delete-confirm"
      />
    </div>
  );
}
