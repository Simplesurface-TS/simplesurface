/**
 * The bench's read-only code view (NEEDS API 4): GET /admin/moe/bench/code serves only paths a registry code slot
 * names, from the deployed build's bundle in production (the working tree locally), sliced to a line range, to
 * platform admins only.
 */
import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { MOE_NODES } from "@simplesurface/shared";
import adminMoeCodeViewRoutes from "../moe-code-view.js";
import {
  CODE_VIEW_MAX_LINES,
  __setCodeViewBundleForTests,
  codeViewPaths,
  codeViewSource,
  sliceCode,
} from "../../../lib/moe-code-view.js";
import { makeAdminDbStub, type UserRow } from "./_stub.js";

const RUN = "apps/api/src/moe-next/run.ts";
const ADMIN: UserRow = { id: "u-admin", role: "admin", isAdmin: true };
const MEMBER: UserRow = { id: "u-member", role: "member", isAdmin: false };

async function build(authUserId: string | null): Promise<{
  fastify: FastifyInstance;
  audits: Array<Record<string, unknown>>;
}> {
  const { db, audits } = makeAdminDbStub([ADMIN, MEMBER], authUserId);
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
  await fastify.register(adminMoeCodeViewRoutes);
  return { fastify, audits };
}

afterEach(() => __setCodeViewBundleForTests(undefined));

describe("the allowlist", () => {
  it("is exactly the paths registry code slots name", () => {
    const want = new Set(
      MOE_NODES.flatMap((n) => n.slots.filter((s) => s.kind === "code").map((s) => s.path))
    );
    expect([...codeViewPaths()].sort()).toEqual([...want].sort());
    expect(codeViewPaths().has(RUN)).toBe(true);
    expect(codeViewPaths().has("apps/api/.env")).toBe(false);
  });

  it("production reads only the bundle; a path outside the allowlist is never read", () => {
    __setCodeViewBundleForTests({ commit: "abc1234", files: { [RUN]: "one\ntwo\nthree" } });
    const src = codeViewSource(RUN, { production: true, commit: null });
    expect(src).toEqual({ text: "one\ntwo\nthree", source: "bundle", commit: "abc1234" });
    // The deploy's COMMIT_SHA wins over the bundle's.
    expect(codeViewSource(RUN, { production: true, commit: "def5678" })?.commit).toBe("def5678");
    expect(codeViewSource("package.json", { production: true })).toBeNull();
    // Not bundled: nothing, never a read from disk.
    __setCodeViewBundleForTests({ commit: null, files: {} });
    expect(codeViewSource(RUN, { production: true })).toBeNull();
  });

  it("a local server reads the working tree", () => {
    const src = codeViewSource(RUN, { production: false, commit: null });
    expect(src?.source).toBe("working-tree");
    expect(src?.text).toContain("export async function runAgentTurn");
  });

  it("slices 1-based inclusive ranges, clamped, and caps the lines", () => {
    const src = { text: "a\nb\nc\nd", source: "bundle" as const, commit: null };
    expect(sliceCode(RUN, src, 2, 3)).toMatchObject({
      from: 2,
      to: 3,
      total: 4,
      lines: ["b", "c"],
    });
    expect(sliceCode(RUN, src, 3, 99)).toMatchObject({ from: 3, to: 4, lines: ["c", "d"] });
    expect(sliceCode(RUN, src)).toMatchObject({ from: 1, to: 4 });
    const big = { ...src, text: "x\n".repeat(CODE_VIEW_MAX_LINES + 50) };
    expect(sliceCode(RUN, big).lines).toHaveLength(CODE_VIEW_MAX_LINES);
  });
});

describe("GET /admin/moe/bench/code", () => {
  it("401 signed out, 403 for a member (no audit row)", async () => {
    const out = await build(null);
    expect(
      (await out.fastify.inject({ url: `/admin/moe/bench/code?path=${RUN}` })).statusCode
    ).toBe(401);
    await out.fastify.close();
    const m = await build("u-member");
    const res = await m.fastify.inject({ url: `/admin/moe/bench/code?path=${RUN}` });
    expect(res.statusCode).toBe(403);
    expect(m.audits).toHaveLength(0);
    await m.fastify.close();
  });

  it("serves a registry path's lines to an admin, audited", async () => {
    const { fastify, audits } = await build("u-admin");
    const res = await fastify.inject({
      url: `/admin/moe/bench/code?path=${encodeURIComponent(RUN)}&from=1&to=5`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ path: RUN, from: 1, to: 5 });
    expect(body.lines).toHaveLength(5);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("refuses any path no code slot names, and a bad range", async () => {
    const { fastify } = await build("u-admin");
    for (const p of ["apps/api/.env", "../../etc/passwd", "apps/api/src/moe-next/agent.ts"]) {
      const res = await fastify.inject({
        url: `/admin/moe/bench/code?path=${encodeURIComponent(p)}`,
      });
      expect(res.statusCode, p).toBe(404);
      expect(res.json().error).toBe("not_a_registry_path");
    }
    expect(
      (await fastify.inject({ url: `/admin/moe/bench/code?path=${RUN}&from=9&to=3` })).statusCode
    ).toBe(400);
    expect((await fastify.inject({ url: `/admin/moe/bench/code` })).statusCode).toBe(400);
    await fastify.close();
  });
});
