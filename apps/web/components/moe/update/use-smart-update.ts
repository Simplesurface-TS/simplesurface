"use client";

/**
 * useSmartUpdate — what the chat does for the two opens, bare `/update` and `/docx` (and the "Update document" button
 * under an answer). `/update` with words is an ask and goes to Moe as a turn (chat-slash.ts).
 *
 * Both start the same way: find the target simple.doc (`resolveTarget`: the open one, else an @-mentioned one) and,
 * when there is none, put a choice card in the thread and wait for the analyst to pick. Then:
 *
 *   /update  → "Add everything from this chat to the simpledoc": the same filing as after each answer (use-filing.ts).
 *   /docx    → a "working" card while the DOCX file is made, replaced by the file card.
 *
 * Everything lands in the chat as messages (`ChatMessage.updateCard`), so it scrolls and reads like the rest of the
 * thread. The proposal itself lives on the server; the card only holds its id, which is why it survives a reload.
 */

import { useCallback, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import { toast } from "@simplesurface/ui";
import type { ChatMessage } from "@/components/workspace/moe-prompt";
import { apiExportDocx } from "@/lib/api-smart-update";
import type { TargetDoc } from "./targets";
import type { UpdateCard, UpdateCardCommand } from "./types";
import { billingRefusalLine } from "@/lib/org-billing-copy";

export interface SmartUpdateDeps {
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  /** The Moe run this chat is, or null before the first message. */
  getThreadId: () => string | null;
  /** The simple.doc the command acts on, or null when the chat has to ask. */
  getTarget: () => TargetDoc | null;
  /**
   * /update (and the "Add everything from this chat" menu entry): file every answer not yet in the report, the way
   * filing does after each answer. `documentId` is the simple.doc the analyst pointed at, or null.
   */
  onAddEverything: (threadId: string, documentId: string | null) => void;
}

const NO_THREAD = "Ask Moe something first, then update the simpledoc with what it finds.";

function reason(err: unknown): string {
  // A refused paid request reads as one plain line, never its code (launch A-N5, review S5).
  const billing = billingRefusalLine(err);
  if (billing) return ` ${billing}`;
  return err instanceof Error && err.message ? ` ${err.message}` : "";
}

export function useSmartUpdate(deps: SmartUpdateDeps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const counter = useRef(0);

  const nextKey = () => {
    counter.current += 1;
    return `su-${Date.now().toString(36)}-${counter.current}`;
  };

  const addAssistant = useCallback((card: UpdateCard, extra?: Partial<ChatMessage>) => {
    depsRef.current.setMessages((prev) => [
      ...prev,
      { role: "assistant", content: "", updateCard: card, ...extra },
    ]);
  }, []);

  /** Replaces the card with this key (and, optionally, other fields of its message). */
  const replaceCard = useCallback((key: string, card: UpdateCard, extra?: Partial<ChatMessage>) => {
    depsRef.current.setMessages((prev) =>
      prev.map((m) => (m.updateCard?.key === key ? { ...m, updateCard: card, ...extra } : m))
    );
  }, []);

  const runWord = useCallback(
    async (doc: TargetDoc) => {
      const key = nextKey();
      addAssistant({
        kind: "working",
        key,
        label: `Making a DOCX file from '${doc.title}'…`,
      });
      try {
        const res = await apiExportDocx(doc.id);
        replaceCard(
          key,
          { kind: "word_done", key },
          {
            content: `Made a DOCX file from '${doc.title}'.`,
            document: { documentId: res.documentId, title: res.fileName, format: "docx" },
          }
        );
      } catch (err) {
        replaceCard(key, {
          kind: "note",
          key,
          text: `Couldn't make the DOCX file.${reason(err)}`,
        });
      }
    },
    [addAssistant, replaceCard]
  );

  /**
   * Starts a command. `userText` is what the analyst typed ("/update"); it goes in the thread as their message.
   * Returns false when nothing was started.
   */
  const start = useCallback(
    (command: UpdateCardCommand, userText: string): boolean => {
      const { setMessages, getThreadId, getTarget } = depsRef.current;
      const threadId = getThreadId();
      if (!threadId) {
        toast(NO_THREAD);
        return false;
      }
      setMessages((prev) => [...prev, { role: "user", content: userText }]);
      const target = getTarget();
      if (command === "update") {
        // Filing replaced the preview card: /update adds everything from this chat, to the open report, the
        // thread's own, or (with none) asks what the report is for.
        depsRef.current.onAddEverything(threadId, target?.id ?? null);
        return true;
      }
      if (!target) {
        addAssistant({
          kind: "choose",
          key: nextKey(),
          command,
          decided: false,
        });
        return true;
      }
      void runWord(target);
      return true;
    },
    [addAssistant, runWord]
  );

  /** The analyst picked a document on a choice card (`doc` null = "New simpledoc"). */
  const choose = useCallback(
    (card: Extract<UpdateCard, { kind: "choose" }>, doc: TargetDoc | null) => {
      const threadId = depsRef.current.getThreadId();
      if (!threadId) return;
      replaceCard(card.key, {
        ...card,
        decided: true,
        chosenTitle: doc?.title ?? "New simpledoc",
      });
      // /update never asks (it adds everything to the open or the chat's report); a choice is /docx's.
      if (doc) void runWord(doc);
    },
    [replaceCard, runWord]
  );

  return useMemo(() => ({ start, choose }), [start, choose]);
}
