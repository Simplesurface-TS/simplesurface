// The tables of a report as the bench reads them: each table's id and the text of its data rows (the header row left
// out), so a check can ask whether a chart's table carries citations row by row. Pure over the stored simple.doc JSON.

type JNode = {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: JNode[];
  text?: string;
};

const textOf = (n: JNode): string =>
  n.type === "text"
    ? (n.text ?? "")
    : n.type === "hardBreak"
      ? " "
      : (n.content ?? []).map(textOf).join(n.type === "paragraph" ? "" : " ");

/** One table of the report: its id (`tid`, null when it has none) and the text of its rows after the header. */
export type ReportTableRows = { tid: string | null; rows: string[] };

/** Every table in the document, in order, wherever it sits (a table inside a list or a quote too). */
export function tablesOf(docJson: unknown): ReportTableRows[] {
  const out: ReportTableRows[] = [];
  const walk = (n: JNode): void => {
    if (n.type === "table") {
      const rows = (n.content ?? [])
        .slice(1)
        .map((row) =>
          (row.content ?? []).map((cell) => textOf(cell).replace(/\s+/g, " ").trim()).join(" | ")
        );
      const tid = n.attrs?.tid;
      out.push({ tid: typeof tid === "string" && tid ? tid : null, rows });
      return;
    }
    for (const c of n.content ?? []) walk(c);
  };
  walk(docJson as JNode);
  return out;
}
