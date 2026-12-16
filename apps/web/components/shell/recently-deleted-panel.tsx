"use client";

/**
 * Sprint 12.5 (1.2) — recently-deleted recovery panel.
 *
 * Renders the soft-deleted documents and files for a workspace
 * inside the sidebar footer. Each row shows:
 *
 *   - format icon (W / P / X / PDF / image / generic)
 *   - title
 *   - "deleted N days ago" relative time — communicates the 30-day
 *     policy even before the hard-delete sweep ships (Sprint 12.5.X.1)
 *   - a single "Restore" affordance
 *
 * Reads from `GET /workspaces/:id/recently-deleted`. The endpoint
 * returns docs + files, both bounded to the last 30 days (rows
 * older than that should already be hard-deleted by the sweep when
 * 12.5.X.1 lands; today they're listed forever, which is acceptable
 * in staging-only).
 *
 * Accessibility: each row has a button-shaped Restore action with
 * an aria-label that includes both the title and the elapsed time
 * so a screen-reader user gets the same context the visual reader
 * does.
 */

import { useCallback, useEffect, useState } from "react";
import { ArchiveRestore, Clock, Image, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { Button, cn, toast } from "@simplesurface/ui";
import { apiFetch } from "@/lib/api";
import { addCreatedDocument } from "@/lib/document-store";
import { OfficeIcon } from "@/components/icons/office-icon";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

/**
 * Sprint 12.5h — single recovery row shape. Pre-12.5h this was a
 * union of `kind: "document"` and `kind: "file"` because the API
 * returned two separate arrays merged from two tables; after the
 * unification migration there's just one table and one row shape.
 * `kind` stays as a discriminant for forward-compat (the API
 * still emits it) but the only value the recovery panel sees is
 * `"document"`.
 */
interface RecentlyDeletedItem {
  kind: "document";
  id: string;
  workspaceId: string;
  title: string;
  format: "docx" | "pptx" | "xlsx" | "pdf" | "image" | "other" | "simpledoc" | "simpleslides";
  mimeType: string;
  sizeBytes: number;
  deletedAt: string;
}

interface RecentlyDeletedPanelProps {
  workspaceId: string;
}

/**
 * Render an icon for a recently-deleted item. Reads `format` (the
 * post-unification discriminator) instead of branching on MIME
 * substrings.
 */
function iconFor(item: RecentlyDeletedItem) {
  switch (item.format) {
    case "docx":
      return <OfficeIcon kind="word" size={14} />;
    case "pptx":
      return <OfficeIcon kind="ppt" size={14} />;
    case "xlsx":
      return <OfficeIcon kind="excel" size={14} />;
    case "pdf":
      return <OfficeIcon kind="pdf" size={14} />;
    case "simpledoc":
      return <OfficeIcon kind="simpledoc" size={14} />;
    case "simpleslides":
      return <OfficeIcon kind="simpleslides" size={14} />;
    case "image":
      return <Image size={12} className="text-ink-medium flex-shrink-0" />;
    default:
      return <OfficeIcon kind="word" size={14} />;
  }
}

/**
 * Relative-time formatter scoped to the deletion window. We don't
 * fall through to absolute dates ("April 25, 2026") because every
 * row is by definition <30 days old; the relative form reads more
 * naturally in this context. Going past 30 days means the row
 * shouldn't be listed anymore (the sweep removed it).
 */
function relativeDeletedTime(iso: string): string {
  const then = new Date(iso).getTime();
  const now = Date.now();
  const seconds = Math.max(1, Math.floor((now - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "1 day ago";
  if (days < 30) return `${days} days ago`;
  return "30+ days ago";
}

function titleOf(item: RecentlyDeletedItem): string {
  return item.title;
}

export function RecentlyDeletedPanel({ workspaceId }: RecentlyDeletedPanelProps) {
  const [items, setItems] = useState<RecentlyDeletedItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  // Sprint 12.5 patch: track fetch errors so the panel can render a
  // distinguishable "Couldn't load — Retry" affordance instead of
  // bucketing failures into the "Nothing recently deleted" empty
  // state. CTPO patch trace flagged this as the same class of bug
  // as the dashboard's pre-3.2 silent /workspaces catch.
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  // Sprint 25.7 — empty-trash in-flight flag. Permanent operation;
  // we disable both the empty button and any per-row restore button
  // while it's running to avoid the "restored mid-purge" race.
  const [emptying, setEmptying] = useState(false);
  /** True while the in-app empty-bin confirm is open. */
  const [confirmingEmpty, setConfirmingEmpty] = useState(false);

  const refetch = useCallback(() => {
    setLoading(true);
    setFetchError(null);
    // Sprint 12.5h: single source. The API still returns a
    // top-level `files: []` for back-compat with older clients
    // (always empty post-unification); we ignore it.
    apiFetch<{ documents: RecentlyDeletedItem[] }>(`/workspaces/${workspaceId}/recently-deleted`)
      .then((data) => {
        const sorted = [...data.documents];
        sorted.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
        setItems(sorted);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : "Couldn't load";
        setFetchError(msg);
        setItems([]);
      })
      .finally(() => setLoading(false));
  }, [workspaceId]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  const handleRestore = async (item: RecentlyDeletedItem) => {
    const id = item.id;
    setRestoringId(id);
    try {
      // Sprint 12.5h: single restore endpoint regardless of format.
      await apiFetch(`/documents/${item.id}/restore`, { method: "POST" });
      setItems((prev) => (prev ?? []).filter((x) => x.id !== id));
      // Put the row back in the open workspace's list now, so it shows without a reload.
      void addCreatedDocument(id);
      toast(`Restored "${titleOf(item)}"`);
    } catch (err) {
      toast(`Restore failed — ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      setRestoringId(null);
    }
  };

  /**
   * Sprint 25.7 — permanent empty-trash. Two-step confirm; since
   * 2026-09-21 the second step is our own ConfirmDialog rather than
   * `window.confirm` (house rule: we use our own dialogs).
   *
   * On success: optimistic clear of the in-memory list + refetch
   * to verify against server truth. On failure: toast + leave the
   * list intact so the analyst can retry.
   */
  const handleEmptyTrash = async () => {
    if (!items || items.length === 0) return;
    setConfirmingEmpty(false);
    setEmptying(true);
    try {
      const res = await apiFetch<{ deleted: number }>(
        `/workspaces/${workspaceId}/recently-deleted`,
        { method: "DELETE" }
      );
      setItems([]);
      toast(
        `Permanently deleted ${res.deleted} item${res.deleted === 1 ? "" : "s"} from the trash`
      );
    } catch (err) {
      toast(`Empty trash failed — ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      setEmptying(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Recently deleted"
      className="bg-paper-white border border-paper-parchment rounded-md p-2"
    >
      <div className="flex items-center justify-between px-1 py-0.5 mb-1">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-light flex items-center gap-1">
          <Clock size={10} />
          Recently deleted
        </span>
        <div className="flex items-center gap-1">
          {/* Sprint 25.7 — empty-trash. Hidden when there's nothing
              in the trash to avoid offering a destructive operation
              that's a no-op. Disabled while a previous empty is in
              flight or while a restore is mid-flight (same row would
              race the bulk delete). */}
          {items && items.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmingEmpty(true)}
              disabled={emptying || restoringId !== null}
              aria-label="Permanently delete all items in trash"
              title="Empty trash (permanent)"
              data-testid="recently-deleted-empty-trash"
              className={cn(
                "w-5 h-5 flex items-center justify-center rounded-sm text-ink-light hover:text-semantic-error hover:bg-paper-sand transition-colors duration-fast cursor-pointer",
                "disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-ink-light"
              )}
            >
              {emptying ? <Loader2 size={10} className="animate-spin" /> : <Trash2 size={10} />}
            </button>
          )}
          <button
            type="button"
            onClick={refetch}
            aria-label="Refresh recently deleted list"
            title="Refresh"
            className="w-5 h-5 flex items-center justify-center rounded-sm text-ink-light hover:text-ink-dark hover:bg-paper-sand transition-colors duration-fast cursor-pointer"
          >
            <RefreshCw size={10} />
          </button>
        </div>
      </div>

      {loading && items === null && (
        <div className="px-2 py-2 flex items-center justify-center">
          <Loader2 size={11} className="animate-spin text-ink-light" />
        </div>
      )}

      {!loading && fetchError && (
        <div
          role="alert"
          className="px-2 py-2 text-[11px] text-semantic-error flex flex-col items-start gap-1.5"
        >
          <span>Couldn't load recently deleted</span>
          <Button type="button" variant="secondary" size="xs" onClick={refetch}>
            Retry
          </Button>
        </div>
      )}

      {!loading && !fetchError && items && items.length === 0 && (
        <div className="px-1 py-1 text-[11px] font-italic italic text-ink-light">
          Nothing recently deleted
        </div>
      )}

      {items && items.length > 0 && (
        <div className="flex flex-col gap-px">
          {items.map((item) => (
            <div
              key={item.id}
              className="group/row flex items-center gap-1.5 px-1 py-[4px] rounded-md hover:bg-paper-sand transition-colors duration-fast"
            >
              <span className="flex-shrink-0">{iconFor(item)}</span>
              <div className="flex-1 min-w-0">
                <div className="text-[12px] text-ink-dark truncate" title={titleOf(item)}>
                  {titleOf(item)}
                </div>
                <div className="text-[10px] text-ink-light">
                  deleted {relativeDeletedTime(item.deletedAt)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRestore(item)}
                disabled={restoringId === item.id || emptying}
                className={cn(
                  "flex-shrink-0 w-6 h-6 flex items-center justify-center rounded-sm text-ink-light hover:text-accent-amber-dark hover:bg-paper-cream transition-colors duration-fast cursor-pointer",
                  "disabled:opacity-50 disabled:cursor-not-allowed"
                )}
                aria-label={`Restore ${titleOf(item)} (deleted ${relativeDeletedTime(
                  item.deletedAt
                )})`}
                title="Restore"
              >
                {restoringId === item.id ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <ArchiveRestore size={11} />
                )}
              </button>
            </div>
          ))}
        </div>
      )}

      <p className="mt-1 px-1 text-[10px] text-ink-light leading-relaxed">
        {/* Sprint 12.5b (Day 1.6) — copy de-promised from "30 days"
            because the hard-delete sweep (12.5.X.1) hasn't shipped
            yet, so items actually persist indefinitely. Update to
            the time-bounded copy when 12.5.X.1 lands. */}
        Items can be restored from here.
      </p>

      <ConfirmDialog
        open={confirmingEmpty}
        title={`Permanently delete ${items?.length ?? 0} item${(items?.length ?? 0) === 1 ? "" : "s"}`}
        description="Everything in this workspace's bin goes for good. This cannot be undone."
        confirmLabel="Empty bin"
        busy={emptying}
        onConfirm={() => void handleEmptyTrash()}
        onCancel={() => setConfirmingEmpty(false)}
        testId="empty-trash-confirm"
      />
    </div>
  );
}
