// @vitest-environment jsdom

/**
 * Collaboration S3 — the room stays live and recovers (lib/collab/live.ts, people.ts, membership.ts). A fake
 * HocuspocusProvider stands in for the socket, as in live.test.ts; the real delivery of a `people` pointer from the
 * People route to a second socket is apps/api/src/routes/collab/__tests__/canvas-live-ws.test.ts.
 *
 *   - a `people` pointer re-reads People and the workspace list, a `leases` pointer the check-outs; what the first sync
 *     brings reads nothing; several together make one read of each;
 *   - a reconnect re-reads People and the check-outs, and who is here is rebuilt with no awareness change; while live
 *     it is worked out again every HERE_MS;
 *   - a socket down for RECONNECT_MS on a visible tab is opened again;
 *   - refused for good plus a 403 on the workspace marks it removed (the page goes Home); a 200 does not;
 *   - the owner's People failing twice is asked again later, and the live canvas then opens; People refused with a
 *     404 drops the old list and asks the workspace.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { CANVAS_ROOM_MAP, type CanvasRoomEntry } from "@simplesurface/shared";

interface FakeConfig {
  url: string;
  name: string;
  document: Y.Doc;
  onSynced: (p: { state: boolean }) => void;
  onStatus: (p: { status: string }) => void;
  onAuthenticationFailed: (p: { reason: string }) => void;
  onAwarenessChange: () => void;
}
interface FakeRecord {
  config: FakeConfig;
  destroyed: boolean;
  /** What the connection was asked to do: "detach", "attach", "disconnect", "connect". */
  calls: string[];
  /** The presence states the provider holds now. */
  states: Map<number, unknown>;
  socket: { readyState: number };
}
const made: FakeRecord[] = [];
vi.mock("@hocuspocus/provider", () => ({
  HocuspocusProvider: class {
    configuration: { websocketProvider: { webSocket: { readyState: number } } };
    isAuthenticated = true;
    record: FakeRecord;
    awareness = {
      getStates: () => this.record.states,
      setLocalState: () => {},
    };
    constructor(config: FakeConfig) {
      this.record = {
        config,
        destroyed: false,
        calls: [],
        states: new Map(),
        socket: { readyState: 1 },
      };
      this.configuration = { websocketProvider: { webSocket: this.record.socket } };
      made.push(this.record);
    }
    destroy() {
      this.record.destroyed = true;
    }
    detach() {
      this.record.calls.push("detach");
    }
    attach() {
      this.record.calls.push("attach");
    }
    disconnect() {
      this.record.calls.push("disconnect");
    }
    connect() {
      this.record.calls.push("connect");
      return Promise.resolve();
    }
  },
}));
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({
  API_URL: "https://api.test",
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  getActiveClerkToken: async () => "tok",
}));

import {
  HERE_MS,
  POLL_MAX_MS,
  POLL_MS,
  RECONNECT_MS,
  openCanvasLive,
  useCanvasLive,
  useCanvasLiveStore,
} from "../live";
import { useSharedStore } from "../shared";
import { useLeaseStore } from "../leases";
import {
  expectToLeave,
  resetMembershipForTests,
  suspectRemoved,
  useMembershipStore,
} from "../membership";
import {
  PEOPLE_RETRY_MS,
  resetPeopleRetryForTests,
  useCollabTeam,
  usePeopleStore,
} from "../people";
import { REAL_PEOPLE, collabSwitch, peopleOf } from "./collab-test-utils";
import { useCanvasStore } from "@/lib/canvas-store";
import { useCommandsStore } from "@/lib/commands-store";

const realPeopleLoad = usePeopleStore.getState().load;
const realLeasesLoad = useLeaseStore.getState().load;
const realListRefresh = useCommandsStore.getState().invalidateWorkspaces;

/** Write a room entry the way the server's direct connection does, into this page's document. */
function serverRoomWrite(doc: Y.Doc, key: "people" | "leases", v: number) {
  const server = new Y.Doc();
  Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
  server
    .getMap<CanvasRoomEntry>(CANVAS_ROOM_MAP)
    .set(key, { v, by: "u-priya", at: "2026-11-03T10:00:00.000Z" });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
}

const refusedWith = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

beforeEach(() => {
  vi.useFakeTimers();
  made.length = 0;
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(undefined);
  resetMembershipForTests();
  resetPeopleRetryForTests();
  useSharedStore.setState({
    workspaceId: "ws-1",
    blocks: [],
    me: { id: "u-arjun", name: "Arjun", role: "editor" },
    refresh: vi.fn(async () => {}) as unknown as () => Promise<void>,
  });
  useCanvasStore.setState({ foreignIds: [], me: "u-arjun" });
});
afterEach(() => {
  cleanup();
  usePeopleStore.setState({ load: realPeopleLoad, byWorkspace: {} });
  useLeaseStore.setState({ load: realLeasesLoad, byWorkspace: {} });
  useCommandsStore.setState({ invalidateWorkspaces: realListRefresh });
  collabSwitch(false);
  vi.useRealTimers();
});

describe("the room pointer and recovery", () => {
  let peopleLoad: ReturnType<typeof vi.fn>;
  let leasesLoad: ReturnType<typeof vi.fn>;
  let listRefresh: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    peopleLoad = vi.fn(async () => {});
    leasesLoad = vi.fn(async () => {});
    listRefresh = vi.fn(async () => {});
    usePeopleStore.setState({ load: peopleLoad as unknown as (id: string) => Promise<void> });
    useLeaseStore.setState({
      byWorkspace: {
        "ws-1": {
          status: "ok",
          data: { me: "u-arjun", team: true, lockHours: 6, leases: [] },
        },
      },
      load: leasesLoad as unknown as (id: string) => Promise<void>,
    });
    useCommandsStore.setState({
      invalidateWorkspaces: listRefresh as unknown as () => Promise<void>,
    });
  });

  it("a people pointer re-reads People and the workspace list; a leases pointer the check-outs", async () => {
    const close = openCanvasLive("ws-1");
    const { config } = made[0]!;
    config.onSynced({ state: true });
    await vi.advanceTimersByTimeAsync(300);
    // The first sync is the page's own load: People and the check-outs were just read by the page itself.
    expect(peopleLoad).not.toHaveBeenCalled();
    expect(leasesLoad).not.toHaveBeenCalled();

    serverRoomWrite(config.document, "people", 1);
    await vi.advanceTimersByTimeAsync(300);
    expect(peopleLoad).toHaveBeenCalledTimes(1);
    expect(peopleLoad).toHaveBeenCalledWith("ws-1");
    expect(listRefresh).toHaveBeenCalledTimes(1);
    expect(leasesLoad).not.toHaveBeenCalled();

    serverRoomWrite(config.document, "leases", 1);
    await vi.advanceTimersByTimeAsync(300);
    expect(leasesLoad).toHaveBeenCalledTimes(1);
    expect(leasesLoad).toHaveBeenCalledWith("ws-1");
    expect(peopleLoad).toHaveBeenCalledTimes(1);

    // Several arriving together: one read of each.
    serverRoomWrite(config.document, "people", 2);
    serverRoomWrite(config.document, "leases", 2);
    serverRoomWrite(config.document, "people", 3);
    await vi.advanceTimersByTimeAsync(300);
    expect(peopleLoad).toHaveBeenCalledTimes(2);
    expect(leasesLoad).toHaveBeenCalledTimes(2);
    close();
  });

  it("what the first sync brings (the room as it was before this page) reads nothing", async () => {
    const close = openCanvasLive("ws-1");
    const { config } = made[0]!;
    serverRoomWrite(config.document, "people", 7);
    serverRoomWrite(config.document, "leases", 4);
    config.onSynced({ state: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(peopleLoad).not.toHaveBeenCalled();
    expect(leasesLoad).not.toHaveBeenCalled();
    close();
  });

  it("a leases pointer reads nothing while nothing on the page shows the check-outs", async () => {
    useLeaseStore.setState({ byWorkspace: {} });
    const close = openCanvasLive("ws-1");
    const { config } = made[0]!;
    config.onSynced({ state: true });
    serverRoomWrite(config.document, "leases", 1);
    await vi.advanceTimersByTimeAsync(300);
    expect(leasesLoad).not.toHaveBeenCalled();
    close();
  });

  it("a reconnect re-reads People and the check-outs, and who is here is rebuilt with no awareness change", async () => {
    const close = openCanvasLive("ws-1");
    const rec = made[0]!;
    rec.states.set(1, { user: "u-arjun" });
    rec.states.set(2, { user: "u-priya" });
    rec.config.onSynced({ state: true });
    expect(useCanvasLiveStore.getState().here).toEqual(["u-arjun", "u-priya"]);

    // Down: poll mode empties who is here (nobody can know while it is down).
    rec.config.onStatus({ status: "disconnected" });
    expect(useCanvasLiveStore.getState().here).toEqual([]);
    // Back: the states as they stand now, with no awareness event at all.
    rec.states.set(3, { user: "u-rahul" });
    rec.config.onSynced({ state: true });
    expect(useCanvasLiveStore.getState().here).toEqual(["u-arjun", "u-priya", "u-rahul"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(peopleLoad).toHaveBeenCalledTimes(1);
    expect(leasesLoad).toHaveBeenCalledTimes(1);
    expect(listRefresh).toHaveBeenCalledTimes(1);
    close();
  });

  it("while live, who is here is worked out again every HERE_MS, with no calls", async () => {
    const close = openCanvasLive("ws-1");
    const rec = made[0]!;
    rec.states.set(1, { user: "u-arjun" });
    rec.config.onSynced({ state: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(useCanvasLiveStore.getState().here).toEqual(["u-arjun"]);
    apiFetch.mockClear();
    rec.states.set(2, { user: "u-priya" });
    await vi.advanceTimersByTimeAsync(HERE_MS);
    expect(useCanvasLiveStore.getState().here).toEqual(["u-arjun", "u-priya"]);
    rec.states.delete(2);
    await vi.advanceTimersByTimeAsync(HERE_MS);
    expect(useCanvasLiveStore.getState().here).toEqual(["u-arjun"]);
    expect(apiFetch).not.toHaveBeenCalled();
    close();
  });

  it("down for RECONNECT_MS on a visible tab: the socket is opened again", async () => {
    const close = openCanvasLive("ws-1");
    const rec = made[0]!;
    rec.socket.readyState = 3; // closed
    rec.config.onStatus({ status: "disconnected" });
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - POLL_MS);
    expect(rec.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(POLL_MAX_MS * 2);
    expect(rec.calls).toEqual(["disconnect", "connect"]);
    close();
  });

  it("a socket that is up but whose sign-in was refused for a passing reason asks for the document again", async () => {
    const close = openCanvasLive("ws-1");
    const rec = made[0]!;
    rec.config.onAuthenticationFailed({ reason: "permission-denied" });
    expect(useCanvasLiveStore.getState().mode).toBe("poll");
    await vi.advanceTimersByTimeAsync(RECONNECT_MS + POLL_MAX_MS);
    expect(rec.calls.slice(0, 2)).toEqual(["detach", "attach"]);
    close();
  });

  it("refused for good, and the workspace answers 403: removed (the page goes Home)", async () => {
    apiFetch.mockRejectedValue(refusedWith(403));
    const close = openCanvasLive("ws-1");
    made[0]!.config.onAuthenticationFailed({ reason: "forbidden" });
    await vi.advanceTimersByTimeAsync(0);
    expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1");
    expect(useMembershipStore.getState().removed).toBe("ws-1");
    close();
  });

  it("refused for good, but the workspace still opens (a busy or a 200 proves nothing): not removed", async () => {
    apiFetch.mockResolvedValue({ id: "ws-1" });
    const close = openCanvasLive("ws-1");
    made[0]!.config.onAuthenticationFailed({ reason: "forbidden" });
    await vi.advanceTimersByTimeAsync(0);
    expect(useMembershipStore.getState().removed).toBeNull();
    close();
  });
});

describe("People that failed to load", () => {
  /** The workspace page's two lines: who is in, and the live canvas while a second person is. */
  function Room() {
    const team = useCollabTeam();
    useCanvasLive(team ? "ws-1" : null);
    return null;
  }

  it("the owner's People fails twice: it is asked again later, and the live canvas then opens", async () => {
    // The list counts invites only for the owner, so the owner waits on People for `team`.
    collabSwitch(true, "team", "owner");
    let fail = true;
    apiFetch.mockImplementation((path: string) => {
      if (path === "/workspaces/ws-1/people")
        return fail ? Promise.reject(refusedWith(500)) : Promise.resolve(peopleOf("u-priya"));
      return Promise.resolve(undefined);
    });
    render(createElement(Room));
    // The first read, and S2's one retry 2 s later: both fail.
    await vi.advanceTimersByTimeAsync(2_100);
    expect(usePeopleStore.getState().byWorkspace["ws-1"]?.status).toBe("error");
    expect(made).toHaveLength(0);

    fail = false;
    await vi.advanceTimersByTimeAsync(PEOPLE_RETRY_MS);
    expect(usePeopleStore.getState().byWorkspace["ws-1"]?.status).toBe("ok");
    // A second person is in: the live canvas opens.
    expect(made).toHaveLength(1);
    expect(made[0]!.config.name).toBe("canvas:ws-1");
  });

  it("still failing: the waits back off, and stop once it loads", async () => {
    collabSwitch(true, "team", "owner");
    const peopleReads = () =>
      apiFetch.mock.calls.filter(([p]) => p === "/workspaces/ws-1/people").length;
    let fail = true;
    apiFetch.mockImplementation((path: string) => {
      if (path === "/workspaces/ws-1/people")
        return fail ? Promise.reject(refusedWith(500)) : Promise.resolve(peopleOf("u-priya"));
      return Promise.resolve(undefined);
    });
    render(createElement(Room));
    await vi.advanceTimersByTimeAsync(2_100);
    expect(peopleReads()).toBe(2);
    // 15 s, then 30 s: each try is a read and its one retry.
    await vi.advanceTimersByTimeAsync(PEOPLE_RETRY_MS + 2_100);
    expect(peopleReads()).toBe(4);
    await vi.advanceTimersByTimeAsync(PEOPLE_RETRY_MS);
    expect(peopleReads()).toBe(4);
    fail = false;
    await vi.advanceTimersByTimeAsync(PEOPLE_RETRY_MS + 100);
    expect(peopleReads()).toBe(5);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(peopleReads()).toBe(5);
  });

  it("People refused with a 404: the old list goes, and the workspace is asked whether I am still in", async () => {
    usePeopleStore.setState({
      byWorkspace: { "ws-1": { status: "ok", data: peopleOf("u-rahul", REAL_PEOPLE) } },
    });
    apiFetch.mockImplementation(() => Promise.reject(refusedWith(404)));
    await usePeopleStore.getState().load("ws-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(usePeopleStore.getState().byWorkspace["ws-1"]).toEqual({ status: "error" });
    expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1");
    expect(useMembershipStore.getState().removed).toBe("ws-1");
  });

  it("a passing failure keeps the list on screen", async () => {
    usePeopleStore.setState({
      byWorkspace: { "ws-1": { status: "ok", data: peopleOf("u-rahul", REAL_PEOPLE) } },
    });
    apiFetch.mockImplementation(() => Promise.reject(refusedWith(500)));
    const done = usePeopleStore.getState().load("ws-1");
    await vi.advanceTimersByTimeAsync(2_100);
    await done;
    expect(usePeopleStore.getState().byWorkspace["ws-1"]?.status).toBe("ok");
    expect(usePeopleStore.getState().byWorkspace["ws-1"]?.data?.people).toHaveLength(4);
    expect(useMembershipStore.getState().removed).toBeNull();
  });
});

describe("leaving on purpose", () => {
  it("a chosen leave is not a removal: the 404s that follow it mark nothing", async () => {
    apiFetch.mockImplementation(() => Promise.reject(refusedWith(404)));
    expectToLeave("ws-1");
    await suspectRemoved("ws-1");
    await usePeopleStore.getState().load("ws-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(useMembershipStore.getState().removed).toBeNull();
    // The leave was refused (still in): a later removal counts again.
    expectToLeave("ws-1", false);
    await suspectRemoved("ws-1");
    expect(useMembershipStore.getState().removed).toBe("ws-1");
  });
});
