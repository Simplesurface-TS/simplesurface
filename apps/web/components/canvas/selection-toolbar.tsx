"use client";

import { useState, useEffect, useCallback } from "react";
import type { Editor } from "@tiptap/react";
import { Sparkles, Maximize2, RefreshCw } from "lucide-react";
import { createPortal } from "react-dom";
import { useWorkspaceStore } from "@/lib/workspace-store";

interface SelectionToolbarProps {
  editor: Editor | null;
  blockId: string;
  /** Unused since Pass 1; kept for backwards compat. */
  nodeContext?: string;
}

export function SelectionToolbar({ editor, blockId }: SelectionToolbarProps) {
  const openMoeWithContext = useWorkspaceStore((s) => s.openMoeWithContext);
  const [show, setShow] = useState(false);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  const updatePosition = useCallback(() => {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    if (from === to) {
      setShow(false);
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      setShow(false);
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0) {
      setShow(false);
      return;
    }
    // Sprint 3 (E-3) — anchor BELOW the selection instead of above.
    // RichTextToolbar (Tiptap BubbleMenu, `placement: "top"`) already
    // renders above the selection; this chip used to render above too
    // (`rect.top - 8` + `translate(-50%, -100%)`), so the two toolbars
    // collided/overlapped on any selection with both a format bar and
    // a Moe chip available. Moving this one below (`rect.bottom + 8`)
    // and growing downward keeps formatting on top, Moe below — no
    // z-index change needed (kept as-is per the fix direction).
    setPos({
      x: rect.left + rect.width / 2,
      y: rect.bottom + 8,
    });
    setShow(true);
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    editor.on("selectionUpdate", updatePosition);
    editor.on("blur", () => setShow(false));
    return () => {
      editor.off("selectionUpdate", updatePosition);
      editor.off("blur", () => setShow(false));
    };
  }, [editor, updatePosition]);

  const getSelectedText = useCallback(() => {
    if (!editor) return "";
    const { from, to } = editor.state.selection;
    return editor.state.doc.textBetween(from, to, " ");
  }, [editor]);

  if (!show) return null;

  const actions = [
    {
      id: "summarize",
      label: "Summarize",
      icon: Sparkles,
      getPrompt: (text: string) => `Summarize this concisely:\n\n${text}`,
    },
    {
      id: "expand",
      label: "Expand",
      icon: Maximize2,
      getPrompt: (text: string) =>
        `Expand on this with more detail, data, and analysis:\n\n${text}`,
    },
    {
      id: "rewrite",
      label: "Rewrite",
      icon: RefreshCw,
      getPrompt: (text: string) => `Rewrite this more clearly and professionally:\n\n${text}`,
    },
  ];

  return createPortal(
    <div
      style={{
        position: "fixed",
        left: pos.x,
        top: pos.y,
        // E-3 — grows downward from `rect.bottom + 8` now (was
        // `translate(-50%, -100%)` growing upward from `rect.top - 8`).
        transform: "translate(-50%, 0%)",
        zIndex: 10000,
      }}
    >
      <div
        className="flex items-center gap-0.5 bg-paper-white border border-paper-parchment rounded-md p-0.5 shadow-elevation-2"
        style={{ fontFamily: '"Inter", sans-serif' }}
      >
        {actions.map((action) => (
          <button
            key={action.id}
            onMouseDown={(e) => {
              e.preventDefault(); // prevent editor blur
              const text = getSelectedText();
              if (!text.trim()) return;
              const preview = text.slice(0, 28).trim();
              openMoeWithContext(
                {
                  source: "block",
                  blockId,
                  label: `Selection — "${preview}${text.length > 28 ? "…" : ""}"`,
                },
                action.getPrompt(text)
              );
            }}
            className="flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-ink-medium rounded-sm hover:bg-paper-sand hover:text-accent-amber-dark transition-all duration-fast whitespace-nowrap"
          >
            <action.icon size={11} />
            {action.label}
          </button>
        ))}
      </div>
    </div>,
    document.body
  );
}
