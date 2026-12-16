// Sprint 8 — sessions store contract tests.
//
// Exercises the pieces the moe-prompt component depends on:
//   - setCurrentRunId toggles the multi-turn sessionId.
//   - refreshSessions + loadMoreSessions populate the cache.
//   - deleteSession removes from cache optimistically + confirms
//     with the API.
//   - upsertSession prepends new rows (run:started optimism).
//
// Run under the node environment so it stays fast; the panel
// render tests (sessions-panel.test.tsx) cover the jsdom-bound
// interactions.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerClerkTokenGetter } from "../api";
import {
  clearFreshMoeChat,
  historyListRuns,
  markFreshMoeChat,
  preferFreshMoeChat,
  selectWorkspaceEntry,
  useSessionsStore,
} from "../sessions-store";
import type { SessionSummary } from "../sessions-api";

const WS = "ws-store-test";

function run(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: overrides.id ?? "r",
    title: overrides.title ?? "t",
    status: "completed",
    started_at: new Date().toISOString(),
    last_message_at: new Date().toISOString(),
    ended_at: null,
    total_credits_billed: 0,
    spent_usd: 0,
    fallback_used: false,
    stop_reason: null,
    message_count: 1,
    source_count: 0,
    has_plan: false,
    last_persisted_frame_id: null,
    ...overrides,
  };
}

function mockFetchJson(body: unknown, status = 200) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })
  );
}

beforeEach(() => {
  // @ts-expect-error jsdom-free attachment — `getActiveClerkToken`
  // short-circuits when `typeof window === "undefined"`.
  globalThis.window = globalThis;
  // Registered token getter so apiFetch resolves a token.
  registerClerkTokenGetter(async () => "test-token");
  useSessionsStore.setState({
    currentRunId: null,
    panelOpen: true,
    sessionsByWorkspace: {},
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("sessions store", () => {
  it("setCurrentRunId toggles the threaded sessionId", () => {
    expect(useSessionsStore.getState().currentRunId).toBeNull();
    useSessionsStore.getState().setCurrentRunId("run-a");
    expect(useSessionsStore.getState().currentRunId).toBe("run-a");
    useSessionsStore.getState().setCurrentRunId(null);
    expect(useSessionsStore.getState().currentRunId).toBeNull();
  });

  it("refreshSessions populates the cache and marks exhausted when < page size", async () => {
    mockFetchJson({ runs: [run({ id: "r1" }), run({ id: "r2" })], limit: 20, offset: 0 });
    await useSessionsStore.getState().refreshSessions(WS);
    const entry = selectWorkspaceEntry(useSessionsStore.getState(), WS);
    expect(entry.runs.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(entry.exhausted).toBe(true);
    expect(entry.loading).toBe(false);
    expect(entry.error).toBeNull();
  });

  it("loadMoreSessions appends without duplicates", async () => {
    const firstPage = Array.from({ length: 20 }, (_, i) => run({ id: `r${i}` }));
    const secondPage = [run({ id: "r19" }), run({ id: "r20" }), run({ id: "r21" })];
    let callIdx = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      const body =
        callIdx === 0
          ? { runs: firstPage, limit: 20, offset: 0 }
          : { runs: secondPage, limit: 20, offset: 20 };
      callIdx += 1;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    await useSessionsStore.getState().refreshSessions(WS);
    // Before loadMore: 20 rows, NOT exhausted (full page).
    expect(selectWorkspaceEntry(useSessionsStore.getState(), WS).runs).toHaveLength(20);
    expect(selectWorkspaceEntry(useSessionsStore.getState(), WS).exhausted).toBe(false);

    await useSessionsStore.getState().loadMoreSessions(WS);
    const entry = selectWorkspaceEntry(useSessionsStore.getState(), WS);
    // `r19` already existed → dedup. `r20` + `r21` appended.
    expect(entry.runs.map((r) => r.id).slice(-3)).toEqual(["r19", "r20", "r21"]);
    expect(entry.runs).toHaveLength(22);
    expect(entry.exhausted).toBe(true);
  });

  it("upsertSession prepends a new run (newest-first)", () => {
    useSessionsStore.setState({
      sessionsByWorkspace: {
        [WS]: {
          runs: [run({ id: "old" })],
          exhausted: true,
          loading: false,
          loadedAt: Date.now(),
          error: null,
        },
      },
    });
    useSessionsStore.getState().upsertSession(WS, run({ id: "new" }));
    expect(selectWorkspaceEntry(useSessionsStore.getState(), WS).runs.map((r) => r.id)).toEqual([
      "new",
      "old",
    ]);
  });

  it("upsertSession updates an existing row in place", () => {
    useSessionsStore.setState({
      sessionsByWorkspace: {
        [WS]: {
          runs: [run({ id: "r1", title: "old title" })],
          exhausted: true,
          loading: false,
          loadedAt: Date.now(),
          error: null,
        },
      },
    });
    useSessionsStore.getState().upsertSession(WS, run({ id: "r1", title: "new title" }));
    const entry = selectWorkspaceEntry(useSessionsStore.getState(), WS);
    expect(entry.runs).toHaveLength(1);
    expect(entry.runs[0].title).toBe("new title");
  });

  it("deleteSession removes optimistically and calls DELETE on the API", async () => {
    useSessionsStore.setState({
      sessionsByWorkspace: {
        [WS]: {
          runs: [run({ id: "keep" }), run({ id: "gone" })],
          exhausted: true,
          loading: false,
          loadedAt: Date.now(),
          error: null,
        },
      },
    });
    const spy = mockFetchJson({ deleted: true });
    await useSessionsStore.getState().deleteSession(WS, "gone");
    expect(selectWorkspaceEntry(useSessionsStore.getState(), WS).runs.map((r) => r.id)).toEqual([
      "keep",
    ]);
    // The DELETE request MUST use method: "DELETE".
    const call = spy.mock.calls[0] as [string, RequestInit | undefined];
    expect(call[1]?.method).toBe("DELETE");
  });

  it("deleteSession rolls back when the API fails", async () => {
    useSessionsStore.setState({
      sessionsByWorkspace: {
        [WS]: {
          runs: [run({ id: "gone" })],
          exhausted: true,
          loading: false,
          loadedAt: Date.now(),
          error: null,
        },
      },
    });
    mockFetchJson({ error: "boom" }, 500);
    await expect(useSessionsStore.getState().deleteSession(WS, "gone")).rejects.toThrow();
    const entry = selectWorkspaceEntry(useSessionsStore.getState(), WS);
    expect(entry.runs.map((r) => r.id)).toEqual(["gone"]);
    expect(entry.error).toBeTruthy();
  });

  it("deleteSession clears currentRunId if the deleted row was the active one", async () => {
    useSessionsStore.setState({
      currentRunId: "active",
      sessionsByWorkspace: {
        [WS]: {
          runs: [run({ id: "active" })],
          exhausted: true,
          loading: false,
          loadedAt: Date.now(),
          error: null,
        },
      },
    });
    mockFetchJson({ deleted: true });
    await useSessionsStore.getState().deleteSession(WS, "active");
    expect(useSessionsStore.getState().currentRunId).toBeNull();
  });
});

describe("empty New chat (no History until first message)", () => {
  const memory = new Map<string, string>();

  beforeEach(() => {
    memory.clear();
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => memory.get(k) ?? null,
        setItem: (k: string, v: string) => {
          memory.set(k, v);
        },
        removeItem: (k: string) => {
          memory.delete(k);
        },
      },
    });
  });

  afterEach(() => {
    clearFreshMoeChat(WS);
  });

  it("historyListRuns hides zero-message chats unless open or still running", () => {
    const empty = run({ id: "empty", message_count: 0, status: "completed" });
    const saved = run({ id: "saved", message_count: 2 });
    const running = run({ id: "live", message_count: 0, status: "running" });
    expect(historyListRuns([empty, saved, running], null).map((r) => r.id)).toEqual([
      "saved",
      "live",
    ]);
    expect(historyListRuns([empty, saved], "empty").map((r) => r.id)).toEqual(["empty", "saved"]);
  });

  it("markFreshMoeChat survives across a 'reload' so auto-resume can leave the empty welcome", () => {
    expect(preferFreshMoeChat(WS)).toBe(false);
    markFreshMoeChat(WS);
    expect(preferFreshMoeChat(WS)).toBe(true);
    clearFreshMoeChat(WS);
    expect(preferFreshMoeChat(WS)).toBe(false);
  });
});
