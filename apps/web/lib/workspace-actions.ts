/**
 * Workspace actions shared by Home and the top-bar workspace switcher:
 * create a workspace, start one from Home (the only thing Home runs),
 * start one from a template, and unarchive. Each returns where to go;
 * the caller navigates.
 */

import { readableUploadMimeType } from "@simplesurface/shared";
import { toast } from "@simplesurface/ui";
import type {
  DocumentFormat,
  Workspace,
  WorkspaceTemplateInstantiationResponse,
} from "@simplesurface/shared";
import { ApiUnreachableError, apiFetch, apiUploadFile, type DocumentApiShape } from "./api";
import { HOME_FILE_COPY, WORKSPACE_ACTION_COPY } from "./home/home-copy";
import { homeFileProblem, isRetryableUploadError, uploadProblem } from "./home/home-files";
import { useCommandsStore } from "./commands-store";
import { reorderWorkspaces } from "./reorder-workspaces";
import { dropWorkspaceLayout, useWorkspaceStore } from "./workspace-store";
import { writeWorkspaceLaunchIntent } from "./workspace-launch-intent";

export function workspaceNameFromPrompt(prompt: string): string {
  const words = prompt.trim().replace(/\s+/g, " ").split(" ").filter(Boolean).slice(0, 8).join(" ");
  if (!words) return "Untitled";
  return words.length > 72 ? `${words.slice(0, 69)}...` : words;
}

export function workspaceNameFromFile(file: File): string {
  const clean = file.name.replace(/\.[^.]+$/, "").trim();
  return clean || "Uploaded document";
}

function isPanelDocument(format: DocumentFormat): boolean {
  return format === "docx" || format === "pptx" || format === "xlsx" || format === "pdf";
}

export const workspaceHref = (id: string) => `/workspace/${id}`;

export async function createWorkspace(
  name: string,
  description: string | null = null
): Promise<Workspace> {
  const workspace = await apiFetch<Workspace>("/workspaces", {
    method: "POST",
    body: JSON.stringify({ name, description }),
  });
  void useCommandsStore.getState().invalidateWorkspaces();
  return workspace;
}

/** A blank workspace, opened fresh. */
export async function startBlankWorkspace(): Promise<string> {
  const workspace = await createWorkspace("Untitled");
  writeWorkspaceLaunchIntent(workspace.id, { kind: "new-workspace" });
  return workspaceHref(workspace.id);
}

export interface HomeSendResult {
  href: string;
  workspaceId: string;
  /** How many of the attached files made it into the workspace. */
  uploaded: number;
  /** Each file that didn't, with plain words why. The workspace still opens. */
  failed: { name: string; problem: string }[];
}

/** Thrown before anything is created, when an attached file can't be used. */
export class HomeFilesRejectedError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join(" "));
    this.name = "HomeFilesRejectedError";
  }
}

/** One upload, tried once more in the same workspace if it failed for a passing reason. */
async function uploadWithRetry(workspaceId: string, file: File): Promise<DocumentApiShape> {
  try {
    return await apiUploadFile(workspaceId, file);
  } catch (err) {
    if (!isRetryableUploadError(err)) throw err;
    return apiUploadFile(workspaceId, file);
  }
}

/**
 * Home's send: always a NEW workspace (CEO rule: nothing runs from Home
 * except a new workspace).
 *
 * Every file is checked first (kind and size), so a bad file never leaves an
 * empty workspace behind. Then the workspace is created once, and each file
 * is uploaded into it (a passing failure is retried there, never in a new
 * workspace). One failed file doesn't stop the rest; each document stays
 * paired with its own file. The message then opens Moe there and is sent
 * once (the `moe-auto-run` launch intent), with the files Moe can read.
 */
/**
 * Review S-1 — a Home send whose workspace never took the question (Back during the load, or a slow open) goes
 * into that same workspace on the next Send. It is renamed after the new question when the text changed. If it
 * is gone (403/404), a new one is made as usual.
 */
async function reuseHomeWorkspace(
  reuse: { workspaceId: string; prompt: string },
  name: string,
  message: string
): Promise<{ id: string } | null> {
  if (message.trim() === reuse.prompt.trim()) return { id: reuse.workspaceId };
  try {
    await apiFetch(`/workspaces/${reuse.workspaceId}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
    void useCommandsStore.getState().invalidateWorkspaces();
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 403 || status === 404) return null;
    // Any other failure: the old name stays; the question still goes there.
  }
  return { id: reuse.workspaceId };
}

export async function startWorkspaceFromHome(
  text: string,
  files: readonly File[],
  reuse?: { workspaceId: string; prompt: string } | null
): Promise<HomeSendResult> {
  const message = text.trim();
  if (!message && files.length === 0) throw new Error("Nothing to send");
  const problems = files.map(homeFileProblem).filter((p): p is string => p !== null);
  if (problems.length > 0) throw new HomeFilesRejectedError(problems);

  const name = message ? workspaceNameFromPrompt(message) : workspaceNameFromFile(files[0]!);
  let workspace: { id: string } | null = reuse
    ? await reuseHomeWorkspace(reuse, name, message)
    : null;
  if (!workspace) {
    try {
      workspace = await createWorkspace(name);
    } catch (err) {
      // apiFetch already words an unreachable API plainly; anything else gets one plain line.
      throw err instanceof ApiUnreachableError ? err : new Error(HOME_FILE_COPY.createFailed);
    }
  }

  const uploaded: { doc: DocumentApiShape; file: File }[] = [];
  const failed: HomeSendResult["failed"] = [];
  for (const file of files) {
    try {
      uploaded.push({ doc: await uploadWithRetry(workspace.id, file), file });
    } catch (err) {
      failed.push({ name: file.name, problem: uploadProblem(file.name, err) });
    }
  }

  const active = uploaded.find(({ doc }) => isPanelDocument(doc.format))?.doc ?? uploaded[0]?.doc;
  // Moe reads the files it can read (PDF, Office, CSV, text...); an image still opens in the workspace.
  // The file's own name decides, since a document title may drop the extension.
  const readable = uploaded.filter(({ file }) => readableUploadMimeType(file.name) !== null);
  if (message) {
    writeWorkspaceLaunchIntent(workspace.id, {
      kind: "moe-auto-run",
      prompt: message,
      activeDocumentId: active?.id ?? null,
      ...(readable.length > 0
        ? { files: readable.map(({ doc, file }) => ({ documentId: doc.id, name: file.name })) }
        : {}),
    });
  } else if (active) {
    writeWorkspaceLaunchIntent(workspace.id, {
      kind: "upload",
      activeDocumentId: active.id,
      format: active.format,
    });
  } else {
    writeWorkspaceLaunchIntent(workspace.id, { kind: "new-workspace" });
  }
  return {
    href: workspaceHref(workspace.id),
    workspaceId: workspace.id,
    uploaded: uploaded.length,
    failed,
  };
}

export async function startFromTemplate(templateId: string): Promise<string> {
  const result = await apiFetch<WorkspaceTemplateInstantiationResponse>(
    `/workspace-templates/${templateId}/instantiate`,
    { method: "POST" }
  );
  void useCommandsStore.getState().invalidateWorkspaces();
  writeWorkspaceLaunchIntent(result.workspace.id, {
    kind: "template",
    activeDocumentId: result.activeDocumentId,
    hasDocuments: result.hasDocuments,
  });
  return workspaceHref(result.workspace.id);
}

export async function unarchiveWorkspace(workspaceId: string): Promise<void> {
  await apiFetch(`/workspaces/${workspaceId}/unarchive`, { method: "PATCH" });
  void useCommandsStore.getState().invalidateWorkspaces();
}

/*
 * Home v3 round 2 — the workspace actions that used to live only in the sidebar's workspace list and its
 * right-click menu (both removed in round 2). They now serve the top-bar switcher (the open workspace) and
 * its "All workspaces" dialog. Same requests as before.
 */

/** Rename; the open workspace's name follows at once (header, tab title, sidebar). */
export async function renameWorkspace(workspaceId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  await apiFetch(`/workspaces/${workspaceId}`, {
    method: "PATCH",
    body: JSON.stringify({ name: trimmed }),
  });
  const ws = useWorkspaceStore.getState();
  if (ws.activeWorkspace?.id === workspaceId)
    ws.setActiveWorkspace({ id: workspaceId, name: trimmed });
  void useCommandsStore.getState().invalidateWorkspaces();
}

/** A copy of the workspace; returns where it opens. */
export async function duplicateWorkspace(workspaceId: string): Promise<string> {
  const copy = await apiFetch<Workspace>(`/workspaces/${workspaceId}/duplicate`, {
    method: "POST",
  });
  void useCommandsStore.getState().invalidateWorkspaces();
  return workspaceHref(copy.id);
}

/** Reversible: it moves to Archived (the switcher's Archived dialog unarchives it). */
export async function archiveWorkspace(workspaceId: string): Promise<void> {
  await apiFetch(`/workspaces/${workspaceId}/archive`, { method: "PATCH" });
  void useCommandsStore.getState().invalidateWorkspaces();
}

/** How long the "Archived <name>" toast with Undo stays up. */
export const ARCHIVE_UNDO_MS = 8000;

/** Archive, then a toast "Archived <name>" whose Undo unarchives it (review S-6). */
export async function archiveWorkspaceWithUndo(workspaceId: string, name: string): Promise<void> {
  await archiveWorkspace(workspaceId);
  toast(WORKSPACE_ACTION_COPY.archived(name), {
    // Walk H4 — long enough to reach Undo (the default 4 s had gone before a slow machine got there).
    duration: ARCHIVE_UNDO_MS,
    action: {
      label: WORKSPACE_ACTION_COPY.undo,
      onClick: () => {
        unarchiveWorkspace(workspaceId).catch(() => toast(WORKSPACE_ACTION_COPY.undoFailed));
      },
    },
  });
}

/** Permanent. Its saved tab layout goes too, since there is nothing left to restore. */
export async function deleteWorkspace(workspaceId: string): Promise<void> {
  await apiFetch(`/workspaces/${workspaceId}`, { method: "DELETE" });
  dropWorkspaceLayout(workspaceId);
  void useCommandsStore.getState().invalidateWorkspaces();
}

/**
 * Into a folder (or out of every folder with `null`), at the end of it. The sidebar's drag did this with the
 * same reorder call: the target list's order plus the folder it now belongs to.
 */
export async function moveWorkspaceToFolder(
  workspace: Pick<Workspace, "id" | "folderId">,
  folderId: string | null,
  all: readonly Workspace[]
): Promise<void> {
  if ((workspace.folderId ?? null) === folderId) return;
  const target = all
    .filter(
      (w) =>
        (w.folderId ?? null) === folderId &&
        w.id !== workspace.id &&
        (w.status ?? "active") === "active"
    )
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((w) => w.id);
  await reorderWorkspaces([...target, workspace.id], folderId);
  void useCommandsStore.getState().invalidateWorkspaces();
}
