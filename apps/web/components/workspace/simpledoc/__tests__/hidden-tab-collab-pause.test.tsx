// @vitest-environment jsdom

/**
 * A hidden browser tab hands its collaboration sockets back.
 *
 * The API caps a user at 12 collaboration connections and a page keeps
 * up to 4 live simple.doc editors, so three tabs of the app reach the
 * cap. Hidden tabs already lose sockets today by accident (server close
 * 4408 "Connection Timeout", because browsers throttle the keep-alive
 * in a background tab) and then take the slot straight back; this makes
 * it deliberate.
 *
 * These tests pin the two halves that matter: a socket is only given up
 * when there is nothing left to send, and a deliberate pause is never
 * mistaken for a failure — in particular it must not resurrect a
 * document the server refused for good (D24, `collab-auth.ts`).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  HIDDEN_TAB_DISCONNECT_MS,
  UNAUTHENTICATED_RECHECK_LIMIT,
  UNSYNCED_RECHECK_MS,
  useHiddenTabCollabPause,
  wakeSimpleDoc,
  type PausableCollabProvider,
} from "../use-hidden-tab-collab-pause";

interface FakeProvider extends PausableCollabProvider {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  hasUnsyncedChanges: boolean;
  isAuthenticated: boolean;
  authorizedScope: "read-write" | "readonly" | undefined;
}

/** Stands in for HocuspocusProvider: the members the hook reads. */
function fakeProvider(overrides: Partial<FakeProvider> = {}): FakeProvider {
  return {
    connect: vi.fn(() => Promise.resolve()),
    disconnect: vi.fn(),
    destroy: vi.fn(),
    hasUnsyncedChanges: false,
    isAuthenticated: true,
    authorizedScope: "read-write",
    ...overrides,
  };
}

/** Change the tab's state the way the browser does: value, then event. */
function setVisibility(state: "visible" | "hidden") {
  setVisibilityValue(state);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** Change it WITHOUT the event — a wake-from-sleep the hook missed. */
function setVisibilityValue(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** The hook's dev-only trace; silenced here, asserted in one test. */
let infoSpy: ReturnType<typeof vi.spyOn>;

function tracedEvents(): string[] {
  return infoSpy.mock.calls
    .filter(([tag]) => tag === "[collab-pause]")
    .map(([, payload]) => (payload as { event: string }).event);
}

beforeEach(() => {
  vi.useFakeTimers();
  setVisibilityValue("visible");
  infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  // This config has no `globals: true`, so Testing Library's automatic
  // cleanup never runs: without this, every hook rendered above stays
  // mounted, keeps its visibilitychange listener, and answers the next
  // test's tab changes.
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (window as { __collabPauseMs?: unknown }).__collabPauseMs;
});

describe("useHiddenTabCollabPause", () => {
  it("disconnects once per provider after five hidden minutes", () => {
    const providers = [fakeProvider(), fakeProvider(), fakeProvider(), fakeProvider()];
    for (const provider of providers) {
      renderHook(() => useHiddenTabCollabPause(provider));
    }

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);

    for (const provider of providers) {
      expect(provider.disconnect).toHaveBeenCalledTimes(1);
    }

    // A throttled timer can tick again long after it fired; the socket
    // is already gone and must not be "given up" a second time.
    advance(HIDDEN_TAB_DISCONNECT_MS * 3);
    for (const provider of providers) {
      expect(provider.disconnect).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps the Y.Doc and the editor: it pauses the transport, nothing else", () => {
    const provider = fakeProvider();
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);

    expect(provider.disconnect).toHaveBeenCalledTimes(1);
    expect(provider.destroy).not.toHaveBeenCalled();
  });

  it("does not disconnect a tab that comes back before the five minutes", () => {
    const provider = fakeProvider();
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS - 1_000);
    setVisibility("visible");
    advance(HIDDEN_TAB_DISCONNECT_MS * 2);

    expect(provider.disconnect).not.toHaveBeenCalled();
    // Nothing was paused, so nothing is reconnected either.
    expect(provider.connect).not.toHaveBeenCalled();
  });

  it("waits for unsynced changes to land before giving up the socket", () => {
    const provider = fakeProvider({ hasUnsyncedChanges: true });
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);
    expect(provider.disconnect).not.toHaveBeenCalled();

    // Still unacknowledged a re-check later: still connected.
    advance(UNSYNCED_RECHECK_MS);
    expect(provider.disconnect).not.toHaveBeenCalled();

    // A hidden tab receives no typing, so this settles quickly.
    provider.hasUnsyncedChanges = false;
    advance(UNSYNCED_RECHECK_MS);
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
  });

  it("reconnects on return, and only the socket it paused itself", () => {
    const provider = fakeProvider();
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);
    expect(provider.disconnect).toHaveBeenCalledTimes(1);

    setVisibility("visible");
    // `connect()` reopens the socket, and the provider asks its token
    // function again when it opens — an hour of idling must not come
    // back with an expired token.
    expect(provider.connect).toHaveBeenCalledTimes(1);

    // Returning twice does not stack reconnects.
    setVisibility("visible");
    expect(provider.connect).toHaveBeenCalledTimes(1);

    // And the cycle works again.
    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);
    expect(provider.disconnect).toHaveBeenCalledTimes(2);
    setVisibility("visible");
    expect(provider.connect).toHaveBeenCalledTimes(2);
  });

  it("gives up on a provider that never authenticates, and leaves no timer behind", () => {
    // D24: the server refused this document for good and the editor
    // already shut the provider down. Re-checking it until the tab
    // closes would be the retry storm that code exists to stop (315
    // refused connections in 28 minutes, 2026-09-19).
    const provider = fakeProvider({ isAuthenticated: false });
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);
    advance(UNSYNCED_RECHECK_MS * (UNAUTHENTICATED_RECHECK_LIMIT + 2));

    expect(tracedEvents().filter((e) => e === "retry-unauthenticated")).toHaveLength(
      UNAUTHENTICATED_RECHECK_LIMIT
    );
    expect(tracedEvents()).toContain("give-up-unauthenticated");
    expect(vi.getTimerCount()).toBe(0);

    advance(HIDDEN_TAB_DISCONNECT_MS * 2);
    expect(provider.disconnect).not.toHaveBeenCalled();

    setVisibility("visible");
    expect(provider.connect).not.toHaveBeenCalled();
  });

  it("waits out a provider that is merely between sockets", () => {
    // A hidden tab loses sockets on its own — 22% of production closes
    // are 4408 "Connection Timeout" — so "not authenticated" at the
    // five-minute mark usually means "back in a moment", and the tab
    // must not keep its slot for the rest of the hidden stretch.
    const provider = fakeProvider({ isAuthenticated: false });
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);
    expect(provider.disconnect).not.toHaveBeenCalled();

    provider.isAuthenticated = true;
    advance(UNSYNCED_RECHECK_MS);
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
  });

  it("starts each hidden stretch with a fresh budget of re-checks", () => {
    const provider = fakeProvider({ isAuthenticated: false });
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS + UNSYNCED_RECHECK_MS * UNAUTHENTICATED_RECHECK_LIMIT);
    expect(tracedEvents()).toContain("give-up-unauthenticated");

    setVisibility("visible");
    setVisibility("hidden");
    provider.isAuthenticated = true;
    advance(HIDDEN_TAB_DISCONNECT_MS);
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
  });

  it("does not wait for a read-only connection's changes, which are never acknowledged", () => {
    // The server answers a read-only connection's updates with
    // SyncStatus(false) (@hocuspocus/server 4.6.0), so
    // `unsyncedChanges` never returns to zero and waiting for it would
    // hold the socket for ever. Those edits were refused, not queued;
    // the Y.Doc and its IndexedDB cache keep them either way.
    const provider = fakeProvider({ hasUnsyncedChanges: true, authorizedScope: "readonly" });
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);

    expect(provider.disconnect).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reconciles when the timer fires late, after the tab is already back", () => {
    // Hidden-tab timers are throttled to ~1/min and a sleeping machine
    // can hold one for hours, so the timer may run when the analyst is
    // already looking at the tab. It must read the tab's state, not
    // trust when it was scheduled.
    const provider = fakeProvider();
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    setVisibilityValue("visible"); // no event — the wake-up we missed
    advance(HIDDEN_TAB_DISCONNECT_MS);

    expect(provider.disconnect).not.toHaveBeenCalled();
  });

  it("starts the clock for an editor mounted into an already-hidden tab", () => {
    // Opening a document then switching tabs before it mounts sends no
    // visibilitychange event to this hook.
    setVisibilityValue("hidden");
    const provider = fakeProvider();
    renderHook(() => useHiddenTabCollabPause(provider));

    advance(HIDDEN_TAB_DISCONNECT_MS);
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
  });

  it("stops listening when the editor unmounts", () => {
    const provider = fakeProvider();
    const { unmount } = renderHook(() => useHiddenTabCollabPause(provider));

    unmount();
    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS * 2);

    expect(provider.disconnect).not.toHaveBeenCalled();
  });

  it("traces every decision outside production, so a pause that never happens is visible", () => {
    // The two fields the hook turns on — `isAuthenticated` and
    // `hasUnsyncedChanges` — are invisible everywhere else on the page.
    // Without this trace, a tab that stayed connected gives no way to
    // tell "the timer never fired" from "it fired and bailed".
    const provider = fakeProvider();
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);
    setVisibility("visible");

    expect(tracedEvents()).toEqual(["schedule", "sweep", "disconnect", "resume"]);
    expect(infoSpy).toHaveBeenCalledWith("[collab-pause]", {
      event: "sweep",
      hidden: true,
      isAuthenticated: true,
      hasUnsyncedChanges: false,
      pausedByUs: false,
    });
  });

  it("honours the development delay override", () => {
    (window as { __collabPauseMs?: unknown }).__collabPauseMs = 10_000;
    const provider = fakeProvider();
    renderHook(() => useHiddenTabCollabPause(provider));

    setVisibility("hidden");
    advance(10_000);
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
  });

  it("does nothing until there is a provider to pause", () => {
    const { rerender } = renderHook(
      ({ provider }: { provider: FakeProvider | null }) => useHiddenTabCollabPause(provider),
      { initialProps: { provider: null as FakeProvider | null } }
    );

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);

    const provider = fakeProvider();
    rerender({ provider });
    advance(HIDDEN_TAB_DISCONNECT_MS);
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
  });

  // Staging, 13 Oct: a page used inside an embedded browser stayed "hidden" while the analyst worked in it, so the
  // paused socket never came back and Moe's filings showed only after a reload.
  it("says when it is paused, and any activity in the page brings the socket back", () => {
    const provider = fakeProvider();
    const { result } = renderHook(() => useHiddenTabCollabPause(provider, "doc-1"));
    expect(result.current).toBe(false);

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);
    expect(result.current).toBe(true);

    // A click while the page still reports hidden.
    act(() => {
      window.dispatchEvent(new Event("pointerdown"));
    });
    expect(provider.connect).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(false);

    // Still hidden: the clock starts again, and five idle minutes pause it again.
    advance(HIDDEN_TAB_DISCONNECT_MS);
    expect(provider.disconnect).toHaveBeenCalledTimes(2);
  });

  it("Moe filing into the document reconnects its editor, and only that one", () => {
    const mine = fakeProvider();
    const other = fakeProvider();
    renderHook(() => useHiddenTabCollabPause(mine, "doc-1"));
    renderHook(() => useHiddenTabCollabPause(other, "doc-2"));

    setVisibility("hidden");
    advance(HIDDEN_TAB_DISCONNECT_MS);

    act(() => wakeSimpleDoc("doc-1"));
    expect(mine.connect).toHaveBeenCalledTimes(1);
    expect(other.connect).not.toHaveBeenCalled();
  });
});
