"use client";

/**
 * Text block — Phase 2 (BlockShell migration).
 *
 * Spec ref: `docs/CANVAS_BLOCK_SHELL_SPEC.md` §§ 5, 9; audit P0.2.
 *
 * Sprint 38B / 39C introduced the V2 redesign (StaticProse + Tiptap
 * 2-mode). Phase 2 retires BlockFrame and wraps the body in
 * BlockShell, fixing:
 *   - P0.2: entire body is `nodrag nopan` so click events reach the
 *     prose; Grip is the only drag handle.
 *   - P0.2: `onDoubleClick` fallback enters edit mode if the single-
 *     click path loses to React Flow's drag-threshold (it shouldn't
 *     anymore, but the fallback is cheap insurance).
 *   - P2.1 (audit): `useCanvasStore((s) => s.blocks)` selector
 *     replaced with `useBlock(id)` via shell context — single
 *     subscription per block tree.
 *
 * Post-Phase-2 P0 regression fix (2026-05-13): an explicit
 * `tiptap.setEditable(...)` useEffect now syncs the editor's editable
 * state to `editing`. Tiptap React's `useEditor` hook ignores the
 * `editable` option on re-render (it preserves `editor.isEditable`
 * via `setOptions({ ..., editable: editor.isEditable })`), so without
 * this effect the editor stayed read-only after the very first
 * mount — clicks selected the block but typing did nothing. Mirrors
 * `agent-result-block-node.tsx`'s pattern.
 *
 * BlockShell handles drag, expand, Moe push, context view, delete,
 * and edit slot wiring (spec §2.2). The body owns ONLY the title row,
 * Tiptap editor, static prose, and caption (spec §5 — "Text" row).
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useEditor as useTiptapEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import type { TextBlockData, BlockTag } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { suggestTitleFromContent } from "@/lib/title-suggest";
import { openSourceInPane } from "@/components/citation/open-source";
import { nearestTableTitle, useSlashCommand } from "../slash-command";
import { COMMAND_COPY, askForBox, fillAsk } from "@simplesurface/shared";
import { SelectionToolbar } from "../selection-toolbar";
import { RichTextToolbar } from "../rich-text-toolbar";
import { TagPills, LockIndicator } from "./shared";
import { BlockShell, useBlock } from "./_block-shared/block-shell";
import { BlockHeader } from "./_block-shared/block-header";
import { BlockCard } from "./_block-shared/block-card";
import { AIProvenanceShell } from "@/components/canvas/blocks/ai-provenance-shell";

interface TextBlockNodeData {
  blockData: TextBlockData;
  tags: BlockTag[];
  locked: boolean;
  width: number;
  height: number;
  [key: string]: unknown;
}

export const TextBlockNode = memo(function TextBlockNode({ id, data, selected }: NodeProps) {
  const { blockData, tags, locked, width } = data as TextBlockNodeData;
  const updateBlock = useCanvasStore((s) => s.updateBlock);
  const addBlock = useCanvasStore((s) => s.addBlock);
  const openMoeWithContext = useWorkspaceStore((s) => s.openMoeWithContext);
  // P2.1 fix — single-id subscription instead of `s.blocks` array
  // subscription. Block body reads its own canonical data through
  // BlockShell's context; this useBlock() call is only needed by the
  // slash-command handler that creates a NEW table-block adjacent to
  // this text block (position lookup), which is a cold path.
  const block = useBlock(id);

  // Reading mode flag — see existing comments below.
  const [editing, setEditing] = useState(false);
  /**
   * True while the toolbar's link dialog is up. Our own dialogs take
   * DOM focus (the retired `window.prompt` did not), so without this
   * the editor's blur would drop the block out of edit mode and
   * unmount the dialog mid-use. A ref, not state: `onBlur` is read
   * from the editor instance created once on mount.
   */
  const linkDialogOpenRef = useRef(false);
  const pendingCursorCoordRef = useRef<{ x: number; y: number } | null>(null);
  const proseContainerRef = useRef<HTMLDivElement>(null);

  /* ── Title field ─────────────────────────────────────────────── */

  const handleTitleChange = useCallback(
    (next: string) => {
      const trimmed = next.trim();
      const nextTitle = trimmed.length > 0 ? trimmed : undefined;
      updateBlock(id, {
        data: { ...blockData, title: nextTitle },
      });
    },
    [blockData, id, updateBlock]
  );

  const suggestedTitle = useMemo(
    () => suggestTitleFromContent(blockData.content),
    [blockData.content]
  );
  const titlePlaceholder = suggestedTitle ?? "Untitled note";

  /* ── Slash command ────────────────────────────────────────────── */

  const handleSlashAction = useCallback(
    (actionId: string) => {
      const content = blockData.content?.replace(/<[^>]*>/g, "").trim() || "";
      const preview = content.slice(0, 28).trim();
      const labelFromTitle = blockData.title
        ? `Text — "${blockData.title}"`
        : preview
          ? `Text — "${preview}${content.length > 28 ? "…" : ""}"`
          : "Selected text block";

      if (actionId === "insert_table") {
        const now = new Date().toISOString();
        addBlock({
          id: crypto.randomUUID(),
          type: "table",
          x: (block?.x ?? 200) + 40,
          y: (block?.y ?? 200) + (block?.height ?? 120) + 20,
          width: 480,
          height: 240,
          data: {
            type: "table",
            columns: [
              { id: "c1", name: "Name", type: "text" },
              { id: "c2", name: "Value", type: "text" },
              { id: "c3", name: "Notes", type: "text" },
            ],
            rows: [
              { id: crypto.randomUUID(), cells: { c1: "", c2: "", c3: "" } },
              { id: crypto.randomUUID(), cells: { c1: "", c2: "", c3: "" } },
            ],
          },
          tags: [],
          locked: false,
          createdAt: now,
          updatedAt: now,
        });
        return;
      }
      // An ask: the sentence lands in Moe's box and the analyst presses Send. A long block is cut to its start.
      const copy = COMMAND_COPY[actionId];
      if (!copy?.ask) return;
      const blockStart = content.slice(0, 200).trim();
      const table = nearestTableTitle(useCanvasStore.getState().blocks, {
        x: block?.x ?? 0,
        y: block?.y ?? 0,
      });
      const ask =
        copy.askBare && !blockStart
          ? copy.askBare
          : fillAsk(copy.ask, { block: blockStart, table: table ?? "" });
      openMoeWithContext({ source: "block", blockId: id, label: labelFromTitle }, askForBox(ask));
    },
    [id, blockData.content, blockData.title, block, openMoeWithContext, addBlock]
  );

  const { slashCommandExtension, menu } = useSlashCommand(handleSlashAction, () => ({
    table_block:
      nearestTableTitle(useCanvasStore.getState().blocks, {
        x: block?.x ?? 0,
        y: block?.y ?? 0,
      }) !== null,
  }));

  const handleUpdate = useCallback(
    ({ editor }: { editor: { getHTML: () => string } }) => {
      const content = editor.getHTML();
      // The words are the same (content set again to what it was, say): nothing to save or send.
      if (content === (blockData.content || "")) return;
      updateBlock(id, {
        data: { ...blockData, type: "text", content },
      });
    },
    [blockData, id, updateBlock]
  );

  const tiptap = useTiptapEditor({
    immediatelyRender: false,
    extensions: [
      // StarterKit v3 bundles Underline + Link. We configure Link
      // here so the rendered <a> carries the canvas's amber accent
      // class and safe target/rel; defaults would leave a plain
      // anchor that competes with the editor's typography.
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {
            class: "underline text-accent-amber-dark",
            rel: "noopener noreferrer",
            target: "_blank",
          },
        },
      }),
      Placeholder.configure({ placeholder: "Start typing... (/ for commands)" }),
      slashCommandExtension,
    ],
    content: blockData.content || "",
    editable: !locked && editing,
    onUpdate: handleUpdate,
    onBlur: () => {
      // Focus went into our link dialog, not out of the block.
      if (linkDialogOpenRef.current) return;
      setEditing(false);
      // My shared block: the last keystrokes go to the other canvases now, not after the save's pause.
      useCanvasStore.getState().saveSharedNow(id);
    },
    editorProps: {
      attributes: {
        class: "blitz-text-block-editor",
        style: `
          outline: none;
          font-family: var(--font-body);
          font-size: 14px;
          line-height: 1.6;
          color: var(--color-ink-black);
          min-height: 40px;
        `.replace(/\n/g, ""),
      },
    },
  });

  // A change from elsewhere (the author's edit reaching a shared block on my canvas, Moe, undo) shows here only while
  // nobody is typing in this editor, so it never moves a cursor. It is not an edit of mine: no update, no save.
  useEffect(() => {
    if (!tiptap || editing) return;
    const current = tiptap.getHTML();
    if (current !== (blockData.content || "")) {
      tiptap.commands.setContent(blockData.content || "", { emitUpdate: false });
    }
  }, [tiptap, editing, blockData.content]);

  // P0 regression fix — `editable` is captured at editor creation and
  // is NOT re-applied when the option changes (Tiptap React preserves
  // `editor.isEditable` across rerenders by design; see
  // `@tiptap/react` v3.22 `EditorInstanceManager.onRender` — when
  // deps.length === 0 the manager calls `setOptions` but forces
  // `editable: editor.isEditable`, ignoring the new prop). The editor
  // is created with `editable: false` (because `editing` starts
  // false), so flipping `editing` to true without an explicit
  // `setEditable(true)` leaves Tiptap mounted but read-only: clicks
  // place no cursor, keystrokes do nothing, and the user sees a
  // "selected but uneditable" block. Mirror agent-result-block's
  // explicit sync.
  useEffect(() => {
    if (!tiptap) return;
    const nextEditable = !locked && editing;
    if (tiptap.isEditable !== nextEditable) {
      tiptap.setEditable(nextEditable);
    }
  }, [tiptap, editing, locked]);

  useEffect(() => {
    if (!tiptap) return;
    if (!editing) return;
    const coord = pendingCursorCoordRef.current;
    pendingCursorCoordRef.current = null;
    const raf = requestAnimationFrame(() => placeCursorAtCoord(tiptap, coord));
    return () => cancelAnimationFrame(raf);
  }, [tiptap, editing]);

  /* ── Click-to-edit + double-click fallback (P0.2) ─────────────── */

  // Sprint M3-B (B1) — a click landing on a rendered `<a>` inside the
  // static-HTML prose (either a Moe-converted `[label](url)` citation or
  // a user-typed Tiptap link) opens the Sources panel instead of falling
  // through to click-to-edit or the anchor's own new-tab default. Returns
  // true when it handled the click so the caller skips edit-entry.
  const handleLinkClick = useCallback((e: ReactMouseEvent<HTMLDivElement>): boolean => {
    const target = e.target;
    if (!(target instanceof Element)) return false;
    const anchor = target.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return false;
    e.preventDefault();
    e.stopPropagation();
    void openSourceInPane(anchor.href);
    return true;
  }, []);

  const handleStaticProseClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (handleLinkClick(e)) return;
      if (locked) return;
      pendingCursorCoordRef.current = { x: e.clientX, y: e.clientY };
      setEditing(true);
    },
    [locked, handleLinkClick]
  );

  // P0.2 — double-click fallback. The entire BlockShell body is now
  // nodrag nopan, so single-click should always reach the prose; the
  // fallback is cheap insurance against any future surface that
  // intercepts pointer events.
  const handleStaticProseDoubleClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (handleLinkClick(e)) return;
      if (locked) return;
      pendingCursorCoordRef.current = { x: e.clientX, y: e.clientY };
      setEditing(true);
    },
    [locked, handleLinkClick]
  );

  /* ── Moe label ─────────────────────────────────────────────────── */

  const plainText = (blockData.content || "").replace(/<[^>]*>/g, "").trim();
  const preview = plainText.slice(0, 28);
  const moeLabel = blockData.title
    ? `Text — "${blockData.title}"`
    : preview
      ? `Text — "${preview}${plainText.length > 28 ? "…" : ""}"`
      : "Selected text block";

  /* ── Edit slot handler for floating panel ─────────────────────── */

  const onEditSlot = useCallback(() => {
    if (locked) return;
    pendingCursorCoordRef.current = null;
    setEditing(true);
  }, [locked]);

  /* ── Render ───────────────────────────────────────────────────── */

  const hasAiProvenance = !!blockData.aiProvenance;
  // M4 (2026-05-22) — Moe-spawned blocks (via spawn_canvas_block)
  // get a lightweight provenance strip. Mutually exclusive with the
  // full AIProvenanceShell — skill-spawned blocks render the full
  // shell, Moe-chat-spawned blocks render the strip, analyst-built
  // blocks render bare. The discriminator is `aiProvenance ? full :
  // (sessionId + sequenceNum) ? strip : bare`.
  const hasMoeProvenance =
    !hasAiProvenance &&
    typeof blockData.sessionId === "string" &&
    blockData.sessionId.length > 0 &&
    typeof blockData.sourceMessageSequenceNum === "number";

  // The card body. EVERYTHING inside is nodrag nopan — the only drag
  // affordance is the Grip button in the BlockShell's floating panel.
  const cardInner = (
    <BlockCard
      data-testid="text-block-node"
      selected={!!selected}
      locked={locked}
      width={width || 360}
      height="100%"
      style={{
        padding: "12px 16px",
        overflow: "auto",
        position: "relative",
        minHeight: 48,
      }}
      // P0.2 — entire card body is non-draggable. The Grip button in
      // BlockShell's floating panel is the only drag region.
      className="nodrag nopan"
      onDoubleClick={handleStaticProseDoubleClick}
    >
      {locked && <LockIndicator />}
      <TagPills tags={tags} />

      {!hasAiProvenance && (
        <div style={{ marginBottom: 8 }}>
          <BlockHeader
            title={blockData.title}
            onTitleChange={handleTitleChange}
            titlePlaceholder={titlePlaceholder}
            locked={locked}
            titleAriaLabel="Text block title"
          />
        </div>
      )}

      <div className="nodrag nopan" style={{ minHeight: 40 }} ref={proseContainerRef}>
        {editing && tiptap && !locked ? (
          <>
            <EditorContent editor={tiptap} />
            {/* Format chip (top) + Moe chip (above selection) coexist.
                See rich-text-toolbar.tsx header for the keep-separate
                rationale. */}
            <RichTextToolbar
              editor={tiptap}
              onLinkDialogOpenChange={(open) => {
                linkDialogOpenRef.current = open;
              }}
            />
            <SelectionToolbar editor={tiptap} blockId={id} />
            {menu}
          </>
        ) : (
          <StaticProse
            html={blockData.content || ""}
            empty={plainText.length === 0}
            onClick={handleStaticProseClick}
            onDoubleClick={handleStaticProseDoubleClick}
            locked={locked}
          />
        )}
      </div>

      {blockData.caption && (
        <div
          data-testid="text-block-caption"
          className="text-block-meta"
          style={{
            marginTop: 6,
            color: "var(--color-ink-light)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
          title={blockData.caption}
        >
          {blockData.caption}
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
    </BlockCard>
  );

  return (
    <BlockShell
      blockId={id}
      blockType="text"
      selected={!!selected}
      locked={locked}
      moeLabel={moeLabel}
      extraSlots={["edit"]}
      onEdit={onEditSlot}
      // Single-click on selected enters edit per spec §5; double-click
      // falls back to expand for parity with the rest of the suite.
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
          {cardInner}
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
          {cardInner}
        </AIProvenanceShell>
      ) : (
        cardInner
      )}
    </BlockShell>
  );
});

/**
 * Place the editor cursor at the screen-space coordinate where the
 * user clicked. (Existing behaviour — see prior file header for the
 * Q4 contract rationale.)
 */
export function placeCursorAtCoord(editor: Editor, coord: { x: number; y: number } | null): void {
  if (!coord) {
    editor.commands.focus("start");
    return;
  }
  const result = editor.view.posAtCoords({ left: coord.x, top: coord.y });
  if (result == null) {
    editor.commands.focus("start");
    return;
  }
  editor.commands.focus();
  editor.commands.setTextSelection(result.pos);
}

function StaticProse({
  html,
  empty,
  onClick,
  onDoubleClick,
  locked,
}: {
  html: string;
  empty: boolean;
  onClick: (e: ReactMouseEvent<HTMLDivElement>) => void;
  onDoubleClick: (e: ReactMouseEvent<HTMLDivElement>) => void;
  locked: boolean;
}) {
  if (empty) {
    return (
      <div
        data-testid="text-block-empty-prose"
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClick(e as unknown as ReactMouseEvent<HTMLDivElement>);
          }
        }}
        role="button"
        aria-disabled={locked || undefined}
        tabIndex={locked ? -1 : 0}
        className="text-block-aside"
        style={{
          color: "var(--color-ink-light)",
          minHeight: 40,
          cursor: locked ? "default" : "text",
          padding: "2px 0",
        }}
      >
        Start typing... (/ for commands)
      </div>
    );
  }
  return (
    <div
      data-testid="text-block-static-prose"
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick(e as unknown as ReactMouseEvent<HTMLDivElement>);
        }
      }}
      role="button"
      aria-disabled={locked || undefined}
      tabIndex={locked ? -1 : 0}
      className="text-block-body blitz-text-block-static"
      style={{
        color: "var(--color-ink-black)",
        cursor: locked ? "default" : "text",
        outline: "none",
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
