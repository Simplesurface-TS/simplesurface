/**
 * Account erasure engine — the single source of truth for "permanently
 * destroy a user's personal data + content."
 *
 * WHY THIS EXISTS
 * ---------------
 * The `user.deleted` Clerk webhook used to only SOFT-delete the users
 * row (set deleted_at). Because that is an UPDATE, no FK cascade fired
 * and every workspace, document, canvas, chat, source, BYOK API key,
 * connector and agent the user ever created survived in Postgres
 * indefinitely, alongside their PII (email/name/avatar). Our
 * own privacy policy promises "ask for erasure (subject to legal
 * retention)"; this engine is what makes that true and closes the DPDP
 * exposure.
 *
 * THREE CALLERS, ONE IMPLEMENTATION (so they can never drift)
 *   - routes/webhooks/clerk.ts        user.deleted → eraseUser (immediate)
 *   - routes/internal/erase-deleted-users.ts   daily OIDC cron backstop
 *   - routes/admin/index.ts           POST /admin/users/:id/erase (on-demand)
 *
 * DESIGN (decisions locked with Joshua 2026-06-24)
 *   1. RETAIN financial + audit records (payments, credit_ledger,
 *      credit_accounts, admin_audit_log, admin_impersonation_sessions,
 *      landing_copy, marketing_content) in DE-IDENTIFIED form. Indian
 *      Companies Act / Income Tax record-keeping law requires it now
 *      that RazorPay is live; DPDP carves out legal retention.
 *   2. De-identification is achieved by ANONYMISING the users row in
 *      place to a PII-free tombstone (synthetic email + clerk id,
 *      "Deleted user", null avatar). The tombstone keeps every retained
 *      financial/audit FK valid while holding zero personal data. This
 *      is why we tombstone rather than DELETE the row: a hard DELETE is
 *      impossible anyway (≈a dozen NOT NULL restrict FKs point at it)
 *      and would orphan legally-required records.
 *   3. TEAM SAFETY: a workspace the user OWNS but that has OTHER
 *      members is reassigned to a remaining member, never deleted —
 *      erasing one person must not destroy a team's shared work.
 *
 * THE DESTRUCTIVE TEARDOWN runs inside ONE transaction on a BYPASSRLS
 * handle (adminDb): RLS-FORCED knowledge tables would otherwise block
 * these cross-workspace deletes, and atomicity means a mid-flight
 * failure leaves the account intact for the webhook retry / cron
 * backstop to redo cleanly. The function is IDEMPOTENT — re-running on
 * an already tombstoned user is a no-op fast path.
 *
 * BEFORE that transaction, a cancel-first step (#22) kills any live
 * RazorPay subscription — see `cancelLiveSubscriptionForErasure` below.
 * It runs OUTSIDE the transaction (it's a network call, matching the
 * house convention elsewhere — e.g. the Exa Contents snapshot backfill,
 * the image-gen tool) and a failure THROWS, which callers must let
 * propagate: erasure must not destroy the account while its RazorPay
 * mandate is still live and un-cancelled, or RazorPay keeps
 * authorization to charge a person whose account no longer exists.
 *
 * COMPLETENESS is guarded by `lib/__tests__/erase-user.completeness.test.ts`,
 * which introspects the live DB's FKs + user-id-shaped columns and fails
 * CI if a new table that touches users/workspaces is not covered here.
 * If you add such a table, add it below AND to ERASURE_TABLE_COVERAGE.
 */

import { eq, sql } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { feedback } from "../db/schema.js";
import {
  deleteObjectByPath,
  deleteWorkspaceObjects as deleteWorkspaceObjectsImpl,
} from "./gcs-cleanup.js";
import {
  cancelRazorpaySubscription as cancelRazorpaySubscriptionImpl,
  getRazorpayConfig as getRazorpayConfigImpl,
  type RazorpayConfig,
  type RazorpaySubscription,
} from "./payments/razorpay.js";
import { recordTrialRefarmGuard } from "./credits/trial-refarm-guard.js";

/**
 * Sentinel users that must NEVER be erased. Both are non-Clerk system
 * rows (their clerk_user_id is not a real Clerk subject, so a webhook
 * can't reach them), but we guard defensively because erasing either
 * would corrupt the platform.
 *   …f00d  — owns every official Studio Expert (migration 0035).
 *   …bbbbb — system admin used by the OIDC cron (migration 0021).
 */
export const PROTECTED_SYSTEM_USER_IDS: readonly string[] = [
  "00000000-0000-0000-0000-00000000f00d",
  "00000000-0000-0000-0000-0000000bbbbb",
];

export interface EraseUserResult {
  userId: string;
  /** False when no users row exists for this id (already gone / never existed). */
  found: boolean;
  /** True when the id is a protected system sentinel — nothing was touched. */
  isProtected: boolean;
  /** True when the row was already a tombstone (erased_at set) — no-op fast path. */
  alreadyErased: boolean;
  /** Sole-owned workspaces hard-deleted (with all their content). */
  workspacesDeleted: number;
  /**
   * The ids of the sole-owned workspaces torn down in Phase 5. Their
   * GCS objects (workspaces/{id}/ + images/{id}/) are deleted AFTER the
   * transaction commits — see the post-commit block below. Empty when
   * no workspace was deleted (incl. the already-erased fast path).
   * SHARED workspaces that were reassigned are NEVER listed here: their
   * files live on with the surviving workspace.
   */
  deletedWorkspaceIds: string[];
  /** Shared workspaces whose ownership was transferred to a remaining member. */
  workspacesReassigned: number;
  /** Empty personal orgs hard-deleted. */
  personalOrgsDeleted: number;
  /** True once the users row has been anonymised to a PII-free tombstone. */
  tombstoned: boolean;
  /**
   * The ORIGINAL clerk_user_id, captured before tombstoning. Lets the
   * admin path optionally delete the Clerk-side identity too. Null when
   * the user was not found / already erased.
   */
  originalClerkUserId: string | null;
}

/**
 * Documented coverage of every table that holds user-attributable data.
 * The completeness guard test asserts the live schema's user/workspace-
 * touching tables are all listed here, so a newly-added table can't
 * silently escape erasure. Keys are table names; values describe HOW the
 * data is handled.
 *
 * NOTE ON GCS (not a table, so no entry): the actual stored FILES for
 * sole-owned workspaces (documents under `workspaces/{id}/`, images
 * under `images/{id}/`) are deleted best-effort AFTER this transaction
 * commits — see the post-commit block in `eraseUser`. Shared/reassigned
 * workspaces keep their files.
 */
export const ERASURE_TABLE_COVERAGE: Record<string, string> = {
  // ── tombstoned (PII scrubbed in place) ──
  users: "tombstone: PII scrubbed, row retained as anchor for retained records",
  // ── retained, de-identified (legal retention) ──
  payments: "retain: financial record; FK points at tombstone",
  credit_accounts: "retain: financial record (owner_id is non-FK uuid → tombstone id)",
  credit_ledger: "retain: financial record; cascades off credit_accounts only",
  metered_usage_events: "retain: COGS/usage financial record; FK points at tombstone",
  admin_audit_log: "retain: audit record; actor FK points at tombstone",
  admin_impersonation_sessions: "retain: audit record; FKs point at tombstone",
  studio_unlock_requests:
    "retain: financial + approval-decision record ($24 charge trail); FKs point at tombstone",
  landing_copy: "retain: admin content; updated_by FK points at tombstone",
  marketing_content: "retain: published content; authorship FKs point at tombstone",
  // ── deleted by user ownership ──
  workspaces: "reassign if shared else delete (cascades workspace-scoped content)",
  workspace_members: "delete by workspace (sole) + by user_id (remaining)",
  workspace_folders: "delete by user_id",
  moe_runs: "delete by user_id (cascades messages/consents/spawn artifacts)",
  skill_runs: "delete by user_id + by workspace",
  moe_connector_consents: "delete by user_id",
  moe_run_spawn_artifacts: "delete by user_id (also cascades off workspace/run)",
  connectors: "delete by owner_user_id (holds encrypted credentials)",
  agents: "delete by owner_user_id",
  agents_history: "delete by owner_user_id",
  agent_eval_runs: "delete by owner_user_id",
  user_api_keys: "delete by user_id (BYOK secrets)",
  user_login_events: "delete by user_id (session-activity data, not a financial/audit record)",
  feedback:
    "delete by user_id (their own words and picture; workspace/thread/message refs are SET NULL elsewhere)",
  notices:
    "delete where audience_user_id = user (replies to their feedback); notices for everyone are not theirs",
  notice_states: "delete by user_id (what they read or dismissed)",
  user_guides: "delete by user_id (which first-step guides they closed)",
  org_seat_caps: "delete by user_id (+ cascades off personal org)",
  org_memberships: "delete by user_id (Clerk membership mirror; not a financial/audit record)",
  orgs: "delete personal org when empty (cascades templates/seat caps)",
  // ── workspace-scoped: deleted via owned-workspace teardown, retained in shared ──
  canvas_states:
    "cascade off workspace; the user's own canvas (user_id) deleted in survivors; null updated_by in survivors",
  canvas_shared_blocks:
    "cascade off workspace; the user's shared blocks and notes (author_id) deleted in survivors; null unshared_by",
  document_states: "cascade off workspace; null updated_by in survivors",
  documents: "cascade off workspace; null uploaded_by/updated_by in survivors",
  simple_docs: "cascade off documents (→ workspace); null updated_by in survivors",
  simple_doc_versions: "cascade off documents (→ workspace); null created_by in survivors",
  item_leases:
    "cascade off workspace/document; the user's own check-outs deleted in survivors (0134)",
  file_versions: "cascade off workspace/document; null created_by in survivors (0134)",
  simplesheets: "cascade off workspace/document; null created_by in survivors (0142)",
  file_jobs:
    "cascade off workspace/user/moe_runs/document; snapshot and file under workspaces/{id}/ (GCS cleanup)",
  workflow_jobs: "cascade off workspace/user/moe_runs (migration 0128)",
  moe_sources: "cascade off workspace",
  moe_source_figures: "cascade off workspace",
  moe_citations: "cascade off workspace",
  moe_messages: "cascade off moe_runs",
  moe_run_plans: "cascade off moe_runs (run_id ON DELETE CASCADE) → moe_run_plan_stages",
  pdf_extractions: "cascade off workspace/document; null extracted_by in survivors",
  document_shares: "cascade off workspace/document; null created_by in survivors",
  publications:
    "retain: deliberately published public page (migration 0150); null created_by (no personal data in it)",
  publication_items:
    "retain: a published snapshot; its snapshot/source ids go null when the owner's workspaces are deleted (FK SET NULL)",
  publication_events:
    "de-identify: the Library funnel (0150); null user_id and the copy's ids (visitor_id is a random id, no PII)",
  images: "cascade off workspace; null uploaded_by_user_id in survivors",
  canvas_templates: "cascade off personal org; null created_by in survivors",
  workspace_entities: "delete by owned workspace (no FK cascade)",
  workspace_sources: "delete by owned workspace (no FK cascade)",
  workspace_facts: "delete by owned workspace (no FK cascade)",
  workspace_assumptions: "delete by owned workspace (no FK cascade)",
  workspace_model_overrides: "delete by owned workspace (no FK cascade)",
  workspace_persona_forks: "delete by owned workspace (no FK cascade)",
  workspace_egress_denyterms: "cascade off workspace",
  workspace_messages:
    "cascade off workspace; the user's own Team lines (author_id) deleted in survivors (0133)",
  workspace_invites:
    "cascade off workspace; invites addressed to the user's email deleted; invited_by nulled in survivors (0131)",
  workspace_invite_links: "cascade off workspace; created_by nulled in survivors (0144)",
  workspace_looks: "cascade off workspace; created_by nulled in survivors (0149, Looks S7)",
  workspace_templates:
    "cascade off source workspace (ON DELETE CASCADE); created_by is SET NULL " +
    "on user delete and points at the tombstone under erasure (admin-published content)",
  // ── global attribution: null the user link, keep the global row ──
  moe_admin_config: "null updated_by_user_id (global config)",
  moe_models: "null updated_by_user_id (global registry)",
  admin_cost_inputs: "null updated_by_user_id (global singleton config, Sprint 4 / item D)",
  engine_runs: "null started_by_user_id (admin engine test bench, migration 0112)",
  reports: "null created_by_user_id (admin engine test bench, migration 0113)",
  report_sections: "cascade off reports; no user column",
  report_drafts: "null created_by_user_id (admin engine test bench, migration 0114)",
  moe_run_steps:
    "cascade off moe_runs/workspace; admin-only Moe bench turn record (migration 0119)",
  moe_bench_results:
    "null created_by (admin-only Moe bench results, migration 0119); no FK to runs/workspaces",
  moe_content_versions:
    "null created_by (admin-only Moe content store, migration 0126; published versions are global)",
  moe_content_drafts: "delete by user_id (an admin's unpublished drafts, migration 0126)",
  moe_content_evals:
    "delete the user's evals, and any eval whose plan copied the user's chats (they hold chat text; migration 0126)",
  marketing_images: "null uploaded_by_user_id (public asset)",
  // ── no user/workspace PII — untouched ──
  predicates: "global registry; no user data",
  access_requests: "lead capture; approved_by is non-FK uuid → left as tombstone id",
};

interface OwnedWorkspaceRow {
  id: string;
  org_id: string;
  is_personal: boolean;
  has_other_members: boolean;
}

/** The transaction handle drizzle hands the `db.transaction` callback. */
type EraseTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Tear a set of workspaces down completely, in FK-safe order. This is
 * the SINGLE definition of "what deleting a workspace destroys" so the
 * two erasure engines (user-account erasure and org erasure) can never
 * drift on it.
 *
 * The knowledge-layer tables (workspace_entities/sources/facts/…) have
 * NO FK to workspaces — they're RLS-gated uuid columns — so a workspace
 * DELETE will not cascade to them; they must be removed explicitly (5a).
 * workspace_members → workspaces is a RESTRICT FK, so membership rows go
 * before the workspace (5b). The final workspace DELETE (5c) cascades to
 * canvas_states, document_states, documents (→ pdf_extractions,
 * → simple_docs), moe_sources, moe_citations, moe_runs (→ moe_messages),
 * images, workspace_egress_denyterms and moe_run_spawn_artifacts.
 *
 * No-op on an empty list. Must run inside the caller's transaction.
 */
async function deleteWorkspacesDeep(tx: EraseTx, workspaceIds: string[]): Promise<void> {
  if (workspaceIds.length === 0) return;
  const ids = sql.join(
    workspaceIds.map((id) => sql`${id}`),
    sql`, `
  );
  // 5a. knowledge-layer tables (no FK cascade) — explicit deletes.
  await tx.execute(sql`DELETE FROM workspace_entities WHERE workspace_id IN (${ids})`);
  await tx.execute(sql`DELETE FROM workspace_sources WHERE workspace_id IN (${ids})`);
  await tx.execute(sql`DELETE FROM workspace_facts WHERE workspace_id IN (${ids})`);
  await tx.execute(sql`DELETE FROM workspace_assumptions WHERE workspace_id IN (${ids})`);
  await tx.execute(sql`DELETE FROM workspace_model_overrides WHERE workspace_id IN (${ids})`);
  await tx.execute(sql`DELETE FROM workspace_persona_forks WHERE workspace_id IN (${ids})`);
  await tx.execute(sql`DELETE FROM skill_runs WHERE workspace_id IN (${ids})`);
  // 5b. workspace_members → workspaces is a restrict FK; clear first.
  await tx.execute(sql`DELETE FROM workspace_members WHERE workspace_id IN (${ids})`);
  // 5c. the workspace DELETE cascades the rest (see doc comment).
  await tx.execute(sql`DELETE FROM workspaces WHERE id IN (${ids})`);
}

/**
 * Optional dependency injection for `eraseUser`. Defaults are the real
 * GCS helper, the real RazorPay client, + `console`. The three
 * production callers (webhook, cron, admin) pass nothing and get the
 * real behaviour; tests inject stubs to assert the cancel-first step
 * and the post-commit GCS cleanup without a real RazorPay/GCS account.
 */
export interface EraseUserOpts {
  deleteWorkspaceObjects?: typeof deleteWorkspaceObjectsImpl;
  logger?: {
    info: (...args: unknown[]) => void;
    warn?: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
  cancelRazorpaySubscription?: typeof cancelRazorpaySubscriptionImpl;
  getRazorpayConfig?: typeof getRazorpayConfigImpl;
}

/**
 * RazorPay error strings that mean the mandate is ALREADY dead — see
 * https://razorpay.com/docs/api/payments/subscriptions/cancel-subscription/ :
 * cancelling a subscription that is already `cancelled` or `expired`
 * both 400 with "Subscription is not cancellable in <state> status."
 * (RazorPay doesn't expose a structured error code for this — text is
 * the only signal — so the match is a substring, not an exact string.)
 * That is the SAME end state erasure wants, so a retry that lands after
 * a prior successful-but-crashed-before-commit cancel must treat it as
 * success, not failure, or erasure could never complete. Every OTHER
 * failure (network, auth, a genuinely in-progress concurrent operation)
 * does NOT match this pattern and still halts erasure.
 */
const RAZORPAY_ALREADY_CANCELLED_PATTERN = /not cancellable in/i;

/**
 * Phase -1 (pre-transaction) — cancel-first (#22). A live RazorPay
 * mandate must be DEAD before we destroy the account it bills; otherwise
 * RazorPay keeps standing authorization to charge a person whose
 * workspaces, content and account no longer exist. Runs OUTSIDE the
 * destructive transaction — it's a network call, and the house
 * convention elsewhere (the Exa Contents snapshot backfill, the image-gen
 * tool) is to keep network calls off the DB connection.
 *
 * Always cancels IMMEDIATELY (`cancelAtCycleEnd: false`) — deliberately
 * NOT the same call the self-serve `/payments/subscription/cancel` route
 * makes (`cancelAtCycleEnd: true`). Do not "harmonize" these two call
 * sites into one shape: cycle-end semantics exist to preserve access the
 * user already paid for through the period they bought; erasure destroys
 * the thing that access points at, so riding the mandate to cycle-end
 * here would just leave RazorPay authorized to charge a ghost.
 *
 * No subscription on the account → no-op. A subscription present →
 * attempt cancellation regardless of our cached `subscription_status`
 * (that status can be stale — e.g. a `subscription.cancelled` webhook
 * that hasn't landed yet, or a retry after a prior cancel that
 * succeeded but crashed before the destructive transaction committed).
 * RazorPay's own response is the source of truth: an "already dead"
 * 400 (see RAZORPAY_ALREADY_CANCELLED_PATTERN) is treated as success;
 * anything else re-throws, which the caller MUST let propagate — that
 * is what halts erasure in a retryable state.
 */
async function cancelLiveSubscriptionForErasure(
  db: Database,
  userId: string,
  deps: {
    cancelRazorpaySubscription: typeof cancelRazorpaySubscriptionImpl;
    getRazorpayConfig: typeof getRazorpayConfigImpl;
    logger: NonNullable<EraseUserOpts["logger"]>;
  }
): Promise<void> {
  const rows = (await db.execute(
    sql`SELECT razorpay_subscription_id FROM credit_accounts
         WHERE owner_type = 'user' AND owner_id = ${userId}
         LIMIT 1`
  )) as unknown as Array<{ razorpay_subscription_id: string | null }>;
  const subscriptionId = rows[0]?.razorpay_subscription_id ?? null;
  if (!subscriptionId) return;

  const config = deps.getRazorpayConfig();
  if (!config) {
    // A subscription id is on file but we have no way to reach RazorPay
    // to kill it — this is an ops emergency (secrets missing/rotated
    // out from under a live mandate), not a "nothing to do" case. Throw
    // loudly rather than silently let erasure proceed with the mandate
    // still live.
    throw new Error(`razorpay_not_configured_but_subscription_active:${userId}:${subscriptionId}`);
  }

  let cancelled: RazorpaySubscription;
  try {
    cancelled = await deps.cancelRazorpaySubscription(config as RazorpayConfig, {
      subscriptionId,
      cancelAtCycleEnd: false,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (RAZORPAY_ALREADY_CANCELLED_PATTERN.test(message)) {
      deps.logger.info({
        msg: "erase_user_subscription_already_dead",
        userId,
        subscriptionId,
        detail: message,
      });
      return;
    }
    deps.logger.error({
      msg: "erase_user_subscription_cancel_failed",
      userId,
      subscriptionId,
      error: message,
    });
    throw err;
  }
  deps.logger.info({
    msg: "erase_user_subscription_cancelled",
    userId,
    subscriptionId,
    status: cancelled.status,
  });
}

/**
 * Permanently erase a user's personal data + content and anonymise the
 * users row to a PII-free tombstone. Idempotent. Always pass the
 * BYPASSRLS `adminDb` handle.
 *
 * BEFORE the destructive transaction: cancel-first (#22) — see
 * `cancelLiveSubscriptionForErasure`. A thrown error here propagates
 * OUT of `eraseUser` untouched — every caller (webhook, cron, admin)
 * already treats a thrown `eraseUser` as "erasure failed, retry later"
 * (the webhook 500s and Clerk retries; the cron sweep's row stays
 * pending for tomorrow; the admin route surfaces the failure), so a
 * cancellation failure naturally halts erasure in a retryable state
 * with no new failure-handling machinery required.
 *
 * After the DB transaction COMMITS, the stored FILES of the sole-owned
 * workspaces that were torn down are deleted from GCS best-effort (a
 * non-transactional side effect). A GCS failure is logged loudly but
 * does NOT throw — the DB erasure is the compliance-critical part and
 * must not be undone or blocked by a bucket hiccup. Because a re-run
 * fast-exits on the tombstone, a failed GCS delete won't auto-retry;
 * `scripts/backfill-orphan-gcs.ts` is the reconciliation path.
 */
export async function eraseUser(
  db: Database,
  userId: string,
  opts?: EraseUserOpts
): Promise<EraseUserResult> {
  const base: EraseUserResult = {
    userId,
    found: false,
    isProtected: false,
    alreadyErased: false,
    workspacesDeleted: 0,
    deletedWorkspaceIds: [],
    workspacesReassigned: 0,
    personalOrgsDeleted: 0,
    tombstoned: false,
    originalClerkUserId: null,
  };

  if (PROTECTED_SYSTEM_USER_IDS.includes(userId)) {
    return { ...base, isProtected: true };
  }

  await cancelLiveSubscriptionForErasure(db, userId, {
    cancelRazorpaySubscription: opts?.cancelRazorpaySubscription ?? cancelRazorpaySubscriptionImpl,
    getRazorpayConfig: opts?.getRazorpayConfig ?? getRazorpayConfigImpl,
    logger: opts?.logger ?? console,
  });

  // Pictures sent with their feedback (feedback/{id}.{ext}), removed from the bucket after the commit.
  let feedbackPictures: string[] = [];
  const result = await db.transaction(async (tx) => {
    // ── Phase 0: load + guard ───────────────────────────────────────
    // `email` captured here (Phase 0), used in Phase 10 (#24) to record
    // the trial re-farming guard — by the time Phase 10 runs, the row's
    // own email column has already been overwritten to the synthetic
    // tombstone value.
    const userRows = (await tx.execute(
      sql`SELECT clerk_user_id, erased_at, email FROM users WHERE id = ${userId} FOR UPDATE`
    )) as unknown as Array<{ clerk_user_id: string; erased_at: Date | null; email: string }>;

    if (userRows.length === 0) {
      return base; // never existed / already hard-deleted
    }
    const originalClerkUserId = userRows[0].clerk_user_id;
    const originalEmail = userRows[0].email;
    if (userRows[0].erased_at !== null) {
      // Already a tombstone — fast path, do not reprocess.
      return { ...base, found: true, alreadyErased: true, originalClerkUserId };
    }

    // ── Phase 1: classify owned workspaces ──────────────────────────
    const owned = (await tx.execute(
      sql`SELECT w.id::text AS id,
                 w.org_id::text AS org_id,
                 o.is_personal AS is_personal,
                 EXISTS (
                   SELECT 1 FROM workspace_members m
                   WHERE m.workspace_id = w.id AND m.user_id <> ${userId}
                 ) AS has_other_members
            FROM workspaces w
            JOIN orgs o ON o.id = w.org_id
           WHERE w.owner_id = ${userId}`
    )) as unknown as OwnedWorkspaceRow[];

    const toDelete = owned.filter((w) => !w.has_other_members).map((w) => w.id);
    const toReassign = owned.filter((w) => w.has_other_members).map((w) => w.id);
    const candidatePersonalOrgIds = Array.from(
      new Set(owned.filter((w) => w.is_personal).map((w) => w.org_id))
    );

    // ── Phase 2: delete the user's cross-workspace activity ──────────
    // These reference the user directly and live in BOTH sole-owned
    // workspaces (about to be torn down) and shared ones (which survive),
    // so we key on user_id to catch the user's chats/runs everywhere.
    // moe_runs cascade reaches moe_messages, run-scoped consents and
    // run-scoped spawn artifacts; the explicit consent/spawn deletes are
    // belt-and-braces for any user-keyed rows under another owner's run.
    await tx.execute(sql`DELETE FROM moe_run_spawn_artifacts WHERE user_id = ${userId}`);
    await tx.execute(sql`DELETE FROM moe_connector_consents WHERE user_id = ${userId}`);
    // Evals copy chat text (plan.messages, results.reply): delete the user's own, and every other admin's eval whose
    // plan was taken from this user's chats. BEFORE moe_runs below: the join finds those chats through moe_runs, and
    // once they are deleted it finds none (review of PR #915, finding 8).
    await tx.execute(sql`
      DELETE FROM moe_content_evals e
      WHERE e.created_by = ${userId}
         OR EXISTS (
           SELECT 1 FROM jsonb_array_elements(e.plan) AS p(item)
           JOIN moe_runs r ON r.id::text = p.item ->> 'sourceRunId'
           WHERE r.user_id = ${userId}
         )`);
    await tx.execute(sql`DELETE FROM moe_runs WHERE user_id = ${userId}`);
    await tx.execute(sql`DELETE FROM skill_runs WHERE user_id = ${userId}`);

    // ── Phase 3: reassign shared workspaces to a remaining member ────
    for (const wsId of toReassign) {
      const candidate = (await tx.execute(
        sql`SELECT user_id::text AS user_id
              FROM workspace_members
             WHERE workspace_id = ${wsId} AND user_id <> ${userId}
             ORDER BY (role = 'owner') DESC, joined_at ASC
             LIMIT 1`
      )) as unknown as Array<{ user_id: string }>;
      if (candidate.length === 0) continue; // defensive; has_other_members said otherwise
      const newOwner = candidate[0].user_id;
      await tx.execute(
        sql`UPDATE workspaces SET owner_id = ${newOwner}, updated_at = now() WHERE id = ${wsId}`
      );
      await tx.execute(
        sql`UPDATE workspace_members SET role = 'owner' WHERE workspace_id = ${wsId} AND user_id = ${newOwner}`
      );
    }

    // ── Phase 4: null the user's attribution in surviving rows ───────
    // Rows in sole-owned workspaces get deleted in Phase 5 regardless;
    // nulling first is harmless and removes the activity trail that
    // would otherwise link the anonymised tombstone to team artifacts.
    await tx.execute(sql`UPDATE documents SET uploaded_by = NULL WHERE uploaded_by = ${userId}`);
    await tx.execute(sql`UPDATE documents SET updated_by = NULL WHERE updated_by = ${userId}`);
    await tx.execute(sql`UPDATE canvas_states SET updated_by = NULL WHERE updated_by = ${userId}`);
    // K4 — one canvas per person: theirs goes, and what they shared in a surviving workspace goes with it.
    await tx.execute(sql`DELETE FROM canvas_states WHERE user_id = ${userId}`);
    await tx.execute(sql`DELETE FROM canvas_shared_blocks WHERE author_id = ${userId}`);
    await tx.execute(
      sql`UPDATE canvas_shared_blocks SET unshared_by = NULL WHERE unshared_by = ${userId}`
    );
    // K6 — their lines in a surviving workspace's Team thread are their words: they go.
    await tx.execute(sql`DELETE FROM workspace_messages WHERE author_id = ${userId}`);
    await tx.execute(
      sql`UPDATE document_states SET updated_by = NULL WHERE updated_by = ${userId}`
    );
    await tx.execute(sql`UPDATE simple_docs SET updated_by = NULL WHERE updated_by = ${userId}`);
    await tx.execute(
      sql`UPDATE simple_doc_versions SET created_by = NULL WHERE created_by = ${userId}`
    );
    // K7 — a check-out they hold in a surviving workspace is let go; the versions they saved stay, unattributed.
    await tx.execute(sql`DELETE FROM item_leases WHERE holder_id = ${userId}`);
    await tx.execute(sql`UPDATE file_versions SET created_by = NULL WHERE created_by = ${userId}`);
    // simplesheets (0142): the mark stays on a surviving model, unattributed.
    await tx.execute(sql`UPDATE simplesheets SET created_by = NULL WHERE created_by = ${userId}`);
    await tx.execute(
      sql`UPDATE images SET uploaded_by_user_id = NULL WHERE uploaded_by_user_id = ${userId}`
    );
    await tx.execute(
      sql`UPDATE pdf_extractions SET extracted_by = NULL WHERE extracted_by = ${userId}`
    );
    await tx.execute(
      sql`UPDATE document_shares SET created_by = NULL WHERE created_by = ${userId}`
    );
    // The Library (0150): a publication stays public, unattributed; the funnel keeps the count, not the person.
    await tx.execute(sql`UPDATE publications SET created_by = NULL WHERE created_by = ${userId}`);
    await tx.execute(
      sql`UPDATE publication_events SET user_id = NULL, copy_workspace_id = NULL, copy_document_id = NULL WHERE user_id = ${userId}`
    );
    await tx.execute(
      sql`UPDATE canvas_templates SET created_by = NULL WHERE created_by = ${userId}`
    );
    await tx.execute(
      sql`UPDATE marketing_images SET uploaded_by_user_id = NULL WHERE uploaded_by_user_id = ${userId}`
    );
    await tx.execute(
      sql`UPDATE moe_admin_config SET updated_by_user_id = NULL WHERE updated_by_user_id = ${userId}`
    );
    await tx.execute(
      sql`UPDATE moe_models SET updated_by_user_id = NULL WHERE updated_by_user_id = ${userId}`
    );
    await tx.execute(
      sql`UPDATE admin_cost_inputs SET updated_by_user_id = NULL WHERE updated_by_user_id = ${userId}`
    );
    await tx.execute(
      sql`UPDATE engine_runs SET started_by_user_id = NULL WHERE started_by_user_id = ${userId}`
    );
    await tx.execute(
      sql`UPDATE reports SET created_by_user_id = NULL WHERE created_by_user_id = ${userId}`
    );
    await tx.execute(
      sql`UPDATE report_drafts SET created_by_user_id = NULL WHERE created_by_user_id = ${userId}`
    );
    await tx.execute(
      sql`UPDATE moe_bench_results SET created_by = NULL WHERE created_by = ${userId}`
    );
    await tx.execute(
      sql`UPDATE moe_content_versions SET created_by = NULL WHERE created_by = ${userId}`
    );
    await tx.execute(sql`DELETE FROM moe_content_drafts WHERE user_id = ${userId}`);
    // K3 (0131): the places other owners held for this person's address, and their own name on invites they sent.
    await tx.execute(sql`DELETE FROM workspace_invites WHERE email = lower(${originalEmail})`);
    await tx.execute(
      sql`UPDATE workspace_invites SET invited_by = NULL WHERE invited_by = ${userId}`
    );
    // 0144: their name on the invite links of workspaces that survive them.
    await tx.execute(
      sql`UPDATE workspace_invite_links SET created_by = NULL WHERE created_by = ${userId}`
    );
    // 0149 (Looks S7): their name on the template looks of workspaces that survive them.
    await tx.execute(
      sql`UPDATE workspace_looks SET created_by = NULL WHERE created_by = ${userId}`
    );

    // ── Phase 5: tear down sole-owned workspaces ─────────────────────
    // Shared with `eraseOrg` so the two engines never drift on what a
    // workspace teardown destroys.
    await deleteWorkspacesDeep(tx, toDelete);

    // ── Phase 6: the user's remaining memberships (shared workspaces) ─
    await tx.execute(sql`DELETE FROM workspace_members WHERE user_id = ${userId}`);

    // ── Phase 7: the user's personal-scoped data ─────────────────────
    // agent_eval_runs / agents_history before agents (defensive ordering).
    await tx.execute(sql`DELETE FROM agent_eval_runs WHERE owner_user_id = ${userId}`);
    await tx.execute(sql`DELETE FROM agents_history WHERE owner_user_id = ${userId}`);
    await tx.execute(sql`DELETE FROM agents WHERE owner_user_id = ${userId}`);
    await tx.execute(sql`DELETE FROM connectors WHERE owner_user_id = ${userId}`);
    await tx.execute(sql`DELETE FROM workspace_folders WHERE user_id = ${userId}`);
    await tx.execute(sql`DELETE FROM user_api_keys WHERE user_id = ${userId}`);
    await tx.execute(sql`DELETE FROM user_login_events WHERE user_id = ${userId}`);
    // Comms (0137): their feedback, the notices meant for them alone, and what they read or dismissed.
    await tx.execute(sql`DELETE FROM notice_states WHERE user_id = ${userId}`);
    // Comms (0139): which first-step guides they closed with "Got it".
    await tx.execute(sql`DELETE FROM user_guides WHERE user_id = ${userId}`);
    await tx.execute(sql`DELETE FROM notices WHERE audience_user_id = ${userId}`);
    feedbackPictures = (
      await tx
        .delete(feedback)
        .where(eq(feedback.userId, userId))
        .returning({ path: feedback.picturePath })
    )
      .map((r) => r.path)
      .filter((p): p is string => Boolean(p));
    await tx.execute(sql`DELETE FROM org_seat_caps WHERE user_id = ${userId}`);
    // Clerk membership mirror (0104). The user row is TOMBSTONED, not
    // DELETEd, so the FK ON DELETE CASCADE never fires — remove the
    // erased user's memberships across every org explicitly.
    await tx.execute(sql`DELETE FROM org_memberships WHERE user_id = ${userId}`);

    // ── Phase 8: delete now-empty personal orgs ──────────────────────
    let personalOrgsDeleted = 0;
    for (const orgId of candidatePersonalOrgIds) {
      const stillHasWs = (await tx.execute(
        sql`SELECT EXISTS (SELECT 1 FROM workspaces WHERE org_id = ${orgId}) AS has_ws`
      )) as unknown as Array<{ has_ws: boolean }>;
      if (stillHasWs[0]?.has_ws) continue; // shared/co-owned org still in use
      // Cascades canvas_templates + org_seat_caps scoped to this org.
      const deleted = (await tx.execute(
        sql`DELETE FROM orgs WHERE id = ${orgId} AND is_personal = true RETURNING id`
      )) as unknown as Array<{ id: string }>;
      personalOrgsDeleted += deleted.length;
    }

    // ── Phase 9: financial + audit records are RETAINED (no-op) ──────
    // payments / credit_accounts / credit_ledger / metered_usage_events /
    // admin_audit_log / admin_impersonation_sessions / landing_copy /
    // marketing_content stay; the tombstone below keeps their user FKs
    // valid + PII-free.

    // ── Phase 10: anonymise the users row to a PII-free tombstone ────
    // Deterministic synthetic identifiers derived from the immutable id
    // keep this idempotent and satisfy the unique constraints on email
    // + clerk_user_id.
    await tx.execute(sql`
      UPDATE users SET
        email = ${"deleted-" + userId + "@deleted.invalid"},
        name = 'Deleted user',
        avatar_url = NULL,
        clerk_user_id = ${"deleted_" + userId},
        role = 'member',
        is_admin = false,
        can_publish_moe_content = false,
        signup_attribution = NULL,
        deleted_at = COALESCE(deleted_at, now()),
        erased_at = now(),
        updated_at = now()
      WHERE id = ${userId}
    `);

    // ── Phase 10b: record the trial re-farming guard (#24) ───────────
    // Same transaction as the tombstone write — a rollback undoes the
    // marker along with the rest of the erasure, so the two can never
    // diverge. Uses the email captured in Phase 0, before the UPDATE
    // above overwrote it. `tx` supports the full query builder (same
    // cast convention used elsewhere for a PgTransaction handle).
    await recordTrialRefarmGuard(tx as unknown as Database, originalEmail);

    return {
      userId,
      found: true,
      isProtected: false,
      alreadyErased: false,
      workspacesDeleted: toDelete.length,
      deletedWorkspaceIds: toDelete,
      workspacesReassigned: toReassign.length,
      personalOrgsDeleted,
      tombstoned: true,
      originalClerkUserId,
    };
  });

  // ── Post-commit: delete the stored FILES (GCS) — best-effort ────────
  // Runs OUTSIDE the transaction on purpose: GCS is not transactional,
  // and the DB erasure (the compliance-critical part) is already
  // durable. We only clean up the SOLE-OWNED workspaces (toDelete) —
  // never the reassigned/shared ones, whose files live on with the
  // surviving workspace. On any failure we LOG the ids + prefixes so a
  // reconciliation sweep can find the orphans, then swallow: a bucket
  // error must not fail the webhook / cron or re-open the DB deletion.
  if (result.deletedWorkspaceIds.length > 0) {
    const del = opts?.deleteWorkspaceObjects ?? deleteWorkspaceObjectsImpl;
    const logger = opts?.logger ?? console;
    try {
      const gcs = await del(result.deletedWorkspaceIds);
      if (gcs.failed.length > 0) {
        logger.error({
          msg: "erase_user_gcs_cleanup_failed",
          userId,
          failed: gcs.failed,
          prefixes: gcs.failed.flatMap((f) => [`workspaces/${f.id}/`, `images/${f.id}/`]),
          hint: "run scripts/backfill-orphan-gcs.ts to reconcile orphaned objects",
        });
      } else {
        logger.info({
          msg: "erase_user_gcs_cleanup_ok",
          userId,
          workspaceIds: gcs.ok,
        });
      }
    } catch (err) {
      // Defensive: deleteWorkspaceObjects is per-id best-effort and
      // should not throw, but a lazy-import or client-construction
      // failure could. Never let it escape.
      logger.error({
        msg: "erase_user_gcs_cleanup_threw",
        userId,
        deletedWorkspaceIds: result.deletedWorkspaceIds,
        prefixes: result.deletedWorkspaceIds.flatMap((id) => [
          `workspaces/${id}/`,
          `images/${id}/`,
        ]),
        error: err instanceof Error ? err.message : String(err),
        hint: "run scripts/backfill-orphan-gcs.ts to reconcile orphaned objects",
      });
    }
  }

  // Their feedback pictures, best-effort like the files above: a failure is logged with the paths, never thrown.
  for (const path of feedbackPictures) {
    try {
      await deleteObjectByPath(path);
    } catch (err) {
      (opts?.logger ?? console).error({
        msg: "erase_user_feedback_picture_cleanup_failed",
        userId,
        path,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return result;
}

export interface EraseOrgResult {
  clerkOrgId: string;
  /** Our internal orgs.id, or null when no org matched the Clerk id. */
  orgId: string | null;
  /** False when no orgs row exists for this Clerk id (never provisioned / already gone). */
  found: boolean;
  /** Workspaces (across ALL members) torn down with their content. */
  workspacesDeleted: number;
  /**
   * The ids of the workspaces torn down. Their GCS objects
   * (workspaces/{id}/ + images/{id}/) are deleted AFTER the transaction
   * commits — see the post-commit block. Empty on the no-op replay path.
   */
  deletedWorkspaceIds: string[];
  /** True once the org row has been scrubbed to a soft-deleted shell. */
  tombstoned: boolean;
}

/**
 * Permanently erase an ORGANISATION's content when the org is deleted in
 * Clerk (`organization.deleted` webhook). Deleting an org destroys the
 * WHOLE org — every workspace under it, owned by ANY member, plus all
 * their content and stored files. Clerk only lets an org admin trigger
 * this, so the broad teardown is the intended semantic.
 *
 * WHY A SHELL IS RETAINED (not a hard DELETE of the orgs row)
 * ----------------------------------------------------------
 * `metered_usage_events.org_id` is a SET-NULL FK: hard-deleting the org
 * would strip the org attribution off historical COGS/usage rows we are
 * legally required to keep (mirrors the `eraseUser` retain-financial /
 * de-identify design locked with Joshua 2026-06-24). So we scrub the org
 * to a PII-free, soft-deleted SHELL: name → "Deleted organization",
 * deleted_at set. The shell keeps those financial FKs valid while holding
 * zero identifying data. `org_seat_caps` and `canvas_templates` normally
 * cascade off `orgs`, but because the shell survives they're deleted
 * explicitly here.
 *
 * The org's MEMBERS (their users rows) are NOT touched — they remain real
 * people who merely lost this org; their memberships die with the
 * workspaces (deleteWorkspacesDeep clears workspace_members). Credit
 * accounts (owner_type='org') are financial records and are retained.
 *
 * NO cancel-first RazorPay step here (contrast `eraseUser` / #22): an
 * org-owned credit account can never hold a live RazorPay subscription —
 * `recordSubscriptionCharge` (lib/credits/subscription.ts) refuses to
 * grant against any account whose `owner_type !== 'user'`, since every
 * seat is purchased individually (no team plan). There is nothing for
 * this function to cancel.
 *
 * Runs in ONE transaction on the BYPASSRLS `adminDb` handle (orgs +
 * workspaces + knowledge tables are FORCE-RLS'd and this runs with no
 * user session). IDEMPOTENT: a replay finds no workspaces left, re-scrubs
 * the already-scrubbed shell, and leaves deleted_at unchanged (COALESCE).
 * Stored files are cleaned up post-commit, best-effort, exactly as in
 * `eraseUser` — a bucket hiccup logs but never fails the webhook.
 */
export async function eraseOrg(
  db: Database,
  clerkOrgId: string,
  opts?: EraseUserOpts
): Promise<EraseOrgResult> {
  const base: EraseOrgResult = {
    clerkOrgId,
    orgId: null,
    found: false,
    workspacesDeleted: 0,
    deletedWorkspaceIds: [],
    tombstoned: false,
  };

  const result = await db.transaction(async (tx) => {
    // ── load + lock the org shell ───────────────────────────────────
    const orgRows = (await tx.execute(
      sql`SELECT id::text AS id FROM orgs WHERE clerk_org_id = ${clerkOrgId} FOR UPDATE`
    )) as unknown as Array<{ id: string }>;
    if (orgRows.length === 0) {
      return base; // never provisioned locally / already hard-deleted
    }
    const orgId = orgRows[0].id;

    // ── find every workspace under the org (all members) ────────────
    const wsRows = (await tx.execute(
      sql`SELECT id::text AS id FROM workspaces WHERE org_id = ${orgId}`
    )) as unknown as Array<{ id: string }>;
    const wsIds = wsRows.map((r) => r.id);

    // ── tear the workspaces down (shared with eraseUser) ────────────
    await deleteWorkspacesDeep(tx, wsIds);

    // ── org-scoped rows that would have cascaded off a DELETEd org ──
    // The shell survives, so remove them explicitly.
    await tx.execute(sql`DELETE FROM org_seat_caps WHERE org_id = ${orgId}`);
    await tx.execute(sql`DELETE FROM org_memberships WHERE org_id = ${orgId}`);
    await tx.execute(sql`DELETE FROM canvas_templates WHERE org_id = ${orgId}`);

    // ── scrub to a PII-free, soft-deleted shell (retain for FKs) ────
    await tx.execute(sql`
      UPDATE orgs SET
        name = 'Deleted organization',
        deleted_at = COALESCE(deleted_at, now()),
        updated_at = now()
      WHERE id = ${orgId}
    `);

    return {
      clerkOrgId,
      orgId,
      found: true,
      workspacesDeleted: wsIds.length,
      deletedWorkspaceIds: wsIds,
      tombstoned: true,
    };
  });

  // ── Post-commit: delete stored FILES (GCS) — best-effort ────────────
  // Same contract as eraseUser: never throw, log orphans for the
  // reconciliation sweep on failure.
  if (result.deletedWorkspaceIds.length > 0) {
    const del = opts?.deleteWorkspaceObjects ?? deleteWorkspaceObjectsImpl;
    const logger = opts?.logger ?? console;
    try {
      const gcs = await del(result.deletedWorkspaceIds);
      if (gcs.failed.length > 0) {
        logger.error({
          msg: "erase_org_gcs_cleanup_failed",
          clerkOrgId,
          orgId: result.orgId,
          failed: gcs.failed,
          prefixes: gcs.failed.flatMap((f) => [`workspaces/${f.id}/`, `images/${f.id}/`]),
          hint: "run scripts/backfill-orphan-gcs.ts to reconcile orphaned objects",
        });
      } else {
        logger.info({ msg: "erase_org_gcs_cleanup_ok", clerkOrgId, workspaceIds: gcs.ok });
      }
    } catch (err) {
      logger.error({
        msg: "erase_org_gcs_cleanup_threw",
        clerkOrgId,
        orgId: result.orgId,
        deletedWorkspaceIds: result.deletedWorkspaceIds,
        prefixes: result.deletedWorkspaceIds.flatMap((id) => [
          `workspaces/${id}/`,
          `images/${id}/`,
        ]),
        error: err instanceof Error ? err.message : String(err),
        hint: "run scripts/backfill-orphan-gcs.ts to reconcile orphaned objects",
      });
    }
  }

  return result;
}

export interface ErasureSweepResult {
  dryRun: boolean;
  /** Accounts matching `deleted_at IS NOT NULL AND erased_at IS NULL`. */
  pending: number;
  /** Accounts tombstoned this run (0 on a dry run). */
  erased: number;
}

/**
 * Failure-backstop reconciliation sweep. Finds accounts that were
 * marked deleted but whose synchronous webhook erasure never completed
 * (DB blip, deploy in-flight, mis-set CLERK_WEBHOOK_SECRET, …) and
 * finishes erasing them. Runs daily via the OIDC cron; also callable
 * by hand. NOT a grace window — it erases everything already flagged,
 * immediately. Each user is erased in its own transaction so one bad
 * row can't roll back the whole batch.
 */
export async function runErasureSweep(
  db: Database,
  { dryRun, limit = 100 }: { dryRun: boolean; limit?: number }
): Promise<ErasureSweepResult> {
  if (dryRun) {
    const countRows = (await db.execute(
      sql`SELECT count(*)::int AS count
            FROM users
           WHERE deleted_at IS NOT NULL AND erased_at IS NULL`
    )) as unknown as Array<{ count: number }>;
    return { dryRun: true, pending: countRows[0]?.count ?? 0, erased: 0 };
  }

  const rows = (await db.execute(
    sql`SELECT id::text AS id
          FROM users
         WHERE deleted_at IS NOT NULL AND erased_at IS NULL
         ORDER BY deleted_at ASC
         LIMIT ${limit}`
  )) as unknown as Array<{ id: string }>;

  let erased = 0;
  for (const row of rows) {
    try {
      const result = await eraseUser(db, row.id);
      if (result.tombstoned) erased += 1;
    } catch (err) {
      // One row's failure (e.g. a cancel-first RazorPay call that
      // couldn't reach a dead mandate — #22) must not abort the rest of
      // the batch. Each user already erases in its own transaction; the
      // only thing an uncaught throw here used to do was skip every
      // remaining row in THIS sweep too. The failed row stays pending
      // (deleted_at set, erased_at still null) and is retried on
      // tomorrow's sweep — same retry posture as any other failure path.
      console.error({
        msg: "erase_deleted_users_sweep_row_failed",
        userId: row.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { dryRun: false, pending: rows.length, erased };
}
