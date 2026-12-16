"use client";

/**
 * Keyboard shortcuts help modal. Triggered by pressing "?" on a workspace page, or by the palette's "Keyboard
 * shortcuts" row. Both dispatch the custom event "blitz:open-shortcuts-help" so this component can live wherever
 * it's convenient in the tree.
 */

import { useEffect, useState } from "react";
import { X, Keyboard } from "lucide-react";
import { SHORTCUT_COPY as C } from "@simplesurface/shared";

interface Shortcut {
  combo: string[];
  label: string;
  group: "Navigation" | "Panels" | "Canvas" | "Editing";
}

/** Every bound shortcut. The words are shared (SHORTCUT_COPY), so the palette and this list say the same thing. */
const SHORTCUTS: Shortcut[] = [
  { combo: ["Ctrl", "K"], label: C.palette, group: "Navigation" },
  { combo: ["Ctrl", "Alt", "1-9"], label: C.tabN, group: "Navigation" },
  { combo: ["Ctrl", "Alt", "PageDown"], label: C.nextTab, group: "Navigation" },
  { combo: ["Ctrl", "Alt", "PageUp"], label: C.prevTab, group: "Navigation" },
  { combo: ["Ctrl", "Alt", "W"], label: C.closeTab, group: "Navigation" },
  { combo: ["Esc"], label: C.escape, group: "Navigation" },
  { combo: ["?"], label: C.help, group: "Navigation" },
  { combo: ["Ctrl", "\\"], label: C.sidebar, group: "Panels" },
  { combo: ["Ctrl", "M"], label: C.moe, group: "Panels" },
  { combo: ["Ctrl", "Shift", "C"], label: C.canvas, group: "Panels" },
  { combo: ["Ctrl", "Shift", "D"], label: C.documents, group: "Panels" },
  { combo: ["Ctrl", "Shift", "B"], label: C.newBlock, group: "Canvas" },
  { combo: ["Del"], label: C.del, group: "Canvas" },
  { combo: ["Ctrl", "Z"], label: C.undo, group: "Canvas" },
  { combo: ["Ctrl", "Shift", "Z"], label: C.redo, group: "Canvas" },
  { combo: ["Ctrl", "Y"], label: C.redo, group: "Canvas" },
  { combo: ["Ctrl", "S"], label: C.save, group: "Editing" },
  { combo: ["/"], label: C.commands, group: "Editing" },
];

export function ShortcutsHelpModal() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("blitz:open-shortcuts-help", onOpen);
    return () => window.removeEventListener("blitz:open-shortcuts-help", onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  const groups = SHORTCUTS.reduce<Record<string, Shortcut[]>>((acc, s) => {
    if (!acc[s.group]) acc[s.group] = [];
    acc[s.group].push(s);
    return acc;
  }, {});

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-[95] flex items-start justify-center pt-[12vh] px-4"
    >
      <button
        type="button"
        aria-label="Close keyboard shortcuts help"
        onClick={() => setOpen(false)}
        className="absolute inset-0 bg-ink-black/30 backdrop-blur-[2px] cursor-default"
      />
      <div
        role="dialog"
        aria-label="Keyboard shortcuts"
        className="relative w-full max-w-md bg-paper-white border border-paper-parchment rounded-lg shadow-elevation-2 overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-paper-parchment">
          <div className="flex items-center gap-2">
            <Keyboard size={14} className="text-accent-amber" />
            <span className="text-[13px] font-semibold text-ink-black">Keyboard shortcuts</span>
          </div>
          <button
            onClick={() => setOpen(false)}
            className="w-6 h-6 flex items-center justify-center rounded-md text-ink-light hover:bg-paper-sand hover:text-ink-dark transition-colors duration-fast cursor-pointer"
            aria-label="Close keyboard shortcuts help"
          >
            <X size={12} />
          </button>
        </div>
        <div className="px-4 py-3 max-h-[60vh] overflow-y-auto">
          {Object.keys(groups).map((g) => (
            <div key={g} className="mb-3 last:mb-0">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-ink-light mb-1">
                {g}
              </div>
              <div className="flex flex-col gap-0.5">
                {groups[g].map((s) => (
                  <div
                    key={s.label}
                    className="flex items-center justify-between gap-4 py-1 text-[12px]"
                  >
                    <span className="text-ink-dark flex-1">{s.label}</span>
                    <span className="flex gap-1 flex-shrink-0">
                      {s.combo.map((k, i) => (
                        <kbd
                          key={i}
                          className="font-mono text-[10px] text-ink-medium bg-paper-sand border border-paper-parchment px-1.5 py-px rounded-sm"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
