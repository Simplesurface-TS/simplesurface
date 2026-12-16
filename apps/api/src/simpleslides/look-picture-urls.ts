/**
 * The Styles picker's pictures (W1-E), the light half: how many a Style shows, their version and their URLs. Kept apart
 * from look-pictures.ts (which draws them, and so imports the deck code) so the looks catalogue can name a Style's
 * pictures without importing the drawing (bench/workspace-looks.ts → here, never → deck.ts: no import cycle).
 */
import { createHash } from "node:crypto";
import type { SlideLookRecord } from "@simplesurface/shared";

/** How many pictures a Style shows: its cover, a chart page and a table page. */
export const LOOK_PICTURES = 3;

const rendererUrl = () => (process.env.SLIDE_RENDER_URL ?? "").trim();
/** The release the pictures were drawn by: a new release draws each Style again, once (its drawing may have changed). */
const release = () => process.env.COMMIT_SHA || process.env.K_REVISION || "dev";

/** A Style's pictures are offered (its summary's `pictures`) only where a slide renderer is configured. */
export const lookPicturesOn = (): boolean => rendererUrl() !== "";

const versions = new WeakMap<SlideLookRecord, { release: string; v: string }>();

/**
 * The version of a Style's pictures: its record and the release, hashed. A changed record (the Bench edits it, a
 * template is read again) or a new release names a new set, so a stale picture is never served for it. (A workspace
 * Style's logo is read again in place only when it is unchanged: template-import.ts canReadAgainInPlace.)
 */
export function lookPictureVersion(rec: SlideLookRecord): string {
  const at = release();
  const known = versions.get(rec);
  if (known?.release === at) return known.v;
  const v = createHash("sha256")
    .update(`${at}\n${JSON.stringify(rec)}`)
    .digest("hex")
    .slice(0, 16);
  versions.set(rec, { release: at, v });
  return v;
}

/** The URLs of a Style's pictures (1-based), as the API serves them; none where no renderer is configured. */
export function lookPictureUrls(id: string, rec: SlideLookRecord): string[] {
  if (!lookPicturesOn()) return [];
  const v = lookPictureVersion(rec);
  const base = `/documents/simpleslides/looks/${encodeURIComponent(id)}/pictures`;
  return Array.from({ length: LOOK_PICTURES }, (_, i) => `${base}/${i + 1}?v=${v}`);
}
