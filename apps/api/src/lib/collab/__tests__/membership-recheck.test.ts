/**
 * K3: a removed member's socket closes within 60 s, on every instance, without a cross-instance channel. Fake timers
 * and a fake Hocuspocus (its documents and their connections), so the timer and the decision are what is tested.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hocuspocus } from "@hocuspocus/server";
import {
  MEMBERSHIP_RECHECK_MS,
  pairKey,
  startMembershipRecheck,
  type OpenPair,
} from "../membership-recheck.js";

function fakeServer(conns: Array<{ userId: string; doc: string; readOnly?: boolean }>) {
  const made = conns.map((c) => ({
    context: { userId: c.userId },
    readOnly: c.readOnly ?? false,
    close: vi.fn(),
    doc: c.doc,
  }));
  const documents = new Map<string, { getConnections: () => typeof made }>();
  for (const c of made)
    if (!documents.has(c.doc))
      documents.set(c.doc, { getConnections: () => made.filter((m) => m.doc === c.doc) });
  return { hocuspocus: { documents } as unknown as Hocuspocus, conns: made };
}

const log = { info: vi.fn(), warn: vi.fn() };
const readOnly = (role: string) => role === "viewer";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("startMembershipRecheck", () => {
  it("closes a removed member's socket within 60 s and keeps a member's", async () => {
    const { hocuspocus, conns } = fakeServer([
      { userId: "gone", doc: "d1" },
      { userId: "stays", doc: "d1" },
    ]);
    const asked: OpenPair[][] = [];
    const lookup = vi.fn(async (pairs: OpenPair[]) => {
      asked.push(pairs);
      return new Map([[pairKey("stays", "d1"), "editor"]]);
    });
    const stop = startMembershipRecheck(hocuspocus, lookup, readOnly, log);

    await vi.advanceTimersByTimeAsync(MEMBERSHIP_RECHECK_MS - 1);
    expect(lookup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(MEMBERSHIP_RECHECK_MS).toBe(60_000);
    expect(asked[0]).toEqual([
      { userId: "gone", documentName: "d1" },
      { userId: "stays", documentName: "d1" },
    ]);
    expect(conns[0]!.close).toHaveBeenCalledWith({ code: 4205, reason: "Reset Connection" });
    expect(conns[1]!.close).not.toHaveBeenCalled();
    stop();
  });

  it("reopens a socket whose role crossed read-only (Can edit → Can view)", async () => {
    const { hocuspocus, conns } = fakeServer([{ userId: "u", doc: "d1", readOnly: false }]);
    const stop = startMembershipRecheck(
      hocuspocus,
      async () => new Map([[pairKey("u", "d1"), "viewer"]]),
      readOnly,
      log
    );
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_RECHECK_MS);
    expect(conns[0]!.close).toHaveBeenCalledTimes(1);
    stop();
  });

  it("K5: a live canvas is read-only for every role, so only membership closes it", async () => {
    const { hocuspocus, conns } = fakeServer([
      { userId: "owner", doc: "canvas:w", readOnly: true },
      { userId: "editor", doc: "canvas:w", readOnly: true },
      { userId: "gone", doc: "canvas:w", readOnly: true },
    ]);
    const stop = startMembershipRecheck(
      hocuspocus,
      async () =>
        new Map([
          [pairKey("owner", "canvas:w"), "owner"],
          [pairKey("editor", "canvas:w"), "editor"],
        ]),
      (role, documentName) => documentName.startsWith("canvas:") || role === "viewer",
      log
    );
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_RECHECK_MS);
    expect(conns[0]!.close).not.toHaveBeenCalled();
    expect(conns[1]!.close).not.toHaveBeenCalled();
    expect(conns[2]!.close).toHaveBeenCalledTimes(1);
    stop();
  });

  it("a failed lookup keeps every socket; no sockets, no lookup", async () => {
    const { hocuspocus, conns } = fakeServer([{ userId: "u", doc: "d1" }]);
    const stop = startMembershipRecheck(
      hocuspocus,
      async () => {
        throw new Error("db blip");
      },
      readOnly,
      log
    );
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_RECHECK_MS);
    expect(conns[0]!.close).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalled();
    stop();

    const empty = fakeServer([]);
    const lookup = vi.fn(async () => new Map<string, string>());
    const stop2 = startMembershipRecheck(empty.hocuspocus, lookup, readOnly, log);
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_RECHECK_MS * 2);
    expect(lookup).not.toHaveBeenCalled();
    stop2();
  });

  it("stops when told", async () => {
    const { hocuspocus } = fakeServer([{ userId: "u", doc: "d1" }]);
    const lookup = vi.fn(async () => new Map<string, string>());
    startMembershipRecheck(hocuspocus, lookup, readOnly, log)();
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_RECHECK_MS * 3);
    expect(lookup).not.toHaveBeenCalled();
  });
});
