/**
 * GET /admin/users/cohort.csv — admin only (401 / 403 for anyone else), audited, a CSV with the cohort's columns, a
 * bad range refused. The SQL itself is proved against Postgres in lib/__tests__/user-firsts-db.test.ts.
 */
import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import adminUsersRoutes from "../users.js";
import { COHORT_COLUMNS, csvCell, toCohortCsv } from "../../../lib/admin/cohort-csv.js";
import { makeAdminDbStub, type UserRow } from "./_stub.js";

async function build(seedUsers: UserRow[], authUserId: string | null) {
  const { db, audits } = makeAdminDbStub(seedUsers, authUserId);
  const fastify = Fastify({ logger: false });
  fastify.decorate("adminDb", db);
  fastify.decorate("authenticate", async (request, reply) => {
    if (!authUserId) {
      reply.status(401).send({ error: "unauthorized" });
      return;
    }
    request.authUser = {
      id: authUserId,
      clerkUserId: `clerk_${authUserId}`,
      email: `${authUserId}@example.test`,
      displayName: authUserId,
      activeOrgId: null,
      activeClerkOrgId: null,
    };
  });
  await fastify.register(adminUsersRoutes);
  return { fastify, audits };
}

const URL_OK = "/admin/users/cohort.csv?from=2026-11-01&to=2026-11-26";

describe("GET /admin/users/cohort.csv", () => {
  it("is refused without a session (401)", async () => {
    const { fastify } = await build([], null);
    const res = await fastify.inject({ method: "GET", url: URL_OK });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });

  it("is refused to a member who is not a platform admin (403), with no CSV and no audit row", async () => {
    const { fastify, audits } = await build([{ id: "u-m", role: "member", isAdmin: false }], "u-m");
    const res = await fastify.inject({ method: "GET", url: URL_OK });
    expect(res.statusCode).toBe(403);
    expect(res.headers["content-type"]).not.toMatch(/text\/csv/);
    expect(res.body).not.toContain("user_id");
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("gives an admin the CSV (header row) and writes an audit row", async () => {
    const { fastify, audits } = await build([{ id: "u-a", role: "admin", isAdmin: true }], "u-a");
    const res = await fastify.inject({ method: "GET", url: URL_OK });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/csv/);
    expect(res.headers["content-disposition"]).toContain("cohort-2026-11-01-to-2026-11-26.csv");
    expect(res.body).toBe(COHORT_COLUMNS.join(",") + "\r\n");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "admin.users.cohort_csv" });
    await fastify.close();
  });

  it("refuses a backwards or malformed range (400)", async () => {
    const { fastify } = await build([{ id: "u-a", role: "admin", isAdmin: true }], "u-a");
    for (const qs of [
      "from=2026-11-26&to=2026-11-01",
      "from=yesterday",
      "from=2024-01-01&to=2026-01-01",
    ]) {
      const res = await fastify.inject({ method: "GET", url: `/admin/users/cohort.csv?${qs}` });
      expect(res.statusCode).toBe(400);
    }
    await fastify.close();
  });
});

describe("cohort CSV text", () => {
  it("writes one line per row, NULL as an empty cell", () => {
    const csv = toCohortCsv([
      {
        user_id: "u1",
        email: "a@b.co",
        joined_at: "2026-11-20T10:00:00Z",
        email_confirmed: "true",
        came_from: "share",
        first_question_at: null,
        first_edit_at: "2026-11-20T10:05:00Z",
        first_export_at: null,
      },
    ]);
    expect(csv.split("\r\n")[1]).toBe(
      "u1,a@b.co,2026-11-20T10:00:00Z,true,share,,2026-11-20T10:05:00Z,"
    );
  });

  it("quotes commas and quotes, and defuses spreadsheet formulas", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell(null)).toBe("");
  });
});
