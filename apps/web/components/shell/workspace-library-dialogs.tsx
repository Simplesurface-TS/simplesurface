"use client";

/**
 * Home v3 — the workspace switcher's "From a template" and "Archived"
 * dialogs (they replace the old dashboard's Templates and Archived tabs),
 * and the account menu's Bin. Each list loads when its dialog opens.
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArchiveRestore, FolderOpen, Loader2 } from "lucide-react";
import type {
  Workspace,
  WorkspaceTemplateListResponse,
  WorkspaceTemplateSummary,
} from "@simplesurface/shared";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  toast,
} from "@simplesurface/ui";
import { apiFetch } from "@/lib/api";
import { useCommandsStore } from "@/lib/commands-store";
import { ACCOUNT_COPY, COMMON_COPY, SWITCHER_COPY } from "@/lib/home/home-copy";
import { recentWorkspaces } from "@/lib/home/home-chips";
import { distinctWorkspaceLabels } from "@/lib/home/workspace-labels";
import { startFromTemplate, unarchiveWorkspace, workspaceHref } from "@/lib/workspace-actions";
import { CloseButton } from "@/components/ui/close-button";
import { returnFocusOnClose } from "@/lib/return-focus";
import { RecentlyDeletedPanel } from "./recently-deleted-panel";

type LoadState<T> = { status: "loading" } | { status: "error" } | { status: "ok"; items: T[] };

function useListWhenOpen<T>(open: boolean, load: () => Promise<T[]>) {
  const [state, setState] = useState<LoadState<T>>({ status: "loading" });
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setState({ status: "loading" });
    load()
      .then((items) => !cancelled && setState({ status: "ok", items }))
      .catch(() => !cancelled && setState({ status: "error" }));
    return () => {
      cancelled = true;
    };
    // `load` is a module-level fetcher; reloading on each open is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return [state, setState] as const;
}

const rowCls =
  "flex w-full items-center gap-3 rounded-[6px] px-3 py-2.5 text-left text-[13.5px] text-ink-black transition-colors hover:bg-paper-sand/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40 disabled:cursor-not-allowed disabled:opacity-60";

function ListStatus({ state, empty }: { state: LoadState<unknown>; empty: string }) {
  if (state.status === "loading")
    return (
      <div className="flex justify-center py-6 text-ink-light">
        <Loader2 size={16} className="animate-spin" aria-label={COMMON_COPY.loading} />
      </div>
    );
  if (state.status === "error")
    return <p className="py-4 text-[13px] text-semantic-error">{SWITCHER_COPY.loadFailed}</p>;
  if (state.items.length === 0) return <p className="py-4 text-[13px] text-ink-light">{empty}</p>;
  return null;
}

const fetchTemplates = () =>
  apiFetch<WorkspaceTemplateListResponse>("/workspace-templates").then((r) => r.templates);
const fetchArchived = () => apiFetch<Workspace[]>("/workspaces?status=archived");

export function TemplatesDialog({
  open,
  onOpenChange,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The switcher button that opened it, focused again on close (walk H5). */
  returnFocusTo?: () => HTMLElement | null | undefined;
}) {
  const router = useRouter();
  const [state] = useListWhenOpen<WorkspaceTemplateSummary>(open, fetchTemplates);
  const [busy, setBusy] = useState<string | null>(null);

  const pick = async (id: string) => {
    if (busy) return;
    setBusy(id);
    try {
      const href = await startFromTemplate(id);
      onOpenChange(false);
      router.push(href);
    } catch (err) {
      toast(err instanceof Error ? err.message : COMMON_COPY.failed);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-md p-5 focus:outline-none"
        data-testid="templates-dialog"
        onCloseAutoFocus={returnFocusOnClose(returnFocusTo)}
      >
        <DialogHeader className="mb-3">
          {/* Walk P2 — a visible way out, besides Esc and a click outside. */}
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="text-[17px]">{SWITCHER_COPY.templatesTitle}</DialogTitle>
            <DialogClose asChild>
              <CloseButton />
            </DialogClose>
          </div>
          <DialogDescription className="sr-only">{SWITCHER_COPY.fromTemplate}</DialogDescription>
        </DialogHeader>
        <ListStatus state={state} empty={SWITCHER_COPY.templatesEmpty} />
        {state.status === "ok" && state.items.length > 0 ? (
          <ul className="flex max-h-[50vh] flex-col gap-0.5 overflow-y-auto">
            {state.items.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  className={rowCls}
                  disabled={busy !== null}
                  onClick={() => void pick(t.id)}
                >
                  <FolderOpen size={15} className="shrink-0 text-ink-light" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{t.name}</span>
                  {busy === t.id ? (
                    <Loader2 size={14} className="animate-spin text-ink-light" aria-hidden />
                  ) : (
                    <span className="shrink-0 text-[12px] text-ink-light">{t.category ?? ""}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function ArchivedDialog({
  open,
  onOpenChange,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The switcher button that opened it, focused again on close (walk H5). */
  returnFocusTo?: () => HTMLElement | null | undefined;
}) {
  const router = useRouter();
  const [state, setState] = useListWhenOpen<Workspace>(open, fetchArchived);
  const [busy, setBusy] = useState<string | null>(null);

  const restore = async (id: string) => {
    if (busy) return;
    setBusy(id);
    try {
      await unarchiveWorkspace(id);
      setState((s) =>
        s.status === "ok" ? { status: "ok", items: s.items.filter((w) => w.id !== id) } : s
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : COMMON_COPY.failed);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-md p-5 focus:outline-none"
        data-testid="archived-dialog"
        onCloseAutoFocus={returnFocusOnClose(returnFocusTo)}
      >
        <DialogHeader className="mb-3">
          {/* Walk P2 — a visible way out, besides Esc and a click outside. */}
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="text-[17px]">{SWITCHER_COPY.archivedTitle}</DialogTitle>
            <DialogClose asChild>
              <CloseButton />
            </DialogClose>
          </div>
          <DialogDescription className="sr-only">{SWITCHER_COPY.archived}</DialogDescription>
        </DialogHeader>
        <ListStatus state={state} empty={SWITCHER_COPY.archivedEmpty} />
        {state.status === "ok" && state.items.length > 0 ? (
          <ul className="flex max-h-[50vh] flex-col gap-0.5 overflow-y-auto">
            {state.items.map((w) => (
              <li key={w.id} className="flex items-center gap-1">
                <button
                  type="button"
                  className={rowCls}
                  onClick={() => {
                    onOpenChange(false);
                    router.push(workspaceHref(w.id));
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{w.name || COMMON_COPY.untitled}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void restore(w.id)}
                  disabled={busy !== null}
                  aria-label={SWITCHER_COPY.unarchiveLabel(w.name || COMMON_COPY.untitled)}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[12px] font-medium text-ink-medium transition-colors hover:bg-paper-sand/70 hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40 disabled:opacity-60"
                >
                  {busy === w.id ? (
                    <Loader2 size={12} className="animate-spin" aria-hidden />
                  ) : (
                    <ArchiveRestore size={12} aria-hidden />
                  )}
                  {SWITCHER_COPY.unarchive}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The bin is per workspace (GET /workspaces/:id/recently-deleted), so the
 * account menu's Bin opens on the current workspace, or the most recent one
 * on Home, with a picker to look in another.
 */
export function BinDialog({
  open,
  onOpenChange,
  initialWorkspaceId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialWorkspaceId: string | null;
}) {
  const workspaces = useCommandsStore((s) => s.workspaces);
  const ordered = recentWorkspaces(workspaces, workspaces.length);
  const labels = distinctWorkspaceLabels(ordered);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    if (open) setPicked(null);
  }, [open]);
  const initial = ordered.some((w) => w.id === initialWorkspaceId) ? initialWorkspaceId : null;
  const workspaceId = picked ?? initial ?? ordered[0]?.id ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md p-5 focus:outline-none" data-testid="bin-dialog">
        <DialogHeader className="mb-3">
          {/* Walk P2 — a visible way out, besides Esc and a click outside. */}
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="text-[17px]">{ACCOUNT_COPY.binTitle}</DialogTitle>
            <DialogClose asChild>
              <CloseButton />
            </DialogClose>
          </div>
          <DialogDescription className="text-[13px]">
            {ACCOUNT_COPY.binDescription}
          </DialogDescription>
        </DialogHeader>
        {ordered.length === 0 || !workspaceId ? (
          <p className="py-4 text-[13px] text-ink-light">{ACCOUNT_COPY.binNoWorkspaces}</p>
        ) : (
          <>
            <label className="mb-2 flex items-center gap-2 text-[12px] text-ink-medium">
              {ACCOUNT_COPY.binWorkspace}
              <select
                value={workspaceId}
                onChange={(e) => setPicked(e.target.value)}
                className="h-8 min-w-0 flex-1 rounded-[6px] border border-paper-parchment bg-paper-white px-2 text-[13px] text-ink-dark focus:border-accent-amber focus:outline-none"
              >
                {ordered.map((w) => (
                  <option key={w.id} value={w.id}>
                    {labels.get(w.id)}
                  </option>
                ))}
              </select>
            </label>
            <div className="max-h-[50vh] overflow-y-auto rounded-[6px] border border-paper-parchment">
              <RecentlyDeletedPanel key={workspaceId} workspaceId={workspaceId} />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
