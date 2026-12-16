import type { FastifyInstance } from "fastify";

/**
 * Internal registry debug routes. Read-only views of the loaded
 * registry state. Gated by the `X-Internal-Token` header check
 * decorated onto the Fastify instance by `plugins/registry.ts`.
 *
 * These routes are useful for:
 *  - smoke-testing after a deploy (are the expected personas present?)
 *  - confirming a hot-reload picked up an edit
 *  - answering support tickets about why a persona isn't visible to
 *    a given org
 *
 * The response shape is deliberately reduced — persona bodies and
 * Zod schema instances are NOT returned, because they contain prompt
 * text that shouldn't leak to casual observers, and schema objects
 * wouldn't survive JSON serialisation cleanly anyway.
 *
 * Sprint 16 §3.3 rename: routes previously at /internal/registry/skills
 * now live at /internal/registry/personas. Operator tooling that
 * called the old paths will get 404 — internal/registry is gated by
 * INTERNAL_API_TOKEN so the surface is small (Joshua's runbooks);
 * URL contract change is documented in the Phase 1 plan.
 */
export default async function internalRegistryRoutes(fastify: FastifyInstance): Promise<void> {
  // Gate every route in this file behind the internal-token check.
  fastify.addHook("onRequest", fastify.requireInternalToken);

  /**
   * GET /internal/registry/personas
   *
   * Optional ?orgId=<id> filters to personas visible to that org. Use
   * `orgId=*` explicitly to get the unfiltered list (mapped to no
   * filter internally), or omit the query param.
   */
  fastify.get<{ Querystring: { orgId?: string } }>(
    "/internal/registry/personas",
    async (request) => {
      const rawOrg = request.query.orgId?.trim();
      const orgId = !rawOrg || rawOrg === "*" ? undefined : rawOrg;
      const personas = fastify.registry.listPersonas(orgId);
      return personas.map((p) => ({
        name: p.name,
        description: p.description,
        trigger_keywords: p.trigger_keywords,
        allowed_tools: p.allowed_tools,
        allowed_orgs: p.allowed_orgs,
      }));
    }
  );

  /**
   * GET /internal/registry/tools
   *
   * Optional ?persona=<name> narrows the response to the tools that
   * persona is allowed to invoke. When omitted, returns every
   * registered tool.
   */
  fastify.get<{ Querystring: { persona?: string } }>(
    "/internal/registry/tools",
    async (request) => {
      const personaName = request.query.persona?.trim() || undefined;
      const tools = fastify.registry.listTools(personaName);
      return tools.map((t) => ({
        name: t.name,
        description: t.description,
        metadata: t.metadata,
      }));
    }
  );
}
