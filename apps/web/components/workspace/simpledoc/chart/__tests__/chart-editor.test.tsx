// @vitest-environment jsdom

/**
 * The chart block in a real (collab-free) editor: it draws from its table, redraws when the table changes, says
 * so when the table is gone, and "Chart" inserts a block after the table.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Editor, EditorContent } from "@tiptap/react";
import { common, createLowlight } from "lowlight";
import { editorExtensions } from "@simplesurface/simpledoc/client";
import { withChartView } from "../../chart-node-view";
import {
  defaultValueCols,
  insertChartForTable,
  nearestTableIndex,
  planChartInsert,
  tableAtSelection,
} from "../chart-commands";
import { listTables } from "../chart-tables";
import { ChartTablePicker } from "../chart-table-picker";

vi.mock("@simplesurface/ui", () => ({ toast: vi.fn() }));

type J = { type: string; attrs?: Record<string, unknown>; content?: J[]; text?: string };
const para = (t: string): J => ({
  type: "paragraph",
  content: t ? [{ type: "text", text: t }] : [],
});
const cell = (t: string, head = false): J => ({
  type: head ? "tableHeader" : "tableCell",
  content: [para(t)],
});
const table = (tid: string | null, rows: string[][]): J => ({
  type: "table",
  attrs: tid ? { tid } : {},
  content: rows.map((r, i) => ({ type: "tableRow", content: r.map((c) => cell(c, i === 0)) })),
});
const ROWS = [
  ["Year", "Revenue"],
  ["2023", "$10M"],
  ["2024", "$20M [2]"],
];
const chart = (over: Record<string, unknown> = {}): J => ({
  type: "chart",
  attrs: {
    cid: "c1",
    tableId: "t1",
    kind: "bar",
    title: "Revenue",
    labelCol: 0,
    valueCols: [1],
    ...over,
  },
});

const lowlight = createLowlight(common);
const makeEditor = (content: J[]) =>
  new Editor({
    extensions: withChartView(editorExtensions({ lowlight })),
    content: { type: "doc", content },
  });

beforeAll(() => {
  class RO {
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
  // jsdom has no layout: Range and Text have no client rects. Focusing the editor (the Edit panel does) makes
  // ProseMirror scroll the selection into view, which measures it through coordsAtPos; without these it throws
  // "target.getClientRects is not a function" from a deferred focus, after the test has moved on.
  const noRects = Object.assign([] as unknown as DOMRectList, { item: () => null });
  const zeroRect = () =>
    ({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  for (const proto of [Range.prototype, Text.prototype] as unknown as Record<string, unknown>[]) {
    proto.getClientRects ??= () => noRects;
    proto.getBoundingClientRect ??= zeroRect;
  }
});
afterEach(() => cleanup());

describe("chart node view", () => {
  it("draws the title, the plot and the source line from its table", async () => {
    const editor = makeEditor([para("Revenue [1]"), table("t1", ROWS), chart()]);
    render(<EditorContent editor={editor} />);
    const fig = await screen.findByTestId("simpledoc-chart");
    expect(fig.textContent).toContain("Revenue");
    expect(fig.textContent).toContain("Source: [1], [2]");
    expect(fig.querySelector("svg")).not.toBeNull();
    editor.destroy();
  });

  it("says so when the table was deleted", async () => {
    const editor = makeEditor([para("x"), chart({ tableId: "gone" })]);
    render(<EditorContent editor={editor} />);
    expect((await screen.findByTestId("chart-error")).textContent).toContain(
      "The table this chart used was deleted."
    );
    editor.destroy();
  });

  it("changes its type from the Edit panel, and Escape closes the panel", async () => {
    const editor = makeEditor([table("t1", ROWS), chart()]);
    render(<EditorContent editor={editor} />);
    fireEvent.click(await screen.findByRole("button", { name: /edit/i }));
    const panel = await screen.findByTestId("chart-edit-popover");
    fireEvent.click(screen.getByRole("button", { name: "Pie" }));
    await waitFor(() => expect(editor.state.doc.child(1).attrs.kind).toBe("pie"));
    fireEvent.keyDown(panel, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("chart-edit-popover")).toBeNull());
    editor.destroy();
  });

  it("redraws when the table changes", async () => {
    const editor = makeEditor([table("t1", ROWS), chart()]);
    render(<EditorContent editor={editor} />);
    await screen.findByTestId("simpledoc-chart");
    expect(screen.getByTestId("simpledoc-chart").textContent).not.toContain("2025");
    act(() => {
      editor.commands.setContent({
        type: "doc",
        content: [table("t1", [...ROWS, ["2025", "$30M"]]), chart()],
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId("simpledoc-chart").textContent).toContain("2025")
    );
    editor.destroy();
  });
});

describe("Chart table picker", () => {
  it("starts on the preselected table, so Enter picks it", () => {
    const editor = makeEditor([table("t1", ROWS), para("a"), table("t2", ROWS)]);
    const tables = listTables(editor.state.doc);
    const onPick = vi.fn();
    render(
      <ChartTablePicker
        tables={tables}
        initialIndex={1}
        anchor={{ top: 0, left: 0 }}
        onPick={onPick}
        onClose={() => {}}
      />
    );
    fireEvent.keyDown(screen.getByTestId("chart-table-picker"), { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith(tables[1]);
    editor.destroy();
  });
});

describe("Chart insert command", () => {
  it("uses the table the cursor is right after, and puts the chart after it", () => {
    const editor = makeEditor([table("t1", ROWS), para("")]);
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    expect(tableAtSelection(editor)?.tid).toBe("t1");
    const plan = planChartInsert(editor);
    expect(plan.action).toBe("insert");
    if (plan.action !== "insert") return;
    expect(insertChartForTable(editor, plan.table).ok).toBe(true);
    const types = editor.state.doc.content.content.map((n) => n.type.name);
    expect(types).toEqual(["table", "chart", "paragraph"]);
    expect(editor.state.doc.child(1).attrs).toMatchObject({
      tableId: "t1",
      kind: "bar",
      labelCol: 0,
      valueCols: [1],
    });
    expect(typeof editor.state.doc.child(1).attrs.cid).toBe("string");
    editor.destroy();
  });

  it("asks which table when there are several and the cursor is not at one", () => {
    const editor = makeEditor([table("t1", ROWS), para("a"), para("between"), table("t2", ROWS)]);
    editor.commands.setTextSelection(
      editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize + 2
    );
    expect(planChartInsert(editor).action).toBe("pick");
    expect(listTables(editor.state.doc)).toHaveLength(2);
    editor.destroy();
  });

  it("preselects the table just above the cursor, else the one just below", () => {
    const editor = makeEditor([
      para("top"),
      table("t1", ROWS),
      para("a"),
      para("between"),
      table("t2", ROWS),
      para("end"),
    ]);
    const tables = listTables(editor.state.doc);
    editor.commands.setTextSelection(tables[0]!.end + 2 + 3); // inside "between", not right after the table
    const plan = planChartInsert(editor);
    expect(plan.action).toBe("pick");
    if (plan.action === "pick") expect(plan.initial).toBe(0);
    editor.commands.setTextSelection(editor.state.doc.content.size - 1); // inside "end"
    expect(nearestTableIndex(editor, tables)).toBe(1);
    editor.commands.setTextSelection(1); // inside "top": before every table
    expect(nearestTableIndex(editor, tables)).toBe(0);
    editor.destroy();
  });

  it("leaves out by default a column in a different unit from the others", () => {
    const editor = makeEditor([
      table("t1", [
        ["Model", "Input price", "Output price", "Frontier price index (2024 = 100)"],
        ["A", "$3.00", "$15.00", "112"],
        ["B", "$1.00", "$5.00", "98"],
        ["C", "$0.25", "$1.25", "90"],
      ]),
    ]);
    const t = listTables(editor.state.doc)[0]!;
    expect(defaultValueCols(t, [1, 2, 3])).toEqual([1, 2]);
    expect(insertChartForTable(editor, t).ok).toBe(true);
    expect(editor.state.doc.child(1).attrs.valueCols).toEqual([1, 2]);
    editor.destroy();
  });

  it("keeps every column when the units agree or there is no clear majority", () => {
    const same = makeEditor([
      table("t1", [
        ["Year", "A", "B", "C"],
        ["2023", "$1", "$2", "$3"],
        ["2024", "$2", "$3", "$4"],
      ]),
    ]);
    expect(defaultValueCols(listTables(same.state.doc)[0]!, [1, 2, 3])).toEqual([1, 2, 3]);
    same.destroy();
    const tie = makeEditor([
      table("t1", [
        ["Year", "Revenue", "Growth"],
        ["2023", "$10M", "12%"],
        ["2024", "$20M", "15%"],
      ]),
    ]);
    expect(defaultValueCols(listTables(tie.state.doc)[0]!, [1, 2])).toEqual([1, 2]);
    tie.destroy();
  });

  it("does nothing without a table, and refuses a table with no numbers", () => {
    const none = makeEditor([para("hi")]);
    expect(planChartInsert(none).action).toBe("none");
    none.destroy();
    const words = makeEditor([
      table("t1", [
        ["A", "B"],
        ["x", "y"],
      ]),
    ]);
    const t = listTables(words.state.doc)[0]!;
    expect(insertChartForTable(words, t)).toEqual({
      ok: false,
      message: "This table has no numbers to chart yet.",
    });
    words.destroy();
  });

  it("gives a table without an id one when charting it", () => {
    const editor = makeEditor([table(null, ROWS)]);
    const t = listTables(editor.state.doc)[0]!;
    expect(insertChartForTable(editor, t).ok).toBe(true);
    const tid = editor.state.doc.child(0).attrs.tid;
    expect(typeof tid).toBe("string");
    expect(editor.state.doc.child(1).attrs.tableId).toBe(tid);
    editor.destroy();
  });
});
