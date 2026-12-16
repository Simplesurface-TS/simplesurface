"use client";

/**
 * The small panel on a chart: type, title, which table, which column names the bars and which columns are plotted.
 * Changes apply at once (the chart redraws behind the panel). Escape or a click outside closes it.
 */
import { useEffect, useId, useRef, useState } from "react";
import { BarChart3, LineChart, PieChart, Trash2 } from "lucide-react";
import { CHART_KINDS, type ChartAttrs, type ChartKind } from "@simplesurface/simpledoc";
import { tableLabel } from "./chart-table-picker";
import type { DocTable } from "./chart-tables";

export interface ChartEditPopoverProps {
  attrs: Pick<ChartAttrs, "kind" | "title" | "labelCol" | "valueCols" | "tableId">;
  /** Every table of the document (the chart's own among them). */
  tables: DocTable[];
  /** The chart's table, null when it was deleted. */
  table: DocTable | null;
  /** Columns plotted right now (resolved: when none is chosen, the numeric ones). */
  plotted: number[];
  onChange: (patch: Partial<ChartAttrs>) => void;
  onRemove: () => void;
  onClose: () => void;
}

const KIND_LABEL: Record<ChartKind, string> = { bar: "Bar", line: "Line", pie: "Pie" };
const KIND_ICON = { bar: BarChart3, line: LineChart, pie: PieChart } as const;

const columnName = (name: string | undefined, i: number): string => name || `Column ${i + 1}`;

export function ChartEditPopover(props: ChartEditPopoverProps) {
  const { attrs, tables, table, plotted, onChange, onRemove, onClose } = props;
  const [title, setTitle] = useState(attrs.title);
  const ref = useRef<HTMLDivElement>(null);
  const uid = useId();

  useEffect(() => {
    setTitle(attrs.title);
  }, [attrs.title]);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button, input, select")?.focus();
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commitTitle = () => {
    if (title !== attrs.title) onChange({ title });
  };

  const columns = table?.columns ?? [];
  const toggleColumn = (c: number) => {
    const next = plotted.includes(c)
      ? plotted.filter((x) => x !== c)
      : [...plotted, c].sort((a, b) => a - b);
    if (next.length > 0) onChange({ valueCols: next });
  };

  const field = "text-[12px] font-medium text-ink-medium";
  const control =
    "w-full rounded-md border border-paper-parchment bg-paper-cream px-2 py-1 text-[13px] text-ink-black focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40";

  return (
    // Escape closes the panel from any control inside it.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={ref}
      role="dialog"
      aria-label="Chart settings"
      data-testid="chart-edit-popover"
      className="absolute right-2 top-10 z-20 w-[280px] space-y-3 rounded-md border border-paper-parchment bg-paper-white p-3 text-left shadow-elevation-2"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          commitTitle();
          onClose();
        }
      }}
    >
      <div role="group" aria-label="Chart type" className="flex gap-1">
        {CHART_KINDS.map((k) => {
          const Icon = KIND_ICON[k];
          const on = attrs.kind === k;
          return (
            <button
              key={k}
              type="button"
              aria-pressed={on}
              onClick={() => onChange({ kind: k })}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md border px-2 py-1 text-[12px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40 ${
                on
                  ? "border-accent-amber bg-accent-amber/15 text-ink-black"
                  : "border-paper-parchment text-ink-medium hover:bg-paper-sand"
              }`}
            >
              <Icon size={14} />
              {KIND_LABEL[k]}
            </button>
          );
        })}
      </div>

      <div className="space-y-1">
        <label htmlFor={`${uid}-title`} className={field}>
          Title
        </label>
        <input
          id={`${uid}-title`}
          value={title}
          maxLength={160}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitTitle();
            }
          }}
          className={control}
        />
      </div>

      {tables.length > 1 || !table ? (
        <div className="space-y-1">
          <label htmlFor={`${uid}-table`} className={field}>
            Table
          </label>
          <select
            id={`${uid}-table`}
            value={table?.tid ?? ""}
            onChange={(e) => {
              const next = tables.find((t) => t.tid === e.target.value);
              if (next) onChange({ tableId: next.tid, labelCol: 0, valueCols: [] });
            }}
            className={control}
          >
            {!table ? <option value="">Pick a table</option> : null}
            {tables
              .filter((t) => t.tid)
              .map((t) => (
                <option key={t.tid} value={t.tid!}>
                  {tableLabel(t, tables.indexOf(t)).title}
                </option>
              ))}
          </select>
        </div>
      ) : null}

      {table && columns.length > 1 ? (
        <>
          <div className="space-y-1">
            <label htmlFor={`${uid}-labels`} className={field}>
              Names come from
            </label>
            <select
              id={`${uid}-labels`}
              value={attrs.labelCol}
              onChange={(e) => {
                const labelCol = Number(e.target.value);
                onChange({ labelCol, valueCols: plotted.filter((c) => c !== labelCol) });
              }}
              className={control}
            >
              {columns.map((name, i) => (
                <option key={i} value={i}>
                  {columnName(name, i)}
                </option>
              ))}
            </select>
          </div>
          <fieldset className="space-y-1">
            <legend className={field}>Numbers to plot</legend>
            {columns.map((name, i) =>
              i === attrs.labelCol ? null : (
                <label key={i} className="flex items-center gap-2 text-[13px] text-ink-dark">
                  <input
                    type="checkbox"
                    checked={plotted.includes(i)}
                    disabled={plotted.includes(i) && plotted.length === 1}
                    onChange={() => toggleColumn(i)}
                    className="accent-[var(--color-accent-amber-dark)]"
                  />
                  <span className="truncate">{columnName(name, i)}</span>
                </label>
              )
            )}
          </fieldset>
        </>
      ) : null}

      <div className="flex items-center justify-between pt-1">
        <button
          type="button"
          onClick={onRemove}
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-medium text-semantic-error hover:bg-delete-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
        >
          <Trash2 size={13} />
          Remove chart
        </button>
        <button
          type="button"
          onClick={() => {
            commitTitle();
            onClose();
          }}
          className="rounded-md bg-accent-amber-muted px-3 py-1 text-[12px] font-medium text-on-accent hover:bg-accent-amber focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
        >
          Done
        </button>
      </div>
    </div>
  );
}
