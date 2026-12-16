// H6: "Make an eval from this turn": the case a turn's box makes, held to what the draft save checks.
import { describe, expect, it } from "vitest";
import type { TurnBox } from "@simplesurface/shared";
import "../../../moe-content/all-sites.js";
import { hardFailure, runContract } from "../../../moe-content/contract.js";
import { goldenSet } from "../sets/golden.js";
import { storedSetKey, storedSetSchema } from "../sets/index.js";
import { withCaseFrom } from "../turn-box-read.js";

const RUN = "3f6c1a52-8d0e-4b7a-9c11-2e5d7f9a0b13";
const ROUND = "9b2e4c71-0f3a-4d58-8e6b-7c1d2a3f4e50";

const box: TurnBox = {
  v: 1,
  content: { version: 41, draft: false },
  ask: "Put both pictures on the canvas",
  knew: {
    texts: [],
    situation: {
      self: { agent: "moe", tier: "casual", model: "deepseek", depth: "quick" },
      workspace: { id: "a3d2f1e0-1111-4222-8333-444455556666", chatAnswers: 1 },
      screen: {
        canvasOpen: false,
        docPanelOpen: true,
        activeDocumentId: null,
        openTabs: 1,
        selection: { canvasBlocks: [], passages: 0 },
      },
      inventory: {
        files: [
          {
            documentId: "b7c6d5e4-2222-4333-8444-555566667777",
            name: "Q3 plan.docx",
            format: "docx",
            readByMoe: true,
          },
        ],
        simpledoc: null,
        filesMade: [],
        openOffers: [],
        canvas: {
          blocks: [
            {
              id: "c1d2e3f4-3333-4444-8555-666677778888",
              type: "note",
              x: 40,
              y: 60,
              data: { text: "Check TCS figures" },
            },
          ],
          board: "",
        },
        images: [
          {
            id: "img-5f1e2d3c4b5a69788796a5b4c3d2e1f0",
            alt: "A lighthouse",
            onCanvas: false,
            turn: 1,
          },
          {
            id: "img-0a1b2c3d4e5f60718293a4b5c6d7e8f9",
            alt: "A harbour",
            onCanvas: false,
            turn: 1,
          },
        ],
      },
      reach: { offered: ["search", "place_on_canvas"], absent: [] },
      history: {
        turnsKept: 1,
        earlier: [
          {
            turn: 1,
            ask: "Draw two pictures",
            ended: "answered",
            did: [
              {
                seq: 1,
                tool: "generate_image",
                outcome: "done",
                what: "image",
                ids: { image: "img-5f1e2d3c4b5a69788796a5b4c3d2e1f0" },
                landed: true,
                pass: "first",
              },
            ],
          },
        ],
      },
      turn: { pass: "first" },
      limits: null,
    },
  },
  did: { ended: "answered", entries: [], receipt: [] },
};

describe("a case from a turn's box", () => {
  it("seeds the canvas and screen, keeps pictures and earlier turns, and passes the draft save's contract", () => {
    const { set, caseId } = withCaseFrom(goldenSet, box, { runId: RUN, roundId: ROUND });
    expect(caseId).toBe("turn-9b2e4c71");
    const made = set.cases.at(-1)!;
    expect(made.seed).toMatchObject({
      canvas: {
        open: false,
        blocks: [{ id: "c1d2e3f4-3333-4444-8555-666677778888", type: "note" }],
      },
      screen: { docPanelOpen: true },
      from: { runId: RUN, roundId: ROUND, contentVersion: 41 },
      files: [{ name: "Q3 plan.docx", format: "docx" }],
    });
    expect(made.seed?.history?.[0]?.did).toHaveLength(1);
    expect(set.cases.slice(0, -1)).toEqual(goldenSet.cases);
    expect(storedSetSchema(goldenSet.id).safeParse(set).success).toBe(true);
    const tests = runContract(storedSetKey(goldenSet.id), set, { def: goldenSet });
    expect(hardFailure(tests)).toBeNull();
  });

  it("a turn that ended before its situation was read still makes a case: its ask, no seed but where it came from", () => {
    const { set } = withCaseFrom(goldenSet, { ...box, knew: null }, { runId: RUN, roundId: ROUND });
    const made = set.cases.at(-1)!;
    expect(made.seed).toEqual({ from: { runId: RUN, roundId: ROUND, contentVersion: 41 } });
    expect(storedSetSchema(goldenSet.id).safeParse(set).success).toBe(true);
  });
});
