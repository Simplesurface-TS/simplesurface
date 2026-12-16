/**
 * Auto-pin cited sources (redesign PR-8). The pure collector always runs; the
 * pin functions are DB-backed (CI db-tests; skip without DATABASE_URL).
 *
 * The invariant this protects: a cited source ends up pinned (saved_at NOT
 * NULL), so the ephemeral-source GC — which deletes only `saved_at IS NULL`
 * rows — can never delete cited evidence. Pinning is idempotent (only unpinned
 * rows are touched, so an analyst-set pin is never clobbered).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../db/index.js";
import {
  collectCitedSourceIds,
  pinWorkspaceSourceIds,
  pinCitedChatSources,
} from "../pin-cited-sources.js";

describe("collectCitedSourceIds (pure)", () => {
  it("gathers workspace_sources ids from a table's per-cell citations", () => {
    const content = {
      rows: [
        { id: "r1", cells: {}, citations: { c0: { sourceId: "id-1", rank: 1 } } },
        {
          id: "r2",
          cells: {},
          citations: { c0: { sourceId: "id-2" }, c1: { sourceId: "id-3" } },
        },
      ],
    };
    expect(collectCitedSourceIds(content)).toEqual(["id-1", "id-2", "id-3"]);
  });

  it("returns [] for non-table blocks or blocks without citations", () => {
    expect(collectCitedSourceIds({ text: "a note" })).toEqual([]);
    expect(collectCitedSourceIds({ rows: [{ id: "r", cells: {} }] })).toEqual([]);
    expect(collectCitedSourceIds(null)).toEqual([]);
    expect(collectCitedSourceIds({ rows: "nope" })).toEqual([]);
    expect(collectCitedSourceIds({ rows: [{ citations: { c: { sourceId: 42 } } }] })).toEqual([]);
  });
});

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("pin functions (DB-backed)", () => {
  const orgId = "00000000-0000-0000-0000-0000000008a1";
  const userId = "00000000-0000-0000-0000-0000000008a2";
  const wsId = "00000000-0000-0000-0000-0000000008a3";
  const runId = "00000000-0000-0000-0000-0000000008a4";
  // workspace_sources rows: one to pin by id, one pinned-already, one by url.
  const srcByIdId = "00000000-0000-0000-0000-0000000008b1";
  const srcPinnedId = "00000000-0000-0000-0000-0000000008b2";
  const srcByUrlId = "00000000-0000-0000-0000-0000000008b3";
  const CITED_URL = "https://example.com/cited";
  const PINNED_AT = new Date("2020-01-01T00:00:00Z");

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let db: Database;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(runtime) as unknown as Database;

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_08a1', 'Org 8')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${userId}, 'u08a2@rls.test', 'U8', 'clerk_u_08a2') ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
      (${wsId}, 'WS 8', ${userId}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      (${wsId}, ${userId}, 'owner') ON CONFLICT DO NOTHING`;
    await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
      (${runId}, ${wsId}, ${userId}, 'r') ON CONFLICT (id) DO NOTHING`;
    // A cited chat source (moe_sources) whose URL bridges to srcByUrl.
    await migrator`INSERT INTO moe_sources (workspace_id, session_id, source_id, url, title) VALUES
      (${wsId}, ${runId}, 's1', ${CITED_URL}, 'Cited') ON CONFLICT DO NOTHING`;
    await migrator`INSERT INTO workspace_sources (id, workspace_id, type, reference, saved_at) VALUES
      (${srcByIdId}, ${wsId}, 'web_url', ${migrator.json({ url: "https://a.example" })}, NULL),
      (${srcPinnedId}, ${wsId}, 'web_url', ${migrator.json({ url: "https://b.example" })}, ${PINNED_AT}),
      (${srcByUrlId}, ${wsId}, 'web_url', ${migrator.json({ url: CITED_URL })}, NULL)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM workspace_sources WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM moe_sources WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM moe_runs WHERE id = ${runId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await runtime.end();
  });

  it("pinWorkspaceSourceIds pins an unpinned row and never clobbers a pinned one", async () => {
    await pinWorkspaceSourceIds(
      db,
      { userId, orgId },
      { workspaceId: wsId, sourceIds: [srcByIdId, srcPinnedId] }
    );
    const [pinned] = await migrator`SELECT saved_at FROM workspace_sources WHERE id = ${srcByIdId}`;
    expect(pinned.saved_at).not.toBeNull();
    // The already-pinned row keeps its ORIGINAL timestamp (COALESCE / isNull guard).
    const [kept] = await migrator`SELECT saved_at FROM workspace_sources WHERE id = ${srcPinnedId}`;
    expect(new Date(kept.saved_at as string).getTime()).toBe(PINNED_AT.getTime());
  });

  it("pinCitedChatSources pins the bridged workspace_sources row by URL", async () => {
    await pinCitedChatSources(
      db,
      { userId, orgId },
      { workspaceId: wsId, sessionId: runId, sourceIds: ["s1"] }
    );
    const [row] = await migrator`SELECT saved_at FROM workspace_sources WHERE id = ${srcByUrlId}`;
    expect(row.saved_at).not.toBeNull();
  });
});
