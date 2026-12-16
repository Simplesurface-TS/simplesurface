export type WorkspaceStatus = "active" | "archived";

export interface Workspace {
  id: string;
  name: string;
  description: string | null;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  /**
   * Home v3 — GET /workspaces only: the latest of the workspace's own
   * updatedAt, the last Moe message there (any member) and the last document
   * save (ISO, UTC). "Recent" sorts by this. Optional for older payloads.
   */
  lastActivityAt?: string;
  /**
   * Home v3 — GET /workspaces only: the workspace's latest Moe run (by last
   * message), so the switcher can mark live work without a request per
   * workspace. Null when the workspace has no run.
   */
  latestRun?: {
    status: "running" | "completed" | "errored" | "aborted";
    lastMessageAt: string;
  } | null;
  /**
   * Sprint 17.4.1 — per-user sort order returned by GET /workspaces.
   * Sourced from `workspace_members.position` for the calling user.
   * Optional in the type so legacy / cached clients that haven't
   * refetched since the migration don't crash; the dnd-kit sidebar
   * defaults missing positions to a stable order via the array
   * index it already iterates.
   */
  position?: number;
  /**
   * Sprint 17.4.2 — per-user folder assignment. Null = loose at top
   * level; uuid = nested inside that folder. Sourced from
   * `workspace_members.folder_id`.
   */
  folderId?: string | null;
  /**
   * Sprint 3 (G-1) — 'active' (default) | 'archived'. Optional so
   * clients that haven't refetched since the migration don't crash;
   * treat a missing value as 'active'.
   */
  status?: WorkspaceStatus;
  /**
   * K3 — GET /workspaces only, while collaboration is on: the caller's role here (owner / editor / viewer), how many
   * people are in it as the caller can see them (members, plus open invites for the owner) and the owner's name, for
   * the people marker and the "Priya's" by-line.
   */
  role?: WorkspaceMemberRole;
  people?: { count: number; ownerName: string | null };
}

/**
 * Sprint 17.4.2 — per-user workspace folder. 1-level nesting only
 * (folders contain workspaces, no folders within folders).
 */
export interface WorkspaceFolder {
  id: string;
  userId: string;
  name: string;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export type WorkspaceMemberRole = "owner" | "editor" | "viewer";

export interface WorkspaceMember {
  workspaceId: string;
  userId: string;
  role: WorkspaceMemberRole;
  joinedAt: string;
  /** Sprint 17.4.1 — per-user sort order. */
  position: number;
}

export interface FileRecord {
  id: string;
  workspaceId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string;
  uploadedBy: string;
  createdAt: string;
}
