"use client";

/**
 * Home v3 round 2 — "All workspaces", from the top-bar switcher. Built like the Archived dialog.
 *
 * The sidebar now lists only the open workspace's documents, so everything its workspace list did lives here:
 * every active workspace grouped by folder; per workspace Open, Rename, Duplicate, Move to folder (a new folder
 * too), Archive and Delete; per folder Rename and Delete; a New folder button; and the "Moe is working here"
 * mark. Simple menus, no drag (reordering by drag was dropped with the old list).
 */

import { WorkspaceRowMarks } from "@/components/collab/markers";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Check, Folder, FolderPlus, Loader2, MoreHorizontal } from "lucide-react";
import type { Workspace, WorkspaceFolder } from "@simplesurface/shared";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
} from "@simplesurface/ui";
import { useCommandsStore } from "@/lib/commands-store";
import { COMMON_COPY, SWITCHER_COPY, WORKSPACE_ACTION_COPY as COPY } from "@/lib/home/home-copy";
import { isRunLive } from "@/lib/home/run-status";
import { recentWorkspaces } from "@/lib/home/home-chips";
import { createFolder, deleteFolder, renameFolder } from "@/lib/folders-api";
import {
  archiveWorkspaceWithUndo,
  deleteWorkspace,
  duplicateWorkspace,
  moveWorkspaceToFolder,
  renameWorkspace,
  workspaceHref,
} from "@/lib/workspace-actions";
import { CloseButton } from "@/components/ui/close-button";
import { returnFocusOnClose } from "@/lib/return-focus";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { NameDialog } from "./name-dialog";
import { NewFolderDialog } from "./new-folder-dialog";
import { WorkingMark } from "./working-mark";

const nameOf = (w: Pick<Workspace, "name">) => w.name || COMMON_COPY.untitled;
/** Folders A–Z, as people read a list of names (case-insensitive, "Client 2" before "Client 10"). */
export const byFolderName = (a: Pick<WorkspaceFolder, "name">, b: Pick<WorkspaceFolder, "name">) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

export interface WorkspaceGroup {
  folder: WorkspaceFolder | null;
  workspaces: Workspace[];
}

/**
 * Folders A–Z (each with its workspaces, even when empty), then the workspaces in no folder. Within each group,
 * the most recently used first, the same order as the switcher's Recent. The CEO dropped reordering by hand,
 * so the stored drag positions no longer decide anything here.
 */
export function groupWorkspacesByFolder(
  workspaces: readonly Workspace[],
  folders: readonly WorkspaceFolder[]
): WorkspaceGroup[] {
  const active = workspaces.filter((w) => (w.status ?? "active") === "active");
  const known = new Set(folders.map((f) => f.id));
  const ordered = folders.slice().sort(byFolderName);
  const groups: WorkspaceGroup[] = ordered.map((folder) => ({
    folder,
    workspaces: recentWorkspaces(
      active.filter((w) => w.folderId === folder.id),
      Number.POSITIVE_INFINITY
    ),
  }));
  const loose = recentWorkspaces(
    active.filter((w) => !w.folderId || !known.has(w.folderId)),
    Number.POSITIVE_INFINITY
  );
  if (loose.length > 0 || groups.length === 0) groups.push({ folder: null, workspaces: loose });
  return groups;
}

/** Each action names what didn't happen, in plain words; the server's code never reaches the analyst. */
const failed = (what: string) => () => toast(COPY.failed(what));

export function AllWorkspacesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const workspaces = useCommandsStore((s) => s.workspaces);
  const workspacesStatus = useCommandsStore((s) => s.workspacesStatus);
  const folders = useCommandsStore((s) => s.folders);
  const foldersStatus = useCommandsStore((s) => s.foldersStatus);

  const [renaming, setRenaming] = useState<Workspace | null>(null);
  const [deleting, setDeleting] = useState<Workspace | null>(null);
  const [moving, setMoving] = useState<Workspace | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<WorkspaceFolder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<WorkspaceFolder | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Review N-5 — the ⋯ (or header button) that opened the current action, focused again when its dialog closes.
  const openerRef = useRef<HTMLElement | null>(null);
  const rememberOpener = (el: HTMLElement) => {
    openerRef.current = el;
  };
  const backToOpener = () => openerRef.current;

  // Fresh lists each time it opens (another tab may have changed them).
  useEffect(() => {
    if (!open) return;
    const store = useCommandsStore.getState();
    void store.invalidateWorkspaces();
    void store.invalidateFolders();
  }, [open]);

  const groups = useMemo(() => groupWorkspacesByFolder(workspaces, folders), [workspaces, folders]);
  const total = groups.reduce((n, g) => n + g.workspaces.length, 0);
  const currentId = pathname?.startsWith("/workspace/") ? pathname.split("/")[2] : null;
  const now = Date.now();

  const openWorkspace = (id: string) => {
    onOpenChange(false);
    router.push(workspaceHref(id));
  };

  const run = async (key: string, what: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
    } catch {
      failed(what)();
    } finally {
      setBusy(null);
    }
  };

  const duplicate = (w: Workspace) =>
    run(w.id, "duplicate the workspace", async () => {
      const href = await duplicateWorkspace(w.id);
      toast(COPY.duplicated(nameOf(w)));
      onOpenChange(false);
      router.push(href);
    });

  const archive = (w: Workspace) =>
    run(w.id, "archive the workspace", async () => {
      await archiveWorkspaceWithUndo(w.id, nameOf(w));
      // The open workspace: leave it, as Delete does (review S-6).
      if (w.id === currentId) {
        onOpenChange(false);
        router.push("/dashboard");
      }
    });

  const confirmDelete = () => {
    const w = deleting;
    if (!w) return;
    void run(w.id, "delete the workspace", async () => {
      await deleteWorkspace(w.id);
      setDeleting(null);
      if (w.id === currentId) {
        onOpenChange(false);
        router.push("/dashboard");
      }
    });
  };

  const moveTo = (w: Workspace, folder: WorkspaceFolder | null) =>
    run(w.id, "move the workspace", async () => {
      await moveWorkspaceToFolder(w, folder?.id ?? null, useCommandsStore.getState().workspaces);
      setMoving(null);
      toast(folder ? COPY.moved(nameOf(w), folder.name) : COPY.movedOut(nameOf(w)));
    });

  const createFolderAndMaybeMove = async (name: string) => {
    try {
      const folder = await createFolder(name);
      await useCommandsStore.getState().invalidateFolders();
      setNewFolderOpen(false);
      if (moving) await moveTo(moving, folder);
    } catch {
      failed("create the folder")();
    }
  };

  const confirmDeleteFolder = () => {
    const f = deletingFolder;
    if (!f) return;
    void run(f.id, "delete the folder", async () => {
      await deleteFolder(f.id);
      setDeletingFolder(null);
      const store = useCommandsStore.getState();
      void store.invalidateFolders();
      void store.invalidateWorkspaces();
    });
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="max-w-md p-5 focus:outline-none"
          data-testid="all-workspaces-dialog"
        >
          <DialogHeader className="mb-3">
            <div className="flex items-center justify-between gap-3">
              <DialogTitle className="text-[17px]">{COPY.allTitle}</DialogTitle>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={(e) => {
                    rememberOpener(e.currentTarget);
                    setMoving(null);
                    setNewFolderOpen(true);
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[6px] px-2 text-[12.5px] font-medium text-ink-medium transition-colors hover:bg-paper-sand/70 hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
                  data-testid="all-workspaces-new-folder"
                >
                  <FolderPlus size={13} aria-hidden />
                  {COPY.newFolder}
                </button>
                <DialogClose asChild>
                  <CloseButton />
                </DialogClose>
              </div>
            </div>
            <DialogDescription className="sr-only">{COPY.allDescription}</DialogDescription>
          </DialogHeader>
          {total === 0 && workspacesStatus === "loading" ? (
            <div className="flex justify-center py-6 text-ink-light">
              <Loader2 size={16} className="animate-spin" aria-label={COMMON_COPY.loading} />
            </div>
          ) : total === 0 && workspacesStatus === "error" ? (
            <div className="flex items-center gap-3 py-4" role="alert">
              <p className="text-[13px] text-semantic-error">{SWITCHER_COPY.loadFailed}</p>
              <button
                type="button"
                onClick={() => {
                  const store = useCommandsStore.getState();
                  void store.invalidateWorkspaces();
                  void store.invalidateFolders();
                }}
                className="rounded-[6px] border border-paper-parchment px-2.5 py-1 text-[12.5px] font-medium text-ink-dark transition-colors hover:border-ink-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
              >
                {SWITCHER_COPY.tryAgain}
              </button>
            </div>
          ) : (
            <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto">
              {/* Walk H8 — a refresh that failed keeps the list on screen, with one quiet line. */}
              {workspacesStatus === "error" || foldersStatus === "error" ? (
                <p
                  className="flex items-center gap-1.5 px-3 text-[12px] text-ink-medium"
                  role="status"
                  data-testid="all-workspaces-refresh-failed"
                >
                  {SWITCHER_COPY.refreshFailed}
                  <button
                    type="button"
                    onClick={() => {
                      const store = useCommandsStore.getState();
                      void store.invalidateWorkspaces();
                      void store.invalidateFolders();
                    }}
                    className="font-medium text-ink-dark underline underline-offset-2 hover:text-ink-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
                  >
                    {SWITCHER_COPY.tryAgain}
                  </button>
                </p>
              ) : null}
              {total === 0 && groups.every((g) => !g.folder) ? (
                <p className="py-4 text-[13px] text-ink-light">{COPY.allEmpty}</p>
              ) : null}
              {groups.map((g) => (
                <section
                  key={g.folder?.id ?? "none"}
                  aria-label={g.folder?.name ?? COPY.noFolder}
                  data-testid="all-workspaces-group"
                >
                  <div className="flex items-center gap-2 px-3 pb-1 text-[11px] font-medium uppercase tracking-[0.06em] text-ink-light">
                    {g.folder ? <Folder size={12} aria-hidden /> : null}
                    <span className="min-w-0 flex-1 truncate">
                      {g.folder?.name ?? COPY.noFolder}
                    </span>
                    {g.folder ? (
                      <RowMenu onOpen={rememberOpener} label={COPY.folderActions(g.folder.name)}>
                        <DropdownMenuItem onSelect={() => setRenamingFolder(g.folder)}>
                          {COPY.renameFolder}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="text-semantic-error focus:text-semantic-error"
                          onSelect={() => setDeletingFolder(g.folder)}
                        >
                          {COPY.deleteFolder}
                        </DropdownMenuItem>
                      </RowMenu>
                    ) : null}
                  </div>
                  <ul className="flex flex-col gap-0.5">
                    {g.workspaces.map((w) => (
                      <li
                        key={w.id}
                        className="flex items-center gap-1"
                        data-testid="all-workspaces-row"
                      >
                        <button
                          type="button"
                          onClick={() => openWorkspace(w.id)}
                          aria-current={w.id === currentId ? "page" : undefined}
                          className={`flex min-w-0 flex-1 items-center gap-2 rounded-[6px] px-3 py-2 text-left text-[13.5px] text-ink-black transition-colors hover:bg-paper-sand/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40 ${
                            w.id === currentId ? "font-medium" : ""
                          }`}
                        >
                          <span className="min-w-0 flex-1 truncate" title={nameOf(w)}>
                            {nameOf(w)}
                          </span>
                          {/* Collaboration: the people marker and the owner's by-line (real people, K3). */}
                          <WorkspaceRowMarks workspace={w} />
                          {w.id === currentId ? (
                            <span className="shrink-0 text-[11.5px] font-normal text-ink-light">
                              {COPY.current}
                            </span>
                          ) : null}
                          {isRunLive(w.latestRun ?? undefined, now) ? <WorkingMark /> : null}
                        </button>
                        {busy === w.id ? (
                          <Loader2
                            size={13}
                            className="mx-2 animate-spin text-ink-light"
                            aria-hidden
                          />
                        ) : (
                          <RowMenu onOpen={rememberOpener} label={COPY.rowActions(nameOf(w))}>
                            <DropdownMenuItem onSelect={() => openWorkspace(w.id)}>
                              {COPY.open}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setRenaming(w)}>
                              {COPY.renameItem}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => void duplicate(w)}>
                              {COPY.duplicate}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setMoving(w)}>
                              {COPY.moveToFolder}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => void archive(w)}>
                              {COPY.archive}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="text-semantic-error focus:text-semantic-error"
                              onSelect={() => setDeleting(w)}
                            >
                              {COPY.deleteItem}
                            </DropdownMenuItem>
                          </RowMenu>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <NameDialog
        open={renaming !== null}
        onOpenChange={(o) => !o && setRenaming(null)}
        title={COPY.renameTitle}
        label={COPY.nameLabel}
        initialName={renaming ? nameOf(renaming) : ""}
        testId="rename-workspace-dialog"
        returnFocusTo={backToOpener}
        onSave={async (name) => {
          if (!renaming) return;
          try {
            await renameWorkspace(renaming.id, name);
            setRenaming(null);
          } catch {
            failed("rename the workspace")();
          }
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        title={COPY.deleteTitle(deleting ? nameOf(deleting) : "")}
        description={COPY.deleteBody}
        confirmLabel={COPY.deleteConfirm}
        busy={deleting !== null && busy === deleting.id}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
        testId="delete-workspace-confirm"
        returnFocusTo={backToOpener}
      />
      <MoveToFolderDialog
        returnFocusTo={backToOpener}
        workspace={moving}
        folders={folders}
        onClose={() => setMoving(null)}
        onPick={(folder) => moving && void moveTo(moving, folder)}
        onNewFolder={() => setNewFolderOpen(true)}
      />
      <NewFolderDialog
        open={newFolderOpen}
        onOpenChange={setNewFolderOpen}
        onCreate={createFolderAndMaybeMove}
        returnFocusTo={backToOpener}
      />
      <NameDialog
        open={renamingFolder !== null}
        onOpenChange={(o) => !o && setRenamingFolder(null)}
        title={COPY.renameFolderTitle}
        label={COPY.folderNameLabel}
        initialName={renamingFolder?.name ?? ""}
        testId="rename-folder-dialog"
        returnFocusTo={backToOpener}
        onSave={async (name) => {
          if (!renamingFolder) return;
          try {
            await renameFolder(renamingFolder.id, name);
            setRenamingFolder(null);
            void useCommandsStore.getState().invalidateFolders();
          } catch {
            failed("rename the folder")();
          }
        }}
      />
      <ConfirmDialog
        open={deletingFolder !== null}
        title={COPY.deleteFolderTitle(deletingFolder?.name ?? "")}
        description={COPY.deleteFolderBody}
        confirmLabel={COPY.deleteFolderConfirm}
        busy={deletingFolder !== null && busy === deletingFolder.id}
        onConfirm={confirmDeleteFolder}
        onCancel={() => setDeletingFolder(null)}
        testId="delete-folder-confirm"
        returnFocusTo={backToOpener}
      />
    </>
  );
}

function RowMenu({
  label,
  children,
  onOpen,
}: {
  label: string;
  children: React.ReactNode;
  /** The ⋯ button that opened it, so a dialog it opens can give focus back (review N-5). */
  onOpen: (trigger: HTMLElement) => void;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          onPointerDown={(e) => onOpen(e.currentTarget)}
          onKeyDown={(e) => onOpen(e.currentTarget)}
          aria-label={label}
          title={label}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-[6px] text-ink-light transition-colors hover:bg-paper-sand/70 hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40 data-[state=open]:bg-paper-sand"
        >
          <MoreHorizontal size={14} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} className="min-w-[180px] text-[13px]">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MoveToFolderDialog({
  workspace,
  folders,
  onClose,
  onPick,
  onNewFolder,
  returnFocusTo,
}: {
  returnFocusTo: () => HTMLElement | null;
  workspace: Workspace | null;
  folders: readonly WorkspaceFolder[];
  onClose: () => void;
  onPick: (folder: WorkspaceFolder | null) => void;
  onNewFolder: () => void;
}) {
  const current = workspace?.folderId ?? null;
  const options: { folder: WorkspaceFolder | null; label: string }[] = [
    { folder: null, label: COPY.noFolder },
    ...folders
      .slice()
      .sort(byFolderName)
      .map((f) => ({ folder: f, label: f.name })),
  ];
  return (
    <Dialog open={workspace !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-w-sm p-5 focus:outline-none"
        data-testid="move-to-folder-dialog"
        onCloseAutoFocus={returnFocusOnClose(returnFocusTo)}
      >
        <DialogHeader className="mb-3">
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="text-[16px]">
              {COPY.moveTitle(workspace ? nameOf(workspace) : "")}
            </DialogTitle>
            <DialogClose asChild>
              <CloseButton />
            </DialogClose>
          </div>
          <DialogDescription className="sr-only">{COPY.moveToFolder}</DialogDescription>
        </DialogHeader>
        <ul className="flex max-h-[50vh] flex-col gap-0.5 overflow-y-auto">
          {options.map(({ folder, label }) => {
            const here = (folder?.id ?? null) === current;
            return (
              <li key={folder?.id ?? "none"}>
                <button
                  type="button"
                  disabled={here}
                  onClick={() => onPick(folder)}
                  className="flex w-full items-center gap-2 rounded-[6px] px-3 py-2 text-left text-[13.5px] text-ink-black transition-colors hover:bg-paper-sand/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40 disabled:cursor-default disabled:text-ink-medium disabled:hover:bg-transparent"
                >
                  {folder ? (
                    <Folder size={13} className="shrink-0 text-ink-light" aria-hidden />
                  ) : (
                    <span className="w-[13px] shrink-0" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {here ? (
                    <Check size={13} className="shrink-0 text-ink-light" aria-hidden />
                  ) : null}
                </button>
              </li>
            );
          })}
          <li>
            <button
              type="button"
              onClick={onNewFolder}
              className="flex w-full items-center gap-2 rounded-[6px] px-3 py-2 text-left text-[13.5px] text-ink-dark transition-colors hover:bg-paper-sand/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
            >
              <FolderPlus size={13} className="shrink-0 text-ink-light" aria-hidden />
              {COPY.newFolder}…
            </button>
          </li>
        </ul>
      </DialogContent>
    </Dialog>
  );
}
