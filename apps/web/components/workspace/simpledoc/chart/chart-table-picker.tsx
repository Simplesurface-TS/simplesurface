"use client";

/**
 * "Chart" from the slash menu when the cursor is not at a table and the document has several: a small list of its
 * tables to choose from. Arrow keys move, Enter picks, Escape closes and the cursor goes back to the page.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BarChart3 } from "lucide-react";
import type { DocTable } from "./chart-tables";

export interface ChartTablePickerProps {
  tables: DocTable[];
  /** The row highlighted first (the table nearest the cursor), so Enter picks it. */
  initialIndex?: number;
  anchor: { top: number; left: number };
  onPick: (table: DocTable) => void;
  onClose: () => void;
}

/** "Revenue by year" / "Year, Revenue, Margin" — how a table is named in the list. */
export function tableLabel(table: DocTable, index: number): { title: string; detail: string } {
  const cols = table.columns.filter(Boolean).join(", ");
  const rows = `${table.rowCount} ${table.rowCount === 1 ? "row" : "rows"}`;
  return {
    title: table.caption || `Table ${index + 1}`,
    detail: cols ? `${cols} · ${rows}` : rows,
  };
}

export function ChartTablePicker({
  tables,
  initialIndex = 0,
  anchor,
  onPick,
  onClose,
}: ChartTablePickerProps) {
  const [index, setIndex] = useState(Math.min(Math.max(0, initialIndex), tables.length - 1));
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  return createPortal(
    <div
      ref={ref}
      role="listbox"
      aria-label="Pick the table to chart"
      tabIndex={-1}
      data-testid="chart-table-picker"
      className="fixed z-50 max-h-[280px] w-[300px] overflow-y-auto rounded-md border border-paper-parchment bg-paper-white py-1 shadow-elevation-2 focus:outline-none"
      style={{ top: anchor.top, left: anchor.left }}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setIndex((i) => (i + 1) % tables.length);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setIndex((i) => (i - 1 + tables.length) % tables.length);
        } else if (e.key === "Enter") {
          e.preventDefault();
          onPick(tables[index]!);
        } else if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose();
      }}
    >
      <div className="px-3 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-light">
        Chart which table?
      </div>
      {tables.map((t, i) => {
        const { title, detail } = tableLabel(t, i);
        return (
          <button
            key={t.pos}
            type="button"
            role="option"
            aria-selected={i === index}
            onMouseEnter={() => setIndex(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(t);
            }}
            className={`flex w-full items-start gap-2.5 px-3 py-1.5 text-left ${
              i === index ? "bg-paper-sand text-ink-black" : "text-ink-medium hover:bg-paper-sand"
            }`}
          >
            <BarChart3 size={15} className="mt-0.5 shrink-0" />
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium">{title}</span>
              <span className="block truncate text-[11px] text-ink-light">{detail}</span>
            </span>
          </button>
        );
      })}
    </div>,
    document.body
  );
}
