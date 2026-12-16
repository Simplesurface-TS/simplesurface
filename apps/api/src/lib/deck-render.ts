/**
 * Slide pictures of a deck, drawn by the OnlyOffice Document Server — the same renderer the reader opens the deck in,
 * so the review sees what the reader will see.
 *
 * The draft PowerPoint is saved under the workspace's deck prefix, DS fetches it through
 * `GET /deck-drafts/:workspaceId/:draftId` (routes/deck-drafts.ts, gated by a short-lived signed token) and answers with
 * a zip of one PNG per slide. The draft is deleted afterwards.
 *
 * DS is one VM that also serves live editing, so at most RENDER_SLOTS renders run at once per process.
 */
import crypto from "node:crypto";
import { unzipSync } from "fflate";
import { generateDownloadToken } from "./onlyoffice-config.js";
import { convertPptxToSlideImages } from "./onlyoffice/preview.js";

const BUCKET_NAME = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
// 1600×900 keeps footnote text legible to the reviewer (the lab rendered at 130 dpi, ~1730 px wide).
const WIDTH = 1600;
const HEIGHT = 900;
// A 14-slide deck rendered in 6.4 s on staging (2026-09-17); a 50-slide deck is several times that.
const RENDER_TIMEOUT_MS = 90_000;

export type SlideImage = { n: number; png: Buffer };

export const draftObjectKey = (workspaceId: string, draftId: string) =>
  `workspaces/${workspaceId}/decks/drafts/${draftId}.pptx`;
/** The token's file scope: a draft, never a workspace document. */
export const draftTokenScope = (draftId: string) => `deck-draft:${draftId}`;
export const DRAFT_ID = /^[0-9a-f-]{36}$/;

/**
 * Renders in flight at once per API process. The slide maker renders a long set in batches; two at a time keeps the
 * shared DS VM (live editing runs there too) from being flooded while a 40-slide set does not wait batch by batch.
 */
export const RENDER_SLOTS = Math.max(1, Number(process.env.DECK_RENDER_SLOTS) || 2);
let busy = 0;
const waiting: (() => void)[] = [];

/**
 * A freed slot goes straight to the first waiting review, still counted busy (review of PR #915, finding 11). Freeing
 * it first and then waking the waiter left a gap: a caller arriving before the waiter resumed took the slot too, and
 * `busy` went past RENDER_SLOTS.
 */
function releaseSlot(): void {
  const next = waiting.shift();
  if (next) next();
  else busy--;
}

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  // A woken waiter was handed the slot by releaseSlot: it does not count itself again.
  if (busy >= RENDER_SLOTS) await new Promise<void>((r) => waiting.push(r));
  else busy++;
  try {
    return await fn();
  } finally {
    releaseSlot();
  }
}

/** The bench's renders (the Moe bench's thumbnails) never queue ahead of a slide review: see renderSlidesIfIdle. */
export class RenderBusyError extends Error {
  constructor() {
    super("render_busy");
  }
}
/** How long a bench render waits for an idle slot before it gives up as busy. */
export const BENCH_RENDER_WAIT_MS = 5_000;
let benchBusy = false;

/**
 * One PNG per slide for the Moe bench: at most one bench render per process, and it takes a slot only when one is free
 * and no slide review is waiting, so a review never waits behind it. Throws RenderBusyError after `waitMs` without one.
 */
export async function renderSlidesIfIdle(
  workspaceId: string,
  pptx: Buffer,
  size: { width: number; height: number },
  waitMs = BENCH_RENDER_WAIT_MS
): Promise<SlideImage[]> {
  const deadline = Date.now() + waitMs;
  while (benchBusy || busy >= RENDER_SLOTS || waiting.length > 0) {
    if (Date.now() >= deadline) throw new RenderBusyError();
    await new Promise((r) => setTimeout(r, 100));
  }
  benchBusy = true;
  busy++;
  try {
    return await render(workspaceId, pptx, size);
  } finally {
    benchBusy = false;
    releaseSlot();
  }
}

/** Test seam: the slots as they stand (in use, reviews waiting, a bench render on). */
export const _renderSlotsState = () => ({ busy, waiting: waiting.length, benchBusy });

/**
 * One PNG per slide, in slide order. Throws when DS is not configured or the render fails. `size` defaults to the
 * review's 1600×900 (the Moe bench's thumbnails ask for a small one).
 */
export function renderSlides(
  workspaceId: string,
  pptx: Buffer,
  size: { width: number; height: number } = { width: WIDTH, height: HEIGHT }
): Promise<SlideImage[]> {
  return slot(() => render(workspaceId, pptx, size));
}

async function render(
  workspaceId: string,
  pptx: Buffer,
  size: { width: number; height: number }
): Promise<SlideImage[]> {
  const publicApiUrl = process.env.PUBLIC_API_URL;
  if (!publicApiUrl) throw new Error("public_api_url_not_configured");
  const { Storage } = await import("@google-cloud/storage");
  const draftId = crypto.randomUUID();
  const file = new Storage().bucket(BUCKET_NAME).file(draftObjectKey(workspaceId, draftId));
  await file.save(pptx, { metadata: { contentType: PPTX_MIME }, resumable: false });
  try {
    const token = generateDownloadToken(workspaceId, draftTokenScope(draftId), 300);
    const { url } = await convertPptxToSlideImages({
      sourceUrl: `${publicApiUrl}/deck-drafts/${workspaceId}/${draftId}?token=${encodeURIComponent(token)}`,
      key: `deck_${draftId}`,
      width: size.width,
      height: size.height,
      timeoutMs: RENDER_TIMEOUT_MS,
    });
    const res = await fetch(url, { signal: AbortSignal.timeout(RENDER_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`slide images download returned ${res.status}`);
    return slidesFromZip(new Uint8Array(await res.arrayBuffer()));
  } finally {
    await file.delete({ ignoreNotFound: true }).catch(() => undefined);
  }
}

/** DS names the pictures image1.png … imageN.png. */
export function slidesFromZip(zip: Uint8Array): SlideImage[] {
  const out: SlideImage[] = [];
  for (const [name, bytes] of Object.entries(unzipSync(zip))) {
    const m = /(\d+)\.png$/i.exec(name);
    if (m) out.push({ n: Number(m[1]), png: Buffer.from(bytes) });
  }
  if (!out.length) throw new Error("the render returned no slide images");
  return out.sort((a, b) => a.n - b.n);
}
