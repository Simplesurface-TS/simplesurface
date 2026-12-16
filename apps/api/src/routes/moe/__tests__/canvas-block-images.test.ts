/**
 * Live, 17 Nov — a selected image block's picture goes to the image reader whichever way Moe was asked. These pin
 * which pictures are read, from where (never an address the browser wrote), and the limits they share with attached
 * images. No model is called: this only gathers the reader's inputs.
 */
import { describe, expect, it, vi } from "vitest";
import type { CanvasBlock, ImageBlockData } from "@simplesurface/shared";
import { ownStoragePath, selectedBlockImages } from "../canvas-block-images.js";

const WS = "00000000-0000-0000-0000-0000000000aa";
const IMG = "11111111-1111-4111-8111-111111111111";

const block = (id: string, data: Partial<ImageBlockData> | { type: "note" }): CanvasBlock =>
  ({
    id,
    type: data.type === "note" ? "note" : "image",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    data:
      data.type === "note"
        ? { type: "note", content: "n", category: "insight", collapsed: false }
        : { type: "image", gcsPath: "", widthPx: 10, heightPx: 10, ...data },
    tags: [],
    locked: false,
    createdAt: "2026-11-17T00:00:00.000Z",
    updatedAt: "2026-11-17T00:00:00.000Z",
  }) as CanvasBlock;

const PNG = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
const allowed = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function gather(
  blocks: CanvasBlock[],
  selectedIds: string[],
  over: { room?: number; max?: number } = {}
) {
  const readById = vi.fn(async (id: string) =>
    id === IMG ? { bytes: PNG, mimeType: "image/png" } : null
  );
  const readPath = vi.fn(async (p: string) => (p.endsWith(".png") ? PNG : null));
  return {
    readById,
    readPath,
    result: selectedBlockImages({
      blocks,
      selectedIds,
      workspaceId: WS,
      room: over.room ?? 5,
      maxBase64Chars: over.max ?? 1000,
      allowedMediaTypes: allowed,
      readById,
      readPath,
    }),
  };
}

describe("the pictures of the selected image blocks", () => {
  it("reads an uploaded picture by its id, and a PDF cut-out from this workspace's own storage", async () => {
    const { result, readById, readPath } = gather(
      [
        block("up", { source: "user-upload", imageId: IMG }),
        block("pdf", { gcsPath: `workspaces/${WS}/extracts/p3.png` }),
        block("note", { type: "note" }),
      ],
      ["note", "up", "pdf"]
    );
    const { images, skipped } = await result;
    expect(images).toEqual([
      { blockId: "up", mediaType: "image/png", dataBase64: Buffer.from(PNG).toString("base64") },
      { blockId: "pdf", mediaType: "image/png", dataBase64: Buffer.from(PNG).toString("base64") },
    ]);
    expect(skipped).toEqual([]);
    expect(readById).toHaveBeenCalledWith(IMG);
    expect(readPath).toHaveBeenCalledWith(`workspaces/${WS}/extracts/p3.png`);
  });

  it("never reads a storage path outside this workspace's folders (block data is the browser's)", async () => {
    const { result, readPath } = gather(
      [
        block("other", { gcsPath: "workspaces/someone-else/x.png" }),
        block("climb", { gcsPath: `workspaces/${WS}/../other/x.png` }),
      ],
      ["other", "climb"]
    );
    const { images, skipped } = await result;
    expect(images).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(["unreadable", "unreadable"]);
    expect(readPath).not.toHaveBeenCalled();
    expect(ownStoragePath(`images/${WS}/a.png`, WS)).toBe(`images/${WS}/a.png`);
    expect(ownStoragePath("/etc/passwd", WS)).toBeNull();
  });

  it("shares the per-message image cap with the attachments, and skips a picture over the size limit", async () => {
    const blocks = [
      block("a", { source: "user-upload", imageId: IMG }),
      block("b", { source: "user-upload", imageId: IMG }),
    ];
    const capped = await gather(blocks, ["a", "b"], { room: 1 }).result;
    expect(capped.images.map((i) => i.blockId)).toEqual(["a"]);
    expect(capped.skipped).toEqual([{ blockId: "b", reason: "too_many" }]);

    const big = await gather(blocks, ["a"], { max: 4 }).result;
    expect(big.images).toEqual([]);
    expect(big.skipped).toEqual([{ blockId: "a", reason: "too_big" }]);
  });

  it("a picture that cannot be found is skipped, never failing the turn", async () => {
    const { result } = gather(
      [block("gone", { source: "user-upload", imageId: "22222222-2222-4222-8222-222222222222" })],
      ["gone", "gone"]
    );
    expect(await result).toEqual({
      images: [],
      skipped: [{ blockId: "gone", reason: "unreadable" }],
    });
  });
});
