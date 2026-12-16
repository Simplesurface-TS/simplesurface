"use client";

/**
 * Moe's one header row: a tab per open chat, "+" for a new chat, the History button and the panel's close. It replaced
 * the "Chat | History" strip and the row under it (Moe's name and tagline, "Watch on bench", "+ New chat").
 *
 * - A tab is labelled with the chat's title (truncated; the whole title on hover). The active one is the chat on
 *   screen. Its × closes the tab only; the chat stays in History.
 * - "+" starts a new chat in a new tab. The clock opens History; picking a chat there opens it as a tab, or switches
 *   to its tab.
 * - Platform admins get a small "More" menu with "Watch on bench" (this chat's newest run on the Moe bench).
 * - The tabs scroll sideways when the panel is narrow. Which are open is kept per person per workspace
 *   (lib/moe-chat-tabs.ts).
 *
 * While Moe is answering, "+" waits and the answering chat's tab cannot close: one chat streams at a time, and the chat
 * already holds a pick made meanwhile until the answer is done (moe-prompt.tsx).
 */

import { useEffect, useRef } from "react";
import { useAuth } from "@clerk/nextjs";
import { History, MoreHorizontal, Plus, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@simplesurface/ui";
import { CloseButton } from "@/components/ui/close-button";
import { IconButton, iconPx } from "@/components/ui/icon-button";
import { useCollabViewOnly } from "@/components/collab/team";
import { useIsPlatformAdmin } from "@/lib/use-is-platform-admin";
import { watchOnBenchHref } from "@/lib/moe-bench-relay";
import { nextAfterClose, useMoeChatTabs } from "@/lib/moe-chat-tabs";
import { useSessionsStore } from "@/lib/sessions-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

const NEW_CHAT = "New chat";
const UNTITLED = "Untitled chat";

export function MoeChatTabs({
  workspaceId,
  closeLabel,
  onClose,
}: {
  workspaceId: string;
  closeLabel: string;
  onClose?: () => void;
}) {
  const { userId } = useAuth();
  const current = useSessionsStore((s) =>
    s.currentRunWorkspaceId === workspaceId ? s.currentRunId : null
  );
  const runs = useSessionsStore((s) => s.sessionsByWorkspace[workspaceId]?.runs);
  const tabs = useMoeChatTabs((s) => s.tabs);
  const loaded = useMoeChatTabs((s) => s.scope === `${userId ?? ""}:${workspaceId}`);
  const streaming = useMoeChatTabs((s) => s.streaming);
  const historyOpen = useWorkspaceStore((s) => s.moePanelTab === "history");
  const setMoePanelTab = useWorkspaceStore((s) => s.setMoePanelTab);
  const viewOnly = useCollabViewOnly();
  const isAdmin = useIsPlatformAdmin();

  useEffect(() => {
    useMoeChatTabs.getState().load(userId ?? null, workspaceId);
  }, [userId, workspaceId]);

  const titleOf = (id: string) => runs?.find((r) => r.id === id)?.title ?? "";

  // The chat on screen always has a tab (and is the most recently used).
  const currentTitle = current ? titleOf(current) : "";
  useEffect(() => {
    if (!loaded || !current) return;
    useMoeChatTabs.getState().activate(current, currentTitle);
  }, [loaded, current, currentTitle]);

  // Titles follow History (a new chat is named after its first question once the server has named it).
  useEffect(() => {
    if (!runs) return;
    const { tabs: open, rename } = useMoeChatTabs.getState();
    for (const t of open) {
      const title = runs.find((r) => r.id === t.id)?.title;
      if (title) rename(t.id, title);
    }
  }, [runs]);

  // The active tab scrolls into view when it changes.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current?.querySelector<HTMLElement>("[aria-selected='true']");
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [current, tabs.length]);

  const open = (id: string | null) => {
    if (id) useSessionsStore.getState().openThread(id, workspaceId);
    else useSessionsStore.getState().setCurrentRunId(null, workspaceId);
    setMoePanelTab("chat");
  };

  const close = (id: string) => {
    const { tabs: before, close: drop } = useMoeChatTabs.getState();
    drop(id);
    if (id === current) open(nextAfterClose(before, id));
  };

  // The unsent new chat has no id, so no stored tab: it shows at the end while it is on screen.
  const shown = tabs.map((t) => ({ id: t.id as string | null, title: titleOf(t.id) || t.title }));
  if (!current) shown.push({ id: null, title: "" });

  const benchHref = isAdmin && current ? watchOnBenchHref(current) : null;

  return (
    <div
      data-testid="moe-chat-tabs"
      className="flex h-9 shrink-0 items-center border-b border-paper-parchment bg-paper-cream pl-1.5 pr-1.5"
    >
      <span id="moe-panel-title" className="sr-only">
        Moe
      </span>
      <div
        ref={scroller}
        role="tablist"
        aria-labelledby="moe-panel-title"
        data-testid="moe-chat-tabs-list"
        data-no-scrollbar
        className="flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden scroll-px-2"
      >
        {shown.map((tab) => {
          const isActive = !historyOpen && tab.id === current;
          const label = tab.id ? tab.title || UNTITLED : NEW_CHAT;
          // A lone new chat has nothing to close to; the chat Moe is answering in stays open until it is done.
          const closable = tab.id ? !(streaming && tab.id === current) : shown.length > 1;
          return (
            <div
              key={tab.id ?? "new"}
              role="tab"
              tabIndex={0}
              aria-selected={isActive}
              title={label}
              data-testid={tab.id ? `moe-chat-tab-${tab.id}` : "moe-chat-tab-new"}
              onClick={() => open(tab.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  open(tab.id);
                }
              }}
              className={[
                // Tabs share the width (as the document tabs do) down to a floor, then the row scrolls; the active
                // one keeps a readable title.
                "group relative flex h-7 cursor-pointer items-center gap-1 rounded-md pl-2.5 pr-1 text-[12px] font-medium",
                isActive
                  ? "flex-[0_1_auto] min-w-[110px] max-w-[180px] bg-paper-sand text-ink-dark"
                  : "flex-[1_1_140px] min-w-[72px] max-w-[160px] text-ink-medium hover:bg-paper-sand hover:text-ink-dark",
              ].join(" ")}
            >
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {closable ? (
                <button
                  type="button"
                  aria-label={`Close tab ${label}`}
                  title="Close tab (the chat stays in History)"
                  data-testid={tab.id ? `moe-chat-tab-close-${tab.id}` : "moe-chat-tab-close-new"}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (tab.id) close(tab.id);
                    else open(nextAfterClose(tabs, ""));
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                  className={[
                    "flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-ink-light hover:bg-paper-parchment hover:text-ink-dark focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30",
                    isActive ? "" : "opacity-0 group-hover:opacity-100",
                  ].join(" ")}
                >
                  <X size={10} aria-hidden />
                </button>
              ) : (
                <span className="w-1" aria-hidden />
              )}
            </div>
          );
        })}
      </div>
      {viewOnly ? null : (
        <IconButton
          aria-label="New chat"
          tooltip="Start a new chat"
          size="sm"
          data-testid="moe-chat-tabs-new"
          disabled={streaming}
          onClick={() => open(null)}
          className="ml-1 shrink-0"
        >
          <Plus size={iconPx("sm")} />
        </IconButton>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-1">
        <IconButton
          aria-label="History"
          size="sm"
          aria-pressed={historyOpen}
          data-testid="moe-chat-tabs-history"
          onClick={() => setMoePanelTab(historyOpen ? "chat" : "history")}
          className={historyOpen ? "bg-paper-sand text-ink-dark" : undefined}
        >
          <History size={iconPx("sm")} />
        </IconButton>
        {benchHref ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton aria-label="More" size="sm" data-testid="moe-chat-tabs-more">
                <MoreHorizontal size={iconPx("sm")} />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild>
                <a
                  href={benchHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="moe-header-watch-bench"
                  title="Open this chat's latest run on the Moe bench (admins only)"
                >
                  Watch on bench
                </a>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <div data-testid="moe-panel-close-wrapper" className="flex items-center">
          <CloseButton label={closeLabel} onClick={onClose} />
        </div>
      </div>
    </div>
  );
}
