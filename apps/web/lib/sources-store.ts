"use client";

/**
 * Sources store — Sprint 12.5b (Day 2.1) post-redesign.
 *
 * Pre-12.5b this store carried `panelOpen` / `panelWidth` /
 * `togglePanel` / `setPanelOpen` / `setPanelWidth` to drive the
 * standalone right-rail Sources panel (later collapsed into the
 * Moe-embedded section). Sprint 12.5b retired the dedicated sources
 * surface entirely — sources now appear as an inline strip below
 * each Moe response that used web search. The strip reads from this
 * store directly via session id + builds a per-response display
 * number map; no panel-state needed.
 *
 * What this store still owns:
 *   - sessions: Record<sessionId, { sources, citations }> — the
 *     SSE-merged + DB-fetched cache that the inline strip reads.
 *   - activeSessionId: which Moe runId is currently visible.
 *   - filterArtifactId / filterArtifactType: the "focus on this
 *     block's sources" filter the canvas block-sources-badge sets.
 *     Still used post-redesign for cross-referencing block sources
 *     to the inline strip (the badge highlights matching chips).
 *   - searchQuery: free-text filter, retained but currently unused
 *     post-redesign — flagged for removal in 12.5b.X if no caller
 *     reads it after Sprint 13 lands.
 *
 * What this store no longer owns (deleted in 12.5b Day 2.1):
 *   - panelOpen / panelWidth + their persistence (localStorage
 *     keys `blitz:sources-panel-open` and `blitz:sources-panel-width`
 *     are now unused; old saved values are dropped silently — they
 *     just sit orphaned in users' localStorage until cleared by
 *     other means).
 *   - togglePanel / setPanelOpen / setPanelWidth setters.
 *   - SOURCES_PANEL_DEFAULT/MIN/MAX_WIDTH constants — moved to dead
 *     code as nothing references them post-redesign.
 *
 * Session id here is the Moe `runId`. Sources are persisted server-
 * side (`moe_sources` table) so this store is a read-through cache;
 * reloading the page refetches, no provenance loss.
 */

import { create } from "zustand";
import type { SessionCitation, SessionSource } from "./sources-api";
import { fetchSessionCitations, fetchSessionSources } from "./sources-api";

interface SessionEntry {
  sources: SessionSource[];
  citations: SessionCitation[];
  /** Last fetch time (ms since epoch); used for staleness triage. */
  loadedAt: number | null;
  /** Set to true while a fetch is in-flight; lets components render loading state. */
  loading: boolean;
}

interface SourcesState {
  /** Keyed by session id (Moe runId). */
  sessions: Record<string, SessionEntry>;
  /** Which session the inline strip is showing. Null = empty state. */
  activeSessionId: string | null;
  /**
   * When set, callsites highlight rows whose citations point at
   * `artifactId` and de-emphasize every other row. Click a block's
   * N-sources badge to set; clear by clicking the same badge again.
   * Survived the Day 2.1 redesign because the canvas-side badge
   * still uses it to cross-reference block-attached sources.
   */
  filterArtifactId: string | null;
  filterArtifactType: string | null;
  /** User free-text filter on title/url/excerpt. Currently unused
   *  post-redesign; flagged for deletion if no caller reads it. */
  searchQuery: string;

  setActiveSession: (sessionId: string | null) => void;
  /** Fire-and-forget fetch of sources + citations for the given session. */
  loadSession: (workspaceId: string, sessionId: string) => Promise<void>;
  /**
   * Merge freshly-emitted sources into the cache in ONE store update. Called from the SSE onToolCall(web_search)
   * path so the panel updates live before the next DB fetch; one update for the whole batch, so every chip that
   * reads the store renders once, not once per source. De-dupes on source_id.
   */
  addSources: (sessionId: string, sources: SessionSource[]) => void;
  /** Append one citation edge the client just POSTed. */
  addCitations: (sessionId: string, citations: SessionCitation[]) => void;
  setArtifactFilter: (artifactType: string | null, artifactId: string | null) => void;
  clearArtifactFilter: () => void;
  setSearchQuery: (q: string) => void;
}

function emptyEntry(): SessionEntry {
  return { sources: [], citations: [], loadedAt: null, loading: false };
}

/**
 * Sprint 10.2 — stable empty-entry reference used by `selectSessionEntry`.
 *
 * The selector used to call `emptyEntry()` on every hit, allocating a
 * fresh `{ sources: [], citations: [], loadedAt: null, loading: false }`
 * object each time. That broke Zustand's contract with React's
 * `useSyncExternalStore`:
 *
 *   > The `getSnapshot` function MUST return a cached value when the
 *   > store has not changed. Returning a new object on every call
 *   > causes React to perceive an ever-changing snapshot, which
 *   > re-renders the component, which calls `getSnapshot` again,
 *   > which returns yet another new object — an infinite loop that
 *   > React aborts with error #185 ("Maximum update depth exceeded").
 *
 * Using a shared frozen singleton is the correct fix — every selector
 * call for an empty session now returns the same reference.
 *
 * Writers (loadSession / addSources / addCitations) still go through
 * the non-shared `emptyEntry()` factory because they need a mutable
 * seed to spread onto.
 */
const EMPTY_ENTRY: SessionEntry = Object.freeze(emptyEntry()) as SessionEntry;

export const useSourcesStore = create<SourcesState>()((set, get) => ({
  sessions: {},
  activeSessionId: null,
  filterArtifactId: null,
  filterArtifactType: null,
  searchQuery: "",

  setActiveSession: (sessionId) => set({ activeSessionId: sessionId }),

  loadSession: async (workspaceId, sessionId) => {
    const cur = get().sessions[sessionId];
    if (cur?.loading) return; // Dedupe in-flight loads.
    set((s) => ({
      sessions: {
        ...s.sessions,
        [sessionId]: { ...(cur ?? emptyEntry()), loading: true },
      },
    }));
    try {
      const [sources, citations] = await Promise.all([
        fetchSessionSources(workspaceId, sessionId),
        fetchSessionCitations(workspaceId, sessionId),
      ]);
      set((s) => ({
        sessions: {
          ...s.sessions,
          [sessionId]: {
            sources,
            citations,
            loadedAt: Date.now(),
            loading: false,
          },
        },
      }));
    } catch (err) {
      console.error("[sources-store] loadSession failed", err);
      set((s) => ({
        sessions: {
          ...s.sessions,
          [sessionId]: { ...(s.sessions[sessionId] ?? emptyEntry()), loading: false },
        },
      }));
    }
  },

  addSources: (sessionId, sources) =>
    set((s) => {
      const entry = s.sessions[sessionId] ?? emptyEntry();
      // Dedupe on source_id — SSE may emit the same source twice if
      // the orchestrator buffers + replays. The id field is the
      // database UUID and is also unique once persisted; we key on
      // source_id because SSE emits before the DB write completes.
      const seen = new Set(entry.sources.map((existing) => existing.source_id));
      const fresh = sources.filter((src) =>
        seen.has(src.source_id) ? false : (seen.add(src.source_id), true)
      );
      if (fresh.length === 0) return s;
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: { ...entry, sources: [...entry.sources, ...fresh] },
        },
      };
    }),

  addCitations: (sessionId, citations) =>
    set((s) => {
      const entry = s.sessions[sessionId] ?? emptyEntry();
      const existingIds = new Set(entry.citations.map((c) => c.id));
      const fresh = citations.filter((c) => !existingIds.has(c.id));
      if (fresh.length === 0) return s;
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: { ...entry, citations: [...entry.citations, ...fresh] },
        },
      };
    }),

  setArtifactFilter: (artifactType, artifactId) =>
    set({ filterArtifactType: artifactType, filterArtifactId: artifactId }),
  clearArtifactFilter: () => set({ filterArtifactType: null, filterArtifactId: null }),

  setSearchQuery: (q) => set({ searchQuery: q }),
}));

/**
 * Selector for a session's entry. Returns the shared empty singleton
 * when the session isn't in the cache yet so React's snapshot
 * compare can short-circuit re-renders. See EMPTY_ENTRY above.
 */
export function selectSessionEntry(s: SourcesState, sessionId: string | null): SessionEntry {
  if (!sessionId) return EMPTY_ENTRY;
  return s.sessions[sessionId] ?? EMPTY_ENTRY;
}
