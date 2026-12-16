import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";

// `withRLS` normally wraps a transaction that sets Postgres session
// variables; for this unit test we only care that the callback receives
// the same db handle that was passed in (our fake `fastify.db`), so
// bypass the transaction machinery entirely.
vi.mock("../../../db/with-rls.js", () => ({
  withRLS: (db: unknown, _ctx: unknown, cb: (tx: unknown) => unknown) => cb(db),
}));

let enforced = false;
vi.mock("../flag.js", () => ({
  isStudioUnlockEnforced: () => enforced,
}));

import { getStudioEntitlementStatus, requireStudioEntitlement } from "../entitlement.js";

/**
 * `getStudioEntitlementStatus` issues two independent selects: one via
 * `fastify.adminDb` (users.role/isAdmin — isPlatformAdminUser) and one via
 * the mocked `withRLS(fastify.db, …)` (the caller's latest
 * studio_unlock_requests row). Only the FIRST is a real query against
 * `fastify.adminDb` in this test double; the second is stubbed inside
 * the `withRLS` mock's callback below via a request-scoped select spy
 * threaded through `fastify.db`.
 */
function makeFastify(opts: {
  userRow: { role: string; isAdmin: boolean } | undefined;
  latestRequest: {
    status: string;
    requestedAt: Date;
    decidedAt: Date | null;
    adminNote: string | null;
  } | null;
}) {
  const adminDb = {
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({ limit: () => Promise.resolve(opts.userRow ? [opts.userRow] : []) }),
      }),
    })),
  };
  const db = {
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: () => Promise.resolve(opts.latestRequest ? [opts.latestRequest] : []),
          }),
        }),
      }),
    })),
  };
  return { adminDb, db };
}

function makeRequest(): FastifyRequest {
  return {
    authUser: { id: "user-1", activeOrgId: null },
  } as unknown as FastifyRequest;
}

function makeReply() {
  const send = vi.fn();
  const status = vi.fn(() => ({ send }));
  return { status, send } as unknown as FastifyReply & { status: typeof status; send: typeof send };
}

afterEach(() => {
  enforced = false;
});

describe("getStudioEntitlementStatus", () => {
  it("reports entitled=true for a platform admin with no request rows", async () => {
    const fastify = makeFastify({
      userRow: { role: "admin", isAdmin: false },
      latestRequest: null,
    });
    const status = await getStudioEntitlementStatus(fastify as never, makeRequest());
    expect(status.entitled).toBe(true);
    expect(status.isAdmin).toBe(true);
    expect(status.requestStatus).toBe("none");
  });

  it("reports entitled=true for a non-admin whose latest request is 'paid'", async () => {
    const fastify = makeFastify({
      userRow: { role: "member", isAdmin: false },
      latestRequest: {
        status: "paid",
        requestedAt: new Date(),
        decidedAt: new Date(),
        adminNote: null,
      },
    });
    const status = await getStudioEntitlementStatus(fastify as never, makeRequest());
    expect(status.entitled).toBe(true);
    expect(status.isAdmin).toBe(false);
    expect(status.requestStatus).toBe("paid");
  });

  it("reports entitled=false for a non-admin whose latest request is only 'approved'", async () => {
    const fastify = makeFastify({
      userRow: { role: "member", isAdmin: false },
      latestRequest: {
        status: "approved",
        requestedAt: new Date(),
        decidedAt: new Date(),
        adminNote: null,
      },
    });
    const status = await getStudioEntitlementStatus(fastify as never, makeRequest());
    expect(status.entitled).toBe(false);
    expect(status.requestStatus).toBe("approved");
  });
});

describe("requireStudioEntitlement", () => {
  it("is a no-op (never replies) while STUDIO_UNLOCK_ENFORCED is off", async () => {
    enforced = false;
    const fastify = makeFastify({ userRow: undefined, latestRequest: null });
    const guard = requireStudioEntitlement(fastify as never);
    const reply = makeReply();
    await guard.call(fastify as never, makeRequest(), reply);
    expect(reply.status).not.toHaveBeenCalled();
  });

  it("402s an unentitled caller once enforced", async () => {
    enforced = true;
    const fastify = makeFastify({
      userRow: { role: "member", isAdmin: false },
      latestRequest: null,
    });
    const guard = requireStudioEntitlement(fastify as never);
    const reply = makeReply();
    await guard.call(fastify as never, makeRequest(), reply);
    expect(reply.status).toHaveBeenCalledWith(402);
    expect(reply.send).toHaveBeenCalledWith(
      expect.objectContaining({ error: "studio_locked", requestStatus: "none" })
    );
  });

  it("passes through a paid caller once enforced", async () => {
    enforced = true;
    const fastify = makeFastify({
      userRow: { role: "member", isAdmin: false },
      latestRequest: {
        status: "paid",
        requestedAt: new Date(),
        decidedAt: new Date(),
        adminNote: null,
      },
    });
    const guard = requireStudioEntitlement(fastify as never);
    const reply = makeReply();
    await guard.call(fastify as never, makeRequest(), reply);
    expect(reply.status).not.toHaveBeenCalled();
  });

  it("passes through a platform admin regardless of request status", async () => {
    enforced = true;
    const fastify = makeFastify({
      userRow: { role: "admin", isAdmin: false },
      latestRequest: null,
    });
    const guard = requireStudioEntitlement(fastify as never);
    const reply = makeReply();
    await guard.call(fastify as never, makeRequest(), reply);
    expect(reply.status).not.toHaveBeenCalled();
  });
});
