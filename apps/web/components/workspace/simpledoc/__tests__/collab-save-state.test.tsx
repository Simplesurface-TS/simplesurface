// @vitest-environment jsdom

/**
 * The editor says "Offline" only when it is true (staging stress test, 13 Oct: "Offline — changes saved on this
 * device" while the browser was online). A socket that closes and comes back, a retryable refusal and the hidden-tab
 * pause read calmly; the browser going offline, a server out of reach for OFFLINE_AFTER_MS, or a refusal the server
 * will only repeat read "Offline".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  OFFLINE_AFTER_MS,
  useCollabSaveState,
  type SaveStateProvider,
} from "../use-collab-save-state";
import { HIDDEN_TAB_DISCONNECT_MS, useHiddenTabCollabPause } from "../use-hidden-tab-collab-pause";

type Handler = (arg: never) => void;

function fakeProvider(synced = false) {
  const handlers = new Map<string, Set<Handler>>();
  const provider: SaveStateProvider & { emit(event: string, arg: unknown): void } = {
    synced,
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(fn as Handler);
    },
    off(event, fn) {
      handlers.get(event)?.delete(fn as Handler);
    },
    emit(event, arg) {
      act(() => handlers.get(event)?.forEach((fn) => fn(arg as never)));
    },
  };
  return provider;
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", { value: online, configurable: true });
  act(() => {
    window.dispatchEvent(new Event(online ? "online" : "offline"));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  vi.useRealTimers();
});

describe("useCollabSaveState", () => {
  it("a socket that closes and comes back never reads Offline", () => {
    const p = fakeProvider(true);
    const { result } = renderHook(() => useCollabSaveState(p, false));
    expect(result.current).toBe("saved");

    p.emit("status", { status: "disconnected" });
    expect(result.current).toBe("connecting");
    act(() => vi.advanceTimersByTime(OFFLINE_AFTER_MS - 1000));
    p.emit("status", { status: "connected" });
    p.emit("synced", undefined);
    act(() => vi.advanceTimersByTime(OFFLINE_AFTER_MS));
    expect(result.current).toBe("saved");
  });

  it("reads Offline once the server stays out of reach", () => {
    const p = fakeProvider(true);
    const { result } = renderHook(() => useCollabSaveState(p, false));
    p.emit("status", { status: "disconnected" });
    act(() => vi.advanceTimersByTime(OFFLINE_AFTER_MS));
    expect(result.current).toBe("offline");
  });

  it("reads Offline at once when the browser is offline, and recovers when it is back", () => {
    const p = fakeProvider(true);
    const { result } = renderHook(() => useCollabSaveState(p, false));
    setOnline(false);
    expect(result.current).toBe("offline");
    setOnline(true);
    p.emit("status", { status: "connected" });
    p.emit("synced", undefined);
    expect(result.current).toBe("saved");
  });

  it("a cap refusal is retried calmly; a refusal for good reads Offline at once", () => {
    const p = fakeProvider(true);
    const { result } = renderHook(() => useCollabSaveState(p, false));
    p.emit("authenticationFailed", { reason: "too_many_connections" });
    expect(result.current).toBe("connecting");
    p.emit("authenticationFailed", { reason: "forbidden" });
    expect(result.current).toBe("offline");
  });

  it("a socket the hidden-tab pause handed back reads Saved", () => {
    const p = fakeProvider(true);
    const { result, rerender } = renderHook(({ paused }) => useCollabSaveState(p, paused), {
      initialProps: { paused: false },
    });
    rerender({ paused: true });
    p.emit("status", { status: "disconnected" });
    act(() => vi.advanceTimersByTime(OFFLINE_AFTER_MS * 4));
    expect(result.current).toBe("saved");
    // Back from the pause: reconnecting, never a flash of "Offline".
    rerender({ paused: false });
    expect(result.current).toBe("connecting");
  });

  it("a tab hidden for hours wakes on return, reconnects and never reads Offline", () => {
    // Both hooks as the editor wires them, on one provider that closes and reopens its socket like Hocuspocus does.
    vi.spyOn(console, "info").mockImplementation(() => {});
    const p = Object.assign(fakeProvider(true), {
      hasUnsyncedChanges: false,
      isAuthenticated: true,
      authorizedScope: "read-write" as const,
      disconnect: vi.fn(() => p.emit("status", { status: "disconnected" })),
      connect: vi.fn(() => {
        p.emit("status", { status: "connecting" });
        return Promise.resolve();
      }),
    });
    const seen: string[] = [];
    const { result } = renderHook(() => {
      const paused = useHiddenTabCollabPause(p, "doc-1");
      const state = useCollabSaveState(p, paused);
      seen.push(state);
      return { paused, state };
    });
    expect(result.current.state).toBe("saved");

    setVisibility("hidden");
    // The pause, then far past the Offline grace: three hours hidden. (Two steps, so React renders the pause between
    // them, as a browser does long before a throttled background timer runs again.)
    act(() => vi.advanceTimersByTime(HIDDEN_TAB_DISCONNECT_MS));
    act(() => vi.advanceTimersByTime(3 * 60 * 60_000));
    expect(p.disconnect).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual({ paused: true, state: "saved" });

    setVisibility("visible");
    expect(p.connect).toHaveBeenCalledTimes(1);
    expect(result.current.paused).toBe(false);
    expect(result.current.state).toBe("connecting");

    // The socket comes back a few seconds later and re-syncs.
    act(() => vi.advanceTimersByTime(3_000));
    p.emit("status", { status: "connected" });
    p.emit("synced", undefined);
    act(() => vi.advanceTimersByTime(OFFLINE_AFTER_MS * 4));
    expect(result.current.state).toBe("saved");
    expect(seen).not.toContain("offline");
    vi.restoreAllMocks();
  });
});

/** A message as the provider's "message" event hands it over: the document's name, the type, then its fields. */
function message(...fields: number[]) {
  const queue = [...fields];
  return {
    message: {
      readVarString: () => "doc-1",
      readVarUint: () => {
        const next = queue.shift();
        if (next === undefined) throw new Error("end of message");
        return next;
      },
    },
  };
}
/** The server's SyncStatus (type 8): 0 = not applied, 1 = applied. */
const NOT_APPLIED = () => message(8, 0);
const APPLIED = () => message(8, 1);

describe("useCollabSaveState — an edit the server refused (live, 17 Nov)", () => {
  it("says Not saved instead of spinning Saving… for ever", () => {
    const p = fakeProvider(true);
    const { result } = renderHook(() => useCollabSaveState(p, false));
    p.emit("unsyncedChanges", { number: 1 });
    expect(result.current).toBe("saving");
    p.emit("message", NOT_APPLIED());
    expect(result.current).toBe("refused");
  });

  it("an applied answer, or any other message, is not a refusal", () => {
    const p = fakeProvider(true);
    const { result } = renderHook(() => useCollabSaveState(p, false));
    p.emit("message", APPLIED());
    p.emit("message", message(2, 2));
    expect(result.current).toBe("saved");
  });

  it("stays Not saved when a re-open syncs (the refused words are still only on this device)", () => {
    const p = fakeProvider(true);
    const { result } = renderHook(() => useCollabSaveState(p, false));
    p.emit("message", NOT_APPLIED());
    p.emit("authenticated", { scope: "readonly" });
    p.emit("synced", undefined);
    p.emit("unsyncedChanges", { number: 0 });
    expect(result.current).toBe("refused");
  });

  it("outranks the hidden-tab pause", () => {
    const p = fakeProvider(true);
    const { result } = renderHook(() => useCollabSaveState(p, true));
    p.emit("message", NOT_APPLIED());
    expect(result.current).toBe("refused");
  });

  it("clears once the server takes this browser's changes again (the person checked it out)", () => {
    const p = fakeProvider(true);
    const { result } = renderHook(() => useCollabSaveState(p, false));
    p.emit("message", NOT_APPLIED());
    p.emit("authenticated", { scope: "read-write" });
    p.emit("synced", undefined);
    expect(result.current).toBe("saved");
  });

  it("a new provider (the changes discarded) starts with nothing refused", () => {
    const first = fakeProvider(true);
    const { result, rerender } = renderHook(({ p }) => useCollabSaveState(p, false), {
      initialProps: { p: first },
    });
    first.emit("message", NOT_APPLIED());
    expect(result.current).toBe("refused");
    rerender({ p: fakeProvider(true) });
    expect(result.current).toBe("saved");
  });
});
