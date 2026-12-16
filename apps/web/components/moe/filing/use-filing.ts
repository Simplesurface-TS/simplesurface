"use client";

/**
 * useFiling: what the chat does for filing (smart update, add-first; contract Behaviours 1, 2, 4, 5, 6, 7, 9, 10).
 *
 * Only when asked (13 Oct): an answer goes into the report when the analyst presses "Add to simpledoc" under it, runs
 * /update, or asks Moe (its put_in_report tool, shown here by `onMoeFiled`). A finished answer files nothing; it only
 * gets the chips Moe wrote with it ("Reply with" or "Next steps", read from the thread state). The asked
 * filing shows "Adding to the simpledoc…", then one quiet filed line with Show and Undo. With no report yet the
 * server makes one for it then and there, and the chat opens it (14 Oct: nothing asks what the report is for
 * first). Filings queue per thread, one at a time, and a question the analyst asks next never
 * waits for one. Everything lands in the chat as `ChatMessage.filing`, so it scrolls and reads like the rest of the
 * thread; the filing itself is stored on the server, which is why it survives a reload.
 */

import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import type { ChatMessage } from "@/components/workspace/moe-prompt";
import {
  apiAnswerFiling,
  apiFileThread,
  apiGetThreadReportState,
  apiUndoFiling,
  type Filing,
  type ThreadReportState,
} from "@/lib/api-filing";
import { filingSchema, type NudgeRecord } from "@simplesurface/shared";
import { broadcastCreditsRefresh } from "@/lib/credits-events";
import { apiUndoSheetChange } from "@/lib/api-simplesheets";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { noteEndedCharge } from "@/lib/file-jobs-store";
import { FILING_UNDONE_EVENT, openReport, showFiling } from "./show-filing";
import { mergeIntoTurn, turnFilings, undoTurn, withFilings } from "./turn";
import { wakeSimpleDoc } from "@/components/workspace/simpledoc/use-hidden-tab-collab-pause";
import { filingHasContent, forceIdFor, type FilingState } from "./types";

export interface FilingDeps {
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  getMessages: () => ChatMessage[];
  /** The Moe run this chat is, or null before the first message. */
  getThreadId: () => string | null;
  /** The simple.doc open beside the chat, or null. */
  getOpenDocumentId: () => string | null;
  /** Puts text in the message box with focus, with the file @-mentioned when one is named. Never sends. */
  fillComposer: (text: string, mentionDocumentId?: string | null) => void;
  /** Sends text as the analyst's next message, queued while a run streams (the chat's one send action). */
  sendReply: (text: string) => void;
}

export const NOTHING_NEW = "Nothing new to add to the simpledoc.";
const COULD_NOT_ADD = "Couldn't add this to the simpledoc.";

/** A filing's charge, once it has ended: the footer's "this chat" adds it (the filing's price, replaced if re-priced). */
export function noteFilingCharge(
  threadId: string | null,
  filing: { id: string; priceUsd?: number; charged?: boolean } | null | undefined
) {
  if (filing && filing.charged !== false)
    noteEndedCharge(`filing:${filing.id}`, threadId, filing.priceUsd ?? 0);
}

function reason(err: unknown, fallback: string): string {
  const m = err instanceof Error ? err.message.trim() : "";
  return m || fallback;
}

type FiledState = Extract<FilingState, { kind: "filed" }>;

/** A filing the analyst asked for: "Add to simpledoc" under one answer (`forceMessageId`), or /update (none). */
type Job = {
  forceMessageId?: string;
  /** A document the analyst pointed at (@-mention) rather than the one open. */
  documentId?: string | null;
  /** The filed line this answer already had: kept, with a note, when there is nothing new to add. */
  prior?: FiledState;
};

/** The chips Moe wrote with its answers, as the thread state keeps them. */
type SavedChips = Pick<ThreadReportState, "answerReplies" | "answerNext">;

/**
 * Puts the chips Moe wrote with an answer under the message they name: "Reply with" (`answerReplies`) or "Next, you
 * could ask" (`answerNext`), never both, and only on a message that has no chips yet. The live answer and a reload
 * both come through here. Nothing for a message the state names no chips for.
 */
export function withSavedChips(prev: ChatMessage[], state: SavedChips): ChatMessage[] {
  const replies = state.answerReplies?.replies.length ? state.answerReplies : null;
  const next = state.answerNext?.next.length || state.answerNext?.make ? state.answerNext : null;
  if (!replies && !next) return prev;
  return mapKept(prev, (m) => {
    if (m.role !== "assistant" || !m.messageId || m.answerReplies || m.answerNext) return m;
    if (replies && m.messageId === replies.messageId) return { ...m, answerReplies: replies };
    if (next && m.messageId === next.messageId) {
      const { messageId } = next;
      return {
        ...m,
        answerNext: {
          key: `nx-${messageId}`,
          messageId,
          next: next.next,
          ...(next.make ? { make: next.make } : {}),
        },
      };
    }
    return m;
  });
}

/**
 * A re-read of the thread on screen (coming back to the tab, opening it again) rebuilds every message from the
 * server's rows, which do not carry what the thread state adds after: the chips under an answer and a nudge already
 * answered. Those come back from what is on screen, by message id, so the re-read paints the same thread at the same
 * height instead of dropping them and adding them again a read later (the chat jumped twice on each return).
 */
export function keepShownExtras(shown: ChatMessage[], read: ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const m of shown) if (m.role === "assistant" && m.messageId) byId.set(m.messageId, m);
  if (byId.size === 0) return read;
  return mapKept(read, (m) => {
    const was = m.role === "assistant" && m.messageId ? byId.get(m.messageId) : undefined;
    if (!was) return m;
    let out = m;
    if (!m.answerReplies && !m.answerNext && (was.answerReplies || was.answerNext)) {
      out = {
        ...out,
        ...(was.answerReplies ? { answerReplies: was.answerReplies } : {}),
        ...(was.answerNext ? { answerNext: was.answerNext } : {}),
      };
    }
    const st = m.filing;
    const prior = was.filing;
    if (
      st?.kind === "filed" &&
      !st.nudgeChoice &&
      prior?.kind === "filed" &&
      prior.nudgeChoice &&
      prior.filing.id === st.filing.id
    ) {
      out = { ...out, filing: { ...st, nudgeChoice: prior.nudgeChoice } };
    }
    return out;
  });
}

/** `list.map(fn)`, but the same array back when `fn` changed nothing: no new messages, no re-render, no scroll. */
function mapKept(list: ChatMessage[], fn: (m: ChatMessage) => ChatMessage): ChatMessage[] {
  let changed = false;
  const out = list.map((m) => {
    const n = fn(m);
    if (n !== m) changed = true;
    return n;
  });
  return changed ? out : list;
}

/** Takes `filing` off a message without the unused-variable noise. */
function withoutFiling(m: ChatMessage): ChatMessage {
  const rest = { ...m };
  delete rest.filing;
  return rest;
}

export function useFiling(deps: FilingDeps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const counter = useRef(0);
  const chains = useRef(new Map<string, Promise<unknown>>());
  const handled = useRef(new WeakSet<object>());

  // The report took a filing back on its own (Remove on its last block, in the editor): the filed line says so now.
  useEffect(() => {
    const onUndone = (e: Event) => {
      const taken = (e as CustomEvent<{ filing?: Filing }>).detail?.filing;
      if (!taken) return;
      depsRef.current.setMessages((prev) =>
        prev.map((m) => {
          const st = m.filing;
          if (st?.kind !== "filed") return m;
          const all = turnFilings(st);
          if (!all.some((f) => f.id === taken.id)) return m;
          return {
            ...m,
            filing: {
              ...st,
              ...withFilings(
                st,
                all.map((f) => (f.id === taken.id ? taken : f))
              ),
            },
          };
        })
      );
    };
    window.addEventListener(FILING_UNDONE_EVENT, onUndone);
    return () => window.removeEventListener(FILING_UNDONE_EVENT, onUndone);
  }, []);

  const nextKey = () => {
    counter.current += 1;
    return `fl-${Date.now().toString(36)}-${counter.current}`;
  };

  /** Replaces the filing state of the message that holds `key` (null takes it away). */
  const setFilingState = useCallback((key: string, state: FilingState | null) => {
    // Moe wrote into the report: its open editor, if its socket is paused, reconnects and shows it now.
    if (state?.kind === "filed" && state.filing.documentId) wakeSimpleDoc(state.filing.documentId);
    depsRef.current.setMessages((prev) =>
      prev.map((m) => {
        if (m.filing?.key !== key) return m;
        return state ? { ...m, filing: state } : withoutFiling(m);
      })
    );
  }, []);

  const patchFiled = useCallback((key: string, patch: Partial<FiledState>) => {
    if (patch.filing?.documentId) wakeSimpleDoc(patch.filing.documentId);
    depsRef.current.setMessages((prev) =>
      prev.map((m) =>
        m.filing?.key === key && m.filing.kind === "filed"
          ? { ...m, filing: { ...m.filing, ...patch } }
          : m
      )
    );
  }, []);

  /**
   * The chips Moe wrote with a finished answer: the API saved them on the thread state before the run completed, so
   * one read of it puts them under the answer (`withSavedChips`, as after a reload). Only for the newest answer, only
   * when it shows none yet. Nothing shown when the state has none for this answer, or the read fails.
   */
  const offerNext = useCallback(async (threadId: string, messageId: string | undefined) => {
    if (!messageId) return;
    const msgs = depsRef.current.getMessages();
    const at = msgs.findIndex((m) => m.messageId === messageId);
    if (at < 0 || msgs[at]!.answerNext || msgs[at]!.answerReplies) return;
    const newest = msgs
      .slice(at + 1)
      .every((m) => m.role !== "assistant" || !(m.content.trim() || m.segments?.length));
    if (!newest) return;
    try {
      const state = await apiGetThreadReportState(threadId);
      const own: SavedChips = {
        answerReplies: state.answerReplies?.messageId === messageId ? state.answerReplies : null,
        answerNext: state.answerNext?.messageId === messageId ? state.answerNext : null,
      };
      depsRef.current.setMessages((prev) => withSavedChips(prev, own));
    } catch {
      // Chips are a convenience: none is nothing shown.
    }
  }, []);

  const runFiling = useCallback(
    async (threadId: string, key: string, job: Job) => {
      const openDoc = job.documentId ?? depsRef.current.getOpenDocumentId();
      setFilingState(key, { kind: "filing", key });
      const force = job.forceMessageId ? { forceMessageId: job.forceMessageId } : {};
      try {
        const filing = await apiFileThread({
          threadId,
          openDocumentId: openDoc,
          ...(job.forceMessageId ? force : { everything: true as const }),
        });
        // Charged as it ends, whatever it added: "this chat" counts it now (the saved total was read before).
        noteFilingCharge(threadId, filing);
        const shown = filing && filingHasContent(filing) ? filing : null;
        // No report yet: the server made one for this answer; it opens beside the chat.
        if (filing?.createdReport && filing.documentId) openReport(filing.documentId, "created");
        if (shown) {
          setFilingState(key, { kind: "filed", key, filing: shown, ...force });
        } else if (job.prior) {
          setFilingState(key, { ...job.prior, key, notice: NOTHING_NEW });
        } else {
          setFilingState(key, { kind: "note", key, text: NOTHING_NEW });
        }
      } catch (err) {
        const why = reason(err, COULD_NOT_ADD);
        if (job.prior) setFilingState(key, { ...job.prior, key, notice: why });
        else setFilingState(key, { kind: "failed", key, reason: why, ...force });
      } finally {
        // Money M2: a filing is charged as it ends (whatever it added); the balance is read again.
        broadcastCreditsRefresh();
      }
    },
    [setFilingState]
  );

  /** One at a time per thread; the caller never waits. */
  const enqueue = useCallback(
    (threadId: string, key: string, job: Job) => {
      const run = () => runFiling(threadId, key, job);
      const next = (chains.current.get(threadId) ?? Promise.resolve()).then(run, run);
      chains.current.set(
        threadId,
        next.catch(() => undefined)
      );
    },
    [runFiling]
  );

  /**
   * A finished answer is the last message: it gets the chips Moe wrote with it (offerNext), ready replies when Moe
   * asked the analyst something, else next questions. Nothing is filed: an answer goes into the report only when the
   * analyst asks.
   * Called once per finished answer.
   */
  const onAnswerFinished = useCallback(() => {
    const { getMessages, getThreadId } = depsRef.current;
    const threadId = getThreadId();
    const msgs = getMessages();
    const last = msgs[msgs.length - 1];
    if (!threadId || !last || last.role !== "assistant") return;
    if (handled.current.has(last)) return;
    handled.current.add(last);
    if (
      last.isError ||
      last.filing ||
      last.updateCard ||
      last.isUpdateOutcome ||
      !(last.content.trim() || last.segments?.length)
    ) {
      return;
    }
    void offerNext(threadId, last.messageId);
  }, [offerNext]);

  /** "Add to simpledoc" under the answer at `index`: file that answer, even off the plan. */
  const addToReport = useCallback(
    (index: number) => {
      const { getMessages, getThreadId, setMessages } = depsRef.current;
      const threadId = getThreadId();
      const msgs = getMessages();
      const msg = msgs[index];
      if (!threadId || !msg || msg.role !== "assistant") return;
      if (msg.filing?.kind === "filing" || msg.filing?.kind === "pending") return;
      const isNewest = msgs.slice(index + 1).every((m) => m.role !== "assistant");
      const forceMessageId = forceIdFor({
        ...(msg.messageId ? { messageId: msg.messageId } : {}),
        ...(msg.sequenceNum !== undefined ? { sequenceNum: msg.sequenceNum } : {}),
        isNewest,
      });
      const key = nextKey();
      const prior =
        msg.filing?.kind === "filed" && filingHasContent(msg.filing.filing)
          ? msg.filing
          : undefined;
      setMessages((prev) =>
        prev.map((m, i) => (i === index ? { ...m, filing: { kind: "pending", key } } : m))
      );
      enqueue(threadId, key, {
        ...(forceMessageId ? { forceMessageId } : {}),
        ...(prior ? { prior } : {}),
      });
    },
    [enqueue]
  );

  /**
   * Moe put an answer into the report when the analyst asked in the chat (its put_in_report tool, live): the filed line
   * goes under that answer, as if its button had been pressed. `current` is this turn's answer, which then is not
   * filed again after it finishes.
   */
  const onMoeFiled = useCallback((output: unknown) => {
    const out = (output ?? {}) as { filing?: unknown; messageId?: unknown; current?: unknown };
    const parsed = filingSchema.safeParse(out.filing);
    if (!parsed.success) return;
    const filing = parsed.data;
    const messageId = typeof out.messageId === "string" ? out.messageId : undefined;
    depsRef.current.setMessages((prev) => {
      let at = -1;
      if (out.current === true) {
        for (let i = prev.length - 1; i >= 0 && at < 0; i -= 1)
          if (prev[i]!.role === "assistant") at = i;
      } else if (messageId) {
        at = prev.findIndex((m) => m.messageId === messageId);
      }
      if (at < 0) return prev;
      const state: FilingState = {
        kind: "filed",
        key: `f-${filing.id}`,
        filing,
        ...(messageId ? { forceMessageId: messageId } : {}),
      };
      // A turn that files again adds to its one line (point 65); it never replaces what the first filing put in.
      return prev.map((m, i) =>
        i === at ? { ...m, filing: mergeIntoTurn(m.filing, state, { dropUndone: true }) } : m
      );
    });
    if (filing.documentId) wakeSimpleDoc(filing.documentId);
    if (filing.createdReport && filing.documentId) openReport(filing.documentId, "created");
  }, []);

  /** /update: "Add everything from this chat to the report". Files every answer not yet in it. */
  const addEverything = useCallback(
    (threadId: string, documentId: string | null) => {
      const key = nextKey();
      depsRef.current.setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "", filing: { kind: "pending", key } },
      ]);
      enqueue(threadId, key, { documentId });
    },
    [enqueue]
  );

  /**
   * After a saved thread is reopened: a nudge answered before (the thread's `nudges` records, by kind and subject)
   * shows as answered, and the chips Moe wrote with an answer are back under it.
   */
  const onHydrated = useCallback(async (threadId: string) => {
    try {
      const state: ThreadReportState & { nudges?: NudgeRecord[] } =
        await apiGetThreadReportState(threadId);
      const answered = (state.nudges ?? []).filter((n) => n.outcome !== "shown");
      if (answered.length > 0) {
        depsRef.current.setMessages((prev) =>
          mapKept(prev, (m) => {
            if (m.filing?.kind !== "filed" || m.filing.nudgeChoice) return m;
            const nudge = m.filing.filing.nudge;
            const rec = nudge
              ? answered.find((n) => n.kind === nudge.kind && n.subject === nudge.subject)
              : undefined;
            if (!rec || rec.outcome === "shown") return m;
            return { ...m, filing: { ...m.filing, nudgeChoice: rec.outcome } };
          })
        );
      }
      // The chips Moe wrote with its answer ("Reply with" or "Next steps"): back under that message.
      depsRef.current.setMessages((prev) => withSavedChips(prev, state));
    } catch {
      // Nothing to show is nothing shown.
    }
  }, []);

  const withFiled = useCallback(
    async (key: string, call: (filing: Filing) => Promise<void>) => {
      const m = depsRef.current.getMessages().find((x) => x.filing?.key === key);
      if (!m || m.filing?.kind !== "filed" || m.filing.busy) return;
      patchFiled(key, { busy: true, notice: undefined });
      try {
        await call(m.filing.filing);
      } catch (err) {
        patchFiled(key, { busy: false, notice: reason(err, "That didn't go through. Try again.") });
      } finally {
        // An answer that adds is charged as it ends (money M2): the balance is read again.
        broadcastCreditsRefresh();
      }
    },
    [patchFiled]
  );

  const answerQuestion = useCallback(
    (key: string, choice: "incoming" | "existing" | "both") =>
      withFiled(key, async (filing) => {
        const updated = await apiAnswerFiling(filing.id, { kind: "question", choice });
        noteFilingCharge(depsRef.current.getThreadId(), updated);
        patchFiled(key, { filing: updated, busy: false });
      }),
    [withFiled, patchFiled]
  );

  const answerOffPlan = useCallback(
    (key: string, choice: "add" | "chat" | "back") =>
      withFiled(key, async (filing) => {
        // "Back to the simpledoc" puts the question in the message box straight away; it never sends it.
        if (choice === "back" && filing.offPlan?.nextPart) {
          depsRef.current.fillComposer(filing.offPlan.nextPart.question);
        }
        const updated = await apiAnswerFiling(filing.id, { kind: "offPlan", choice });
        noteFilingCharge(depsRef.current.getThreadId(), updated);
        patchFiled(key, { filing: updated, busy: false });
      }),
    [withFiled, patchFiled]
  );

  /** "Add it as a part" on a "Not added" line: the answer goes in as a new part. */
  const addAsPart = useCallback(
    (key: string) =>
      withFiled(key, async (filing) => {
        const updated = await apiAnswerFiling(filing.id, { kind: "notAdded", choice: "add" });
        noteFilingCharge(depsRef.current.getThreadId(), updated);
        patchFiled(key, { filing: updated, busy: false });
      }),
    [withFiled, patchFiled]
  );

  /** Undo takes back every filing of the turn, newest first (point 65); what could not be taken back says why. */
  const undo = useCallback(
    (key: string) =>
      withFiled(key, async () => {
        const state = depsRef.current.getMessages().find((x) => x.filing?.key === key)?.filing;
        if (state?.kind !== "filed") return;
        const { filings, reason: why } = await undoTurn(
          state,
          (f) => apiUndoFiling(f.id),
          (err) => reason(err, "That didn't go through. Try again.")
        );
        patchFiled(key, { ...withFilings(state, filings), busy: false, notice: why });
      }),
    [withFiled, patchFiled]
  );

  /** "Try again" on a failed or not-filed line. */
  const retry = useCallback(
    (key: string) => {
      const { getMessages, getThreadId, setMessages } = depsRef.current;
      const threadId = getThreadId();
      const m = getMessages().find((x) => x.filing?.key === key);
      if (!threadId || !m?.filing) return;
      const force =
        m.filing.kind === "failed" || m.filing.kind === "filed"
          ? m.filing.forceMessageId
          : undefined;
      const rerun = nextKey();
      setMessages((prev) =>
        prev.map((x) =>
          x.filing?.key === key ? { ...x, filing: { kind: "pending", key: rerun } } : x
        )
      );
      enqueue(threadId, rerun, force ? { forceMessageId: force } : {});
    },
    [enqueue]
  );

  /** The link of a nudge: the question (and the file) into the box, or the report shown. */
  const nudgeLink = useCallback(
    (key: string) => {
      const m = depsRef.current.getMessages().find((x) => x.filing?.key === key);
      if (m?.filing?.kind !== "filed") return;
      const { filing, nudgeChoice } = m.filing;
      const nudge = filing.nudge;
      if (!nudge) return;
      if (!nudgeChoice) {
        patchFiled(key, { nudgeChoice: "accepted" });
        void apiAnswerFiling(filing.id, { kind: "nudge", choice: "accepted" }).catch(
          () => undefined
        );
      }
      if (nudge.kind === "unseen") {
        if (filing.documentId) openReport(filing.documentId);
        return;
      }
      depsRef.current.fillComposer(
        nudge.composer?.text ?? "",
        nudge.composer?.mentionDocumentId ?? null
      );
    },
    [patchFiled]
  );

  /**
   * Undo of one of Moe's changes to a simplesheet, through the API's undo: the change's line says it is undone, and the
   * simplesheet, if open, opens again on the copy that is back. A refusal comes back for the line to say.
   */
  const undoSheet = useCallback(async (f: Filing) => {
    const r = await apiUndoSheetChange(f.id);
    if (!r.ok) return r;
    depsRef.current.setMessages((prev) =>
      mapKept(prev, (m) => {
        const st = m.filing;
        if (st?.kind !== "filed") return m;
        const all = turnFilings(st);
        if (!all.some((x) => x.id === f.id)) return m;
        const now = all.map((x) => (x.id === f.id ? r.filing : x));
        return { ...m, filing: { ...st, ...withFilings(st, now) } };
      })
    );
    if (f.documentId) useWorkspaceStore.getState().bumpDocReloadKey(f.documentId);
    return { ok: true as const };
  }, []);

  /** Open on a simplesheet change's line: the file as a tab. */
  const openFile = useCallback((documentId: string) => openReport(documentId), []);

  const show = useCallback((filing: Filing, sid: string | null) => {
    if (filing.documentId) showFiling(filing.documentId, filing.id, sid);
  }, []);

  const pickNext = useCallback((question: string) => depsRef.current.sendReply(question), []);

  return useMemo(
    () => ({
      onAnswerFinished,
      onHydrated,
      addToReport,
      onMoeFiled,
      addEverything,
      answerQuestion,
      answerOffPlan,
      addAsPart,
      undo,
      retry,
      show,
      pickNext,
      nudgeLink,
      undoSheet,
      openFile,
    }),
    [
      undoSheet,
      openFile,
      onAnswerFinished,
      onHydrated,
      addToReport,
      onMoeFiled,
      addEverything,
      answerQuestion,
      answerOffPlan,
      addAsPart,
      undo,
      retry,
      show,
      pickNext,
      nudgeLink,
    ]
  );
}
