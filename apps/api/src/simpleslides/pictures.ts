/**
 * A deck's pictures (23 Nov: "Moe can put images in documents, importantly slides").
 *
 *   slot      a page shows a picture only in the kit's slot, `<figure class="ss-picture" data-picture="p_…">`, which the
 *             sanitiser keeps only when its id is a picture of this deck (assemble.ts). The model never writes an image:
 *             `img`, `svg` and `picture` are dropped with everything in them, and no `src` survives.
 *   bytes     every picture is decoded and drawn again here (sharp): turned upright, cut to at most PICTURE_MAX_SIDE a side,
 *             written as JPEG (PNG when it has see-through parts, a logo's), with no metadata at all (EXIF, GPS, ICC
 *             names). Stored once per deck, beside its kit, named by the SHA-256 of the bytes: every version of the deck
 *             names it, none copies it, and a copy or a move of the document carries it (carryPictures).
 *   showing   the server reads a deck's pictures and hands them out as data: URIs with the deck (withPictureSrcs); the
 *             frame's CSP stays `img-src data:`, so a sandboxed page never makes a request. (The other way, `img-src`
 *             opened to a route of ours, would need the opaque-origin frame to carry a credential in the URL: a picture
 *             link that works for whoever holds it. Data URIs keep the frame offline, and the slide renderer as it is.)
 *   money     Moe's pictures are drawn by the image engine (moe-next/image.ts: its model, its picture check, its price
 *             cap) and only when the Bench switch is on; pictures added by hand cost nothing.
 */
import { createHash, randomBytes } from "node:crypto";
import sharp, { type Metadata } from "sharp";
import {
  fillPictures,
  pictureIdsIn,
  type SimpleDeck,
  type SimplePicture,
  type SimplePictureMime,
} from "@simplesurface/shared";
import { defineNumber } from "../moe-content/store.js";
import { getFile, putFile } from "../lib/file-store.js";

/** Moe may draw pictures for a deck (1) or not (0). Off: no picture call, and the planner is offered no slot. */
export const slidePicturesOn = defineNumber("setting:slides.pictures.enabled", 0);
/** The most pictures Moe draws for one deck (the cover's included). */
const slidePicturesMax = defineNumber("setting:slides.pictures.max_per_deck", 3);

/** Whether this deck's maker may draw pictures, and how many: 0 when the switch is off. */
export function picturesAllowed(): number {
  if (slidePicturesOn() !== 1) return 0;
  const n = Math.floor(slidePicturesMax());
  return Number.isFinite(n) ? Math.max(0, Math.min(8, n)) : 0;
}

/** The most pictures a deck holds, from Moe and by hand together (a deck's size stays readable). */
export const MAX_DECK_PICTURES = 12;
/** The largest picture file taken in (the workspace image upload's own cap). */
export const MAX_PICTURE_IN_BYTES = 10 * 1024 * 1024;
/** The longest side a stored picture keeps: a full-bleed cover at the page's 1280px, with room for a sharp print. */
const PICTURE_MAX_SIDE = 1600;
/** The most pixels a picture taken in may decode to (a "decompression bomb" is refused before it is drawn). */
const MAX_IN_PIXELS = 40_000_000;
/** A stored picture's largest size: past it, drawn again smaller. */
const MAX_OUT_BYTES = 600 * 1024;

/** A new picture's id. */
export const newPictureId = (): string => `p_${randomBytes(4).toString("hex")}`;

/** A picture as stored: its bytes, type, size and name. */
export type EncodedPicture = {
  bytes: Buffer;
  mime: SimplePictureMime;
  w: number;
  h: number;
  sha: string;
};

/** The picture refused: not an image of a type we take, too big, or not readable. */
export class PictureRefused extends Error {
  constructor(why: string) {
    super(why);
  }
}

/**
 * A picture taken in (an upload, a workspace file, Moe's drawing) as it is stored: decoded (PNG, JPEG or WebP only),
 * turned upright, at most PICTURE_MAX_SIDE a side, re-encoded with no metadata. Throws PictureRefused otherwise.
 */
export async function encodePicture(input: Buffer): Promise<EncodedPicture> {
  if (!input.length || input.length > MAX_PICTURE_IN_BYTES) throw new PictureRefused("size");
  let meta: Metadata;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_IN_PIXELS, failOn: "error" }).metadata();
  } catch {
    throw new PictureRefused("unreadable");
  }
  if (meta.format !== "png" && meta.format !== "jpeg" && meta.format !== "webp")
    throw new PictureRefused("type");
  // Only the first frame of an animated picture.
  const draw = async (side: number) => {
    const img = sharp(input, { limitInputPixels: MAX_IN_PIXELS, failOn: "error", pages: 1 })
      .rotate()
      .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true });
    const alpha = meta.hasAlpha === true;
    const out = alpha
      ? await img.png({ compressionLevel: 9, palette: true }).toBuffer({ resolveWithObject: true })
      : await img
          .flatten({ background: "#ffffff" })
          .jpeg({ quality: 82, mozjpeg: true })
          .toBuffer({ resolveWithObject: true });
    return { out, mime: (alpha ? "image/png" : "image/jpeg") as SimplePictureMime };
  };
  let drawn: Awaited<ReturnType<typeof draw>>;
  try {
    drawn = await draw(PICTURE_MAX_SIDE);
    if (drawn.out.data.length > MAX_OUT_BYTES) drawn = await draw(1024);
  } catch {
    throw new PictureRefused("unreadable");
  }
  const bytes = drawn.out.data;
  return {
    bytes,
    mime: drawn.mime,
    w: drawn.out.info.width,
    h: drawn.out.info.height,
    sha: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** A picture's record in the deck, from its stored bytes. */
export const pictureRecord = (
  e: Pick<EncodedPicture, "sha" | "mime" | "w" | "h">,
  by: SimplePicture["by"],
  alt: string
): SimplePicture => ({
  sha: e.sha,
  mime: e.mime,
  w: e.w,
  h: e.h,
  by,
  alt: alt.replace(/\s+/g, " ").trim().slice(0, 500),
});

const ID = /^[0-9a-f-]{36}$/i;

/**
 * Where a deck's picture is stored: in the deck's own versions folder, beside its kit, so it goes with the deck
 * (hard-delete-sweep deletes the folder). Null for anything that is not a picture's name or ids that are not ids.
 */
export function picturePath(
  workspaceId: string,
  documentId: string,
  p: Pick<SimplePicture, "sha" | "mime">
): string | null {
  if (!/^[0-9a-f]{64}$/.test(p.sha) || !ID.test(workspaceId) || !ID.test(documentId)) return null;
  const ext = p.mime === "image/png" ? "png" : "jpg";
  return `workspaces/${workspaceId}/file-versions/${documentId}/pic-${p.sha}.${ext}`;
}

/** Pictures stored beside a deck (an object already there is left as it is: its name is its bytes). */
export async function storePictures(
  workspaceId: string,
  documentId: string,
  pictures: readonly Pick<EncodedPicture, "sha" | "mime" | "bytes">[]
): Promise<void> {
  for (const p of pictures) {
    const at = picturePath(workspaceId, documentId, p);
    if (!at) continue;
    await putFile(at, p.bytes, p.mime);
  }
}

/** A stored picture's bytes, or null when they are missing or are not the picture named (a changed object is none). */
async function readPicture(
  workspaceId: string,
  documentId: string,
  p: Pick<SimplePicture, "sha" | "mime">
): Promise<Buffer | null> {
  const at = picturePath(workspaceId, documentId, p);
  const bytes = at ? await getFile(at).catch(() => null) : null;
  if (!bytes || createHash("sha256").update(bytes).digest("hex") !== p.sha) return null;
  return bytes;
}

/** The picture ids a deck places: its pages' slots and its cover's. */
function placedPictures(deck: Pick<SimpleDeck, "slides">): Set<string> {
  const out = new Set<string>();
  for (const s of deck.slides) {
    for (const id of pictureIdsIn(s.env?.html ?? "")) out.add(id);
    for (const id of pictureIdsIn(s.html)) out.add(id);
    if (s.cover?.picture) out.add(s.cover.picture);
  }
  return out;
}

/**
 * The deck as a viewer gets it: each picture it places with its bytes as a data: URI (`src`). A picture whose bytes are
 * missing keeps no `src` (its slot shows as a quiet box). Never stored: the store drops `src` (store.ts deckBytes).
 */
export async function withPictureSrcs(
  workspaceId: string,
  documentId: string,
  deck: SimpleDeck
): Promise<SimpleDeck> {
  if (!deck.pictures) return deck;
  const placed = placedPictures(deck);
  const out: Record<string, SimplePicture> = {};
  await Promise.all(
    Object.entries(deck.pictures).map(async ([id, p]) => {
      const { src: _src, ...rest } = p;
      if (!placed.has(id)) return;
      const bytes = await readPicture(workspaceId, documentId, p);
      out[id] = bytes
        ? { ...rest, src: `data:${p.mime};base64,${bytes.toString("base64")}` }
        : rest;
    })
  );
  return { ...deck, pictures: out };
}

/**
 * A deck's pictures carried to where a copy or a move of the document reads them (picturePath is keyed by the
 * workspace and the document), as its kit is (store.ts carryKit calls this). Returns how many were written.
 */
export async function carryPictures(
  deck: Pick<SimpleDeck, "pictures">,
  from: { workspaceId: string; documentId: string },
  to: { workspaceId: string; documentId: string }
): Promise<number> {
  if (from.workspaceId === to.workspaceId && from.documentId === to.documentId) return 0;
  let n = 0;
  for (const p of Object.values(deck.pictures ?? {})) {
    const dst = picturePath(to.workspaceId, to.documentId, p);
    if (!dst || (await getFile(dst).catch(() => null))) continue;
    const bytes = await readPicture(from.workspaceId, from.documentId, p);
    if (!bytes) continue;
    await putFile(dst, bytes, p.mime);
    n += 1;
  }
  return n;
}

/** The slide renderer's limit on one page's HTML (apps/slide-render request.ts MAX_SLIDE_HTML_CHARS), less a margin. */
const RENDER_PAGE_CHARS = 380_000;

/**
 * The deck as the slide renderer gets it (the PDF, the PPTX's chart pictures, the boxes): every page's slots filled
 * with its pictures, each made small enough that the page stays under the renderer's limit on one page's HTML. A
 * picture too big for its page's share is drawn again smaller (JPEG, or PNG for one with see-through parts); one that
 * still does not fit is left out of that page (its slot shows as a box). The renderer itself is unchanged.
 */
export async function forRenderer(deck: SimpleDeck): Promise<SimpleDeck> {
  if (!deck.pictures) return deck;
  const share = new Map<string, number>();
  for (const s of deck.slides) {
    const ids = pictureIdsIn(s.html);
    if (!ids.length) continue;
    const each = Math.floor((RENDER_PAGE_CHARS - s.html.length - 400 * ids.length) / ids.length);
    for (const id of ids) share.set(id, Math.min(share.get(id) ?? Infinity, each));
  }
  const pictures: Record<string, SimplePicture> = { ...deck.pictures };
  await Promise.all(
    [...share].map(async ([id, room]) => {
      const p = pictures[id];
      if (!p?.src) return;
      if (p.src.length <= room) return;
      const small = await smallerSrc(p, room);
      pictures[id] = small ? { ...p, src: small } : (({ src: _s, ...rest }) => rest)(p);
    })
  );
  return {
    ...deck,
    pictures,
    slides: deck.slides.map((s) => ({ ...s, html: fillPictures(s.html, pictures) })),
  };
}

/** A picture's data: URI drawn again smaller until it is at most `room` characters; null when none fits. */
async function smallerSrc(p: SimplePicture, room: number): Promise<string | null> {
  if (room < 2_000 || !p.src) return null;
  const bytes = Buffer.from(p.src.slice(p.src.indexOf(",") + 1), "base64");
  for (const side of [1280, 960, 720, 480, 320]) {
    try {
      const img = sharp(bytes).resize({
        width: side,
        height: side,
        fit: "inside",
        withoutEnlargement: true,
      });
      const out =
        p.mime === "image/png"
          ? await img.png({ compressionLevel: 9, palette: true }).toBuffer()
          : await img.jpeg({ quality: 72, mozjpeg: true }).toBuffer();
      const src = `data:${p.mime};base64,${out.toString("base64")}`;
      if (src.length <= room) return src;
    } catch {
      return null;
    }
  }
  return null;
}
