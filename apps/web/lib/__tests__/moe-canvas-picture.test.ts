// @vitest-environment jsdom
/**
 * H5: "Put on canvas" under a picture Moe drew puts it on the analyst's own canvas as the image block Moe's
 * place_on_canvas makes, with the analyst as its author, and shows the canvas.
 */
import { afterEach, describe, expect, it } from "vitest";
import { blockMadeByMoe, rectsOverlap, type CanvasBlock } from "@simplesurface/shared";
import { useCanvasStore } from "../canvas-store";
import { useWorkspaceStore } from "../workspace-store";
import { spawnBlock } from "../canvas-block-spawn-handler";
import { putPictureOnCanvas } from "../moe-canvas";

const WS = "11111111-1111-4111-8111-111111111111";
const PIC = {
  imageId: "00000000-0000-4000-8000-0000000000a1",
  alt: "A lighthouse",
  widthPx: 1536,
  heightPx: 1024,
};

afterEach(() => {
  useCanvasStore.setState({ workspaceId: null, blocks: [], me: null });
  useWorkspaceStore.setState({ canvasVisible: false });
});

describe("putPictureOnCanvas (H5)", () => {
  it("places the picture in the analyst's row, as theirs, and opens a closed canvas", () => {
    useCanvasStore.setState({ workspaceId: WS, blocks: [], me: "user-me", fetchStatus: "idle" });
    useWorkspaceStore.setState({ canvasVisible: false });
    const res = putPictureOnCanvas(PIC);
    expect(res.ok).toBe(true);
    const [block] = useCanvasStore.getState().blocks;
    expect(block).toMatchObject({
      type: "image",
      author: "user-me",
      width: 480,
      height: 320,
      data: {
        type: "image",
        imageId: PIC.imageId,
        gcsPath: `images/${WS}/${PIC.imageId}.png`,
        widthPx: 1536,
        heightPx: 1024,
        alt: "A lighthouse",
        source: "moe-generated",
      },
    });
    expect(useWorkspaceStore.getState().canvasVisible).toBe(true);
  });

  it("is the analyst's block: it carries no chat, so it shows no Moe chip (H7)", () => {
    useCanvasStore.setState({ workspaceId: WS, blocks: [], me: "user-me", fetchStatus: "ok" });
    putPictureOnCanvas(PIC);
    const [block] = useCanvasStore.getState().blocks;
    expect(blockMadeByMoe(block!)).toBe(false);
    expect(block!.data).not.toHaveProperty("sessionId");
  });

  it("waits while the canvas loads", () => {
    useCanvasStore.setState({ workspaceId: WS, blocks: [], fetchStatus: "loading" });
    expect(putPictureOnCanvas(PIC)).toEqual({ ok: false, reason: "loading" });
    expect(useCanvasStore.getState().blocks).toEqual([]);
  });
});

describe("two pictures with the canvas closed land apart (H7)", () => {
  const spawned = (blockId: string) => ({
    blockId,
    blockType: "image" as const,
    title: "A lighthouse",
    content: {
      imageId: PIC.imageId,
      gcsPath: `images/${WS}/${PIC.imageId}.png`,
      widthPx: 1024,
      heightPx: 1024,
      mimeType: "image/png",
      alt: "A lighthouse",
    },
    geometry: { x: 240, y: 240, width: 360, height: 360 },
    createdAt: "2026-10-30T10:00:00.000Z",
    sessionId: "run-1",
  });
  const apart = (blocks: readonly CanvasBlock[]) => {
    expect(blocks).toHaveLength(2);
    expect(rectsOverlap(blocks[0]!, blocks[1]!)).toBe(false);
  };

  it("Moe places both, as one round", () => {
    useCanvasStore.setState({ workspaceId: WS, blocks: [], fetchStatus: "ok" });
    useWorkspaceStore.setState({ canvasVisible: false });
    spawnBlock(spawned("p1"));
    spawnBlock(spawned("p2"));
    apart(useCanvasStore.getState().blocks);
  });

  it("the analyst puts both from under the answer", () => {
    useCanvasStore.setState({ workspaceId: WS, blocks: [], fetchStatus: "ok" });
    useWorkspaceStore.setState({ canvasVisible: false });
    putPictureOnCanvas(PIC);
    useWorkspaceStore.setState({ canvasVisible: false });
    putPictureOnCanvas(PIC);
    apart(useCanvasStore.getState().blocks);
  });

  it("Moe places one and the analyst puts the other", () => {
    useCanvasStore.setState({ workspaceId: WS, blocks: [], fetchStatus: "ok" });
    useWorkspaceStore.setState({ canvasVisible: false });
    spawnBlock(spawned("p1"));
    useWorkspaceStore.setState({ canvasVisible: false });
    putPictureOnCanvas(PIC);
    apart(useCanvasStore.getState().blocks);
  });
});
