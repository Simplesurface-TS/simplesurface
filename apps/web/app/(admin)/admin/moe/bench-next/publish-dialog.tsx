"use client";

/**
 * Publish and Roll back on the new Bench: our own dialog (the app's), over the one publish flow both Bench pages share
 * (lib/moe-bench/publish-flow.ts: the 409, 422 and 403 states, and the re-read of the drafts before it goes).
 *
 * - Publish lists the keys going live, each with its diff when the page gives one (`diffOf`), and sends exactly those
 *   (`keys`): on Edit & publish that is every pending draft, together as one version.
 * - Roll back lists every key the roll back changes (the diff of live against that version), not just the open key:
 *   a roll back puts the whole version live again (R6).
 */

import { useEffect, useState } from "react";
import type { ContentKeyRow, DiffResponse } from "@simplesurface/shared";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";

import { errorLine } from "@/lib/moe-bench/bench-api";
import {
  changeLine,
  diffContentVersions,
  keyLabel,
  type ContentStore,
} from "@/lib/moe-bench/content-api";
import { PUBLISH_COPY, usePublishFlow, type PublishTarget } from "@/lib/moe-bench/publish-flow";

import { Diff, mono } from "./bench-next-ui";
import type { DiffPart } from "./types";

/** The shared words, with the new page's own where they name the old page's tray. */
const COPY = {
  ...PUBLISH_COPY,
  moved: (v: number) =>
    `Someone else published${v >= 0 ? ` v${v}` : ""} first, so nothing of yours went live. The keys they changed now say "Live changed since your draft": review them, then publish again.`,
  draftsChanged:
    "This draft changed since the dialog opened (saved, changed or discarded elsewhere), so nothing was published. It was read again: check it, then publish again.",
};

export const DIALOG_COPY = {
  rollbackKeys: (n: number) => `${n} ${n === 1 ? "key changes" : "keys change"}:`,
  reading: "Reading what changes…",
  nothing: "Nothing changes: this version holds what is live now.",
} as const;

function KeyLine({ k, line, diff }: { k: string; line?: string; diff?: DiffPart[] }) {
  return (
    <li className="py-0.5">
      <span className="text-ink-black">{keyLabel(k)}</span>
      {line ? <span className="text-ink-medium"> · {line}</span> : null}
      <span className={`block ${mono}`}>{k}</span>
      {diff?.length ? (
        <div className="mt-1">
          <Diff parts={diff} />
        </div>
      ) : null}
    </li>
  );
}

/** What a roll back to `version` changes: every key whose value differs from live now. */
function useRollbackChanges(target: PublishTarget) {
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (target.kind !== "rollback") return;
    let gone = false;
    diffContentVersions(target.liveVersion, target.version)
      .then((d) => !gone && setDiff(d))
      .catch((err: unknown) => !gone && setError(errorLine(err, "Could not read what changes.")));
    return () => {
      gone = true;
    };
  }, [target]);
  return { diff, error };
}

export function PublishDialog({
  target,
  store,
  note: startNote = "",
  diffOf,
  onClose,
  onDone,
}: {
  target: PublishTarget;
  store: Pick<ContentStore, "refresh" | "setConflicts">;
  /** The editor's own note on what the change does: the version's note unless they change it here. */
  note?: string;
  /** A publish draft's change against live, drawn under its line. */
  diffOf?: (row: ContentKeyRow) => DiffPart[];
  onClose: () => void;
  /** Published or rolled back (with the new version), or live moved under it (none): the versions list reads again. */
  onDone?: (version?: number) => void;
}) {
  const flow = usePublishFlow({
    target,
    store,
    copy: COPY,
    only: true,
    ...(onDone ? { onPublished: (v: number) => onDone(v), onVersionsChanged: () => onDone() } : {}),
  });
  const { phase, note, setNote, go } = flow;
  useEffect(() => setNote(startNote), [startNote, setNote]);
  const rollback = useRollbackChanges(target);

  const busy = phase.at === "busy";
  const n = target.kind === "publish" ? target.drafts.length : 0;
  const title = target.kind === "publish" ? COPY.title(n) : COPY.rollbackTitle(target.version);
  const body =
    target.kind === "publish"
      ? COPY.body(n)
      : COPY.rollbackBody(target.version, target.liveVersion + 1);
  const rollbackReady = target.kind !== "rollback" || (rollback.diff?.keys.length ?? 0) > 0;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        size="sm"
        // The dialog is portalled out of the page: `bench-next` brings the page's colour variables with it.
        className="bench-next top-1/2 max-h-[calc(100vh-4rem)] max-w-[520px] overflow-y-auto"
        data-testid="bn-publish-dialog"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{phase.at === "done" ? COPY.doneNext : body}</DialogDescription>
        </DialogHeader>
        {phase.at === "done" ? (
          <p role="status" className="m-0 font-semibold">
            {COPY.done(phase.version)}
          </p>
        ) : (
          <div className="flex flex-col gap-3 text-[13px]">
            {target.kind === "publish" ? (
              <ul className="m-0 max-h-[50vh] list-none overflow-auto p-0" aria-label="Going live">
                {target.drafts.map((r) => (
                  <KeyLine key={r.key} k={r.key} {...(diffOf ? { diff: diffOf(r) } : {})} />
                ))}
              </ul>
            ) : rollback.error ? (
              <p role="alert" className="m-0 text-[var(--bn-bad-ink)]">
                {rollback.error}
              </p>
            ) : !rollback.diff ? (
              <p className="m-0 text-ink-medium">{DIALOG_COPY.reading}</p>
            ) : rollback.diff.keys.length === 0 ? (
              <p className="m-0 text-ink-medium">{DIALOG_COPY.nothing}</p>
            ) : (
              <div>
                <div className="text-ink-dark">
                  {DIALOG_COPY.rollbackKeys(rollback.diff.keys.length)}
                </div>
                <ul
                  className="m-0 mt-1 max-h-56 list-none overflow-auto p-0"
                  aria-label="Keys that change"
                >
                  {rollback.diff.keys.map((k) => (
                    <KeyLine key={k.key} k={k.key} line={changeLine(k.a, k.b, false, k.key)} />
                  ))}
                </ul>
              </div>
            )}
            <label className="flex flex-col gap-1 text-[12px] text-ink-medium">
              {COPY.note}
              <input
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
                className="h-8 rounded-md border border-paper-parchment bg-[var(--bn-field)] px-2 text-[13px] text-ink-black"
              />
            </label>
            {phase.at === "failed" ? (
              <div
                role="alert"
                className="rounded-md bg-[var(--bn-bad-tint)] px-2.5 py-2 text-[12px] text-[var(--bn-bad-ink)]"
              >
                {phase.text}
                {phase.tests?.map((k) => (
                  <div key={k.key} className="mt-1">
                    <b>{keyLabel(k.key)}</b>
                    {k.tests
                      .filter((t) => !t.ok)
                      .map((t) => (
                        <div key={t.id}>{t.why ?? t.id}</div>
                      ))}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        )}
        <DialogFooter>
          {phase.at === "done" ? (
            <Button type="button" variant="primary" size="md" onClick={onClose}>
              {COPY.close}
            </Button>
          ) : (
            <>
              <Button type="button" variant="ghost" size="md" disabled={busy} onClick={onClose}>
                {COPY.cancel}
              </Button>
              {phase.at === "failed" && phase.moved ? null : (
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  disabled={busy || !rollbackReady}
                  onClick={() => void go()}
                  data-testid="bn-publish-confirm"
                >
                  {phase.at === "failed"
                    ? COPY.tryAgain
                    : target.kind === "publish"
                      ? COPY.publish
                      : COPY.rollback}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
