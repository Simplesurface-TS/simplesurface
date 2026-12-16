"use client";

/**
 * PlainFileViewer — a simple read-only view of a CSV, TSV, JSON, text or markdown file, opened as a tab the way a
 * PDF is. It reads the file's stored bytes through the same content route every other viewer uses.
 *
 *   - CSV / TSV: a table, first row as the header, cells exactly as written, at most the first 1,000 rows.
 *   - JSON: re-indented in monospace; text that isn't valid JSON is shown as written.
 *   - Text: monospace, wrapped.
 *   - Markdown: rendered with the same renderer Moe's answers use.
 *   - Over 5 MB: not loaded.
 */

import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertCircle, Loader2 } from "lucide-react";
import { apiDownloadDocument } from "@/lib/api";
import { useDocumentStore } from "@/lib/document-store";
import { moeMarkdownComponents } from "@/components/markdown/moe-markdown-overrides";
import { parseDelimited } from "@/lib/parse-delimited";
import {
  PLAIN_FILE_MAX_BYTES,
  PLAIN_FILE_MAX_ROWS,
  plainFileKind,
  prettyPrintJson,
  type PlainFileKind,
} from "@/lib/plain-file";

export interface PlainFileViewerProps {
  fileId: string;
  fileName: string;
  workspaceId: string;
}

type LoadState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "too-big"; bytes: number }
  | { status: "ready"; text: string };

const megabytes = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);

export function PlainFileViewer({ fileId, fileName, workspaceId }: PlainFileViewerProps) {
  const doc = useDocumentStore((s) => s.docsById[fileId]);
  const kind: PlainFileKind =
    plainFileKind({ format: "other", mimeType: doc?.mimeType, title: doc?.title ?? fileName }) ??
    "txt";
  const knownBytes = doc?.sizeBytes ?? 0;
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    if (knownBytes > PLAIN_FILE_MAX_BYTES) {
      setState({ status: "too-big", bytes: knownBytes });
      return;
    }
    setState({ status: "loading" });
    apiDownloadDocument(workspaceId, fileId)
      .then((buffer) => {
        if (cancelled) return;
        if (buffer.byteLength > PLAIN_FILE_MAX_BYTES) {
          setState({ status: "too-big", bytes: buffer.byteLength });
          return;
        }
        setState({ status: "ready", text: new TextDecoder("utf-8").decode(buffer) });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, fileId, knownBytes]);

  return (
    <div
      data-testid="plain-file-viewer"
      data-kind={kind}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-paper-cream"
    >
      {state.status === "loading" ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-ink-light">
          <Loader2 size={18} className="animate-spin" />
          <span className="text-[12px]">Opening…</span>
        </div>
      ) : state.status === "error" ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-2 text-ink-medium"
        >
          <AlertCircle size={22} className="text-semantic-error" />
          <p className="text-[13px]">Couldn&apos;t open this file.</p>
        </div>
      ) : state.status === "too-big" ? (
        <div className="flex flex-1 items-center justify-center px-4">
          <p className="text-[13px] text-ink-medium">
            This file is too big to preview here ({megabytes(state.bytes)} MB).
          </p>
        </div>
      ) : (
        <PlainFileBody kind={kind} text={state.text} />
      )}
    </div>
  );
}

function PlainFileBody({ kind, text }: { kind: PlainFileKind; text: string }) {
  if (kind === "csv" || kind === "tsv") {
    return <DelimitedTable text={text} delimiter={kind === "tsv" ? "\t" : ","} />;
  }
  if (kind === "json") return <JsonText text={text} />;
  if (kind === "md") {
    return (
      <div className="flex-1 overflow-auto px-5 py-4">
        <div
          data-testid="plain-file-markdown"
          className="prose prose-sm max-w-none text-ink-dark [&_p]:my-2 [&_li]:my-1 [&_a]:text-accent-amber-dark [&_a]:underline"
        >
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={moeMarkdownComponents}>
            {text}
          </ReactMarkdown>
        </div>
      </div>
    );
  }
  return (
    <div className="flex-1 overflow-auto px-5 py-4">
      <pre
        data-testid="plain-file-text"
        className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-ink-dark"
      >
        {text}
      </pre>
    </div>
  );
}

function JsonText({ text }: { text: string }) {
  const shown = useMemo(() => prettyPrintJson(text) ?? text, [text]);
  return (
    <div className="flex-1 overflow-auto px-5 py-4">
      <pre
        data-testid="plain-file-json"
        className="whitespace-pre font-mono text-[12px] leading-relaxed text-ink-dark"
      >
        {shown}
      </pre>
    </div>
  );
}

function DelimitedTable({ text, delimiter }: { text: string; delimiter: string }) {
  const { header, rows, total, columns } = useMemo(() => {
    const parsed = parseDelimited(text, delimiter);
    const [head = [], ...body] = parsed;
    const width = parsed.reduce((max, r) => Math.max(max, r.length), 0);
    return {
      header: head,
      rows: body.slice(0, PLAIN_FILE_MAX_ROWS),
      total: body.length,
      columns: width,
    };
  }, [text, delimiter]);

  if (columns === 0) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <p className="text-[13px] text-ink-medium">This file is empty.</p>
      </div>
    );
  }

  const cells = (row: string[]) => Array.from({ length: columns }, (_, c) => row[c] ?? "");

  return (
    <>
      <div className="min-h-0 flex-1 overflow-auto">
        <table data-testid="plain-file-table" className="border-collapse text-left text-[12px]">
          <thead className="sticky top-0 bg-paper-sand">
            <tr>
              {cells(header).map((cell, c) => (
                <th
                  key={c}
                  scope="col"
                  className="whitespace-nowrap border border-paper-parchment px-2.5 py-1.5 font-medium text-ink-black"
                >
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {cells(row).map((cell, c) => (
                  <td
                    key={c}
                    className="whitespace-nowrap border border-paper-parchment px-2.5 py-1 text-ink-dark"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {total > PLAIN_FILE_MAX_ROWS && (
        <p
          data-testid="plain-file-row-note"
          className="shrink-0 border-t border-paper-parchment px-3 py-1.5 text-[12px] text-ink-medium"
        >
          {`Showing the first ${PLAIN_FILE_MAX_ROWS.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} rows.`}
        </p>
      )}
    </>
  );
}
