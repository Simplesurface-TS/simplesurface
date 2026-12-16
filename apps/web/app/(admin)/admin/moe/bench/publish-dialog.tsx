"use client";

/**
 * The publish dialog (the EditPublish board): our own dialog, never the browser's. It lists the keys going live, the
 * contract tests and the evals, then publishes with `expectedVersion` set to the live version it showed.
 *
 * - Success: "Published as version vN"; the tray clears (the keys are read again) and the dock reads "Live · vN".
 * - 409 version_moved: someone else published first. The keys are read again and the ones they changed are marked in
 *   the tray, to review before publishing again.
 * - 422 tests_failed: the server's own run of the contract tests failed; the failing tests show.
 * - 409 store_off: the content store is off on this server.
 *
 * Roll back opens the same dialog for a version's content; it goes live as a new version.
 *
 * The publish names the keys it showed (`keys`). Just before it goes, the drafts are read again: if the server's draft
 * set is not the one shown (a draft saved, changed or discarded elsewhere), nothing is published and the tray is read
 * again. A second click while one is in flight does nothing.
 */

import { useEffect, useRef, useState } from "react";

import { KindChip, NameAndKey, btnClass } from "./bench-ui";
import { HereLine } from "./bench-tour";
import { costWords, keyLabel, kindChipOf, type ContentStore } from "@/lib/moe-bench/content-api";
import { PUBLISH_COPY, usePublishFlow, type PublishTarget } from "@/lib/moe-bench/publish-flow";
import { TestLines } from "./content-editor";
import { GOLDEN_SET_ID, formatUsd, listBenchBatches } from "@/lib/moe-bench/bench-api";
import type { BenchBatchSummary } from "@simplesurface/shared";

// The words and the flow are shared with the new Bench (lib/moe-bench/publish-flow.ts).
export { PUBLISH_COPY, evalArms } from "@/lib/moe-bench/publish-flow";
export type { EvalChecks, PublishTarget } from "@/lib/moe-bench/publish-flow";

/**
 * The golden conversations' latest run, beside Publish (advisory: it never blocks publishing). Nothing shows when the
 * batches cannot be read.
 */
export function GoldenRunLine() {
  const [latest, setLatest] = useState<BenchBatchSummary | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    listBenchBatches(GOLDEN_SET_ID)
      .then((b) => live && setLatest(b[0] ?? null))
      .catch(() => live && setLatest(undefined));
    return () => {
      live = false;
    };
  }, []);
  if (latest === undefined) return null;
  return (
    <p data-testid="publish-golden" className="m-0 text-xs text-[var(--bench-ink-2)]">
      {latest
        ? `Golden conversations, latest run: ${latest.passed} of ${latest.total} turns passed${latest.notGraded ? ` · ${latest.notGraded} not graded` : ""} · ${formatUsd(latest.usd)} · ${new Date(latest.createdAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}`
        : "Golden conversations: not run yet. Run them from the Evals tab."}
    </p>
  );
}

export function PublishDialog({
  target,
  store,
  onClose,
  onPublished,
  onSeeVersions,
  onVersionsChanged,
}: {
  target: PublishTarget;
  store: Pick<ContentStore, "refresh" | "setConflicts">;
  onClose: () => void;
  onPublished?: (version: number) => void;
  onSeeVersions?: () => void;
  /** Live moved under a refused publish or roll back: the versions list should be read again. */
  onVersionsChanged?: () => void;
}) {
  const { phase, note, setNote, go } = usePublishFlow({
    target,
    store,
    ...(onPublished ? { onPublished } : {}),
    ...(onVersionsChanged ? { onVersionsChanged } : {}),
  });
  const first = useRef<HTMLButtonElement | null>(null);
  useEffect(() => first.current?.focus(), [phase.at]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && phase.at !== "busy") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, phase.at]);

  const live = target.liveVersion;
  const n = target.kind === "publish" ? target.drafts.length : 0;
  const title =
    target.kind === "publish" ? PUBLISH_COPY.title(n) : PUBLISH_COPY.rollbackTitle(target.version);
  const body =
    target.kind === "publish"
      ? PUBLISH_COPY.body(n)
      : PUBLISH_COPY.rollbackBody(target.version, live + 1);

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(20,26,35,0.32)] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && phase.at !== "busy") onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="publish-title"
        data-testid="publish-dialog"
        className="box-border flex max-h-[calc(100vh-4rem)] w-[520px] max-w-full flex-col gap-3 overflow-y-auto rounded-xl border border-[var(--bench-line)] bg-white p-5 text-[13px] leading-5 text-[var(--bench-ink)] shadow-[0_16px_40px_rgba(20,26,35,0.18)]"
      >
        <h2 id="publish-title" className="m-0 text-[17px] font-semibold leading-6">
          {title}
        </h2>
        {phase.at === "done" ? (
          <>
            <div role="status" data-testid="publish-done" className="flex flex-col gap-0.5">
              <p className="m-0 font-semibold">{PUBLISH_COPY.done(phase.version)}</p>
              <p className="m-0">{PUBLISH_COPY.doneNext}</p>
            </div>
            <div className="flex justify-end gap-2">
              {onSeeVersions ? (
                <button
                  type="button"
                  onClick={() => {
                    onSeeVersions();
                    onClose();
                  }}
                  className={btnClass("secondary")}
                >
                  {PUBLISH_COPY.seeVersions}
                </button>
              ) : null}
              <button ref={first} type="button" onClick={onClose} className={btnClass("primary")}>
                {PUBLISH_COPY.close}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="m-0">{body}</p>
            {target.kind === "publish" ? (
              <>
                <HereLine id="publish" />
                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs">
                  {target.drafts.map((r) => (
                    <li key={r.key} className="flex flex-wrap items-start gap-1.5">
                      <KindChip kind={kindChipOf(r.key)} />
                      <NameAndKey name={keyLabel(r.key)} techKey={r.key} />
                    </li>
                  ))}
                </ul>
                <GoldenRunLine />
                <p className="m-0 text-xs text-[var(--bench-ink-2)]">
                  {`${PUBLISH_COPY.testsPass} · ${PUBLISH_COPY.evals(target.evalSummary, !!target.evalStale, target.evalChecks)}`}
                  {!target.evalSummary?.invalid && costWords(target.evalSummary?.cost) ? (
                    <span data-testid="publish-cost" className="block">
                      {costWords(target.evalSummary?.cost)}
                    </span>
                  ) : null}
                </p>
              </>
            ) : null}
            <label className="flex flex-col gap-1 text-xs text-[var(--bench-ink-2)]">
              {PUBLISH_COPY.note}
              <input
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
                className="h-8 rounded-md border border-[var(--bench-tile-line)] px-2 text-[13px] text-[var(--bench-ink)]"
              />
            </label>
            {phase.at === "failed" ? (
              <div
                role="alert"
                data-testid="publish-failed"
                className="flex flex-col gap-1.5 rounded-md border border-[var(--bench-red-line)] bg-[var(--bench-red-bg)] px-2.5 py-2 text-xs text-[var(--bench-red-ink)]"
              >
                <span>{phase.text}</span>
                {phase.tests?.map((k) => (
                  <div key={k.key}>
                    <NameAndKey name={keyLabel(k.key)} techKey={k.key} />
                    <TestLines tests={k.tests} />
                  </div>
                ))}
              </div>
            ) : null}
            <div className="flex justify-end gap-2">
              <button
                ref={first}
                type="button"
                disabled={phase.at === "busy"}
                onClick={onClose}
                className={btnClass("secondary")}
              >
                {PUBLISH_COPY.cancel}
              </button>
              <button
                type="button"
                data-testid="publish-confirm"
                hidden={phase.at === "failed" && !!phase.moved}
                disabled={phase.at === "busy"}
                onClick={() => void go()}
                className={btnClass("primary")}
              >
                {phase.at === "failed"
                  ? PUBLISH_COPY.tryAgain
                  : target.kind === "publish"
                    ? PUBLISH_COPY.publish
                    : PUBLISH_COPY.rollback}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
