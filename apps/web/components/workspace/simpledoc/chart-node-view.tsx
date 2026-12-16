"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type Editor,
  type Extensions,
  type NodeViewProps,
} from "@tiptap/react";
import { Copy, Download, SlidersHorizontal } from "lucide-react";
import { toast } from "@simplesurface/ui";
import {
  isChartError,
  type ChartAttrs,
  type ChartSpec,
  type ChartSpecError,
} from "@simplesurface/simpledoc";
import { ChartFigure, figureHeight, legendItems } from "./chart/chart-figure";
import { SCREEN_PALETTE } from "./chart/chart-palette";
import { ChartEditPopover } from "./chart/chart-edit-popover";
import {
  chartFileName,
  copyChartImage,
  downloadBlob,
  renderChartPng,
  sourceLine,
} from "./chart/chart-export";
import { findTable, listTables, specForChart } from "./chart/chart-tables";

/**
 * Smart update — the `chart` block in the editor (schema: packages/simpledoc nodes.ts).
 *
 * A chart is drawn from the table whose `tid` is the node's `tableId`, so it follows that table: it redraws when
 * anyone (a collaborator, Moe's update) changes the table, and says so plainly when the table is gone. Hover it to
 * copy it as a picture (for Word, PowerPoint or Excel) or to change its settings.
 */

type Result = ChartSpec | ChartSpecError;

const REDRAW_MS = 150;

/** The chart's data, recomputed (debounced) whenever the document changes. */
function useChartResult(editor: Editor, attrs: ChartAttrs): Result {
  const latest = useRef(attrs);
  latest.current = attrs;
  const [result, setResult] = useState<Result>(() => specForChart(editor.state.doc, attrs));
  const key = JSON.stringify([
    attrs.tableId,
    attrs.kind,
    attrs.title,
    attrs.labelCol,
    attrs.valueCols,
  ]);

  useEffect(() => {
    const recompute = () =>
      setResult((prev) => {
        const next = specForChart(editor.state.doc, latest.current);
        return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
      });
    recompute();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onUpdate = () => {
      clearTimeout(timer);
      timer = setTimeout(recompute, REDRAW_MS);
    };
    editor.on("update", onUpdate);
    return () => {
      editor.off("update", onUpdate);
      clearTimeout(timer);
    };
  }, [editor, key]);

  return result;
}

/** Width of an element, tracked; `fallback` where nothing can be measured (tests, first paint). */
function useWidth(ref: React.RefObject<HTMLElement | null>, fallback: number): number {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

const iconButton =
  "flex items-center gap-1 rounded px-1.5 py-1 text-[12px] font-medium text-ink-medium hover:bg-paper-sand hover:text-ink-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40";

export function ChartNodeView(props: NodeViewProps) {
  const { node, editor, selected, updateAttributes, deleteNode } = props;
  const attrs = node.attrs as ChartAttrs;
  const result = useChartResult(editor, attrs);
  const spec = isChartError(result) ? null : result;
  const plotRef = useRef<HTMLDivElement>(null);
  const width = useWidth(plotRef, 640);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  // The editor does not announce a switch to read-only, so read it again whenever the chart is pointed at.
  const [editable, setEditable] = useState(editor.isEditable);
  const syncEditable = useCallback(() => setEditable(editor.isEditable), [editor]);

  const copy = useCallback(async () => {
    if (!spec || busy) return;
    setBusy(true);
    try {
      const outcome = await copyChartImage(spec);
      toast(
        outcome === "copied"
          ? "Chart copied — paste it into a document, slides or a spreadsheet"
          : "Your browser would not copy a picture, so the chart was downloaded as a PNG"
      );
    } catch {
      toast("Couldn't make the chart picture. Try again.");
    } finally {
      setBusy(false);
    }
  }, [spec, busy]);

  const download = useCallback(async () => {
    if (!spec || busy) return;
    setBusy(true);
    try {
      downloadBlob(await renderChartPng(spec), chartFileName(spec));
    } catch {
      toast("Couldn't make the chart picture. Try again.");
    } finally {
      setBusy(false);
    }
  }, [spec, busy]);

  const closeEditor = useCallback(() => {
    setEditing(false);
    editor.commands.focus();
  }, [editor]);

  const table = findTable(editor.state.doc, attrs.tableId);
  const title = spec?.title ?? attrs.title;
  const legend = spec ? legendItems(spec, SCREEN_PALETTE) : [];
  const source = spec ? sourceLine(spec) : "";

  return (
    <NodeViewWrapper
      as="figure"
      contentEditable={false}
      data-testid="simpledoc-chart"
      data-kind={attrs.kind}
      data-selected={selected ? "true" : "false"}
      onMouseEnter={syncEditable}
      onFocus={syncEditable}
      className={`simpledoc-chart group relative my-4 rounded-md border bg-paper-white px-4 pb-3 pt-3 ${
        selected ? "border-accent-amber ring-2 ring-accent-amber/30" : "border-paper-parchment"
      }`}
    >
      <div
        className={`absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-md border border-paper-parchment bg-paper-white p-0.5 shadow-elevation-1 transition-opacity focus-within:opacity-100 group-hover:opacity-100 ${
          selected || editing ? "opacity-100" : "opacity-0"
        }`}
      >
        {spec ? (
          <>
            <button
              type="button"
              onClick={copy}
              disabled={busy}
              className={iconButton}
              title="Copy the chart as a picture"
            >
              <Copy size={13} />
              Copy
            </button>
            <button
              type="button"
              onClick={download}
              disabled={busy}
              className={iconButton}
              aria-label="Download PNG"
              title="Download PNG"
            >
              <Download size={13} />
            </button>
          </>
        ) : null}
        {editable ? (
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            aria-expanded={editing}
            className={iconButton}
            title="Chart settings"
          >
            <SlidersHorizontal size={13} />
            Edit
          </button>
        ) : null}
      </div>

      {title ? (
        <figcaption className="mb-2 pr-40 text-[14px] font-semibold leading-snug text-ink-black">
          {title}
        </figcaption>
      ) : null}

      {spec ? (
        <div
          ref={plotRef}
          role="img"
          aria-label={`${spec.kind} chart${spec.title ? `: ${spec.title}` : ""}, ${spec.series.map((s) => s.name).join(", ")} by ${spec.categories.length} categories`}
          className="w-full overflow-hidden"
        >
          <ChartFigure
            spec={spec}
            width={Math.max(240, width)}
            height={figureHeight(spec, width)}
            palette={SCREEN_PALETTE}
            interactive
            animate
          />
        </div>
      ) : (
        <div
          ref={plotRef}
          role="status"
          data-testid="chart-error"
          className="rounded-md bg-paper-sand px-4 py-6 text-center text-[13px] text-ink-medium"
        >
          {isChartError(result) ? result.error : ""}
          {editable ? (
            <span className="mt-1 block text-[12px] text-ink-light">
              Pick another table in Edit, or remove this chart.
            </span>
          ) : null}
        </div>
      )}

      {legend.length ? (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-medium">
          {legend.map((l) => (
            <li key={l.name} className="flex items-center gap-1.5">
              <span
                className="inline-block h-2.5 w-2.5 rounded-[2px]"
                style={{ background: l.color }}
              />
              {l.name}
            </li>
          ))}
        </ul>
      ) : null}

      {source ? <p className="mt-2 text-[12px] text-ink-medium">{source}</p> : null}

      {editing && editable ? (
        <ChartEditPopover
          attrs={attrs}
          tables={listTables(editor.state.doc)}
          table={table}
          plotted={spec ? spec.valueCols : attrs.valueCols}
          onChange={(patch) => updateAttributes(patch)}
          onRemove={() => {
            setEditing(false);
            deleteNode();
            editor.commands.focus();
          }}
          onClose={closeEditor}
        />
      ) : null}
    </NodeViewWrapper>
  );
}

/** The editor's extensions with the chart node drawn through the chart view. */
export function withChartView(extensions: Extensions): Extensions {
  return extensions.map((extension) =>
    extension.name === "chart"
      ? extension.extend({ addNodeView: () => ReactNodeViewRenderer(ChartNodeView) })
      : extension
  );
}
