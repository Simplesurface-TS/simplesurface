"use client";

/**
 * The pictures Moe drew in a turn, under its answer: a thumbnail each, which opens larger in our own dialog and
 * downloads as a PNG, and goes on the analyst's canvas with "Put picture on canvas" (H5: the block Moe's place_on_canvas makes,
 * in the analyst's own canvas). The bytes come from the authed image proxy (`/api/images/:imageId`, the same path the
 * canvas image block reads), so a picture is the same after a reload. The badge's words are the turn's receipt's.
 */
import { useState } from "react";
import { Download, LayoutGrid, Maximize2 } from "lucide-react";
import { RECEIPT_PICTURE } from "@simplesurface/shared";
import { Dialog, DialogContent, DialogTitle } from "@simplesurface/ui";
import { API_URL } from "@/lib/api";
import { useAuthedImageUrl } from "@/lib/use-authed-image-url";
import type { ChatImage } from "@/lib/message-segments";

export const CHAT_IMAGE_COPY = {
  open: "Open larger",
  download: "Download",
  putOnCanvas: "Put picture on canvas",
  loading: "Loading the picture",
  failed: "This picture couldn't load. Reload to try again.",
  untitled: "A picture Moe drew",
} as const;

/** The thumbnail's longest side, in CSS pixels. */
const THUMB_PX = 240;

/** A file name from the picture's description: "A lighthouse at dusk" → "a-lighthouse-at-dusk.png". */
export function imageFileName(alt: string): string {
  const slug = alt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return `${slug || "picture"}.png`;
}

export function ChatImages({
  images,
  words = RECEIPT_PICTURE,
  onPutOnCanvas,
  placedIds,
}: {
  images: readonly ChatImage[];
  /** Pictures that are on the canvas right now (by image id), read from the canvas itself so it holds after a reload. */
  placedIds?: ReadonlySet<string>;
  /** H5: the badge's words, from the turn's receipt (the defaults for an answer saved before receipts). */
  words?: typeof RECEIPT_PICTURE;
  /** "Put on canvas": the picture on the analyst's canvas. Absent: no button (a read-only view). */
  onPutOnCanvas?: (image: ChatImage) => void;
}) {
  if (!images.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2" data-testid="moe-chat-images">
      {images.map((image) => (
        <ChatImageView
          key={image.imageId}
          image={placedIds?.has(image.imageId) ? { ...image, onCanvas: true } : image}
          words={words}
          {...(onPutOnCanvas ? { onPutOnCanvas } : {})}
        />
      ))}
    </div>
  );
}

function ChatImageView({
  image,
  words,
  onPutOnCanvas,
}: {
  image: ChatImage;
  words: typeof RECEIPT_PICTURE;
  onPutOnCanvas?: (image: ChatImage) => void;
}) {
  const { url, loading, error } = useAuthedImageUrl(`${API_URL}/api/images/${image.imageId}`);
  const [open, setOpen] = useState(false);
  const alt = image.alt || CHAT_IMAGE_COPY.untitled;
  const scale = THUMB_PX / Math.max(image.widthPx, image.heightPx);
  const width = Math.round(image.widthPx * scale);
  const height = Math.round(image.heightPx * scale);

  return (
    <figure className="m-0 flex flex-col gap-1" data-testid="moe-chat-image">
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!url}
        aria-label={`${CHAT_IMAGE_COPY.open}: ${alt}`}
        title={CHAT_IMAGE_COPY.open}
        className="group relative overflow-hidden rounded-md border border-paper-parchment bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber disabled:cursor-default"
        style={{ width, height, maxWidth: "100%" }}
        data-testid="moe-chat-image-open"
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element -- a blob: URL from the authed fetch; next/image can't load it
          <img src={url} alt={alt} className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full w-full items-center justify-center px-3 text-center text-xs text-ink-light">
            {error ? CHAT_IMAGE_COPY.failed : loading ? CHAT_IMAGE_COPY.loading : null}
          </span>
        )}
        {url ? (
          <span className="pointer-events-none absolute right-1.5 top-1.5 rounded bg-paper-white/90 p-1 text-ink-dark opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
            <Maximize2 size={14} aria-hidden />
          </span>
        ) : null}
      </button>
      <figcaption className="flex items-center gap-2 text-xs text-ink-light">
        {url ? (
          <a
            href={url}
            download={imageFileName(alt)}
            className="inline-flex items-center gap-1 hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber"
            data-testid="moe-chat-image-download"
          >
            <Download size={12} aria-hidden />
            {CHAT_IMAGE_COPY.download}
          </a>
        ) : null}
        {onPutOnCanvas && !image.onCanvas ? (
          <button
            type="button"
            onClick={() => onPutOnCanvas(image)}
            className="inline-flex items-center gap-1 hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber"
            data-testid="moe-chat-image-put-on-canvas"
          >
            <LayoutGrid size={12} aria-hidden />
            {CHAT_IMAGE_COPY.putOnCanvas}
          </button>
        ) : null}
        {image.onCanvas ? (
          <span data-testid="moe-chat-image-on-canvas">{words.on_canvas}</span>
        ) : null}
      </figcaption>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          size="lg"
          className="top-1/2 max-h-[calc(100vh-4rem)] overflow-y-auto"
          aria-describedby={undefined}
          data-testid="moe-chat-image-dialog"
        >
          <DialogTitle className="pr-8 text-sm font-medium">{alt}</DialogTitle>
          {url ? (
            // eslint-disable-next-line @next/next/no-img-element -- a blob: URL from the authed fetch
            <img
              src={url}
              alt={alt}
              className="mx-auto max-h-[calc(100vh-12rem)] w-auto max-w-full rounded-md"
            />
          ) : null}
          {url ? (
            <a
              href={url}
              download={imageFileName(alt)}
              className="inline-flex items-center gap-1 self-start text-sm text-ink-light hover:text-ink-dark"
            >
              <Download size={14} aria-hidden />
              {CHAT_IMAGE_COPY.download}
            </a>
          ) : null}
        </DialogContent>
      </Dialog>
    </figure>
  );
}
