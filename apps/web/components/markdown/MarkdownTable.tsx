"use client";

/**
 * Sprint 29.C.3 — markdown-table renderer.
 *
 * Moe's GFM markdown tables landed in chat as plain-text rows pre-29.C.3
 * because (a) `remarkGfm` parses pipe-tables into proper `<table>` AST,
 * but (b) the prose-class string in `moe-prompt.tsx` only styled
 * `h1/h2/h3/p/li/code/strong/a` — `<table>/<th>/<td>` had no rules, so
 * Tailwind v4's reset rendered them as run-on inline text. This wrapper
 * gives the parsed table proper broadsheet styling AND a hover-only
 * "Copy" affordance that emits `text/plain` TSV (Sheets/Excel paste-compatible) AND a `text/html` <table> (so an
 * OnlyOffice / Word / Docs paste keeps a real table instead of tab-separated text in one box).
 *
 * Wired into ReactMarkdown via `components={{ table: MarkdownTable }}`
 * at both call sites in `moe-prompt.tsx` (segment renderer + bulk
 * message renderer). The other GFM elements (thead/tbody/tr/th/td) are
 * styled inline on this component so we don't need to register custom
 * renderers for each — Tailwind arbitrary-variant selectors on the
 * outer wrapper cover them.
 *
 * TSV format vs Markdown: per design directive, the user pastes table
 * output into Sheets/Excel/Numbers, and TSV pastes natively into all
 * three. Markdown source would force a re-format step. The copy
 * traverses the rendered DOM (refs into <table>) at click time, which
 * keeps cell extraction identical to what the user sees regardless of
 * upstream segment shape.
 */

import { useCallback, useRef, useState, type ReactNode } from "react";
import { Copy, Check } from "lucide-react";
import { toast } from "@simplesurface/ui";
import { TABLE_OPEN_TAG, escapeHtml, writeRichClipboard } from "@/lib/rich-clipboard";

interface MarkdownTableProps {
  children?: ReactNode;
}

/**
 * Walk a rendered <table> and produce TSV.
 *
 * Spec: header row first (from <thead>), then each <tr> in <tbody>.
 * Cells joined by `\t`, rows by `\n`. Cell text is trimmed and any
 * embedded tabs/newlines collapsed to a single space (TSV's only
 * unforgiving rule — a literal tab inside a cell shifts the column
 * count for downstream parsers).
 */
export function tableToTsv(table: HTMLTableElement): string {
  const rows: string[] = [];
  const allRows = Array.from(table.querySelectorAll("tr"));
  for (const tr of allRows) {
    const cells = Array.from(tr.querySelectorAll("th, td")).map((c) => {
      const text = (c.textContent ?? "").trim();
      // Collapse any tabs/newlines/CRs that crept in from inline
      // markdown (br, multi-line content) into single spaces so TSV
      // column boundaries stay correct.
      return text.replace(/[\t\r\n]+/g, " ");
    });
    rows.push(cells.join("\t"));
  }
  return rows.join("\n");
}

/**
 * The same table as clean HTML: `<table>` with `<th>` / `<td>` cells and visible borders, text only (no classes, no
 * app styling, no copy button). This is the `text/html` flavour of the table Copy — Word, Google Docs and the
 * OnlyOffice editors turn it into a real table, where the TSV flavour pastes as tab-separated text in one box.
 */
export function tableToHtml(table: HTMLTableElement): string {
  const rows = Array.from(table.querySelectorAll("tr")).map((tr) => {
    const cells = Array.from(tr.querySelectorAll("th, td")).map((c) => {
      const tag = c.tagName.toLowerCase() === "th" ? "th" : "td";
      const text = (c.textContent ?? "").trim().replace(/[\t\r\n]+/g, " ");
      return `<${tag}>${escapeHtml(text)}</${tag}>`;
    });
    return `<tr>${cells.join("")}</tr>`;
  });
  return `${TABLE_OPEN_TAG}<tbody>${rows.join("")}</tbody></table>`;
}

export function MarkdownTable({ children }: MarkdownTableProps) {
  const tableRef = useRef<HTMLTableElement | null>(null);
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleCopy = useCallback(async () => {
    const node = tableRef.current;
    if (!node) return;
    const tsv = tableToTsv(node);
    try {
      // Two flavours in one clipboard item: `text/html` (a real <table>, for OnlyOffice / Word / Docs) and the TSV
      // as `text/plain` (a spreadsheet lands in cells). Falls back to TSV alone where ClipboardItem is missing.
      // jsdom test envs stub navigator.clipboard via vi.stubGlobal so the assertion lands on the same surface.
      await writeRichClipboard({ text: tsv, html: () => tableToHtml(node) });
      setCopied(true);
      // Toast is best-effort — sonner's `toast` is a no-op when the
      // Toaster isn't mounted (it isn't, in jsdom). The inline
      // "Copied" badge is the always-on feedback path.
      toast("Table copied");
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      toast("Couldn't copy table");
    }
  }, []);

  return (
    // The Copy button sits in its own row above the table, never on it (20 Nov: laid over the table's top right
    // corner, it covered the last column's heading, "Source" on a research table, and at a narrow width its words).
    // Outside the scrolling box too, so it stays in reach while a wide table is scrolled sideways.
    <div className="group my-2 w-full min-w-0 max-w-full" data-testid="markdown-table-wrapper">
      <div className="mb-1 flex justify-end" data-testid="markdown-table-tools">
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy table"
          title="Copy table"
          data-testid="markdown-table-copy"
          // Pasting a table into a spreadsheet is a frequent action, so the control stays on screen at rest
          // (quiet, not hidden) and comes to full strength on hover or focus.
          className={
            "flex shrink-0 items-center gap-1 rounded border border-block-border bg-paper-cream/95 px-1.5 py-0.5 text-[10px] font-body text-ink-medium transition-opacity hover:text-ink-dark hover:bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 " +
            (copied
              ? "opacity-100"
              : "opacity-60 group-hover:opacity-100 focus-visible:opacity-100")
          }
        >
          {copied ? (
            <>
              <Check size={10} className="text-semantic-success" />
              <span data-testid="markdown-table-copied">Copied</span>
            </>
          ) : (
            <>
              <Copy size={10} />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <div
        className="w-full min-w-0 max-w-full overflow-x-auto rounded border border-block-border bg-paper-white"
        data-testid="markdown-table-scroll"
      >
        <table
          ref={tableRef}
          data-testid="markdown-table"
          className={
            // table-auto + full-width with horizontal scroll on the
            // wrapper handles wide tables without forcing a layout
            // collapse. border-collapse keeps cell borders single-line.
            "w-full border-collapse text-[12px] " +
            // Header cells: Geist (display) + paper-sand bg + bold.
            "[&_th]:bg-paper-sand [&_th]:font-display [&_th]:font-semibold [&_th]:text-ink-dark " +
            "[&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:align-middle " +
            "[&_th]:border-b [&_th]:border-block-border " +
            // Body cells: Inter (body) + tabular-nums for numeric
            // columns to align decimals without explicit type detection.
            "[&_td]:px-2.5 [&_td]:py-1.5 [&_td]:align-top [&_td]:font-body " +
            "[&_td]:text-ink-dark [&_td]:tabular-nums " +
            "[&_td]:border-t [&_td]:border-block-border " +
            // Row-level: subtle hover for read-traceability on long
            // tables. Doesn't affect copy semantics.
            "[&_tbody_tr:hover]:bg-paper-cream/50 " +
            // First-row borders are owned by the thead bottom-border
            // above; suppress the duplicate top-border on the first
            // body row.
            "[&_tbody_tr:first-child_td]:border-t-0"
          }
        >
          {children}
        </table>
      </div>
    </div>
  );
}
