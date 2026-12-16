"use client";

/**
 * Looks S7: "Use my template" in the look gallery (S5's look-gallery.tsx renders this one line:
 * `<UseMyTemplate workspaceId={…} onPick={(l) => onPick(l.id)} />`; kept separate so the two streams never clash).
 *
 * Pick a PPTX or POTX file already in the workspace, or upload one (.pptx or .potx): the API reads its look
 * (POST /workspaces/:id/looks/from-template) and the new look shows here with its colours and, when the template's fonts
 * are not ours, "Fonts shown as …". "Use this style" picks it. Owners and editors only: a viewer's attempt says why.
 */

import { useCallback, useRef, useState } from "react";
import { apiFetch, apiUploadFile, type DocumentApiShape } from "@/lib/api";
import {
  apiLookFromTemplate,
  fontsShownLine,
  isTemplateName,
  type TemplateLookReply,
  type WorkspaceLookSummary,
} from "@/lib/api-workspace-looks";

type Step =
  | { k: "idle" }
  | { k: "choosing"; files: DocumentApiShape[] | null }
  | { k: "reading"; name: string }
  | { k: "read"; reply: TemplateLookReply }
  | { k: "failed"; line: string };

const FAILED: Record<string, string> = {
  insufficient_role: "Only owners and editors can add a template to this workspace.",
  not_a_template: "Pick a template file (.pptx or .potx).",
  template_too_large: "That file is too large to read as a template.",
  too_many_looks: "This workspace has as many templates as it can keep. Delete one first.",
  template_unreadable: "That file could not be read as a template (.pptx or .potx).",
  // Its colours or type could not be made readable on slides (staging walk 26 Nov: this fell to "Try again").
  look_checks_failed:
    "This template's colours or fonts can't be made readable on slides, so it can't become a style. Try another template, or pick a style below.",
};

function failedLine(err: unknown): string {
  const msg = err instanceof Error ? err.message : "";
  const code = Object.keys(FAILED).find((k) => msg.includes(k));
  return code ? FAILED[code]! : "The template could not be read. Try again.";
}

function Swatches({ look }: { look: Pick<WorkspaceLookSummary, "swatches"> }) {
  return (
    <span
      aria-hidden
      data-testid="template-look-swatches"
      className="flex h-3 w-full flex-none overflow-hidden rounded-sm border border-paper-parchment"
    >
      {look.swatches.map((c, i) => (
        <span key={i} className="flex-1" style={{ backgroundColor: c }} />
      ))}
    </span>
  );
}

const BUTTON =
  "rounded border border-paper-parchment px-2.5 py-1 text-[12.5px] text-ink-dark hover:border-accent-amber disabled:opacity-50";

export function UseMyTemplate({
  workspaceId,
  onPick,
  onRead,
}: {
  workspaceId: string;
  /** The new look, picked: the gallery picks it for the deck (or card, or workspace) and closes. */
  onPick: (look: WorkspaceLookSummary) => void;
  /**
   * The new look, read and saved to the workspace, before any pick: the gallery lists it under "Your templates" at once,
   * so "Not now" leaves it shown (staging walk 26 Nov, defect 6: it showed only after a reload).
   */
  onRead?: ((look: WorkspaceLookSummary) => void) | undefined;
}) {
  const [step, setStep] = useState<Step>({ k: "idle" });
  const input = useRef<HTMLInputElement>(null);

  const choose = useCallback(async () => {
    setStep({ k: "choosing", files: null });
    try {
      const docs = await apiFetch<DocumentApiShape[]>(`/workspaces/${workspaceId}/documents`);
      setStep({
        k: "choosing",
        files: docs.filter((d) => d.format === "pptx" || isTemplateName(d.title)),
      });
    } catch {
      setStep({ k: "choosing", files: [] });
    }
  }, [workspaceId]);

  const read = useCallback(
    async (doc: Pick<DocumentApiShape, "id" | "title">) => {
      setStep({ k: "reading", name: doc.title });
      try {
        const reply = await apiLookFromTemplate(workspaceId, doc.id);
        setStep({ k: "read", reply });
        onRead?.(reply.look);
      } catch (err) {
        setStep({ k: "failed", line: failedLine(err) });
      }
    },
    [workspaceId, onRead]
  );

  const upload = useCallback(
    async (file: File) => {
      if (!isTemplateName(file.name)) {
        setStep({ k: "failed", line: FAILED.not_a_template! });
        return;
      }
      setStep({ k: "reading", name: file.name });
      try {
        const doc = await apiUploadFile(workspaceId, file);
        await read(doc);
      } catch (err) {
        setStep({ k: "failed", line: failedLine(err) });
      }
    },
    [workspaceId, read]
  );

  return (
    <div
      data-testid="use-my-template"
      className="grid gap-2 rounded border border-dashed border-paper-parchment p-3"
    >
      <input
        ref={input}
        type="file"
        accept=".pptx,.potx"
        className="hidden"
        data-testid="use-my-template-file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void upload(f);
        }}
      />
      {step.k === "idle" || step.k === "failed" ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12.5px] text-ink-medium">
            Make decks in your own template&apos;s style (.pptx or .potx).
          </span>
          <button type="button" className={BUTTON} onClick={() => void choose()}>
            Use my template
          </button>
          {step.k === "failed" ? (
            <p role="alert" className="w-full text-[12.5px] text-ink-dark">
              {step.line}
            </p>
          ) : null}
        </div>
      ) : null}

      {step.k === "choosing" ? (
        <div className="grid gap-2">
          <span className="text-[12.5px] text-ink-medium">
            Pick a template from this workspace, or upload one.
          </span>
          {step.files === null ? (
            <span className="text-[12.5px] text-ink-light">Loading files…</span>
          ) : (
            <ul className="grid max-h-40 gap-1 overflow-y-auto">
              {step.files.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    className="w-full truncate rounded px-2 py-1 text-left text-[13px] text-ink-dark hover:bg-paper-cream"
                    onClick={() => void read(d)}
                  >
                    {d.title}
                  </button>
                </li>
              ))}
              {step.files.length === 0 ? (
                <li className="text-[12.5px] text-ink-light">No PPTX or POTX files here yet.</li>
              ) : null}
            </ul>
          )}
          <div className="flex gap-2">
            <button type="button" className={BUTTON} onClick={() => input.current?.click()}>
              Upload a template
            </button>
            <button type="button" className={BUTTON} onClick={() => setStep({ k: "idle" })}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {step.k === "reading" ? (
        <span role="status" className="text-[12.5px] text-ink-medium">
          Reading {step.name}…
        </span>
      ) : null}

      {step.k === "read" ? (
        <div className="grid gap-1.5" data-testid="use-my-template-read">
          <Swatches look={step.reply.look} />
          <span className="text-[13px] font-medium text-ink-dark">{step.reply.look.name}</span>
          {step.reply.updated ? (
            // 27 Nov rewalk: the same template read again replaces its look (no second one of the same name).
            <span data-testid="use-my-template-updated" className="text-[12px] text-ink-medium">
              Updated your style from this file. Decks already made in it keep the style they were
              made with.
            </span>
          ) : null}
          <span className="text-[12px] text-ink-light">
            {[
              fontsShownLine(step.reply.checks),
              step.reply.checks.logo ? "Logo on the cover and foot" : null,
              step.reply.checks.contrastFixes.length
                ? `${step.reply.checks.contrastFixes.length} colour${
                    step.reply.checks.contrastFixes.length === 1 ? "" : "s"
                  } adjusted to stay readable`
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <div className="flex gap-2">
            <button type="button" className={BUTTON} onClick={() => onPick(step.reply.look)}>
              Use this style
            </button>
            <button type="button" className={BUTTON} onClick={() => setStep({ k: "idle" })}>
              Not now
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
