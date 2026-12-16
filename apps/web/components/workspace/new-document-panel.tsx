"use client";

/**
 * WX-2 — what the document panel shows when no document is open: the workspace's landing. Three parts:
 *
 *   Ask Moe                    the same chips as Home (three, plus refresh), from the suggestion engine for this
 *                              workspace (lib/home/suggestions.ts), falling back to the fixed prompt sets. A chip
 *                              fills Moe's box and never sends: the open chat's box if there is one, otherwise a
 *                              fresh thread's.
 *   Start from scratch         blank simple.doc, DOCX, XLSX and PPTX. Same store calls as the sidebar's
 *                              "+" menu (workspace-documents-panel.tsx), so a new document opens here.
 *   Import from your computer  a drop area that also opens the file picker. The whole panel takes dropped files
 *                              (lib/use-file-drop-zone.ts); every upload goes through lib/workspace-upload.ts.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, Upload } from "lucide-react";
import { toast } from "@simplesurface/ui";
import { OfficeIcon } from "@/components/icons/office-icon";
import { HomeChips } from "@/components/home/home-chips";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { usePromptChips } from "@/lib/home/suggestions";
import type { PromptChip } from "@/lib/home/home-copy";
import { useFileDropZone } from "@/lib/use-file-drop-zone";
import {
  UPLOAD_COPY,
  WORKSPACE_UPLOAD_ACCEPT,
  isAcceptedUpload,
  uploadFilesToWorkspace,
} from "@/lib/workspace-upload";
import {
  createBlankPptxFile,
  createBlankXlsxFile,
  defaultDocumentName,
  uniqueDefaultName,
} from "@/lib/blank-file-generators";

export const PANEL_COPY = {
  askMoe: "Ask Moe",
  fromScratch: "Start from scratch",
  importTitle: "Import from your computer",
  dropOrChoose: "Drop files here or choose files",
  dropOverlay: (name: string | null) => (name ? `Drop to add to ${name}` : "Drop to add here"),
  createFailed: "Couldn't create the document. Try again.",
} as const;

/** A burst of workspace changes (a run's last events, a multi-file upload) asks the engine once. */
export const SUGGESTIONS_REFETCH_DEBOUNCE_MS = 1500;

type Kind = "simpledoc" | "docx" | "xlsx" | "pptx";

/**
 * Picking a chip: Moe's box gets the text, nothing is sent. With a chat open in this workspace it fills that
 * chat's box (staged prompt); otherwise it opens a fresh thread with it, as "Create a report" used to.
 */
export function fillMoeFromChip(fill: string, workspaceId: string | null) {
  const ws = useWorkspaceStore.getState();
  const chatOpen = Boolean(useSessionsStore.getState().currentRunIdIn(workspaceId));
  if (chatOpen) {
    ws.setMoePanelTab("chat");
    ws.openMoeWithPrompt({ prompt: fill, append: true });
  } else {
    ws.startFreshMoeThread(fill);
  }
}

/**
 * Changes in the workspace that make new suggestions worth asking for: an answer finished, a document was
 * made, uploaded or saved. Debounced, so a burst asks once.
 *
 * Review S-2 — null until both the chats and the documents of THIS workspace have loaded, so their arrival
 * after the panel mounts is the baseline (usePromptChips), not a change: one GET per open.
 */
function useWorkspaceChangeKey(workspaceId: string | null): string | null {
  const runsKey = useSessionsStore((s) => {
    const entry = workspaceId ? s.sessionsByWorkspace[workspaceId] : undefined;
    if (!entry || entry.loadedAt === null) return null;
    const ended = entry.runs.filter((r) => r.status !== "running");
    const last = ended.reduce(
      (max, r) => ((r.ended_at ?? "") > max ? (r.ended_at ?? "") : max),
      ""
    );
    return `${ended.length}:${last}`;
  });
  const docsKey = useDocumentStore((s) =>
    s.workspaceId !== workspaceId || s.fetchStatus !== "ok"
      ? null
      : s.docOrder
          .map((id) => {
            const d = s.docsById[id];
            return d ? `${id}@${d.version}@${d.lastSavedAt ? d.lastSavedAt.getTime() : 0}` : id;
          })
          .join(",")
  );
  const key = runsKey === null || docsKey === null ? null : `${runsKey}|${docsKey}`;
  const [settled, setSettled] = useState<string | null>(key);
  useEffect(() => {
    // Not known yet, or known for the first time (the baseline): at once. A change: debounced.
    if (key === null || settled === null) {
      setSettled(key);
      return;
    }
    const t = setTimeout(() => setSettled(key), SUGGESTIONS_REFETCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
    // `settled` is read only to tell the first value from a change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return settled;
}

export function NewDocumentPanel() {
  const [busy, setBusy] = useState<Kind | "upload" | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const creatingRef = useRef(false);
  const heldRef = useRef<File[]>([]);
  const uploadsRef = useRef(0);
  const activeWorkspace = useWorkspaceStore((s) => s.activeWorkspace);
  const storeWorkspaceId = useDocumentStore((s) => s.workspaceId);
  const workspaceId = activeWorkspace?.id ?? storeWorkspaceId ?? null;
  const workspaceName =
    activeWorkspace?.id === workspaceId ? (activeWorkspace?.name ?? null) : null;

  const changeKey = useWorkspaceChangeKey(workspaceId);
  const prompts = usePromptChips({
    where: "workspace",
    workspaceId,
    enabled: Boolean(workspaceId),
    refetchKey: changeKey,
  });

  const create = async (kind: Kind) => {
    if (busy) return;
    creatingRef.current = true;
    setBusy(kind);
    try {
      const store = useDocumentStore.getState();
      const names = Object.values(store.docsById).map((d) => d.title);
      const id =
        kind === "simpledoc"
          ? await store.createSimpleDoc(defaultDocumentName(names, "simpledoc"))
          : kind === "docx"
            ? await store.createDocument(defaultDocumentName(names, "docx"))
            : await store.uploadFile(
                kind === "pptx"
                  ? await createBlankPptxFile(
                      uniqueDefaultName(names, "Untitled Presentation", ".pptx")
                    )
                  : await createBlankXlsxFile(
                      uniqueDefaultName(names, "Untitled Spreadsheet", ".xlsx")
                    )
              );
      if (id) useWorkspaceStore.getState().setDocPanelOpen(true);
      else toast(PANEL_COPY.createFailed);
    } catch {
      // Review N-10 — plain words, never the server's code ("HTTP 500").
      toast(PANEL_COPY.createFailed);
    } finally {
      creatingRef.current = false;
      setBusy(null);
      // Files dropped while the document was being made go now.
      const held = heldRef.current.splice(0);
      if (held.length > 0) void upload(held);
    }
  };

  // Review S-5 — a drop while the panel is busy is never ignored. During an upload the files join the shared
  // upload queue (lib/workspace-upload.ts names them in a toast); during a create they wait here, named the
  // same way, and go once the new document is made.
  const upload = async (files: File[]) => {
    if (!files.length) return;
    if (creatingRef.current) {
      const accepted = files.filter(isAcceptedUpload);
      for (const f of files) if (!isAcceptedUpload(f)) toast(UPLOAD_COPY.wrongKind(f.name));
      if (accepted.length === 0) return;
      heldRef.current.push(...accepted);
      toast(UPLOAD_COPY.queued(accepted.map((f) => f.name)));
      return;
    }
    uploadsRef.current += 1;
    setBusy("upload");
    try {
      await uploadFilesToWorkspace(files, workspaceId);
    } finally {
      uploadsRef.current -= 1;
      if (uploadsRef.current === 0) setBusy(null);
    }
  };

  const drop = useFileDropZone({ onFiles: (files) => void upload(files) });

  const pick = (chip: PromptChip) => {
    prompts.notePicked();
    fillMoeFromChip(chip.fill, workspaceId);
  };

  return (
    // The whole panel takes files dropped from the computer; the drop area below is its visible, clickable part.
    <div
      data-testid="new-document-panel"
      className="relative flex h-full justify-center overflow-auto bg-paper-cream px-6 py-10"
      {...drop.handlers}
    >
      {drop.dragging ? (
        <div
          data-testid="new-document-drop-overlay"
          aria-hidden
          className="pointer-events-none absolute inset-3 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-accent-amber bg-paper-cream/90"
        >
          <span className="text-[14px] font-medium text-ink-dark">
            {PANEL_COPY.dropOverlay(workspaceName)}
          </span>
        </div>
      ) : null}
      <div className="flex w-full max-w-[560px] flex-col gap-8">
        <section className="flex flex-col gap-3" data-testid="new-document-ask-moe">
          <h2 className="text-[11px] font-medium uppercase tracking-[0.08em] text-ink-light">
            {PANEL_COPY.askMoe}
          </h2>
          <HomeChips
            className=""
            promptChips={prompts.chips.slice(0, 3)}
            loadingCount={prompts.ready ? 0 : 3}
            onPick={pick}
            onMore={prompts.refresh}
            refreshing={prompts.refreshing}
            notice={prompts.notice}
          />
        </section>

        <section className="@container flex flex-col gap-3">
          <h2 className="text-[11px] font-medium uppercase tracking-[0.08em] text-ink-light">
            {PANEL_COPY.fromScratch}
          </h2>
          {/* Four across when the panel is wide enough, two by two when it isn't (the panel is resizable). */}
          <div className="grid grid-cols-2 gap-2 @lg:grid-cols-4">
            <Tile
              testId="new-document-simpledoc"
              icon={<OfficeIcon kind="simpledoc" size={18} />}
              label="simpledoc"
              busy={busy === "simpledoc"}
              disabled={busy !== null}
              onClick={() => void create("simpledoc")}
            />
            <Tile
              testId="new-document-word"
              icon={<OfficeIcon kind="word" size={18} />}
              label="DOCX"
              busy={busy === "docx"}
              disabled={busy !== null}
              onClick={() => void create("docx")}
            />
            <Tile
              testId="new-document-excel"
              icon={<OfficeIcon kind="excel" size={18} />}
              label="XLSX"
              busy={busy === "xlsx"}
              disabled={busy !== null}
              onClick={() => void create("xlsx")}
            />
            <Tile
              testId="new-document-powerpoint"
              icon={<OfficeIcon kind="ppt" size={18} />}
              label="PPTX"
              busy={busy === "pptx"}
              disabled={busy !== null}
              onClick={() => void create("pptx")}
            />
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-[11px] font-medium uppercase tracking-[0.08em] text-ink-light">
            {PANEL_COPY.importTitle}
          </h2>
          <button
            type="button"
            data-testid="new-document-upload"
            onClick={() => uploadRef.current?.click()}
            disabled={busy !== null}
            className="flex flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-ink-light/60 bg-paper-white px-4 py-6 text-center transition-colors duration-fast hover:border-ink-medium disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {busy === "upload" ? (
              <Loader2 size={18} className="animate-spin text-ink-medium" aria-hidden />
            ) : (
              <Upload size={18} className="text-ink-medium" aria-hidden />
            )}
            <span className="text-[13px] text-ink-dark">{PANEL_COPY.dropOrChoose}</span>
            <span className="text-[11.5px] text-ink-medium">{UPLOAD_COPY.acceptedTypes}</span>
          </button>
          <input
            ref={uploadRef}
            type="file"
            accept={WORKSPACE_UPLOAD_ACCEPT}
            multiple
            className="hidden"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void upload(files);
            }}
          />
        </section>
      </div>
    </div>
  );
}

function Tile(props: {
  testId: string;
  icon: ReactNode;
  label: string;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={props.testId}
      onClick={props.onClick}
      disabled={props.disabled}
      className="flex h-11 items-center gap-2.5 rounded-md border border-paper-parchment bg-paper-white px-3 text-[13px] text-ink-dark transition-colors duration-fast hover:border-ink-light disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      {props.busy ? <Loader2 size={16} className="animate-spin text-ink-medium" /> : props.icon}
      <span>{props.label}</span>
    </button>
  );
}
