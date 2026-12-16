"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { IndexeddbPersistence } from "y-indexeddb";
import { useUser } from "@clerk/nextjs";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { Collaboration } from "@tiptap/extension-collaboration";
import { CollaborationCaret } from "@tiptap/extension-collaboration-caret";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { GripVertical, Loader2 } from "lucide-react";
import { common, createLowlight } from "lowlight";
import { toast } from "@simplesurface/ui";
import { FRAGMENT_KEY } from "@simplesurface/simpledoc";
import {
  addUploadPlaceholder,
  editorExtensions,
  findUploadPlaceholder,
  removeUploadPlaceholder,
} from "@simplesurface/simpledoc/client";
import { API_URL, getActiveClerkToken } from "@/lib/api";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { handleSourceLinkClick } from "./source-links";
import { isTerminalAuthFailure } from "./collab-auth";
import { suspectRemoved } from "@/lib/collab/membership";
import { useHiddenTabCollabPause } from "./use-hidden-tab-collab-pause";
import { useCollabSaveState } from "./use-collab-save-state";
import { SimpleDocToolbar } from "./simpledoc-toolbar";
import { SimpleDocStatusBar, type Collaborator } from "./simpledoc-status-bar";
import { SimpleDocBubbleMenu } from "./simpledoc-bubble-menu";
import { useSimpleDocSlashCommand } from "./simpledoc-slash-menu";
import { useImageUpload } from "./use-image-upload";
import { SimpleDocTitle } from "./simpledoc-title";
import { useDocumentStore } from "@/lib/document-store";
import { useLeaseStore } from "@/lib/collab/leases";
import { withAuthedImages } from "./authed-image";
import { withChartView } from "./chart-node-view";
import { FilingEdits, scrollToFiling } from "./filing-marks";
import { FilingTools } from "./filing-tools";
import { registerFilingScroller } from "@/components/moe/filing/show-filing";
import { partsOf, registerPartsReader } from "./open-parts";
import { trackSelectionForMoe } from "./ask-moe";
import { isServerReopen, rightsOfScope, type CollabRights } from "./collab-rights";
import "./filing-marks.css";

export interface SimpleDocEditorProps {
  documentId: string;
  workspaceId: string;
  /** Backgrounded tab — stay mounted + synced, but parked off-screen. */
  isHidden: boolean;
}

const lowlight = createLowlight(common);
const WS_ORIGIN = API_URL.replace(/^http/i, "ws");

/** Deterministic caret colour from the user id (matches the server). */
function colorForUser(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return `hsl(${Math.abs(hash) % 360} 68% 45%)`;
}

interface SimpleDocConnection {
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
}

interface OwnedConnection extends SimpleDocConnection {
  idb: IndexeddbPersistence;
}

/**
 * Owns the collaboration connection: one Y.Doc, one socket and one offline cache per mounted editor.
 *
 * They are made in an effect, never during render. React may render a component several times before it commits
 * one (this editor is lazy-loaded, so it always does), and a provider built during render connects at once and is
 * never torn down if that render is thrown away. Each stray socket counted against the server's per-user cap, so a
 * few open documents were enough for every new one to be refused: "Offline", and a report that opened empty
 * (2026-09-18). An effect runs only for the committed render and its cleanup always runs, so the count stays true.
 */
export function SimpleDocEditor(props: SimpleDocEditorProps) {
  const { documentId } = props;
  const [connection, setConnection] = useState<OwnedConnection | null>(null);
  /** Bumped to open the document afresh from the server, after the changes it refused were discarded. */
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const ydoc = new Y.Doc();
    let closed = false;
    const provider: HocuspocusProvider = new HocuspocusProvider({
      url: `${WS_ORIGIN}/collab/simpledoc/${documentId}`,
      name: documentId,
      document: ydoc,
      token: async () => (await getActiveClerkToken()) ?? "",
      // K7 — the server lets go of this document while the socket stays up whenever its rights change (someone
      // checked it out or in, a role changed, the minute's re-check): open it again, so the server decides afresh and
      // the editor turns read-only or writable. A socket that closed reconnects by itself (as K5's live canvas does).
      onClose: () => {
        setTimeout(() => {
          if (closed || provider.isAuthenticated) return;
          if (provider.configuration.websocketProvider.webSocket?.readyState !== 1) return;
          provider.detach();
          provider.attach();
        }, 0);
      },
    });
    // Offline cache — edits survive a refresh / disconnect and replay on reconnect.
    const idb = new IndexeddbPersistence(`simpledoc:${documentId}`, ydoc);
    setConnection({ ydoc, provider, idb });
    return () => {
      closed = true;
      setConnection(null);
      void idb.destroy();
      provider.destroy();
      ydoc.destroy();
    };
  }, [documentId, generation]);

  /**
   * Live, 17 Nov — throw away the changes the server refused. They live in this Y.Doc and in the offline cache, and
   * a Y.Doc cannot forget an edit, so both are dropped and the document is opened afresh from the server.
   */
  const discardUnsaved = useCallback(() => {
    const idb = connection?.idb;
    if (!idb) return;
    void idb
      .clearData()
      .catch(() => undefined)
      .then(() => setGeneration((g) => g + 1));
  }, [connection]);

  // Hand this socket back while the browser tab is hidden. It belongs
  // here, on the component that owns the provider, rather than on the
  // inner editor: the socket is the thing being paused, and this is
  // where its lifetime is.
  const paused = useHiddenTabCollabPause(connection?.provider ?? null, documentId);

  if (!connection) {
    return (
      <div className="flex h-full flex-1 items-center justify-center bg-paper-cream">
        <Loader2 size={20} className="animate-spin text-ink-light" />
      </div>
    );
  }
  return (
    <ConnectedSimpleDocEditor
      key={generation}
      {...props}
      onDiscardUnsaved={discardUnsaved}
      ydoc={connection.ydoc}
      provider={connection.provider}
      paused={paused}
    />
  );
}

function ConnectedSimpleDocEditor({
  documentId,
  workspaceId,
  isHidden,
  ydoc,
  provider,
  paused,
  onDiscardUnsaved,
}: SimpleDocEditorProps &
  SimpleDocConnection & { paused: boolean; onDiscardUnsaved?: () => void }) {
  const { user } = useUser();
  const uploadImage = useImageUpload(workspaceId);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<Editor | null>(null);

  const docTitle = useDocumentStore((s) => s.docsById[documentId]?.title ?? "");
  /**
   * #71 — the document has arrived: from this device's offline cache or from the server. Until then the editor
   * holds an empty Y.Doc, so it stays read-only and shows that it is loading rather than an empty page, "0 words"
   * and the provider's sync handshake as "Saving…". A long document can take seconds to arrive.
   */
  const [loaded, setLoaded] = useState(() => ydoc.getXmlFragment(FRAGMENT_KEY).length > 0);

  // "Offline" only when it is true; a paused socket says nothing alarming (use-collab-save-state.ts).
  const saveState = useCollabSaveState(provider, paused);
  /**
   * Live, 17 Nov — what the server lets this person do, and nothing until it has said (collab-rights.ts). The editor
   * used to start writable and turn read-only a moment later, so the first keystrokes of someone without the
   * check-out were refused and the bar spun "Saving…" for ever.
   */
  const [rights, setRights] = useState<CollabRights>(() =>
    provider.isAuthenticated ? rightsOfScope(provider.authorizedScope) : "unknown"
  );
  /** "View only": the server said so. While it has not said yet, the editor is closed but says nothing. */
  const readOnly = rights === "readonly";
  const canEdit = rights === "read-write";
  const [collaborators, setCollaborators] = useState<Collaborator[]>([]);
  /** D24 — the server refused this document and won't be asked again. */
  const [unavailable, setUnavailable] = useState(false);

  const caretUser = useMemo(
    () => ({
      name:
        user?.fullName ?? user?.firstName ?? user?.primaryEmailAddress?.emailAddress ?? "Someone",
      color: colorForUser(user?.id ?? documentId),
    }),
    [user?.fullName, user?.firstName, user?.primaryEmailAddress?.emailAddress, user?.id, documentId]
  );

  // Loaded once content lands in the Y.Doc (cache or server), or the server has synced: a new document is empty.
  useEffect(() => {
    if (loaded) return;
    const fragment = ydoc.getXmlFragment(FRAGMENT_KEY);
    const onUpdate = () => {
      if (fragment.length > 0) setLoaded(true);
    };
    const onSynced = () => setLoaded(true);
    if (provider.synced) onSynced();
    ydoc.on("update", onUpdate);
    provider.on("synced", onSynced);
    return () => {
      ydoc.off("update", onUpdate);
      provider.off("synced", onSynced);
    };
  }, [loaded, provider, ydoc]);

  // Provider lifecycle + presence state.
  useEffect(() => {
    const onAuthenticated = ({ scope }: { scope: "read-write" | "readonly" }) => {
      setRights(rightsOfScope(scope));
      // K7 — a reopen means the rights moved (a check-out, a check-in): the holder line follows.
      if (useLeaseStore.getState().byWorkspace[workspaceId])
        void useLeaseStore.getState().load(workspaceId);
    };
    // D24 — a refusal the server will only repeat ends the connection
    // here rather than being retried every few seconds for the life of
    // the browser tab. `disconnect()` clears the provider's
    // `shouldConnect`, which is the flag its close handler reschedules
    // on; without it the socket comes back on a timer.
    const onAuthFailed = ({ reason }: { reason?: string }) => {
      if (!isTerminalAuthFailure(reason)) return;
      setUnavailable(true);
      provider.disconnect();
      // Collaboration S3 — the document is gone, or I am out of the workspace: if the workspace itself refuses me,
      // the page goes Home (lib/collab/membership.ts); a deleted document alone keeps today's line.
      void suspectRemoved(workspaceId);
    };
    const onAwareness = () => {
      const states = provider.awareness?.getStates();
      if (!states) return;
      const next: Collaborator[] = [];
      states.forEach((state, clientId) => {
        if (clientId === ydoc.clientID) return;
        const u = (state as { user?: { name?: string; color?: string } }).user;
        if (u?.name) next.push({ clientId, name: u.name, color: u.color ?? "#888" });
      });
      setCollaborators(next);
    };

    // K7 — the server let go of the document because the rights moved (a check-out taken, handed back or run out):
    // closed until it says what they are now. A dropped socket keeps the rights it had, so typing goes on offline.
    const onClose = () => {
      if (isServerReopen(provider)) setRights("unknown");
    };

    provider.on("authenticated", onAuthenticated);
    provider.on("authenticationFailed", onAuthFailed);
    provider.on("close", onClose);
    provider.awareness?.on("change", onAwareness);

    return () => {
      provider.off("authenticated", onAuthenticated);
      provider.off("authenticationFailed", onAuthFailed);
      provider.off("close", onClose);
      provider.awareness?.off("change", onAwareness);
    };
  }, [provider, ydoc, workspaceId]);

  const openImagePicker = useCallback(() => fileInputRef.current?.click(), []);
  const { extension: slashExtension, menu: slashMenu } = useSimpleDocSlashCommand({
    onImageRequest: openImagePicker,
  });

  /**
   * Pasted, dropped or picked images: each shows an "Uploading…" box where it will go (a decoration in this browser
   * only), and the image takes the box's place once uploaded. Only where the person can edit: an edit made where
   * they cannot is refused by the server (live, 17 Nov), so nothing is put in for them to lose.
   */
  const insertImageFiles = useCallback(
    async (files: FileList | File[], at?: number) => {
      const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
      const start = editorRef.current;
      if (!images.length || !start || start.isDestroyed) return;
      if (!start.isEditable) {
        toast("Images can't be added here: you can't edit this simpledoc right now.");
        return;
      }
      // One box per image, in order, all shown at once.
      const boxes = images.map((file) => ({ id: {}, file }));
      let tr = start.state.tr;
      for (const { id, file } of boxes) tr = addUploadPlaceholder(tr, id, file.name, at);
      start.view.dispatch(tr);
      for (const { id, file } of boxes) {
        let src: string | null = null;
        let failure: string | null = null;
        try {
          src = await uploadImage(file);
        } catch (err) {
          failure = err instanceof Error ? err.message : "upload failed";
        }
        const ed = editorRef.current;
        if (!ed || ed.isDestroyed) continue;
        const pos = findUploadPlaceholder(ed.state, id);
        ed.view.dispatch(removeUploadPlaceholder(ed.state.tr, id));
        if (src && pos !== null && ed.isEditable) {
          ed.chain()
            .insertContentAt(pos, { type: "image", attrs: { src, alt: file.name } })
            .run();
          continue;
        }
        // The status bar tracks sync state, not uploads — without a toast a failed image paste/drop is silent.
        if (failure) toast(`Couldn't add "${file.name}" — ${failure}`);
        else if (src && pos !== null)
          toast(`"${file.name}" wasn't added: you can't edit this simpledoc right now.`);
      }
    },
    [uploadImage]
  );

  const editor = useEditor(
    {
      immediatelyRender: false,
      editable: loaded && !isHidden && canEdit,
      extensions: [
        ...withChartView(withAuthedImages(editorExtensions({ lowlight }))),
        Collaboration.configure({ document: ydoc }),
        CollaborationCaret.configure({ provider, user: caretUser }),
        slashExtension,
        FilingEdits,
      ],
      editorProps: {
        attributes: {
          class: "simpledoc-prose",
          spellcheck: "true",
        },
        handleDOMEvents: {
          // A web link goes to the app's one source opener — the Source reader when the url is a source, its own
          // fallback otherwise. Modifier clicks and non-web links fall through untouched.
          click: (_view, event) => handleSourceLinkClick(event),
        },
        handlePaste: (_view, event) => {
          const files = event.clipboardData?.files;
          if (
            files &&
            files.length > 0 &&
            Array.from(files).some((f) => f.type.startsWith("image/"))
          ) {
            void insertImageFiles(files);
            return true;
          }
          return false;
        },
        handleDrop: (view, event) => {
          const files = (event as DragEvent).dataTransfer?.files;
          if (
            files &&
            files.length > 0 &&
            Array.from(files).some((f) => f.type.startsWith("image/"))
          ) {
            event.preventDefault();
            // Where it was dropped, not where the cursor happened to be.
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
            void insertImageFiles(files, at);
            return true;
          }
          return false;
        },
      },
    },
    [documentId, provider]
  );

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // #72 — destroy the editor before its view is unmounted. Unmounting `EditorContent` first resets every node view,
  // which re-renders the whole document synchronously only to throw it away. A layout cleanup runs before the child
  // unmounts; `useEditor` would destroy the editor a tick later anyway.
  useLayoutEffect(() => {
    if (!editor) return;
    return () => editor.destroy();
  }, [editor]);

  // "Show" in the chat: lets it scroll this editor to the block a filing wrote.
  useEffect(() => {
    if (!editor) return;
    return registerFilingScroller((id) => scrollToFiling(editor, id));
  }, [editor]);

  // The "@" menu in the chat offers the headings of the simpledoc that is open.
  useEffect(() => {
    if (!editor) return;
    return registerPartsReader(documentId, () => partsOf(editor.getJSON()));
  }, [editor, documentId]);

  // Point Moe at a passage: the words selected here go with the analyst's next message to Moe (a chip says so). Only
  // where they can edit, as "Ask Moe" on the selection.
  useEffect(() => {
    if (!editor || !canEdit) return;
    return trackSelectionForMoe(editor, documentId);
  }, [editor, documentId, canEdit]);

  // Tiptap captures `editable` at creation and won't re-read the prop —
  // re-apply it whenever the document arrives, the tab is hidden/shown or the rights change.
  useEffect(() => {
    editor?.setEditable(loaded && !isHidden && canEdit, false);
  }, [editor, loaded, isHidden, canEdit]);

  // D24 — refused for good. Say so plainly instead of leaving an
  // editable-looking page above a silently dead socket. Which of the
  // three refusals it was stays on the server (see hocuspocus.ts), so
  // the copy names both possibilities rather than guessing one.
  if (unavailable) {
    return (
      <div
        className="flex h-full w-full flex-1 flex-col items-center justify-center gap-3 bg-paper-cream px-8 text-center"
        style={isHidden ? { visibility: "hidden" } : undefined}
        aria-hidden={isHidden}
        data-testid="simpledoc-unavailable"
        data-document-id={documentId}
      >
        <p className="text-[15px] font-medium text-ink-dark">
          This document is no longer available.
        </p>
        <p className="max-w-[360px] text-[13px] text-ink-medium">
          It has been deleted, or it is no longer shared with you. Nothing typed here will be saved.
        </p>
        <button
          type="button"
          onClick={() => useWorkspaceStore.getState().closeTab(documentId)}
          className="rounded-md border border-paper-parchment bg-paper-white px-3 py-1.5 text-[13px] font-medium text-ink-dark transition-colors hover:border-ink-light"
        >
          Close tab
        </button>
      </div>
    );
  }

  return (
    <div
      // doc-panel.tsx already parks a backgrounded tab off-screen
      // (position:absolute; left:-200vw; visibility:hidden). `visibility`
      // here is belt-and-braces so a hidden editor never flashes if this
      // component is ever mounted outside that wrapper.
      className="flex h-full w-full flex-1 flex-col bg-paper-cream"
      style={isHidden ? { visibility: "hidden" } : undefined}
      aria-hidden={isHidden}
      data-testid="simpledoc-editor"
      data-document-id={documentId}
    >
      <SimpleDocToolbar
        editor={editor}
        onImageRequest={openImagePicker}
        disabled={!canEdit || !loaded}
        documentId={documentId}
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          className="relative mx-auto w-full max-w-[720px] px-8 py-10"
          data-testid="simpledoc-document-view"
        >
          <SimpleDocTitle documentId={documentId} workspaceId={workspaceId} readOnly={readOnly} />
          {!loaded && (
            <div className="flex justify-center py-6" data-testid="simpledoc-loading">
              <Loader2
                size={18}
                className="animate-spin text-ink-light"
                aria-label="Loading simpledoc"
              />
            </div>
          )}
          {/* #72 — the drag handle, filing tools and bubble menu stay mounted while the tab is hidden (they live
              inside this hidden container, so nothing shows). Each one adds or removes an editor plugin,
              and every plugin change makes the collaboration binding rebuild the whole document. */}
          {editor && (
            <DragHandle editor={editor} className="simpledoc-drag-handle">
              <GripVertical size={14} className="text-ink-light" />
            </DragHandle>
          )}
          <EditorContent editor={editor} />
          {editor && canEdit && <FilingTools editor={editor} />}
          {editor && canEdit && <SimpleDocBubbleMenu editor={editor} documentId={documentId} />}
        </div>
      </div>

      <SimpleDocStatusBar
        editor={editor}
        loading={!loaded}
        saveState={saveState}
        collaborators={collaborators}
        readOnly={readOnly}
        documentId={documentId}
        title={docTitle}
        onDiscard={onDiscardUnsaved}
      />

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) void insertImageFiles(e.target.files);
          e.target.value = "";
        }}
      />
      {slashMenu}
    </div>
  );
}
