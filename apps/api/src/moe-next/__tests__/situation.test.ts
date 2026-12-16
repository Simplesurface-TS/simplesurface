/**
 * H3: Moe's situational record. Built by code once per turn from one canvas read and the briefing; what the turn
 * offers, what it doesn't and why; MOE_REACH filled from it; refreshed before the correction so the correction sees
 * what the turn did; and the run takes its tools, board and limits from it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasBlock } from "@simplesurface/shared";
import { REACH_TOOL_PLACEHOLDERS, reachToolKey } from "@simplesurface/shared";
import type { CallOpts, CallResult } from "../llm.js";

const calls: CallOpts[] = [];
const reply = vi.hoisted(() => ({ text: "An answer with nothing to cite." }));
vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    return {
      message: { role: "assistant", content: reply.text },
      finish: "stop",
      host: "fireworks",
      model: o.model,
      ms: 1,
      inTok: 10,
      cachedTok: 0,
      outTok: 5,
      thinkTok: 0,
      usd: 0.0001,
    } satisfies CallResult;
  }),
  chatJSON: vi.fn(async () => ({ data: { results: [], replacements: [] }, calls: [] })),
}));

import "../../moe-content/all-sites.js";
import { MOE, moeReach } from "../agent.js";
import type { BriefingInput } from "../briefing.js";
import { newTurnLedger } from "../ledger.js";
import { runAgentTurn } from "../run.js";
import {
  reachOf,
  renderReach,
  situationBuilder,
  withoutImageIds,
  type GatheredBriefing,
} from "../situation.js";
import { formatBriefing } from "../briefing.js";
import { placeOnCanvas } from "../canvas.js";
import { runTool, type Activity, type ToolCtx } from "../tools.js";
import { newEvidence } from "../evidence.js";
import { registeredDefaults } from "../../moe-content/store.js";

const input = (over: Partial<BriefingInput> = {}): BriefingInput => ({
  files: [],
  report: null,
  lastAddedTo: null,
  lastFiledAt: null,
  attention: null,
  canvas: { open: false, blockCount: 0, titles: [] },
  thread: { exploring: false, answers: 1, nudges: [], questionPending: null },
  ...over,
});

const FACTS = { canvasOpen: false, docPanelOpen: false, activeDocumentId: null, openTabs: [] };
const SELF = { agent: "moe", tier: "casual", model: MOE.model, depth: "standard" } as const;

function fixture(opts: { canvasOpen: boolean }) {
  let briefings = 0;
  const reports = [null, { documentId: "d1", title: "Pet food", aim: null, words: 120, parts: [] }];
  const canvasReads: number[] = [];
  const builder = situationBuilder<GatheredBriefing>({
    workspaceId: "w1",
    facts: { ...FACTS, canvasOpen: opts.canvasOpen },
    selection: { canvasBlocks: [], passages: 0 },
    readCanvas: async () => {
      canvasReads.push(1);
      return [] as CanvasBlock[];
    },
    readBriefing: async (canvas) => {
      await canvas;
      const report = reports[Math.min(briefings++, 1)] as BriefingInput["report"];
      return { input: input({ report }), text: report ? "REPORT filed" : "REPORT none" };
    },
  });
  return { builder, canvasReads, briefings: () => briefings };
}

describe("the situation builder", () => {
  it("with the canvas closed and drawing off: the canvas tools are still offered; only drawing is absent", async () => {
    const { builder, canvasReads } = fixture({ canvasOpen: false });
    const s = await builder.build(SELF, {
      tools: MOE.tools,
      has: () => true,
      imageOn: false,
      ledger: newTurnLedger(),
    });
    // A block placed while the canvas is closed is there when the analyst opens it: Moe never denies the tools.
    expect(s.reach.offered).toEqual(
      expect.arrayContaining(["place_on_canvas", "change_on_canvas"])
    );
    expect(s.reach.absent).toEqual([{ tool: "generate_image", why: "setting_off" }]);
    expect(s.reach.offered).not.toContain("generate_image");
    expect(s.screen.canvasOpen).toBe(false);
    // One canvas read for the turn: the briefing takes it, it doesn't read its own.
    expect(canvasReads).toHaveLength(1);

    const reach = renderReach(moeReach(), s.reach);
    expect(reach).toMatch(
      /^- place_on_canvas: the workspace canvas, whether or not it holds blocks/m
    );
    expect(reach).toMatch(/^- change_on_canvas: /m);
    // No absent line for the canvas; drawing's says why, never that the tool doesn't exist.
    expect(reach).not.toContain("the canvas is closed");
    expect(reach).not.toMatch(/^- generate_image: a picture/m);
    expect(reach).toMatch(/^- generate_image: switched off for now/m);
    // What Moe can't do is there, and the plain not-yet line.
    expect(reach).toContain("- You cannot send or share files.");
    expect(reach).toContain(`say "I can't do that yet"`);
  });

  it("offers the canvas tools whatever the app says; a run with no canvas shell has none, and names none absent", () => {
    for (const canvasOpen of [true, false, null])
      expect(reachOf({ tools: MOE.tools, has: () => true }).offered, String(canvasOpen)).toEqual(
        expect.arrayContaining(["place_on_canvas", "change_on_canvas"])
      );
    const helper = reachOf({
      tools: MOE.tools,
      has: (t) => t !== "place_on_canvas" && t !== "change_on_canvas",
    });
    expect(helper.offered).not.toContain("place_on_canvas");
    expect(helper.absent.map((a) => a.tool)).not.toContain("place_on_canvas");
    expect(helper.absent.map((a) => a.why)).not.toContain("no_canvas");
  });

  it("a block placed while the canvas is closed lands, and Moe hears it shows when the canvas is opened", async () => {
    const place = async () => ({ ok: true as const, blockId: "b1", ref: "B1" });
    const open = await placeOnCanvas(
      { kind: "note", text: "Two makers lead." },
      newEvidence(),
      place
    );
    expect(open.placed?.blockId).toBe("b1");
    expect(open.text).not.toContain("The canvas is closed");
    const closed = await placeOnCanvas(
      { kind: "note", text: "Two makers lead." },
      newEvidence(),
      place,
      true
    );
    expect(closed.placed?.blockId).toBe("b1");
    expect(closed.text).toMatch(/^Placed a note block on the canvas as B1\./);
    expect(closed.text).toContain(
      "The block is on the canvas, and the page opens the canvas to show it."
    );
  });

  it("refresh: a filing in the first pass shows in the correction's inventory", async () => {
    const { builder, canvasReads } = fixture({ canvasOpen: true });
    const ledger = newTurnLedger();
    const first = await builder.build(SELF, { tools: MOE.tools, has: () => true, ledger });
    expect(first.inventory.simpledoc).toBeNull();
    expect((await builder.briefing())?.text).toBe("REPORT none");
    ledger.append(
      {
        tool: "put_in_report",
        outcome: "done",
        what: "answer",
        ids: { filing: "f1" },
        landed: true,
      },
      "first"
    );
    const fix = await builder.refresh({ depth: "quick" }, "correction");
    expect(fix.inventory.simpledoc?.title).toBe("Pet food");
    expect((await builder.briefing())?.text).toBe("REPORT filed");
    expect(fix.turn.pass).toBe("correction");
    expect(fix.turn.ledger.map((e) => e.tool)).toEqual(["put_in_report"]);
    expect(fix.self.depth).toBe("quick");
    expect(canvasReads).toHaveLength(2);
  });

  it("the run takes its tools, its board and its limits from the situation", async () => {
    calls.length = 0;
    const { builder } = fixture({ canvasOpen: false });
    const s = await builder.build(SELF, {
      tools: MOE.tools,
      has: () => true,
      imageOn: false,
      board: { text: () => "THE CANVAS (blocks on it: 1). fixture board" },
      ledger: newTurnLedger(),
    });
    await runAgentTurn({
      agent: MOE,
      question: "How big is the Indian pet food market?",
      depth: "standard",
      situation: s,
      // The canvas is closed: its tools are still offered; drawing is off, so generate_image is not.
      canvas: async () => ({ ok: true, blockId: "b1" }) as never,
      canvasBoard: {
        text: () => "a board the run must not read",
        typeOf: () => null,
        change: async () => ({ ok: false, message: "" }),
      },
    });
    const offered = (calls[0]!.tools ?? []).map((t) => t.function.name);
    expect(offered).toEqual(expect.arrayContaining(["place_on_canvas", "change_on_canvas"]));
    expect(offered).not.toContain("generate_image");
    // The reach heads the turn's own message (agent.ts turnContext), never the system prompt.
    const system = String(calls[0]!.messages[0]!.content);
    expect(system).not.toContain("WHAT YOU CAN DO");
    const user = String(calls[0]!.messages.at(-1)!.content);
    expect(user).toMatch(/^- place_on_canvas: the workspace canvas/m);
    expect(user).toMatch(/^- generate_image: switched off for now/m);
    expect(user).toContain("fixture board");
    expect(user).not.toContain("a board the run must not read");
    expect(s.limits).toMatchObject({ rounds: expect.any(Number), roundsLeft: expect.any(Number) });
  });
});

describe("picture ids stay out of the answer", () => {
  const ID = "9ed9fb81-6e23-4617-b075-146f9786e9b9";

  it("the briefing tells Moe an id is for its tools, never for the answer", () => {
    const text = formatBriefing(
      input({ images: [{ id: ID, alt: "A heat pump", onCanvas: false, turn: 1 }] })
    );
    expect(text).toContain(`- ${ID} · "A heat pump"`);
    expect(text).toContain("Each id is for your tools only: never write an id in your answer");
  });

  it("code takes out an exact id of this chat, with a bracket around it, and leaves other text alone", () => {
    expect(withoutImageIds(`It shows a unit with a circular fan grille [i${ID}].`, [ID])).toBe(
      "It shows a unit with a circular fan grille."
    );
    expect(withoutImageIds(`See [${ID}] and (${ID}), or ${ID} itself.`, [ID])).toBe(
      "See and, or itself."
    );
    // Citations and anything that is not one of the chat's ids stay.
    const kept = "The market is USD 4.2 billion [S1.2] [img-other].";
    expect(withoutImageIds(kept, [ID])).toBe(kept);
  });

  it("the run's answer comes back without the id, for a picture in the briefing or drawn this turn", async () => {
    const { builder } = fixture({ canvasOpen: true });
    const ledger = newTurnLedger();
    ledger.append(
      {
        tool: "generate_image",
        outcome: "done",
        what: "image",
        ids: { image: "aaaabbbb-cccc-dddd-eeee-ffff00001111" },
        landed: true,
      },
      "first"
    );
    const s = await builder.build(SELF, { tools: MOE.tools, has: () => true, ledger });
    s.inventory = {
      ...s.inventory,
      images: [{ id: ID, alt: "A heat pump", onCanvas: false, turn: 1 }],
    };
    reply.text = `Yes: a heat pump with a circular fan grille [i${ID}], and a second one [aaaabbbb-cccc-dddd-eeee-ffff00001111].`;
    try {
      const turn = await runAgentTurn({
        agent: MOE,
        question: "Did you draw anything earlier?",
        depth: "quick",
        situation: s,
      });
      expect(turn.answer).toBe("Yes: a heat pump with a circular fan grille, and a second one.");
    } finally {
      reply.text = "An answer with nothing to cite.";
    }
  });
});

describe("a call to a tool the turn did not offer", () => {
  it("is refused on the ledger and on the strip, and Moe hears it isn't offered, not that it doesn't exist", async () => {
    const lines: Omit<Activity, "at">[] = [];
    const ctx = {
      ev: newEvidence(),
      offered: new Set(["search", "place_on_canvas"]),
      activity: (a: Omit<Activity, "at">) => lines.push(a),
    } as unknown as ToolCtx;
    // The staging case: change_on_canvas called while it was withheld.
    const r = await runTool(
      "change_on_canvas",
      JSON.stringify({ action: "remove", ref: "B1" }),
      ctx
    );
    expect(r.entry).toMatchObject({ tool: "change_on_canvas", outcome: "refused", landed: false });
    expect(r.text).toContain("isn't offered on this turn");
    expect(r.text).not.toMatch(/There is no tool called/);
    expect(lines).toEqual([
      { kind: "note", text: "Changing the canvas isn't available this turn", line: "tool.refused" },
    ]);
  });
});

describe("parity: every tool Moe has gets a line", () => {
  it("has a prompt:reach.TOOL key, registered, for each tool in Moe's list", () => {
    for (const tool of MOE.tools) {
      expect(Object.keys(REACH_TOOL_PLACEHOLDERS), tool).toContain(tool);
      expect(registeredDefaults().has(reachToolKey(tool)), reachToolKey(tool)).toBe(true);
    }
  });
});

beforeEach(() => {
  calls.length = 0;
});
