import { apiFetch } from "../../lib/api";
import { useWorkspaceStore } from "../../lib/workspace-store";
import { useDocumentStore } from "../../lib/document-store";
import { maybeInterceptPdfLink } from "../../lib/pdf-link-intercept";
import { useCitationFocusStore } from "../../lib/citation-focus";
import { isPlainFileDoc } from "../../lib/plain-file";
import { toast } from "@simplesurface/ui";
import type { SourceData } from "./hooks/useSourceById";
import { replaceCachedSource } from "./hooks/useSourceById";

/**
 * Q16 — mint-on-click. Flip ON by setting
 * NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK=1 in the web build env. Read at
 * call time so tests can toggle it. Default OFF = today's behaviour
 * (any by-url miss opens a new tab).
 */
const isMintOnClickEnabled = (): boolean =>
  process.env.NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK === "1";

function openExternal(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}

function showInPane(workspaceId: string, row: SourceData): void {
  // Warm the per-source cache so the SourcePane mount resolves
  // synchronously instead of re-fetching the same row.
  replaceCachedSource(workspaceId, row);
  useWorkspaceStore.getState().setActiveSourceId(row.id);
}

/**
 * Open a source in the in-app SourcePane — the single source reader.
 *
 * Every source affordance in Moe (inline `[N]` citation markers, the
 * per-response source strip) routes through this ONE helper. We resolve the
 * URL to its `workspace_sources` row via the by-url endpoint and open it in
 * the SourcePane (`activeSourceId`, which the workspace shell renders).
 *
 * Chat-only research citations live in `moe_sources`, not `workspace_sources`,
 * so by-url 404s for them — historically that dropped the analyst into a new
 * tab (tenet 4 violation). Q16: on a 404 we mint the row (idempotent, via the
 * same `findOrCreateSourceByUrl` the canvas paste uses) and open it in-app. A
 * non-404 error, or a failed mint, surfaces a toast and THEN opens a new tab —
 * never a silent failure, never a dead click.
 */
/** Formats that open as a document tab (the sidebar's rule), plus plain files (CSV, TSV, JSON, text, markdown) that
 *  open in the read-only viewer; anything else opens in the document panel. */
const TABBABLE = new Set(["docx", "pptx", "xlsx", "pdf", "simpledoc"]);

/** A workspace file Moe read (document://<documentId>) opens as that document, the way the sidebar opens it. */
function openWorkspaceDocument(documentId: string, where: CitedPlace = {}): void {
  const doc = useDocumentStore.getState().docsById[documentId];
  if (!doc) {
    toast.error("That file is no longer in this workspace.");
    return;
  }
  // A PDF opens on the page the citation names, not page 1.
  if (where.page && doc.format === "pdf") {
    useCitationFocusStore.getState().requestPdfPage(doc.id, where.page);
  }
  if (TABBABLE.has(doc.format) || isPlainFileDoc(doc)) {
    useWorkspaceStore.getState().openTab(doc.id, doc.format);
  } else {
    useDocumentStore.getState().switchTo(doc.id);
    useWorkspaceStore.getState().setDocPanelOpen(true);
  }
}

/** Where in a source the citation points: a page (a PDF) and the passage's own words (a page of the web). */
export interface CitedPlace {
  page?: number;
  excerpt?: string;
}

export async function openSourceInPane(url: string, where: CitedPlace = {}): Promise<void> {
  if (url.startsWith("document://")) {
    openWorkspaceDocument(url.slice("document://".length), where);
    return;
  }

  // An image the analyst attached has no page to open in a tab: the pane shows the text Moe's image reader wrote
  // out from it. The mint is idempotent on the address, so no by-url lookup first.
  if (url.startsWith("attachment://")) {
    const workspaceId = useWorkspaceStore.getState().activeWorkspace?.id ?? null;
    if (!workspaceId) return;
    try {
      const row = await apiFetch<SourceData>(`/workspaces/${workspaceId}/sources`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      showInPane(workspaceId, row);
    } catch {
      toast.error("Couldn't open what Moe read from this image.");
    }
    return;
  }

  // Sprint 3 (Work Item A) — a direct-PDF link belongs in the workspace
  // PdfViewer (fetched + stored as a workspace document), NOT the web-page
  // SourcePane reader. This is the SHARED choke point for every source
  // affordance that routes here — inline [N] citation markers, the per-
  // response source strip, AND the in-run activity drawer — so all of them
  // get PDF interception from this one place rather than each call site
  // (the audit found chips + drawer had no PDF branch). `maybeInterceptPdfLink`
  // returns false for non-PDF urls (fall through to the normal pane flow) and,
  // for a PDF, owns the fetch→store→open-viewer flow plus its own honest error
  // toasts and new-tab fallback.
  if (await maybeInterceptPdfLink(url, where.page ? { page: where.page } : {})) return;

  // A page of the web opens with the cited passage marked (the reader takes this once it has drawn the page).
  if (where.excerpt) useCitationFocusStore.getState().requestPassage(url, where.excerpt);

  const workspaceId = useWorkspaceStore.getState().activeWorkspace?.id ?? null;
  if (!workspaceId) {
    openExternal(url);
    return;
  }

  try {
    const row = await apiFetch<SourceData>(
      `/workspaces/${workspaceId}/sources/by-url?url=${encodeURIComponent(url)}`
    );
    showInPane(workspaceId, row);
    return;
  } catch (err) {
    // Flag OFF → today's behaviour: any miss (404 / network / auth) opens a
    // new tab, silently.
    if (!isMintOnClickEnabled()) {
      openExternal(url);
      return;
    }

    const status = (err as { status?: number }).status;
    if (status === 404) {
      // The source exists only as a Moe-session source — mint it into the
      // workspace knowledge layer (idempotent on URL) so it opens in-app.
      try {
        const row = await apiFetch<SourceData>(`/workspaces/${workspaceId}/sources`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
        });
        showInPane(workspaceId, row);
        return;
      } catch {
        toast.error("Couldn't open this source in the panel — opening in a new tab.");
        openExternal(url);
        return;
      }
    }

    // Non-404 (auth / network) — surface it, then still get the analyst there.
    toast.error("Couldn't open this source in the panel — opening in a new tab.");
    openExternal(url);
  }
}
