"use client";

/**
 * OnlyOffice iframe editor — unified mount for docx / xlsx / pptx.
 *
 * Pass 30 unified-editor component. Replaces the PPT-only wrapper and
 * the SuperDoc (docx) + Univer (xlsx) trees with a single iframe-based
 * editor backed by the Blitz OnlyOffice Document Server.
 *
 * Responsibilities:
 *   - Fetch `/workspaces/:w/files/:f/onlyoffice-config` and instantiate
 *     `DocsAPI.DocEditor` in a per-instance container.
 *   - Bridge to the Blitz autostart plugin (see
 *     apps/web/public/onlyoffice-plugin/blitz) via window postMessage.
 *     The plugin lives two frames deep (plugin -> editor -> us); it
 *     posts its source WindowProxy on `ready` so we can subsequently
 *     post commands back and correlate replies by reqId.
 *   - Expose a `ref` handle so Moe, the canvas context menu, and the
 *     slash menu can request structured insertions without having to
 *     know any of the iframe wiring.
 *
 * The handle API is intentionally high-level (`insertParagraph`,
 * `insertTable`, `insertSteps`) rather than a raw sendCommand. Callers
 * shouldn't have to know the plugin protocol shape.
 *
 * Only one instance should exist per editor session (the doc panel and
 * the file viewers swap under it), but per-instance container ids make
 * accidental multi-mount non-fatal.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import { toast } from "@simplesurface/ui";
import { apiFetch, apiSaveCopyAs } from "@/lib/api";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { isFromOwnPlugin } from "@/lib/oo-bridge";
import {
  selectionQuote,
  type EditorEditResult,
  type EditorParagraphOp,
  type EditorSelection,
} from "@/lib/editor-moe";
import { onlyOfficeUiTheme } from "@/lib/onlyoffice-theme";
import type { OnlyOfficeStep } from "@simplesurface/shared";
import { viewerErrorWords } from "./onlyoffice-error";

/** Subset of the global the OnlyOffice api.js bootstraps onto window. */
declare global {
  interface Window {
    DocsAPI?: {
      DocEditor: new (
        containerId: string,
        config: unknown
      ) => {
        destroyEditor: () => void;
      };
    };
  }
}

interface EditorConfigResponse {
  documentServerUrl: string;
  config: Record<string, unknown>;
  /** Decks S4: Moe is changing slides of this file, so it opens view-only, with this line ("Moe is changing …"). */
  moeEditing?: string;
  /**
   * Walk 5 Nov b: an editor opened before Moe's change saved its copy afterwards. It was kept as a version, never over
   * the change, and this line says so ("This file is as Moe's change left it. …").
   */
  keptAside?: string;
}

export type OnlyOfficeEditorKind = "word" | "cell" | "slide";

export interface OnlyOfficeEditorProps {
  /**
   * Sprint 12.5h: this is the documents row id (post-unification),
   * not the GCS object identifier the prop name suggests. Kept as
   * `fileId` for back-compat with existing call sites (canvas
   * "file" blocks, doc-panel) — every caller already passes the
   * right value because document.id is what they have. Renaming
   * the prop would force a sweep across every caller without
   * changing semantics. Slated for cleanup in 12.5h.X.2.
   */
  fileId: string;
  fileName: string;
  workspaceId: string;
  /** Optional explicit kind. Defaults to inference from fileName extension. */
  kind?: OnlyOfficeEditorKind;
  /** Hide the small title bar above the iframe (doc-panel renders its own). */
  hideHeader?: boolean;
  /**
   * Sprint 31 (A.4) — when true, this editor's tab is not the one on
   * screen in the multi-doc tab system.
   *
   * A hidden editor boots nothing: no config fetch, no DocsAPI script,
   * no DocEditor, no iframe — a light placeholder stands in its slot.
   * An editor that was shown and is then hidden keeps running for
   * HIDDEN_EDITOR_RELEASE_MS (a quick flip back costs nothing, and the
   * changes it is still sending reach the Document Server), then
   * unmounts. Showing it again opens the document afresh. Pre-fix every
   * hidden live tab kept its whole ONLYOFFICE editor running off-screen,
   * and four of them starved the page's main thread.
   *
   * While it is still mounted (the release window), a hidden editor:
   *   - Suppresses the loading skeleton (no shimmer animation burning CPU)
   *   - Does NOT register with the editor-ref registry (only the active
   *     tab's handle is reachable via getEditorRef / getDocumentEditorRef)
   *   - Never takes focus
   * Default false (active/visible mount, registers normally).
   *
   * Note: the active-tab-only registration logic lives in the wrapper
   * components (xlsx-viewer-lazy, pptx-viewer, doc-panel) — they own
   * the `setEditorRef` calls in their forwardRef callbacks and gate
   * those calls on this flag via `clearEditorRefIfMatches` from
   * `@/lib/document-editor-ref`.
   */
  isHidden?: boolean;
}

/**
 * Imperative handle exposed through forwardRef. See
 * `apps/web/lib/document-editor-ref.ts` for the singleton the doc
 * panel publishes on mount.
 */
export interface OnlyOfficeEditorHandle {
  /** True after the plugin has bootstrapped and is accepting commands. */
  isReady: () => boolean;
  /** Resolves when the plugin is ready (or immediately if already ready). */
  waitForReady: (timeoutMs?: number) => Promise<void>;

  /** Which editor flavor this handle is driving. */
  editorKind: () => OnlyOfficeEditorKind;
  /** The workspace document this editor has open (its id), so a caller can tell one DOCX's editor from another's. */
  documentId: () => string;
  /** The signed-in user's id as the editor knows it (null before the editor has been created). */
  userId: () => string | null;
  /** The signed-in user's name as the editor shows it on comments (null before the editor has been created). */
  userName: () => string | null;

  /** Low-level: send a raw command to the plugin. Resolves with the reply. */
  sendCommand: (cmd: Record<string, unknown>) => Promise<unknown>;

  /** Structured inserts (docx). */
  insertSteps: (steps: OnlyOfficeStep[]) => Promise<void>;
  insertHeading: (level: 1 | 2 | 3 | 4 | 5 | 6, text: string) => Promise<void>;
  insertParagraph: (text: string) => Promise<void>;
  insertList: (ordered: boolean, items: string[]) => Promise<void>;
  insertTable: (rows: string[][], headers?: string[]) => Promise<void>;
  insertPageBreak: () => Promise<void>;
  insertHtml: (html: string) => Promise<void>;

  /** Selection. Plain text is best-effort depending on editor kind. */
  getSelectionText: () => Promise<string>;
  /** DOCX: the selected words and the paragraphs they touch, whole, by place (lib/editor-moe.ts). */
  readSelection: () => Promise<EditorSelection>;
  /** DOCX: Moe's paragraph edits, in one command (one Ctrl+Z), only if every paragraph is as Moe read it. */
  editParagraphs: (ops: EditorParagraphOp[]) => Promise<EditorEditResult>;

  /** Sheet ops (cell editor). */
  setCell: (ref: string, value: string | number) => Promise<void>;
  setRange: (startRef: string, values: (string | number)[][]) => Promise<void>;
  /** High-level: write headers + 2D values in one atomic plugin round-trip. */
  writeSheet: (opts: {
    ref?: string;
    headers?: string[];
    rows: (string | number)[][];
  }) => Promise<void>;

  /** Slide ops (slide editor) — V1 batch creator. */
  writeSlides: (
    slides: Array<{ title?: string; body?: string; bullets?: string[] }>
  ) => Promise<void>;
}

/* ── File-extension → OnlyOffice document type ─────────────────── */

const EXT_TO_KIND: Record<string, OnlyOfficeEditorKind> = {
  docx: "word",
  xlsx: "cell",
  pptx: "slide",
};

function inferKind(fileName: string): OnlyOfficeEditorKind {
  const ext = (fileName.split(".").pop() || "").toLowerCase();
  return EXT_TO_KIND[ext] || "word";
}

/* ── Stale-document-key recovery ───────────────────────────────── */

/**
 * Minimum gap between two AUTOMATIC recoveries for one mount.
 *
 * A recovery re-opens the document with a fresh `document.key`. If the
 * Document Server declares THAT key outdated too, re-opening again would
 * spin: fetch config → mount → outdated → fetch config → … Each cycle
 * costs a signed config build, a Redis download token and a DS
 * conversion, so a loop is expensive as well as useless. One automatic
 * attempt inside this window is the whole budget; a second stale
 * notification inside it hands the document to the analyst with our own
 * message and a Reload button instead of trying again.
 *
 * 30s is comfortably longer than a cold DS open (3–5s converted,
 * 10–30s worst case on a first conversion) so a *genuine* second
 * version change minutes later still recovers automatically.
 */
const STALE_RECOVERY_COOLDOWN_MS = 30_000;

/**
 * Where a stale-key recovery stands for this mount.
 *   idle       — nothing outstanding.
 *   recovering — we tore the editor down and are re-fetching a config.
 *   failed     — recovery did not work (config fetch failed, or DS
 *                declared the fresh key outdated straight away). Our
 *                message + Reload action is on screen.
 */
type StaleRecoveryState = "idle" | "recovering" | "failed";

/* ── Single-flight script loader ───────────────────────────────── */

const DOCS_API_PATH = "/web-apps/apps/api/documents/api.js";

function loadOnlyOfficeScript(serverUrl: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.DocsAPI) {
      resolve();
      return;
    }
    const existing = document.querySelector(
      `script[src*="${DOCS_API_PATH}"]`
    ) as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () =>
        reject(new Error("Failed to load OnlyOffice script"))
      );
      return;
    }
    const script = document.createElement("script");
    script.src = `${serverUrl}${DOCS_API_PATH}`;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Failed to load OnlyOffice script"));
    document.head.appendChild(script);
  });
}

/* ── Bridge protocol types (host <-> plugin) ───────────────────── */

interface PluginReadyMsg {
  source: "blitz-oo-plugin";
  type: "ready";
  payload?: { editorType?: OnlyOfficeEditorKind };
}
interface PluginResultMsg {
  source: "blitz-oo-plugin";
  type: "result";
  reqId: string;
  payload: unknown;
}
interface PluginErrorMsg {
  source: "blitz-oo-plugin";
  type: "error";
  reqId: string;
  error: string;
}
interface PluginContentReadyMsg {
  source: "blitz-oo-plugin";
  type: "documentContentReady";
}
/** "Ask Moe" was clicked in the editor's right-click menu or toolbar. */
interface PluginAskMoeMsg {
  source: "blitz-oo-plugin";
  type: "askMoe";
}
type PluginMsg =
  | PluginReadyMsg
  | PluginResultMsg
  | PluginErrorMsg
  | PluginContentReadyMsg
  | PluginAskMoeMsg;

function isPluginMsg(x: unknown): x is PluginMsg {
  if (!x || typeof x !== "object") return false;
  const o = x as { source?: unknown };
  return o.source === "blitz-oo-plugin";
}

/* ── Hidden tabs: mount the editor only while it is shown ─────── */

/**
 * How long an editor stays mounted after its tab is hidden.
 *
 * Long enough that a quick flip away and back does not reopen the
 * document, and that the edits the editor is still sending (autosave,
 * fast co-editing — apps/api/src/lib/onlyoffice-config.ts) reach the
 * Document Server before its iframe goes. Short enough that a stack of
 * open tabs never runs more than the one on screen for long. Nothing
 * else rides on the unmount: the Document Server saves the file through
 * our callback once the session's last editor has gone, the same as
 * closing the tab or the browser — and the next open fetches a fresh
 * config, so it gets the saved version.
 */
export const HIDDEN_EDITOR_RELEASE_MS = 3_000;

/**
 * True while the editor should be mounted: whenever it is shown, and
 * for HIDDEN_EDITOR_RELEASE_MS after it is hidden. An editor that
 * starts hidden (a tab restored on page load that isn't the active
 * one) is not mounted until it is first shown.
 */
function useMountedWhileShown(isHidden: boolean): boolean {
  const [mounted, setMounted] = useState(!isHidden);
  // Shown → mount in this same render, so the tab never paints a blank
  // frame before its editor starts.
  if (!isHidden && !mounted) setMounted(true);
  useEffect(() => {
    if (!isHidden) return;
    const timer = setTimeout(() => setMounted(false), HIDDEN_EDITOR_RELEASE_MS);
    return () => clearTimeout(timer);
  }, [isHidden]);
  return mounted || !isHidden;
}

/* ── Component ─────────────────────────────────────────────────── */

/** The editor itself. Mounted only through OnlyOfficeEditor below. */
const MountedOnlyOfficeEditor = forwardRef<OnlyOfficeEditorHandle, OnlyOfficeEditorProps>(
  function MountedOnlyOfficeEditor(
    { fileId, fileName, workspaceId, kind, hideHeader, isHidden },
    forwardedRef
  ) {
    const reactId = useId();
    // Strip non-alphanumeric so DOM ids stay well-formed.
    const containerId = useMemo(
      () => `onlyoffice-container-${reactId.replace(/[^a-z0-9]/gi, "")}`,
      [reactId]
    );

    /**
     * Handle the editor's "Save Copy as…" (DocsAPI `onRequestSaveAs`).
     *
     * DS gives us a URL to the file it generated. We relay it through
     * the API so the pptx master/theme repair runs — DS's own bytes are
     * unreadable in Microsoft PowerPoint without it — then hand the
     * result to the browser as a normal save.
     */
    const saveCopyAs = useCallback(
      async (data: { url?: string; fileType?: string; title?: string }) => {
        if (!data.url) return;
        let objectUrl: string | null = null;
        try {
          const { blob, filename } = await apiSaveCopyAs(workspaceId, fileId, {
            url: data.url,
            fileType: data.fileType,
            title: data.title,
          });
          objectUrl = URL.createObjectURL(blob);
          const anchor = document.createElement("a");
          anchor.href = objectUrl;
          anchor.download = filename;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
        } catch (err) {
          toast(`Couldn't save a copy — ${err instanceof Error ? err.message : "unknown"}`);
        } finally {
          // Revoke after the click so the browser has started the save.
          if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl!), 10_000);
        }
      },
      [workspaceId, fileId]
    );

    // Sprint 3 (F-2) / PR C — "documents panel foregrounded" signal. `isHidden`
    // only reflects the active TAB inside the panel; the panel itself stays
    // mounted (display:none) when backgrounded, so foregrounding it (canvas →
    // docs) never flips `isHidden` and the focus-restore effect below wouldn't
    // re-fire. `docPanelOpen` IS that foreground flag, so we fold it in.
    const docPanelForeground = useWorkspaceStore((s) => s.docPanelOpen);
    // Sprint M3-C (Bundle F) — side-by-side residual. Sprint 41 restored
    // canvas+doc as independent siblings (`canvasVisible` no longer
    // implies doc-hidden); when both are visible, `docPanelForeground`
    // above is permanently true and never re-fires the focus-restore
    // effect just because the user clicked from the canvas back into an
    // already-open doc. `activePane` (see workspace-store.ts) is the
    // click-driven "who's focused" signal that closes that gap.
    const canvasVisible = useWorkspaceStore((s) => s.canvasVisible);
    const fullScreenEditor = useWorkspaceStore((s) => s.fullScreenEditor);
    const activePane = useWorkspaceStore((s) => s.activePane);

    // Sprint 9.1: dropped `useAuthStore((s) => s.token)` — always null
    // post-Clerk; apiFetch resolves the Clerk session token internally,
    // so the OnlyOffice config fetch no longer short-circuits.
    //
    // Sprint 28.E.1 locked the iframe to `theme-classic-light` whatever
    // the workspace theme. S4 (D20) unlocks the dark half of that: with
    // the app in dark mode a white editor beside dark chrome is the
    // jarring case, not the fix for one. Light mode keeps
    // `theme-classic-light` — 28.E.1's reason for preferring it over
    // `theme-light` (the most muted of the bundled themes, least
    // "OnlyOffice blue") is untouched by this.
    //
    // The mode is read at MOUNT (see the `getState()` call in the mount
    // effect), not subscribed to, ON PURPOSE: `uiTheme` reaches the
    // editor as the `&uitheme=` parameter on the iframe URL at
    // construction — verified in the installed DS's own api.js — and the
    // DocEditor object it returns exposes no method to change it
    // afterwards. Re-mounting to apply a theme would reload the document
    // and throw away cursor, scroll and undo history, so an already-open
    // editor keeps the theme it opened with and a new choice takes
    // effect the next time that document mounts (switching to a cold
    // tab, the tab's reload button, or a page reload).
    const resolvedKind = useMemo<OnlyOfficeEditorKind>(
      () => kind ?? inferKind(fileName),
      [kind, fileName]
    );

    const editorRef = useRef<{ destroyEditor: () => void } | null>(null);
    // Issue #28 follow-up — found live: `document.getElementById(containerId)`
    // (used by focusIframe, the resize observer, and the blur-tracking effect
    // below) reliably returns null once the REAL OnlyOffice DocumentServer SDK
    // has initialized. `new DocsAPI.DocEditor(containerId, ...)` (below) takes
    // the container by id ONCE at construction, then REPLACES that element
    // with its own markup (the iframe ends up a sibling of where the
    // `id={containerId}` div used to be, not a descendant of it) — confirmed
    // by inspecting a live prod doc: zero elements anywhere on the page had an
    // id containing "onlyoffice-container" once the editor had loaded. Every
    // getElementById(containerId) lookup after that point silently finds
    // nothing. The test suite's fake DocsAPI mock doesn't replicate this (it
    // appends INSIDE the container, preserving the id), which is why this
    // shipped and passed tests without ever working past initial mount in
    // production. `wrapperRef` anchors to the OUTER wrapper div (React-owned,
    // never touched by DocsAPI) instead — a query scoped to it finds the
    // iframe wherever DocsAPI actually put it, regardless of DocsAPI's exact
    // DOM strategy.
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const [cfg, setCfg] = useState<EditorConfigResponse | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [retryCount, setRetryCount] = useState(0);

    // Stale-document-key recovery bookkeeping (see reloadEditor /
    // handleStaleVersion below). The ref mirrors the state because the
    // DocsAPI event handlers are plain callbacks closed over at mount —
    // they need the CURRENT value, not the one captured on that render.
    const [staleRecovery, setStaleRecovery] = useState<StaleRecoveryState>("idle");
    const staleRecoveryRef = useRef<StaleRecoveryState>("idle");
    const lastAutoRecoveryAtRef = useRef(0);
    const setStaleRecoveryState = useCallback((next: StaleRecoveryState) => {
      staleRecoveryRef.current = next;
      setStaleRecovery(next);
    }, []);

    // Plugin-bridge bookkeeping. pluginWindowRef holds the WindowProxy
    // that the plugin posted us on its "ready" message; we post commands
    // back to it via that ref. pending holds outstanding command promises
    // keyed by reqId. readyResolversRef awaits the first ready message.
    const pluginWindowRef = useRef<Window | null>(null);
    const pendingRef = useRef(
      new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
    );
    const readyResolversRef = useRef<Array<() => void>>([]);
    const isReadyRef = useRef(false);
    // The editor's user id and name (from the signed config) — tell this user's comment replies from co-editors'.
    const userIdRef = useRef<string | null>(null);
    const userNameRef = useRef<string | null>(null);
    const reqIdCounterRef = useRef(0);

    /* ── Config fetch ──────────────────────────────────────────── */

    // Sprint 12.6 (D2.5) — StrictMode-safe dedup. Pre-12.6 this
    // effect issued a brand-new /onlyoffice-config request on
    // every mount, including the StrictMode-induced double-mount
    // in dev — two HTTP round-trips per editor open, two server-
    // side OnlyOffice config builds (each of which signs a JWT
    // and registers a download token in Redis). The ref-tracked
    // guard below collapses the pair into a single in-flight
    // request keyed by (workspaceId, fileId, retryCount); the
    // second effect run sees the live promise and reuses it,
    // and either run's cleanup aborts the controller so a
    // genuine target change cancels the prior fetch.
    const inFlightRef = useRef<{
      key: string;
      controller: AbortController;
      promise: Promise<EditorConfigResponse>;
    } | null>(null);

    useEffect(() => {
      const key = `${workspaceId}:${fileId}:${retryCount}`;
      let cancelled = false;
      setLoading(true);
      setError(null);

      // Reuse the in-flight promise if a prior effect run for the
      // same key is still outstanding. Otherwise start a fresh
      // fetch + register it.
      let entry = inFlightRef.current;
      if (!entry || entry.key !== key) {
        // Different target: abort whatever's still in flight, if
        // anything, before starting a new request.
        entry?.controller.abort();
        const controller = new AbortController();
        const promise = apiFetch<EditorConfigResponse>(
          `/workspaces/${workspaceId}/documents/${fileId}/onlyoffice-config`,
          { signal: controller.signal }
        );
        entry = { key, controller, promise };
        inFlightRef.current = entry;
      }

      entry.promise
        .then((json) => {
          if (cancelled) return;
          setCfg(json);
          // A fresh config carries a fresh `document.key` (the API
          // derives it from documents.version, which the save callback
          // bumps), so an in-flight stale-key recovery is done.
          if (staleRecoveryRef.current === "recovering") {
            setStaleRecoveryState("idle");
          }
        })
        .catch((e: unknown) => {
          if (cancelled) return;
          // AbortError isn't a real failure — it just means a
          // newer effect run took over.
          if (e instanceof DOMException && e.name === "AbortError") return;
          setError(e instanceof Error ? e.message : "config_failed");
          // Recovery can't complete without a config. Surface OUR
          // message with a Reload action rather than leaving the
          // analyst on a dead editor.
          if (staleRecoveryRef.current === "recovering") {
            setStaleRecoveryState("failed");
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
          // Clear the cache entry once the request resolves so a
          // later remount issues a fresh request (cached result is
          // already in `cfg`).
          if (inFlightRef.current?.key === key) {
            inFlightRef.current = null;
          }
        });

      return () => {
        cancelled = true;
      };
    }, [workspaceId, fileId, retryCount, setStaleRecoveryState]);

    /* ── Reload (the one recovery path) ────────────────────────── */

    // Every recovery in this component funnels through here: the error
    // banner's button, the stale-key banner's button, and the automatic
    // stale-key recovery below. It destroys the live DocEditor and bumps
    // `retryCount`, which re-runs the config effect — a fresh
    // /onlyoffice-config response carries a fresh `document.key`, and the
    // mount effect then builds a new DocEditor on it. Same net effect as
    // the tab strip's reload button (doc-tabs.tsx `bumpDocReloadKey`,
    // which remounts this whole subtree), but self-contained, so it also
    // works for the mounts that aren't inside the doc panel's keyed tab
    // list (xlsx/pptx viewers, canvas file blocks).
    const reloadEditor = useCallback(() => {
      if (editorRef.current) {
        try {
          editorRef.current.destroyEditor();
        } catch {
          /* ignore */
        }
        editorRef.current = null;
      }
      // The bridge belonged to the iframe we just tore down. Leaving
      // these set would make `isReady()` lie and `sendCommand` post into
      // a dead WindowProxy until the new plugin says `ready`.
      isReadyRef.current = false;
      pluginWindowRef.current = null;
      setError(null);
      setRetryCount((c) => c + 1);
    }, []);

    /**
     * The Document Server says this editor is holding a dead
     * `document.key` — see the events block in the mount effect.
     *
     * Recover once, automatically. If a second notification lands inside
     * the cooldown, the re-open didn't fix it, so stop and put our own
     * message + Reload action on screen rather than looping.
     */
    const handleStaleVersion = useCallback(() => {
      // Our message is already up; the analyst owns the next move.
      if (staleRecoveryRef.current === "failed") return;
      const now = Date.now();
      if (now - lastAutoRecoveryAtRef.current < STALE_RECOVERY_COOLDOWN_MS) {
        setStaleRecoveryState("failed");
        return;
      }
      lastAutoRecoveryAtRef.current = now;
      setStaleRecoveryState("recovering");
      reloadEditor();
    }, [reloadEditor, setStaleRecoveryState]);

    /** The stale-key banner's button. Analyst-initiated, so it also
     *  clears the cooldown — the next stale notification is allowed to
     *  recover on its own again. */
    const reloadAfterStaleFailure = useCallback(() => {
      lastAutoRecoveryAtRef.current = 0;
      setStaleRecoveryState("idle");
      reloadEditor();
    }, [reloadEditor, setStaleRecoveryState]);

    /* ── Editor mount ──────────────────────────────────────────── */

    // Sprint 13 (A1) root cause: pre-13 the effect bailed via
    // `if (editorRef.current) return;` once the FIRST DocEditor
    // instance was created. When `fileId` changed (e.g. user
    // creates a new doc → activeDocumentId flips → cfg state
    // updates with a fresh /onlyoffice-config response), the
    // effect re-ran but short-circuited on the existing ref →
    // the iframe stayed bound to the OLD doc. User-visible
    // symptom: "I clicked + New Word and the editor still shows
    // the previous doc." D1.1's version-keyed cache key (the
    // OnlyOffice DS cache key) was unrelated — different concept
    // from React's reconciliation key. Fix: destroy the prior
    // editor instance synchronously before mounting the new one.
    useEffect(() => {
      if (!cfg) return;
      let cancelled = false;

      // Destroy any prior DocEditor before mounting a new one.
      // DS holds a connection to its iframe contents; a stale
      // editor tied to a different doc would race the new
      // editor's mount. destroyEditor() is what the OnlyOffice
      // SDK exposes for this; tolerate throws (e.g. iframe
      // already torn down by a parallel route change).
      const stale = editorRef.current;
      if (stale) {
        editorRef.current = null;
        isReadyRef.current = false;
        pluginWindowRef.current = null;
        try {
          stale.destroyEditor();
        } catch {
          /* iframe already gone — fine */
        }
      }

      (async () => {
        try {
          await loadOnlyOfficeScript(cfg.documentServerUrl);
          if (cancelled || !window.DocsAPI) return;

          const base = cfg.config as Record<string, unknown>;
          const editorConfig = (base.editorConfig as Record<string, unknown>) || {};
          const customization = (editorConfig.customization as Record<string, unknown>) || {};
          // Sprint 28.E.1 — Option A customization. Server-side already
          // seeds `forcesave / autosave / compactHeader / about / feedback
          // / goback / plugins`; we spread that first then layer the
          // visual-jarring-reduction keys per the §4 spec. Keys that
          // duplicate server-side values (about / feedback) are restated
          // for self-documentation. `customCSS` is intentionally not
          // present — DS Community 8.3.0 has no such field.
          const baseUser = (editorConfig.user as Record<string, unknown>) || {};
          // OnlyOffice requires a non-empty collaboration name. Clearing it
          // makes the editor show its blocking "Enter a name" modal on every
          // fresh browser session. Retain the signed-in name from the API,
          // with a stable fallback for incomplete legacy profiles.
          const collaborationName =
            typeof baseUser.name === "string" && baseUser.name.trim()
              ? baseUser.name
              : "Simplesurface user";
          userIdRef.current = typeof baseUser.id === "string" ? baseUser.id : null;
          userNameRef.current = collaborationName;
          const merged = {
            ...base,
            editorConfig: {
              ...editorConfig,
              // Sprint 39E (B11) — strip the user identity OnlyOffice
              // injects into its top-right chrome ("DA" avatar +
              // "Editing" indicator). CE 8.3.0 reads `editorConfig.user`
              // for the avatar+name; clearing the name while keeping
              // a stable `id` (so the OO server can still attribute
              // edits / co-edit cursors) gives us a chrome-free
              // surface. The id falls through from the server-seeded
              // config so Moe + autosave attribution stay correct.
              user: { ...baseUser, name: collaborationName },
              customization: {
                ...customization,
                uiTheme: onlyOfficeUiTheme(useWorkspaceStore.getState().darkMode),
                // NOTE: `logo` and `customer` blocks were shipped in 28.E.1
                // (PR #106) but Sprint 28.E.2's investigation (PR #108) found
                // both are flagged Developer-Edition-only in OnlyOffice docs;
                // CE 8.3.0 silently drops them server-side. Removing the
                // dead config so future engineers don't think it works.
                // Path forward documented in docs/SPRINT_28_E_2_SCOPE.md:
                // either accept the OnlyOffice wordmark (current decision)
                // or buy Developer Edition (~$1.5–2.5K/yr/server).
                toolbarHideFileName: true,
                compactToolbar: true,
                // Sprint 39E (B7) — `hideRightMenu` controls only the
                // initial OPEN/CLOSED state of the right panel (stored
                // in localStorage per OO docs). It does NOT hide the
                // vertical right-side icon RAIL itself (search /
                // comments / references icons). Per OnlyOffice CE 8.3.0
                // customization docs there is no documented config to
                // hide the icon rail — same constraint pattern as
                // `logo` and `customer` (Developer-Edition-only, see
                // 28.E.2 note above). Path forward is OO Developer
                // Edition (~$1.5–2.5K/yr/server) or a future CE release
                // that exposes `customization.layout` (not present in
                // 8.3.0). We accept the icon rail until then.
                hideRightMenu: true,
                unit: "cm",
                // Zoom comes from the server config (TR-7: presentations fit to the panel).
                integrationMode: "embed",
                about: false,
                feedback: false,
                // Sprint 39E (B7) — close-button retired from the OO
                // toolbar; the right-pane tab strip's close-X owns
                // doc-close. Pre-39E it duplicated the X.
                close: false,
                // Sprint 39E (B7+B11) — additional chrome suppression
                // beyond the right-panel state above:
                //   - hideRulers: removes the page-margin ruler row
                //     (extra chrome line we don't need; the analyst
                //     never sets cm margins on a draft memo).
                //   - hideNotes: hides the slide-notes pane in pptx
                //     (irrelevant for the Moe-driven authoring loop).
                //   - features.spellcheck: keeps spellcheck on but
                //     drops the toggle button (it's on by default,
                //     which is what we want).
                // These are CE 8.3.0 documented options — not
                // Developer-Edition-only — so they apply server-side.
                hideRulers: true,
                hideNotes: true,
                // Sprint 39E (B7) — `customization.macros` controls
                // the Macros surface; turn it off so the Plugins +
                // Macros menu items disappear. The analyst-facing
                // workflow doesn't author OO macros.
                macros: false,
              },
            },
            events: {
              onError: (e: { data?: { errorDescription?: string } }) => {
                setError(e.data?.errorDescription || "editor_error");
              },
              // Declaring this handler is what makes OnlyOffice show
              // "Save Copy as…" in the File menu at all — the button
              // does not exist otherwise.
              //
              // Why we want it: the editor's built-in File > Download as
              // streams DS's OWN bytes straight to the browser, so it
              // never touches our API and never gets the pptx
              // master/theme repair that makes a deck openable in
              // PowerPoint. `onRequestSaveAs` instead hands US the URL
              // of the file DS generated, so we can fetch it, normalise
              // it, and give the user a file that actually opens.
              onRequestSaveAs: (e: {
                data?: { url?: string; fileType?: string; title?: string };
              }) => {
                void saveCopyAs(e.data ?? {});
              },
              /**
               * Stale `document.key` — the defect behind "The file
               * version has been changed. The page will be reloaded."
               *
               * The Document Server finalises an editing session when
               * its last client goes idle or disconnects (background
               * tab, laptop asleep, network blip) and calls our save
               * callback; that bumps `documents.version`, which is what
               * the key is built from
               * (apps/api/src/lib/onlyoffice-config.ts — `key =
               * ${fileId}_v${version}`). The key the open iframe is
               * still holding is now dead, and on the next reconnect DS
               * refuses to edit on it.
               *
               * Registering these two handlers is what stops DS showing
               * its own blocking message for that. Its api.js sets
               *   editorConfig.canRequestRefreshFile = !!events.onRequestRefreshFile
               *   editorConfig.canUpdateVersion      = !!events.onOutdatedVersion
               * (api.js in DS 9.4.0, the `_config.editorConfig.can…`
               * pair), i.e. the capability flags the editor reads to
               * decide whether the integrator handles a version change
               * — otherwise it falls back to its own
               * `errorUpdateVersion` / `errorUpdateVersionOnDisconnect`
               * dialogs, which leave the document open but unusable
               * until a manual reload.
               *
               * `onRequestRefreshFile` is the current event and
               * `onOutdatedVersion` the deprecated one it replaced; DS
               * still raises the old one on some paths, so both are
               * registered and both route to the same recovery.
               *
               * We deliberately do NOT answer with
               * `docEditor.refreshFile(config)`. It exists in 9.4's
               * api.js, but it hands the *already-broken* editor
               * instance a new config and we have no way to verify that
               * resurrects a session DS has already torn down. A
               * re-open on a fresh key is the path our reload button
               * has always taken and is known to work — one recovery
               * path, not two. Nothing is lost by re-opening: the file
               * is stale precisely BECAUSE DS finished saving it, so
               * the fresh config downloads the newest bytes.
               */
              onRequestRefreshFile: () => {
                handleStaleVersion();
              },
              onOutdatedVersion: () => {
                handleStaleVersion();
              },
            },
          };

          editorRef.current = new window.DocsAPI.DocEditor(containerId, merged);
        } catch (e) {
          if (!cancelled) setError(e instanceof Error ? e.message : "editor_init_failed");
        }
      })();

      return () => {
        cancelled = true;
      };
    }, [cfg, containerId, handleStaleVersion, saveCopyAs]);

    /* ── Editor destroy on unmount ─────────────────────────────── */

    useEffect(() => {
      return () => {
        const editor = editorRef.current;
        editorRef.current = null;
        if (editor) {
          setTimeout(() => {
            try {
              editor.destroyEditor();
            } catch {
              /* ignore */
            }
          }, 3000);
        }
      };
    }, []);

    /* ── Plugin postMessage bridge ─────────────────────────────── */

    // "Ask Moe" clicked in the editor (see askMoe below). A ref, so the bridge listener (set up once) always runs the
    // current one, with this file's id and name.
    const askMoeRef = useRef<() => Promise<void>>(async () => {});

    useEffect(() => {
      function onMessage(e: MessageEvent) {
        if (!isPluginMsg(e.data)) return;
        // Every open editor hears every plugin on the page (e.g. a Word doc and a deck side by side); only this
        // editor's own plugin counts, or commands and replies cross between editors.
        if (
          !isFromOwnPlugin(e.source, wrapperRef.current?.querySelector("iframe")?.contentWindow)
        ) {
          return;
        }
        const msg = e.data;

        if (msg.type === "ready") {
          // Capture the plugin's Window so we can post commands back.
          // Only trust the first `ready` message from a plausible
          // WindowProxy — subsequent ones (e.g. after plugin reload)
          // will update our pointer, which is desirable.
          if (e.source && typeof (e.source as Window).postMessage === "function") {
            pluginWindowRef.current = e.source as Window;
          }
          isReadyRef.current = true;
          const resolvers = readyResolversRef.current.splice(0);
          resolvers.forEach((fn) => {
            try {
              fn();
            } catch {
              /* ignore */
            }
          });
          return;
        }

        if (msg.type === "askMoe") {
          void askMoeRef.current();
          return;
        }

        if (msg.type === "result" || msg.type === "error") {
          const pending = pendingRef.current.get(msg.reqId);
          if (!pending) return;
          pendingRef.current.delete(msg.reqId);
          if (msg.type === "error") {
            pending.reject(new Error(msg.error));
          } else {
            pending.resolve(msg.payload);
          }
          return;
        }

        // documentContentReady etc. — no-op for now.
      }

      window.addEventListener("message", onMessage);
      // Capture ref value at setup time so cleanup references the same
      // Map instance that was live when the effect ran (silences the
      // react-hooks/exhaustive-deps stale-ref warning).
      const pending = pendingRef.current;
      return () => {
        window.removeEventListener("message", onMessage);
        // Drop any in-flight requests when this instance unmounts.
        pending.forEach(({ reject }) => reject(new Error("editor_unmounted")));
        pending.clear();
        readyResolversRef.current = [];
        isReadyRef.current = false;
        pluginWindowRef.current = null;
      };
    }, []);

    /* ── Focus restoration (Sprint 3, F-2) ─────────────────────── */
    //
    // No focus restoration existed: switching to a doc tab (or
    // foregrounding the doc panel) left focus wherever it was before
    // (often nowhere in particular, or on a sibling panel's control).
    // Sibling panels — most notably canvas-area.tsx's half-dozen
    // window-level keydown handlers (Ctrl+F, D, Ctrl+C, Ctrl+N/S,
    // Ctrl+Shift+Enter) — only skip when an INPUT/TEXTAREA/
    // contenteditable is the active element; a same-origin OR
    // cross-origin OnlyOffice iframe never bubbles its own keydowns
    // up to the parent window regardless, but that's exactly the
    // failure mode here: if focus never actually LANDS inside the
    // iframe, the user's first keystrokes after clicking a tab fire
    // on `document.body` (or whatever had focus before) and get
    // intercepted by those canvas-level handlers instead of ever
    // reaching the editor.
    //
    // Fix: whenever this mount is BOTH the active tab AND the doc panel is
    // foreground — the tab switches (isHidden→false), the panel is brought
    // forward (docPanelForeground→true, the "type and nothing happens" case),
    // or the editor becomes ready while already active/foreground — focus the
    // iframe DocsAPI injects into our container. requestAnimationFrame per the
    // recon — the iframe element itself is created synchronously by `new
    // DocsAPI.DocEditor(...)`, but giving the browser one paint before calling
    // .focus() avoids fighting DocsAPI's own internal focus management during
    // its bootstrap. Guarding on the panel foreground also stops a hidden
    // panel's editor from stealing focus (a no-op .focus() on a display:none
    // iframe otherwise).
    //
    // Sprint M3-C (Bundle F) extends the above for three residual gaps
    // the F-2 fix didn't cover:
    //
    //   1. Side-by-side (canvas + doc both visible, Sprint 41): clicking
    //      from the canvas back into an already-open, already-foreground
    //      doc panel flips neither `isHidden` nor `docPanelForeground`,
    //      so this effect never re-ran and focus stayed wherever the
    //      canvas click left it. `activePane` — set on pointerdown by
    //      canvas-area.tsx / doc-panel.tsx — is the missing signal; when
    //      canvas and doc share the row we only refocus once `activePane`
    //      says "doc". Outside that layout (canvas hidden, or
    //      fullScreenEditor collapsing the split) there's no competing
    //      pane to defer to, so behavior is unchanged from F-2.
    //   2. Returning to the browser tab (`visibilitychange`) — the
    //      iframe never lost DOM focus, but Chrome/Firefox drop a
    //      background tab's focused-element state, so the first
    //      keystroke after tabbing back landed on `document.body` again.
    //   3. A container measured at 0×0 (mid flex-transition right after
    //      `docPanelOpen` flips true, or briefly while a ResizeHandle
    //      drag passes through a near-zero width) can't usefully receive
    //      `.focus()` — tracked via ResizeObserver below.
    const shouldHaveFocus = useCallback(() => {
      if (isHidden || !docPanelForeground) return false;
      const sharingRow = canvasVisible && !fullScreenEditor;
      return !sharingRow || activePane === "doc";
    }, [isHidden, docPanelForeground, canvasVisible, fullScreenEditor, activePane]);

    const focusIframe = useCallback(() => {
      const iframe = wrapperRef.current?.querySelector("iframe");
      iframe?.focus();
    }, []);

    useEffect(() => {
      if (!shouldHaveFocus()) return;
      const raf = requestAnimationFrame(focusIframe);
      return () => cancelAnimationFrame(raf);
      // Re-run when the editor finishes (re)mounting (loading flips to
      // false) so a tab that was cold/still-loading when activated
      // still gets focused once its iframe actually exists. Also re-runs
      // whenever shouldHaveFocus's own deps change — which is what
      // covers the fullscreen-entry case (fullScreenEditor flipping true
      // makes `sharingRow` false, so a foreground/active doc gets
      // refocused even though `activePane` didn't change).
    }, [shouldHaveFocus, focusIframe, loading]);

    // Browser-tab return. `visibilitychange` fires on `document`, not a
    // per-element event — no dependency on which element the tab had
    // focused before backgrounding.
    useEffect(() => {
      function onVisibilityChange() {
        if (document.visibilityState === "visible" && shouldHaveFocus()) {
          focusIframe();
        }
      }
      document.addEventListener("visibilitychange", onVisibilityChange);
      return () => document.removeEventListener("visibilitychange", onVisibilityChange);
    }, [shouldHaveFocus, focusIframe]);

    // Resize-from-zero. Fires the same focus attempt the instant the
    // container's box goes from empty to non-empty, independent of the
    // isHidden/docPanelForeground/loading transitions the effect above
    // already covers.
    const wasZeroSizeRef = useRef(true);
    useEffect(() => {
      const container = wrapperRef.current;
      if (!container || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver((entries) => {
        const box = entries[0]?.contentRect;
        const isZero = !box || box.width === 0 || box.height === 0;
        const cameFromZero = wasZeroSizeRef.current && !isZero;
        wasZeroSizeRef.current = isZero;
        if (cameFromZero && shouldHaveFocus()) focusIframe();
      });
      observer.observe(container);
      return () => observer.disconnect();
    }, [shouldHaveFocus, focusIframe]);

    // Issue #28 — `activePane` was only ever set by pointerdown-capture on
    // each pane's OUTER wrapper (canvas-area.tsx / doc-panel.tsx). A click
    // that lands INSIDE this iframe's own nested document never bubbles a
    // pointerdown out to that wrapper listener — cross-frame events don't
    // cross the frame boundary — so `activePane` (and therefore
    // canvas-area.tsx's `docHasFocus`) silently stayed "canvas" even though
    // the document panel was what the user visibly clicked into. Canvas's
    // global paste listener then won every paste meant for the document.
    //
    // Fix: focus genuinely moving into an iframe is independently observable
    // from the PARENT document — the browser sets the parent's
    // `document.activeElement` to the `<iframe>` element itself and fires
    // `blur` on `window`. That's the real signal, so track it directly
    // instead of relying solely on wrapper-level pointerdown. A `setTimeout`
    // tick defers the check past the point some browsers finish updating
    // `document.activeElement` relative to dispatching `blur`.
    //
    // Symmetric by construction: this only ever sets activePane to "doc"
    // when THIS iframe is truly focused. It never clears it — canvas-area.tsx's
    // own pointerdown-capture handler (canvas-root) already reliably flips
    // activePane back to "canvas" on a real canvas click, since that's a
    // same-document event with no frame boundary to cross.
    useEffect(() => {
      function onWindowBlur() {
        setTimeout(() => {
          const iframe = wrapperRef.current?.querySelector("iframe");
          if (iframe && document.activeElement === iframe) {
            if (useWorkspaceStore.getState().activePane !== "doc") {
              useWorkspaceStore.getState().setActivePane("doc");
            }
          }
        }, 0);
      }
      window.addEventListener("blur", onWindowBlur);
      return () => window.removeEventListener("blur", onWindowBlur);
    }, []);

    /* ── Imperative handle ─────────────────────────────────────── */

    const sendCommand = useCallback((cmd: Record<string, unknown>): Promise<unknown> => {
      const w = pluginWindowRef.current;
      if (!w) {
        return Promise.reject(new Error("plugin_not_ready"));
      }
      const reqId = `r${++reqIdCounterRef.current}`;
      return new Promise<unknown>((resolve, reject) => {
        pendingRef.current.set(reqId, { resolve, reject });
        try {
          w.postMessage({ source: "blitz-oo-host", reqId, ...cmd }, "*");
        } catch (err) {
          pendingRef.current.delete(reqId);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
        // Safety timeout: don't leak promises forever if the plugin
        // never replies (editor reloaded between post + ack). 20s is
        // enough for a large table insert; longer than a realistic
        // network hiccup.
        setTimeout(() => {
          if (pendingRef.current.has(reqId)) {
            pendingRef.current.delete(reqId);
            reject(new Error("plugin_timeout"));
          }
        }, 20_000);
      });
    }, []);

    // "Ask Moe" in the editor: read the selection through the bridge and put it in Moe's message box as a quote card
    // that names this file. Nothing is sent; the analyst writes the ask.
    const askMoe = useCallback(async () => {
      let sel: unknown = null;
      try {
        sel = await sendCommand({ type: "readSelection" });
      } catch {
        sel = null;
      }
      const quote = selectionQuote(sel, { documentId: fileId, name: fileName });
      if (!quote) {
        toast("Select some text in the file, then Ask Moe.");
        return;
      }
      useWorkspaceStore.getState().quoteToMoe(quote);
    }, [sendCommand, fileId, fileName]);
    useEffect(() => {
      askMoeRef.current = askMoe;
    }, [askMoe]);

    const waitForReady = useCallback((timeoutMs = 15_000): Promise<void> => {
      if (isReadyRef.current) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = readyResolversRef.current.indexOf(onReady);
          if (idx >= 0) readyResolversRef.current.splice(idx, 1);
          reject(new Error("plugin_ready_timeout"));
        }, timeoutMs);
        function onReady() {
          clearTimeout(timer);
          resolve();
        }
        readyResolversRef.current.push(onReady);
      });
    }, []);

    // Helper: run a command after the plugin is ready. Covers the
    // common case of Moe firing write_to_document before the editor
    // has finished bootstrapping.
    const runAfterReady = useCallback(
      async (cmd: Record<string, unknown>): Promise<unknown> => {
        if (!isReadyRef.current) await waitForReady();
        return sendCommand(cmd);
      },
      [sendCommand, waitForReady]
    );

    useImperativeHandle(
      forwardedRef,
      (): OnlyOfficeEditorHandle => ({
        isReady: () => isReadyRef.current,
        waitForReady,
        editorKind: () => resolvedKind,
        documentId: () => fileId,
        userId: () => userIdRef.current,
        userName: () => userNameRef.current,
        sendCommand: (cmd) => runAfterReady(cmd),

        insertSteps: async (steps) => {
          for (const step of steps) {
            switch (step.op) {
              case "insertParagraph": {
                const text = step.text ?? (step.runs || []).map((r) => r.text).join("");
                await runAfterReady({ type: "insertParagraph", text });
                break;
              }
              case "insertHeading": {
                const text = step.text ?? (step.runs || []).map((r) => r.text).join("");
                await runAfterReady({ type: "insertHeading", level: step.level, text });
                break;
              }
              case "insertList": {
                const items = step.items.map(
                  (i) => i.text ?? (i.runs || []).map((r) => r.text).join("")
                );
                await runAfterReady({ type: "insertList", ordered: step.ordered, items });
                break;
              }
              case "insertTable": {
                await runAfterReady({
                  type: "insertTable",
                  headers: step.headers,
                  rows: step.rows,
                });
                break;
              }
              case "insertPageBreak":
                await runAfterReady({ type: "insertPageBreak" });
                break;
              case "insertImage":
                // V1 plugin stub — images go through insertHtml as an <img> tag,
                // which OnlyOffice's PasteHtml path accepts.
                await runAfterReady({
                  type: "insertHtml",
                  html: `<p><img src="${step.url}" alt="${step.alt || ""}" /></p>`,
                });
                break;
              case "insertHtml":
                await runAfterReady({ type: "insertHtml", html: step.html });
                break;
            }
          }
        },
        insertHeading: (level, text) =>
          runAfterReady({ type: "insertHeading", level, text }) as Promise<void>,
        insertParagraph: (text) =>
          runAfterReady({ type: "insertParagraph", text }) as Promise<void>,
        insertList: (ordered, items) =>
          runAfterReady({ type: "insertList", ordered, items }) as Promise<void>,
        insertTable: (rows, headers) =>
          runAfterReady({ type: "insertTable", rows, headers }) as Promise<void>,
        insertPageBreak: () => runAfterReady({ type: "insertPageBreak" }) as Promise<void>,
        insertHtml: (html) => runAfterReady({ type: "insertHtml", html }) as Promise<void>,

        readSelection: async () =>
          (await runAfterReady({ type: "readSelection" })) as EditorSelection,
        editParagraphs: async (ops) =>
          (await runAfterReady({ type: "editParagraphs", ops })) as EditorEditResult,
        getSelectionText: async () => {
          const res = (await runAfterReady({ type: "getSelectionText" })) as {
            text?: string;
          } | null;
          return (res && res.text) || "";
        },

        setCell: (cellRef, value) =>
          runAfterReady({ type: "setCell", ref: cellRef, value }) as Promise<void>,
        setRange: (startRef, values) =>
          runAfterReady({ type: "setRange", ref: startRef, values }) as Promise<void>,
        writeSheet: ({ ref: cellRef, headers, rows }) =>
          runAfterReady({
            type: "writeSheet",
            ref: cellRef ?? "A1",
            headers,
            rows,
          }) as Promise<void>,
        writeSlides: (slides) => runAfterReady({ type: "writeSlides", slides }) as Promise<void>,
      }),
      [runAfterReady, waitForReady, resolvedKind, fileId]
    );

    /* ── Render ────────────────────────────────────────────────── */

    return (
      <div
        ref={wrapperRef}
        className="flex-1 flex flex-col overflow-hidden bg-paper-cream"
        // Sprint 31 (hotfix) — disambiguate the iframe locator under
        // multi-mount. With Sprint 31 (A.2) the doc-panel renders one
        // <OnlyOfficeEditor> per live tab; inactive tabs sit at
        // `position:absolute; left:-200vw; visibility:hidden` (and a
        // just-hidden one keeps its iframe for HIDDEN_EDITOR_RELEASE_MS). The
        // pre-31 e2e selector `iframe[src*="onlyoffice"]` could match
        // the iframe inside ANY live tab, including hidden ones, and
        // `.toBeVisible()` would intermittently bind to the wrong
        // mount. The active mount tags itself so tests can scope to
        // `getByTestId("active-onlyoffice-editor").locator('iframe')`.
        data-testid={isHidden ? undefined : "active-onlyoffice-editor"}
      >
        {!hideHeader && (
          <div className="px-3 py-1.5 border-b border-paper-parchment flex items-center gap-2 bg-paper-white flex-shrink-0">
            <span className="text-[12px] font-medium text-ink-dark truncate flex-1">
              {fileName}
            </span>
          </div>
        )}
        {/* Decks S4 — Moe is changing slides of this file: it is view-only until the change is in. */}
        {cfg?.moeEditing ? (
          <div
            data-testid="onlyoffice-moe-editing"
            role="status"
            className="flex-shrink-0 border-b border-paper-parchment bg-accent-amber/15 px-4 py-2 text-[12.5px] text-ink-dark"
          >
            {cfg.moeEditing}
          </div>
        ) : null}
        {cfg?.keptAside ? (
          <div
            data-testid="onlyoffice-kept-aside"
            role="status"
            className="flex-shrink-0 border-b border-paper-parchment bg-paper-white px-4 py-2 text-[12.5px] text-ink-dark"
          >
            {cfg.keptAside}
          </div>
        ) : null}
        <div className="flex-1 relative">
          <div id={containerId} className="absolute inset-0" />
          {loading && !isHidden && <OnlyOfficeLoadingSkeleton fileName={fileName} />}
          {/* Stale-key recovery failed. Ours, plain, and literally
              true: the document did change, we did try to reopen it,
              and reopening is the thing left to do. Takes precedence
              over the generic banner because it names the actual
              situation (and a failed config fetch during recovery sets
              both). */}
          {staleRecovery === "failed" ? (
            <div
              data-testid="onlyoffice-stale-version-notice"
              className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center px-6 bg-paper-cream"
            >
              <AlertCircle size={22} className="text-semantic-error" />
              <div className="text-[13px] font-medium text-ink-dark">
                This document changed while it was open
              </div>
              <div className="text-[11px] text-ink-light max-w-md">
                We couldn&apos;t reopen it automatically. Your saved changes are safe — reloading
                opens the latest version.
              </div>
              <button
                onClick={reloadAfterStaleFailure}
                className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] text-ink-dark border border-paper-parchment rounded-md hover:bg-paper-sand transition-colors duration-fast cursor-pointer"
              >
                <RefreshCw size={12} />
                Reload file
              </button>
            </div>
          ) : (
            error &&
            (() => {
              const words = viewerErrorWords(error);
              return (
                <div
                  data-testid="onlyoffice-load-error"
                  className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center px-6 bg-paper-cream"
                >
                  <AlertCircle size={22} className="text-semantic-error" />
                  <div className="text-[13px] font-medium text-ink-dark">{words.title}</div>
                  <div className="text-[11px] text-ink-light max-w-md">{words.hint}</div>
                  {words.retry && (
                    <button
                      onClick={reloadEditor}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] text-ink-dark border border-paper-parchment rounded-md hover:bg-paper-sand transition-colors duration-fast cursor-pointer"
                    >
                      <RefreshCw size={12} />
                      Retry
                    </button>
                  )}
                </div>
              );
            })()
          )}
        </div>
      </div>
    );
  }
);

/**
 * The ONLYOFFICE editor for one document. Mounts the real editor only
 * while its tab is shown (see `isHidden` and useMountedWhileShown); a
 * hidden tab holds a placeholder, and its forwarded ref is null.
 */
export const OnlyOfficeEditor = forwardRef<OnlyOfficeEditorHandle, OnlyOfficeEditorProps>(
  function OnlyOfficeEditor(props, forwardedRef) {
    const mounted = useMountedWhileShown(Boolean(props.isHidden));
    if (!mounted) {
      return (
        <div
          data-testid="onlyoffice-editor-unmounted"
          data-file-id={props.fileId}
          className="flex-1 bg-paper-cream"
        />
      );
    }
    return <MountedOnlyOfficeEditor ref={forwardedRef} {...props} />;
  }
);

/** Historic flag retained so pptx-viewer's legacy feature-gate render
 *  path continues to compile while Pass 30 is in flight. Post-migration
 *  OnlyOffice is always-on; callers should treat this as constant true. */
export const ONLYOFFICE_ENABLED = true;

/**
 * Sprint 12.6 (D2.3) — loading skeleton.
 *
 * Pre-12.6 the editor mount surface was a centered spinner that
 * sat blank for 10–30s on a cold open. Two reviewers flagged it
 * as feeling broken. The skeleton mimics the OnlyOffice ribbon +
 * page area silhouette so the user has a visual cue that the
 * editor is on its way, plus an elapsed-time counter that grows
 * progressively more concerned the longer it takes:
 *
 *   <  25s  → "Loading {fileName} — Ns"
 *   25–60s  → "This is taking longer than usual…"
 *   ≥ 60s   → "Still loading. If this persists, hard-refresh
 *             (Ctrl+Shift+R)."
 *
 * The skeleton clears the moment the parent's `loading` flag
 * goes false (which happens on DocsAPI's onDocumentReady).
 *
 * D1.1's versioned cache key cuts cold-load by ~90% on a re-open
 * of an unchanged doc, but the FIRST conversion still costs
 * 3–5s visible — the skeleton is the affordance for that window.
 */
function OnlyOfficeLoadingSkeleton({ fileName }: { fileName: string }) {
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setElapsedSec((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);

  const message =
    elapsedSec >= 60
      ? "Still loading. If this persists, hard-refresh (Ctrl+Shift+R)."
      : elapsedSec >= 25
        ? "This is taking longer than usual…"
        : `Loading ${fileName}${elapsedSec > 0 ? ` — ${elapsedSec}s` : "…"}`;

  return (
    <div
      data-testid="onlyoffice-loading-skeleton"
      data-elapsed-sec={elapsedSec}
      className="absolute inset-0 flex flex-col bg-paper-cream"
      role="status"
      aria-live="polite"
    >
      {/* Ribbon silhouette — 3 toolbar rows of shimmer pills */}
      <div className="flex-shrink-0 flex flex-col gap-1.5 px-4 py-2 border-b border-paper-parchment bg-paper-white">
        <div className="flex gap-2">
          {[60, 80, 60, 100, 80, 60].map((w, i) => (
            <div
              key={i}
              className="h-3.5 rounded-sm bg-paper-parchment animate-pulse"
              style={{ width: w }}
            />
          ))}
        </div>
        <div className="flex gap-2">
          {[40, 40, 60, 40, 80, 80, 40, 40].map((w, i) => (
            <div
              key={i}
              className="h-3 rounded-sm bg-paper-parchment animate-pulse"
              style={{ width: w }}
            />
          ))}
        </div>
      </div>

      {/* Page area — a centered "page" with shimmer text rows */}
      <div className="flex-1 flex justify-center overflow-hidden p-6">
        <div className="w-full max-w-[640px] bg-paper-white border border-paper-parchment rounded-sm shadow-elevation-1 p-10 flex flex-col gap-3">
          {[100, 90, 95, 85, 70, 100, 80, 92, 88].map((w, i) => (
            <div
              key={i}
              className="h-3 rounded-sm bg-paper-parchment animate-pulse"
              style={{ width: `${w}%` }}
            />
          ))}
        </div>
      </div>

      {/* Elapsed-time hint sits low so it doesn't dominate the
          skeleton's visual story but is easy to spot when the load
          drags on. */}
      <div className="flex-shrink-0 px-4 py-2 border-t border-paper-parchment bg-paper-white flex items-center gap-2 text-[11px] text-ink-light">
        <Loader2 size={12} className="animate-spin flex-shrink-0" />
        <span className="truncate">{message}</span>
      </div>
    </div>
  );
}
