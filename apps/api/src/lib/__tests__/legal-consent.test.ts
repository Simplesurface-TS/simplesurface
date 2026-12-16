import { describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Database } from "../../db/index.js";
import {
  CURRENT_LEGAL_VERSION,
  clerkLegalAcceptedAtToDate,
  isCurrentLegalVersion,
  recordLegalConsent,
} from "../legal-consent.js";

describe("clerkLegalAcceptedAtToDate", () => {
  it("turns Clerk's epoch millis into a Date", () => {
    const at = Date.parse("2026-10-21T09:00:00Z");
    expect(clerkLegalAcceptedAtToDate(at)).toEqual(new Date(at));
  });

  it("anything unusable is null, never a bogus date", () => {
    for (const v of [null, undefined, 0, -5, Number.NaN, "1729500000000", {}]) {
      expect(clerkLegalAcceptedAtToDate(v)).toBeNull();
    }
  });
});

describe("recordLegalConsent", () => {
  function fakeDb() {
    const sets: Array<Record<string, unknown>> = [];
    const where = vi.fn(async () => undefined);
    const db = {
      update: () => ({
        set: (v: Record<string, unknown>) => {
          sets.push(v);
          return { where };
        },
      }),
    } as unknown as Database;
    return { db, sets, where };
  }

  it("writes the timestamp and the current edition", async () => {
    const { db, sets, where } = fakeDb();
    const at = new Date("2026-10-21T09:00:00Z");
    expect(await recordLegalConsent(db, { userId: "u1" }, at)).toBe(true);
    expect(sets).toEqual([{ legalAcceptedAt: at, legalVersion: CURRENT_LEGAL_VERSION }]);
    expect(where).toHaveBeenCalledTimes(1);
  });

  it("does not touch the database without a timestamp", async () => {
    const { db, sets } = fakeDb();
    expect(await recordLegalConsent(db, { clerkUserId: "user_x" }, null)).toBe(false);
    expect(sets).toEqual([]);
  });

  // LEG1: only our own consent step may replace a record, and only one for an older edition.
  it("fills only an empty record by default; replaceOutdated also replaces an older edition's", async () => {
    const dialect = new PgDialect();
    const whereSql = async (opts?: { replaceOutdated?: boolean }) => {
      const { db, where } = fakeDb();
      await recordLegalConsent(db, { userId: "u1" }, new Date(), opts);
      const cond = (where.mock.calls[0] as unknown as [SQL])[0];
      return dialect.sqlToQuery(cond);
    };
    const plain = await whereSql();
    expect(plain.sql).toContain('"legal_accepted_at" is null');
    expect(plain.sql).not.toContain('"legal_version"');
    const replace = await whereSql({ replaceOutdated: true });
    expect(replace.sql).toContain('"legal_version" <>');
    expect(replace.params).toContain(CURRENT_LEGAL_VERSION);
  });
});

describe("isCurrentLegalVersion", () => {
  it("only the current edition counts; an older one or none asks again", () => {
    expect(isCurrentLegalVersion(CURRENT_LEGAL_VERSION)).toBe(true);
    for (const v of ["2026-10-22", "draft-2026-10-22", null, undefined, ""]) {
      expect(isCurrentLegalVersion(v)).toBe(false);
    }
  });
});
