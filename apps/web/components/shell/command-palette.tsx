"use client";

/**
 * Ctrl+K universal command palette.
 *
 * UX model:
 *   - Opening the palette with an empty query shows a short, stable
 *     quick-access surface: core actions, recent Moe chats, and a few
 *     workspaces.
 *   - Typing turns it into broader discovery across workspaces,
 *     files, canvas blocks, chats and lower-frequency commands.
 *     (Agents, persona forks and "Manage agents" are off while Studio is
 *     paused, launch B-1.)
 *
 * The quick actions are the shared commands list (commands.ts, surface "palette"): the opens run here, the asks put
 * their sentence in Moe's box. This is still a client-side palette over already-authorized stores/routes; search of
 * what is inside things is a server route (Slice B).
 *
 * Keyboard:
 *   Up / Down navigate, Enter selects, Esc closes.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Search,
  Layers,
  FileText,
  Globe,
  Moon,
  Plus,
  MessageSquare,
  Keyboard,
  Sparkles,
  Command as CommandIcon,
  Bookmark,
  Link as LinkIcon,
  Table as TableIcon,
} from "lucide-react";
import type { Workspace } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { isPlainFileDoc } from "@/lib/plain-file";
import { useDocumentStore } from "@/lib/document-store";
import { selectWorkspaceEntry, useSessionsStore } from "@/lib/sessions-store";
import { useWorkspaceSourcesLibrary } from "@/components/citation/hooks/useWorkspaceSourcesLibrary";
import type { SourceData } from "@/components/citation/hooks/useSourceById";
import { toast } from "@simplesurface/ui";
import { startBlankWorkspace } from "@/lib/workspace-actions";
import { HOME_FILE_COPY } from "@/lib/home/home-copy";
import { closeActiveDocTab, stepDocTab } from "@/lib/doc-tab-shortcuts";
import { COMMAND_COPY, PALETTE_COPY, askForBox, commandsFor, fillAsk } from "@simplesurface/shared";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  workspaces: Workspace[];
}

const GROUPS = PALETTE_COPY.groups;
type Group = (typeof GROUPS)[keyof typeof GROUPS];
/** Shown with an empty query: the short, stable quick-access surface. */
const SHOW_ON_OPEN: ReadonlySet<string> = new Set([
  "new_workspace",
  "open_moe",
  "open_history",
  "open_documents",
  "dark_mode",
]);
/** Commands that mean nothing outside a workspace. */
const IN_WORKSPACE_ONLY = (id: string) =>
  id !== "new_workspace" && id !== "dark_mode" && id !== "shortcuts";

interface PaletteItem {
  id: string;
  group: Group;
  label: string;
  sublabel?: string;
  keywords?: string[];
  showOnOpen?: boolean;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette({ open, onClose, workspaces }: CommandPaletteProps) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const blocks = useCanvasStore((s) => s.blocks);
  const workspaceId = useCanvasStore((s) => s.workspaceId);

  // Sprint 17.3 #3 — live document list for the active workspace.
  // useDocumentStore is the single source of truth for the doc panel,
  // so reading from it gives the palette live data: an upload that
  // just landed appears in Ctrl+K instantly.
  const docOrder = useDocumentStore((s) => s.docOrder);
  const docsById = useDocumentStore((s) => s.docsById);
  const { rows: savedSources } = useWorkspaceSourcesLibrary(
    open && workspaceId ? workspaceId : null
  );

  const currentRunId = useSessionsStore((s) => s.currentRunId);
  const deckTitle = useMemo(() => {
    const deck = docOrder.map((id) => docsById[id]).find((d) => d?.format === "pptx");
    return deck ? deck.title || "Untitled" : null;
  }, [docOrder, docsById]);
  const sessionsEntry = useSessionsStore((s) => selectWorkspaceEntry(s, workspaceId ?? null));
  const refreshSessions = useSessionsStore((s) => s.refreshSessions);

  // Focus input on open, reset state on close, kick off lazy loads
  useEffect(() => {
    if (open) {
      setQuery("");
      setCursor(0);
      requestAnimationFrame(() => inputRef.current?.focus());
      if (workspaceId) {
        const entry = useSessionsStore.getState().sessionsByWorkspace[workspaceId];
        const stale = !entry?.loadedAt || Date.now() - entry.loadedAt > 60_000;
        if (!entry?.loading && stale) {
          void refreshSessions(workspaceId);
        }
      }
    }
  }, [open, workspaceId, refreshSessions]);

  // Build the full searchable item list. The empty-query surface is
  // derived later from showOnOpen so it can stay intentionally small.
  const items: PaletteItem[] = useMemo(() => {
    const out: PaletteItem[] = [];

    for (const [index, ws] of workspaces.entries()) {
      out.push({
        id: `ws:${ws.id}`,
        group: GROUPS.workspaces,
        label: ws.name,
        sublabel: "Open workspace canvas",
        keywords: ["workspace", "canvas", "open", "switch"],
        showOnOpen: index < 4,
        icon: <Globe size={13} className="text-accent-amber" />,
        run: () => {
          router.push(`/workspace/${ws.id}`);
          onClose();
        },
      });
    }

    // Documents — only meaningful inside a workspace. For tabbable
    // formats (docx/pptx/xlsx/pdf) route through workspace-store.openTab
    // so the doc-tabs strip stays in sync with activeDocumentId. The
    // DocPanel orphan-heal effect catches drift defensively, but
    // emitting openTab here is the proper path and avoids the
    // one-frame "doc visible without tab" flicker that the heal
    // recovers from. Non-tabbable formats (image / other) fall back
    // to switchTo + setDocPanelOpen — those don't get tabs by design.
    for (const docId of docOrder) {
      const d = docsById[docId];
      if (!d) continue;
      const isTabbable =
        d.format === "docx" ||
        d.format === "pptx" ||
        d.format === "xlsx" ||
        d.format === "pdf" ||
        isPlainFileDoc(d);
      out.push({
        id: `doc:${d.id}`,
        group: GROUPS.files,
        label: d.title || "Untitled",
        sublabel: `${d.format.toUpperCase()} · ${formatBytes(d.sizeBytes)}`,
        keywords: ["document", "doc", d.format, "file", "open"],
        icon: <FileText size={13} className="text-ink-medium" />,
        run: () => {
          if (isTabbable) {
            useWorkspaceStore.getState().openTab(d.id, d.format);
          } else {
            useDocumentStore.getState().switchTo(d.id);
            useWorkspaceStore.getState().setDocPanelOpen(true);
          }
          onClose();
        },
      });
    }

    for (const source of savedSources) {
      const title = titleForSource(source);
      const url = urlForSource(source);
      out.push({
        id: `src:${source.id}`,
        group: GROUPS.sources,
        label: title,
        sublabel: sourceSublabel(source, url),
        keywords: ["source", "sources", "citation", "research", source.type, ...(url ? [url] : [])],
        icon: iconForSourceType(source.type),
        run: () => {
          useWorkspaceStore.getState().setActiveSourceId(source.id);
          onClose();
        },
      });
    }

    for (const b of blocks) {
      const title = titleForBlock(b);
      const preview = previewForBlock(b);
      if (!title && !preview) continue;
      out.push({
        id: `blk:${b.id}`,
        group: GROUPS.canvas,
        label: title || preview.slice(0, 64),
        sublabel: preview !== title ? preview.slice(0, 80) : undefined,
        keywords: ["canvas", "block", b.type, "open", "find"],
        icon: <Layers size={13} className="text-ink-medium" />,
        run: () => {
          const ws = useWorkspaceStore.getState();
          ws.setCanvasVisible(true);
          ws.setDocPanelOpen(false);
          useCanvasStore.getState().focusBlock(b.id);
          onClose();
        },
      });
    }

    for (const [index, run] of sessionsEntry.runs.entries()) {
      out.push({
        id: `run:${run.id}`,
        group: GROUPS.chats,
        label: run.title || "Untitled chat",
        sublabel: `Moe chat · ${statusLabel(run.status)} · ${run.message_count} ${plural(
          run.message_count,
          "message"
        )}`,
        keywords: ["moe", "chat", "history", "run", run.status],
        showOnOpen: index < 3,
        icon: <MessageSquare size={13} className="text-ink-medium" />,
        run: () => {
          useSessionsStore.getState().setCurrentRunId(run.id);
          const ws = useWorkspaceStore.getState();
          ws.setMoePanelTab("chat");
          if (!ws.moePanelOpen) ws.toggleMoePanel();
          onClose();
        },
      });
    }

    // Quick actions: the shared commands for this surface. An ask puts its sentence in Moe's box; an open runs here.
    const askMoe = (ask: string) => {
      const ws = useWorkspaceStore.getState();
      ws.setMoePanelTab("chat");
      ws.openMoeWithContext(
        { source: "workspace", label: "Workspace" },
        askForBox(fillAsk(ask, { deck: deckTitle ?? "" }))
      );
    };
    const opens: Record<string, () => void> = {
      new_workspace: () =>
        void startBlankWorkspace()
          .then((href) => router.push(href))
          .catch((err: unknown) =>
            toast(err instanceof Error ? err.message : HOME_FILE_COPY.createFailed)
          ),
      open_moe: () => {
        const ws = useWorkspaceStore.getState();
        ws.setMoePanelTab("chat");
        if (!ws.moePanelOpen) ws.toggleMoePanel();
      },
      open_history: () => {
        const ws = useWorkspaceStore.getState();
        ws.setMoePanelTab("history");
        if (!ws.moePanelOpen) ws.toggleMoePanel();
      },
      new_simpledoc: () => {
        void useDocumentStore.getState().createSimpleDoc("Untitled");
        useWorkspaceStore.getState().setDocPanelOpen(true);
      },
      open_documents: () => useWorkspaceStore.getState().setDocPanelOpen(true),
      open_canvas: () => useWorkspaceStore.getState().setCanvasVisible(true),
      open_data: () => {
        const ws = useWorkspaceStore.getState();
        if (!ws.dataPanelOpen) ws.toggleDataPanel();
      },
      open_sources: () => useWorkspaceStore.getState().setSourcePaneOpen(true),
      dark_mode: () => useWorkspaceStore.getState().toggleDarkMode(),
      shortcuts: () => {
        window.dispatchEvent(new Event("blitz:open-shortcuts-help"));
      },
      next_doc_tab: () => stepDocTab(1),
      prev_doc_tab: () => stepDocTab(-1),
      close_doc_tab: () => void closeActiveDocTab(),
    };
    const have = {
      thread: Boolean(currentRunId),
      deck: deckTitle !== null,
    };
    for (const cmd of commandsFor("palette", have)) {
      if (!workspaceId && IN_WORKSPACE_ONLY(cmd.id)) continue;
      const copy = COMMAND_COPY[cmd.id]!;
      out.push({
        id: `cmd:${cmd.id}`,
        group: GROUPS.quick,
        label: copy.label,
        sublabel: copy.hint,
        showOnOpen: SHOW_ON_OPEN.has(cmd.id),
        icon:
          cmd.id === "dark_mode" ? (
            <Moon size={13} className="text-ink-medium" />
          ) : cmd.id === "shortcuts" ? (
            <Keyboard size={13} className="text-ink-medium" />
          ) : cmd.kind === "ask" ? (
            <Sparkles size={13} className="text-ink-medium" />
          ) : (
            <Plus size={13} className="text-ink-medium" />
          ),
        run: () => {
          // Close first: an open can switch workspace or panels, an ask staged into Moe's box must not be undone by
          // the palette taking focus back.
          onClose();
          if (cmd.kind === "ask") askMoe(copy.ask!);
          else opens[cmd.id]?.();
        },
      });
    }

    return out;
  }, [
    workspaces,
    docOrder,
    docsById,
    savedSources,
    blocks,
    sessionsEntry.runs,
    workspaceId,
    currentRunId,
    deckTitle,
    router,
    onClose,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.filter((i) => i.showOnOpen);
    const terms = q.split(/\s+/).filter(Boolean);
    return items.filter((i) => {
      const haystack = [i.label, i.sublabel, ...(i.keywords ?? [])]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [items, query]);

  // Group filtered items for display. Order here drives display order.
  const grouped = useMemo(() => {
    const groups = Object.fromEntries(
      Object.values(GROUPS).map((g) => [g, [] as PaletteItem[]])
    ) as Record<Group, PaletteItem[]>;
    for (const item of filtered) {
      groups[item.group].push(item);
    }
    return groups;
  }, [filtered]);

  // Keep cursor within bounds when filter changes
  useEffect(() => {
    if (cursor >= filtered.length) setCursor(0);
  }, [filtered, cursor]);

  if (!open) return null;

  const totalItems = filtered.length;

  return (
    // Palette container — role=presentation so a11y lint doesn't
    // treat the wrapper as interactive. Keyboard handlers are on the
    // container (the input + list are inside and receive focus).
    <div
      role="presentation"
      className="fixed inset-0 z-[100] flex items-start justify-center pt-[18vh] px-4"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          if (totalItems === 0) return;
          setCursor((c) => Math.min(c + 1, totalItems - 1));
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (totalItems === 0) return;
          setCursor((c) => Math.max(c - 1, 0));
        } else if (e.key === "Enter") {
          e.preventDefault();
          const item = filtered[cursor];
          if (item) item.run();
        }
      }}
    >
      {/* Backdrop — button so click-to-close is semantically a button */}
      <button
        type="button"
        aria-label="Close command palette"
        onClick={onClose}
        className="absolute inset-0 bg-ink-black/30 backdrop-blur-[2px] cursor-default"
      />

      {/* Panel */}
      <div
        role="dialog"
        aria-label="Command palette"
        className="relative w-full max-w-xl bg-paper-white border border-paper-parchment rounded-lg shadow-elevation-2 overflow-hidden flex flex-col max-h-[60vh]"
      >
        <div className="flex items-center gap-2 px-3 py-2.5 border-b border-paper-parchment">
          <Search size={15} className="text-ink-light flex-shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setCursor(0);
            }}
            placeholder={PALETTE_COPY.placeholder}
            className="flex-1 bg-transparent outline-none text-[14px] text-ink-black placeholder:text-ink-light"
            aria-label="Command palette search"
          />
          <kbd className="font-mono text-[10px] text-ink-light bg-paper-sand px-1.5 py-px rounded-sm">
            Esc
          </kbd>
        </div>

        <div className="flex-1 overflow-y-auto py-1">
          {totalItems === 0 ? (
            <div className="px-4 py-8 text-center text-[13px] text-ink-light">
              <CommandIcon size={18} className="mx-auto mb-2 opacity-40" />
              No matches. Try a different query.
            </div>
          ) : (
            (Object.keys(grouped) as Group[])
              .filter((g) => grouped[g].length > 0)
              .map((groupKey) => (
                <div key={groupKey}>
                  <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-light">
                    {groupKey}
                  </div>
                  {grouped[groupKey].map((item) => {
                    const indexInFlat = filtered.indexOf(item);
                    const isActive = cursor === indexInFlat;
                    return (
                      <button
                        key={item.id}
                        onMouseEnter={() => setCursor(indexInFlat)}
                        onClick={item.run}
                        className={`w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors duration-fast cursor-pointer ${
                          isActive ? "bg-paper-sand" : "hover:bg-paper-sand/50"
                        }`}
                      >
                        <span className="flex-shrink-0">{item.icon}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px] text-ink-dark truncate">
                            {item.label}
                          </span>
                          {item.sublabel && (
                            <span className="block text-[11px] text-ink-light truncate">
                              {item.sublabel}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
          )}
        </div>

        <div className="flex items-center justify-between px-3 py-1.5 border-t border-paper-parchment text-[10px] text-ink-light">
          <span>
            <kbd className="font-mono bg-paper-sand px-1 rounded-sm">↑</kbd>{" "}
            <kbd className="font-mono bg-paper-sand px-1 rounded-sm">↓</kbd> navigate
          </span>
          <span>
            <kbd className="font-mono bg-paper-sand px-1 rounded-sm">Enter</kbd> select
          </span>
        </div>
      </div>
    </div>
  );
}

function iconForSourceType(type: string): React.ReactNode {
  switch (type) {
    case "web_url":
      return <LinkIcon size={13} className="text-ink-medium" />;
    case "pdf_region":
      return <FileText size={13} className="text-ink-medium" />;
    case "extracted_table":
      return <TableIcon size={13} className="text-ink-medium" />;
    default:
      return <Bookmark size={13} className="text-ink-medium" />;
  }
}

function titleForSource(row: SourceData): string {
  if (row.title && row.title.trim().length > 0) return row.title;
  const url = urlForSource(row);
  if (url) return url;
  return `${row.type.replace(/_/g, " ")} source`;
}

function urlForSource(row: SourceData): string | null {
  if (!row.reference || typeof row.reference !== "object") return null;
  const ref = row.reference as { url?: unknown };
  return typeof ref.url === "string" && ref.url.trim().length > 0 ? ref.url : null;
}

function sourceSublabel(row: SourceData, url: string | null): string {
  const kind = row.type.replace(/_/g, " ");
  return url ? `Saved source · ${kind} · ${url}` : `Saved source · ${kind}`;
}

function titleForBlock(b: { type: string; data?: unknown }): string {
  const d = b.data as Record<string, unknown> | undefined;
  if (b.type === "table") {
    return (d?.title as string) || "Table";
  }
  if (b.type === "file") {
    return (d?.fileName as string) || "File";
  }
  return "";
}

function previewForBlock(b: { type: string; data?: unknown }): string {
  const d = b.data as Record<string, unknown> | undefined;
  if (!d) return "";
  if (b.type === "note" || b.type === "text") {
    const content = typeof d.content === "string" ? d.content : "";
    return content
      .replace(/<[^>]*>/g, "")
      .trim()
      .slice(0, 120);
  }
  if (b.type === "table") {
    const cols = Array.isArray(d.columns) ? (d.columns as Array<{ name?: string }>) : [];
    return cols
      .map((c) => c.name)
      .filter(Boolean)
      .join(" · ");
  }
  return "";
}

function statusLabel(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function plural(count: number, word: string): string {
  return count === 1 ? word : `${word}s`;
}

/**
 * Compact byte formatter for document sublabels. Avoids a runtime
 * dep on a humanize lib; the palette only renders this for items
 * matching a typed query, so the perf cost is negligible.
 */
function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
