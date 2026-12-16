/**
 * simple.docs — the collaboration server must not persist a document
 * that has been deleted.
 *
 * Production, 2026-09-20: an analyst deleted a simple.doc (DELETE →
 * 204, `deleted_at` set) with the editor still open. Hocuspocus's
 * debounced `store` hook then wrote the Yjs state, the JSON snapshot
 * and a version bump into the trashed row SIXTY-SEVEN SECONDS after the
 * delete had answered. New connections were already refused correctly
 * (`connection refused (deleted)`); the connection that was ALREADY
 * open was not, and Hocuspocus stores again on the last disconnect —
 * so closing the socket is itself a trigger for one more write.
 *
 * The guard is a predicate on the persist, not a second read: the
 * UPDATE only matches while `documents.deleted_at IS NULL`, and zero
 * matched rows means "skip, and say so". These cases pin both halves —
 * the SQL the guard generates, and what the hook does with the result.
 *
 * No database. The Hocuspocus server and the Database extension are the
 * production ones; only the Drizzle handle is a shape-matching stub, in
 * the style of routes/documents/__tests__/simpledoc-edit-direct-connection.ts.
 * What that means for coverage: this proves the hook's BEHAVIOUR on a
 * zero-row UPDATE and the guard's generated SQL, but only Postgres can
 * prove the predicate actually filters — see the db-backed suites.
 */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  applyMarkdownEdit,
  applyMarkdownEditToDoc,
  deriveSnapshot,
  emptyStateUpdate,
} from "@simplesurface/simpledoc";
import type { Hocuspocus } from "@hocuspocus/server";
import {
  classifyStoreSkip,
  createSimpledocHocuspocus,
  liveDocumentGuard,
  type SimpleDocConnectionContext,
} from "../hocuspocus.js";

const USER_ID = "00000000-0000-0000-0000-0000000de1e7";
const ORG_ID = "00000000-0000-0000-0000-0000000de1e8";
const DOC_ID = "00000000-0000-0000-0000-0000000de1e9";

interface LogLine {
  obj: Record<string, unknown>;
  msg: string;
}

/**
 * What the stub database presents for `DOC_ID`:
 *
 * - `live`   — the guarded UPDATE matches; the normal persist.
 * - `deleted`— `deleted_at` set: UPDATE matches nothing, the row is
 *              still visible to the diagnostic lookup.
 * - `gone`   — hard-deleted / invisible: UPDATE and lookup both empty.
 * - `denied` — the impossible one. The document reads as LIVE but the
 *              UPDATE still matched nothing (a `simple_docs` row that
 *              vanished, or the two RLS policies drifting apart). This
 *              is the mislabel the guard must refuse to make.
 */
type RowState = "live" | "deleted" | "gone" | "denied";

interface Harness {
  hocuspocus: Hocuspocus;
  row: RowState;
  /** Every UPDATE the store hook issued, in order. */
  updates: Record<string, unknown>[];
  logs: { info: LogLine[]; warn: LogLine[]; error: LogLine[] };
}

function makeHarness(): Harness {
  const seed = new Uint8Array(applyMarkdownEdit(emptyStateUpdate(), "replace", "Seed body."));

  const state: Harness = {
    hocuspocus: null as unknown as Hocuspocus,
    row: "live",
    updates: [],
    logs: { info: [], warn: [], error: [] },
  };

  /** A Drizzle-shaped chain that resolves to `rows`. */
  function thenable<T>(rows: () => T[]) {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      limit: () => chain,
      returning: () => chain,
      then: <U>(cb: (r: T[]) => U) => Promise.resolve(cb(rows())),
    };
    return chain;
  }

  const db = {
    select(shape?: Record<string, unknown>) {
      if (shape && "yjsState" in shape) return thenable(() => [{ yjsState: seed }]);
      if (shape && "deletedAt" in shape) {
        // The cold-path diagnosis: what `documents` still shows.
        return thenable(() => {
          if (state.row === "gone") return [];
          return [{ deletedAt: state.row === "deleted" ? new Date() : null }];
        });
      }
      return thenable(() => []);
    },
    update() {
      return {
        set(payload: Record<string, unknown>) {
          // The cohort's first_edit_at write (lib/user-firsts.ts) rides along; only the document's store is counted.
          if ("firstEditAt" in payload) return thenable(() => []);
          state.updates.push(payload);
          // The guarded UPDATE's RETURNING: one row while the document
          // is live, nothing otherwise.
          return thenable(() => (state.row === "live" ? [{ documentId: DOC_ID }] : []));
        },
      };
    },
    execute: async () => [],
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };

  const record =
    (bucket: LogLine[]) =>
    (obj: Record<string, unknown> | string, msg?: string): void => {
      if (typeof obj === "string") bucket.push({ obj: {}, msg: obj });
      else bucket.push({ obj, msg: msg ?? "" });
    };

  state.hocuspocus = createSimpledocHocuspocus({
    db,
    redis: null,
    log: {
      info: record(state.logs.info),
      warn: record(state.logs.warn),
      error: record(state.logs.error),
    },
  } as unknown as FastifyInstance);

  return state;
}

const context = (): SimpleDocConnectionContext => ({
  userId: USER_ID,
  orgId: ORG_ID,
  name: "",
  color: "",
});

/** One edit through a direct connection; `disconnect` flushes the store. */
async function editAndFlush(h: Harness, markdown: string): Promise<void> {
  const connection = await h.hocuspocus.openDirectConnection(DOC_ID, context());
  try {
    await connection.transact((doc) => {
      applyMarkdownEditToDoc(doc, "append", markdown);
    });
  } finally {
    await connection.disconnect();
  }
}

describe("simple.docs store hook — deleted documents are not written", () => {
  let h: Harness;

  beforeEach(() => {
    h = makeHarness();
  });

  afterEach(async () => {
    h.hocuspocus.closeConnections();
  });

  it("writes and logs the persist for a live document", async () => {
    await editAndFlush(h, "Live edit.");

    expect(h.updates).toHaveLength(1);
    const snapshot = deriveSnapshot(new Uint8Array(h.updates[0].yjsState as Buffer));
    expect(snapshot.text).toContain("Live edit.");

    const persisted = h.logs.info.filter((l) => l.msg.includes("persisted Yjs state"));
    expect(persisted).toHaveLength(1);
    expect(persisted[0].obj).toMatchObject({ documentName: DOC_ID, userId: USER_ID });
    expect(h.logs.warn.filter((l) => l.msg.includes("store skipped"))).toHaveLength(0);
    expect(h.logs.error).toHaveLength(0);
  });

  it("skips the write and logs `store skipped (deleted)` when the row is deleted", async () => {
    h.row = "deleted";

    await editAndFlush(h, "Edit after the delete.");

    // The UPDATE is still issued — the guard lives in its WHERE clause,
    // which is the whole point: no extra round trip to find out.
    expect(h.updates).toHaveLength(1);

    const skipped = h.logs.warn.filter((l) => l.msg.includes("store skipped (deleted)"));
    expect(skipped).toHaveLength(1);
    expect(skipped[0].obj).toMatchObject({ documentName: DOC_ID, userId: USER_ID });
    // Not an error, and emphatically not a "persisted" line: an
    // operator reading the logs must not see this as a successful save.
    expect(h.logs.error).toHaveLength(0);
    expect(h.logs.info.filter((l) => l.msg.includes("persisted Yjs state"))).toHaveLength(0);
  });

  it("logs `store skipped (gone)` — not `(deleted)` — for a hard-deleted document", async () => {
    h.row = "gone";

    await editAndFlush(h, "Edit after the trash was emptied.");

    const skipped = h.logs.warn.filter((l) => l.msg.includes("store skipped (gone)"));
    expect(skipped).toHaveLength(1);
    expect(skipped[0].obj).toMatchObject({ documentName: DOC_ID, diagnosis: "gone" });
    expect(h.logs.error).toHaveLength(0);
  });

  it("refuses to call a LIVE document deleted — logs an error instead of a skip", async () => {
    // The mislabel risk: the guard is an EXISTS evaluated under the
    // storing user's RLS context. Today `documents_isolation` (0006)
    // and `simple_docs_isolation` (0110) are the same membership
    // predicate, so a user who can write `simple_docs` can always see
    // the `documents` row — but if that ever drifts, dropped writes
    // must be loud, never filed under "the analyst deleted it".
    h.row = "denied";

    await editAndFlush(h, "Edit that must not disappear quietly.");

    expect(h.logs.warn.filter((l) => l.msg.includes("store skipped"))).toHaveLength(0);
    const refused = h.logs.error.filter((l) => l.msg.includes("store refused for a live document"));
    expect(refused).toHaveLength(1);
    expect(refused[0].obj).toMatchObject({
      documentName: DOC_ID,
      userId: USER_ID,
      diagnosis: "live",
    });
  });

  it("does not throw on a skipped store — the socket teardown must not fail", async () => {
    h.row = "deleted";
    // `disconnect()` awaits the store hooks; a throw there would reject
    // here, and in production would surface as a Hocuspocus error on a
    // document the analyst has already deleted.
    await expect(editAndFlush(h, "x")).resolves.toBeUndefined();
  });

  it("writes again once the document is restored from the bin", async () => {
    h.row = "deleted";
    await editAndFlush(h, "While deleted.");
    expect(h.logs.warn.filter((l) => l.msg.includes("store skipped (deleted)"))).toHaveLength(1);

    // POST /documents/:id/restore clears `deleted_at`; the predicate
    // passes again and nothing else had to change.
    h.row = "live";
    await editAndFlush(h, "After the restore.");

    expect(h.logs.info.filter((l) => l.msg.includes("persisted Yjs state"))).toHaveLength(1);
    expect(h.logs.warn.filter((l) => l.msg.includes("store skipped (deleted)"))).toHaveLength(1);
  });
});

describe("liveDocumentGuard", () => {
  it("filters on the same `deleted_at` column the refusal log reads", () => {
    const { sql, params } = new PgDialect().sqlToQuery(liveDocumentGuard(DOC_ID));

    // Parameterised, scoped to `documents`, and IS NULL — the exact
    // definition `onAuthenticate`/`classifyCollabRefusal` use. Pinned
    // because the store hook otherwise writes silently: a guard that
    // named the wrong column would never be noticed.
    expect(sql).toContain('"documents"."deleted_at" is null');
    expect(sql).toContain('"documents"."id" = $1');
    expect(sql.startsWith("exists (select 1 from ")).toBe(true);
    expect(params).toEqual([DOC_ID]);
  });
});

describe("classifyStoreSkip", () => {
  it("names the three cases apart", () => {
    expect(classifyStoreSkip(undefined)).toBe("gone");
    expect(classifyStoreSkip({ deletedAt: new Date() })).toBe("deleted");
    // The one that must never be reported as a delete.
    expect(classifyStoreSkip({ deletedAt: null })).toBe("live");
  });
});
