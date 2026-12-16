/**
 * The pictures in the canvas blocks a message points at, for the image reader (moe-next/vision.ts).
 *
 * Live, 17 Nov: the two ways to ask Moe about an image block behaved differently. The block's own Ask Moe button
 * fetched the picture in the browser and sent it as an attachment, so the image reader read it; "Ask Moe about 1 block"
 * on the canvas sent only the block, and Moe saw "[Image: image.png] (1024×1024px)". Now the server reads the picture
 * of every selected image block itself, whichever way the question came, and it goes to the image reader with the
 * attached images: the same reading, the same limits (images per message, bytes per image) and the same charge.
 *
 * Block data is written by the browser, so nothing in it is trusted as an address: an uploaded picture is found by its
 * id in the `images` table under the asker's own access (row-level security), and an older picture cut from a PDF is
 * read only from this workspace's own storage folders.
 */
import type { CanvasBlock, ImageBlockData } from "@simplesurface/shared";
import type { ImageInput } from "../../moe-next/vision.js";

/** What one picture read gives back. */
export interface BlockPicture {
  bytes: Uint8Array;
  mimeType: string;
}

export type SkippedBlockImage = {
  blockId: string;
  reason: "too_many" | "too_big" | "unreadable";
};

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A PDF cut-out's storage path, only when it lies in this workspace's own folders; else null. */
export function ownStoragePath(gcsPath: unknown, workspaceId: string): string | null {
  if (typeof gcsPath !== "string" || !gcsPath) return null;
  if (gcsPath.includes("..") || gcsPath.includes("\\") || gcsPath.startsWith("/")) return null;
  const ok = [`workspaces/${workspaceId}/`, `images/${workspaceId}/`].some((p) =>
    gcsPath.startsWith(p)
  );
  return ok ? gcsPath : null;
}

/**
 * The selected image blocks' pictures, in the order given, as image-reader inputs: at most `room` of them, each at
 * most `maxBase64Chars` once encoded and of a kind the reader takes. The rest come back as skipped, with why.
 */
export async function selectedBlockImages(input: {
  blocks: readonly CanvasBlock[];
  selectedIds: readonly string[];
  workspaceId: string;
  /** How many more images this message may carry (the per-message cap less what was attached). */
  room: number;
  maxBase64Chars: number;
  allowedMediaTypes: ReadonlySet<string>;
  /** An uploaded picture by its `images` id, under the asker's access; null when not found. */
  readById: (imageId: string) => Promise<BlockPicture | null>;
  /** A stored file by its path; null when not found. */
  readPath: (path: string) => Promise<Uint8Array | null>;
}): Promise<{ images: (ImageInput & { blockId: string })[]; skipped: SkippedBlockImage[] }> {
  const images: (ImageInput & { blockId: string })[] = [];
  const skipped: SkippedBlockImage[] = [];
  const byId = new Map(input.blocks.map((b) => [b.id, b]));
  const seen = new Set<string>();
  for (const blockId of input.selectedIds) {
    if (seen.has(blockId)) continue;
    seen.add(blockId);
    const block = byId.get(blockId);
    if (!block || block.data.type !== "image") continue;
    if (images.length >= input.room) {
      skipped.push({ blockId, reason: "too_many" });
      continue;
    }
    const data = block.data as ImageBlockData;
    let picture: BlockPicture | null = null;
    try {
      const source = data.source ?? "pdf-extract";
      if (source !== "pdf-extract" && typeof data.imageId === "string" && UUID.test(data.imageId)) {
        picture = await input.readById(data.imageId.toLowerCase());
      } else {
        const path = ownStoragePath(data.gcsPath, input.workspaceId);
        const ext = path?.split(".").pop()?.toLowerCase() ?? "";
        const bytes = path && MIME_BY_EXT[ext] ? await input.readPath(path) : null;
        picture = bytes ? { bytes, mimeType: MIME_BY_EXT[ext]! } : null;
      }
    } catch {
      picture = null;
    }
    if (!picture || !picture.bytes.length || !input.allowedMediaTypes.has(picture.mimeType)) {
      skipped.push({ blockId, reason: "unreadable" });
      continue;
    }
    const dataBase64 = Buffer.from(picture.bytes).toString("base64");
    if (dataBase64.length > input.maxBase64Chars) {
      skipped.push({ blockId, reason: "too_big" });
      continue;
    }
    images.push({ blockId, mediaType: picture.mimeType, dataBase64 });
  }
  return { images, skipped };
}
