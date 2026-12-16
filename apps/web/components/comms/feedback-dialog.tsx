"use client";

/**
 * cm-fb — the one feedback dialog, mounted once in the app shell and opened through `openFeedback` (lib/comms.ts):
 * "Send feedback" (the foot of the left panel in a workspace, the account menu elsewhere; the open workspace and its
 * current chat go with it) and "Something wrong?"
 * under an answer (that chat and answer go with it).
 *
 * One text box, an optional picture (pick a file, or paste one anywhere in the dialog; PNG, JPEG or WebP up to 5 MB),
 * Send. Then: "Thanks — we'll reply here and by email."
 */

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";
import {
  FEEDBACK_COPY as C,
  FEEDBACK_PICTURE_MAX_BYTES,
  FEEDBACK_PICTURE_TYPES,
  sendFeedback,
  useFeedbackStore,
} from "@/lib/comms";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

type Phase = "editing" | "sending" | "sent";

export function FeedbackDialog() {
  const open = useFeedbackStore((s) => s.open);
  const turn = useFeedbackStore((s) => s.turn);
  const close = useFeedbackStore((s) => s.close);
  const pathname = usePathname();

  const [text, setText] = useState("");
  const [picture, setPicture] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("editing");
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    useFeedbackStore.setState({ hosted: true });
    return () => useFeedbackStore.setState({ hosted: false });
  }, []);

  useEffect(() => {
    if (!open) return;
    setText("");
    setPicture(null);
    setPhase("editing");
    setError(null);
    requestAnimationFrame(() => textRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!picture) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(picture);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [picture]);

  function takePicture(file: File | null | undefined) {
    if (!file) return;
    if (!(FEEDBACK_PICTURE_TYPES as readonly string[]).includes(file.type))
      return setError(C.notAPicture);
    if (file.size > FEEDBACK_PICTURE_MAX_BYTES) return setError(C.pictureTooBig);
    setError(null);
    setPicture(file);
  }

  async function send() {
    if (!text.trim() || phase !== "editing") return;
    setPhase("sending");
    setError(null);
    // From the menu: the open workspace and its current chat. From an answer: that chat and answer.
    const workspaceId = useWorkspaceStore.getState().activeWorkspace?.id ?? null;
    const threadId = turn?.threadId ?? useSessionsStore.getState().currentRunIdIn(workspaceId);
    try {
      await sendFeedback({
        text: text.trim(),
        picture,
        workspaceId,
        threadId,
        messageId: turn?.messageId ?? null,
        pagePath: pathname ?? null,
      });
      setPhase("sent");
    } catch {
      setPhase("editing");
      setError(C.failed);
    }
  }

  const forAnswer = Boolean(turn?.messageId);
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent
        size="sm"
        className="max-w-[460px] top-1/2 max-h-[calc(100vh-4rem)] overflow-y-auto"
        data-testid="feedback-dialog"
        onPaste={(e) => {
          const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith("image/"));
          if (file && phase === "editing") {
            e.preventDefault();
            takePicture(file);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{forAnswer ? C.titleForAnswer : C.title}</DialogTitle>
          <DialogDescription>
            {phase === "sent" ? C.thanks : forAnswer ? C.descriptionForAnswer : C.description}
          </DialogDescription>
        </DialogHeader>

        {phase === "sent" ? (
          <DialogFooter>
            <Button type="button" variant="primary" size="md" onClick={close}>
              {C.close}
            </Button>
          </DialogFooter>
        ) : (
          <>
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-light">
                {C.label}
              </span>
              <textarea
                ref={textRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void send();
                  }
                }}
                rows={4}
                maxLength={4000}
                data-testid="feedback-text"
                className="mt-1 w-full resize-y rounded border border-paper-parchment bg-paper-cream px-3 py-2 text-sm text-ink-dark placeholder:text-ink-light focus:border-accent-amber focus:outline-none"
              />
            </label>

            {preview ? (
              <div className="flex items-start gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element -- a local blob preview */}
                <img
                  src={preview}
                  alt=""
                  data-testid="feedback-picture-preview"
                  className="max-h-32 max-w-[60%] rounded border border-paper-parchment object-contain"
                />
                <button
                  type="button"
                  onClick={() => setPicture(null)}
                  className="text-xs text-ink-light underline-offset-2 hover:text-ink-dark hover:underline"
                >
                  {C.removePicture}
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-ink-light">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="rounded border border-paper-parchment px-2 py-1 text-ink-dark hover:border-ink-light"
                >
                  {C.addPicture}
                </button>
                <span>{C.pasteHint}</span>
                <input
                  ref={fileRef}
                  type="file"
                  accept={FEEDBACK_PICTURE_TYPES.join(",")}
                  className="hidden"
                  data-testid="feedback-picture-input"
                  onChange={(e) => {
                    takePicture(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </div>
            )}

            {error ? (
              <p role="alert" className="text-xs text-red-600">
                {error}
              </p>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="ghost" size="md" onClick={close}>
                {C.cancel}
              </Button>
              <Button
                type="button"
                variant="primary"
                size="md"
                disabled={!text.trim() || phase === "sending"}
                onClick={() => void send()}
                data-testid="feedback-send"
              >
                {phase === "sending" ? C.sending : C.send}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
