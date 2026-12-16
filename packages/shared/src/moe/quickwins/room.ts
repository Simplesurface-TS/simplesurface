/**
 * K8 (30 Oct): Moe knows the room. In a workspace of two or more people (with collaboration on), the briefing names
 * who is in it (one line a person, with their account's email), their roles, and what is checked out by whom until when
 * (the asker marked on a check-out they hold); code fills the names, emails, titles and times. The board's author mark
 * on a colleague's shared block and Moe's refusal to change one are entries of prompt:canvas.MESSAGES (research.ts). A
 * workspace of one gets none of it: its turn is today's, byte for byte.
 *
 * The default is apps/api's (moe-next/briefing.ts ROOM_WORDS).
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const BRIEFING = "apps/api/src/moe-next/briefing.ts";

export const SLOTS: readonly QwSlot[] = [
  {
    node: "turn.brief",
    id: "prompt:briefing-room",
    kind: "prompt",
    label: "Who is in a shared workspace, and what is checked out",
    path: BRIEFING,
    anchor: "prompt:briefing.ROOM",
  },
];

export const KEYS: readonly QwKey[] = [
  at("turn.brief", "prompt:briefing-room").promptTable(
    "briefing.ROOM",
    "The people in a shared workspace and the check-outs (briefing; a workspace of one has no such block)",
    {
      entries: {
        block: ["people", "leases"],
        person: ["name", "role", "asking"],
        asking: [],
        role_owner: [],
        role_edit: [],
        role_view: [],
        lease: ["item", "name", "holder_you", "since", "until"],
        holder_you: [],
        lease_simpledoc: ["title"],
        lease_file: ["title"],
        leases_none: [],
        since: ["span"],
        since_now: [],
        until: ["span"],
        until_now: [],
      },
    }
  ),
];
