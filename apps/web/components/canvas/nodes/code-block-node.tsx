"use client";

/**
 * Code block — first-class code primitive on the canvas.
 *
 * Spawned by Moe's `spawn_canvas_block({ blockType: "code" })` for source
 * code / config / commands the analyst wants to keep verbatim, or created
 * by an analyst converting a fenced-markdown text block. The data shape
 * (`CodeBlockData` = { content, language, filename? }) and Moe's read path
 * (the `read_block` digest) already shipped; this is the missing renderer.
 *
 * Rendering is intentionally plain monospace — there is no syntax
 * highlighter dependency in the bundle, and `CodeBlockData.language`
 * documents that the renderer "falls back to plaintext". A styled `<pre>`
 * keeps the block dependency-free and the source copy-paste-clean (the
 * BlockShell universal Copy slot serializes the raw `content`).
 *
 * Chrome mirrors NoteBlockNode: BlockShell owns hover/select chrome + the
 * floating action panel (drag / expand / copy / delete / edit); the body is
 * `nodrag nopan` so editing never loses to the drag threshold. A Moe-spawned
 * block (carries sessionId + sourceMessageSequenceNum) wraps in
 * AIProvenanceShell for the canvas → chat "Ask Moe" navigation, exactly like
 * text / note / image blocks.
 */

import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { InteractiveRow } from "@simplesurface/ui";
import type { CodeBlockData, BlockTag } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { TagPills, LockIndicator } from "./shared";
import { BlockShell } from "./_block-shared/block-shell";
import { BlockHeader } from "./_block-shared/block-header";
import { AIProvenanceShell } from "@/components/canvas/blocks/ai-provenance-shell";

interface CodeBlockNodeData {
  blockData: CodeBlockData;
  tags: BlockTag[];
  locked: boolean;
  width: number;
  height: number;
  [key: string]: unknown;
}

export const CodeBlockNode = memo(function CodeBlockNode({ id, data, selected }: NodeProps) {
  const { blockData, tags, locked, width, height } = data as CodeBlockNodeData;
  const updateBlock = useCanvasStore((s) => s.updateBlock);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [isEditing, setIsEditing] = useState(false);

  const { content, language, filename, title } = blockData;
  const lang = (language || "plaintext").trim() || "plaintext";

  const preview = (content || "").slice(0, 32).trim();
  const moeLabel = title
    ? `Code — ${title}`
    : filename
      ? `Code — ${filename}`
      : preview
        ? `Code — "${preview}${(content || "").length > 32 ? "…" : ""}"`
        : `Code — ${lang}`;

  const handleTitleChange = useCallback(
    (newTitle: string) => {
      const trimmed = newTitle.trim();
      updateBlock(id, {
        data: { ...blockData, title: trimmed.length > 0 ? trimmed : undefined },
      });
    },
    [id, blockData, updateBlock]
  );

  const handleContentChange = useCallback(
    (newContent: string) => {
      updateBlock(id, { data: { ...blockData, content: newContent } });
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

  const onEditSlot = useCallback(() => {
    if (locked) return;
    setIsEditing(true);
  }, [locked]);

  // Language + filename live in the header's meta slot — a quiet,
  // non-interactive label identifying the grammar / source file.
  const metaSlot = (
    <span
      data-testid="code-block-meta"
      className="text-block-eyebrow"
      style={{ color: "var(--color-ink-light)", flexShrink: 0, display: "flex", gap: 6 }}
    >
      <span style={{ textTransform: "uppercase", letterSpacing: "0.04em" }}>{lang}</span>
      {filename ? (
        <span
          data-testid="code-block-filename"
          style={{
            fontFamily: "var(--font-mono, monospace)",
            color: "var(--color-ink-mid, var(--color-ink-light))",
          }}
        >
          {filename}
        </span>
      ) : null}
    </span>
  );

  const codeInner = (
    <div
      data-testid="code-block-node"
      data-language={lang}
      className={`nodrag nopan${selected ? " block-selected" : ""}`}
      style={{
        width: width || 560,
        height: height || 320,
        background: "var(--color-block-bg)",
        border: locked
          ? "1px dashed var(--color-block-border)"
          : "1px solid var(--color-block-border)",
        borderRadius: 4,
        overflow: "hidden",
        position: "relative",
        display: "flex",
        flexDirection: "column",
        ...(selected
          ? ({ outline: "2px solid var(--color-accent-amber)", outlineOffset: -1 } as CSSProperties)
          : null),
      }}
    >
      {locked && <LockIndicator />}

      <div
        data-testid="code-block-header-bar"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 12px",
          borderBottom: "1px solid var(--color-block-divider)",
          background: "var(--color-block-header-bg)",
          minHeight: 36,
          position: "relative",
        }}
      >
        <BlockHeader
          title={title}
          onTitleChange={handleTitleChange}
          titlePlaceholder="Code"
          eyebrow={undefined}
          metaSlot={metaSlot}
          locked={locked}
          titleAriaLabel="Code block title"
        />
      </div>

      {tags.length > 0 && (
        <div style={{ padding: "4px 12px 0" }}>
          <TagPills tags={tags} />
        </div>
      )}

      <InteractiveRow
        role="button"
        aria-label="Edit code"
        tabIndex={locked ? -1 : 0}
        disabled={locked}
        className="nodrag nopan"
        style={{ padding: 0, flex: 1, minHeight: 0, display: "flex" }}
        onClick={() => !locked && !isEditing && setIsEditing(true)}
        onDoubleClick={() => !locked && setIsEditing(true)}
      >
        {isEditing && !locked ? (
          <textarea
            ref={textareaRef}
            defaultValue={content}
            aria-label="Code content"
            spellCheck={false}
            onChange={(e) => handleContentChange(e.target.value)}
            onBlur={handleBlur}
            style={{
              width: "100%",
              height: "100%",
              minHeight: 80,
              padding: "10px 12px",
              background: "var(--color-paper-sand, transparent)",
              border: "none",
              outline: "none",
              resize: "none",
              whiteSpace: "pre",
              overflow: "auto",
              fontFamily: "var(--font-mono, monospace)",
              fontSize: 12,
              lineHeight: 1.5,
              color: "var(--color-ink-dark)",
              tabSize: 2,
            }}
          />
        ) : content ? (
          <pre
            data-testid="code-block-body"
            style={{
              width: "100%",
              height: "100%",
              margin: 0,
              padding: "10px 12px",
              background: "var(--color-paper-sand, transparent)",
              overflow: "auto",
              whiteSpace: "pre",
              fontFamily: "var(--font-mono, monospace)",
              fontSize: 12,
              lineHeight: 1.5,
              color: "var(--color-ink-dark)",
              tabSize: 2,
            }}
          >
            <code>{content}</code>
          </pre>
        ) : (
          <div
            data-testid="code-empty-state"
            className="text-block-aside"
            style={{ padding: "10px 12px", color: "var(--color-ink-light)" }}
          >
            Empty code block — click to add code…
          </div>
        )}
      </InteractiveRow>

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

  // Moe-spawned code blocks get the lightweight provenance strip (canvas
  // → chat "Ask Moe" nav), same convention as text / note / image.
  const hasMoeProvenance =
    typeof blockData.sessionId === "string" &&
    blockData.sessionId.length > 0 &&
    typeof blockData.sourceMessageSequenceNum === "number";

  return (
    <BlockShell
      blockId={id}
      blockType="code"
      selected={!!selected}
      locked={locked}
      moeLabel={moeLabel}
      extraSlots={["edit"]}
      onEdit={onEditSlot}
      doubleClickToExpand={false}
    >
      {hasMoeProvenance ? (
        <AIProvenanceShell
          blockId={id}
          title={blockData.title}
          provenance={{
            kind: "moe-spawn",
            sessionId: blockData.sessionId!,
            sourceMessageSequenceNum: blockData.sourceMessageSequenceNum!,
          }}
        >
          {codeInner}
        </AIProvenanceShell>
      ) : (
        codeInner
      )}
    </BlockShell>
  );
});
