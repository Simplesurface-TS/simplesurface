/**
 * Collaboration test helpers: turn collaboration on or off the way the app does (features.collab on the workspace
 * list), open the workspace, and find every collaboration element (each carries a `collab-` test id).
 *
 * Since K3 the People dialog, the header count and the markers read the workspace's real people: `people` on the
 * workspace list row, and GET /workspaces/ws-1/people (`peopleOf` gives a reply for the mocked apiFetch).
 */
import type {
  CanvasBlock,
  CanvasPlacement,
  CollabPerson,
  SharedBlockEntry,
  WorkspaceMemberRole,
  WorkspacePeople,
} from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { useSharedStore } from "@/lib/collab/shared";
import { useCommandsStore } from "@/lib/commands-store";
import { useCollabStore } from "@/lib/collab/store";
import { usePeopleStore } from "@/lib/collab/people";
import type { CollabWorkspace } from "@/lib/collab/use-collab";
import { useWorkspaceStore } from "@/lib/workspace-store";

export const WS_ID = "ws-1";

const ws = (collab: boolean, count: number, role: WorkspaceMemberRole): CollabWorkspace =>
  ({
    id: WS_ID,
    name: "EV charging market in India",
    description: null,
    ownerId: "u-priya",
    createdAt: "2026-10-29T00:00:00.000Z",
    updatedAt: "2026-10-29T00:00:00.000Z",
    role,
    ...(collab ? { people: { count, ownerName: "Priya Rao" } } : {}),
    features: { collab },
  }) as CollabWorkspace;

/** The real people of ws-1: Priya owns it, Rahul edits, Meera views, and one open invite. */
export const REAL_PEOPLE: CollabPerson[] = [
  {
    kind: "member",
    id: "u-priya",
    name: "Priya Rao",
    email: "priya@ardent.co",
    role: "owner",
    pays: true,
  },
  {
    kind: "member",
    id: "u-rahul",
    name: "Rahul",
    email: "rahul@ardent.co",
    role: "edit",
    pays: true,
  },
  {
    kind: "member",
    id: "u-meera",
    name: "Meera",
    email: "meera@client-co.in",
    role: "view",
    pays: true,
  },
  {
    kind: "invite",
    id: "inv-1",
    name: "kavya@ardent.co",
    email: "kavya@ardent.co",
    role: "edit",
    pays: true,
  },
];

export const peopleOf = (me: string, people = REAL_PEOPLE): WorkspacePeople => ({
  people,
  me,
  limits: { people: 5, domains: 2 },
});

export function collabSwitch(
  on: boolean,
  mode: "team" | "solo" = "team",
  role: WorkspaceMemberRole = "editor"
): void {
  useCommandsStore.setState({
    workspaces: [ws(on, mode === "solo" ? 1 : 4, role)],
    workspacesStatus: "ok",
  });
  useWorkspaceStore.setState({
    activeWorkspace: { id: WS_ID, name: "EV charging market in India" },
  });
  usePeopleStore.setState({ byWorkspace: {} });
  useCollabStore.getState().reset();
}

export function collabIds(root: ParentNode = document): string[] {
  return [...root.querySelectorAll('[data-testid^="collab-"]')].map(
    (el) => el.getAttribute("data-testid") ?? ""
  );
}

// ---------------------------------------------------------------------------
// K4 — the Shared list and the canvas on real data: me (Arjun, Can edit), Priya's table and Rahul's note shared,
// Priya's table on my canvas, and my own unshared block "real-1".
// ---------------------------------------------------------------------------

export const ME = "u-arjun";
export const PRIYA = "u-priya";
export const RAHUL = "u-rahul";
const T0 = "2026-10-29T08:30:00.000Z";

export function realBlock(id: string, extra: Partial<CanvasBlock> = {}): CanvasBlock {
  return {
    id,
    type: "text",
    x: 0,
    y: 0,
    width: 300,
    height: 120,
    data: { type: "text", content: `<p>${id}</p>` },
    tags: [],
    locked: false,
    createdAt: T0,
    updatedAt: T0,
    ...extra,
  };
}

export function entry(
  blockId: string,
  authorId: string,
  authorName: string,
  extra: Partial<SharedBlockEntry> = {},
  block: Partial<CanvasBlock> = {}
): SharedBlockEntry {
  return {
    blockId,
    authorId,
    authorName,
    authorHere: true,
    block: realBlock(blockId, { author: authorId, ...block }),
    links: [],
    version: 1,
    sharedAt: T0,
    updatedAt: T0,
    ...extra,
  };
}

export function seedShared(
  opts: {
    role?: "owner" | "editor" | "viewer";
    entries?: SharedBlockEntry[];
    notes?: SharedBlockEntry[];
    placements?: CanvasPlacement[];
    seen?: string[];
  } = {}
): void {
  const entries = opts.entries ?? [
    entry("p-table", PRIYA, "Priya", { sharedAt: "2026-10-29T09:00:00.000Z" }),
    entry("r-note", RAHUL, "Rahul"),
  ];
  const placements = opts.placements ?? [
    { id: "p-table", x: 400, y: 0, w: 300, h: 120, sharedAt: entries[0]!.sharedAt },
  ];
  useCanvasStore.setState({
    workspaceId: "ws-1",
    fetchStatus: "ok",
    me: ME,
    blocks: [realBlock("real-1")],
    connections: [],
    foreignIds: [],
  });
  useSharedStore.setState({
    workspaceId: "ws-1",
    loaded: true,
    blocks: entries,
    notes: opts.notes ?? [],
    takenBack: [],
    placements,
    me: { id: ME, name: "Arjun", role: opts.role ?? "editor" },
    seen: opts.seen ?? [],
    fresh: [],
    open: false,
    noting: null,
    refused: null,
  });
  useCanvasStore.getState().setForeign(entries, placements);
}
