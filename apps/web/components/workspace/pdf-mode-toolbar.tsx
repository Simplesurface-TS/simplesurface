"use client";

/**
 * Sprint 15.5 — tri-modal mode picker for the PDF viewer.
 *
 * Three modes per Joshua's spec:
 *  - cursor-text: native browser text-drag selection (today's UX)
 *  - box-text:    drag rectangle → programmatic native text
 *                 selection of the underlying spans
 *  - snapshot:    drag rectangle → client-side canvas rasterize
 *                 → image preview → confirm to canvas
 *
 * Mounted floating top-center inside the PDF viewport (Sprint
 * 15.5 plan §2.b — Joshua's locked location). Three icon-buttons
 * with tooltips. Active mode gets the accent-amber background.
 */

import { MousePointer2, BoxSelect, Camera } from "lucide-react";

export type PdfMode = "cursor-text" | "box-text" | "snapshot";

export interface PdfModeToolbarProps {
  mode: PdfMode;
  onChange: (mode: PdfMode) => void;
}

interface ModeChip {
  id: PdfMode;
  label: string;
  hint: string;
  Icon: typeof MousePointer2;
}

const CHIPS: ModeChip[] = [
  {
    id: "cursor-text",
    label: "Cursor select",
    hint: "Click + drag through text",
    Icon: MousePointer2,
  },
  {
    id: "box-text",
    label: "Box-text",
    hint: "Drag a box; text under it gets selected",
    Icon: BoxSelect,
  },
  {
    id: "snapshot",
    label: "Snapshot",
    hint: "Drag a box; capture the area as an image",
    Icon: Camera,
  },
];

export function PdfModeToolbar({ mode, onChange }: PdfModeToolbarProps) {
  return (
    <div
      data-testid="pdf-mode-toolbar"
      className="sticky top-2 z-30 mx-auto flex w-fit items-center gap-0.5 bg-paper-white border border-paper-parchment rounded-lg shadow-elevation-2 px-1 py-0.5"
    >
      {CHIPS.map((chip) => {
        const active = chip.id === mode;
        return (
          <button
            key={chip.id}
            type="button"
            data-testid={`pdf-mode-chip-${chip.id}`}
            data-active={active}
            onClick={() => onChange(chip.id)}
            title={`${chip.label} — ${chip.hint}`}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] transition-all duration-fast whitespace-nowrap ${
              active
                ? "bg-accent-amber/20 text-ink-dark font-medium"
                : "text-ink-medium hover:bg-paper-sand hover:text-ink-dark"
            }`}
          >
            <chip.Icon size={12} />
            <span>{chip.label}</span>
          </button>
        );
      })}
    </div>
  );
}
