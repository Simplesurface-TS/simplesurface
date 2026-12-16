// @vitest-environment jsdom
/**
 * Collaboration S2: one refusal for asking too often sets the busy state once; every listed reader keeps what it
 * shows, asks once more when the wait ends, and never blanks on an error.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchImpl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
}));

import { useBusyStore } from "../busy-store";
import { readRetryWaitOf, readWithRetry } from "../api-read";
import { usePeopleStore } from "../collab/people";
import { useLeaseStore } from "../collab/leases";
import { useTeamStore } from "../collab/team";
import { useSharedStore } from "../collab/shared";
import { useCommandsStore } from "../commands-store";
import { useSessionsStore } from "../sessions-store";

const WAIT = 5_000;
const refused = () =>
  Object.assign(new Error("rate_limited"), {
    status: 429,
    retryAfterMs: WAIT,
    body: { error: "rate_limited", line: "busy", retryAfterSec: 5 },
  });

/** Answers by path prefix, in turn: the first read, then the refusal, then the second read. */
function answers(path: string, first: unknown, second: unknown) {
  const queue: Array<() => Promise<unknown>> = [
    () => Promise.resolve(first),
    () => {
      useBusyStore.getState().markBusy(WAIT);
      return Promise.reject(refused());
    },
    () => Promise.resolve(second),
  ];
  apiFetchImpl.mockImplementation((p: string) => {
    if (!p.startsWith(path)) return Promise.reject(new Error(`unexpected ${p}`));
    const next = queue.shift();
    return next ? next() : Promise.reject(new Error("no more answers"));
  });
}

const callsTo = (path: string) =>
  apiFetchImpl.mock.calls.filter(([p]) => String(p).startsWith(path)).length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-03T10:00:00Z"));
  apiFetchImpl.mockReset();
  useBusyStore.setState({ until: null });
});
afterEach(() => {
  vi.useRealTimers();
});

/** Runs `second` (which meets the refusal), checks `still` while waiting, then `after` once the wait ends. */
async function throughTheWait(
  path: string,
  second: () => Promise<unknown>,
  still: () => void,
  after: () => void
) {
  const done = second();
  await vi.advanceTimersByTimeAsync(0);
  expect(callsTo(path)).toBe(2);
  still();
  await vi.advanceTimersByTimeAsync(WAIT - 1);
  expect(callsTo(path)).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  await done;
  expect(callsTo(path)).toBe(3);
  after();
}

describe("the busy state", () => {
  it("is set once for a burst of refusals, and only a later end moves it", () => {
    const seen: Array<number | null> = [];
    const off = useBusyStore.subscribe((s) => seen.push(s.until));
    useBusyStore.getState().markBusy(12_000);
    useBusyStore.getState().markBusy(12_000);
    useBusyStore.getState().markBusy(3_000);
    expect(seen).toEqual([Date.now() + 12_000]);
    off();
  });

  it("asks again at the end of the wait for a 429, after 2 s for a server failure, never for an answer", () => {
    useBusyStore.getState().markBusy(9_000);
    expect(readRetryWaitOf(refused())).toBe(9_000);
    expect(readRetryWaitOf({ status: 503 })).toBe(2_000);
    expect(readRetryWaitOf({ name: "ApiUnreachableError" })).toBe(2_000);
    for (const status of [400, 401, 403, 404]) expect(readRetryWaitOf({ status })).toBeNull();
    expect(readRetryWaitOf(new Error("people: unexpected reply"))).toBeNull();
  });

  it("asks only once more: a second refusal is the caller's", async () => {
    const read = vi.fn(() => Promise.reject(refused()));
    const done = readWithRetry(read).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await done).toMatchObject({ status: 429 });
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("every listed reader keeps what it shows and asks once more when the wait ends", () => {
  it("People", async () => {
    const A = { me: "u1", people: [{ kind: "member", id: "u1", role: "owner" }] };
    const B = { me: "u1", people: [...A.people, { kind: "member", id: "u2", role: "edit" }] };
    answers("/workspaces/w1/people", A, B);
    await usePeopleStore.getState().load("w1");
    const entry = () => usePeopleStore.getState().byWorkspace.w1;
    await throughTheWait(
      "/workspaces/w1/people",
      () => usePeopleStore.getState().load("w1"),
      () => expect(entry()).toMatchObject({ status: "ok", data: A }),
      () => expect(entry()).toMatchObject({ status: "ok", data: B })
    );
  });

  it("leases", async () => {
    const A = { leases: [] };
    const B = { leases: [{ itemId: "d1" }] };
    answers("/workspaces/w1/leases", A, B);
    await useLeaseStore.getState().load("w1");
    const entry = () => useLeaseStore.getState().byWorkspace.w1;
    await throughTheWait(
      "/workspaces/w1/leases",
      () => useLeaseStore.getState().load("w1"),
      () => expect(entry()).toMatchObject({ status: "ok", data: A }),
      () => expect(entry()).toMatchObject({ status: "ok", data: B })
    );
  });

  it("Team", async () => {
    const A = { lines: [{ id: "l1", text: "hi" }], cursor: "c1", maxChars: 2000 };
    const B = { lines: [{ id: "l2", text: "there" }], cursor: "c2", maxChars: 2000 };
    answers("/workspaces/w1/team", A, B);
    await useTeamStore.getState().load("w1");
    const entry = () => useTeamStore.getState().byWorkspace.w1!;
    await throughTheWait(
      "/workspaces/w1/team",
      () => useTeamStore.getState().load("w1"),
      () => expect(entry().lines.map((l) => l.id)).toEqual(["l1"]),
      () => expect(entry().lines.map((l) => l.id)).toEqual(["l1", "l2"])
    );
  });

  it("the Shared list", async () => {
    const me = { id: "u1", name: "Asha", role: "owner" };
    const A = {
      blocks: [{ blockId: "b1", authorId: "u2" }],
      notes: [],
      takenBack: [],
      placements: [],
      me,
    };
    const B = { ...A, blocks: [...A.blocks, { blockId: "b2", authorId: "u2" }] };
    answers("/workspaces/w1/canvas/shared", A, B);
    useSharedStore.setState({ workspaceId: "w1", loaded: false, blocks: [] });
    await useSharedStore.getState().refresh();
    const ids = () => useSharedStore.getState().blocks.map((b) => b.blockId);
    await throughTheWait(
      "/workspaces/w1/canvas/shared",
      () => useSharedStore.getState().refresh(),
      () => expect(ids()).toEqual(["b1"]),
      () => expect(ids()).toEqual(["b1", "b2"])
    );
  });

  it("the workspace list", async () => {
    const A = [{ id: "w1", name: "Coffee" }];
    const B = [...A, { id: "w2", name: "Tea" }];
    answers("/workspaces", A, B);
    await useCommandsStore.getState().loadWorkspaces();
    const names = () => useCommandsStore.getState().workspaces.map((w) => w.name);
    await throughTheWait(
      "/workspaces",
      () => useCommandsStore.getState().invalidateWorkspaces(),
      () => expect(names()).toEqual(["Coffee"]),
      () => expect(names()).toEqual(["Coffee", "Tea"])
    );
  });

  it("the chat list, which no longer empties itself before it re-reads", async () => {
    const run = (id: string) => ({
      id,
      status: "completed",
      message_count: 2,
      created_at: "2026-11-03T09:00:00Z",
    });
    const A = { runs: [run("r1")], side_threads: {} };
    const B = { runs: [run("r2"), run("r1")], side_threads: {} };
    answers("/workspaces/w1/moe/runs", A, B);
    await useSessionsStore.getState().refreshSessions("w1");
    const ids = () => useSessionsStore.getState().sessionsByWorkspace.w1!.runs.map((r) => r.id);
    await throughTheWait(
      "/workspaces/w1/moe/runs",
      () => useSessionsStore.getState().refreshSessions("w1"),
      () => expect(ids()).toEqual(["r1"]),
      () => expect(ids()).toEqual(["r2", "r1"])
    );
  });

  it("a failed second try keeps what the list showed (no empty state on an error)", async () => {
    const A = { me: "u1", people: [{ kind: "member", id: "u1", role: "owner" }] };
    apiFetchImpl.mockResolvedValueOnce(A).mockRejectedValue(refused());
    await usePeopleStore.getState().load("w2");
    const done = usePeopleStore.getState().load("w2");
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(usePeopleStore.getState().byWorkspace.w2).toMatchObject({ status: "ok", data: A });
  });
});
