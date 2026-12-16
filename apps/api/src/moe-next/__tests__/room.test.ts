/**
 * K8: Moe knows the room. In a workspace of two or more people the briefing names who is in it and what is checked out
 * (prompt:briefing.ROOM), the board marks a colleague's shared block, Moe's change to one is refused with the Bench's
 * line and a refused ledger entry, and a version of its own beside it is allowed. A workspace of one reads as before:
 * no block, no mark, no `extensions` on the situational record. The model is scripted: no paid calls.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";
import type { CanvasBlock } from "@simplesurface/shared";
import type { CallOpts, CallResult, ReplyMsg as Msg } from "../llm.js";

const calls: CallOpts[] = [];
let script: Msg[] = [];
const result = (message: Msg, model: CallOpts["model"]): CallResult => ({
  message,
  finish: "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});
vi.mock("../llm.js", async (orig) => ({
  ...((await orig()) as object),
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    return result(script.shift() ?? { role: "assistant", content: "Done." }, o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ role: "assistant", content: "{}" }, o.model)],
  })),
}));
vi.mock("../../db/moe-spawn-artifacts.js", () => ({
  insertSpawnArtifact: vi.fn(async () => {}),
  listSpawnArtifactsByRun: vi.fn(async () => []),
}));

import "../../moe-content/all-sites.js";
import { MOE, MOE_REACH } from "../agent.js";
import { knewOf } from "../turn-box.js";
import { formatBriefing, roomBlock, type BriefingInput } from "../briefing.js";
import { boardText } from "../canvas.js";
import { newTurnLedger } from "../ledger.js";
import { roomExtensions, type BriefingRoom } from "../room.js";
import { runAgentTurn } from "../run.js";
import { situationBuilder, type GatheredBriefing } from "../situation.js";
import { createCanvasTools } from "../../routes/moe/canvas-placement.js";
import { runContract } from "../../moe-content/contract.js";
import { EMPTY_SNAPSHOT, registeredDefaults, setSnapshot } from "../../moe-content/store.js";
import { namesFor } from "../../lib/collab/room.js";

const ME = "user-1";
const PRIYA = "user-2";

const input = (over: Partial<BriefingInput> = {}): BriefingInput => ({
  files: [],
  report: null,
  lastAddedTo: null,
  lastFiledAt: null,
  attention: null,
  canvas: { open: true, blockCount: 0, titles: [] },
  thread: { exploring: false, answers: 1, nudges: [], questionPending: null },
  ...over,
});

const ROOM: BriefingRoom = {
  me: ME,
  at: "2026-10-30T09:42:00.000Z",
  names: { [ME]: "Joshua", [PRIYA]: "Priya" },
  people: [
    { id: PRIYA, name: "Priya", role: "owner", asking: false },
    { id: ME, name: "Joshua", role: "edit", asking: true },
  ],
  leases: [
    {
      documentId: "d1",
      type: "simpledoc",
      title: "Quick commerce outlook",
      holderId: PRIYA,
      holder: "Priya",
      since: "2026-10-30T09:02:00.000Z",
      until: "2026-10-30T13:02:00.000Z",
    },
  ],
};

const block = (id: string, over: Partial<CanvasBlock> = {}, data: Record<string, unknown> = {}) =>
  ({
    id,
    type: "note",
    x: 100,
    y: 100,
    width: 320,
    height: 160,
    data: { type: "note", content: "First line", category: "insight", collapsed: false, ...data },
    tags: [],
    locked: false,
    createdAt: "2026-10-30T00:00:00.000Z",
    updatedAt: "2026-10-30T00:00:00.000Z",
    ...over,
  }) as CanvasBlock;
const mine = block("m1", { y: 10, author: ME }, { title: "My notes" });
const moes = block("b1", { y: 200 }, { title: "Moe's note", sessionId: "run-0" });
// Priya's Moe made this one: it is still hers, never "yours".
const priyas = block("p1", { y: 400, author: PRIYA }, { title: "Q3 risks", sessionId: "run-9" });

beforeEach(() => {
  calls.length = 0;
  script = [];
});
afterAll(() => setSnapshot(EMPTY_SNAPSHOT));

describe("the briefing's room (prompt:briefing.ROOM)", () => {
  it("a workspace of one has no room block: the briefing is today's", () => {
    expect(roomBlock(input())).toBeNull();
    expect(formatBriefing(input())).not.toContain("ROOM");
    expect(formatBriefing(input({ room: undefined }))).toBe(formatBriefing(input()));
  });

  it("two people: names, roles, who is asking, and who holds the simpledoc until when", () => {
    const text = roomBlock(input({ room: ROOM }))!;
    expect(text.split("\n")[0]).toBe("ROOM");
    expect(text).toContain("- Priya · owner");
    expect(text).toContain("- Joshua · can edit · the analyst asking you");
    expect(text).toContain(
      '- the simpledoc "Quick commerce outlook": checked out by Priya since about 40 minutes ago, for about 3 hours more'
    );
    expect(formatBriefing(input({ room: ROOM }))).toContain(text);
  });

  it("check-out times are said relative to when the room was read: no clock, no time zone", () => {
    const at = (since: string, until: string) =>
      roomBlock(input({ room: { ...ROOM, leases: [{ ...ROOM.leases[0]!, since, until }] } }))!;
    expect(at("2026-10-30T09:41:40.000Z", "2026-10-30T09:42:20.000Z")).toContain(
      "since a moment ago, for a moment more"
    );
    expect(at("2026-10-30T09:41:00.000Z", "2026-10-30T10:42:00.000Z")).toContain(
      "since about 1 minute ago, for about 1 hour more"
    );
    expect(roomBlock(input({ room: ROOM }))).not.toMatch(/UTC|\d\d:\d\d/);
  });

  it("nothing checked out says so", () => {
    expect(roomBlock(input({ room: { ...ROOM, leases: [] } }))).toContain(
      "- Nothing. Anyone who can edit may check out the simpledoc or a file."
    );
  });

  it("a check-out the asker holds is marked as theirs; one a colleague holds is not", () => {
    const mine = roomBlock(
      input({ room: { ...ROOM, leases: [{ ...ROOM.leases[0]!, holderId: ME, holder: "Joshua" }] } })
    )!;
    expect(mine).toContain(
      '- the simpledoc "Quick commerce outlook": checked out by Joshua (the analyst asking you) since'
    );
    expect(roomBlock(input({ room: ROOM }))).not.toContain("(the analyst asking you)");
  });

  it("check 17: two accounts with one whole name are two people, each with their role, the asker marked", () => {
    const OWNER = "user-owner";
    const GMAIL = "user-gmail";
    const names = namesFor([
      { id: OWNER, name: "Joshua Soans", email: "joshua@simplesurface.ai" },
      { id: GMAIL, name: "Joshua Soans", email: "priya.rao.test@gmail.com" },
    ]);
    expect(names[OWNER]).not.toBe(names[GMAIL]);
    expect(names).toEqual({ [OWNER]: "Joshua Soans (1)", [GMAIL]: "Joshua Soans (2)" });
    const room: BriefingRoom = {
      me: GMAIL,
      at: ROOM.at,
      names,
      people: [
        {
          id: OWNER,
          name: names[OWNER]!,
          role: "owner",
          asking: false,
        },
        {
          id: GMAIL,
          name: names[GMAIL]!,
          role: "edit",
          asking: true,
        },
      ],
      leases: [{ ...ROOM.leases[0]!, holderId: GMAIL, holder: names[GMAIL]! }],
    };
    const text = roomBlock(input({ room }))!;
    const people = text.split("\n").filter((l) => l.startsWith("- Joshua Soans ("));
    expect(people).toEqual([
      "- Joshua Soans (1) · owner",
      "- Joshua Soans (2) · can edit · the analyst asking you",
    ]);
    expect(text).toContain("checked out by Joshua Soans (2) (the analyst asking you) since");
    // 12 Nov: Moe said colleagues' addresses in chat. No email address reaches the briefing.
    expect(text).not.toMatch(/@/);
    // The owner holding it instead: named by their own account, and not marked as the asker.
    const owners = roomBlock(
      input({
        room: { ...room, leases: [{ ...room.leases[0]!, holderId: OWNER, holder: names[OWNER]! }] },
      })
    )!;
    expect(owners).toContain("checked out by Joshua Soans (1) since");
  });

  it("names: a first name; the whole name when first names clash; a number, never the email, when whole names clash", () => {
    expect(
      namesFor([
        { id: "a", name: "Priya Rao", email: "p@x.co" },
        { id: "b", name: "Priya Rao", email: "priya@y.co" },
        { id: "c", name: "Priya Shah", email: "ps@y.co" },
        { id: "d", name: "Rahul Iyer", email: "rahul@z.co" },
        // No names, one address before the @: told apart by a number, never the address.
        { id: "e", name: null, email: "sam@one.co" },
        { id: "f", name: null, email: "sam@two.co" },
      ])
    ).toEqual({
      a: "Priya Rao (1)",
      b: "Priya Rao (2)",
      c: "Priya Shah",
      d: "Rahul",
      e: "sam (1)",
      f: "sam (2)",
    });
  });

  it("two people with one first name are called by their whole names", () => {
    expect(
      namesFor([
        { id: "a", name: "Priya Rao", email: "p@x.co" },
        { id: "b", name: "Priya Shah", email: "ps@y.co" },
        { id: "c", name: null, email: "rahul@z.co" },
      ])
    ).toEqual({ a: "Priya Rao", b: "Priya Shah", c: "rahul" });
  });

  it("the new words pass no_code_facts", () => {
    const defaults = new Map(registeredDefaults());
    for (const key of ["prompt:briefing.ROOM", "prompt:canvas.MESSAGES"]) {
      const def = defaults.get(key);
      const r = runContract(key, def, { def }).find((x) => x.id === "no_code_facts");
      expect(r?.ok, `${key}: ${r?.why ?? ""}`).toBe(true);
    }
  });
});

describe("the board's author marks", () => {
  it("a colleague's block is marked by name; the others as before", () => {
    const at = { x: 0, y: 0, width: 1, height: 1, text: "" };
    const text = boardText(
      [
        { ref: "B1", id: "m1", type: "note", title: "Mine", byMoe: false, ...at },
        { ref: "B2", id: "b1", type: "note", title: "Moe's", byMoe: true, ...at },
        { ref: "B3", id: "p1", type: "note", title: "Hers", byMoe: false, by: "Priya", ...at },
        { ref: "B4", id: "g1", type: "note", title: "Gone", byMoe: false, by: "", ...at },
      ],
      4
    );
    expect(text).toContain('B1 · note "Mine" · the analyst\'s ·');
    expect(text).toContain('B2 · note "Moe\'s" · yours ·');
    expect(text).toContain('B3 · note "Hers" · Priya\'s, shared with the analyst ·');
    expect(text).toContain('B4 · note "Gone" · a colleague\'s, shared with the analyst ·');
  });
});

describe("the situational record's room (extensions)", () => {
  const FACTS = { canvasOpen: true, docPanelOpen: false, activeDocumentId: null, openTabs: [] };
  const SELF = { agent: "moe", tier: "casual", model: MOE.model, depth: "standard" } as const;
  const build = (room?: BriefingRoom) =>
    situationBuilder<GatheredBriefing>({
      workspaceId: "w1",
      facts: FACTS,
      selection: { canvasBlocks: [], passages: 0 },
      readCanvas: async () => [mine, moes, priyas],
      readBriefing: async () => ({ input: input(room ? { room } : {}), text: "" }),
    }).build(SELF, { tools: MOE.tools, has: () => true, ledger: newTurnLedger() });

  it("a workspace of one: no extensions key at all, on the record or in Check a run's box", async () => {
    const s = await build();
    expect("extensions" in s).toBe(false);
    const knew = knewOf({ situation: s, reachTemplate: MOE_REACH, briefing: "" });
    expect("extensions" in knew.situation).toBe(false);
  });

  it("Check a run's What Moe knew carries the room (H6's box)", async () => {
    const s = await build(ROOM);
    const knew = knewOf({
      situation: s,
      reachTemplate: MOE_REACH,
      briefing: formatBriefing(input({ room: ROOM })),
    });
    expect(knew.situation.extensions).toEqual(JSON.parse(JSON.stringify(s.extensions)));
    expect(knew.texts.find((t) => t.id === "briefing")!.text).toContain("ROOM\nMore than one");
  });

  it("two people: who is here, whose each block is, what is checked out", async () => {
    const s = await build(ROOM);
    expect(s.extensions).toEqual(roomExtensions(ROOM, [mine, moes, priyas]));
    expect(s.extensions!.authors).toEqual([
      { blockId: "m1", whose: "asker" },
      { blockId: "b1", whose: "moe" },
      { blockId: "p1", whose: "colleague", authorId: PRIYA, name: "Priya" },
    ]);
    expect(s.extensions!.people).toHaveLength(2);
    expect(s.extensions!.leases?.[0]).toMatchObject({ holder: "Priya", type: "simpledoc" });
  });
});

describe("Moe on a colleague's shared block", () => {
  const context = (sent: Record<string, unknown>[]): ToolExecutionContext =>
    ({
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      userId: ME,
      workspaceId: "ws-1",
      sessionId: "run-1",
      requestId: "req-1",
      state: {},
      services: {
        send: (e: Record<string, unknown>) => sent.push(e),
        getAssistantSequenceNum: () => 4,
      },
    }) as ToolExecutionContext;
  const tools = (
    sent: Record<string, unknown>[],
    selected: string[] = [],
    message = "make Q3 risks shorter"
  ) =>
    createCanvasTools(context(sent), {
      board: {
        blocks: [mine, moes, priyas],
        reread: async () => [mine, moes, priyas],
        selected,
        message,
        lastAnswer: "",
        connected: () => true,
        authorName: (id) => ROOM.names[id],
      },
    });
  const call = (id: string, name: string, args: Record<string, unknown>) => ({
    id,
    type: "function" as const,
    function: { name, arguments: JSON.stringify(args) },
  });

  it("the board names her; an edit of her words is refused with the line, whatever the analyst selected", async () => {
    const sent: Record<string, unknown>[] = [];
    const { board } = tools(sent, ["p1"]);
    expect(board!.text()).toContain('B3 · note "Q3 risks" · Priya\'s, shared with the analyst');
    const res = await board!.change({
      action: "edit",
      ref: "B3",
      placement: { kind: "note", content: { text: "Shorter." }, sources: {} },
    });
    expect(res.ok).toBe(false);
    expect((res as { message: string }).message).toContain(
      "That's Priya's block, so I've put my version next to it."
    );
    expect(sent).toHaveLength(0);
    // The analyst's own and Moe's blocks change as before.
    expect((await board!.change({ action: "move", ref: "B2", near: "B1" })).ok).toBe(true);
  });

  it("her block's place on the analyst's canvas is theirs: Moe moves it, or takes it off, when asked", async () => {
    const sent: Record<string, unknown>[] = [];
    const { board } = tools(sent, ["p1"]);
    expect(await board!.change({ action: "move", ref: "B3", near: "B1" })).toMatchObject({
      ok: true,
      action: "move",
      blockId: "p1",
    });
    expect(await board!.change({ action: "remove", ref: "B3" })).toMatchObject({
      ok: true,
      action: "remove",
      blockId: "p1",
    });
    // The page applies both as the analyst's own move and removal (K4: a placement, and back to the Shared list).
    expect(sent.map((e) => [e.type, e.action, e.blockId])).toEqual([
      ["canvas:block-changed", "move", "p1"],
      ["canvas:block-changed", "remove", "p1"],
    ]);
  });

  it("a message that is not about her block: Moe asks first, and moves or removes nothing", async () => {
    const sent: Record<string, unknown>[] = [];
    const { board } = tools(sent, [], "tidy up");
    for (const c of [
      { action: "move" as const, ref: "B3", near: "B1" },
      { action: "remove" as const, ref: "B3" },
    ]) {
      expect(await board!.change(c)).toEqual({
        ok: false,
        message:
          "Nothing was changed: B3 is Priya's shared block on the analyst's canvas, and their message does not ask about it. Ask them first, in one line.",
      });
    }
    expect(sent).toHaveLength(0);
  });

  it("in a turn: the change is a refused ledger entry; Moe's own version beside it is placed", async () => {
    const sent: Record<string, unknown>[] = [];
    const { place, board } = tools(sent);
    const ledger = newTurnLedger();
    script = [
      round(call("t1", "change_on_canvas", { block: "B3", action: "edit", text: "Shorter." })),
      round(
        call("t2", "place_on_canvas", {
          kind: "note",
          title: "Q3 risks, shorter",
          text: "Supply chain.",
          near: "B3",
        })
      ),
      { role: "assistant", content: "That's Priya's block, so I've put my version next to it." },
    ];
    await runAgentTurn({
      agent: MOE,
      question: "Make Q3 risks shorter",
      depth: "quick",
      ledger,
      canvas: place,
      canvasBoard: board,
    });
    expect(ledger.entries.map((e) => [e.tool, e.outcome])).toEqual([
      ["change_on_canvas", "refused"],
      ["place_on_canvas", "done"],
    ]);
    const replies = calls.flatMap((c) =>
      c.messages.filter((m) => m.role === "tool").map((m) => String(m.content))
    );
    expect(replies[0]).toContain("B3 is Priya's block, shared with the analyst");
    expect(sent.find((e) => e.type === "canvas:block-spawned")).toMatchObject({
      geometry: { nearBlockId: "p1" },
    });
    expect(sent.some((e) => e.type === "canvas:block-changed")).toBe(false);
  });
});

function round(...tool_calls: { id: string; type: "function"; function: object }[]): Msg {
  return { role: "assistant", content: "", tool_calls } as Msg;
}
