/**
 * K8 — Moe knows the room: what a Moe turn reads of the people around the asker, under the asker's own row-level
 * security (members read members, the Shared list and the check-outs; migrations 0132–0134).
 *
 * - `placedSharedBlocks`: a colleague's shared blocks the asker has put on their canvas, where they sit for the asker
 *   (K4 keeps them out of the asker's saved blocks: the Shared list holds the content, the asker's row the placement).
 *   Hidden ones are included (the spec: Moe sees your canvas as it is, hidden blocks included; removed ones not).
 * - `readRoom`: the people (names, emails, roles) and what is checked out, by whom and until when. Only with
 *   collaboration on (setting:collab.enabled) and two or more people in the workspace; otherwise null, and the turn is
 *   today's, byte for byte.
 *
 * Who is here now (K5's presence) is not read: a live canvas's awareness is known only on the instance its sockets
 * are on, so a turn on another instance would call someone away who is here.
 */
import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { collabRoleOf, type CanvasBlock, type CanvasPlacement } from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import {
  canvasSharedBlocks,
  documents,
  itemLeases,
  users,
  workspaceMembers,
} from "../../db/schema.js";
import { collabEnabled } from "../../moe-content/collab.js";
import type { BriefingRoom } from "../../moe-next/room.js";

/** withRLS hands its callback the transaction typed as the database. */
type Tx = Database;

/**
 * The shared blocks of others on the asker's canvas, as the web draws them (canvas-store setForeign): the author's
 * content at the asker's place and size, `author` set, unlocked and out of any group. Hidden ones too. A placement
 * belongs to one sharing: after an unshare and a share again it is stale until pulled again. None with
 * collaboration off.
 */
export async function placedSharedBlocks(
  tx: Tx,
  input: { workspaceId: string; userId: string; placements: readonly CanvasPlacement[] }
): Promise<CanvasBlock[]> {
  if (!input.placements.length || collabEnabled() !== 1) return [];
  const rows = await tx
    .select({
      blockId: canvasSharedBlocks.blockId,
      authorId: canvasSharedBlocks.authorId,
      block: canvasSharedBlocks.block,
      sharedAt: canvasSharedBlocks.sharedAt,
    })
    .from(canvasSharedBlocks)
    .where(
      and(
        eq(canvasSharedBlocks.workspaceId, input.workspaceId),
        inArray(
          canvasSharedBlocks.blockId,
          input.placements.map((p) => p.id)
        ),
        isNull(canvasSharedBlocks.unsharedAt)
      )
    );
  const byId = new Map(rows.map((r) => [r.blockId, r]));
  const out: CanvasBlock[] = [];
  for (const p of input.placements) {
    const row = byId.get(p.id);
    if (!row || row.authorId === input.userId || row.sharedAt.toISOString() !== p.sharedAt)
      continue;
    const block: CanvasBlock = {
      ...(row.block as CanvasBlock),
      author: row.authorId,
      x: p.x,
      y: p.y,
      width: p.w,
      height: p.h,
      locked: false,
    };
    delete block.parentId;
    out.push(block);
  }
  return out;
}

/** A person's name as Moe calls them: their first name, else their address before the @. */
function firstName(name: string | null, email: string): string {
  return name?.trim().split(/\s+/)[0] || email.split("@")[0] || "";
}

/**
 * What Moe calls each person, by user id: unique by construction, so Moe never takes two people for one (check 17 of
 * the 3 Nov run: two accounts both named "Joshua Soans" came out as one person with two roles).
 * - Their first name.
 * - Two people with one first name: their whole names.
 * - Two people with one whole name too: the whole name and their place among those who share it ("Joshua Soans (2)").
 *   Never the email address (12 Nov: Moe said colleagues' addresses in chat); names and roles are enough.
 */
export function namesFor(
  rows: readonly { id: string; name: string | null; email: string }[]
): Record<string, string> {
  const counted = <T extends string>(xs: readonly T[]) => {
    const m = new Map<T, number>();
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
    return m;
  };
  const first = rows.map((r) => firstName(r.name, r.email));
  const firsts = counted(first);
  const whole = rows.map((r, i) =>
    (firsts.get(first[i]!) ?? 0) > 1
      ? r.name?.trim() || r.email.split("@")[0] || first[i]!
      : first[i]!
  );
  const wholes = counted(whole);
  const seen = new Map<string, number>();
  return Object.fromEntries(
    rows.map((r, i) => {
      const name = whole[i]!;
      if ((wholes.get(name) ?? 0) < 2) return [r.id, name];
      const n = (seen.get(name) ?? 0) + 1;
      seen.set(name, n);
      return [r.id, `${name} (${n})`];
    })
  );
}

/**
 * The room for a Moe turn, or null for a workspace of one or with collaboration off. `authors` are the user ids of
 * the shared blocks on the asker's canvas: one who has left the workspace is still named.
 */
export async function readRoom(
  tx: Tx,
  input: { workspaceId: string; userId: string; authors?: readonly string[] }
): Promise<BriefingRoom | null> {
  if (collabEnabled() !== 1) return null;
  const members = await tx
    .select({
      id: workspaceMembers.userId,
      role: workspaceMembers.role,
      joinedAt: workspaceMembers.joinedAt,
      name: users.name,
      email: users.email,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, input.workspaceId));
  if (members.length < 2) return null;
  const memberIds = new Set(members.map((m) => m.id));
  const gone = [...new Set(input.authors ?? [])].filter((id) => !memberIds.has(id));
  const others = gone.length
    ? await tx
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(inArray(users.id, gone))
    : [];
  const names = namesFor([...members, ...others]);
  // Live check-outs only: a lapsed one is free (K7's lazy expiry), and its version is written by K7's own readers.
  const leases = await tx
    .select({
      documentId: itemLeases.itemId,
      type: itemLeases.itemType,
      holderId: itemLeases.holderId,
      since: itemLeases.acquiredAt,
      until: itemLeases.expiresAt,
      title: documents.title,
    })
    .from(itemLeases)
    .innerJoin(documents, eq(documents.id, itemLeases.itemId))
    .where(
      and(
        eq(itemLeases.workspaceId, input.workspaceId),
        gte(itemLeases.expiresAt, sql`now()`),
        isNull(documents.deletedAt)
      )
    )
    .orderBy(itemLeases.acquiredAt);
  // Owner first, then by when each joined (People's order).
  const people = [...members].sort(
    (a, b) =>
      Number(b.role === "owner") - Number(a.role === "owner") ||
      a.joinedAt.getTime() - b.joinedAt.getTime()
  );
  return {
    me: input.userId,
    at: new Date().toISOString(),
    names,
    people: people.map((m) => ({
      id: m.id,
      name: names[m.id] ?? "",
      role: collabRoleOf(m.role),
      asking: m.id === input.userId,
    })),
    leases: leases.map((l) => ({
      documentId: l.documentId,
      type: l.type,
      title: l.title,
      holderId: l.holderId,
      holder: names[l.holderId] ?? "",
      since: l.since.toISOString(),
      until: l.until.toISOString(),
    })),
  };
}
