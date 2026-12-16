"use client";

/**
 * A Moe message's text in the Bench's own light renderer: react-markdown + remark-gfm with a plain link (opens in a new
 * tab; it never routes to the source pane), a cite segment as a `[S3]` link to the source's address, and the document,
 * file job and file offer segments picked out.
 */

import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import type { SessionSource } from "@/lib/sources-api";

/** A segment as saved on a message: text, cite, document, file_offer, file_job. Read loosely, never trusted. */
export type ThreadSegment = { type?: string; [key: string]: unknown };

const plainComponents: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-blue-700 underline underline-offset-2"
    >
      {children}
    </a>
  ),
};

/** Markdown with plain links. The wrapper keeps long lines and tables inside the column. */
export function BenchMarkdown({ children }: { children: string }) {
  return (
    <div className="max-w-none space-y-2 overflow-x-auto break-words [&_li]:ml-5 [&_ol]:list-decimal [&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_th]:border [&_th]:px-2 [&_ul]:list-disc">
      <Markdown remarkPlugins={[remarkGfm]} components={plainComponents}>
        {children}
      </Markdown>
    </div>
  );
}

function safeHref(url: string): string | null {
  if (!/^https?:\/\//i.test(url)) return null;
  return url.replace(/[<>\s]/g, (c) => encodeURIComponent(c));
}

function citeMarkdown(sourceIds: string[], byId: Map<string, SessionSource>): string {
  return sourceIds
    .map((id) => {
      const label = id.toUpperCase();
      const url = byId.get(id)?.url;
      const href = url ? safeHref(url) : null;
      return href ? `[${label}](<${href}>)` : `\\[${label}\\]`;
    })
    .join(" ");
}

/** The segments' text and cites as one markdown string, so a cite stays inline in its sentence. */
export function segmentsToMarkdown(segments: ThreadSegment[], sources: SessionSource[]): string {
  const byId = new Map(sources.map((s) => [s.source_id, s]));
  let out = "";
  for (const seg of segments) {
    if (seg.type === "text" && typeof seg.text === "string") {
      out += seg.text;
    } else if (seg.type === "cite" && Array.isArray(seg.sourceIds)) {
      const ids = seg.sourceIds.filter((s): s is string => typeof s === "string");
      if (ids.length === 0) continue;
      if (out.length > 0 && !/\s$/.test(out)) out += " ";
      out += citeMarkdown(ids, byId);
    }
  }
  return out;
}

interface SegmentChip {
  key: string;
  text: string;
}

/** Document and file job segments, one chip each (an offer is an OfferRow, see `offerIdsOf`). */
export function chipsOf(segments: ThreadSegment[]): SegmentChip[] {
  const chips: SegmentChip[] = [];
  segments.forEach((seg, i) => {
    if (seg.type === "document") {
      const title = typeof seg.title === "string" ? seg.title : "Untitled";
      const format = typeof seg.format === "string" ? seg.format : "file";
      chips.push({ key: `d${i}`, text: `Document: ${title} (${format})` });
    } else if (seg.type === "file_job") {
      const id = typeof seg.jobId === "string" ? seg.jobId.slice(0, 8) : "";
      chips.push({ key: `j${i}`, text: `File job ${id}`.trim() });
    }
  });
  return chips;
}

/** The ids of the file offers on a message, in order. */
export function offerIdsOf(segments: ThreadSegment[]): string[] {
  return segments.flatMap((seg) =>
    seg.type === "file_offer" && typeof seg.offerId === "string" && seg.offerId ? [seg.offerId] : []
  );
}
