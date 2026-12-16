"use client";

/**
 * Image block — Phase 2 (BlockShell migration).
 *
 * Spec ref: `docs/CANVAS_BLOCK_SHELL_SPEC.md` §§ 2, 5; audit P0.1, P0.3.
 *
 * Pre-Phase 2 the image block was the most broken in the suite (audit
 * §1.4):
 *   - No BlockFrame → no chrome, no resize, no Ask Moe.
 *   - `<img onClick>` swallowed the drag → partial drags opened the
 *     lightbox.
 *   - Moe push sent only the alt-text label, no image bytes.
 *
 * Phase 2 fixes all three:
 *   - Wraps in BlockShell so chrome + drag come for free.
 *   - Retires `<img onClick={setLightboxOpen}>`. The image is a
 *     passive surface that doesn't intercept pointer events; drag
 *     works via Grip.
 *   - Wires image bytes into MoeAttachmentPayload via the shell's
 *     Send-to-Moe handler. The shell detects `blockType === "image"`
 *     and fetches bytes via the same useAuthedImageUrl path the
 *     inline preview uses.
 *
 * Post-Sprint-39E: the focus slot now brings the block into focus
 * on the canvas (pan + zoom + select) rather than opening a
 * fullscreen lightbox. The lightbox-as-modal view (`ImageLightboxView`)
 * was its only consumer and is gone.
 */

import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import { type NodeProps } from "@xyflow/react";
import { ImageIcon } from "lucide-react";
import type { BlockTag, ImageBlockData } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { API_URL } from "@/lib/api";
import { LockIndicator, TagPills } from "./shared";
import { BlockCard } from "./_block-shared/block-card";
import { BlockShell } from "./_block-shared/block-shell";
import { AIProvenanceShell } from "@/components/canvas/blocks/ai-provenance-shell";
import { useAuthedImageUrl } from "@/lib/use-authed-image-url";

/**
 * Pick the URL to render for an image block. See pre-Phase 2 file
 * header for the full rationale; unchanged here.
 */
export function pickImageSrc(data: ImageBlockData, signedUrl?: string): string | null {
  const source = data.source ?? "pdf-extract";
  if (source !== "pdf-extract" && data.imageId) {
    return `${API_URL}/api/images/${data.imageId}`;
  }
  return signedUrl ?? null;
}

interface ImageBlockNodeData {
  blockData: ImageBlockData;
  tags: BlockTag[];
  locked: boolean;
  width: number;
  height: number;
  signedUrl?: string;
  [key: string]: unknown;
}

export const ImageBlockNode = memo(function ImageBlockNode({ id, data, selected }: NodeProps) {
  const { blockData, tags, locked, signedUrl } = data as ImageBlockNodeData;
  const updateBlock = useCanvasStore((s) => s.updateBlock);
  const [imgError, setImgError] = useState(false);
  const [editingCaption, setEditingCaption] = useState(false);
  const rawSrc = pickImageSrc(blockData, signedUrl);
  const { url: src, error: authedError } = useAuthedImageUrl(rawSrc);
  const showFallback = imgError || authedError !== null;

  /**
   * Live, 17 Nov — the pencil edits the caption the analyst sees under the picture (it used to edit the hidden alt
   * text only, so nothing on screen changed). The alt text follows the caption while nothing else has set it: when it
   * is empty or was the caption already.
   */
  const handleCaptionSave = useCallback(
    (next: string) => {
      const trimmed = next.trim();
      const caption = trimmed.length > 0 ? trimmed : undefined;
      const altFollows = !blockData.alt || blockData.alt === blockData.caption;
      updateBlock(id, {
        data: { ...blockData, caption, alt: altFollows ? caption : blockData.alt },
      });
      setEditingCaption(false);
    },
    [id, blockData, updateBlock]
  );

  const hasAiProvenance = !!blockData.aiProvenance;
  // M4 (2026-05-22) — Moe-generated images (via `generate_image`)
  // get a lightweight provenance strip. See TextBlockNode for the
  // full rationale. The image-block-node renders the strip outside
  // the lightbox overlay (the lightbox is an Esc-dismiss surface;
  // shell chrome there would be visually broken).
  const hasMoeProvenance =
    !hasAiProvenance &&
    typeof blockData.sessionId === "string" &&
    blockData.sessionId.length > 0 &&
    typeof blockData.sourceMessageSequenceNum === "number";

  // A picture the analyst put on the canvas from the chat: not Moe's (no sessionId), but it can still find its message.
  const chatLink = !hasAiProvenance && !hasMoeProvenance ? blockData.chatLink : undefined;

  const onEditSlot = useCallback(() => {
    if (locked) return;
    setEditingCaption(true);
  }, [locked]);

  const moeLabel = blockData.alt ? `Image — "${blockData.alt.slice(0, 32)}"` : "Image block";

  const previewCard = (
    <BlockCard
      data-testid="image-block-node"
      selected={!!selected}
      locked={locked}
      // P0.1 — entire body is nodrag nopan. The Grip slot in
      // BlockShell's floating panel is the only drag region.
      className="nodrag nopan"
      style={{
        width: "100%",
        height: "100%",
        overflow: "hidden",
        position: "relative",
      }}
    >
      <TagPills tags={tags} />
      {locked && <LockIndicator />}

      {src && !showFallback ? (
        // P0.1 fix — the <img> NO LONGER has an onClick. Single-click
        // on selected enters the canvas selection state; the
        // BlockShell's focus button (or Cmd+E) brings the block
        // into focus on the canvas. The image carries
        // `draggable={false}` to suppress native HTML5 drag, but is
        // otherwise a passive surface.
        // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/no-noninteractive-element-interactions -- BlockCard sizes via the React Flow node-data widthPx/heightPx; next/image's responsive layout would fight that. The onError handler is non-interactive (renders the fallback panel); no mouse / keyboard interaction is wired here per the P0.1 fix.
        <img
          data-testid="image-block-img"
          src={src}
          alt={blockData.alt || "Extracted from PDF"}
          width={blockData.widthPx}
          height={blockData.heightPx}
          className="block h-full w-full select-none object-contain"
          draggable={false}
          onError={() => setImgError(true)}
          style={{ cursor: "default" }}
        />
      ) : (
        <div
          data-testid="image-block-fallback"
          className="flex flex-col items-center justify-center gap-2 p-6 text-ink-light"
          style={{
            width: blockData.widthPx,
            height: blockData.heightPx,
            maxWidth: "100%",
          }}
        >
          <ImageIcon size={32} />
          <p className="text-block-meta text-center">
            {showFallback ? "Image preview unavailable" : "Loading image…"}
          </p>
        </div>
      )}

      {blockData.caption && !editingCaption && (
        <div
          data-testid="image-block-caption"
          className="text-block-meta"
          style={{
            position: "absolute",
            bottom: 4,
            left: 4,
            right: 4,
            color: "var(--color-ink-light)",
            background: "color-mix(in srgb, var(--color-paper-white) 80%, transparent)",
            padding: "2px 6px",
            borderRadius: 2,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
          title={blockData.caption}
        >
          {blockData.caption}
        </div>
      )}

      {editingCaption && !locked && (
        <CaptionEditor
          initialCaption={blockData.caption ?? ""}
          onSave={handleCaptionSave}
          onClose={() => setEditingCaption(false)}
        />
      )}
    </BlockCard>
  );

  return (
    <BlockShell
      blockId={id}
      blockType="image"
      selected={!!selected}
      locked={locked}
      moeLabel={moeLabel}
      extraSlots={["edit"]}
      onEdit={onEditSlot}
      editLabel="Edit caption"
    >
      {hasAiProvenance && blockData.aiProvenance ? (
        <AIProvenanceShell
          blockId={id}
          title={blockData.aiProvenance.title}
          locked={locked}
          provenance={{
            kind: "skill-run",
            runId: blockData.aiProvenance.skillRunId,
            skillName: blockData.aiProvenance.skillName,
            costUsd: blockData.aiProvenance.costUsd,
            durationMs: blockData.aiProvenance.durationMs,
            modelId: blockData.aiProvenance.modelId,
            completedAt: blockData.aiProvenance.completedAt,
            sourcesScraped: blockData.aiProvenance.sourcesScraped,
            verification: blockData.aiProvenance.verification,
          }}
        >
          {previewCard}
        </AIProvenanceShell>
      ) : hasMoeProvenance || chatLink ? (
        <AIProvenanceShell
          blockId={id}
          title={blockData.alt}
          provenance={{
            kind: "moe-spawn",
            sessionId: hasMoeProvenance ? blockData.sessionId! : chatLink!.runId,
            sourceMessageSequenceNum: hasMoeProvenance
              ? blockData.sourceMessageSequenceNum!
              : chatLink!.sequenceNum,
            madeByMoe: hasMoeProvenance,
          }}
        >
          {previewCard}
        </AIProvenanceShell>
      ) : (
        previewCard
      )}
    </BlockShell>
  );
});

function CaptionEditor({
  initialCaption,
  onSave,
  onClose,
}: {
  initialCaption: string;
  onSave: (next: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initialCaption);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);
  return (
    <div
      data-testid="image-block-caption-editor"
      className="nodrag nopan"
      style={{
        position: "absolute",
        bottom: 0,
        left: 0,
        right: 0,
        background: "var(--color-paper-white)",
        borderTop: "1px solid var(--color-block-border)",
        padding: 6,
        zIndex: 3,
        display: "flex",
        alignItems: "center",
        gap: 6,
      }}
    >
      <label
        htmlFor={inputId}
        className="text-block-meta"
        style={{ color: "var(--color-ink-medium)", flexShrink: 0 }}
      >
        Caption
      </label>
      <input
        id={inputId}
        ref={inputRef}
        defaultValue={initialCaption}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onSave(value);
          if (e.key === "Escape") onClose();
        }}
        onBlur={() => onSave(value)}
        placeholder="Shown under the picture"
        className="text-block-dense"
        style={{
          flex: 1,
          background: "transparent",
          border: "1px solid var(--color-block-border)",
          borderRadius: 2,
          padding: "3px 6px",
          outline: "2px solid var(--color-accent-amber)",
          outlineOffset: 1,
          color: "var(--color-ink-black)",
        }}
      />
    </div>
  );
}
