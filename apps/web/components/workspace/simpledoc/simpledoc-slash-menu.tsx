"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Extension, type Editor, type Range } from "@tiptap/react";
import { Suggestion, type SuggestionKeyDownProps, type SuggestionProps } from "@tiptap/suggestion";
import {
  BarChart3,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Image as ImageIcon,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Table2,
  TerminalSquare,
  Type,
} from "lucide-react";
import { toast } from "@simplesurface/ui";
import { insertChartForTable, planChartInsert } from "./chart/chart-commands";
import { ChartTablePicker } from "./chart/chart-table-picker";
import type { DocTable } from "./chart/chart-tables";

interface SlashItem {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  icon: React.ReactNode;
  run: (editor: Editor, range: Range) => void;
}

const at = (editor: Editor, range: Range) => editor.chain().focus().deleteRange(range);

const BASE_ITEMS: Omit<SlashItem, "run">[] = [
  {
    id: "text",
    label: "Text",
    hint: "Plain paragraph",
    keywords: "paragraph body",
    icon: <Type size={15} />,
  },
  {
    id: "h1",
    label: "Heading 1",
    hint: "Large section title",
    keywords: "title h1",
    icon: <Heading1 size={15} />,
  },
  {
    id: "h2",
    label: "Heading 2",
    hint: "Medium section title",
    keywords: "subtitle h2",
    icon: <Heading2 size={15} />,
  },
  {
    id: "h3",
    label: "Heading 3",
    hint: "Small section title",
    keywords: "h3",
    icon: <Heading3 size={15} />,
  },
  {
    id: "h4",
    label: "Heading 4",
    hint: "Smallest heading",
    keywords: "h4",
    icon: <Heading4 size={15} />,
  },
  {
    id: "bullet",
    label: "Bulleted list",
    hint: "A simple bulleted list",
    keywords: "unordered ul",
    icon: <List size={15} />,
  },
  {
    id: "ordered",
    label: "Numbered list",
    hint: "A list with numbering",
    keywords: "ordered ol number",
    icon: <ListOrdered size={15} />,
  },
  {
    id: "task",
    label: "To-do list",
    hint: "Track tasks with checkboxes",
    keywords: "task checklist todo",
    icon: <ListChecks size={15} />,
  },
  {
    id: "quote",
    label: "Quote",
    hint: "Capture a quotation",
    keywords: "blockquote",
    icon: <Quote size={15} />,
  },
  {
    id: "code",
    label: "Code block",
    hint: "Fenced code with highlighting",
    keywords: "code snippet pre",
    icon: <TerminalSquare size={15} />,
  },
  {
    id: "divider",
    label: "Divider",
    hint: "A horizontal rule",
    keywords: "hr rule separator",
    icon: <Minus size={15} />,
  },
  {
    id: "table",
    label: "Table",
    hint: "Insert a 3×3 table",
    keywords: "grid",
    icon: <Table2 size={15} />,
  },
  {
    id: "chart",
    label: "Chart",
    hint: "Draw a table as a bar, line or pie chart",
    keywords: "graph plot bar line pie visualize",
    icon: <BarChart3 size={15} />,
  },
  {
    id: "image",
    label: "Image",
    hint: "Upload an image",
    keywords: "picture photo upload",
    icon: <ImageIcon size={15} />,
  },
];

function itemsWithRun(
  onImageRequest: () => void,
  onChartRequest: (editor: Editor) => void
): SlashItem[] {
  const runs: Record<string, SlashItem["run"]> = {
    text: (e, r) => at(e, r).setParagraph().run(),
    h1: (e, r) => at(e, r).setHeading({ level: 1 }).run(),
    h2: (e, r) => at(e, r).setHeading({ level: 2 }).run(),
    h3: (e, r) => at(e, r).setHeading({ level: 3 }).run(),
    h4: (e, r) => at(e, r).setHeading({ level: 4 }).run(),
    bullet: (e, r) => at(e, r).toggleBulletList().run(),
    ordered: (e, r) => at(e, r).toggleOrderedList().run(),
    task: (e, r) => at(e, r).toggleTaskList().run(),
    quote: (e, r) => at(e, r).toggleBlockquote().run(),
    code: (e, r) => at(e, r).toggleCodeBlock().run(),
    divider: (e, r) => at(e, r).setHorizontalRule().run(),
    table: (e, r) => at(e, r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    chart: (e, r) => {
      at(e, r).run();
      onChartRequest(e);
    },
    image: (e, r) => {
      at(e, r).run();
      onImageRequest();
    },
  };
  return BASE_ITEMS.map((it) => ({ ...it, run: runs[it.id] }));
}

/**
 * Slash command for the simple.docs editor — adapted from
 * canvas/slash-command.tsx. The Tiptap extension is created once; all
 * dynamic wiring goes through refs so `useEditor` never needs to
 * re-instantiate it.
 */
export function useSimpleDocSlashCommand(opts: { onImageRequest: () => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SlashItem[]>([]);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<{ top: number; left: number } | null>(null);
  const [picker, setPicker] = useState<{
    editor: Editor;
    tables: DocTable[];
    initial: number;
    anchor: { top: number; left: number };
  } | null>(null);

  const itemsRef = useRef<SlashItem[]>([]);
  const indexRef = useRef(0);
  const commandRef = useRef<((item: SlashItem) => void) | null>(null);
  const onImageRef = useRef(opts.onImageRequest);
  onImageRef.current = opts.onImageRequest;

  itemsRef.current = items;
  indexRef.current = index;

  /** "Chart": the table at the cursor, the document's only table, or a pick from several. */
  const onChartRequest = useCallback((editor: Editor) => {
    const plan = planChartInsert(editor);
    if (plan.action === "none") {
      toast("Add a table first — a chart is drawn from a table.");
    } else if (plan.action === "insert") {
      const res = insertChartForTable(editor, plan.table);
      if (!res.ok) toast(res.message);
    } else {
      const c = editor.view.coordsAtPos(editor.state.selection.from);
      setPicker({
        editor,
        tables: plan.tables,
        initial: plan.initial,
        anchor: { top: c.bottom + 6, left: c.left },
      });
    }
  }, []);
  const onChartRef = useRef(onChartRequest);
  onChartRef.current = onChartRequest;

  const setBoth = useCallback((next: SlashItem[]) => {
    itemsRef.current = next;
    setItems(next);
    indexRef.current = 0;
    setIndex(0);
  }, []);

  const select = useCallback((item: SlashItem) => {
    commandRef.current?.(item);
    setOpen(false);
  }, []);

  const extension = useMemo(
    () =>
      Extension.create({
        name: "simpledocSlash",
        addProseMirrorPlugins() {
          return [
            Suggestion<SlashItem>({
              editor: this.editor,
              char: "/",
              startOfLine: false,
              items: ({ query }) => {
                const q = query.trim().toLowerCase();
                const all = itemsWithRun(
                  () => onImageRef.current(),
                  (e) => onChartRef.current(e)
                );
                return q
                  ? all.filter(
                      (it) => it.label.toLowerCase().includes(q) || it.keywords.includes(q)
                    )
                  : all;
              },
              command: ({ editor, range, props }) => props.run(editor, range),
              render: () => ({
                onStart: (props: SuggestionProps<SlashItem>) => {
                  commandRef.current = (item) => props.command(item);
                  setBoth(props.items);
                  setOpen(true);
                  const r = props.clientRect?.();
                  if (r) setRect({ top: r.bottom + 6, left: r.left });
                },
                onUpdate: (props: SuggestionProps<SlashItem>) => {
                  commandRef.current = (item) => props.command(item);
                  setBoth(props.items);
                  const r = props.clientRect?.();
                  if (r) setRect({ top: r.bottom + 6, left: r.left });
                },
                onKeyDown: (props: SuggestionKeyDownProps) => {
                  const n = Math.max(1, itemsRef.current.length);
                  if (props.event.key === "ArrowDown") {
                    setIndex((i) => (i + 1) % n);
                    indexRef.current = (indexRef.current + 1) % n;
                    return true;
                  }
                  if (props.event.key === "ArrowUp") {
                    setIndex((i) => (i - 1 + n) % n);
                    indexRef.current = (indexRef.current - 1 + n) % n;
                    return true;
                  }
                  if (props.event.key === "Enter") {
                    const it = itemsRef.current[indexRef.current];
                    if (it) select(it);
                    return true;
                  }
                  if (props.event.key === "Escape") {
                    setOpen(false);
                    return true;
                  }
                  return false;
                },
                onExit: () => {
                  setOpen(false);
                  setRect(null);
                },
              }),
            }),
          ];
        },
      }),
    [setBoth, select]
  );

  const closePicker = useCallback(() => {
    const editor = picker?.editor;
    setPicker(null);
    editor?.commands.focus();
  }, [picker]);

  const pickerMenu = picker ? (
    <ChartTablePicker
      tables={picker.tables}
      initialIndex={picker.initial}
      anchor={picker.anchor}
      onClose={closePicker}
      onPick={(table) => {
        const res = insertChartForTable(picker.editor, table);
        if (!res.ok) toast(res.message);
        setPicker(null);
      }}
    />
  ) : null;

  const slashList =
    open && rect && items.length > 0
      ? createPortal(
          <div
            data-testid="simpledoc-slash-menu"
            className="fixed z-50 max-h-[280px] min-w-[240px] overflow-y-auto rounded-md border border-paper-parchment bg-paper-white py-1 shadow-elevation-2"
            style={{ top: rect.top, left: rect.left }}
          >
            {items.map((it, i) => (
              <button
                key={it.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  select(it);
                }}
                className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 ${
                  i === index
                    ? "bg-paper-sand text-ink-black"
                    : "text-ink-medium hover:bg-paper-sand"
                }`}
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center text-ink-medium">
                  {it.icon}
                </span>
                <span>
                  <span className="block text-[13px] font-medium">{it.label}</span>
                  <span className="block text-[11px] text-ink-light">{it.hint}</span>
                </span>
              </button>
            ))}
          </div>,
          document.body
        )
      : null;

  const menu = (
    <>
      {slashList}
      {pickerMenu}
    </>
  );

  return { extension, menu };
}
