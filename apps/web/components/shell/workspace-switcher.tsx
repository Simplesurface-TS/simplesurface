"use client";

/**
 * Home v3 — the top-bar workspace switcher: "simplesurface / Home ▾" (on a
 * workspace page, its name). Home · Find a workspace · Recent · New
 * workspace · From a template · All workspaces · Archived. It replaces the
 * old dashboard's Templates and Archived tabs.
 *
 * Round 2 — the sidebar lists only the open workspace's documents now, so the
 * workspace actions moved here: Rename, Archive and Delete under the open
 * workspace's name, and everything else (folders included) in All workspaces.
 *
 * Top bar B: the name is the bar's title (14px, room to read it), and New workspace says so in this slot straight
 * away ("Creating workspace…") until the new workspace is open; the menu has closed by then.
 *
 * Status marks: a pulse on a recent workspace while Moe is working there
 * (lib/home/run-status.ts), looked up when the menu opens. Nothing else is
 * marked: no data says whether a finished answer has been opened.
 */

import { WorkspaceRowMarks } from "@/components/collab/markers";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  Archive,
  ChevronsUpDown,
  FolderOpen,
  Home,
  LayoutList,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
} from "@simplesurface/ui";
import { useCommandsStore } from "@/lib/commands-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { COMMON_COPY, SWITCHER_COPY, WORKSPACE_ACTION_COPY } from "@/lib/home/home-copy";
import { recentWorkspaces } from "@/lib/home/home-chips";
import { isRunLive } from "@/lib/home/run-status";
import {
  archiveWorkspaceWithUndo,
  deleteWorkspace,
  renameWorkspace,
  startBlankWorkspace,
  workspaceHref,
} from "@/lib/workspace-actions";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ArchivedDialog, TemplatesDialog } from "./workspace-library-dialogs";
import { AllWorkspacesDialog } from "./all-workspaces-dialog";
import { NameDialog } from "./name-dialog";
import { WorkingMark } from "./working-mark";
import {
  DefaultLookDialog,
  DefaultLookMenuItem,
  useWorkspaceDefaultLook,
} from "./workspace-default-look";

export const SWITCHER_RECENT_LIMIT = 6;

const itemCls = "gap-2.5 py-1.5 text-[13.5px]";

export function switcherLabel(pathname: string | null, workspaceName: string | null): string {
  if (pathname?.startsWith("/workspace/") && workspaceName) return workspaceName;
  if (pathname === "/dashboard" || pathname?.startsWith("/dashboard/"))
    return SWITCHER_COPY.homeLabel;
  return SWITCHER_COPY.otherLabel;
}

export function WorkspaceSwitcher({ onFind }: { onFind: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const activeWorkspace = useWorkspaceStore((s) => s.activeWorkspace);
  const workspaces = useCommandsStore((s) => s.workspaces);
  const workspacesStatus = useCommandsStore((s) => s.workspacesStatus);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<
    "templates" | "archived" | "all" | "rename" | "delete" | "look" | null
  >(null);
  const [busy, setBusy] = useState(false);
  // New workspace: "" while the POST runs, then the new workspace's address until it is the open one.
  const [creatingFor, setCreatingFor] = useState<string | null>(null);
  // The switcher button: Rename / Delete opened from its menu give focus back to it on close (review N-5).
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Opening a dialog from the menu: keep focus from snapping back to the trigger.
  const dialogPendingRef = useRef(false);

  const inWorkspace = Boolean(pathname?.startsWith("/workspace/"));
  const currentId = inWorkspace ? (activeWorkspace?.id ?? null) : null;
  const label = switcherLabel(pathname, activeWorkspace?.name || null);
  const recent = recentWorkspaces(workspaces, SWITCHER_RECENT_LIMIT);
  // Looks (S5): the open workspace's default look for new decks, read when the menu opens (hidden until the API has it).
  const [defaultLook, setDefaultLook] = useWorkspaceDefaultLook(currentId, open);
  // The live mark reads each row's latest Moe run from the one GET /workspaces list, refreshed once
  // when the menu opens (not a request per workspace).
  const now = Date.now();

  useEffect(() => {
    if (open) void useCommandsStore.getState().invalidateWorkspaces();
  }, [open]);

  // The new workspace is open (its page has loaded it): the slot shows its name again.
  useEffect(() => {
    if (creatingFor && pathname === creatingFor && activeWorkspace?.id) {
      if (creatingFor === workspaceHref(activeWorkspace.id)) setCreatingFor(null);
    }
  }, [creatingFor, pathname, activeWorkspace?.id]);
  const creating = creatingFor !== null;

  const openDialog = (which: NonNullable<typeof dialog>) => {
    dialogPendingRef.current = true;
    setDialog(which);
  };

  const currentName = activeWorkspace?.name || COMMON_COPY.untitled;

  const archiveCurrent = async () => {
    if (!currentId || busy) return;
    setBusy(true);
    try {
      // Review S-6 (CEO's call) — like Delete, archiving the open workspace leaves it: Home, with Undo.
      await archiveWorkspaceWithUndo(currentId, currentName);
      router.push("/dashboard");
    } catch {
      toast(WORKSPACE_ACTION_COPY.failed("archive the workspace"));
    } finally {
      setBusy(false);
    }
  };

  const deleteCurrent = async () => {
    if (!currentId || busy) return;
    setBusy(true);
    try {
      await deleteWorkspace(currentId);
      setDialog(null);
      router.push("/dashboard");
    } catch {
      toast(WORKSPACE_ACTION_COPY.failed("delete the workspace"));
    } finally {
      setBusy(false);
    }
  };

  const newWorkspace = async () => {
    if (busy) return;
    setBusy(true);
    setCreatingFor("");
    try {
      const href = await startBlankWorkspace();
      setCreatingFor(href);
      router.push(href);
    } catch (err) {
      setCreatingFor(null);
      toast(err instanceof Error ? err.message : COMMON_COPY.failed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* Under 640px the "/" goes, so the name button keeps its place beside the mark (app-header.tsx PHONE). */}
      <span aria-hidden className="mx-0.5 shrink-0 text-[16px] text-paper-parchment max-sm:hidden">
        /
      </span>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            // The full name on hover: the label truncates with an ellipsis.
            title={creating ? SWITCHER_COPY.creating : label}
            aria-label={`${SWITCHER_COPY.trigger}: ${creating ? SWITCHER_COPY.creating : label}`}
            aria-busy={creating || undefined}
            data-testid="workspace-switcher"
            className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md px-2 max-sm:gap-0.5 max-sm:px-1 text-[14px] font-medium text-ink-black transition-colors duration-fast hover:bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 data-[state=open]:bg-paper-sand"
          >
            {creating ? (
              <>
                <span
                  aria-hidden
                  data-testid="switcher-creating"
                  className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-paper-parchment border-t-ink-dark motion-reduce:animate-none motion-reduce:border-t-ink-medium"
                />
                <span className="min-w-0 truncate text-ink-medium">{SWITCHER_COPY.creating}</span>
              </>
            ) : (
              <>
                <span className="min-w-0 truncate">{label}</span>
                <ChevronsUpDown size={12} className="shrink-0 text-ink-light" aria-hidden />
              </>
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          // Walk P5 — an 8px gutter from the screen edge on a phone.
          collisionPadding={8}
          className="w-[280px] max-w-[calc(100vw-16px)]"
          onCloseAutoFocus={(e) => {
            if (dialogPendingRef.current) {
              e.preventDefault();
              dialogPendingRef.current = false;
            }
          }}
        >
          {currentId ? (
            <>
              <DropdownMenuLabel
                className="truncate pb-1 pt-2 text-[11px]"
                title={currentName}
                data-testid="switcher-current-name"
              >
                {currentName}
              </DropdownMenuLabel>
              <DropdownMenuItem className={itemCls} onSelect={() => openDialog("rename")}>
                <Pencil size={14} className="text-ink-light" aria-hidden />
                {SWITCHER_COPY.rename}
              </DropdownMenuItem>
              {defaultLook ? (
                <DefaultLookMenuItem
                  value={defaultLook}
                  className={itemCls}
                  onSelect={() => openDialog("look")}
                />
              ) : null}
              <DropdownMenuItem
                className={itemCls}
                disabled={busy}
                onSelect={() => void archiveCurrent()}
              >
                <Archive size={14} className="text-ink-light" aria-hidden />
                {SWITCHER_COPY.archive}
              </DropdownMenuItem>
              <DropdownMenuItem
                className={`${itemCls} text-semantic-error focus:text-semantic-error`}
                onSelect={() => openDialog("delete")}
              >
                <Trash2 size={14} aria-hidden />
                {SWITCHER_COPY.delete}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <DropdownMenuItem
            className={itemCls}
            data-current={pathname === "/dashboard" || undefined}
            onSelect={() => router.push("/dashboard")}
          >
            <Home size={14} className="text-ink-light" aria-hidden />
            {SWITCHER_COPY.home}
          </DropdownMenuItem>
          <DropdownMenuItem
            className={itemCls}
            onSelect={() => {
              dialogPendingRef.current = true;
              onFind();
            }}
          >
            <Search size={14} className="text-ink-light" aria-hidden />
            {SWITCHER_COPY.find}
          </DropdownMenuItem>
          <DropdownMenuLabel className="pb-1 pt-2.5 text-[11px]">
            {SWITCHER_COPY.recent}
          </DropdownMenuLabel>
          {recent.length === 0 && workspacesStatus === "error" ? (
            <>
              <p className="px-3 py-1.5 text-[12.5px] text-semantic-error" role="alert">
                {SWITCHER_COPY.loadFailed}
              </p>
              <DropdownMenuItem
                className={itemCls}
                data-testid="switcher-retry"
                onSelect={(e) => {
                  // Stay open: the list fills in here when it loads.
                  e.preventDefault();
                  void useCommandsStore.getState().invalidateWorkspaces();
                }}
              >
                {SWITCHER_COPY.tryAgain}
              </DropdownMenuItem>
            </>
          ) : recent.length === 0 ? (
            // The store starts empty: say "No workspaces yet" only once the list has loaded.
            workspacesStatus === "ok" ? (
              <p className="px-3 py-1.5 text-[12.5px] text-ink-light">{SWITCHER_COPY.noRecent}</p>
            ) : null
          ) : (
            [
              ...recent.map((w) => (
                <DropdownMenuItem
                  key={w.id}
                  className={`${itemCls} ${w.id === currentId ? "font-medium text-ink-black" : ""}`}
                  aria-current={w.id === currentId ? "page" : undefined}
                  onSelect={() => router.push(workspaceHref(w.id))}
                  data-testid="switcher-recent"
                >
                  <span className="min-w-0 flex-1 truncate">{w.name || COMMON_COPY.untitled}</span>
                  {/* Collaboration: the people marker and the owner's by-line (real people, K3). */}
                  <WorkspaceRowMarks workspace={w} />
                  {isRunLive(w.latestRun ?? undefined, now) ? <WorkingMark /> : null}
                </DropdownMenuItem>
              )),
              // Walk H8 — the list on screen is kept when a refresh fails; one quiet line says so.
              workspacesStatus === "error" ? (
                <DropdownMenuItem
                  key="refresh-failed"
                  className="gap-1.5 py-1 text-[12px] text-ink-medium"
                  data-testid="switcher-refresh-failed"
                  onSelect={(e) => {
                    e.preventDefault();
                    void useCommandsStore.getState().invalidateWorkspaces();
                  }}
                >
                  {SWITCHER_COPY.refreshFailed}
                  <span className="font-medium text-ink-dark underline underline-offset-2">
                    {SWITCHER_COPY.tryAgain}
                  </span>
                </DropdownMenuItem>
              ) : null,
            ]
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className={itemCls}
            disabled={busy}
            onSelect={() => void newWorkspace()}
          >
            <Plus size={14} className="text-ink-light" aria-hidden />
            {SWITCHER_COPY.newWorkspace}
          </DropdownMenuItem>
          <DropdownMenuItem className={itemCls} onSelect={() => openDialog("templates")}>
            <FolderOpen size={14} className="text-ink-light" aria-hidden />
            {SWITCHER_COPY.fromTemplateItem}
          </DropdownMenuItem>
          <DropdownMenuItem className={itemCls} onSelect={() => openDialog("all")}>
            <LayoutList size={14} className="text-ink-light" aria-hidden />
            {SWITCHER_COPY.allWorkspacesItem}
          </DropdownMenuItem>
          <DropdownMenuItem className={itemCls} onSelect={() => openDialog("archived")}>
            <Archive size={14} className="text-ink-light" aria-hidden />
            {SWITCHER_COPY.archived}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Mounted only while open: it subscribes to the full workspace and folder lists. */}
      {dialog === "all" ? (
        <AllWorkspacesDialog open onOpenChange={(o) => setDialog(o ? "all" : null)} />
      ) : null}
      <NameDialog
        open={dialog === "rename"}
        onOpenChange={(o) => setDialog(o ? "rename" : null)}
        title={WORKSPACE_ACTION_COPY.renameTitle}
        label={WORKSPACE_ACTION_COPY.nameLabel}
        initialName={currentName}
        testId="rename-workspace-dialog"
        returnFocusTo={() => triggerRef.current}
        onSave={async (name) => {
          if (!currentId) return;
          try {
            await renameWorkspace(currentId, name);
            setDialog(null);
          } catch {
            toast(WORKSPACE_ACTION_COPY.failed("rename the workspace"));
          }
        }}
      />
      {/* Mounted only once the workspace has a default look (it reads the Bench's words). */}
      {defaultLook && currentId ? (
        <DefaultLookDialog
          open={dialog === "look"}
          onOpenChange={(o) => setDialog(o ? "look" : null)}
          workspaceId={currentId}
          value={defaultLook}
          onSaved={(look) => setDefaultLook((d) => (d ? { ...d, look } : d))}
          returnFocusTo={() => triggerRef.current}
        />
      ) : null}
      <ConfirmDialog
        open={dialog === "delete"}
        title={WORKSPACE_ACTION_COPY.deleteTitle(currentName)}
        description={WORKSPACE_ACTION_COPY.deleteBody}
        confirmLabel={WORKSPACE_ACTION_COPY.deleteConfirm}
        busy={busy}
        onConfirm={() => void deleteCurrent()}
        onCancel={() => setDialog(null)}
        testId="delete-workspace-confirm"
        returnFocusTo={() => triggerRef.current}
      />
      <TemplatesDialog
        open={dialog === "templates"}
        onOpenChange={(o) => setDialog(o ? "templates" : null)}
        returnFocusTo={() => triggerRef.current}
      />
      <ArchivedDialog
        open={dialog === "archived"}
        onOpenChange={(o) => setDialog(o ? "archived" : null)}
        returnFocusTo={() => triggerRef.current}
      />
    </>
  );
}
