/**
 * DB-backed integration test for the ORG-erasure engine.
 *
 * This is the proof that "Delete organization" actually destroys the
 * whole org's content + files while keeping the financial shell. It
 * builds a team org O with two members A and B:
 *   - wsA (owned by A) and wsB (owned by B), each with content
 *     (documents, canvas, chats, sources, knowledge, skill runs);
 *   - B is also a cross-member of wsA (membership must be removed);
 *   - org-scoped rows that normally cascade off orgs: org_seat_caps +
 *     canvas_templates (must be deleted since the shell survives);
 *   - retained financial records: a metered_usage_event with org_id = O
 *     (org attribution must SURVIVE — the whole reason we keep a shell)
 *     and an org credit account;
 *   - a bystander user C in a DIFFERENT org with its own workspace +
 *     canvas template (must be completely untouched).
 *
 * Then it erases O and asserts: both workspaces + content GONE, org
 * shell RETAINED + scrubbed + soft-deleted, org-scoped rows gone,
 * financial rows retained with a still-valid org FK, members' user rows
 * intact, the bystander org untouched, GCS handed exactly the two ws
 * ids, idempotency, and the unknown-org no-op.
 *
 * Runs only against a real Postgres (CI `db-tests` job, or a local dev
 * DB). Uses the migrator URL because erasure runs on the BYPASSRLS
 * handle. SKIP_DB_TESTS=1 opts out locally.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eraseOrg } from "../erase-user.js";
import type { Database } from "../../db/index.js";

const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
const RUN =
  typeof MIGRATOR_URL === "string" && MIGRATOR_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("eraseOrg — complete organisation erasure", () => {
  const sqlc = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(sqlc) as unknown as Database;

  // Identities under test.
  const A = randomUUID(); // org member, owns wsA
  const B = randomUUID(); // org member, owns wsB
  const C = randomUUID(); // bystander in a different org
  const O = randomUUID(); // the org being deleted
  const otherOrg = randomUUID(); // C's org (untouched)
  const clerkOrgO = `org_del_${O.slice(0, 8)}`;
  const wsA = randomUUID();
  const wsB = randomUUID();
  const wsC = randomUUID();
  const runA = randomUUID();
  const orgCredit = randomUUID();
  const orgUsageKey = `usage_${O.slice(0, 8)}`;
  const tplO = randomUUID();
  const tplOther = randomUUID();
  const tag = O.slice(0, 8);

  // Injected GCS deleter — records the ids it was asked to purge.
  const gcsCalls: string[][] = [];
  const deleteWorkspaceObjects = async (ids: string[]) => {
    gcsCalls.push(ids);
    return { ok: ids, failed: [] as Array<{ id: string; error: string }> };
  };

  beforeAll(async () => {
    await sqlc`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${A}, ${`a-${tag}@test.invalid`}, 'Member A', ${`user_${tag}_a`}),
      (${B}, ${`b-${tag}@test.invalid`}, 'Member B', ${`user_${tag}_b`}),
      (${C}, ${`c-${tag}@test.invalid`}, 'Bystander C', ${`user_${tag}_c`})`;

    await sqlc`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES
      (${O}, ${clerkOrgO}, 'Doomed Team', false),
      (${otherOrg}, ${`org_other_${tag}`}, 'Other Org', false)`;

    await sqlc`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
      (${wsA}, 'WS A', ${A}, ${O}),
      (${wsB}, 'WS B', ${B}, ${O}),
      (${wsC}, 'WS C', ${C}, ${otherOrg})`;

    await sqlc`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      (${wsA}, ${A}, 'owner'),
      (${wsA}, ${B}, 'editor'),
      (${wsB}, ${B}, 'owner'),
      (${wsC}, ${C}, 'owner')`;

    // ── content under the org's workspaces (all should vanish) ──
    await sqlc`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, uploaded_by, updated_by)
      VALUES (${randomUUID()}, ${wsA}, 'A Doc', 'docx', 'application/x', 0, ${A}, ${A})`;
    await sqlc`INSERT INTO canvas_states (workspace_id, user_id, updated_by) VALUES (${wsA}, ${A}, ${A})`;
    await sqlc`INSERT INTO moe_runs (id, workspace_id, user_id) VALUES (${runA}, ${wsA}, ${A})`;
    await sqlc`INSERT INTO moe_messages (id, run_id, role, sequence_num) VALUES (${randomUUID()}, ${runA}, 'user', 1)`;
    await sqlc`INSERT INTO moe_sources (id, workspace_id, session_id, source_id, url, title)
      VALUES (${randomUUID()}, ${wsA}, ${randomUUID()}, 's1', 'http://x', 'Src')`;
    await sqlc`INSERT INTO workspace_entities (id, workspace_id, type, canonical_name)
      VALUES (${randomUUID()}, ${wsA}, 'company', 'Acme')`;
    await sqlc`INSERT INTO workspace_sources (id, workspace_id, type, reference)
      VALUES (${randomUUID()}, ${wsA}, 'web_url', ${JSON.stringify({ url: "http://x" })}::jsonb)`;
    await sqlc`INSERT INTO skill_runs (id, workspace_id, user_id, skill_name, skill_version, status)
      VALUES (${randomUUID()}, ${wsA}, ${A}, 'forecast', '1', 'completed')`;
    await sqlc`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, uploaded_by, updated_by)
      VALUES (${randomUUID()}, ${wsB}, 'B Doc', 'docx', 'application/x', 0, ${B}, ${B})`;

    // ── org-scoped rows that cascade off orgs (shell survives → explicit) ──
    await sqlc`INSERT INTO org_seat_caps (org_id, user_id, monthly_cap_credits) VALUES
      (${O}, ${A}, 100),
      (${O}, ${B}, 100)`;
    await sqlc`INSERT INTO canvas_templates (id, org_id, name) VALUES
      (${tplO}, ${O}, 'Org Template')`;

    // ── retained financial records (org attribution must survive) ──
    await sqlc`INSERT INTO credit_accounts (id, owner_type, owner_id, plan)
      VALUES (${orgCredit}, 'org', ${O}, 'team')`;
    await sqlc`INSERT INTO metered_usage_events
        (idempotency_key, org_id, workspace_id, provider, operation, margin_pct, credit_value_usd)
      VALUES (${orgUsageKey}, ${O}, ${wsA}, 'anthropic', 'skill_run', '0.3', '0.001')`;

    // ── bystander org (fully untouched) ──
    await sqlc`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, uploaded_by, updated_by)
      VALUES (${randomUUID()}, ${wsC}, 'C Doc', 'docx', 'application/x', 0, ${C}, ${C})`;
    await sqlc`INSERT INTO canvas_templates (id, org_id, name) VALUES
      (${tplOther}, ${otherOrg}, 'Other Template')`;
  });

  afterAll(async () => {
    for (const wsId of [wsA, wsB, wsC]) {
      await sqlc`DELETE FROM skill_runs WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM workspace_entities WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM workspace_sources WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM moe_sources WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM canvas_states WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM documents WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    }
    await sqlc`DELETE FROM metered_usage_events WHERE idempotency_key = ${orgUsageKey}`;
    await sqlc`DELETE FROM credit_accounts WHERE id = ${orgCredit}`;
    await sqlc`DELETE FROM org_seat_caps WHERE org_id IN (${O}, ${otherOrg})`;
    await sqlc`DELETE FROM canvas_templates WHERE org_id IN (${O}, ${otherOrg})`;
    await sqlc`DELETE FROM workspaces WHERE id IN (${wsA}, ${wsB}, ${wsC})`;
    await sqlc`DELETE FROM orgs WHERE id IN (${O}, ${otherOrg})`;
    await sqlc`DELETE FROM users WHERE id IN (${A}, ${B}, ${C})`;
    await sqlc.end();
  });

  const count = async (q: postgres.PendingQuery<postgres.Row[]>): Promise<number> => {
    const rows = await q;
    return Number((rows[0] as { c: string | number }).c);
  };

  it("erases the whole org's content + files while retaining a de-identified financial shell", async () => {
    const result = await eraseOrg(db, clerkOrgO, { deleteWorkspaceObjects });

    // ── return shape ──
    expect(result.found).toBe(true);
    expect(result.orgId).toBe(O);
    expect(result.tombstoned).toBe(true);
    expect(result.workspacesDeleted).toBe(2);
    expect([...result.deletedWorkspaceIds].sort()).toEqual([wsA, wsB].sort());

    // ── both workspaces + all their content gone ──
    expect(await count(sqlc`SELECT count(*) c FROM workspaces WHERE org_id = ${O}`)).toBe(0);
    expect(
      await count(sqlc`SELECT count(*) c FROM documents WHERE workspace_id IN (${wsA}, ${wsB})`)
    ).toBe(0);
    expect(
      await count(sqlc`SELECT count(*) c FROM canvas_states WHERE workspace_id = ${wsA}`)
    ).toBe(0);
    expect(await count(sqlc`SELECT count(*) c FROM moe_runs WHERE id = ${runA}`)).toBe(0);
    expect(await count(sqlc`SELECT count(*) c FROM moe_sources WHERE workspace_id = ${wsA}`)).toBe(
      0
    );
    expect(
      await count(sqlc`SELECT count(*) c FROM workspace_entities WHERE workspace_id = ${wsA}`)
    ).toBe(0);
    expect(
      await count(sqlc`SELECT count(*) c FROM workspace_sources WHERE workspace_id = ${wsA}`)
    ).toBe(0);
    expect(await count(sqlc`SELECT count(*) c FROM skill_runs WHERE workspace_id = ${wsA}`)).toBe(
      0
    );
    // memberships (incl. B's cross-membership on wsA) gone with the workspaces.
    expect(
      await count(
        sqlc`SELECT count(*) c FROM workspace_members WHERE workspace_id IN (${wsA}, ${wsB})`
      )
    ).toBe(0);

    // ── org-scoped rows explicitly cleared (shell survives, no cascade) ──
    expect(await count(sqlc`SELECT count(*) c FROM org_seat_caps WHERE org_id = ${O}`)).toBe(0);
    expect(await count(sqlc`SELECT count(*) c FROM canvas_templates WHERE org_id = ${O}`)).toBe(0);

    // ── org row RETAINED as a scrubbed, soft-deleted shell ──
    const shell = await sqlc`SELECT name, deleted_at FROM orgs WHERE id = ${O}`;
    expect(shell).toHaveLength(1);
    expect((shell[0] as { name: string }).name).toBe("Deleted organization");
    expect((shell[0] as { deleted_at: Date | null }).deleted_at).not.toBeNull();

    // ── financial records retained; org attribution SURVIVES on the shell ──
    const usage =
      await sqlc`SELECT org_id, workspace_id FROM metered_usage_events WHERE idempotency_key = ${orgUsageKey}`;
    expect(usage).toHaveLength(1);
    expect((usage[0] as { org_id: string }).org_id).toBe(O); // retained, not nulled
    expect((usage[0] as { workspace_id: string | null }).workspace_id).toBeNull(); // ws deleted → SET NULL
    expect(await count(sqlc`SELECT count(*) c FROM credit_accounts WHERE id = ${orgCredit}`)).toBe(
      1
    );

    // ── members' user rows untouched ──
    expect(await count(sqlc`SELECT count(*) c FROM users WHERE id IN (${A}, ${B})`)).toBe(2);

    // ── bystander org fully untouched ──
    expect(
      await count(sqlc`SELECT count(*) c FROM workspaces WHERE id = ${wsC} AND owner_id = ${C}`)
    ).toBe(1);
    expect(await count(sqlc`SELECT count(*) c FROM documents WHERE workspace_id = ${wsC}`)).toBe(1);
    expect(
      await count(sqlc`SELECT count(*) c FROM canvas_templates WHERE org_id = ${otherOrg}`)
    ).toBe(1);
    const otherShell = await sqlc`SELECT name, deleted_at FROM orgs WHERE id = ${otherOrg}`;
    expect((otherShell[0] as { name: string }).name).toBe("Other Org");
    expect((otherShell[0] as { deleted_at: Date | null }).deleted_at).toBeNull();

    // ── GCS handed EXACTLY the two workspace ids ──
    expect(gcsCalls).toHaveLength(1);
    expect([...gcsCalls[0]].sort()).toEqual([wsA, wsB].sort());
  });

  it("is idempotent — a replay finds no workspaces and doesn't re-touch the shell or GCS", async () => {
    const before = await sqlc`SELECT deleted_at FROM orgs WHERE id = ${O}`;
    const callsBefore = gcsCalls.length;

    const result = await eraseOrg(db, clerkOrgO, { deleteWorkspaceObjects });
    expect(result.found).toBe(true);
    expect(result.workspacesDeleted).toBe(0);
    expect(result.deletedWorkspaceIds).toHaveLength(0);

    // deleted_at unchanged (COALESCE guard); no GCS call for an empty set.
    const ts = (rows: postgres.Row[]): number =>
      new Date((rows[0] as { deleted_at: string | Date }).deleted_at).getTime();
    const after = await sqlc`SELECT deleted_at FROM orgs WHERE id = ${O}`;
    expect(ts(after)).toBe(ts(before));
    expect(gcsCalls.length).toBe(callsBefore);
    // financial shell still intact after the replay.
    expect(
      await count(
        sqlc`SELECT count(*) c FROM metered_usage_events WHERE idempotency_key = ${orgUsageKey}`
      )
    ).toBe(1);
  });

  it("is a no-op when no org matches the Clerk id", async () => {
    const result = await eraseOrg(db, `org_missing_${tag}`, { deleteWorkspaceObjects });
    expect(result.found).toBe(false);
    expect(result.orgId).toBeNull();
    expect(result.workspacesDeleted).toBe(0);
  });
});
