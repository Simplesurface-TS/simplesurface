"use client";

/**
 * simplesheets in the web app (phase 1): the words (copy:simplesheet.WEB, GET /documents/simplesheets/lines), fetched
 * once; until they answer, and if they fail, the shared defaults the API itself starts from. Versions and restore are
 * every file's (lib/api-simpleslides.ts apiFileVersions / apiRestoreFileVersion).
 */

import { useEffect, useState } from "react";
import {
  filingSchema,
  SIMPLESHEET_LINES_DEFAULT,
  type Filing,
  type SimplesheetLineId,
  type SimplesheetLines,
} from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";

let linesCache: SimplesheetLines | null = null;
let linesLoad: Promise<SimplesheetLines> | null = null;

function loadLines(): Promise<SimplesheetLines> {
  linesLoad ??= apiFetch<Partial<SimplesheetLines>>("/documents/simplesheets/lines")
    .then((l) => (linesCache = { ...SIMPLESHEET_LINES_DEFAULT, ...l }))
    .catch(() => {
      linesLoad = null;
      return SIMPLESHEET_LINES_DEFAULT;
    });
  return linesLoad;
}

export type SheetT = (id: SimplesheetLineId, vars?: Record<string, string | number>) => string;

const fill = (t: string, vars: Record<string, string | number> = {}) =>
  t.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (m, n: string) =>
    Object.prototype.hasOwnProperty.call(vars, n) ? String(vars[n]) : m
  );

/** `t(id, vars)`: one of copy:simplesheet.WEB, filled. */
export function useSheetLines(): SheetT {
  const [lines, setLines] = useState<SimplesheetLines>(linesCache ?? SIMPLESHEET_LINES_DEFAULT);
  useEffect(() => {
    let live = true;
    void loadLines().then((l) => live && setLines(l));
    return () => {
      live = false;
    };
  }, []);
  return (id, vars) => fill(lines[id] ?? SIMPLESHEET_LINES_DEFAULT[id], vars);
}

/** Why an Undo of Moe's change did not go through: the API's own words, or someone else holds the check-out. */
export type SheetUndoRefusal = { reason: string | null; held: boolean };

/**
 * Undo of Moe's change to a simplesheet, through the API's undo (POST /moe/file/:id/undo): the copy before comes back
 * as the next version, reason "undo". A refusal carries the API's words (`reason`: the file changed since) or says the
 * check-out is someone else's; anything else throws.
 */
export async function apiUndoSheetChange(
  filingId: string
): Promise<{ ok: true; filing: Filing } | ({ ok: false } & SheetUndoRefusal)> {
  try {
    const raw = await apiFetch<unknown>(`/moe/file/${encodeURIComponent(filingId)}/undo`, {
      method: "POST",
    });
    return { ok: true, filing: filingSchema.parse(raw) };
  } catch (err) {
    const e = err as { status?: number; body?: { reason?: unknown; error?: unknown } } | null;
    if (e?.status !== 409) throw err;
    const reason = typeof e.body?.reason === "string" ? e.body.reason : null;
    return { ok: false, reason, held: e.body?.error === "checked_out" };
  }
}

/** Test hook: forget the fetched lines. */
export function __resetSheetLinesForTests(): void {
  linesCache = null;
  linesLoad = null;
}
