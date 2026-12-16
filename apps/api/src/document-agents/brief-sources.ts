/**
 * The DOCX brief's Sources page with titles and pages (PRD 3.5.19, 28 Nov: an uploaded PDF was listed by its file name
 * alone, with no pages). Code only, read from the chat the simpledoc was written in: the pages each source's citations
 * point at (a cite segment's passages, else its page list), and, for an uploaded file, the title its own text gives.
 * Nothing is invented: a source with no cited page keeps no page, and a file whose text names no title keeps its name.
 *
 *   withSourcePages(sources, messages, rows)   the simpledoc's Sources, each with its pages and real title
 */
import { normUrl } from "@simplesurface/shared";
import type { SessionSourceRow, ThreadMessage } from "../moe-next/update/material.js";
import { fileTitle } from "./deck-material.js";
import type { ReportSource } from "./types.js";

/** A title that is a file's name ("Report_2024.pdf"). */
const FILE_NAME = /\.[a-z0-9]{2,5}$/i;

type Cite = {
  type?: string;
  sourceIds?: string[];
  passages?: { sourceId?: string; page?: number }[];
  page?: number;
  pages?: number[];
};

/** The pages the chat's citations of these session sources point at. */
function citedPages(messages: readonly ThreadMessage[], ids: ReadonlySet<string>): number[] {
  const out = new Set<number>();
  for (const m of messages)
    for (const seg of m.segments as Cite[]) {
      if (seg.type !== "cite" || !seg.sourceIds?.some((id) => ids.has(id))) continue;
      const own = (seg.passages ?? []).filter((p) => p.sourceId && ids.has(p.sourceId));
      if (own.length) {
        for (const p of own) if (Number.isInteger(p.page) && p.page! > 0) out.add(p.page!);
        continue;
      }
      // A chip's page list is its one source's only when it cites one source.
      if (seg.sourceIds.length !== 1) continue;
      for (const p of seg.pages?.length ? seg.pages : seg.page ? [seg.page] : [])
        if (Number.isInteger(p) && p > 0) out.add(p);
    }
  return [...out].sort((a, z) => a - z);
}

/** An uploaded file's title from its text: its first heading, else the first line of its first page (a PDF). */
function realTitle(name: string, rows: readonly SessionSourceRow[]): string | null {
  for (const r of rows) {
    const stored = r.bodyText ?? r.excerpt ?? "";
    const fromHeading = fileTitle(name, stored);
    if (fromHeading !== name) return fromHeading;
    const first = /^\s*Page 1:\s*([^\n]{3,160})/m.exec(stored)?.[1]?.trim();
    if (first) {
      const fromPage = fileTitle(name, `# ${first.replace(/[.:;,]\s*$/, "")}`);
      if (fromPage !== name) return fromPage;
    }
  }
  return null;
}

/** The simpledoc's Sources, each with the pages the chat cited and, for an uploaded file, the title its text gives. */
export function withSourcePages(
  sources: readonly ReportSource[],
  messages: readonly ThreadMessage[],
  rows: readonly SessionSourceRow[]
): ReportSource[] {
  return sources.map((s) => {
    const key = normUrl(s.url);
    const mine = rows.filter((r) => r.url && normUrl(r.url) === key);
    if (!mine.length) return s;
    const pages = citedPages(messages, new Set(mine.map((r) => r.sourceId)));
    const title =
      !/^https?:\/\//i.test(s.url) && FILE_NAME.test(s.title.trim())
        ? realTitle(s.title.trim(), mine)
        : null;
    return {
      ...s,
      ...(pages.length ? { pages } : {}),
      ...(title ? { title, file: s.title.trim() } : {}),
    };
  });
}
