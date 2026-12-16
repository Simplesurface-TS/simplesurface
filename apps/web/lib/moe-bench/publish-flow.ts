/**
 * Publishing and rolling back Moe content, as both Bench pages do it: the words, and the one flow behind the dialog
 * (moved out of the old Bench's publish-dialog.tsx, which draws it on the old page; the new page draws its own).
 *
 * - Publish names the keys it showed (`keys`): without them the server publishes every one of the caller's drafts.
 *   Just before it goes, the drafts are read again: if they are not the ones shown (saved, changed or discarded
 *   elsewhere), nothing is published.
 * - 409 version_moved: someone else published first; the keys they changed are marked (`setConflicts`).
 * - 422 tests_failed: the server's own run of the contract tests failed; the failing tests come back.
 * - 409 store_off, 403 publish_permission_required and the other refusals: a line in words, never the raw code.
 *
 * A second click while one is in flight does nothing.
 */

import { useRef, useState } from "react";
import type { ContentKeyRow, ContentTestResult, EvalSummary } from "@simplesurface/shared";

import {
  draftSignature,
  getContentKeys,
  publishContent,
  publishRefusal,
  rollbackContent,
  type ContentStore,
} from "./content-api";

export const PUBLISH_COPY = {
  title: (n: number) => `Publish ${n} ${n === 1 ? "change" : "changes"}?`,
  body: (n: number) =>
    `Publish ${n} ${n === 1 ? "change" : "changes"} to live. Every user's next turn ${n === 1 ? "uses it" : "uses them"}.`,
  rollbackTitle: (v: number) => `Roll back to v${v}?`,
  rollbackBody: (v: number, next: number) =>
    `Put v${v}'s content live again. It goes live as a new version (v${next}); every user's next turn uses it.`,
  testsPass: "Automatic tests all pass",
  /** Per arm: the checks passed when the dialog has them, else the summary's whole turns, named as such. */
  evals: (s: EvalSummary | null | undefined, stale: boolean, checks?: EvalChecks | null) =>
    s?.invalid
      ? "Evals: Draft not applied · eval invalid"
      : !s
        ? "Evals: not run"
        : `Evals: ${evalArms(checks ?? s, checks ? "checks" : "turns pass every check")}${stale ? " (stale: drafts changed)" : ""}`,
  note: "Note (optional)",
  publish: "Publish",
  rollback: "Roll back",
  cancel: "Cancel",
  close: "Close",
  done: (v: number) => `Published as version v${v}.`,
  doneNext: "Every user's next turn uses it.",
  seeVersions: "See versions",
  failed: (reason: string, live: number) => `Couldn't publish (${reason}). Live is still v${live}.`,
  /** A refusal reason with no wording of its own: never the raw code. */
  failedNoWording: (live: number) => `Can't publish this yet. Live is still v${live}.`,
  tryAgain: "Try again",
  moved: (v: number) =>
    `Someone else published${v >= 0 ? ` v${v}` : ""} first, so nothing of yours went live. Your drafts were read again and the keys they changed are marked in the tray: review them, then publish again.`,
  rollbackMoved: (v: number) =>
    `Someone else published${v >= 0 ? ` v${v}` : ""} first, so the roll back did not happen. The versions list was read again: check it, then roll back again.`,
  draftsChanged:
    "Your drafts changed since this dialog opened (saved, changed or discarded elsewhere), so nothing was published. They were read again: check the tray, then publish again.",
  testsFailed: "an automatic test fails on the server",
  storeOff: "the content store is off on this server",
  /** The server's other refusal codes, in words. */
  reasons: {
    nothing_to_publish: "there are no drafts to publish",
    too_large: "the content is over the 2 MB limit for a version",
    no_such_version: "that version does not exist",
    publish_permission_required: "publishing needs the publish permission",
    read_only: "a key in it is read-only here",
  } as Record<string, string>,
} as const;

/** The words a page publishes with: the shared ones, with any line of its own (plain strings, not the literals). */
export type PublishCopy = {
  [K in keyof typeof PUBLISH_COPY]: (typeof PUBLISH_COPY)[K] extends string
    ? string
    : (typeof PUBLISH_COPY)[K];
};

type ArmCount = { passed: number; total: number };
/** Checks passed per arm over the eval's graded turns (tests-evals-panel.tsx `checkTotals`). */
export type EvalChecks = { live: ArmCount | null; draft: ArmCount };

/** "live 5 of 6 checks → draft 5 of 6 checks · same on both": an arm's result never reads as a lone failure. */
export function evalArms(c: { live: ArmCount | null; draft: ArmCount }, unit: string): string {
  const same = !!c.live && c.live.passed === c.draft.passed && c.live.total === c.draft.total;
  if (!c.draft.total && !c.live?.total) return "no checks";
  return `${c.live ? `live ${c.live.passed} of ${c.live.total} → ` : ""}draft ${c.draft.passed} of ${c.draft.total} ${unit}${same ? " · same on both" : ""}`;
}

export type PublishTarget =
  | {
      kind: "publish";
      drafts: readonly ContentKeyRow[];
      liveVersion: number;
      evalId?: string | null;
      evalSummary?: EvalSummary | null;
      evalStale?: boolean;
      evalChecks?: EvalChecks | null;
    }
  | { kind: "rollback"; version: number; liveVersion: number };

export type PublishPhase =
  | { at: "confirm" }
  | { at: "busy" }
  | { at: "done"; version: number }
  | {
      at: "failed";
      text: string;
      tests?: { key: string; tests: ContentTestResult[] }[];
      /** Live moved: trying again from this dialog would publish over it, so it only closes. */
      moved?: boolean;
    };

export function usePublishFlow({
  target,
  store,
  onPublished,
  onVersionsChanged,
  copy = PUBLISH_COPY,
  only = false,
}: {
  target: PublishTarget;
  store: Pick<ContentStore, "refresh" | "setConflicts">;
  onPublished?: (version: number) => void;
  /** Live moved under a refused publish or roll back: the versions list should be read again. */
  onVersionsChanged?: () => void;
  copy?: PublishCopy;
  /**
   * The re-read compares only the drafts listed (a publish of some of your drafts), not your whole draft set (the old
   * Bench's tray publishes them all).
   */
  only?: boolean;
}) {
  const [phase, setPhase] = useState<PublishPhase>({ at: "confirm" });
  const [note, setNote] = useState("");
  const inFlight = useRef(false);
  const live = target.liveVersion;

  const go = async (noteText = note) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPhase({ at: "busy" });
    try {
      if (target.kind === "publish") {
        // The server must still hold exactly the drafts this dialog listed.
        const fresh = await getContentKeys();
        const listed = new Set(target.drafts.map((d) => d.key));
        const now = only ? fresh.keys.filter((r) => listed.has(r.key)) : fresh.keys;
        if (draftSignature(now) !== draftSignature(target.drafts)) {
          void store.refresh();
          setPhase({ at: "failed", text: copy.draftsChanged, moved: true });
          return;
        }
      }
      const res =
        target.kind === "publish"
          ? await publishContent({
              expectedVersion: live,
              keys: target.drafts.map((d) => d.key),
              note: noteText.trim(),
              ...(target.evalId ? { evalId: target.evalId } : {}),
            })
          : await rollbackContent(target.version, { expectedVersion: live, note: noteText.trim() });
      store.setConflicts(new Set());
      setPhase({ at: "done", version: res.version });
      onPublished?.(res.version);
      void store.refresh();
    } catch (err) {
      const r = publishRefusal(err);
      if (r.kind === "moved" && target.kind === "rollback") {
        onVersionsChanged?.();
        void store.refresh();
        setPhase({ at: "failed", text: copy.rollbackMoved(r.liveVersion), moved: true });
      } else if (r.kind === "moved") {
        store.setConflicts(new Set(r.conflicts));
        onVersionsChanged?.();
        void store.refresh();
        setPhase({ at: "failed", text: copy.moved(r.liveVersion), moved: true });
      } else if (r.kind === "tests") {
        setPhase({
          at: "failed",
          text: copy.failed(copy.testsFailed, live),
          tests: r.keys.filter((k) => k.tests.some((t) => !t.ok)),
        });
      } else if (r.kind === "store_off") {
        setPhase({ at: "failed", text: copy.failed(copy.storeOff, live) });
      } else {
        setPhase({
          at: "failed",
          text: copy.reasons[r.reason]
            ? copy.failed(copy.reasons[r.reason]!, live)
            : copy.failedNoWording(live),
        });
      }
    } finally {
      inFlight.current = false;
    }
  };

  return { phase, note, setNote, go };
}
