"use client";

/**
 * Sprint 15.5 — non-modal preview panel for snapshot-mode captures.
 *
 * After the user box-drags in snapshot mode, the harness rasterizes
 * the canvas region into a Blob and emits a snapshot event. This
 * panel renders the image preview pinned near the drag rectangle
 * with a small "Send to canvas" / "Cancel" affordance.
 *
 * Distinct from Sprint 15's `PdfRegionPreview`:
 *  - Sprint 15's preview was for Document AI extraction round-trips
 *    (loading / ready / error states + table OR image responses).
 *  - This component is purely client-side — no API call. The Blob
 *    is already in memory; we just show it + ask for confirm.
 *
 * Confirm behavior:
 *  - Build an `ImageBlockData` with `gcsPath` set to a sentinel
 *    (we don't upload to GCS in snapshot mode for V3 — backend is
 *    off-limits per Sprint 15.5 scope). The `caption` field carries
 *    "Page N · file.pdf" for visible provenance.
 *  - Stash the blob URL via `setBlockSignedUrl` so ImageBlockNode
 *    can render the image.
 *  - addBlock; dismiss panel.
 *  - Lifecycle: blob URL is revoked on workspace unmount via the
 *    same store cleanup that revokes other transient URLs.
 *
 * Sprint 15.5.X.N follow-up: implement `/upload-snapshot` route to
 * persist snapshots to GCS so they survive reload (currently lost
 * on page reload — caption stays, image fallback shows).
 */

import { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { toast } from "@simplesurface/ui";
import type { CanvasBlock, ImageBlockData } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { setBlockSignedUrl } from "@/lib/canvas-sync";
import { apiUploadImage } from "@/lib/api";

export interface PdfSnapshotPreviewProps {
  /** The rasterized snapshot blob. */
  blob: Blob;
  widthPx: number;
  heightPx: number;
  /** Caption for the resulting canvas block (e.g. "Page 3 · file.pdf"). */
  caption: string;
  /** Where to anchor the panel — container-relative CSS pixels.
   * Falls back to top-right of the viewer if undefined. */
  anchor: { left: number; top: number } | null;
  /** Called on Confirm or Cancel. */
  onDismiss: () => void;
}

export function PdfSnapshotPreview({
  blob,
  widthPx,
  heightPx,
  caption,
  anchor,
  onDismiss,
}: PdfSnapshotPreviewProps) {
  const addBlock = useCanvasStore((s) => s.addBlock);
  const blocks = useCanvasStore((s) => s.blocks);
  const workspaceId = useCanvasStore((s) => s.workspaceId);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  // Create + revoke the blob URL with the panel's lifecycle. The
  // canvas block keeps its OWN reference (via setBlockSignedUrl)
  // that survives until the block is deleted; the panel's URL is
  // only for the preview.
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    setBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [blob]);

  // Drop position: append below existing blocks (mirror the Sprint 15
  // pattern in pdf-region-preview.tsx).
  const dropY = (): number => {
    const maxY = blocks.reduce((max, b) => Math.max(max, b.y + b.height), 0);
    return maxY > 0 ? maxY + 40 : 200;
  };
  const renderSize = (w: number, h: number) => ({
    width: Math.min(600, w),
    height: Math.min(800, Math.round((h / w) * Math.min(600, w))),
  });

  // Session-only fallback (pre-fix behavior): a transient blob block.
  // Used when there's no workspace context or the upload fails — the
  // image is lost on reload, but the user keeps the capture for this
  // session rather than losing it outright.
  const addTransientBlock = () => {
    const now = new Date().toISOString();
    const block: CanvasBlock = {
      id: crypto.randomUUID(),
      type: "image",
      x: 200,
      y: dropY(),
      ...renderSize(widthPx, heightPx),
      data: {
        type: "image",
        gcsPath: "snapshot:transient",
        widthPx,
        heightPx,
        alt: caption,
        caption,
      } as ImageBlockData,
      tags: [],
      locked: false,
      createdAt: now,
      updatedAt: now,
    };
    setBlockSignedUrl(block.id, URL.createObjectURL(blob));
    addBlock(block);
  };

  // Persist the snapshot to GCS (via the same images/upload endpoint
  // canvas image uploads use) so it survives reload. Pre-fix the block
  // was stored with a transient blob URL + a `snapshot:transient`
  // sentinel gcsPath — on reload the blob was gone and the block showed
  // "Loading image…" forever. Now it's a real `images`-table row,
  // rendered through the authed `/api/images/:id` proxy like any
  // uploaded image, so it round-trips a refresh.
  const handleConfirm = async () => {
    if (uploading) return;
    if (!workspaceId) {
      // No workspace context (shouldn't happen on the workspace canvas).
      addTransientBlock();
      onDismiss();
      return;
    }
    setUploading(true);
    try {
      const file = new File([blob], "pdf-snapshot.png", { type: blob.type || "image/png" });
      const uploaded = await apiUploadImage(workspaceId, file);
      const now = new Date().toISOString();
      const block: CanvasBlock = {
        id: crypto.randomUUID(),
        type: "image",
        x: 200,
        y: dropY(),
        ...renderSize(uploaded.widthPx, uploaded.heightPx),
        data: {
          type: "image",
          gcsPath: uploaded.gcsPath,
          imageId: uploaded.imageId,
          source: "user-upload",
          widthPx: uploaded.widthPx,
          heightPx: uploaded.heightPx,
          alt: caption,
          caption,
        } as ImageBlockData,
        tags: [],
        locked: false,
        createdAt: now,
        updatedAt: now,
      };
      addBlock(block);
      onDismiss();
    } catch (err) {
      // Upload failed — degrade to the session-only block so the
      // capture isn't lost, and tell the user it won't persist.
      const msg = err instanceof Error ? err.message : "unknown error";
      toast(`Couldn't save snapshot (${msg}) — added for this session only.`);
      setUploading(false);
      addTransientBlock();
      onDismiss();
    }
  };

  const stylePosition = anchor ?? { left: 16, top: 80 };

  return (
    <div
      data-testid="pdf-snapshot-preview"
      className="absolute z-40 bg-paper-white border border-paper-parchment rounded-lg shadow-elevation-3 overflow-hidden"
      style={{
        left: stylePosition.left,
        top: stylePosition.top,
        maxWidth: 360,
      }}
    >
      <div className="flex items-center justify-between px-3 py-2 bg-paper-cream border-b border-paper-parchment">
        <span className="text-[12px] font-medium text-ink-dark">Snapshot ready</span>
        <button
          type="button"
          data-testid="pdf-snapshot-preview-cancel"
          onClick={onDismiss}
          disabled={uploading}
          className="text-ink-light hover:text-ink-dark p-1 rounded disabled:opacity-40 disabled:cursor-not-allowed"
          title="Dismiss"
        >
          <X size={14} />
        </button>
      </div>
      <div className="p-2">
        {blobUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            data-testid="pdf-snapshot-preview-image"
            src={blobUrl}
            alt={caption}
            className="block max-w-full h-auto"
            style={{ maxHeight: 200 }}
          />
        )}
        <p className="text-[10px] text-ink-light mt-1 truncate" title={caption}>
          {caption}
        </p>
      </div>
      <div className="flex items-center justify-end gap-2 px-3 py-2 border-t border-paper-parchment bg-paper-cream">
        <button
          type="button"
          data-testid="pdf-snapshot-preview-cancel-btn"
          onClick={onDismiss}
          disabled={uploading}
          className="text-[12px] px-3 py-1 text-ink-medium hover:bg-paper-sand rounded disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Cancel
        </button>
        <button
          type="button"
          data-testid="pdf-snapshot-preview-confirm"
          onClick={handleConfirm}
          disabled={uploading}
          className="text-[12px] px-3 py-1 bg-accent-amber text-paper-white rounded hover:bg-accent-amber/90 flex items-center gap-1 disabled:opacity-60 disabled:cursor-not-allowed"
        >
          <Check size={12} />
          {uploading ? "Saving…" : "Send to canvas"}
        </button>
      </div>
    </div>
  );
}
