/**
 * Sprint 19 (Admin role) PR 1 — `adminAudit` helper tests.
 *
 * Three contracts:
 *   1. Dual-write — every successful call emits a Cloud Logging
 *      line AND inserts a DB row, in that order.
 *   2. Fail-loud — calling without `request.authUser` throws (the
 *      preHandler ordering bug surfaces in tests, not in prod
 *      gaps).
 *   3. Field plumbing — actor / target / metadata / request id /
 *      ip / user-agent flow through to BOTH outputs.
 */

import { describe, expect, it, vi } from "vitest";
import type { FastifyRequest } from "fastify";
import { adminAudit } from "../audit.js";
import type { Database } from "../../../db/index.js";

/** Capture what the helper hands the DB so we can assert shape. */
function makeAdminDbStub() {
  const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = [];
  let nextInsertShouldFail = false;
  const db = {
    insert(table: unknown) {
      return {
        async values(values: Record<string, unknown>) {
          if (nextInsertShouldFail) {
            throw new Error("simulated DB failure");
          }
          inserts.push({ table, values });
        },
      };
    },
  };
  return {
    db: db as unknown as Database,
    inserts,
    setNextInsertToFail() {
      nextInsertShouldFail = true;
    },
  };
}

/** Minimal FastifyRequest-shaped object — just the fields adminAudit reads. */
function makeRequest(overrides: {
  authUser?: { id: string; email: string; displayName: string | null } | undefined;
  id?: string;
  headers?: Record<string, string>;
  ip?: string;
}): { request: FastifyRequest; logInfo: ReturnType<typeof vi.fn> } {
  const logInfo = vi.fn();
  const request = {
    id: overrides.id ?? "req-test-1",
    headers: overrides.headers ?? {},
    ip: overrides.ip ?? "10.0.0.1",
    authUser: overrides.authUser,
    log: {
      info: logInfo,
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      child: vi.fn(),
    },
  } as unknown as FastifyRequest;
  return { request, logInfo };
}

describe("adminAudit — dual-write contract", () => {
  it("emits a Cloud Logging line AND inserts a DB row on success", async () => {
    const { db, inserts } = makeAdminDbStub();
    const { request, logInfo } = makeRequest({
      authUser: { id: "user-1", email: "admin@example.test", displayName: "Admin One" },
      id: "req-42",
      headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1", "user-agent": "vitest/1.0" },
    });

    await adminAudit(db, request, {
      action: "admin.tenants.list",
      targetType: "org",
      targetId: "org-abc",
      metadata: { limit: 50 },
    });

    // 1. Cloud Logging line. Pino's two-arg signature is
    //    (obj, msg) — assert both halves.
    expect(logInfo).toHaveBeenCalledTimes(1);
    const [logObj, logMsg] = logInfo.mock.calls[0];
    expect(logMsg).toBe("admin_audit");
    expect(logObj).toMatchObject({
      msg: "admin_audit",
      action: "admin.tenants.list",
      actorUserId: "user-1",
      actorRole: "platform",
      targetType: "org",
      targetId: "org-abc",
      requestId: "req-42",
      // x-forwarded-for first hop wins over `request.ip`.
      ip: "203.0.113.7",
      metadata: { limit: 50 },
    });

    // 2. DB row.
    expect(inserts).toHaveLength(1);
    expect(inserts[0].values).toMatchObject({
      actorUserId: "user-1",
      actorRole: "platform",
      action: "admin.tenants.list",
      targetType: "org",
      targetId: "org-abc",
      requestId: "req-42",
      ip: "203.0.113.7",
      userAgent: "vitest/1.0",
      metadata: { limit: 50 },
    });
  });

  it("falls back to request.ip when no x-forwarded-for header is present", async () => {
    const { db, inserts } = makeAdminDbStub();
    const { request, logInfo } = makeRequest({
      authUser: { id: "user-1", email: "admin@example.test", displayName: null },
      ip: "127.0.0.1",
    });

    await adminAudit(db, request, { action: "admin.me.view" });

    expect(logInfo.mock.calls[0][0]).toMatchObject({ ip: "127.0.0.1" });
    expect(inserts[0].values).toMatchObject({ ip: "127.0.0.1" });
  });

  it("defaults actorRole to 'platform' and target fields to null when omitted", async () => {
    const { db, inserts } = makeAdminDbStub();
    const { request } = makeRequest({
      authUser: { id: "user-1", email: "x@y.test", displayName: null },
    });

    await adminAudit(db, request, { action: "admin.me.view" });

    expect(inserts[0].values).toMatchObject({
      actorRole: "platform",
      targetType: null,
      targetId: null,
      metadata: {},
    });
  });

  it("throws if request.authUser is not populated (preHandler-ordering safeguard)", async () => {
    const { db } = makeAdminDbStub();
    const { request } = makeRequest({ authUser: undefined });

    await expect(adminAudit(db, request, { action: "admin.me.view" })).rejects.toThrow(
      /requirePlatformAdmin/
    );
  });

  it("emits Cloud Logging BEFORE attempting the DB write (paper trail survives DB failure)", async () => {
    const stub = makeAdminDbStub();
    stub.setNextInsertToFail();
    const { request, logInfo } = makeRequest({
      authUser: { id: "user-1", email: "admin@example.test", displayName: null },
    });

    await expect(adminAudit(stub.db, request, { action: "admin.me.view" })).rejects.toThrow(
      /simulated DB failure/
    );

    // Cloud Logging line was still emitted — that's the load-bearing
    // ordering guarantee from audit.ts.
    expect(logInfo).toHaveBeenCalledTimes(1);
    expect(logInfo.mock.calls[0][0]).toMatchObject({
      action: "admin.me.view",
      actorUserId: "user-1",
    });
  });
});
