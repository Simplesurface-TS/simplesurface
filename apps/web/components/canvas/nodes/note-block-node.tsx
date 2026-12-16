"use client";

/**
 * Note block — Phase 2 (BlockShell migration).
 *
 * Spec ref: `docs/CANVAS_BLOCK_SHELL_SPEC.md` §§ 2, 5, 9; audit P2.1.
 *
 * Sprint 38B / 39C introduced the V2 redesign (5% category tint,
 * inline category dropdown, animated collapse). Phase 2 retires
 * BlockFrame and wraps in BlockShell:
 *   - Note body becomes `nodrag nopan` end-to-end so editing never
 *     loses to drag-threshold; Grip is the only drag handle.
 *   - `useBlock(id)` replaces `s.blocks.find(...)` for the todoDone
 *     lookup (P2.1 fix — single-id subscription).
 *
 * Per the spec §5 row for Note, the category dropdown will drain
 * into the context view; for v1 the dropdown stays in the header
 * bar with a stub "→ Context view" path retained behind the existing
 * trigger so users discover the move gradually.
 */

import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { InteractiveRow } from "@simplesurface/ui";
import type { NoteBlockData, BlockTag, NoteCategory } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { TagPills, LockIndicator } from "./shared";
import { BlockShell, useBlock } from "./_block-shared/block-shell";
import { BlockHeader, type BlockHeaderEyebrowColor } from "./_block-shared/block-header";
import { RevealToggleButton } from "./_block-shared/reveal-toggle-button";
import { AIProvenanceShell } from "@/components/canvas/blocks/ai-provenance-shell";
// Phase 5 / Inc 5.2 — inert image renderer (no <img>, no auto-fetch). Note
// bodies can carry model-authored `![](url)` markdown, which would otherwise
// beacon out on render; this is the same defense-in-depth override the chat
// surface uses.
import { moeMarkdownComponents } from "@/components/markdown/moe-markdown-overrides";
// Sprint M3-B (B2) — canvas links open the Sources panel, not a new tab
// (parity with table CitationPill); see canvas-source-link.tsx header.
import { canvasMarkdownLinkComponents } from "@/components/canvas/blocks/canvas-source-link";

interface NoteBlockNodeData {
  blockData: NoteBlockData;
  tags: BlockTag[];
  locked: boolean;
  width: number;
  height: number;
  sourceIds?: string[];
  [key: string]: unknown;
}

// "Reveal" cap — same rationale as table-block-node's TABLE_REVEAL_MAX_HEIGHT:
// grow past the stored height, but bounded, so a single note can't consume
// the whole viewport.
const NOTE_REVEAL_MAX_HEIGHT = 720;

const CATEGORY_LABELS: Record<NoteCategory, string> = {
  insight: "Insight",
  question: "Question",
  todo: "To-do",
  reference: "Reference",
};

const CATEGORY_EYEBROW: Record<NoteCategory, BlockHeaderEyebrowColor> = {
  insight: "info",
  question: "warning",
  todo: "success",
  reference: "default",
};

const CATEGORY_TINT_BG: Record<NoteCategory, string> = {
  insight: "color-mix(in srgb, var(--color-semantic-info) 5%, var(--color-block-bg))",
  question: "var(--color-block-bg)",
  todo: "color-mix(in srgb, var(--color-semantic-success) 5%, var(--color-block-bg))",
  reference: "color-mix(in srgb, var(--color-paper-sand) 30%, var(--color-block-bg))",
};

const CATEGORY_EMPTY_PROMPT: Record<NoteCategory, string> = {
  insight: "Capture the insight…",
  question: "Write the question…",
  todo: "What needs doing?",
  reference: "Note the reference…",
};

// Markdown prose styling for a hand-written / Moe-spawned note body.
// Tuned for short prose: tight margins, body-sized headings.
const NOTE_PROSE_CLASS =
  "prose prose-sm max-w-none [&_h1]:text-[14px] [&_h1]:font-semibold [&_h1]:my-1 [&_h2]:text-[13px] [&_h2]:font-semibold [&_h2]:my-0.5 [&_h3]:text-[13px] [&_h3]:font-semibold [&_h3]:my-0.5 [&_p]:text-[13px] [&_p]:my-0.5 [&_p]:leading-[1.5] [&_li]:text-[13px] [&_ul]:my-0.5 [&_ol]:my-0.5 [&_strong]:font-semibold [&_code]:text-[12px] [&_code]:bg-paper-sand [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded-sm [&_a]:text-accent-amber-dark [&_a]:underline";

// Markdown prose styling for a Moe research artifact (the tolerant
// "experts" engine emits multi-section markdown reports). Stronger
// section hierarchy + readable list indentation so a Top-N report
// scans cleanly; the plain-note styling above is too flat for it.
const MOE_ARTIFACT_PROSE_CLASS =
  "prose prose-sm max-w-none [&_h1]:text-[16px] [&_h1]:font-semibold [&_h1]:mt-1 [&_h1]:mb-2 [&_h2]:text-[14px] [&_h2]:font-semibold [&_h2]:mt-3 [&_h2]:mb-1 [&_h3]:text-[13px] [&_h3]:font-semibold [&_h3]:mt-2 [&_h3]:mb-1 [&_p]:text-[13px] [&_p]:my-1 [&_p]:leading-[1.55] [&_li]:text-[13px] [&_li]:my-0.5 [&_li]:leading-[1.5] [&_ul]:my-1 [&_ul]:pl-5 [&_ul]:list-disc [&_ol]:my-1 [&_ol]:pl-5 [&_ol]:list-decimal [&_strong]:font-semibold [&_code]:text-[12px] [&_code]:bg-paper-sand [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded-sm [&_a]:text-accent-amber-dark [&_a]:underline [&_hr]:my-3 [&_hr]:border-block-divider";

export const NoteBlockNode = memo(function NoteBlockNode({ id, data, selected }: NodeProps) {
  const { blockData, tags, locked, width, height } = data as NoteBlockNodeData;
  const updateBlock = useCanvasStore((s) => s.updateBlock);
  // P2.1 fix — single-id subscription via shell helper instead of
  // `s.blocks.find(...)` which forces re-render on any block change.
  const block = useBlock(id);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [isEditing, setIsEditing] = useState(false);

  const { category, collapsed, content, title, revealed } = blockData;
  const eyebrowColor = CATEGORY_EYEBROW[category];

  const preview = (content || "").slice(0, 32).trim();
  const moeLabel = title
    ? `Note — ${title}`
    : preview
      ? `Note — "${preview}${(content || "").length > 32 ? "…" : ""}"`
      : `Note — ${CATEGORY_LABELS[category]}`;

  const handleTitleChange = useCallback(
    (newTitle: string) => {
      const trimmed = newTitle.trim();
      updateBlock(id, {
        data: { ...blockData, title: trimmed.length > 0 ? trimmed : undefined },
      });
    },
    [id, blockData, updateBlock]
  );

  const handleToggleCollapse = useCallback(() => {
    updateBlock(id, {
      data: { ...blockData, collapsed: !collapsed },
    });
  }, [id, blockData, collapsed, updateBlock]);

  // "Reveal" (live-reported pain point: plain notes clip to their stored
  // height with no scrollbar — content past the fence was simply
  // invisible). Double-clicking the header bar auto-grows the box past
  // the stored height instead, the same minHeight+overflow:auto pattern
  // `aiArtifactInner` already uses below.
  const handleToggleReveal = useCallback(() => {
    updateBlock(id, {
      data: { ...blockData, revealed: !revealed },
    });
  }, [id, blockData, revealed, updateBlock]);

  const handleContentChange = useCallback(
    (newContent: string) => {
      updateBlock(id, {
        data: { ...blockData, content: newContent },
      });
    },
    [id, blockData, updateBlock]
  );

  // My shared block: the last keystrokes go to the other canvases now, not after the save's pause.
  const handleBlur = useCallback(() => {
    setIsEditing(false);
    useCanvasStore.getState().saveSharedNow(id);
  }, [id]);

  useEffect(() => {
    if (isEditing && textareaRef.current) {
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  }, [isEditing]);

  const todoDone = block?.todoDone || false;

  const expandedHeight = height || 160;
  const renderedHeight = collapsed ? 36 : expandedHeight;

  // The eyebrow is a quiet, non-interactive label identifying the
  // note's category. The category editor (previously hosted in the
  // context-view popover) was retired with that surface and will be
  // re-introduced when context view is re-imagined.
  const eyebrowSlot = (
    <span
      data-testid="note-category-eyebrow"
      className="text-block-eyebrow"
      style={{
        color: getEyebrowColorVar(eyebrowColor),
        flexShrink: 0,
      }}
    >
      {CATEGORY_LABELS[category]}
    </span>
  );

  const hasAiProvenance = !!blockData.aiProvenance;
  // M4 (2026-05-22) — Moe-spawned notes get a lightweight provenance
  // strip. See TextBlockNode for the full rationale.
  const hasMoeProvenance =
    !hasAiProvenance &&
    typeof blockData.sessionId === "string" &&
    blockData.sessionId.length > 0 &&
    typeof blockData.sourceMessageSequenceNum === "number";
  const surfaceBackground = hasAiProvenance ? "var(--color-block-bg)" : CATEGORY_TINT_BG[category];

  const onEditSlot = useCallback(() => {
    if (locked) return;
    setIsEditing(true);
  }, [locked]);

  const noteInner = (
    <div
      data-testid="note-block-node"
      data-category={category}
      className={`nodrag nopan${selected ? " block-selected" : ""}`}
      style={{
        width: width || 240,
        ...(revealed && !collapsed
          ? {
              minHeight: expandedHeight,
              maxHeight: NOTE_REVEAL_MAX_HEIGHT,
              overflow: "auto" as const,
            }
          : { height: renderedHeight, overflow: "hidden" as const }),
        transition: "height 120ms ease-out",
        background: surfaceBackground,
        border: hasAiProvenance
          ? "none"
          : locked
            ? "1px dashed var(--color-block-border)"
            : "1px solid var(--color-block-border)",
        borderRadius: hasAiProvenance ? 0 : 4,
        position: "relative",
        ...(selected
          ? ({
              outline: "2px solid var(--color-accent-amber)",
              outlineOffset: -1,
            } as CSSProperties)
          : null),
      }}
    >
      {locked && <LockIndicator />}

      {/* Mouse-only power-user shortcut (onDoubleClick below); the
          RevealToggleButton in metaSlot is the real keyboard/screen-
          reader-accessible control (see reveal-toggle-button.tsx for why
          this isn't a role="button" div). */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        data-testid="note-block-header-bar"
        onDoubleClick={handleToggleReveal}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 12px",
          borderBottom: collapsed ? "none" : "1px solid var(--color-block-divider)",
          background: "var(--color-block-header-bg)",
          minHeight: 36,
          position: "relative",
        }}
      >
        {category === "todo" && (
          <input
            type="checkbox"
            checked={todoDone}
            onChange={() => {
              updateBlock(id, { todoDone: !todoDone });
            }}
            className="nodrag nopan"
            style={{
              width: 14,
              height: 14,
              accentColor: "var(--color-semantic-success)",
              cursor: "pointer",
            }}
          />
        )}

        <BlockHeader
          title={title}
          onTitleChange={handleTitleChange}
          titlePlaceholder="Note"
          eyebrow={undefined}
          collapsed={collapsed}
          onToggleCollapse={handleToggleCollapse}
          metaSlot={
            <>
              {eyebrowSlot}
              {!collapsed && (
                <RevealToggleButton revealed={!!revealed} onToggle={handleToggleReveal} />
              )}
            </>
          }
          locked={locked}
          titleAriaLabel="Note title"
        />
      </div>

      {!collapsed && tags.length > 0 && (
        <div style={{ padding: "4px 12px 0" }}>
          <TagPills tags={tags} />
        </div>
      )}

      {!collapsed && (
        <InteractiveRow
          role="button"
          aria-label="Edit note content"
          tabIndex={locked ? -1 : 0}
          disabled={locked}
          className="nodrag nopan"
          style={{ padding: "8px 12px", flex: 1 }}
          onClick={() => !locked && !isEditing && setIsEditing(true)}
          onDoubleClick={() => !locked && setIsEditing(true)}
        >
          {isEditing && !locked ? (
            <textarea
              ref={textareaRef}
              defaultValue={content}
              aria-label="Note content"
              onChange={(e) => handleContentChange(e.target.value)}
              onBlur={handleBlur}
              className="text-block-dense"
              style={{
                width: "100%",
                height: "100%",
                minHeight: 60,
                background: "transparent",
                border: "none",
                outline: "none",
                resize: "none",
                color: "var(--color-ink-dark)",
              }}
            />
          ) : content ? (
            <div
              className={NOTE_PROSE_CLASS}
              style={{
                fontFamily: "var(--font-body)",
                color: "var(--color-ink-dark)",
              }}
            >
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{ img: moeMarkdownComponents.img, ...canvasMarkdownLinkComponents }}
              >
                {content}
              </ReactMarkdown>
            </div>
          ) : (
            <div
              data-testid="note-empty-state"
              className="text-block-aside"
              style={{
                color: "var(--color-ink-light)",
              }}
            >
              {CATEGORY_EMPTY_PROMPT[category]}
            </div>
          )}
        </InteractiveRow>
      )}

      <Handle
        type="source"
        position={Position.Right}
        className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
      />
      <Handle
        type="target"
        position={Position.Left}
        className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
      />
    </div>
  );

  // AI-provenance ("Moe artifact") body — used when the note carries
  // aiProvenance (the tolerant "experts" engine maps research markdown
  // onto a NoteBlock). Three reasons this can't reuse `noteInner`:
  //   1. The AIProvenanceShell already supplies a title bar + footer.
  //      Rendering the note's own header bar (collapse + category
  //      eyebrow + title) stacked a SECOND title bar under the shell's
  //      ("RESEARCH RESULT …" then "REFERENCE ▸ …") — the double chrome
  //      + uneven padding the analyst flagged.
  //   2. `noteInner` pins a fixed `height` and clips with
  //      `overflow: hidden`, and `note` is non-resizable in the shell's
  //      DEFAULT_RESIZE. A multi-section report was cut off mid-sentence
  //      with no way to scroll or grow. This body uses `minHeight` +
  //      `overflow: auto` so it grows to fit (React Flow pins only node
  //      width, not height) — the same pattern agent-result uses.
  //   3. Reports need real section hierarchy (MOE_ARTIFACT_PROSE_CLASS),
  //      which is heavier than the flat short-note styling.
  const aiArtifactInner = (
    <div
      data-testid="note-block-node"
      data-category={category}
      className={`nodrag nopan${selected ? " block-selected" : ""}`}
      style={{
        width: width || 240,
        minHeight: height || 160,
        background: "var(--color-block-bg)",
        border: "none",
        borderRadius: 0,
        overflow: "auto",
        position: "relative",
        padding: "12px 16px",
        ...(selected
          ? ({
              outline: "2px solid var(--color-accent-amber)",
              outlineOffset: -1,
            } as CSSProperties)
          : null),
      }}
    >
      {locked && <LockIndicator />}

      {isEditing && !locked ? (
        <textarea
          ref={textareaRef}
          defaultValue={content}
          aria-label="Note content"
          onChange={(e) => handleContentChange(e.target.value)}
          onBlur={handleBlur}
          className="text-block-dense"
          style={{
            width: "100%",
            minHeight: 200,
            background: "transparent",
            border: "none",
            outline: "none",
            resize: "vertical",
            color: "var(--color-ink-dark)",
          }}
        />
      ) : content ? (
        // Render markdown directly — NOT wrapped in a click-to-edit
        // button. The report body contains source links (`## Sources`)
        // and inline citations; a wrapping <button> would both nest
        // invalid <a>-in-<button> and swallow the link click, re-eating
        // the sources the analyst needs. Editing is reachable via the
        // shell's pencil slot (extraSlots={["edit"]} → onEditSlot). Links
        // open the Sources panel (B2) so the canvas artifact stays put.
        <div
          data-testid="note-artifact-body"
          className={MOE_ARTIFACT_PROSE_CLASS}
          style={{
            fontFamily: "var(--font-body)",
            color: "var(--color-ink-dark)",
          }}
        >
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              img: moeMarkdownComponents.img,
              ...canvasMarkdownLinkComponents,
            }}
          >
            {content}
          </ReactMarkdown>
        </div>
      ) : (
        <div
          data-testid="note-empty-state"
          className="text-block-aside"
          style={{ color: "var(--color-ink-light)" }}
        >
          {CATEGORY_EMPTY_PROMPT[category]}
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
      />
      <Handle
        type="target"
        position={Position.Left}
        className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
      />
    </div>
  );

  return (
    <BlockShell
      blockId={id}
      blockType="note"
      selected={!!selected}
      locked={locked}
      moeLabel={moeLabel}
      extraSlots={["edit"]}
      onEdit={onEditSlot}
      // Spec §11 OQ 5 — note uses double-click inside the body for
      // edit (existing behavior); we opt out of the shell's default
      // double-click-expand fallback to avoid the conflict.
      doubleClickToExpand={false}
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
          {aiArtifactInner}
        </AIProvenanceShell>
      ) : hasMoeProvenance ? (
        <AIProvenanceShell
          blockId={id}
          title={blockData.title}
          provenance={{
            kind: "moe-spawn",
            sessionId: blockData.sessionId!,
            sourceMessageSequenceNum: blockData.sourceMessageSequenceNum!,
          }}
        >
          {noteInner}
        </AIProvenanceShell>
      ) : (
        noteInner
      )}
    </BlockShell>
  );
});

function getEyebrowColorVar(c: BlockHeaderEyebrowColor): string {
  switch (c) {
    case "info":
      return "var(--color-semantic-info)";
    case "success":
      return "var(--color-semantic-success)";
    case "warning":
      return "var(--color-semantic-warning)";
    case "error":
      return "var(--color-semantic-error)";
    default:
      return "var(--color-ink-light)";
  }
}
