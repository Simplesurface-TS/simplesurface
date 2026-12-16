/**
 * Registry persona boot-guard — 2026-06-18 prod-down regression lock.
 *
 * # What broke
 *
 * The Moe orchestrator loads the `moe-analyst` persona on EVERY run.
 * Personas are `.md` files copied into `dist/personas/` by the build
 * (`scripts/copy-skill-assets.mjs`); `tsc` alone doesn't copy them.
 * When a revert deleted that copy step, the production image shipped
 * zero personas. The server still booted (health/ready green), but the
 * instant a run started it threw `PersonaNotFoundError` AFTER the SSE
 * stream had opened — so the error couldn't reach the client and every
 * run hung silently on "Running…".
 *
 * # The guard
 *
 * `registryPlugin` now fails closed in production: if `moe-analyst`
 * isn't loaded it throws during registration, so the process never
 * becomes ready, Cloud Run keeps the prior healthy revision, and the
 * breakage is visible at deploy time instead of to users. Dev/test (or
 * any non-production env) never trip it — they may legitimately run
 * against an un-built tree.
 *
 * These tests lock that contract. Empty persona/tool dirs load to zero
 * entries WITHOUT a loader error (loader.ts: "missing dir = zero
 * personas, not an error"), so the guard is the deterministic thrower.
 */

import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import registryPlugin from "../registry.js";

/** Throwaway api-root with empty `personas/` + `registry-tools/`. */
function makeEmptyApiRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "registry-guard-"));
  mkdirSync(path.join(root, "personas"), { recursive: true });
  mkdirSync(path.join(root, "registry-tools"), { recursive: true });
  return root;
}

describe("registry plugin — persona boot guard", () => {
  const originalEnv = process.env.NODE_ENV;
  const tmpRoots: string[] = [];

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    for (const root of tmpRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses to boot in production when the moe-analyst persona is missing", async () => {
    const apiRoot = makeEmptyApiRoot();
    tmpRoots.push(apiRoot);
    process.env.NODE_ENV = "production";

    const app = Fastify();
    app.register(registryPlugin, { apiRoot });

    await expect(app.ready()).rejects.toThrow(/moe-analyst/);
    await app.close();
  });

  it("boots in non-production even with zero personas (guard is production-only)", async () => {
    const apiRoot = makeEmptyApiRoot();
    tmpRoots.push(apiRoot);
    process.env.NODE_ENV = "test";

    const app = Fastify();
    app.register(registryPlugin, { apiRoot });

    await expect(app.ready()).resolves.toBeDefined();
    expect(app.registry.listPersonas()).toHaveLength(0);
    await app.close();
  });
});
