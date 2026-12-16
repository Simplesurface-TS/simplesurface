// The turn record's retention (lib/moe-trace-reap.ts): 90 days, Joshua's decision of 19 Oct 2026 ("Preview on; live
// bench-only; 90 days"). No database needed: a fake handle records the query the reaper sends. The real deletes are
// proven against Postgres in evals/bench/__tests__/bench-db.test.ts and lib/__tests__/retention-sweep.test.ts.
import { describe, expect, it } from "vitest";
import type { Database } from "../../db/index.js";
import { REAP_BATCH, TRACE_RETENTION_DAYS, reapOldSteps } from "../moe-trace-reap.js";

const DAY_MS = 24 * 60 * 60_000;
const NOW = Date.parse("2026-10-19T12:00:00.000Z");

/** A db handle that answers every execute() with `batches` in turn and keeps what it was sent. */
function fakeDb(batches: number[]): { db: Database; sent: unknown[] } {
  const sent: unknown[] = [];
  const db = {
    execute: async (query: unknown) => {
      sent.push(query);
      return Array.from({ length: batches.shift() ?? 0 }, (_, i) => ({ id: i }));
    },
  } as unknown as Database;
  return { db, sent };
}

/** The ISO timestamp the query binds as its cutoff (a raw value in the sql template's chunks, or a bound Param). */
function cutoffOf(query: unknown): string {
  const chunks = (query as { queryChunks: unknown[] }).queryChunks;
  const iso = chunks
    .map((c) => (typeof c === "string" ? c : (c as { value?: unknown } | null)?.value))
    .find((v): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v));
  if (!iso) throw new Error("no cutoff bound in the query");
  return iso;
}

describe("the turn record's retention", () => {
  it("is 90 days", () => {
    expect(TRACE_RETENTION_DAYS).toBe(90);
  });

  it("deletes rows older than 90 days before `now`, not 30", async () => {
    const { db, sent } = fakeDb([0]);
    expect(await reapOldSteps(db, NOW)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(Date.parse(cutoffOf(sent[0]))).toBe(NOW - 90 * DAY_MS);
    expect(Date.parse(cutoffOf(sent[0]))).not.toBe(NOW - 30 * DAY_MS);
  });

  it("goes on in batches until one comes back short, and counts what it removed", async () => {
    const { db, sent } = fakeDb([REAP_BATCH, REAP_BATCH, 7]);
    expect(await reapOldSteps(db, NOW)).toBe(REAP_BATCH * 2 + 7);
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map(cutoffOf)).size).toBe(1);
  });

  it("logs a failure and returns what it had removed, never throwing into the sweep", async () => {
    const warned: Array<Record<string, unknown>> = [];
    const db = {
      execute: async () => {
        throw new Error("db down");
      },
    } as unknown as Database;
    expect(await reapOldSteps(db, NOW, { warn: (o) => warned.push(o) })).toBe(0);
    expect(warned).toHaveLength(1);
  });
});
