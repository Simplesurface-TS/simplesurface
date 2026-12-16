/**
 * Moe run credit gates, end to end. (MO-3: the in-loop ceiling left with the old loop — the research engine's own
 * budgets bound a turn — so cases 1 and 2 now check the low-balance warning and a normal completion.)
 *
 * C5 (repo-review 2026-07-02) — in-loop credit ceiling, end to end.
 *
 * The pre-run gate blocks only at balance<=0; before this fix a
 * 1-credit account ran to the structural ceiling (15 rounds / 200 tool
 * calls) at our expense. Two runs against a real DB prove the fix:
 *
 *   1. NEAR-EMPTY (balance 1, enforce mode): round 1's huge scripted
 *      usage blows past balance + IN_RUN_OVERAGE_GRACE_CREDITS, so the
 *      loop refuses to START round 2 — exactly ONE LLM call, graceful
 *      run:completed (the in-flight round finished; nothing was killed
 *      mid-flight).
 *   2. HEALTHY (balance 10,000, same script shape): all four scripted
 *      rounds run — the check is invisible to funded accounts.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL). Flips the
 * GLOBAL billing_settings row to enforce for its duration and restores
 * it in afterAll.
 *
 * PR A (billing lockdown, 2026-07-09) folds two PRE-RUN GATE cases into
 * the same enforce window (this file is the sole owner of the global
 * billing_settings flip, so co-locating avoids a cross-file race):
 *   3. EXPIRED TRIAL (balance 100, trial_ends_at in the past): the
 *      time-expiry hard-stop (`isTrialExpired`) 402s the run even though
 *      credits remain — the run POST fails pre-stream with trial_expired.
 *   4. NO ACCOUNT (no credit_accounts row) in a PERSONAL workspace org:
 *      the gate provisions the personal pay-as-you-go account lazily and
 *      the run proceeds — closing the "no-account free ride". A row
 *      exists afterward.
 *
 * M1-A (paid-but-blocked trap, 2026-07-10) folds two more pre-run-gate
 * cases into the same enforce window — a PURCHASER is not a trial user
 * (keyed off the durable `has_purchased` flag grantCredits sets on a real
 * top-up; the gate reads the account flag, not the ledger, because the
 * runtime never reads credit_ledger under RLS):
 *   5. EXPIRED TRIAL + PURCHASE (balance 100, has_purchased=true): the
 *      trial TIME gate is exempted (`shouldBlockForTrialExpiry`), so the
 *      run proceeds — we don't take money and then block them.
 *   6. EXPIRED TRIAL + PURCHASE, BALANCE EXHAUSTED (balance 0,
 *      has_purchased=true): past the trial gate but stopped by the
 *      balance≤0 gate with `out_of_budget` (NOT trial_expired) — "allowed
 *      until the purchased credits run out".
 *
 * #16 (mitigation C, 2026-07-15) folds two more pre-run-gate cases into
 * the same enforce window — the per-billing-account concurrent-run cap
 * (concurrency-cap.ts), a cheap structural bound on the N × (per-run
 * overage) worst case a stale-balance race otherwise allows:
 *   7. CROWDED PERSONAL ACCOUNT (3 pre-existing moe_runs rows already
 *      status='running', default personal cap 3): a new run is refused
 *      with 429 too_many_concurrent_runs before the provider is ever
 *      called. Doubles as proof of the documented "occupies a slot until
 *      the reaper clears it" property — these rows are pre-seeded
 *      exactly as a crashed/stale run would look, no different code path.
 *   8. SPACIOUS PERSONAL ACCOUNT (1 running run, same cap): proceeds and
 *      completes normally — under the cap is invisible, same as a
 *      healthy balance is invisible to the credit gate.
 *   9. ORG-POOLED ACCOUNT, CROSS-MEMBER (cap overridden to 2 for this
 *      case): 2 running runs seeded under TWO DIFFERENT members' own
 *      workspaces in the same org; a THIRD member's new run is refused —
 *      proving the cap counts the whole shared pool, not per user (a
 *      per-user cap would let each org member multiply the exploit
 *      independently, defeating the fix for the account the balance
 *      actually belongs to).
 *
 * Launch A-N5 folds two more pre-run-gate cases into the same enforce
 * window — a real COMPANY org whose shared balance isn't set up yet (no
 * org pool), with callers who have no personal account either:
 *  10. MEMBER: refused with 402 `org_balance_not_set_up`, role member,
 *      naming the company's admin ("Joshua Soans") — and NO personal
 *      balance is quietly minted for them.
 *  11. ADMIN: refused the same way, role admin, with the Billing path to
 *      set the balance up.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe run — in-loop credit ceiling (C5)", () => {
  const orgId = "00000000-0000-0000-0000-000000000c51";
  const poorUserId = "00000000-0000-0000-0000-000000000c52";
  const richUserId = "00000000-0000-0000-0000-000000000c55";
  const clerkOrgId = "clerk_c51";
  const poorClerkId = "clerk_u_c52";
  const richClerkId = "clerk_u_c55";
  const poorWsId = "00000000-0000-0000-0000-000000000c53";
  const richWsId = "00000000-0000-0000-0000-000000000c56";
  const poorAccountId = "00000000-0000-0000-0000-000000000c54";
  const richAccountId = "00000000-0000-0000-0000-000000000c57";
  // PR A pre-run-gate users. `expired` holds a funded-but-expired trial;
  // `fresh` has NO credit_accounts row (lazy-provision case).
  const expiredUserId = "00000000-0000-0000-0000-000000000c58";
  const expiredClerkId = "clerk_u_c58";
  const expiredWsId = "00000000-0000-0000-0000-000000000c59";
  const expiredAccountId = "00000000-0000-0000-0000-000000000c5a";
  const freshUserId = "00000000-0000-0000-0000-000000000c5b";
  const freshClerkId = "clerk_u_c5b";
  const freshWsId = "00000000-0000-0000-0000-000000000c5c";
  // M1-A purchaser users. `buyer` is an expired trial that BOUGHT credits
  // (funded, a 'topup' ledger row) → the trial gate is exempted, run
  // proceeds. `buyerBroke` is the same but with the purchased credits spent
  // (balance 0) → past the trial gate, stopped by balance≤0 (out_of_budget).
  const buyerUserId = "00000000-0000-0000-0000-000000000c5d";
  const buyerClerkId = "clerk_u_c5d";
  const buyerWsId = "00000000-0000-0000-0000-000000000c5e";
  const buyerAccountId = "00000000-0000-0000-0000-000000000c5f";
  const buyerBrokeUserId = "00000000-0000-0000-0000-000000000c60";
  const buyerBrokeClerkId = "clerk_u_c60";
  const buyerBrokeWsId = "00000000-0000-0000-0000-000000000c61";
  const buyerBrokeAccountId = "00000000-0000-0000-0000-000000000c62";
  // #16 concurrency-cap users. `crowded`/`spacious` are personal accounts
  // at/under the default cap of 3. The org trio (`orgA`/`orgB`/`orgC`)
  // share ONE org-pooled account; the cap for it is overridden to 2 in
  // its own test so the fixture stays small.
  const crowdedUserId = "00000000-0000-0000-0000-000000000c63";
  const crowdedClerkId = "clerk_u_c63";
  const crowdedWsId = "00000000-0000-0000-0000-000000000c64";
  const crowdedAccountId = "00000000-0000-0000-0000-000000000c65";
  const spaciousUserId = "00000000-0000-0000-0000-000000000c66";
  const spaciousClerkId = "clerk_u_c66";
  const spaciousWsId = "00000000-0000-0000-0000-000000000c67";
  const spaciousAccountId = "00000000-0000-0000-0000-000000000c68";
  const poolOrgId = "00000000-0000-0000-0000-000000000c69";
  const poolClerkOrgId = "clerk_org_c69";
  const poolAccountId = "00000000-0000-0000-0000-000000000c6a";
  const orgAUserId = "00000000-0000-0000-0000-000000000c6b";
  const orgAClerkId = "clerk_u_c6b";
  const orgAWsId = "00000000-0000-0000-0000-000000000c6c";
  const orgBUserId = "00000000-0000-0000-0000-000000000c6d";
  const orgBClerkId = "clerk_u_c6d";
  const orgBWsId = "00000000-0000-0000-0000-000000000c6e";
  const orgCUserId = "00000000-0000-0000-0000-000000000c6f";
  const orgCClerkId = "clerk_u_c6f";
  const orgCWsId = "00000000-0000-0000-0000-000000000c70";

  // Launch A-N5: a company org with NO shared pool, its admin and a member (neither has a personal account).
  const companyOrgId = "00000000-0000-0000-0000-000000000c71";
  const companyClerkOrgId = "clerk_org_c71";
  const companyAdminId = "00000000-0000-0000-0000-000000000c72";
  const companyAdminClerkId = "clerk_u_c72";
  const companyAdminWsId = "00000000-0000-0000-0000-000000000c73";
  const companyMemberId = "00000000-0000-0000-0000-000000000c74";
  const companyMemberClerkId = "clerk_u_c74";
  const companyMemberWsId = "00000000-0000-0000-0000-000000000c75";

  let companyAdminHarness: Harness;
  let companyMemberHarness: Harness;
  let poorHarness: Harness;
  let richHarness: Harness;
  let expiredHarness: Harness;
  let freshHarness: Harness;
  let buyerHarness: Harness;
  let buyerBrokeHarness: Harness;
  let crowdedHarness: Harness;
  let spaciousHarness: Harness;
  let orgCHarness: Harness;
  let priorEnforcementMode: string | null = null;

  beforeAll(async () => {
    poorHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: poorUserId,
        clerkUserId: poorClerkId,
        orgId,
        clerkOrgId,
        workspaceId: poorWsId,
      },
      orchestrator: { runTurn: fakeTurn() },
    });
    richHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: richUserId,
        clerkUserId: richClerkId,
        orgId,
        clerkOrgId,
        workspaceId: richWsId,
      },
      orchestrator: { runTurn: fakeTurn() },
    });
    // The expired-trial run 402s at the gate, so its provider never runs;
    // the fresh run proceeds after lazy provisioning, so it needs a script
    // that completes in one round.
    expiredHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: expiredUserId,
        clerkUserId: expiredClerkId,
        orgId,
        clerkOrgId,
        workspaceId: expiredWsId,
      },
      orchestrator: { runTurn: fakeTurn() },
    });
    freshHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: freshUserId,
        clerkUserId: freshClerkId,
        orgId,
        clerkOrgId,
        workspaceId: freshWsId,
      },
      orchestrator: {
        runTurn: fakeTurn(),
      },
    });
    // The buyer run passes the gate and completes in one round; the
    // buyerBroke run 402s at the balance gate so its provider never runs.
    buyerHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: buyerUserId,
        clerkUserId: buyerClerkId,
        orgId,
        clerkOrgId,
        workspaceId: buyerWsId,
      },
      orchestrator: {
        runTurn: fakeTurn(),
      },
    });
    // #16 — crowded is already AT the default personal cap (3 pre-seeded
    // running runs) so its provider must never be called; spacious is
    // UNDER cap (1 pre-seeded) and completes normally.
    crowdedHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: crowdedUserId,
        clerkUserId: crowdedClerkId,
        orgId,
        clerkOrgId,
        workspaceId: crowdedWsId,
      },
      orchestrator: { runTurn: fakeTurn() },
    });
    spaciousHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: spaciousUserId,
        clerkUserId: spaciousClerkId,
        orgId,
        clerkOrgId,
        workspaceId: spaciousWsId,
      },
      orchestrator: {
        runTurn: fakeTurn(),
      },
    });
    // #16 — org-pooled cross-member cap. orgA/orgB each already have one
    // running run in their OWN workspace under poolOrgId; orgC (a THIRD
    // member of the SAME org, drawing on the SAME poolAccountId) is the
    // one that actually issues a request and must be refused once the
    // per-test cap override is in place.
    orgCHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: orgCUserId,
        clerkUserId: orgCClerkId,
        orgId: poolOrgId,
        clerkOrgId: poolClerkOrgId,
        workspaceId: orgCWsId,
      },
      orchestrator: { runTurn: fakeTurn() },
    });
    buyerBrokeHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: buyerBrokeUserId,
        clerkUserId: buyerBrokeClerkId,
        orgId,
        clerkOrgId,
        workspaceId: buyerBrokeWsId,
      },
      orchestrator: { runTurn: fakeTurn() },
    });

    companyAdminHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: companyAdminId,
        clerkUserId: companyAdminClerkId,
        orgId: companyOrgId,
        clerkOrgId: companyClerkOrgId,
        workspaceId: companyAdminWsId,
        orgRole: "org:admin",
      },
      orchestrator: { runTurn: fakeTurn() },
    });
    companyMemberHarness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: companyMemberId,
        clerkUserId: companyMemberClerkId,
        orgId: companyOrgId,
        clerkOrgId: companyClerkOrgId,
        workspaceId: companyMemberWsId,
        orgRole: "org:member",
      },
      orchestrator: { runTurn: fakeTurn() },
    });

    const m = poorHarness.migratorClient!;
    // Org C5 is the personal-account users' own workspace org (the fresh no-account user is a solo analyst);
    // the C16 pool org and the A-N5 company org are real companies.
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES
        (${orgId}, ${clerkOrgId}, 'Org C5', true),
        (${poolOrgId}, ${poolClerkOrgId}, 'Org C16 Pool', false),
        (${companyOrgId}, ${companyClerkOrgId}, 'Company A-N5', false)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${poorUserId}, 'uc52@rls.test', 'Poor C5', ${poorClerkId}),
        (${richUserId}, 'uc55@rls.test', 'Rich C5', ${richClerkId}),
        (${expiredUserId}, 'uc58@rls.test', 'Expired C5', ${expiredClerkId}),
        (${freshUserId}, 'uc5b@rls.test', 'Fresh C5', ${freshClerkId}),
        (${buyerUserId}, 'uc5d@rls.test', 'Buyer C5', ${buyerClerkId}),
        (${buyerBrokeUserId}, 'uc60@rls.test', 'Buyer Broke C5', ${buyerBrokeClerkId}),
        (${crowdedUserId}, 'uc63@rls.test', 'Crowded C16', ${crowdedClerkId}),
        (${spaciousUserId}, 'uc66@rls.test', 'Spacious C16', ${spaciousClerkId}),
        (${orgAUserId}, 'uc6b@rls.test', 'Org A C16', ${orgAClerkId}),
        (${orgBUserId}, 'uc6d@rls.test', 'Org B C16', ${orgBClerkId}),
        (${orgCUserId}, 'uc6f@rls.test', 'Org C C16', ${orgCClerkId}),
        (${companyAdminId}, 'uc72@rls.test', 'Joshua Soans', ${companyAdminClerkId}),
        (${companyMemberId}, 'uc74@rls.test', 'Member A-N5', ${companyMemberClerkId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO org_memberships (org_id, user_id, role) VALUES
        (${companyOrgId}, ${companyAdminId}, 'admin'),
        (${companyOrgId}, ${companyMemberId}, 'member')
      ON CONFLICT DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${poorWsId}, 'WS C5 Poor', ${poorUserId}, ${orgId}),
        (${richWsId}, 'WS C5 Rich', ${richUserId}, ${orgId}),
        (${expiredWsId}, 'WS C5 Expired', ${expiredUserId}, ${orgId}),
        (${freshWsId}, 'WS C5 Fresh', ${freshUserId}, ${orgId}),
        (${buyerWsId}, 'WS C5 Buyer', ${buyerUserId}, ${orgId}),
        (${buyerBrokeWsId}, 'WS C5 Buyer Broke', ${buyerBrokeUserId}, ${orgId}),
        (${crowdedWsId}, 'WS C16 Crowded', ${crowdedUserId}, ${orgId}),
        (${spaciousWsId}, 'WS C16 Spacious', ${spaciousUserId}, ${orgId}),
        (${orgAWsId}, 'WS C16 Org A', ${orgAUserId}, ${poolOrgId}),
        (${orgBWsId}, 'WS C16 Org B', ${orgBUserId}, ${poolOrgId}),
        (${orgCWsId}, 'WS C16 Org C', ${orgCUserId}, ${poolOrgId}),
        (${companyAdminWsId}, 'WS A-N5 Admin', ${companyAdminId}, ${companyOrgId}),
        (${companyMemberWsId}, 'WS A-N5 Member', ${companyMemberId}, ${companyOrgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${poorWsId}, ${poorUserId}, 'owner'),
        (${richWsId}, ${richUserId}, 'owner'),
        (${expiredWsId}, ${expiredUserId}, 'owner'),
        (${freshWsId}, ${freshUserId}, 'owner'),
        (${buyerWsId}, ${buyerUserId}, 'owner'),
        (${buyerBrokeWsId}, ${buyerBrokeUserId}, 'owner'),
        (${crowdedWsId}, ${crowdedUserId}, 'owner'),
        (${spaciousWsId}, ${spaciousUserId}, 'owner'),
        (${orgAWsId}, ${orgAUserId}, 'owner'),
        (${orgBWsId}, ${orgBUserId}, 'owner'),
        (${orgCWsId}, ${orgCUserId}, 'owner'),
        (${companyAdminWsId}, ${companyAdminId}, 'owner'),
        (${companyMemberWsId}, ${companyMemberId}, 'owner')
      ON CONFLICT DO NOTHING`;
    // #16 — crowded/spacious are personal accounts, well-funded so only the
    // concurrency cap (not the balance gate) is in play. poolAccountId is a
    // single ORG-owned account all three of orgA/orgB/orgC draw on.
    await m`
      INSERT INTO credit_accounts (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
      VALUES
        (${crowdedAccountId}, 'user', ${crowdedUserId}, 'trial', 10000, 10000),
        (${spaciousAccountId}, 'user', ${spaciousUserId}, 'trial', 10000, 10000),
        (${poolAccountId}, 'org', ${poolOrgId}, 'org', 10000, 10000)
      ON CONFLICT (id) DO NOTHING`;
    // Pre-seed running runs to simulate "already in flight" — crowded sits
    // exactly AT the default personal cap (3); orgA/orgB each hold one slot
    // of poolAccountId's (per-test-overridden) cap of 2.
    await m`
      INSERT INTO moe_runs (id, workspace_id, user_id, status) VALUES
        (gen_random_uuid(), ${crowdedWsId}, ${crowdedUserId}, 'running'),
        (gen_random_uuid(), ${crowdedWsId}, ${crowdedUserId}, 'running'),
        (gen_random_uuid(), ${crowdedWsId}, ${crowdedUserId}, 'running'),
        (gen_random_uuid(), ${spaciousWsId}, ${spaciousUserId}, 'running'),
        (gen_random_uuid(), ${orgAWsId}, ${orgAUserId}, 'running'),
        (gen_random_uuid(), ${orgBWsId}, ${orgBUserId}, 'running')`;
    // poor/rich: unchanged. expired: funded (100) trial whose window closed
    // yesterday → trial-expiry hard-stop fires despite the balance. fresh:
    // deliberately NO credit_accounts row so the gate must lazily provision.
    await m`
      INSERT INTO credit_accounts
        (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
      VALUES
        (${poorAccountId}, 'user', ${poorUserId}, 'trial', 1, 1),
        (${richAccountId}, 'user', ${richUserId}, 'trial', 10000, 10000)
      ON CONFLICT (id) DO NOTHING`;
    // expired: no purchase (has_purchased defaults false) → trial gate fires.
    // buyer/buyerBroke: has_purchased=true — the durable flag grantCredits
    // sets on a real top-up and the gate reads to exempt the trial TIME gate
    // (buyer still funded; buyerBroke's purchased credits are spent → 0).
    await m`
      INSERT INTO credit_accounts
        (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits, trial_ends_at, has_purchased)
      VALUES
        (${expiredAccountId}, 'user', ${expiredUserId}, 'trial', 100, 100, NOW() - INTERVAL '1 day', false),
        (${buyerAccountId}, 'user', ${buyerUserId}, 'trial', 100, 100, NOW() - INTERVAL '1 day', true),
        (${buyerBrokeAccountId}, 'user', ${buyerBrokeUserId}, 'trial', 0, 100, NOW() - INTERVAL '1 day', true)
      ON CONFLICT (id) DO NOTHING`;
    // The matching ledger rows (grantCredits writes both the flag + a topup
    // ledger row on a real purchase). Present for realism; the gate reads the
    // account flag, not the ledger (the runtime never reads it under RLS).
    await m`
      INSERT INTO credit_ledger (account_id, kind, credits, balance_after) VALUES
        (${buyerAccountId}, 'topup', 100, 100),
        (${buyerBrokeAccountId}, 'topup', 100, 100)`;

    // Flip GLOBAL enforcement to enforce for this suite; restore after.
    const [prior] = await m`SELECT enforcement_mode FROM billing_settings WHERE key = 'default'`;
    priorEnforcementMode = (prior?.enforcement_mode as string | undefined) ?? null;
    await m`
      INSERT INTO billing_settings (key, enforcement_mode) VALUES ('default', 'enforce')
      ON CONFLICT (key) DO UPDATE SET enforcement_mode = 'enforce'`;
  });

  afterAll(async () => {
    if (!poorHarness) return;
    const m = poorHarness.migratorClient!;
    if (priorEnforcementMode === null) {
      await m`DELETE FROM billing_settings WHERE key = 'default'`;
    } else {
      await m`UPDATE billing_settings SET enforcement_mode = ${priorEnforcementMode} WHERE key = 'default'`;
    }
    const allUsers = [
      poorUserId,
      richUserId,
      expiredUserId,
      freshUserId,
      buyerUserId,
      buyerBrokeUserId,
      crowdedUserId,
      spaciousUserId,
      orgAUserId,
      orgBUserId,
      orgCUserId,
      companyAdminId,
      companyMemberId,
    ];
    const allWs = [
      poorWsId,
      richWsId,
      expiredWsId,
      freshWsId,
      buyerWsId,
      buyerBrokeWsId,
      crowdedWsId,
      spaciousWsId,
      orgAWsId,
      orgBWsId,
      orgCWsId,
      companyAdminWsId,
      companyMemberWsId,
    ];
    // Ledger + accounts cleaned by OWNER (the fresh account is lazily
    // provisioned with a server-generated id we never learn here).
    await m`
      DELETE FROM credit_ledger WHERE account_id IN (
        SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id IN ${m(allUsers)}
      )`;
    await m`DELETE FROM metered_usage_events WHERE workspace_id IN ${m(allWs)}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id IN ${m(allUsers)}`;
    // #16 — the org-pooled account (owner_type='org') isn't caught by the
    // per-user delete above.
    await m`DELETE FROM credit_accounts WHERE id = ${poolAccountId}`;
    await m`DELETE FROM moe_runs WHERE workspace_id IN ${m(allWs)}`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN ${m(allWs)}`;
    await m`DELETE FROM workspaces WHERE id IN ${m(allWs)}`;
    await m`DELETE FROM users WHERE id IN ${m(allUsers)}`;
    await m`DELETE FROM org_memberships WHERE org_id = ${companyOrgId}`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${poolOrgId}, ${companyOrgId})`;
    await Promise.all([
      poorHarness.close(),
      richHarness?.close(),
      expiredHarness?.close(),
      freshHarness?.close(),
      buyerHarness?.close(),
      buyerBrokeHarness?.close(),
      crowdedHarness?.close(),
      spaciousHarness?.close(),
      orgCHarness?.close(),
      companyAdminHarness?.close(),
      companyMemberHarness?.close(),
    ]);
  });

  it("a near-empty account completes with a low-balance warning", async () => {
    const events = await collectSse(
      poorHarness.injectSseStream(`/workspaces/${poorWsId}/moe/run`, {
        prompt: "research everything",
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
    // PR-2 — the low starting balance (1 ≤ 10) emits a credit:warning right after run:started.
    const warning = events.find((e) => e.type === "credit:warning");
    expect(warning).toMatchObject({ balanceCredits: 1, reason: "low_balance" });
  });

  it("a funded account runs the identical script to completion", async () => {
    const events = await collectSse(
      richHarness.injectSseStream(`/workspaces/${richWsId}/moe/run`, {
        prompt: "research everything",
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");

    // PR-2 — a healthy balance (10,000 > 10) emits neither credit event.
    expect(events.some((e) => e.type === "credit:warning")).toBe(false);
    expect(events.some((e) => e.type === "credit:blocked")).toBe(false);
  });

  it("blocks an expired trial pre-stream with 402 trial_expired, even with credits left", async () => {
    // injectSseStream throws on a non-2xx (the 402 body is in the message),
    // so the run never opens a stream — the gate stopped it before round 1.
    await expect(
      collectSse(
        expiredHarness.injectSseStream(`/workspaces/${expiredWsId}/moe/run`, {
          prompt: "research everything",
        })
      )
    ).rejects.toThrow(/trial_expired/);
  });

  it("does NOT block an expired trial that PURCHASED credits — the run proceeds (M1-A)", async () => {
    // Same expired-trial shape as the case above, but this account has a
    // 'topup' ledger row. A purchaser is not a trial user: the TIME gate is
    // exempted, so instead of a pre-stream 402 the run opens and completes.
    const events = await collectSse(
      buyerHarness.injectSseStream(`/workspaces/${buyerWsId}/moe/run`, {
        prompt: "research everything",
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
  });

  it("blocks a PURCHASER once the bought credits are exhausted — out_of_budget, not trial_expired", async () => {
    // Expired trial + 'topup' ledger row + balance 0: past the trial gate
    // (purchaser carve-out) but stopped by the balance≤0 gate. The marker is
    // out_of_budget ("buy credits"), NOT trial_expired ("your trial ended").
    await expect(
      collectSse(
        buyerBrokeHarness.injectSseStream(`/workspaces/${buyerBrokeWsId}/moe/run`, {
          prompt: "research everything",
        })
      )
    ).rejects.toThrow(/out_of_budget/);
  });

  it("lazily provisions an account for a no-account user and runs (no free ride)", async () => {
    const m = poorHarness.migratorClient!;
    const before = await m`
      SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${freshUserId}`;
    expect(before.length).toBe(0);

    const events = await collectSse(
      freshHarness.injectSseStream(`/workspaces/${freshWsId}/moe/run`, {
        prompt: "hello",
      })
    );
    // The gate provisioned a fresh pay-as-you-go account ($2 starting balance, no trial clock) → the run
    // proceeds and completes rather than running unmetered against no account.
    expect(events.at(-1)?.type).toBe("run:completed");

    const after = await m`
      SELECT plan, balance_credits FROM credit_accounts
      WHERE owner_type = 'user' AND owner_id = ${freshUserId}`;
    expect(after.length).toBe(1);
    expect(after[0]!.plan).toBe("payg");
  });

  it("#16: refuses a new run when the personal account is already AT the concurrent-run cap", async () => {
    await expect(
      collectSse(
        crowdedHarness.injectSseStream(`/workspaces/${crowdedWsId}/moe/run`, {
          prompt: "research everything",
        })
      )
    ).rejects.toThrow(/too_many_concurrent_runs/);
  });

  it("#16: a personal account under the cap proceeds and completes normally", async () => {
    const events = await collectSse(
      spaciousHarness.injectSseStream(`/workspaces/${spaciousWsId}/moe/run`, {
        prompt: "research everything",
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
  });

  it("#16: an org-pooled account counts running runs across ALL members, not per user", async () => {
    // orgA and orgB (two DIFFERENT members) already hold one running run
    // each against poolAccountId — 2 total. Override the org cap to 2 for
    // this case so the fixture doesn't need 10 seeded rows. orgC (a THIRD
    // member, zero running runs of their OWN) must still be refused,
    // because the cap is on the shared account, not on orgC's own count.
    const prior = process.env.MOE_MAX_CONCURRENT_RUNS_ORG;
    process.env.MOE_MAX_CONCURRENT_RUNS_ORG = "2";
    try {
      await expect(
        collectSse(
          orgCHarness.injectSseStream(`/workspaces/${orgCWsId}/moe/run`, {
            prompt: "research everything",
          })
        )
      ).rejects.toThrow(/too_many_concurrent_runs/);
    } finally {
      if (prior === undefined) delete process.env.MOE_MAX_CONCURRENT_RUNS_ORG;
      else process.env.MOE_MAX_CONCURRENT_RUNS_ORG = prior;
    }
  });

  // ── Launch A-N5: a company whose shared balance isn't set up ─────

  /** The run POST's refusal body (the harness throws "SSE request failed: <status> … — <body>"). */
  async function refusalOf(harness: Harness, wsId: string): Promise<Record<string, unknown>> {
    let message = "";
    try {
      await collectSse(harness.injectSseStream(`/workspaces/${wsId}/moe/run`, { prompt: "hello" }));
    } catch (err) {
      message = String((err as Error).message);
    }
    expect(message).toMatch(/SSE request failed: 402/);
    return JSON.parse(message.slice(message.indexOf("{"))) as Record<string, unknown>;
  }

  it("A-N5: a member of a company with no shared balance is refused, naming the admin — no personal balance minted", async () => {
    const body = await refusalOf(companyMemberHarness, companyMemberWsId);
    expect(body).toMatchObject({
      error: "org_balance_not_set_up",
      scope: "org",
      role: "member",
      admins: ["Joshua Soans"],
    });

    const m = poorHarness.migratorClient!;
    const accounts = await m`
      SELECT id FROM credit_accounts WHERE owner_id IN (${companyMemberId}, ${companyOrgId})`;
    expect(accounts.length).toBe(0);
  });

  it("A-N5: the company's admin is refused with the way to set the balance up", async () => {
    const body = await refusalOf(companyAdminHarness, companyAdminWsId);
    expect(body).toMatchObject({
      error: "org_balance_not_set_up",
      scope: "org",
      role: "admin",
      admins: [],
      setupPath: "/settings/billing",
    });
  });
});
