/**
 * H5: a picture of this chat goes on the canvas with place_on_canvas (kind image, by its id from the briefing's list of
 * pictures). The engine refuses an id that is not a picture of this chat, and keeps the drawing's rule for a picture
 * drawn this turn; the shell reads the stored picture and makes the image block generate_image makes.
 */
import { describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

vi.mock("../../../db/moe-spawn-artifacts.js", () => ({
  insertSpawnArtifact: vi.fn(async () => undefined),
  listSpawnArtifactsByRun: vi.fn(async () => []),
}));

import { createCanvasTools, type ReadPicture } from "../canvas-placement.js";
import {
  placeOnCanvas,
  type ChatPictures,
  type CanvasPlacement,
} from "../../../moe-next/canvas.js";
import { newEvidence } from "../../../moe-next/evidence.js";
import { runTool, type ToolCtx } from "../../../moe-next/tools.js";

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const PIC = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";

function context(sent: Record<string, unknown>[]): ToolExecutionContext {
  return {
    logger: silent,
    userId: "user-1",
    workspaceId: "ws-1",
    sessionId: "run-1",
    requestId: "req-1",
    state: {},
    services: {
      send: (e: Record<string, unknown>) => sent.push(e),
      getAssistantSequenceNum: () => 4,
    },
  } as ToolExecutionContext;
}

const stored: ReadPicture = async (id) =>
  id === PIC
    ? { gcsPath: `images/ws-1/${PIC}.png`, widthPx: 1536, heightPx: 1024, mimeType: "image/png" }
    : null;

const pictures: ChatPictures = new Map([[PIC, { alt: "A lighthouse at dusk" }]]);

describe("place_on_canvas with a picture of this chat (H5)", () => {
  it("places the stored picture as an image block, sized to it", async () => {
    const sent: Record<string, unknown>[] = [];
    const { place } = createCanvasTools(context(sent), { readPicture: stored });
    const res = await placeOnCanvas(
      { kind: "image", imageId: PIC },
      newEvidence(),
      place,
      false,
      pictures
    );
    expect(res.placed).toMatchObject({
      kind: "image",
      imageId: PIC,
      title: "A lighthouse at dusk",
    });
    expect(res.text).toMatch(/^Placed an image block "A lighthouse at dusk" on the canvas/);
    const frame = sent.find((e) => e.type === "canvas:block-spawned")!;
    expect(frame).toMatchObject({
      blockType: "image",
      title: "A lighthouse at dusk",
      content: {
        imageId: PIC,
        gcsPath: `images/ws-1/${PIC}.png`,
        widthPx: 1536,
        heightPx: 1024,
        alt: "A lighthouse at dusk",
        source: "moe-generated",
      },
      geometry: { width: 480, height: 320 },
    });
  });

  it("refuses an id that is not a picture of this chat, and places nothing", async () => {
    const place = vi.fn<(p: CanvasPlacement) => Promise<never>>();
    const res = await placeOnCanvas(
      { kind: "image", imageId: OTHER },
      newEvidence(),
      place,
      false,
      pictures
    );
    expect(res.placed).toBeUndefined();
    expect(res.text).toContain("is not a picture of this chat");
    expect(place).not.toHaveBeenCalled();
    const none = await placeOnCanvas({ kind: "image" }, newEvidence(), place, false, pictures);
    expect(none.text).toContain("needs `imageId`");
  });

  it("keeps the drawing's rule for a picture drawn this turn: never twice, never past a chat-only drawing", async () => {
    const place = vi.fn<(p: CanvasPlacement) => Promise<never>>();
    const onCanvas = await placeOnCanvas(
      { kind: "image", imageId: PIC },
      newEvidence(),
      place,
      false,
      new Map([[PIC, { alt: "", drawnNow: { onCanvas: true } }]])
    );
    expect(onCanvas.text).toContain("it is there already");
    const chatOnly = await placeOnCanvas(
      { kind: "image", imageId: PIC },
      newEvidence(),
      place,
      false,
      new Map([[PIC, { alt: "", drawnNow: { onCanvas: false } }]])
    );
    expect(chatOnly.text).toContain("stays in the chat");
    expect(place).not.toHaveBeenCalled();
  });

  it("says plainly when the stored picture is gone", async () => {
    const sent: Record<string, unknown>[] = [];
    const { place } = createCanvasTools(context(sent), { readPicture: async () => null });
    const res = await placeOnCanvas(
      { kind: "image", imageId: PIC },
      newEvidence(),
      place,
      false,
      pictures
    );
    expect(res.placed).toBeUndefined();
    expect(res.text).toContain("can no longer be found");
    expect(sent).toEqual([]);
  });

  it("records the placement in the ledger with the picture's id (the tool round)", async () => {
    const sent: Record<string, unknown>[] = [];
    const { place } = createCanvasTools(context(sent), { readPicture: stored });
    const ctx: ToolCtx = {
      ev: newEvidence(),
      spend: () => undefined,
      budget: { searches: 1, reads: 1 },
      used: { searches: 0, reads: 0 },
      activity: () => undefined,
      canvas: place,
      pictures: () => pictures,
    };
    const res = await runTool(
      "place_on_canvas",
      JSON.stringify({ kind: "image", imageId: PIC }),
      ctx
    );
    expect(res.entry).toMatchObject({
      tool: "place_on_canvas",
      kind: "image",
      outcome: "done",
      ids: { image: PIC },
    });
  });
});
