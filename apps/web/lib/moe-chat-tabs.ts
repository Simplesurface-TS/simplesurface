"use client";

/**
 * Moe's chat tabs: the chats a person has open in the Moe panel, one tab each, in one row (components/workspace/
 * moe-chat-tabs.tsx). A tab is a way back to a chat, not the chat: closing one never deletes anything.
 *
 * - The active tab is the chat on screen (sessions-store's currentRunId for this workspace). Whenever that names a
 *   chat with no tab (a History pick, the palette, a fresh chat's first send), it gets one at the end.
 * - A new, unsent chat has no id yet, so it is not stored: while no chat is on screen the row shows one "New chat"
 *   tab at the end, and it becomes that chat's tab once the first message is sent.
 * - At most MAX_TABS; past that the least recently used tab that is not on screen goes.
 *
 * Kept per person per workspace in localStorage, read and written inside try/catch like every other per-person UI
 * choice (lib/bar-panels.ts). Storage blocked or unreadable: the row holds just the chat on screen.
 */

import { create } from "zustand";

export const MAX_TABS = 8;

export interface ChatTab {
  /** The chat's run id. */
  id: string;
  /** Its title when last seen, so the tab is named before History has loaded. */
  title: string;
  /** Last time it was on screen (ms): the least recent goes first when the row is full. */
  usedAt: number;
}

const keyFor = (userId: string, workspaceId: string) =>
  `blitz:moe-chat-tabs-v1:${userId}:${workspaceId}`;

function readTabs(userId: string | null, workspaceId: string): ChatTab[] {
  if (!userId || typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(keyFor(userId, workspaceId));
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(v)) return [];
    const seen = new Set<string>();
    const tabs: ChatTab[] = [];
    for (const t of v) {
      if (!t || typeof t !== "object") continue;
      const { id, title, usedAt } = t as Partial<ChatTab>;
      if (typeof id !== "string" || !id || seen.has(id)) continue;
      seen.add(id);
      tabs.push({
        id,
        title: typeof title === "string" ? title : "",
        usedAt: typeof usedAt === "number" ? usedAt : 0,
      });
    }
    return tabs.slice(-MAX_TABS);
  } catch {
    return [];
  }
}

function writeTabs(userId: string | null, workspaceId: string, tabs: ChatTab[]) {
  if (!userId || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(keyFor(userId, workspaceId), JSON.stringify(tabs));
  } catch {
    // Storage blocked (a private window): the tabs hold for this visit only.
  }
}

/** `id` on screen: touched if it has a tab, else added at the end; the row trimmed to MAX_TABS. */
export function withActive(tabs: ChatTab[], id: string, title: string, now: number): ChatTab[] {
  const at = tabs.findIndex((t) => t.id === id);
  const next =
    at >= 0
      ? tabs.map((t, i) => (i === at ? { ...t, usedAt: now, title: title || t.title } : t))
      : [...tabs, { id, title, usedAt: now }];
  return trim(next, id);
}

/** Drop the least recently used tabs (never `keep`) until the row fits. */
export function trim(tabs: ChatTab[], keep: string | null, max = MAX_TABS): ChatTab[] {
  let next = tabs;
  while (next.length > max) {
    let lru = -1;
    next.forEach((t, i) => {
      if (t.id === keep) return;
      if (lru < 0 || t.usedAt < next[lru].usedAt) lru = i;
    });
    if (lru < 0) break;
    next = next.filter((_, i) => i !== lru);
  }
  return next;
}

/** The tab to show when `closing` goes: the most recently used of the others, or null for a new chat. */
export function nextAfterClose(tabs: ChatTab[], closing: string): string | null {
  let best: ChatTab | null = null;
  for (const t of tabs) {
    if (t.id === closing) continue;
    if (!best || t.usedAt > best.usedAt) best = t;
  }
  return best?.id ?? null;
}

interface ChatTabsState {
  /** Whose tabs are loaded: `${userId}:${workspaceId}`. */
  scope: string | null;
  userId: string | null;
  workspaceId: string | null;
  tabs: ChatTab[];
  /** Moe is answering in the chat on screen (set by the chat): no new tab, and its tab cannot close, meanwhile. */
  streaming: boolean;
  load: (userId: string | null, workspaceId: string) => void;
  activate: (id: string, title: string) => void;
  rename: (id: string, title: string) => void;
  close: (id: string) => void;
  setStreaming: (streaming: boolean) => void;
}

export const useMoeChatTabs = create<ChatTabsState>()((set, get) => {
  const save = (tabs: ChatTab[]) => {
    const { userId, workspaceId } = get();
    set({ tabs });
    if (workspaceId) writeTabs(userId, workspaceId, tabs);
  };
  return {
    scope: null,
    userId: null,
    workspaceId: null,
    tabs: [],
    streaming: false,
    load: (userId, workspaceId) => {
      const scope = `${userId ?? ""}:${workspaceId}`;
      if (get().scope === scope) return;
      set({ scope, userId, workspaceId, tabs: readTabs(userId, workspaceId) });
    },
    activate: (id, title) => save(withActive(get().tabs, id, title, Date.now())),
    rename: (id, title) => {
      const { tabs } = get();
      if (!title || !tabs.some((t) => t.id === id && t.title !== title)) return;
      save(tabs.map((t) => (t.id === id ? { ...t, title } : t)));
    },
    close: (id) => save(get().tabs.filter((t) => t.id !== id)),
    setStreaming: (streaming) => {
      if (get().streaming !== streaming) set({ streaming });
    },
  };
});
