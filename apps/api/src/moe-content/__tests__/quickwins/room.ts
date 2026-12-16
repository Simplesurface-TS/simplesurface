/**
 * K8: Moe knows the room. Every output prompt:briefing.ROOM reaches: the room block of a workspace of two with a
 * simpledoc and a file checked out, and one with nothing checked out; plus the board's author mark and Moe's refusal
 * to change a colleague's block (prompt:canvas.MESSAGES' K8 lines).
 */
import { boardText, canvasMessages } from "../../../moe-next/canvas.js";
import { roomBlock, type BriefingInput } from "../../../moe-next/briefing.js";
import type { BriefingRoom } from "../../../moe-next/room.js";
import type { AreaHarness } from "./harness.js";

const input = (room: BriefingRoom): BriefingInput => ({
  files: [],
  report: null,
  lastAddedTo: null,
  lastFiledAt: null,
  attention: null,
  canvas: { open: true, blockCount: 0, titles: [] },
  thread: { exploring: false, answers: 1, nudges: [], questionPending: null },
  room,
});

const ROOM: BriefingRoom = {
  me: "u1",
  at: "2026-10-30T10:45:00.000Z",
  names: { u1: "Joshua", u2: "Priya", u3: "Rahul" },
  people: [
    { id: "u2", name: "Priya", role: "owner", asking: false },
    { id: "u1", name: "Joshua", role: "edit", asking: true },
    { id: "u3", name: "Rahul", role: "view", asking: false },
  ],
  leases: [
    {
      documentId: "d1",
      type: "simpledoc",
      title: "Quick commerce outlook",
      holderId: "u2",
      holder: "Priya",
      since: "2026-10-30T09:02:00.000Z",
      until: "2026-10-30T13:02:00.000Z",
    },
    {
      documentId: "d2",
      type: "file",
      title: "Peers.xlsx",
      holderId: "u1",
      holder: "Joshua",
      since: "2026-10-30T10:15:00.000Z",
      until: "2026-10-30T14:15:00.000Z",
    },
  ],
};

const AT = { x: 0, y: 0, width: 320, height: 160, text: "" };

export const harness: AreaHarness = {
  area: "room",
  compose: async () => ({
    "room.txt": `${roomBlock(input(ROOM))}\n`,
    "room-none.txt": `${roomBlock(input({ ...ROOM, leases: [] }))}\n`,
    "board.txt": `${boardText(
      [
        { ref: "B1", id: "a", type: "note", title: "Mine", byMoe: false, ...AT },
        { ref: "B2", id: "b", type: "note", title: "Q3 risks", byMoe: false, by: "Priya", ...AT },
        { ref: "B3", id: "c", type: "note", title: "Old", byMoe: false, by: "", ...AT },
      ],
      3
    )}\n`,
    "refusal.txt": `${canvasMessages.colleaguesBlock("B2", "Priya")}\n`,
    "ask-first.txt": `${canvasMessages.askFirstShared("B2", "Priya")}\n`,
    // Taken a moment ago, and a moment left.
    "room-moment.txt": `${roomBlock(
      input({
        ...ROOM,
        leases: [
          {
            ...ROOM.leases[0]!,
            since: "2026-10-30T10:44:50.000Z",
            until: "2026-10-30T10:45:10.000Z",
          },
        ],
      })
    )}\n`,
  }),
  readAtSite: {},
};
