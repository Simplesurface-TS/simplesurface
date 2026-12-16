/**
 * K8 — Moe knows the room: the people in a workspace of two or more, whose block is whose on the asker's canvas, and
 * what is checked out. Code reads it (lib/collab/room.ts) and states it; the Bench owns the words around it
 * (prompt:briefing.ROOM in the briefing, the board's author mark and the refusal in prompt:canvas.MESSAGES).
 *
 * It joins the situational record through H3's extension slot (declaration merging below), so the record of a turn
 * in a workspace of one is unchanged, byte for byte: no `extensions` at all.
 *
 * Moe never reads anyone's chats or the Team thread, and never sees a block nobody shared with the asker.
 */
import type { CanvasBlock, CollabRole } from "@simplesurface/shared";
import { blockMadeByMoe } from "@simplesurface/shared";
import { isOwnBlock } from "../lib/canvas-shared.js";

/** One person in the workspace, as Moe is told of them. */
export type RoomPerson = {
  id: string;
  /**
   * What Moe calls them (lib/collab/room.ts namesFor): unique in the workspace, so it tells two people apart. Moe is
   * never given anyone's email address (12 Nov).
   */
  name: string;
  role: CollabRole;
  /** The person asking Moe this turn. */
  asking: boolean;
};

/** A live check-out (K7): who holds the simpledoc or a file, since and until when (ISO). */
export type RoomLease = {
  documentId: string;
  type: "simpledoc" | "file";
  title: string;
  holderId: string;
  holder: string;
  since: string;
  until: string;
};

/** Whose a block on the asker's canvas is: theirs, Moe's for them, or a colleague's shared block placed here. */
export type RoomAuthor =
  | { blockId: string; whose: "asker" | "moe" }
  | { blockId: string; whose: "colleague"; authorId: string; name: string };

/** What the briefing is given (routes/moe/briefing.ts gathers it): the room, and every name it may need. */
export type BriefingRoom = {
  /** The asker's user id. */
  me: string;
  /** When the room was read (ISO): the check-outs' times are said relative to it ("about 40 minutes ago"). */
  at: string;
  /** User id → what Moe calls them (unique; namesFor): the members, and anyone who left whose shared block is still on the asker's canvas. */
  names: Record<string, string>;
  people: RoomPerson[];
  leases: RoomLease[];
};

declare module "./situation.js" {
  interface MoeSituationExtensions {
    people: RoomPerson[];
    authors: RoomAuthor[];
    leases: RoomLease[];
  }
}

/** True when the block is someone else's: made by another person, or by Moe for another person (K4's rule). */
export const isColleagueBlock = (
  block: Pick<CanvasBlock, "author" | "ask">,
  userId: string
): boolean => !isOwnBlock(block, userId);

/** The author of a colleague's block: its maker, or who asked Moe for it. */
export const authorOf = (block: Pick<CanvasBlock, "author" | "ask">): string =>
  block.author ?? block.ask?.by ?? "";

/** The room's part of the situational record: the people, each block's author, the check-outs. */
export function roomExtensions(
  room: BriefingRoom,
  blocks: readonly CanvasBlock[]
): { people: RoomPerson[]; authors: RoomAuthor[]; leases: RoomLease[] } {
  const authors: RoomAuthor[] = blocks.map((b) => {
    if (isColleagueBlock(b, room.me)) {
      const authorId = authorOf(b);
      return { blockId: b.id, whose: "colleague", authorId, name: room.names[authorId] ?? "" };
    }
    return { blockId: b.id, whose: blockMadeByMoe(b) ? "moe" : "asker" };
  });
  return { people: room.people, authors, leases: room.leases };
}
