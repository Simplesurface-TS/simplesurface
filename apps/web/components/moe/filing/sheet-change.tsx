"use client";

/**
 * Moe's change to a simplesheet, on its line under the answer (simplesheets phase 1): "Changed 3 cells in Model.xlsx ·
 * Open · Keep · Undo".
 *
 * The change is already saved as a version when the line shows (the API applies it, keeping the copy before). Undo
 * takes it back through the API's own undo (POST /moe/file/:id/undo): the copy before comes back as the next version,
 * reason "undo", refused in the API's words when the file changed since or someone else holds it. Keep settles it: the
 * line keeps its words and loses Keep and Undo (remembered in this browser; the Versions list still has the copy
 * before). Every word is copy:simplesheet.WEB, except the change's own line (copy:simplesheet.LINE, written by the API).
 */

import { useState } from "react";
import type { Filing } from "@simplesurface/shared";
import { useSheetLines, type SheetUndoRefusal } from "@/lib/api-simplesheets";
import { Dot } from "@/components/moe/lead/parts";
import { LEAD, LINK } from "@/components/moe/lead/styles";

const KEPT_KEY = (id: string) => `blitz:sheet-kept:${id}`;

function readKept(id: string): boolean {
  try {
    return window.localStorage.getItem(KEPT_KEY(id)) === "1";
  } catch {
    return false;
  }
}

function rememberKept(id: string): void {
  try {
    window.localStorage.setItem(KEPT_KEY(id), "1");
  } catch {
    // Storage blocked: kept for this visit only.
  }
}

export interface SheetChangeHandlers {
  /** Opens the simplesheet as a tab. */
  onOpen: (documentId: string) => void;
  /** Undo of one change, through the API's undo; a refusal says why. */
  onUndo: (filing: Filing) => Promise<{ ok: true } | ({ ok: false } & SheetUndoRefusal)>;
}

function SheetChangeLine({
  filing,
  handlers,
  readOnly,
}: {
  filing: Filing;
  handlers: SheetChangeHandlers | undefined;
  readOnly: boolean;
}) {
  const t = useSheetLines();
  const [kept, setKept] = useState(() => readKept(filing.id));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  if (filing.undone) {
    return (
      <div data-testid="moe-sheet-change-undone">
        {t("undone", { name: filing.documentTitle || t("marker") })}
      </div>
    );
  }
  const decided = kept || readOnly || !handlers;
  return (
    <div data-testid="moe-sheet-change" data-filing-id={filing.id}>
      <div>
        <span>{filing.line}</span>
        {handlers && filing.documentId ? (
          <>
            <Dot />
            <button
              type="button"
              data-testid="moe-sheet-change-open"
              className={LINK}
              onClick={() => handlers.onOpen(filing.documentId!)}
            >
              {t("open")}
            </button>
          </>
        ) : null}
        {kept ? (
          <>
            <Dot />
            <span data-testid="moe-sheet-change-kept">{t("kept")}</span>
          </>
        ) : null}
        {decided ? null : (
          <>
            <Dot />
            <button
              type="button"
              data-testid="moe-sheet-change-keep"
              className={LINK}
              disabled={busy}
              onClick={() => {
                rememberKept(filing.id);
                setKept(true);
                setNotice(null);
              }}
            >
              {t("keep")}
            </button>
            <Dot />
            <button
              type="button"
              data-testid="moe-sheet-change-undo"
              className={LINK}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setNotice(null);
                let why: string | null = null;
                try {
                  const r = await handlers!.onUndo(filing);
                  if (!r.ok) why = r.reason ?? t(r.held ? "undo_held" : "undo_failed");
                } catch {
                  why = t("undo_failed");
                }
                setBusy(false);
                setNotice(why);
              }}
            >
              {t("undo")}
            </button>
          </>
        )}
      </div>
      {notice ? (
        <div data-testid="moe-sheet-change-notice" role="status">
          {notice}
        </div>
      ) : null}
    </div>
  );
}

/** The turn's changes to simplesheets, one line each, oldest first. */
export function SheetChanges({
  filings,
  handlers,
  readOnly = false,
}: {
  filings: Filing[];
  handlers: SheetChangeHandlers | undefined;
  readOnly?: boolean;
}) {
  if (filings.length === 0) return null;
  return (
    <div data-testid="moe-sheet-changes" className={LEAD}>
      {filings.map((f) => (
        <SheetChangeLine key={f.id} filing={f} handlers={handlers} readOnly={readOnly} />
      ))}
    </div>
  );
}
