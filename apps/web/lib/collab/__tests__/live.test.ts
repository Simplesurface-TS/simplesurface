// @vitest-environment jsdom

/**
 * K5 — the canvas, live (lib/collab/live.ts): who is here from the presence states, which edits flash, and what the
 * connection does with what arrives (a fake HocuspocusProvider stands in for the socket; the two-client test against
 * the real server is apps/api/src/routes/collab/__tests__/canvas-live-ws.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  CANVAS_LIVE_MAP,
  type CanvasLiveEntry,
  type SharedBlockEntry,
} from "@simplesurface/shared";

interface FakeConfig {
  url: string;
  name: string;
  document: Y.Doc;
  onSynced: (p: { state: boolean }) => void;
  onStatus: (p: { status: string }) => void;
  onAuthenticationFailed: (p: { reason: string }) => void;
  onAwarenessChange: () => void;
}
const made: Array<{ config: FakeConfig; destroyed: boolean; local: unknown[] }> = [];
vi.mock("@hocuspocus/provider", () => ({
  HocuspocusProvider: class {
    configuration: { websocketProvider: { webSocket: { readyState: number } } } = {
      websocketProvider: { webSocket: { readyState: 1 } },
    };
    isAuthenticated = true;
    record: { config: FakeConfig; destroyed: boolean; local: unknown[] };
    states = new Map<number, unknown>();
    awareness = {
      getStates: () => this.states,
      setLocalState: (s: unknown) => this.record.local.push(s),
    };
    constructor(config: FakeConfig) {
      this.record = { config, destroyed: false, local: [] };
      made.push(this.record);
    }
    destroy() {
      this.record.destroyed = true;
    }
    detach() {}
    attach() {}
  },
}));
vi.mock("@/lib/api", () => ({
  API_URL: "https://api.test",
  apiFetch: vi.fn(),
  getActiveClerkToken: async () => "tok",
}));

import {
  flashTargets,
  openCanvasLive,
  presentUsers,
  useCanvasLiveStore,
  FLASH_MS,
  POLL_MS,
  POLL_MAX_MS,
} from "../live";
import { useSharedStore } from "../shared";
import { useCanvasStore } from "@/lib/canvas-store";

const entry = (blockId: string, version: number, authorId = "u-priya"): SharedBlockEntry =>
  ({
    blockId,
    authorId,
    authorName: authorId === "u-priya" ? "Priya" : "Rahul",
    authorHere: true,
    block: { id: blockId } as SharedBlockEntry["block"],
    links: [],
    version,
    sharedAt: "2026-10-29T00:00:00.000Z",
    updatedAt: "2026-10-29T00:00:00.000Z",
  }) as SharedBlockEntry;

describe("presentUsers", () => {
  it("one avatar per person, whatever their devices; empty and foreign states ignored", () => {
    const states = new Map<number, unknown>([
      [1, { user: "u-priya" }],
      [2, { user: "u-priya" }],
      [3, { user: "u-rahul" }],
      [4, {}],
      [5, { user: 42 }],
    ]);
    expect(presentUsers(states)).toEqual(["u-priya", "u-rahul"]);
  });
});

describe("flashTargets", () => {
  const base = {
    before: new Map([
      ["b1", 2],
      ["b2", 1],
    ]),
    blocks: [entry("b1", 3), entry("b2", 1), entry("b3", 4)],
    onCanvas: ["b1", "b2", "b3"],
    me: "u-arjun",
  };
  it("someone else's block on my canvas whose version went up flashes with its author's name", () => {
    expect(flashTargets({ ...base, edits: new Map([["b1", "u-priya"]]) })).toEqual([
      { blockId: "b1", name: "Priya" },
    ]);
  });
  it("not my own edit, not a block off my canvas, not one with no newer version, not one I hadn't seen", () => {
    expect(flashTargets({ ...base, me: "u-priya", edits: new Map([["b1", "u-priya"]]) })).toEqual(
      []
    );
    expect(
      flashTargets({ ...base, onCanvas: ["b2"], edits: new Map([["b1", "u-priya"]]) })
    ).toEqual([]);
    expect(flashTargets({ ...base, edits: new Map([["b2", "u-priya"]]) })).toEqual([]);
    expect(flashTargets({ ...base, edits: new Map([["b3", "u-priya"]]) })).toEqual([]);
  });
});

describe("openCanvasLive", () => {
  let refresh: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.useFakeTimers();
    made.length = 0;
    refresh = vi.fn(async () => {
      useSharedStore.setState({ blocks: [entry("b1", 3)] });
    });
    useSharedStore.setState({
      workspaceId: "ws-1",
      blocks: [entry("b1", 2)],
      me: { id: "u-arjun", name: "Arjun", role: "editor" },
      refresh: refresh as unknown as () => Promise<void>,
    });
    useCanvasStore.setState({ foreignIds: ["b1"], me: "u-arjun" });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens the workspace's document read-only by name, and reads the list on every sync", async () => {
    const close = openCanvasLive("ws-1");
    const { config } = made[0]!;
    expect(config.url).toBe("wss://api.test/collab/canvas/ws-1");
    expect(config.name).toBe("canvas:ws-1");
    config.onSynced({ state: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(useCanvasLiveStore.getState().mode).toBe("live");
    close();
    expect(made[0]!.destroyed).toBe(true);
    expect(useCanvasLiveStore.getState().mode).toBe("off");
  });

  it("an edit that arrives updates the block in place and flashes 'Priya edited' for a few seconds", async () => {
    const close = openCanvasLive("ws-1");
    const { config } = made[0]!;
    // What the server's direct connection writes reaches this document.
    const server = new Y.Doc();
    server.getMap<CanvasLiveEntry>(CANVAS_LIVE_MAP).set("b1", {
      op: "edit",
      v: 3,
      by: "u-priya",
      at: "2026-10-29T10:00:00.000Z",
    });
    Y.applyUpdate(config.document, Y.encodeStateAsUpdate(server));
    await vi.advanceTimersByTimeAsync(300);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(useCanvasLiveStore.getState().flash).toEqual({ b1: "Priya" });
    await vi.advanceTimersByTimeAsync(FLASH_MS);
    expect(useCanvasLiveStore.getState().flash).toEqual({});
    close();
  });

  it("says who is here on every new socket, twice (the server takes the newer of its two)", () => {
    const close = openCanvasLive("ws-1");
    const rec = made[0]!;
    rec.config.onStatus({ status: "connected" });
    expect(rec.local).toEqual([{ user: "u-arjun" }, { user: "u-arjun" }]);
    close();
  });

  it("socket down: reads the list every POLL_MS while the tab is visible, and stops once synced again", async () => {
    const close = openCanvasLive("ws-1");
    const { config } = made[0]!;
    config.onStatus({ status: "disconnected" });
    expect(useCanvasLiveStore.getState().mode).toBe("poll");
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    config.onSynced({ state: true });
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    // The one read on sync; the poll has stopped.
    expect(refresh).toHaveBeenCalledTimes(2);
    close();
  });

  it("socket down for long: the reads back off from POLL_MS to POLL_MAX_MS, and a hidden tab reads nothing", async () => {
    const close = openCanvasLive("ws-1");
    const { config } = made[0]!;
    config.onStatus({ status: "disconnected" });
    // 10 s, 20 s, 40 s, then every 60 s.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(POLL_MS * 4);
    expect(refresh).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(POLL_MAX_MS);
    expect(refresh).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(POLL_MAX_MS);
    expect(refresh).toHaveBeenCalledTimes(5);
    // Ten minutes down costs 4 + 9 reads, not 60.
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await vi.advanceTimersByTimeAsync(POLL_MAX_MS * 3);
    expect(refresh).toHaveBeenCalledTimes(5);
    hidden.mockRestore();
    // Back up: the poll stops, and the next drop starts at POLL_MS again.
    config.onSynced({ state: true });
    expect(refresh).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(300);
    expect(refresh).toHaveBeenCalledTimes(6);
    config.onStatus({ status: "disconnected" });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(7);
    close();
  });

  it("refused for good (no longer a member): stops asking", () => {
    const close = openCanvasLive("ws-1");
    const rec = made[0]!;
    rec.config.onAuthenticationFailed({ reason: "forbidden" });
    expect(rec.destroyed).toBe(true);
    expect(useCanvasLiveStore.getState().mode).toBe("off");
    close();
  });
});
