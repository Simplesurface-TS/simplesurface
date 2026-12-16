/**
 * DB-backed integration test for the account-erasure engine.
 *
 * This is the proof that "Delete account" actually destroys everything.
 * It builds a realistic graph for a user U:
 *   - a personal org + personal workspace with full content (documents,
 *     canvas, chats, sources, knowledge, skill runs, spawn artifacts,
 *     connector consents);
 *   - personal-scoped data: BYOK keys, demo allowance, a Studio expert,
 *     a connector, an agent, a folder;
 *   - financial records: a credit account + a payment;
 *   - a SHARED workspace U owns with a teammate V (must be reassigned,
 *     not deleted);
 *   - a workspace owned by W that U is merely a member of (U's
 *     membership removed; W's workspace + content untouched);
 *   - global attribution on moe_models (must be nulled, row kept).
 *
 * Then it erases U and asserts: personal data + content GONE, team data
 * PRESERVED, financial records RETAINED, the users row anonymised to a
 * PII-free tombstone, idempotency, and the system-sentinel guard.
 *
 * Runs only against a real Postgres (CI `db-tests` job, or a local dev
 * DB). Uses the migrator URL because erasure runs on the BYPASSRLS
 * handle. SKIP_DB_TESTS=1 opts out locally.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eraseUser, runErasureSweep, PROTECTED_SYSTEM_USER_IDS } from "../erase-user.js";
import { hashEmailForRefarmGuard } from "../credits/trial-refarm-guard.js";
import type { Database } from "../../db/index.js";

const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
const RUN =
  typeof MIGRATOR_URL === "string" && MIGRATOR_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("eraseUser — complete account erasure", () => {
  const sqlc = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(sqlc) as unknown as Database;

  // Identities under test.
  const U = randomUUID(); // the account being erased
  const V = randomUUID(); // teammate on a shared workspace U owns
  const W = randomUUID(); // owner of a workspace U is merely a member of
  const personalOrg = randomUUID();
  const sharedOrg = randomUUID();
  const wOrg = randomUUID();
  const personalWs = randomUUID();
  const sharedWs = randomUUID();
  const wWs = randomUUID();
  const uRun = randomUUID(); // U's chat in the personal ws
  const uRunShared = randomUUID(); // U's chat in the SHARED ws (still U's data)
  const vRunShared = randomUUID(); // V's chat in the shared ws (must survive)
  const uConnector = randomUUID();
  const creditAccount = randomUUID();
  const moeModelRow = randomUUID();
  const evalOfU = randomUUID(); // W's bench eval whose plan copied U's chat (must go)
  const evalOfV = randomUUID(); // W's bench eval whose plan copied V's chat (must survive)
  const tag = U.slice(0, 8);

  beforeAll(async () => {
    // ── users ──
    await sqlc`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${U}, ${`u-${tag}@test.invalid`}, 'User U', ${`user_${tag}_u`}),
      (${V}, ${`v-${tag}@test.invalid`}, 'User V', ${`user_${tag}_v`}),
      (${W}, ${`w-${tag}@test.invalid`}, 'User W', ${`user_${tag}_w`})`;
    // Where U's sign-up came from (migration 0145): must not survive erasure.
    await sqlc`UPDATE users SET signup_attribution = '{"utmSource":"google","landingPath":"/pricing"}'::jsonb
      WHERE id = ${U}`;

    // ── orgs ──
    await sqlc`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES
      (${personalOrg}, ${`org_${tag}_p`}, 'U Personal', true),
      (${sharedOrg}, ${`org_${tag}_s`}, 'Shared Team', false),
      (${wOrg}, ${`org_${tag}_w`}, 'W Personal', true)`;

    // ── workspaces ──
    await sqlc`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
      (${personalWs}, 'U Personal WS', ${U}, ${personalOrg}),
      (${sharedWs}, 'Shared WS', ${U}, ${sharedOrg}),
      (${wWs}, 'W WS', ${W}, ${wOrg})`;

    // ── memberships ──
    await sqlc`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      (${personalWs}, ${U}, 'owner'),
      (${sharedWs}, ${U}, 'owner'),
      (${sharedWs}, ${V}, 'editor'),
      (${wWs}, ${W}, 'owner'),
      (${wWs}, ${U}, 'editor')`;

    // ── workspace content (personal ws — all should vanish) ──
    await sqlc`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, uploaded_by, updated_by)
      VALUES (${randomUUID()}, ${personalWs}, 'P Doc', 'docx', 'application/x', 0, ${U}, ${U})`;
    await sqlc`INSERT INTO canvas_states (workspace_id, user_id, updated_by) VALUES (${personalWs}, ${U}, ${U})`;
    await sqlc`INSERT INTO moe_runs (id, workspace_id, user_id) VALUES (${uRun}, ${personalWs}, ${U})`;
    await sqlc`INSERT INTO moe_messages (id, run_id, role, sequence_num) VALUES (${randomUUID()}, ${uRun}, 'user', 1)`;
    await sqlc`INSERT INTO moe_sources (id, workspace_id, session_id, source_id, url, title)
      VALUES (${randomUUID()}, ${personalWs}, ${randomUUID()}, 's1', 'http://x', 'Src')`;
    await sqlc`INSERT INTO workspace_entities (id, workspace_id, type, canonical_name)
      VALUES (${randomUUID()}, ${personalWs}, 'company', 'Acme')`;
    await sqlc`INSERT INTO workspace_sources (id, workspace_id, type, reference)
      VALUES (${randomUUID()}, ${personalWs}, 'web_url', ${JSON.stringify({ url: "http://x" })}::jsonb)`;
    await sqlc`INSERT INTO skill_runs (id, workspace_id, user_id, skill_name, skill_version, status)
      VALUES (${randomUUID()}, ${personalWs}, ${U}, 'forecast', '1', 'completed')`;
    await sqlc`INSERT INTO moe_run_spawn_artifacts
        (id, workspace_id, user_id, moe_run_id, block_id, block_type, content, geometry)
      VALUES (${randomUUID()}, ${personalWs}, ${U}, ${uRun}, 'b1', 'note',
              ${JSON.stringify({})}::jsonb, ${JSON.stringify({})}::jsonb)`;

    // ── personal-scoped data ──
    await sqlc`INSERT INTO connectors (id, owner_user_id, name, url_template)
      VALUES (${uConnector}, ${U}, 'My Connector', 'http://x/{q}')`;
    await sqlc`INSERT INTO moe_connector_consents (id, run_id, connector_id, user_id)
      VALUES (${randomUUID()}, ${uRun}, ${uConnector}, ${U})`;
    await sqlc`INSERT INTO agents (id, owner_user_id, name) VALUES (${randomUUID()}, ${U}, 'My Agent')`;
    await sqlc`INSERT INTO user_api_keys (id, user_id, provider, encrypted_key)
      VALUES (${randomUUID()}, ${U}, 'anthropic', ${JSON.stringify({ key: "sk" })}::jsonb)`;
    await sqlc`INSERT INTO workspace_folders (id, user_id, name) VALUES (${randomUUID()}, ${U}, 'My Folder')`;

    // ── financial records (retained, de-identified) ──
    await sqlc`INSERT INTO credit_accounts (id, owner_type, owner_id, plan)
      VALUES (${creditAccount}, 'user', ${U}, 'individual')`;
    await sqlc`INSERT INTO payments (id, user_id, account_id, kind, credits, amount_minor, currency, status)
      VALUES (${randomUUID()}, ${U}, ${creditAccount}, 'topup', 300, 50000, 'INR', 'paid')`;

    // ── shared-ws content: U's data (deleted) vs V's data (survives) ──
    await sqlc`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, uploaded_by, updated_by)
      VALUES (${randomUUID()}, ${sharedWs}, 'Team Doc', 'docx', 'application/x', 0, ${U}, ${U})`;
    await sqlc`INSERT INTO moe_runs (id, workspace_id, user_id) VALUES (${uRunShared}, ${sharedWs}, ${U})`;
    await sqlc`INSERT INTO moe_runs (id, workspace_id, user_id) VALUES (${vRunShared}, ${sharedWs}, ${V})`;
    await sqlc`INSERT INTO skill_runs (id, workspace_id, user_id, skill_name, skill_version, status)
      VALUES (${randomUUID()}, ${sharedWs}, ${V}, 'forecast', '1', 'completed')`;

    // ── W's workspace content (fully untouched) ──
    await sqlc`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, uploaded_by, updated_by)
      VALUES (${randomUUID()}, ${wWs}, 'W Doc', 'docx', 'application/x', 0, ${W}, ${W})`;

    // ── another admin's content-store evals that copied chats (review of PR #915, finding 8) ──
    for (const [id, run] of [
      [evalOfU, uRunShared],
      [evalOfV, vRunShared],
    ] as const) {
      await sqlc`INSERT INTO moe_content_evals (id, created_by, draft_hash, live_version, mode, cap_usd, status, plan)
        VALUES (${id}, ${W}, 'h', 0, 'both', 1, 'done',
                ${JSON.stringify([{ sourceRunId: run, messages: ["copied chat text"] }])}::jsonb)`;
    }

    // ── global attribution (nulled, row kept) ──
    await sqlc`INSERT INTO moe_models (id, model_id, updated_by_user_id)
      VALUES (${moeModelRow}, ${`test-model-${tag}`}, ${U})`;
  });

  afterAll(async () => {
    // Best-effort teardown of everything created (some already gone).
    for (const wsId of [personalWs, sharedWs, wWs]) {
      await sqlc`DELETE FROM moe_run_spawn_artifacts WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM skill_runs WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM workspace_entities WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM workspace_sources WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM moe_sources WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM moe_connector_consents WHERE user_id IN (${U}, ${V}, ${W})`;
      await sqlc`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM canvas_states WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM documents WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
      await sqlc`DELETE FROM workspaces WHERE id = ${wsId}`;
    }
    await sqlc`DELETE FROM moe_content_evals WHERE id IN (${evalOfU}, ${evalOfV})`;
    await sqlc`DELETE FROM connectors WHERE owner_user_id IN (${U}, ${V}, ${W})`;
    await sqlc`DELETE FROM agents WHERE owner_user_id IN (${U}, ${V}, ${W})`;
    await sqlc`DELETE FROM workspace_folders WHERE user_id IN (${U}, ${V}, ${W})`;
    await sqlc`DELETE FROM user_api_keys WHERE user_id IN (${U}, ${V}, ${W})`;
    await sqlc`DELETE FROM moe_models WHERE id = ${moeModelRow}`;
    await sqlc`DELETE FROM payments WHERE user_id IN (${U}, ${V}, ${W})`;
    await sqlc`DELETE FROM credit_accounts WHERE owner_id IN (${U}, ${V}, ${W})`;
    await sqlc`DELETE FROM orgs WHERE id IN (${personalOrg}, ${sharedOrg}, ${wOrg})`;
    await sqlc`DELETE FROM users WHERE id IN (${U}, ${V}, ${W})`;
    await sqlc.end();
  });

  const count = async (q: postgres.PendingQuery<postgres.Row[]>): Promise<number> => {
    const rows = await q;
    return Number((rows[0] as { c: string | number }).c);
  };

  it("erases the account completely while preserving team + financial records", async () => {
    const result = await eraseUser(db, U);

    // ── return shape ──
    expect(result.found).toBe(true);
    expect(result.tombstoned).toBe(true);
    expect(result.alreadyErased).toBe(false);
    expect(result.workspacesDeleted).toBe(1); // personal ws
    expect(result.workspacesReassigned).toBe(1); // shared ws → V
    expect(result.personalOrgsDeleted).toBe(1);

    // ── personal workspace + ALL its content gone ──
    expect(await count(sqlc`SELECT count(*) c FROM workspaces WHERE id = ${personalWs}`)).toBe(0);
    expect(
      await count(sqlc`SELECT count(*) c FROM documents WHERE workspace_id = ${personalWs}`)
    ).toBe(0);
    expect(
      await count(sqlc`SELECT count(*) c FROM canvas_states WHERE workspace_id = ${personalWs}`)
    ).toBe(0);
    expect(await count(sqlc`SELECT count(*) c FROM moe_runs WHERE id = ${uRun}`)).toBe(0);
    expect(
      await count(sqlc`SELECT count(*) c FROM moe_sources WHERE workspace_id = ${personalWs}`)
    ).toBe(0);
    expect(
      await count(
        sqlc`SELECT count(*) c FROM workspace_entities WHERE workspace_id = ${personalWs}`
      )
    ).toBe(0);
    expect(
      await count(sqlc`SELECT count(*) c FROM workspace_sources WHERE workspace_id = ${personalWs}`)
    ).toBe(0);
    expect(
      await count(sqlc`SELECT count(*) c FROM moe_run_spawn_artifacts WHERE user_id = ${U}`)
    ).toBe(0);
    expect(
      await count(sqlc`SELECT count(*) c FROM moe_connector_consents WHERE user_id = ${U}`)
    ).toBe(0);

    // ── personal-scoped data gone (incl. BYOK secrets + connectors) ──
    expect(await count(sqlc`SELECT count(*) c FROM user_api_keys WHERE user_id = ${U}`)).toBe(0);
    expect(await count(sqlc`SELECT count(*) c FROM connectors WHERE owner_user_id = ${U}`)).toBe(0);
    expect(await count(sqlc`SELECT count(*) c FROM agents WHERE owner_user_id = ${U}`)).toBe(0);
    expect(await count(sqlc`SELECT count(*) c FROM workspace_folders WHERE user_id = ${U}`)).toBe(
      0
    );
    expect(await count(sqlc`SELECT count(*) c FROM skill_runs WHERE user_id = ${U}`)).toBe(0);

    // ── personal org gone; shared org kept ──
    expect(await count(sqlc`SELECT count(*) c FROM orgs WHERE id = ${personalOrg}`)).toBe(0);
    expect(await count(sqlc`SELECT count(*) c FROM orgs WHERE id = ${sharedOrg}`)).toBe(1);

    // ── shared workspace PRESERVED + reassigned to V ──
    const sharedOwner = await sqlc`SELECT owner_id FROM workspaces WHERE id = ${sharedWs}`;
    expect(sharedOwner).toHaveLength(1);
    expect((sharedOwner[0] as { owner_id: string }).owner_id).toBe(V);
    // V is now an owner-member; U's membership is gone.
    expect(
      await count(
        sqlc`SELECT count(*) c FROM workspace_members WHERE workspace_id = ${sharedWs} AND user_id = ${U}`
      )
    ).toBe(0);
    // The team doc survives but U's attribution is scrubbed.
    const teamDoc =
      await sqlc`SELECT uploaded_by, updated_by FROM documents WHERE workspace_id = ${sharedWs}`;
    expect(teamDoc).toHaveLength(1);
    expect((teamDoc[0] as { uploaded_by: string | null }).uploaded_by).toBeNull();
    expect((teamDoc[0] as { updated_by: string | null }).updated_by).toBeNull();
    // U's chat in the shared ws is deleted; V's chat survives.
    expect(await count(sqlc`SELECT count(*) c FROM moe_runs WHERE id = ${uRunShared}`)).toBe(0);
    expect(await count(sqlc`SELECT count(*) c FROM moe_runs WHERE id = ${vRunShared}`)).toBe(1);
    expect(await count(sqlc`SELECT count(*) c FROM skill_runs WHERE user_id = ${V}`)).toBe(1);

    // ── an eval that copied U's chat is gone; one that copied V's survives ──
    expect(await count(sqlc`SELECT count(*) c FROM moe_content_evals WHERE id = ${evalOfU}`)).toBe(
      0
    );
    expect(await count(sqlc`SELECT count(*) c FROM moe_content_evals WHERE id = ${evalOfV}`)).toBe(
      1
    );

    // ── W's workspace fully untouched; U's membership removed ──
    expect(
      await count(sqlc`SELECT count(*) c FROM workspaces WHERE id = ${wWs} AND owner_id = ${W}`)
    ).toBe(1);
    expect(
      await count(
        sqlc`SELECT count(*) c FROM workspace_members WHERE workspace_id = ${wWs} AND user_id = ${U}`
      )
    ).toBe(0);
    const wDoc = await sqlc`SELECT uploaded_by FROM documents WHERE workspace_id = ${wWs}`;
    expect((wDoc[0] as { uploaded_by: string | null }).uploaded_by).toBe(W);

    // ── financial records RETAINED (de-identified) ──
    expect(await count(sqlc`SELECT count(*) c FROM payments WHERE user_id = ${U}`)).toBe(1);
    expect(await count(sqlc`SELECT count(*) c FROM credit_accounts WHERE owner_id = ${U}`)).toBe(1);

    // ── global attribution nulled, row kept ──
    const model = await sqlc`SELECT updated_by_user_id FROM moe_models WHERE id = ${moeModelRow}`;
    expect(model).toHaveLength(1);
    expect((model[0] as { updated_by_user_id: string | null }).updated_by_user_id).toBeNull();

    // ── users row anonymised to a PII-free tombstone ──
    const tomb =
      await sqlc`SELECT email, name, avatar_url, clerk_user_id, is_admin, deleted_at, erased_at, signup_attribution FROM users WHERE id = ${U}`;
    expect(tomb).toHaveLength(1);
    expect((tomb[0] as { signup_attribution: unknown }).signup_attribution).toBeNull();
    const t = tomb[0] as {
      email: string;
      name: string;
      avatar_url: string | null;
      clerk_user_id: string;
      is_admin: boolean;
      deleted_at: Date | null;
      erased_at: Date | null;
    };
    expect(t.email).toBe(`deleted-${U}@deleted.invalid`);
    expect(t.name).toBe("Deleted user");
    expect(t.avatar_url).toBeNull();
    expect(t.clerk_user_id).toBe(`deleted_${U}`);
    expect(t.is_admin).toBe(false);
    expect(t.deleted_at).not.toBeNull();
    expect(t.erased_at).not.toBeNull();

    // ── teammates intact ──
    expect(
      await count(sqlc`SELECT count(*) c FROM users WHERE id = ${V} AND erased_at IS NULL`)
    ).toBe(1);
    expect(
      await count(sqlc`SELECT count(*) c FROM users WHERE id = ${W} AND erased_at IS NULL`)
    ).toBe(1);
  });

  it("is idempotent — re-erasing a tombstone is a no-op fast path", async () => {
    const before = await sqlc`SELECT erased_at FROM users WHERE id = ${U}`;
    const result = await eraseUser(db, U);
    expect(result.found).toBe(true);
    expect(result.alreadyErased).toBe(true);
    expect(result.tombstoned).toBe(false); // nothing re-done
    // Financial record still there; erased_at unchanged.
    expect(await count(sqlc`SELECT count(*) c FROM payments WHERE user_id = ${U}`)).toBe(1);
    const after = await sqlc`SELECT erased_at FROM users WHERE id = ${U}`;
    // postgres-js may surface timestamptz as a string or a Date depending
    // on driver config; normalise through Date before comparing.
    const ts = (rows: postgres.Row[]): number =>
      new Date((rows[0] as { erased_at: string | Date }).erased_at).getTime();
    expect(ts(after)).toBe(ts(before));
  });

  it("refuses to erase a protected system sentinel user", async () => {
    const result = await eraseUser(db, PROTECTED_SYSTEM_USER_IDS[0]);
    expect(result.isProtected).toBe(true);
    expect(result.tombstoned).toBe(false);
  });
});

/**
 * Cancel-first RazorPay subscription cancellation (#22). A live mandate
 * must be cancelled BEFORE the destructive teardown — otherwise RazorPay
 * keeps standing authorization to charge someone whose account no
 * longer exists. Uses the `EraseUserOpts` DI seam (mirrors the GCS
 * deleter injection above) so these run without a real RazorPay account:
 * a stub `getRazorpayConfig`/`cancelRazorpaySubscription` pair asserts
 * exactly what eraseUser calls and when, and a throwing stub proves a
 * cancellation failure halts erasure instead of silently proceeding.
 *
 * THE LOCK GUARD: the first test below ("cancels a live subscription…")
 * is the regression guard subscription activation is gated on — see the
 * Sprint-M5 activation runbook. It fails red the moment
 * `cancelLiveSubscriptionForErasure` stops being called from `eraseUser`
 * for an account with a live mandate, the same way
 * `erase-user.completeness.test.ts` fails red on an undocumented table.
 * RAZORPAY_PLAN_ID_* must not be bound in any environment until this
 * suite is green in CI on a deployed `main`.
 */
describe.runIf(RUN)("eraseUser — cancel-first RazorPay subscription cancellation (#22)", () => {
  const sqlc = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(sqlc) as unknown as Database;

  afterAll(async () => {
    await sqlc.end();
  });

  async function seedUserWithAccount(args: {
    subscriptionId: string | null;
    subscriptionStatus?: string | null;
  }): Promise<string> {
    const userId = randomUUID();
    const tag = userId.slice(0, 8);
    await sqlc`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${userId}, ${`sub-${tag}@test.invalid`}, 'Sub User', ${`sub_${tag}`})`;
    await sqlc`INSERT INTO credit_accounts
        (id, owner_type, owner_id, plan, razorpay_subscription_id, subscription_status)
      VALUES (${randomUUID()}, 'user', ${userId}, 'pro', ${args.subscriptionId}, ${args.subscriptionStatus ?? null})`;
    return userId;
  }

  async function cleanup(userId: string): Promise<void> {
    await sqlc`DELETE FROM credit_accounts WHERE owner_id = ${userId}`;
    await sqlc`DELETE FROM users WHERE id = ${userId}`;
  }

  const noopLogger = { info: () => {}, error: () => {} };

  it("cancels a live subscription IMMEDIATELY (not cycle-end) before the destructive teardown", async () => {
    const userId = await seedUserWithAccount({
      subscriptionId: "sub_live_1",
      subscriptionStatus: "active",
    });
    const calls: Array<{ subscriptionId: string; cancelAtCycleEnd: boolean }> = [];
    const result = await eraseUser(db, userId, {
      getRazorpayConfig: () => ({ keyId: "k", keySecret: "s", webhookSecret: null }),
      cancelRazorpaySubscription: async (_config, args) => {
        calls.push(args);
        return {
          id: args.subscriptionId,
          entity: "subscription",
          plan_id: "plan_x",
          status: "cancelled",
          short_url: null,
          current_end: null,
        };
      },
      logger: noopLogger,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ subscriptionId: "sub_live_1", cancelAtCycleEnd: false });
    expect(result.tombstoned).toBe(true);

    await cleanup(userId);
  });

  it("does not call RazorPay when the account has no subscription on file", async () => {
    const userId = await seedUserWithAccount({ subscriptionId: null });
    let called = false;
    const result = await eraseUser(db, userId, {
      getRazorpayConfig: () => {
        called = true;
        return null;
      },
      logger: noopLogger,
    });

    expect(called).toBe(false); // never even asked for config — nothing to cancel
    expect(result.tombstoned).toBe(true);

    await cleanup(userId);
  });

  it("halts erasure (nothing torn down) when cancellation fails for a real reason", async () => {
    const userId = await seedUserWithAccount({
      subscriptionId: "sub_fail_1",
      subscriptionStatus: "active",
    });

    await expect(
      eraseUser(db, userId, {
        getRazorpayConfig: () => ({ keyId: "k", keySecret: "s", webhookSecret: null }),
        cancelRazorpaySubscription: async () => {
          throw new Error("razorpay_subscription_cancel_failed: HTTP 500 upstream error");
        },
        logger: noopLogger,
      })
    ).rejects.toThrow(/HTTP 500/);

    // Nothing torn down — the user row is NOT a tombstone; erasure must
    // be retryable (webhook retry / cron sweep / admin retry pick it up).
    const row = await sqlc`SELECT erased_at FROM users WHERE id = ${userId}`;
    expect((row[0] as { erased_at: Date | null }).erased_at).toBeNull();

    await cleanup(userId);
  });

  it("treats an 'already cancelled' RazorPay error as success, not failure", async () => {
    const userId = await seedUserWithAccount({
      subscriptionId: "sub_already_dead",
      // Our cached status is stale — RazorPay already considers it dead
      // (e.g. a subscription.cancelled webhook that hasn't landed yet).
      subscriptionStatus: "active",
    });

    const result = await eraseUser(db, userId, {
      getRazorpayConfig: () => ({ keyId: "k", keySecret: "s", webhookSecret: null }),
      cancelRazorpaySubscription: async () => {
        throw new Error(
          "razorpay_subscription_cancel_failed: HTTP 400 Subscription is not cancellable in cancelled status"
        );
      },
      logger: noopLogger,
    });

    expect(result.tombstoned).toBe(true);

    await cleanup(userId);
  });

  it("throws when a subscription is on file but RazorPay is not configured", async () => {
    const userId = await seedUserWithAccount({
      subscriptionId: "sub_no_config",
      subscriptionStatus: "active",
    });

    await expect(
      eraseUser(db, userId, {
        getRazorpayConfig: () => null,
        logger: noopLogger,
      })
    ).rejects.toThrow(/razorpay_not_configured_but_subscription_active/);

    const row = await sqlc`SELECT erased_at FROM users WHERE id = ${userId}`;
    expect((row[0] as { erased_at: Date | null }).erased_at).toBeNull();

    await cleanup(userId);
  });
});

/**
 * runErasureSweep — per-row isolation (#22). Before this fix, a single
 * row's uncaught throw (e.g. a RazorPay cancellation failure) aborted
 * every remaining row in the SAME sweep, not just its own. Seeds two
 * pending-deletion users where the first's cancel-first step fails
 * (RazorPay not configured) and asserts the SECOND still erases in the
 * same sweep call instead of being skipped.
 */
describe.runIf(RUN)("runErasureSweep — one row's failure doesn't abort the batch (#22)", () => {
  const sqlc = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(sqlc) as unknown as Database;

  afterAll(async () => {
    await sqlc.end();
  });

  it("erases the second pending user even though the first's cancellation fails", async () => {
    const bad = randomUUID();
    const good = randomUUID();
    const tag = bad.slice(0, 8);

    await sqlc`INSERT INTO users (id, email, name, clerk_user_id, deleted_at) VALUES
      (${bad}, ${`bad-${tag}@test.invalid`}, 'Bad', ${`bad_${tag}`}, now()),
      (${good}, ${`good-${tag}@test.invalid`}, 'Good', ${`good_${tag}`}, now() + interval '1 second')`;
    // `bad` has a subscription on file but RazorPay isn't configured in
    // this test process (no RAZORPAY_KEY_ID/SECRET env) — the cancel-first
    // step throws `razorpay_not_configured_but_subscription_active` and
    // this row must NOT be erased. `good` has no subscription and must
    // still erase in the same sweep call.
    await sqlc`INSERT INTO credit_accounts (id, owner_type, owner_id, plan, razorpay_subscription_id, subscription_status)
      VALUES (${randomUUID()}, 'user', ${bad}, 'pro', 'sub_sweep_bad', 'active')`;

    const result = await runErasureSweep(db, { dryRun: false, limit: 10 });

    expect(result.erased).toBeGreaterThanOrEqual(1);
    const rows = await sqlc`SELECT id, erased_at FROM users WHERE id IN (${bad}, ${good})`;
    const byId = new Map(
      rows.map((r) => [(r as { id: string }).id, r as { erased_at: Date | null }])
    );
    expect(byId.get(bad)?.erased_at).toBeNull(); // failed, left pending for tomorrow's sweep
    expect(byId.get(good)?.erased_at).not.toBeNull(); // erased despite bad's failure

    await sqlc`DELETE FROM credit_accounts WHERE owner_id = ${bad}`;
    await sqlc`DELETE FROM users WHERE id IN (${bad}, ${good})`;
  });
});

/**
 * Post-commit GCS cleanup — asserts eraseUser hands the injected file
 * deleter EXACTLY the sole-owned workspace ids (never the reassigned
 * shared ones), and that a throwing deleter does NOT fail the erasure
 * (best-effort side effect, DB already committed). Uses its own fresh
 * graph so it doesn't collide with the tombstone reused above.
 */
describe.runIf(RUN)("eraseUser — post-commit GCS cleanup", () => {
  const sqlc = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(sqlc) as unknown as Database;

  afterAll(async () => {
    await sqlc.end();
  });

  async function seed(): Promise<{ userId: string; soleWs: string; sharedWs: string }> {
    const U = randomUUID();
    const V = randomUUID();
    const personalOrg = randomUUID();
    const sharedOrg = randomUUID();
    const soleWs = randomUUID();
    const sharedWs = randomUUID();
    const tag = U.slice(0, 8);

    await sqlc`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${U}, ${`gu-${tag}@test.invalid`}, 'GCS U', ${`gcs_${tag}_u`}),
      (${V}, ${`gv-${tag}@test.invalid`}, 'GCS V', ${`gcs_${tag}_v`})`;
    await sqlc`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES
      (${personalOrg}, ${`gorg_${tag}_p`}, 'U Personal', true),
      (${sharedOrg}, ${`gorg_${tag}_s`}, 'Shared', false)`;
    await sqlc`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
      (${soleWs}, 'Sole WS', ${U}, ${personalOrg}),
      (${sharedWs}, 'Shared WS', ${U}, ${sharedOrg})`;
    await sqlc`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      (${soleWs}, ${U}, 'owner'),
      (${sharedWs}, ${U}, 'owner'),
      (${sharedWs}, ${V}, 'editor')`;

    return { userId: U, soleWs, sharedWs };
  }

  async function cleanup(userId: string): Promise<void> {
    // The sole-owned ws/org is already gone; remove the shared graph.
    await sqlc`DELETE FROM workspace_members WHERE user_id IN (
      SELECT id FROM users WHERE email LIKE 'g%@test.invalid')`;
    await sqlc`DELETE FROM workspaces WHERE name IN ('Sole WS', 'Shared WS')`;
    await sqlc`DELETE FROM orgs WHERE clerk_org_id LIKE 'gorg_%'`;
    await sqlc`DELETE FROM users WHERE email LIKE 'g%@test.invalid'`;
    void userId;
  }

  it("calls the deleter with EXACTLY the sole-owned ids, never reassigned ones", async () => {
    const { userId, soleWs, sharedWs } = await seed();
    const calls: string[][] = [];
    const deleteWorkspaceObjects = async (ids: string[]) => {
      calls.push(ids);
      return { ok: ids, failed: [] as Array<{ id: string; error: string }> };
    };

    const result = await eraseUser(db, userId, { deleteWorkspaceObjects });

    expect(result.tombstoned).toBe(true);
    expect(result.deletedWorkspaceIds).toEqual([soleWs]);
    // Deleter invoked once with only the sole-owned id.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([soleWs]);
    expect(calls[0]).not.toContain(sharedWs);

    await cleanup(userId);
  });

  it("does NOT fail erasure when the deleter throws (best-effort)", async () => {
    const { userId } = await seed();
    const logger = { info: () => {}, error: () => {} };
    const deleteWorkspaceObjects = async () => {
      throw new Error("gcs unavailable");
    };

    // Must resolve (not reject) and still report the DB erasure done.
    const result = await eraseUser(db, userId, { deleteWorkspaceObjects, logger });
    expect(result.tombstoned).toBe(true);
    expect(result.workspacesDeleted).toBe(1);

    // The users row is a tombstone regardless of the GCS failure.
    const tomb = await sqlc`SELECT erased_at FROM users WHERE id = ${userId}`;
    expect((tomb[0] as { erased_at: Date | null }).erased_at).not.toBeNull();

    await cleanup(userId);
  });
});

describe.runIf(RUN)("eraseUser — trial re-farming guard marker (#24)", () => {
  const sqlc = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(sqlc) as unknown as Database;

  afterAll(async () => {
    await sqlc.end();
  });

  it("records a hashed-identity marker for the ORIGINAL email on erasure", async () => {
    const userId = randomUUID();
    const email = `refarm-${userId.slice(0, 8)}@test.invalid`;
    await sqlc`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${email}, 'Refarm Test', ${`refarm_${userId.slice(0, 8)}`})`;

    const before = Date.now();
    const result = await eraseUser(db, userId);
    expect(result.tombstoned).toBe(true);

    const hash = hashEmailForRefarmGuard(email);
    const rows = await sqlc`
      SELECT expires_at FROM erased_trial_markers WHERE email_hash = ${hash}
    `;
    expect(rows).toHaveLength(1);
    const daysOut = (new Date(rows[0]!.expires_at as string).getTime() - before) / 86_400_000;
    expect(daysOut).toBeGreaterThan(13.9);
    expect(daysOut).toBeLessThan(14.1);

    await sqlc`DELETE FROM erased_trial_markers WHERE email_hash = ${hash}`;
    await sqlc`DELETE FROM users WHERE id = ${userId}`;
  });

  it("re-erasing an already-tombstoned user does not write a second marker (idempotent fast path)", async () => {
    const userId = randomUUID();
    const email = `refarm2-${userId.slice(0, 8)}@test.invalid`;
    await sqlc`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${email}, 'Refarm Replay Test', ${`refarm2_${userId.slice(0, 8)}`})`;

    await eraseUser(db, userId);
    const replay = await eraseUser(db, userId);
    expect(replay.alreadyErased).toBe(true);

    const hash = hashEmailForRefarmGuard(email);
    const rows = await sqlc`
      SELECT count(*)::int AS c FROM erased_trial_markers WHERE email_hash = ${hash}
    `;
    expect(Number(rows[0]!.c)).toBe(1);

    await sqlc`DELETE FROM erased_trial_markers WHERE email_hash = ${hash}`;
    await sqlc`DELETE FROM users WHERE id = ${userId}`;
  });
});
