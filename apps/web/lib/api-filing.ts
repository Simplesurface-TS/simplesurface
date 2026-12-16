/**
 * Filing (smart update, add-first) client calls. The routes are in `apps/api/src/routes/moe/file.ts`; the shapes
 * are Part 3 of `packages/shared/src/validation/smart-update.ts`. Contract: apps/api/src/moe-next/LEAD-CONTRACT.md Appendix F.
 *
 * The chat's calls, plus `getFiling` for the editor's Sources popover.
 */
import { apiFetch } from "@/lib/api";
import { benchMarker } from "@/lib/moe-bench-dock";
import type {
  FileRequest,
  Filing,
  FilingAnswerRequest,
  ThreadReportState,
} from "@simplesurface/shared";

export type { FileRequest, Filing, ThreadReportState };

/**
 * `POST /moe/file/:filingId/answer` body: the conflict question, the off-plan offer, or (release #73) the nudge in
 * the lead line, said yes or no to. A declined nudge of the same kind and subject never comes back in the thread.
 */
export type FilingAnswer = FilingAnswerRequest | { kind: "nudge"; choice: "accepted" | "declined" };

function path(filingId: string, tail = ""): string {
  return `/moe/file/${encodeURIComponent(filingId)}${tail}`;
}

/**
 * `POST /moe/file`: file the answer named (or every answer not yet in the report). With no report yet the server
 * makes one first (`createdReport`). Null when there was nothing to file (the chat then shows nothing at all).
 */
export async function apiFileThread(body: FileRequest): Promise<Filing | null> {
  const res = await apiFetch<Filing | { filing: null }>("/moe/file", {
    method: "POST",
    body: JSON.stringify({ ...body, ...benchMarker() }),
  });
  return res && "id" in res ? res : null;
}

/**
 * `GET /moe/file/thread/:threadId`: the thread's report state, with the chips Moe wrote with its newest answer
 * (`answerReplies` or `answerNext`, saved before the run completed).
 */
export function apiGetThreadReportState(threadId: string): Promise<ThreadReportState> {
  return apiFetch<ThreadReportState>(`/moe/file/thread/${encodeURIComponent(threadId)}`);
}

/** `POST /moe/file/:filingId/answer`: the conflict question, the off-plan offer or the nudge. */
export function apiAnswerFiling(filingId: string, body: FilingAnswer): Promise<Filing> {
  return apiFetch<Filing>(path(filingId, "/answer"), {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export type UndoResult = { ok: true; filing: Filing } | { ok: false; reason: string };

/**
 * `POST /moe/file/:filingId/undo`: removes exactly the blocks that filing wrote. A 409 means it can no longer be
 * undone cleanly; its `reason` is shown on the filed line ("That part changed since; use the version list").
 */
export async function apiUndoFiling(filingId: string): Promise<UndoResult> {
  try {
    const filing = await apiFetch<Filing>(path(filingId, "/undo"), { method: "POST" });
    return { ok: true, filing };
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    if (status === 409) {
      const message = err instanceof Error ? err.message : "";
      return { ok: false, reason: message || "That part changed since; use the version list" };
    }
    throw err;
  }
}

/** One entry of the report's Sources list, as the document map reads it. */
export interface FilingSource {
  /** The number citations use: `[n]`. */
  n: number;
  title: string;
  url: string;
}

/** `GET /moe/file/:filingId`: the filing plus what the editor's Sources popover shows. */
export type FilingDetail = Filing & {
  /** When the chat answer this filing came from was given (ISO). */
  answerAt: string;
  /** The source numbers that answer cites. */
  sourceNs: number[];
  sources: FilingSource[];
  /** An edit of the simpledoc (id `edit-…`): the margin hover's words, from the bench (copy:edit.HOVER). */
  hover?: { label: string; keep: string; undo: string };
};

/** The filing and the chat answer it came from, for the editor's Sources popover. */
export function getFiling(filingId: string): Promise<FilingDetail> {
  return apiFetch<FilingDetail>(`/moe/file/${encodeURIComponent(filingId)}`);
}
