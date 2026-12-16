/**
 * H4: every action confirmed, and Stop means stop (in the research loop, with a scripted model: no paid calls).
 *
 * - One guard before every side effect: Stop pressed between two acting calls of one round, and the second does not
 *   act (the simpledoc changes once, no block is placed); its entry is refused with the stopped reason.
 * - A placement the page reports skipped is `skipped`: the strip says it was not made, Moe hears so, and "[Moe did]"
 *   leaves it out. One with no word from the page stays `pending`, never in a done line.
 * - A turn whose deadline hit after Moe wrote a long draft keeps the draft as its answer, with the honest line.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LedgerEntry } from "@simplesurface/shared";
import type { CallOpts, CallResult, ReplyMsg as Msg } from "../llm.js";
import type { CanvasPlacement, PageWord } from "../canvas.js";

const calls: CallOpts[] = [];
let script: (Msg | ((o: CallOpts) => Promise<Msg>))[] = [];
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
vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    const next = script.shift() ?? { role: "assistant", content: "Done." };
    return result(typeof next === "function" ? await next(o) : next, o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ role: "assistant", content: "{}" }, o.model)],
  })),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import { newTurnLedger } from "../ledger.js";
import { createTurnGuard, TurnStopped } from "../turn-guard.js";
import { earlierHistory, ledgerCallRecord } from "../history-did.js";
import { stoppedReceipt } from "../receipt.js";

const call = (id: string, name: string, args: Record<string, unknown>) => ({
  id,
  type: "function" as const,
  function: { name, arguments: JSON.stringify(args) },
});
const NOTE = { kind: "note", title: "Q3", text: "Margins fell." };

beforeEach(() => {
  calls.length = 0;
  script = [];
});

describe("the turn's one guard", () => {
  it("lets a turn act while it owns the chat, and stops it for good once Stop lands", async () => {
    const stop = new AbortController();
    let owns: boolean | null = true;
    const guard = createTurnGuard({ signal: stop.signal, owns: async () => owns });
    await expect(guard()).resolves.toBeUndefined();
    // The row cannot be read: the turn goes on (the write-time owner checks stay).
    owns = null;
    await expect(guard()).resolves.toBeUndefined();
    // Another turn took the chat (Stop, then send).
    owns = false;
    await expect(guard()).rejects.toBeInstanceOf(TurnStopped);
    // Once stopped, always stopped.
    owns = true;
    await expect(guard()).rejects.toBeInstanceOf(TurnStopped);
  });

  it("sees a Stop that lands while it reads the row", async () => {
    const stop = new AbortController();
    const guard = createTurnGuard({
      signal: stop.signal,
      owns: async () => {
        stop.abort();
        return true;
      },
    });
    await expect(guard()).rejects.toBeInstanceOf(TurnStopped);
  });
});

describe("Stop between two acting calls of one round", () => {
  it("the second call does not act: the simpledoc changes once, no block is placed, its entry is refused (stopped)", async () => {
    const stop = new AbortController();
    let reads = 0;
    // The first call's row read answers at once; the second's a moment later, after the Stop.
    const guard = createTurnGuard({
      signal: stop.signal,
      owns: async () => {
        if (++reads > 1) await new Promise((r) => setTimeout(r, 20));
        return true;
      },
    });
    const edits: unknown[] = [];
    const placed: CanvasPlacement[] = [];
    script = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          call("c1", "edit_simpledoc", {
            ops: [{ op: "replace", id: "b1", markdown: "Shorter." }],
          }),
          call("c2", "place_on_canvas", NOTE),
        ],
      },
    ];
    const ledger = newTurnLedger();
    const activity: string[] = [];
    await expect(
      runAgentTurn({
        agent: MOE,
        question: "Shorten the intro and put a note on the canvas",
        depth: "quick",
        ledger,
        guard,
        signal: stop.signal,
        editSimpledoc: async (args) => {
          edits.push(args);
          // The analyst presses Stop while this edit is written.
          stop.abort();
          return { text: "Rewrote the intro.", filingId: "f1" };
        },
        canvas: async (p) => {
          placed.push(p);
          return { ok: true, blockId: "blk-1" };
        },
        onActivity: (a) => activity.push(a.text),
      })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(edits).toHaveLength(1);
    expect(placed).toEqual([]);
    expect(ledger.entries.map((e) => [e.tool, e.outcome, e.reason ?? null])).toEqual([
      ["edit_simpledoc", "done", null],
      ["place_on_canvas", "refused", "stopped"],
    ]);
    expect(activity.some((t) => t.startsWith("Placed on the canvas"))).toBe(false);
    // The stopped turn's receipt says what landed before the Stop, from the ledger.
    expect(stoppedReceipt(ledger.entries)).toBe(
      "Stopped. Done before the stop: Changed the simpledoc"
    );
  });

  it("a turn stopped before anything landed says so", () => {
    const ledger = newTurnLedger();
    ledger.append(
      {
        tool: "place_on_canvas",
        outcome: "refused",
        what: "stopped",
        ids: {},
        landed: false,
        reason: "stopped",
      },
      "first"
    );
    expect(stoppedReceipt(ledger.entries)).toBe("Stopped before Moe changed anything");
  });
});

/** One placement in one round, the page's word on it as given, then the answer. */
async function placeWith(page: PageWord) {
  script = [
    { role: "assistant", content: "", tool_calls: [call("c1", "place_on_canvas", NOTE)] },
    { role: "assistant", content: "Here is the note." },
  ];
  const ledger = newTurnLedger();
  const activity: { text: string; line?: string }[] = [];
  await runAgentTurn({
    agent: MOE,
    question: "Put a note on the canvas",
    depth: "quick",
    ledger,
    canvas: async () => ({ ok: true, blockId: "blk-1", page }),
    onActivity: (a) => activity.push({ text: a.text, ...(a.line ? { line: a.line } : {}) }),
  });
  const toolMsg = calls[1]!.messages.find((m) => m.role === "tool")!.content as string;
  return { entry: ledger.entries[0]!, activity, toolMsg, entries: ledger.entries };
}

/** "[Moe did: …]" in front of that answer, as the next turn reads it (or nothing). */
const didLine = (entries: readonly LedgerEntry[]) =>
  earlierHistory([
    { role: "user", segments: [{ type: "text", text: "Put a note on the canvas" }] },
    {
      role: "assistant",
      segments: [{ type: "text", text: "Here is the note." }],
      toolCalls: [ledgerCallRecord("r1", { ended: "answered", entries: [...entries] })],
    },
  ] as never)[1]!.text;

describe("the page confirms canvas actions", () => {
  it("applied: done, the receipt says placed, and [Moe did] lists it", async () => {
    const { entry, activity, entries } = await placeWith({ confirm: "blk-1", said: "applied" });
    expect(entry).toMatchObject({ outcome: "done", landed: true, ids: { confirm: "blk-1" } });
    expect(activity.map((a) => a.text)).toContain("Placed on the canvas: a note");
    expect(didLine(entries)).toContain("[Moe did: Placed on the canvas: a note]");
  });

  it("skipped: the strip says not made, Moe hears so, and [Moe did] leaves it out", async () => {
    const { entry, activity, toolMsg, entries } = await placeWith({
      confirm: "blk-1",
      said: "skipped",
      why: "refused",
    });
    expect(entry).toMatchObject({ outcome: "skipped", landed: false, reason: "refused" });
    expect(activity).toContainEqual({
      text: "Not placed on the canvas: a note",
      line: "canvas.skipped",
    });
    expect(activity.some((a) => a.text.startsWith("Placed on the canvas"))).toBe(false);
    expect(toolMsg).toMatch(/^Not made: the analyst's canvas did not take this/);
    expect(didLine(entries)).not.toContain("Moe did");
  });

  it("no word from the page: pending, recorded as such, and never in a done line", async () => {
    const { entry, activity, toolMsg, entries } = await placeWith({ confirm: "blk-1", said: null });
    expect(entry).toMatchObject({ outcome: "pending", ids: { confirm: "blk-1" } });
    expect(activity.some((a) => a.text.startsWith("Placed on the canvas"))).toBe(false);
    expect(toolMsg).toContain("The analyst's page has not confirmed it yet.");
    expect(didLine(entries)).not.toContain("Moe did");
    expect(stoppedReceipt(entries)).toBe("Stopped before Moe changed anything");
  });

  it("a word that comes later in the turn settles the pending entry; a report never revives a refused one", () => {
    const ledger = newTurnLedger();
    const pending = ledger.append(
      {
        tool: "change_on_canvas",
        outcome: "pending",
        what: "edit note",
        kind: "note",
        ids: { confirm: "b1#1" },
        landed: false,
      },
      "first"
    );
    const refused = ledger.append(
      {
        tool: "place_on_canvas",
        outcome: "refused",
        what: "stopped",
        ids: {},
        landed: false,
        reason: "stopped",
      },
      "first"
    );
    expect(
      ledger.settle(pending.seq, { outcome: "skipped", landed: false, reason: "changed" })
    ).toMatchObject({
      outcome: "skipped",
      reason: "changed",
    });
    expect(ledger.settle(pending.seq, { outcome: "done", landed: true })).toBeNull();
    expect(ledger.settle(refused.seq, { outcome: "done", landed: true })).toBeNull();
    expect(ledger.entries.map((e) => e.outcome)).toEqual(["skipped", "refused"]);
  });
});

describe("a turn that hits its deadline after a long write", () => {
  const DRAFT =
    `${"Margins fell in Q3 because input costs rose faster than prices. ".repeat(14)}`.trim();

  it("keeps the draft as its answer, with the honest line, instead of throwing it away", async () => {
    const stop = new AbortController();
    let deadline = false;
    script = [
      // The long answer, written beside a last tool call.
      {
        role: "assistant",
        content: DRAFT,
        tool_calls: [call("c1", "calculate", { expression: "1+1" })],
      },
      // The deadline hits while the next call is out.
      async () => {
        deadline = true;
        stop.abort();
        const e = new Error("The run was stopped.");
        e.name = "AbortError";
        throw e;
      },
    ];
    const activity: string[] = [];
    const turn = await runAgentTurn({
      agent: MOE,
      question: "Why did margins fall?",
      depth: "quick",
      signal: stop.signal,
      deadlineHit: () => deadline,
      onActivity: (a) => activity.push(a.text),
    });
    expect(turn.stats.outOfTime).toBe(true);
    expect(turn.answer.startsWith(DRAFT)).toBe(true);
    expect(turn.answer).toContain(
      "Moe ran out of time, so this answer wasn't checked against its sources."
    );
    expect(activity).toContain(
      "Moe ran out of time, so this answer wasn't checked against its sources."
    );
  });

  it("an analyst's Stop keeps nothing: the turn ends stopped", async () => {
    const stop = new AbortController();
    script = [
      {
        role: "assistant",
        content: DRAFT,
        tool_calls: [call("c1", "calculate", { expression: "1+1" })],
      },
      async () => {
        stop.abort();
        const e = new Error("The run was stopped.");
        e.name = "AbortError";
        throw e;
      },
    ];
    await expect(
      runAgentTurn({
        agent: MOE,
        question: "Why did margins fall?",
        depth: "quick",
        signal: stop.signal,
        deadlineHit: () => false,
      })
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("a write that gives no answer keeps the draft written with the last step", async () => {
    script = [
      {
        role: "assistant",
        content: DRAFT,
        tool_calls: [call("c1", "calculate", { expression: "1+1" })],
      },
    ];
    // Every later call (the rounds left and the forced write) answers with nothing.
    for (let i = 0; i < 12; i++) script.push({ role: "assistant", content: "" });
    const turn = await runAgentTurn({
      agent: MOE,
      question: "Why did margins fall?",
      depth: "quick",
      budget: { rounds: 1, searches: 1, reads: 1, minutes: 5 },
    });
    expect(turn.answer.startsWith(DRAFT.slice(0, 200))).toBe(true);
  });
});
