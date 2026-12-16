// The live turn box (H6): the texts Moe read with their fills, the snapshot, the cap, the row and the live switch.
import { describe, expect, it } from "vitest";
import {
  TURN_BOX_LABEL,
  TURN_BOX_SEQ,
  segmentsOf,
  type LedgerEntry,
  type TurnBox,
} from "@simplesurface/shared";
import { setSnapshot, EMPTY_SNAPSHOT } from "../../moe-content/store.js";
import { MOE_REACH } from "../agent.js";
import { reachOf, renderReach, type MoeSituation } from "../situation.js";
import { memoryTraceStore } from "../trace.js";
import {
  briefingTexts,
  buildTurnBox,
  capBox,
  knewOf,
  reachText,
  turnBoxRow,
  turnBoxWanted,
  writeTurnBox,
} from "../turn-box.js";

const entry = (e: Partial<LedgerEntry> & Pick<LedgerEntry, "tool" | "outcome">): LedgerEntry => ({
  seq: 1,
  what: e.tool,
  ids: {},
  landed: e.outcome === "done",
  pass: "first",
  ...e,
});

const reach = reachOf({
  tools: ["search", "read", "place_on_canvas", "make_file", "generate_image"],
  has: (t) => t !== "generate_image",
  imageOn: false,
});

const situation = (blocks: Record<string, unknown>[] = []): MoeSituation =>
  ({
    self: { agent: "moe", tier: "casual", model: "deepseek", depth: "quick" },
    workspace: { id: "ws1", chatAnswers: 2 },
    screen: {
      canvasOpen: false,
      docPanelOpen: true,
      activeDocumentId: null,
      openTabs: 0,
      selection: { canvasBlocks: [], passages: 0 },
    },
    inventory: {
      files: [
        {
          documentId: "d1",
          name: "Supplier RFI.docx",
          format: "docx",
          addedAt: new Date(),
          readByMoe: true,
        },
      ],
      simpledoc: null,
      filesMade: [],
      openOffers: [],
      canvas: { blocks: blocks as never, board: "THE CANVAS\n- B1 note" },
      images: [{ id: "img-0000aaaa", alt: "A lighthouse", onCanvas: false, turn: 1 }],
    },
    reach,
    turn: { ledger: [], pass: "first" },
    limits: null,
  }) as unknown as MoeSituation;

const BRIEFING =
  'WORKSPACE BRIEFING\n\nFILES\n- "Supplier RFI.docx" · DOCX\n\nIMAGES\nPictures you drew.\n- img-0000aaaa · "A lighthouse" · not on the canvas · drawn in answer 1';

describe("what Moe knew", () => {
  it("fills MOE_REACH exactly as renderReach does, each tool's line marked with its key", () => {
    setSnapshot(EMPTY_SNAPSHOT);
    const t = reachText(MOE_REACH, reach);
    expect(t.text).toBe(renderReach(MOE_REACH, reach));
    const keys = t.fills.map((f) => f.key);
    expect(keys).toContain("prompt:reach.TOOL.search");
    expect(keys).toContain("prompt:reach.TOOL.make_file");
    expect(keys).toContain("prompt:reach.ABSENT");
    expect(keys).toContain("prompt:agent.CANNOT");
    // Each fill covers exactly the line it says (make_file's says only that it is offered, C4a).
    const make = t.fills.find((f) => f.key === "prompt:reach.TOOL.make_file")!;
    expect(t.text.slice(make.start, make.end)).toBe("- make_file: offered this turn.");
    const absent = t.fills.find((f) => f.key === "prompt:reach.ABSENT")!;
    expect(t.text.slice(absent.start, absent.end)).toMatch(/^- generate_image: /);
    expect(absent.source).toBe("reach.absent: generate_image (setting_off)");
    expect(t.fills.every((f) => f.exact)).toBe(true);
    // Cut at its fills, the text reads back whole.
    expect(
      segmentsOf(t.text, t.fills)
        .map((s) => s.text)
        .join("")
    ).toBe(t.text);
  });

  it("marks the situation's values in the briefing and keeps its IMAGES block on its own", () => {
    const knew = knewOf({ situation: situation(), reachTemplate: MOE_REACH, briefing: BRIEFING });
    const texts = briefingTexts(BRIEFING, knew.situation);
    const briefing = texts.find((t) => t.id === "briefing")!;
    const file = briefing.fills.find((f) => f.source === "inventory.files[0].name")!;
    expect(BRIEFING.slice(file.start, file.end)).toBe("Supplier RFI.docx");
    expect(file.exact).toBe(false);
    const images = texts.find((t) => t.id === "images")!;
    expect(images.key).toBe("prompt:briefing.IMAGES");
    expect(images.text.startsWith("IMAGES\n")).toBe(true);
    const id = images.fills.find((f) => f.source === "inventory.images[0].id")!;
    expect(images.text.slice(id.start, id.end)).toBe("img-0000aaaa");
    expect(briefing.fills.find((f) => f.source === "inventory.images[0].alt")?.key).toBe(
      "prompt:briefing.IMAGES"
    );
  });

  it("snapshots the situation without file contents, with earlier turns and what each did", () => {
    const did = [
      entry({ tool: "generate_image", outcome: "done", ids: { image: "img-0000aaaa" } }),
    ];
    const knew = knewOf({
      situation: situation(),
      history: [
        { role: "user", text: "Draw a lighthouse" },
        { role: "assistant", text: "Here it is.", did: { turn: 1, did, ended: "answered" } },
      ],
      reachTemplate: MOE_REACH,
      briefing: BRIEFING,
    });
    expect(knew.situation.inventory.files[0]).toEqual({
      documentId: "d1",
      name: "Supplier RFI.docx",
      format: "docx",
      readByMoe: true,
    });
    expect(knew.situation.history).toEqual({
      turnsKept: 1,
      earlier: [{ turn: 1, ask: "Draw a lighthouse", ended: "answered", did }],
    });
    expect(knew.situation.screen.canvasOpen).toBe(false);
  });
});

describe("the box", () => {
  const box = (blocks: Record<string, unknown>[] = []) =>
    buildTurnBox({
      content: { version: 7, draft: false },
      ask: "Put the two pictures on the canvas",
      knew: knewOf({ situation: situation(blocks), reachTemplate: MOE_REACH, briefing: BRIEFING }),
      ended: "answered",
      entries: [entry({ tool: "place_on_canvas", outcome: "refused" })],
      receipt: [],
    });

  it("holds the content version, the snapshot and the ledger", () => {
    const b = box();
    expect(b.content.version).toBe(7);
    expect(b.did.entries[0]!.outcome).toBe("refused");
    expect(b.knew?.texts.map((t) => t.id)).toEqual(["reach", "briefing", "images"]);
    expect(b.cut).toBeUndefined();
  });

  it("is capped: the canvas blocks' contents go first, and it says so", () => {
    const big = Array.from({ length: 60 }, (_, i) => ({
      id: `b${i}`,
      type: "table",
      x: i,
      y: 0,
      data: { rows: "x".repeat(4_000) },
    }));
    const b = box(big);
    expect(Buffer.byteLength(JSON.stringify(b))).toBeLessThanOrEqual(96 * 1024);
    expect(b.cut).toContain("canvas block contents");
    expect(b.knew!.situation.inventory.canvas.blocks[0]).toEqual({
      id: "b0",
      type: "table",
      x: 0,
      y: 0,
    });
  });

  it("cuts further when it must, never past the cap", () => {
    const b = capBox(box(), 2_000) as TurnBox;
    expect(Buffer.byteLength(JSON.stringify(b))).toBeLessThanOrEqual(6_000);
    expect(b.cut).toEqual(expect.arrayContaining(["marks", "canvas blocks"]));
  });

  it("is written as one row at seq 0, kind note, outside the record", async () => {
    const store = memoryTraceStore();
    const b = box();
    await writeTurnBox(
      store,
      turnBoxRow({
        runId: "r",
        roundId: "t",
        workspaceId: "w",
        startedAt: 1_000,
        endedAt: 4_500,
        box: b,
      })
    );
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({
      seq: TURN_BOX_SEQ,
      kind: "note",
      label: TURN_BOX_LABEL,
      ms: 3_500,
      output: { box: b },
    });
  });

  it("a failed write is one warning, never a throw", async () => {
    const warned: string[] = [];
    await writeTurnBox(
      { insert: async () => Promise.reject(new Error("db down")) },
      turnBoxRow({
        runId: "r",
        roundId: "t",
        workspaceId: "w",
        startedAt: 0,
        endedAt: 1,
        box: box(),
      }),
      { warn: (_o, msg) => warned.push(msg) }
    );
    expect(warned).toEqual(["moe.turn_box.write_failed"]);
  });
});

describe("where the box is kept", () => {
  it("everywhere but the live-named service; there, while setting:trace.turn_box_live is 1", () => {
    setSnapshot(EMPTY_SNAPSHOT);
    expect(turnBoxWanted({ K_SERVICE: "blitz-v3-api-preview" })).toBe(true);
    expect(turnBoxWanted({})).toBe(true);
    expect(turnBoxWanted({ K_SERVICE: "blitz-v3-api-staging" })).toBe(true);
    setSnapshot({
      version: 2,
      values: new Map<string, unknown>([["setting:trace.turn_box_live", 0]]),
      hashes: new Map<string, string>(),
    });
    expect(turnBoxWanted({ K_SERVICE: "blitz-v3-api-staging" })).toBe(false);
    expect(turnBoxWanted({ K_SERVICE: "blitz-v3-api-preview" })).toBe(true);
    setSnapshot(EMPTY_SNAPSHOT);
  });
});
