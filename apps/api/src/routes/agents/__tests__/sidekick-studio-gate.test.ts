/**
 * Regression: POST /api/agents/sidekick must be Studio-entitlement gated.
 *
 * CTPO review of Sprint 4 (2026-07-08): Sidekick drafts a NEW agent and makes
 * a metered provider inference call, but shipped ungated. It takes no `:id`,
 * so — unlike PATCH/DELETE on an agent you already own, which RLS scopes to
 * pre-lock builders — an unentitled user could invoke Studio's drafting model
 * with Studio locked. That is a clean bypass of the $24 unlock, and of this
 * file's own doctrine ("every route that lets a user set up a NEW Studio
 * capability runs requireStudioEntitlement"). The three sibling create-routes
 * (agents POST, connectors POST, user-keys POST) were gated; this one was
 * missed.
 *
 * This asserts the gate is *wired*. entitlement.test.ts covers the guard's
 * own logic (admins pass, 'paid' passes, flag-off is a no-op).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const routeSrc = readFileSync(resolve(here, "../index.ts"), "utf8");

/**
 * Registration snippet for `fastify.<verb>(... "<routePath>"`, scoped by verb:
 * `"/api/agents"` also appears as a GET, which is deliberately ungated
 * (listing the agents you already own stays free).
 */
function registrationFor(verb: "post" | "get", routePath: string): string {
  const needle = `fastify.${verb}(`;
  let from = 0;
  for (;;) {
    const start = routeSrc.indexOf(needle, from);
    if (start === -1) break;
    const window = routeSrc.slice(start, start + 320);
    // The path literal must be the FIRST string in this registration, which
    // also stops "/api/agents" from matching the "/api/agents/sidekick" route.
    const pathIdx = window.indexOf(`"${routePath}"`);
    if (pathIdx !== -1 && pathIdx < 60) return window;
    from = start + needle.length;
  }
  throw new Error(`${verb.toUpperCase()} ${routePath} not registered`);
}

describe("Studio entitlement gates on agents routes", () => {
  it("POST /api/agents/sidekick is gated (drafts a new agent + spends metered inference)", () => {
    expect(registrationFor("post", "/api/agents/sidekick")).toContain(
      "preHandler: requireStudioEntitlement(fastify)"
    );
  });

  it("POST /api/agents is gated (creates a new Studio capability)", () => {
    expect(registrationFor("post", "/api/agents")).toContain(
      "preHandler: requireStudioEntitlement(fastify)"
    );
  });

  it("GET /api/agents stays ungated (reading what you already own is free)", () => {
    expect(registrationFor("get", "/api/agents")).not.toContain("requireStudioEntitlement");
  });
});
