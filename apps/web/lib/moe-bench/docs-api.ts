/**
 * The bench's Document tab and its neighbours: the calls and the copy.
 *
 * - The bench workspace's reports (simple.docs), listed and created through the app's own document routes, and made
 *   known to the document store without loading the workspace (lib/document-store.ts `addKnownDocuments`).
 * - A filing's parts, before and after (GET /admin/moe/bench/filings/:filingId).
 * - A slides job's thumbnails (GET /admin/moe/bench/jobs/:jobId/thumbnails).
 *
 * Types come from the shared contract (packages/shared/src/moe/bench-docs.ts).
 */

import { useEffect, useState } from "react";
import type {
  BenchFilingDocResponse,
  BenchJobThumbnailsResponse,
  FilingPartSnapshot,
} from "@simplesurface/shared";

import { apiFetch, type DocumentApiShape } from "@/lib/api";
import { addKnownDocuments } from "@/lib/document-store";

import { errorLine, isRateLimited, retryAfter } from "./bench-api";
import { lcsDiff } from "./content-api";

export const DOC_COPY = {
  tab: "simpledoc",
  report: "simpledoc",
  caption: "Same simpledoc component as the app; bench workspace only",
  newReport: "New simpledoc",
  newTitle: "Untitled",
  creating: "Creating…",
  pick: "Pick a simpledoc",
  none: "No simpledoc in the bench workspace yet. New simpledoc makes one here, or ask Moe to add an answer to a simpledoc.",
  noDock: "Open the chat in the dock first: the simpledoc tab shows the dock's bench workspace.",
  loading: "Loading the simpledocs…",
  otherWorkspace:
    "That simpledoc is in another workspace. The simpledoc tab shows the bench workspace's simpledocs only.",
  filedIn: (turn: number | null) => (turn ? `Filed in Turn ${turn}` : "Filed"),
  filedPill: (turn: number | null, blocks: number | null) =>
    `${turn ? `Filed in Turn ${turn}` : "Filed"}${blocks !== null ? ` · ${blocks} ${blocks === 1 ? "block" : "blocks"}` : ""}`,
  showInDocument: "Show in the simpledoc",
  noneOpen: "No simpledoc open",
  showGone: "That part is no longer in the simpledoc (or it has not loaded): nothing to show.",
  partsMissing:
    "The filing's parts are not on its record (filed before the bench kept them, or nothing was written): only the blocks it marked are lit.",
  partsLoading: "Reading the filing's parts…",
  /** The report Moe made for a filing when none was open (the no-report path): open here, because the filing went there. */
  fromMoe: "New simpledoc from Moe",
  /** The selected filing went to a report that is not the one open here. */
  filedElsewhere: (turn: number | null, title: string | null) =>
    `${turn ? `Turn ${turn}` : "This filing"} filed into ${title ? `“${title}”` : "another simpledoc"}, which is not open here.`,
  openIt: "Open it",
  seeChange: "See change",
  /** The way into a filing's before and after (the job panel), wherever a filing is listed. */
  beforeAfter: "Before / after",
} as const;

/** How long a Show waits for the report to load and the part to appear before giving up quietly. */
export const SHOW_WAIT_MS = 8000;

/** The bench workspace's reports: its simple.docs, newest first. Every one is made known to the document store. */
export async function listBenchReports(workspaceId: string): Promise<DocumentApiShape[]> {
  const docs = await apiFetch<DocumentApiShape[]>(
    `/workspaces/${encodeURIComponent(workspaceId)}/documents`
  );
  const reports = docs
    .filter((d) => d.format === "simpledoc" && d.workspaceId === workspaceId)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  addKnownDocuments(reports);
  return reports;
}

/** New report: a simple.doc in the bench workspace, as the app's "New" makes one. */
export async function createBenchReport(
  workspaceId: string,
  title: string = DOC_COPY.newTitle
): Promise<DocumentApiShape> {
  const created = await apiFetch<DocumentApiShape>(
    `/workspaces/${encodeURIComponent(workspaceId)}/documents`,
    { method: "POST", body: JSON.stringify({ title, format: "simpledoc" }) }
  );
  addKnownDocuments([created]);
  return created;
}

export function getBenchFiling(filingId: string): Promise<BenchFilingDocResponse> {
  return apiFetch<BenchFilingDocResponse>(
    `/admin/moe/bench/filings/${encodeURIComponent(filingId)}`
  );
}

export function getBenchJobThumbnails(jobId: string): Promise<BenchJobThumbnailsResponse> {
  return apiFetch<BenchJobThumbnailsResponse>(
    `/admin/moe/bench/jobs/${encodeURIComponent(jobId)}/thumbnails`
  );
}

/**
 * What an unavailable deck does, by the server's reason: the renderer busy → a retry (it never queues ahead of the
 * analysts' own reviews); deleted → said so, no Open or Download; anything else (no renderer, a failed render, over
 * the slide limit) → the job's laid-out pages when it kept them, else the server's line.
 */
export function unavailableMode(
  res: Pick<BenchJobThumbnailsResponse, "reason" | "layoutPreview">
): "busy" | "deleted" | "layout" | "message" {
  if (res.reason === "busy") return "busy";
  if (res.reason === "deleted") return "deleted";
  return res.layoutPreview ? "layout" : "message";
}

/** A part's text as lines (blank lines dropped): a paragraph, a list item or a table row each. */
export const linesOf = (md: string | null): string[] =>
  (md ?? "").split("\n").filter((l) => l.trim().length > 0);

export type DiffLine = { n: number; text: string; mark: "same" | "add" | "del" };

/** A filed part's lines before and after, numbered per side, with what the filing added and removed marked. */
export function partLines(p: FilingPartSnapshot): { before: DiffLine[]; after: DiffLine[] } {
  const before: DiffLine[] = [];
  const after: DiffLine[] = [];
  for (const o of lcsDiff(linesOf(p.before), linesOf(p.after))) {
    if (o.op !== "add")
      before.push({ n: before.length + 1, text: o.text, mark: o.op === "del" ? "del" : "same" });
    if (o.op !== "del")
      after.push({ n: after.length + 1, text: o.text, mark: o.op === "add" ? "add" : "same" });
  }
  return { before, after };
}

export type FilingDocState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; value: BenchFilingDocResponse }
  /** 404: no parts row on the record (or the route is not on this server yet). */
  | { status: "missing" }
  | { status: "error"; message: string };

/**
 * The waits between reads of a filing's record while it may still be being written: its record is read as soon as the
 * bench sees the filing, which can be before the filing has finished (the parts row lands at its end, a 404 until
 * then). After the last wait the filing reads as having no parts; a newer sign of it (`version`) asks again.
 */
export const FILING_RETRY_MS = [500, 1000, 2000, 4000] as const;
/** At most this many 429 waits per read (each as long as the server asks), on top of the 404 waits. */
const FILING_RATE_WAITS = 3;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One read of a filing's parts, waiting out a record not written yet (404) and a 429, as above. */
async function readFiling(filingId: string): Promise<BenchFilingDocResponse> {
  let notYet = 0;
  let slowed = 0;
  for (;;) {
    try {
      return await getBenchFiling(filingId);
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      if (status === 404 && notYet < FILING_RETRY_MS.length) {
        await sleep(FILING_RETRY_MS[notYet++]!);
        continue;
      }
      if (isRateLimited(err) && slowed < FILING_RATE_WAITS) {
        slowed++;
        await sleep(retryAfter(err));
        continue;
      }
      throw err;
    }
  }
}

/** A filing's parts, read once per id while the page is up (a filing record never changes after it is written). */
const filingCache = new Map<string, Promise<BenchFilingDocResponse>>();

export function clearFilingCache(): void {
  filingCache.clear();
}

/**
 * A filing's parts. `version` is any sign that the filing has moved on (its record's row count, say): a new one asks
 * again when the last read found nothing; a read that found the parts is kept.
 */
export function useFilingDoc(
  filingId: string | null,
  version: string | number = ""
): FilingDocState {
  const [state, setState] = useState<{ id: string | null; s: FilingDocState }>({
    id: null,
    s: { status: "idle" },
  });
  useEffect(() => {
    if (!filingId) return;
    let alive = true;
    setState((prev) =>
      // A newer sign of the same filing keeps what is shown until the new read answers.
      prev.id === filingId && prev.s.status !== "idle"
        ? prev
        : { id: filingId, s: { status: "loading" } }
    );
    let p = filingCache.get(filingId);
    if (!p) {
      p = readFiling(filingId);
      filingCache.set(filingId, p);
      // A failed read is not kept: the next selection (or a newer sign of it) asks again.
      p.catch(() => {
        if (filingCache.get(filingId) === p) filingCache.delete(filingId);
      });
    }
    p.then(
      (value) => alive && setState({ id: filingId, s: { status: "ready", value } }),
      (err: unknown) => {
        if (!alive) return;
        const status = (err as { status?: number } | null)?.status;
        setState({
          id: filingId,
          s:
            status === 404
              ? { status: "missing" }
              : { status: "error", message: errorLine(err, "Could not read the filing.") },
        });
      }
    );
    return () => {
      alive = false;
    };
  }, [filingId, version]);
  if (!filingId) return { status: "idle" };
  return state.id === filingId ? state.s : { status: "loading" };
}
