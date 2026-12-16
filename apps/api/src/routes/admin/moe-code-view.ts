/**
 * GET /admin/moe/bench/code?path=&from=&to= (NEEDS API 4): the source of a registry code slot, read-only, as the
 * deployed build has it (lib/moe-code-view.ts). Platform admins only. A path no registry code slot names is a 404,
 * whatever the file system holds: there is no arbitrary file read.
 */
import type { FastifyInstance } from "fastify";
import { MoeCodeViewQuerySchema } from "@simplesurface/shared";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { codeViewPaths, codeViewSource, sliceCode } from "../../lib/moe-code-view.js";

export default async function adminMoeCodeViewRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/admin/moe/bench/code",
    {
      onRequest: [fastify.authenticate],
      preHandler: requirePlatformAdmin(fastify, { action: "admin.moe_bench.code" }),
    },
    async (request, reply) => {
      const q = MoeCodeViewQuerySchema.safeParse(request.query);
      if (!q.success) return reply.code(400).send({ error: "bad_query" });
      const { path, from, to } = q.data;
      if (from !== undefined && to !== undefined && to < from)
        return reply.code(400).send({ error: "bad_range" });
      if (!codeViewPaths().has(path)) return reply.code(404).send({ error: "not_a_registry_path" });
      const src = codeViewSource(path);
      if (!src) return reply.code(404).send({ error: "not_in_build" });
      return sliceCode(path, src, from, to);
    }
  );
}
