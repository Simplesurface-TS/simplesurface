import {
  pgTable,
  uuid,
  varchar,
  char,
  text,
  timestamp,
  integer,
  numeric,
  boolean,
  jsonb,
  primaryKey,
  index,
  uniqueIndex,
  unique,
  customType,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { CanvasPlacement, SignupAttribution } from "@simplesurface/shared";

// Sprint 16 §3.2: workspace knowledge layer tables live in
// `packages/knowledge` and are re-exported here so apps/api keeps
// `import { workspaceFacts } from "../db/schema.js"` working without
// reaching across packages at every call site. Drizzle's connection
// pool sees a single unified schema object via this re-export.
//
// Importing from the root `@simplesurface/knowledge` (not the `./schema`
// subpath) sidesteps a Vite/Vitest resolver edge case where subpath
// exports without a built dist/ fail to resolve to source.
export {
  workspaceEntities,
  workspaceSources,
  workspaceFacts,
  workspaceAssumptions,
  // Unused since 3 Nov 2026; dropped in a later cleanup migration.
  workspaceEgressDenyterms,
  predicates,
  // Sprint 16.8 — LLMOps v1 tables (re-exported so apps/api callers
  // import from the same `db/schema.ts` surface as every other table).
  workspacePersonaForks,
  // Moe Studio v1 — BYOK key store. Same re-export rationale: route
  // handlers / repository code keep importing from `db/schema.js`
  // regardless of whether a given table physically lives in apps/api
  // or @simplesurface/knowledge.
  userApiKeys,
  // Phase 2 — BYO-API connectors (per-user HTTP API definitions callable
  // as agent tools in chat via `toolId = connector:<id>`).
  connectors,
  // Agents — user-authored conversational personas that inhabit the Moe
  // chat in place of the default Moe (instructions + chosen skills + tools).
  agents,
  // Agent config version snapshots (Studio versioning + rollback, Inc 7.2f).
  agentsHistory,
  // Agent readiness-check results (Studio, Inc 7.2g).
  agentEvalRuns,
  type WorkspaceEntityRow,
  type WorkspaceSourceRow,
  type WorkspaceFactRow,
  type WorkspaceAssumptionRow,
  type PredicateRow,
  type WorkspacePersonaForkRow,
  type UserApiKeyRow,
  type UserApiKeyProvider,
  type ConnectorRow,
  type ConnectorMethod,
  type ConnectorAuthType,
  type AgentRow,
  type NewAgentRow,
  type AgentHistoryRow,
  type NewAgentHistoryRow,
  type AgentEvalRunRow,
  type NewAgentEvalRunRow,
} from "@simplesurface/knowledge";

export const users = pgTable("users", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  email: varchar("email", { length: 255 }).unique().notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  // Sprint 7: identity now comes from Clerk. `clerk_user_id` is the
  // Clerk-side subject (e.g. `user_2abc...`) and is the stable
  // lookup key on every authenticated request. Populated by the
  // lazy-upsert in `plugins/clerk-auth.ts` on first login.
  clerkUserId: text("clerk_user_id").notNull().unique(),
  avatarUrl: varchar("avatar_url", { length: 500 }),
  // App-level role. `admin` unlocks cross-workspace admin endpoints
  // (user listing, forced session invalidation, usage metrics).
  // Workspace-level roles live in `workspace_members` and are
  // orthogonal — an app-level admin is NOT automatically a member
  // of every workspace.
  role: varchar("role", { length: 20 }).notNull().default("member"),
  /**
   * Sprint 13 (C5 + E2 dependency): boolean admin flag. The
   * `role` column above predates this and stays a string for
   * legacy reasons; for new admin-only routes (POST
   * /admin/templates/global, POST /admin/hard-delete-sweep,
   * future admin dashboard) the BOOLEAN check is the canonical
   * gate. NOT NULL DEFAULT false — existing users + new signups
   * are non-admin; the seeded system-admin row from migration
   * 0021 is the first true value in production.
   */
  isAdmin: boolean("is_admin").notNull().default(false),
  /**
   * Migration 0129 (A3): may publish a Moe content version or roll one back. Bench access alone (platform admin)
   * still drafts, tests and runs evals. Checked by `assertCanPublishMoeContent` (moe-content/service.ts).
   */
  canPublishMoeContent: boolean("can_publish_moe_content").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  // Soft-delete set by the `user.deleted` Clerk webhook (Sprint 7).
  // Marks the account for erasure + revokes access immediately. The
  // row is NOT left as-is: `eraseUser` (lib/erase-user.ts) destroys
  // all personal data + content and anonymises this row to a PII-free
  // tombstone. `deletedAt` is the "marked" timestamp; `erasedAt`
  // below is the "data destroyed" timestamp.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  // Migration 0079: set when eraseUser() has finished permanently
  // destroying this account's personal data + content. NULL while
  // erasure is pending (a webhook that never completed); the daily
  // reconciliation cron keys on `deleted_at IS NOT NULL AND
  // erased_at IS NULL` to finish any such account.
  erasedAt: timestamp("erased_at", { withTimezone: true }),
  // Migration 0124 (launch blocker 3): sign-up consent to the Terms and
  // Privacy Policy, copied from Clerk's legal_accepted_at, and the edition
  // shown. NULL = not recorded. See lib/legal-consent.ts.
  legalAcceptedAt: timestamp("legal_accepted_at", { withTimezone: true }),
  legalVersion: text("legal_version"),
  // Migration 0145: where the sign-up came from (campaign tags, referring host, landing path), sent once by the
  // browser after sign-up. NULL = nothing sent. See routes/user-account/attribution.ts.
  signupAttribution: jsonb("signup_attribution").$type<SignupAttribution>(),
  // Migration 0151: the GTM cohort firsts, each set once (lib/user-firsts.ts). NULL = not yet / not known.
  firstEditAt: timestamp("first_edit_at", { withTimezone: true }),
  firstExportAt: timestamp("first_export_at", { withTimezone: true }),
  cameFrom: text("came_from").$type<"share" | "library" | "direct">(),
  emailVerified: boolean("email_verified"),
});

/**
 * App-level user roles. `member` is the default for every
 * signup; `admin` is granted manually via an admin route (or
 * directly in the DB for the first admin).
 */
export type UserRole = "member" | "admin";

/**
 * Workspace-level roles. `owner` can delete the workspace and
 * manage members; `editor` can modify canvas / documents / files;
 * `viewer` is read-only. Stored in `workspace_members.role`.
 */
export type WorkspaceRole = "owner" | "editor" | "viewer";

/**
 * Sprint 7: Clerk organizations are the top-level billing entity.
 * Workspaces live under orgs; `$5K/yr Org` plan is billed per row
 * in this table (individual plan users own a personal org keyed off
 * their user id with `is_personal=true`).
 *
 * Webhook events (organization.created / updated / deleted) populate
 * and mutate this table; see `routes/webhooks/clerk.ts`.
 */
export const orgs = pgTable("orgs", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  clerkOrgId: text("clerk_org_id").notNull().unique(),
  name: text("name").notNull(),
  // Free-text plan name (`individual`, `team`, `enterprise`) — not
  // an enum because Clerk dashboard plan names evolve independently.
  plan: text("plan").notNull().default("individual"),
  isPersonal: boolean("is_personal").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

/**
 * Credit ledger — migration 0051 (Phase 1). Durable, transactional
 * replacement for the Redis day-keyed token cap. `credit_accounts` is
 * one row per billing owner (a user on the individual plan; an org on
 * the $5K/yr pooled plan); `credit_ledger` is append-only. The runtime
 * writes a 'debit' on every completed skill run (atomic, inside the
 * run's withRLS tx); grants/top-ups/provisioning are privileged
 * (BYPASSRLS) writes. Burn table + plan config live in
 * apps/api/src/lib/credits/burn-table.ts. Privilege/RLS model: see the
 * migration header.
 */
export const creditAccounts = pgTable(
  "credit_accounts",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    ownerType: text("owner_type").notNull(), // 'user' | 'org'
    ownerId: uuid("owner_id").notNull(),
    plan: text("plan").notNull().default("trial"),
    balanceCredits: integer("balance_credits").notNull().default(0),
    // Bucket split (USD-native re-peg, migration 0086). The single
    // displayed balance decomposes as
    //   balance_credits = bundle_balance_credits + topup_balance_credits
    // (every write in ledger.ts/provisioning.ts maintains the sum).
    //   bundle — the monthly plan allowance; RESET each paid cycle;
    //            absorbs in-loop grace overdraft (may go negative).
    //   topup  — purchased packs; NEVER expire; never driven below 0.
    // Spend order is bundle first, then top-ups (debitAccountCredits).
    bundleBalanceCredits: integer("bundle_balance_credits").notNull().default(0),
    topupBalanceCredits: integer("topup_balance_credits").notNull().default(0),
    lifetimeGrantedCredits: integer("lifetime_granted_credits").notNull().default(0),
    lifetimeSpentCredits: integer("lifetime_spent_credits").notNull().default(0),
    monthlyGrant: integer("monthly_grant").notNull().default(0),
    cycleAnchor: timestamp("cycle_anchor", { withTimezone: true }),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    // M1-A (migration 0097) — set true (BYPASSRLS) on the first successful
    // top-up. The run gate reads it here (this row is already read every
    // run) to exempt a purchaser from the trial TIME-expiry hard-stop — a
    // purchaser is not a trial user. Denormalized off the ledger because
    // the runtime role never reads credit_ledger under RLS.
    hasPurchased: boolean("has_purchased").notNull().default(false),
    // Subscription fulfillment (migration 0071). The RazorPay subscription
    // funding this account, its lifecycle state (RazorPay's verbatim
    // subscription status), and the end of the current paid cycle. All
    // three are NULL for trial / top-up-only accounts; written only by the
    // subscription webhook via the admin (BYPASSRLS) handle.
    razorpaySubscriptionId: text("razorpay_subscription_id"),
    subscriptionStatus: text("subscription_status"),
    subscriptionCurrentPeriodEnd: timestamp("subscription_current_period_end", {
      withTimezone: true,
    }),
    /**
     * Floor-and-carry remainder (migration 0109, 2026-09-04) — replaces
     * the CEO-ruled 2026-07-16 "1 credit minimum per billable
     * settlement" policy, which was itself the overcharge: a $0.0008
     * canvas-summarize call (~0.01 credits with margin) billed a WHOLE
     * credit every time it settled alone, while the same call folded
     * into a batch of 30 billed 1 credit total — the same work, ~30x
     * apart, decided by which entry point happened to record it.
     *
     * Always expressed in CREDIT units (a fraction in [0, 1)), never
     * USD — every event already converts its own cost at its own
     * SNAPSHOTTED `creditValueUsd` before reaching this column, so a
     * later re-peg cannot retroactively corrupt an already-carried
     * remainder the way a USD-denominated column would (which peg would
     * a stored dollar amount re-convert at?). `settleClaimedEvents` in
     * lib/credits/metered-usage.ts is the ONLY writer: on every
     * settlement it locks this row FOR UPDATE, adds the settlement's
     * own credit fraction, floors the sum ONCE, debits that many whole
     * credits, and carries whatever's left back into this column.
     */
    pendingCreditFraction: numeric("pending_credit_fraction", { precision: 20, scale: 10 })
      .notNull()
      .default("0"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("credit_accounts_user_owner_uidx")
      .on(table.ownerId)
      .where(sql`owner_type = 'user'`),
    uniqueIndex("credit_accounts_org_owner_uidx")
      .on(table.ownerId)
      .where(sql`owner_type = 'org'`),
    uniqueIndex("credit_accounts_subscription_uidx")
      .on(table.razorpaySubscriptionId)
      .where(sql`razorpay_subscription_id IS NOT NULL`),
  ]
);

export type CreditAccountRow = typeof creditAccounts.$inferSelect;
export type CreditOwnerType = "user" | "org";
export type CreditPlan = "payg" | "trial" | "individual" | "pro" | "promax" | "org" | "free";

export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    accountId: uuid("account_id")
      .references(() => creditAccounts.id, { onDelete: "cascade" })
      .notNull(),
    kind: text("kind").notNull(), // grant|debit|refund|topup|reset|adjustment
    credits: integer("credits").notNull(),
    balanceAfter: integer("balance_after").notNull(),
    costUsd: numeric("cost_usd", { precision: 14, scale: 6 }),
    skillRunId: uuid("skill_run_id"),
    moeRunId: uuid("moe_run_id").references(() => moeRuns.id, { onDelete: "set null" }),
    // Migration 0053 — which user incurred this debit (for per-seat
    // attribution against an org pool). Null on personal-account debits.
    spentByUserId: uuid("spent_by_user_id"),
    action: text("action"),
    description: text("description").notNull().default(""),
    metadata: jsonb("metadata")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("credit_ledger_account_created_idx").on(table.accountId, table.createdAt),
    index("credit_ledger_kind_created_idx").on(table.kind, table.createdAt),
    uniqueIndex("credit_ledger_skill_run_debit_uidx")
      .on(table.skillRunId)
      .where(sql`kind = 'debit' AND skill_run_id IS NOT NULL`),
    // NOTE: there is deliberately NO unique index on (moe_run_id) for debits.
    // A conversation is ONE moe_runs row continued across turns, and each turn
    // settles its own usage into its own debit row — a per-run unique index
    // (dropped in migration 0090) would fail the 2nd turn's settlement. Per-turn
    // exactly-once is guaranteed instead by the metered-event settle-marking
    // (settled_ledger_id) + the `FOR UPDATE` claim in settleUsageForRun, which
    // is race-safe against a concurrent same-turn double-settle.
    index("credit_ledger_moe_run_idx")
      .on(table.moeRunId)
      .where(sql`moe_run_id IS NOT NULL`),
    index("credit_ledger_spent_by_user_idx")
      .on(table.accountId, table.spentByUserId, table.createdAt)
      .where(sql`spent_by_user_id IS NOT NULL`),
  ]
);

export type CreditLedgerRow = typeof creditLedger.$inferSelect;
export type CreditLedgerKind =
  | "grant"
  | "debit"
  | "refund"
  | "topup"
  | "reset"
  | "adjustment"
  | "admin_grant"
  | "lapse_downgrade"
  | "cycle_grant"
  | "bundle_carryover_lapse";

/**
 * Bundle credit grants — migration 0100 (Sprint M5 / $-3). One row per
 * subscription-cycle grant, backing the carry-over model (Pro/Pro Max
 * unused bundle credits roll for 2 months then lapse; Individual is
 * 0-month carry — see lib/credits/tier-registry.ts). credit_accounts.
 * bundle_balance_credits stays the fast cached total; this table is what
 * makes "which generation is about to lapse" answerable. See
 * lib/credits/bundle-grants.ts for the FIFO-consume + sweep logic and
 * migration 0100 for the full design rationale.
 */
export const bundleCreditGrants = pgTable(
  "bundle_credit_grants",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    accountId: uuid("account_id")
      .references(() => creditAccounts.id, { onDelete: "cascade" })
      .notNull(),
    tier: text("tier").notNull(),
    creditsGranted: integer("credits_granted").notNull(),
    creditsRemaining: integer("credits_remaining").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("bundle_credit_grants_account_expiry_idx")
      .on(table.accountId, table.expiresAt)
      .where(sql`credits_remaining > 0`),
  ]
);

export type BundleCreditGrantRow = typeof bundleCreditGrants.$inferSelect;

/**
 * Payments — migration 0052 (Phase 4). One row per attempted credit
 * purchase (RazorPay top-up). Created at checkout; flipped to 'paid' by
 * the signature-verified webhook, which grants `credits` (server-set
 * from the pack price table). razorpay_order_id is unique for
 * idempotency. See migration 0052 for the privilege/RLS model.
 */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    accountId: uuid("account_id")
      .references(() => creditAccounts.id, { onDelete: "cascade" })
      .notNull(),
    kind: text("kind").notNull(), // 'topup' | 'subscription'
    pack: text("pack"),
    credits: integer("credits").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    status: text("status").notNull().default("created"),
    razorpayOrderId: text("razorpay_order_id").unique(),
    razorpayPaymentId: text("razorpay_payment_id"),
    ledgerId: uuid("ledger_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("payments_user_created_idx").on(table.userId, table.createdAt),
    // Per-charge idempotency for subscription cycle grants (migration
    // 0071). Partial — top-up rows are NULL here until settled, and
    // multiple NULLs must be allowed.
    uniqueIndex("payments_razorpay_payment_id_uidx")
      .on(table.razorpayPaymentId)
      .where(sql`razorpay_payment_id IS NOT NULL`),
  ]
);

export type PaymentRow = typeof payments.$inferSelect;
export type PaymentStatus = "created" | "paid" | "failed";
export type PaymentKind = "topup" | "subscription" | "studio_unlock";

/**
 * Studio unlock requests — migration 0093 (Sprint 4 / item A). Studio is
 * locked behind a manual CEO approval + a $24 USD one-time RazorPay
 * charge (kind='studio_unlock' on `payments`). This row's `status` is
 * the single source of truth for entitlement: 'paid' means permanently
 * unlocked. See migration 0093 for the full state machine + RLS model.
 *
 * Erasure: RETAINED (financial + approval-decision record, like
 * `payments`) — see ERASURE_TABLE_COVERAGE in lib/erase-user.ts. No
 * onDelete override: eraseUser tombstones users in place rather than
 * deleting the row, so the plain FK stays valid.
 */
export const studioUnlockRequests = pgTable(
  "studio_unlock_requests",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    status: text("status").notNull().default("pending"), // pending|approved|denied|paid
    requestedAt: timestamp("requested_at", { withTimezone: true }).defaultNow().notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedByUserId: uuid("decided_by_user_id").references(() => users.id),
    adminNote: text("admin_note"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("studio_unlock_requests_status_idx").on(table.status, table.requestedAt)]
);

export type StudioUnlockRequestRow = typeof studioUnlockRequests.$inferSelect;
export type StudioUnlockRequestStatus = "pending" | "approved" | "denied" | "paid";

/**
 * User login events — migration 0094 (Sprint 4 / item C). One row per
 * Clerk session start, written by the `session.created` webhook case.
 * Deny-by-default (RLS enabled + forced, no policy) — same posture as
 * `access_requests`; only adminDb reads/writes it. Empty until the Clerk
 * dashboard is configured to send `session.created` events — the admin
 * Users-health view must treat an empty table as "awaiting data", not zero.
 */
export const userLoginEvents = pgTable(
  "user_login_events",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    clerkSessionId: text("clerk_session_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("user_login_events_user_occurred_idx").on(table.userId, table.occurredAt)]
);

export type UserLoginEventRow = typeof userLoginEvents.$inferSelect;

/**
 * First-step guides — migration 0139 (Comms). One row per person per guide closed with "Got it"
 * (packages/shared/src/guides.ts). Own rows only under RLS; no delete for the runtime roles.
 */
export const userGuides = pgTable(
  "user_guides",
  {
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    guide: text("guide").notNull(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.guide] })]
);

/**
 * Erased-trial-markers — migration 0103 (#24). Written by `eraseUser` on
 * every erasure (a SHA-256 hash of the original, pre-tombstone email + a
 * 14-day expiry), checked by `provisionAccount` before seeding a fresh
 * trial grant — prevents erase-and-resignup trial re-farming. Deliberately
 * NOT FK'd to `users`: it must outlive the specific erased row and match
 * against a DIFFERENT future signup. Deny-by-default (RLS enabled +
 * forced, no policy) — same posture as `user_login_events`; only adminDb
 * reads/writes it. Swept (not hard-retained) by the existing daily
 * erasure cron once `expiresAt` passes.
 */
export const erasedTrialMarkers = pgTable(
  "erased_trial_markers",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    emailHash: text("email_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("erased_trial_markers_hash_idx").on(table.emailHash),
    index("erased_trial_markers_expires_idx").on(table.expiresAt),
  ]
);

export type ErasedTrialMarkerRow = typeof erasedTrialMarkers.$inferSelect;

/**
 * Org seat caps — migration 0053 (Phase 5). An admin-set monthly credit
 * ceiling per (org, user), downward from the org pool. Read by the
 * enforcement pre-check; written only via adminDb (admin route).
 */
export const orgSeatCaps = pgTable(
  "org_seat_caps",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .references(() => orgs.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    monthlyCapCredits: integer("monthly_cap_credits").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("org_seat_caps_org_user_uidx").on(table.orgId, table.userId)]
);

export type OrgSeatCapRow = typeof orgSeatCaps.$inferSelect;

/**
 * Persisted mirror of Clerk organization membership (migration 0104,
 * enterprise-readiness Phase 0.4).
 *
 * Clerk is the source of truth for membership; before this table our
 * `organizationMembership.created/deleted` webhook handlers only logged.
 * Group credit provisioning + per-user rationing (Phase 2) need to
 * ENUMERATE an org's members — which the JWT (org_id claim only) can't
 * provide. This table is the queryable mirror, written exclusively by
 * those webhook handlers via `adminDb`.
 *
 * Deny-by-default RLS, same posture as `user_login_events` (0094) /
 * `access_requests` (0048): FORCE RLS with NO grant to the runtime
 * role. A later migration can add a per-user SELECT policy when a
 * tenant "list my orgs" path needs it.
 */
export const orgMemberships = pgTable(
  "org_memberships",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .references(() => orgs.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    // Clerk org role, normalised (the `org:` prefix stripped) — e.g.
    // 'admin' | 'member'. Free text (not an enum) because Clerk allows
    // custom org roles, mirroring how `orgs.plan` stays free text.
    role: text("role").notNull().default("member"),
    // Clerk's organization_membership id — informational + traceability.
    clerkMembershipId: text("clerk_membership_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // One membership per (org, user) — the natural upsert key the
    // organizationMembership.created handler conflicts on.
    uniqueIndex("org_memberships_org_user_uidx").on(table.orgId, table.userId),
    index("org_memberships_user_idx").on(table.userId),
  ]
);

export type OrgMembershipRow = typeof orgMemberships.$inferSelect;

export type WorkspaceStatus = "active" | "archived";

export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    ownerId: uuid("owner_id")
      .references(() => users.id)
      .notNull(),
    // Sprint 7: every workspace sits inside exactly one org. The FK
    // is non-null in DB and was backfilled by migration 0011 — every
    // pre-Sprint-7 workspace was attached to its owner's personal org.
    orgId: uuid("org_id")
      .references(() => orgs.id)
      .notNull(),
    /**
     * Sprint 3 (G-1), migration 0093 — 'active' | 'archived'. Archiving
     * is reversible (unlike DELETE, which is owner-only and destroys
     * canvas/doc/file contents): an archived workspace stays fully
     * intact and drops out of the default GET /workspaces list only.
     * The CHECK constraint is migration-owned (same division of labor
     * as `agents.status` in migration 0065) — this column declaration
     * is type-only.
     */
    status: varchar("status", { length: 20 }).notNull().default("active"),
    /**
     * Doc-sharing PR B (migration 0105) — which share link this
     * workspace was created from via "Make a copy" on a shared
     * document. Nullable, and deliberately NOT FK'd to
     * `document_shares`: attribution must survive the share row being
     * deleted (same reasoning as `erased_trial_markers` not being FK'd
     * to `users`). Written by the copy flow, a LATER slice — this
     * column lands unused here on purpose; attribution can't be
     * retrofitted onto workspaces created before the column existed.
     */
    createdFromShareId: uuid("created_from_share_id"),
    /**
     * Looks (S4, migration 0148): the look a new deck in this workspace is drawn in when the analyst picks none on the
     * card and Moe suggests none (a `slides:look/<id>` id; lib/file-jobs.ts startLook). Null: none, the deck type's
     * look or classic. Checked against the offered looks when set (PATCH /workspaces/:id); one removed later draws
     * classic.
     */
    defaultLook: text("default_look"),
    /**
     * Library pilot (migration 0150) — which published Library item this workspace was copied from via "Open in
     * Simplesurface" on /library/<slug>. Not FK'd, like `createdFromShareId`: attribution outlives the item.
     */
    createdFromPublicationItemId: uuid("created_from_publication_item_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    // Doc-sharing PR D (migration 0106) — one copy per (share, user).
    // The copy route (routes/public/shares.ts) is check-then-act; this
    // is the DB-level backstop against a genuine race (two tabs, a
    // retry) minting two workspaces for the same claim.
    uniqueIndex("workspaces_created_from_share_owner_unique")
      .on(table.createdFromShareId, table.ownerId)
      .where(sql`${table.createdFromShareId} IS NOT NULL`),
    // Library pilot (migration 0150) — one copy per (published item, reader), as above for shares.
    uniqueIndex("workspaces_created_from_publication_item_owner_unique")
      .on(table.createdFromPublicationItemId, table.ownerId)
      .where(sql`${table.createdFromPublicationItemId} IS NOT NULL`),
  ]
);

/**
 * Sprint 17.4.2 (migration 0029) — per-user folder buckets that
 * group workspaces in the sidebar. 1-level nesting only (Joshua
 * Option B): folders contain workspaces, no nested folders.
 *
 * `position` here orders folders amongst themselves at the top
 * level. `workspaceMembers.position` now means "position within
 * the parent context" (within a folder when folder_id is set,
 * within the loose top-level workspaces when folder_id is null).
 */
export const workspaceFolders = pgTable("workspace_folders", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  userId: uuid("user_id")
    .references(() => users.id)
    .notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  position: integer("position").notNull().default(0),
  // TIMESTAMPTZ in the DB (schema-drift guard finding, 2026-07-02) —
  // the mirror previously claimed naive timestamps.
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id)
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    role: varchar("role", { length: 50 }).default("editor").notNull(),
    joinedAt: timestamp("joined_at").defaultNow().notNull(),
    // Sprint 17.4.1 (migration 0028): per-user sort order for the
    // dnd-kit sidebar. The DB default is 0 for legacy/direct inserts;
    // route-level workspace creation explicitly appends new rows to
    // the current parent context's tail.
    // Per-user grain (not on `workspaces`) so user A's order doesn't
    // affect user B's order over the same shared workspaces.
    //
    // Sprint 17.4.2 (migration 0029): semantics extended — `position`
    // is now scoped to the parent context (within `folder_id` when
    // set, within the loose top-level when `folder_id` is null).
    position: integer("position").notNull().default(0),
    // Sprint 17.4.2 (migration 0029): nullable folder assignment.
    // NULL = loose at top level; uuid = nested inside that folder.
    // ON DELETE SET NULL — deleting a folder un-nests its workspaces
    // back to the loose top level rather than orphaning memberships.
    folderId: uuid("folder_id").references(() => workspaceFolders.id, { onDelete: "set null" }),
    // K3 (migration 0131): the owner's pay switch for this person. On, their Moe asks are paid from the workspace's
    // funding (K6 reads it); off, from their own balance.
    paysFromWorkspace: boolean("pays_from_workspace").notNull().default(true),
    // Migration 0138: the created_at of the last Team line this person has read here (null: never opened Team).
    teamReadAt: timestamp("team_read_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.userId] })]
);

/**
 * K3 (migration 0131): a place held for someone the owner added by email who has no account yet. Claimed by the
 * person whose Clerk verified primary email equals `email` (lower-cased), on their next workspace-list load. Owner-only
 * under RLS; the claim runs on adminDb. Open = not claimed, not cancelled, not expired.
 */
export const workspaceInvites = pgTable("workspace_invites", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  workspaceId: uuid("workspace_id")
    .references(() => workspaces.id, { onDelete: "cascade" })
    .notNull(),
  email: varchar("email", { length: 255 }).notNull(),
  /** 'editor' | 'viewer' (CHECK in the migration): never owner. */
  role: varchar("role", { length: 20 }).notNull(),
  paysFromWorkspace: boolean("pays_from_workspace").notNull().default(true),
  invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
});

/**
 * Migration 0144: a workspace's invite link. One live row per workspace (revoked_at null); turning the link off sets
 * revoked_at and turning it on writes a new row, so old links stop working. Matched by token_hash (SHA-256 of the
 * token); token_enc is the token encrypted with the API's master key (lib/byok-crypto.ts), so the owner can copy it
 * again. Owner-only under RLS; the join reads it on adminDb (lib/collab/invite-link.ts).
 */
export const workspaceInviteLinks = pgTable("workspace_invite_links", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  workspaceId: uuid("workspace_id")
    .references(() => workspaces.id, { onDelete: "cascade" })
    .notNull(),
  tokenHash: char("token_hash", { length: 64 }).notNull(),
  tokenEnc: jsonb("token_enc").notNull(),
  /** 'editor' | 'viewer' (CHECK in the migration): never owner. */
  role: varchar("role", { length: 20 }).notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

/**
 * Looks S7 (migration 0149): a workspace's own looks, each read from a template its people uploaded
 * (template-reader/template-to-look.ts). Id `ws-<id>` in the looks catalogue, for this workspace only
 * (simpleslides/bench/workspace-looks.ts). Members read them (RLS); the route lets owners and editors add and delete.
 */
export const workspaceLooks = pgTable(
  "workspace_looks",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    name: varchar("name", { length: 60 }).notNull(),
    /** The look record (packages/shared SlideLookSchema). */
    record: jsonb("record").notNull(),
    /** The template master's picture, re-encoded, as a data: URI; null when the template has none. */
    logo: text("logo"),
    sourceDocumentId: uuid("source_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("workspace_looks_workspace_idx").on(table.workspaceId, table.createdAt.desc())]
);

/**
 * K6 (migration 0133): the Team thread, one per workspace. Every member writes there, Can view too; Moe never reads
 * it. Members read and insert their own lines under RLS; no update or delete in V1.
 */
export const workspaceMessages = pgTable(
  "workspace_messages",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    authorId: uuid("author_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    text: text("text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("workspace_messages_ws_created_idx").on(table.workspaceId, table.createdAt)]
);

// Sprint 12.5h (migration 0017) — the `files` table was retired.
// Every uploaded artifact (PDF, image, standalone DOCX/PPTX/XLSX)
// is now a `documents` row, distinguished by the new `format`
// column. This collapses two parallel data models into one and
// removes every `kind === "doc"` vs `kind === "file"` branch in
// the frontend. See `documents` below for the unified schema, and
// `apps/api/drizzle/0017_unify_documents_and_files.sql` for the
// data backfill + table-drop migration.
//
// Why the import surface is preserved as a type-only re-export:
// nothing should still import `files` from this module after
// 12.5h, but if anything slips through, it should fail at type
// resolution time rather than runtime. Removing the export
// outright would surface as a broad set of build errors at deploy
// time; this stub localizes the failure mode and lets ts-prune /
// knip catch any remaining consumers.

export const workspaceTemplates = pgTable(
  "workspace_templates",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    sourceWorkspaceId: uuid("source_workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    category: varchar("category", { length: 100 }),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    publishedAt: timestamp("published_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("workspace_templates_active_sort_idx").on(table.isActive, table.sortOrder),
    index("workspace_templates_source_workspace_idx").on(table.sourceWorkspaceId),
  ]
);

export type WorkspaceTemplateRow = typeof workspaceTemplates.$inferSelect;

/**
 * K4 (migration 0132): one canvas per person in a workspace, keyed (workspace_id, user_id). A member reads and writes
 * their own row only (RLS). `sharedPlacements` is where the shared blocks you pulled sit on your canvas; only the
 * placement routes (routes/canvas/shared.ts) write it, and never bump `version`.
 */
export const canvasStates = pgTable(
  "canvas_states",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blocks: jsonb("blocks").notNull().default([]),
    connections: jsonb("connections").notNull().default([]),
    viewport: jsonb("viewport").default({ zoom: 1, panX: 0, panY: 0 }),
    /**
     * Issue #2 — block ids the analyst deliberately DELETED (migration 0101).
     *
     * `blocks` alone can't express this: the reload-reconcile replays a run's
     * durable spawn artifacts precisely to recover blocks that were never
     * autosaved, so "absent from blocks" is ambiguous between "deleted" and
     * "not saved yet". This records the intent explicitly, so a replay can skip
     * a block the analyst removed. Cleared when the block is restored (undo).
     *
     * Issue #10 — shape changed from a plain `string[]` snapshot to a
     * timestamped map (id -> ISO deletion time), so the PUT handler can merge
     * explicit add/remove deltas instead of ever replacing the column
     * wholesale, and so tombstones older than RECONCILE_WINDOW_MS can be
     * pruned. No migration: jsonb is schema-less, and stored-column reads run
     * through `normalizeStoredTombstones` (routes/canvas/index.ts), which
     * treats any pre-#10 array-shaped value (including this column's own
     * unchanged `'[]'::jsonb` DB default — deliberately NOT touched here, to
     * avoid a drizzle-kit schema-diff for a value normalize already handles)
     * as already stale and drops it — safe because by the time this ships,
     * every existing tombstone already long predates RECONCILE_WINDOW_MS.
     */
    deletedBlockIds: jsonb("deleted_block_ids")
      .notNull()
      .default([])
      .$type<Record<string, string>>(),
    version: integer("version").notNull().default(1),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    updatedBy: uuid("updated_by").references(() => users.id),
    sharedPlacements: jsonb("shared_placements").notNull().default([]).$type<CanvasPlacement[]>(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.userId] })]
);

/**
 * K4 (migration 0132): every block shared in a workspace. The author writes its content (`block`, the CanvasBlock
 * json) and `links` (drawn connections whose both ends were shared with it); unshare is soft. A note on a shared block
 * is a note-kind row whose `block.noteOn` names the block. RLS: members read; the author writes, a viewer only notes;
 * the owner may unshare anyone's.
 */
export const canvasSharedBlocks = pgTable(
  "canvas_shared_blocks",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    blockId: text("block_id").notNull(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    block: jsonb("block").notNull(),
    links: jsonb("links").notNull().default([]),
    version: integer("version").notNull().default(1),
    sharedAt: timestamp("shared_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    unsharedAt: timestamp("unshared_at", { withTimezone: true }),
    unsharedBy: uuid("unshared_by").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.blockId] }),
    index("canvas_shared_blocks_live_idx")
      .on(table.workspaceId, table.sharedAt.desc())
      .where(sql`unshared_at IS NULL`),
  ]
);

export const documentStates = pgTable("document_states", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  title: varchar("title", { length: 500 }).notNull().default("Untitled Document"),
  content: jsonb("content").notNull().default([]),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  updatedBy: uuid("updated_by").references(() => users.id),
});

/**
 * Unified documents model — Sprint 12.5h (migration 0017).
 *
 * Every user-facing artifact is a row here, regardless of source:
 *   * Blank docs created via "+ New Word" → format='docx',
 *     storage_path set on first OnlyOffice save;
 *   * Uploaded files (PDF, image, standalone DOCX/PPTX/XLSX) →
 *     format derived from MIME type, storage_path set at upload
 *     time;
 *   * Other (CSV, anything else permitted by the upload allowlist)
 *     → format='other', no inline viewer.
 *
 * Pre-12.5h there was a parallel `files` table with separate
 * rename / delete / restore / OnlyOffice-config code paths. That
 * duality is gone; see migration 0017 for the data backfill +
 * table-drop. The `kind === "doc"` vs `kind === "file"` branch in
 * the frontend retired with it.
 *
 * Field notes:
 *   - `format` is the load-bearing discriminator. The frontend
 *     uses it to pick OnlyOfficeEditor vs PdfViewer vs the
 *     preview-only state; the API uses it to skip OnlyOffice
 *     plumbing for non-editable formats. Constrained to the six
 *     allowed values via a CHECK constraint added in 0017.
 *   - `file_id` is the GCS object identifier. Nullable for a
 *     newly created blank doc that hasn't been saved yet (no GCS
 *     object exists yet). The OnlyOffice download / save endpoints
 *     key off this value, so it stays a UUID even though the FK to
 *     the (now-dropped) `files` table is gone.
 *   - `storage_path` is the canonical GCS path; nullable for the
 *     same brief pre-first-save window.
 *   - `position` is the sidebar ordering (ints, rebalanced on
 *     reorder). Uploaded files inserted by 0017 land at the tail
 *     of each workspace's order, ordered by their original
 *     `created_at`.
 *   - `version` is the optimistic-concurrency token for metadata
 *     PATCHes (rename, position change, file_id rebinding). NOT
 *     a wire-format version of the GCS object — that's tracked by
 *     OnlyOffice's own change-tracking inside the DOCX itself.
 */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    title: varchar("title", { length: 500 }).notNull().default("Untitled"),
    /**
     * One of: 'docx' | 'pptx' | 'xlsx' | 'pdf' | 'image' | 'other'.
     * Enforced by a CHECK constraint added in migration 0017.
     */
    format: varchar("format", { length: 20 }).notNull(),
    /** MIME type (e.g. 'application/pdf'). */
    mimeType: varchar("mime_type", { length: 255 }).notNull(),
    /** GCS object size in bytes; 0 for an unsaved blank doc. */
    sizeBytes: integer("size_bytes").notNull().default(0),
    /**
     * GCS storage path. Nullable for the brief window between a
     * "New Word" insert and the first OnlyOffice save when no GCS
     * object exists yet. After the first save it's always set.
     */
    storagePath: varchar("storage_path", { length: 1000 }),
    /**
     * GCS object identifier. Pre-12.5h this was a FK into the
     * `files` table; with that table dropped it's just an opaque
     * UUID. Kept (rather than collapsed into `id`) because the
     * OnlyOffice editor's download URL + save callback are keyed
     * by file_id; switching to docId would invalidate every live
     * editor session at deploy time.
     *
     * Nullable for a freshly created blank doc whose GCS upload
     * is still in flight.
     */
    fileId: uuid("file_id"),
    /** User who uploaded the artifact (or created the blank doc). */
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    position: integer("position").notNull().default(0),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    updatedBy: uuid("updated_by").references(() => users.id),
    /**
     * Sprint 12.5 (migration 0016) — soft-delete column. NULL
     * means "live"; a timestamp means the user moved it to
     * recovery. The 30-day hard-delete sweep that purges old
     * recovery rows is queued as Sprint 12.5.X.1 (Cloud Scheduler
     * at the API layer); today the recovery set grows unbounded,
     * which is acceptable for the staging window only.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /**
     * Sprint 12.6 (migration 0018, D1.2) — last save-callback
     * failure timestamp. The OnlyOffice save callback writes this
     * on statuses 3 (save error) + 7 (force-save corruption); the
     * editor's open path reads it and surfaces a discreet
     * "Last save attempt failed" warning if the timestamp is
     * within the last hour. Cleared on the next successful save
     * so a transient network blip doesn't permanently haunt the
     * panel.
     */
    lastSaveError: timestamp("last_save_error", { withTimezone: true }),
    /**
     * Migration 0136 (walk 5 Nov b): the version Moe's last change to this file left it at (replaceDocument sets it to
     * the new version, in the same update). An editor session keyed below it (`${fileId}_v${n}`, n < this) opened on
     * the copy from before that change: its saves are kept as versions and never become the file. Null: Moe never
     * changed it.
     */
    replacedVersion: integer("replaced_version"),
    /**
     * Migration 0147 (24 Nov): the deck this file was made from (a simpleslides deck's Open as PPTX). The editor shows
     * "Made from <deck>"; a second Open as PPTX offers this file first. Null: not made from a deck.
     */
    madeFromDocumentId: uuid("made_from_document_id").references((): AnyPgColumn => documents.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    // Sprint 12.5h: format-aware sidebar filter ("show me PDFs").
    index("documents_workspace_format_idx").on(table.workspaceId, table.format),
  ]
);

/**
 * Doc-sharing public share links (migration 0105, PR B).
 *
 * One row per share link. `tokenHash` is the SHA-256 of the share
 * token; the plaintext token is handed to the owner exactly once at
 * creation and never persisted — a DB leak must not yield live links.
 *
 * `workspaceId` is denormalised off `documentId` so the RLS policy
 * can scope ownership without a join (same pattern as
 * `workspace_sources_isolation`, migration 0024).
 *
 * `renditionPath` points at the GCS PDF built by
 * `lib/onlyoffice/rendition.ts` at publish time (PR A) — NULL for
 * XLSX shares (download-only, no rendition). Anonymous viewers read
 * that GCS object; they never reach OnlyOffice Document Server.
 *
 * `revokedAt` NULL means live. The public routes treat a revoked
 * share identically to a nonexistent one (404 either way).
 */
export const documentShares = pgTable(
  "document_shares",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    documentId: uuid("document_id")
      .references(() => documents.id, { onDelete: "cascade" })
      .notNull(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    /** Pins the rendition to `documents.version` at publish time. */
    publishedVersion: integer("published_version").notNull(),
    renditionPath: varchar("rendition_path", { length: 1000 }),
    renditionBytes: integer("rendition_bytes").notNull().default(0),
    /**
     * Governs ONLY the original, editable-format file (the
     * `/download` public route). The PDF rendition is always
     * retrievable by anyone holding the link — viewing means serving
     * bytes, and `/rendition` never checks this column. Named
     * `allowOriginalDownload` (not `allowDownload`) so it can't be
     * misread as "prevents saving the PDF too".
     */
    allowOriginalDownload: boolean("allow_original_download").notNull().default(true),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /**
     * Reader-polish brief (migration 0107) — 30-day expiry with
     * reactivation. `lastViewedAt` is the clock: expiry runs off last
     * VIEW, not creation, so an actively-used link never dies mid-use.
     * `expiredAt` is separate from `revokedAt` on purpose — expired is
     * automatic and reversible (clearing it makes the recipient's
     * EXISTING url work again, since the token hash never changes);
     * revoked is deliberate and permanent. Both nullable, no default,
     * no backfill — see the migration header for why that's safe.
     */
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
    expiredAt: timestamp("expired_at", { withTimezone: true }),
    viewCount: integer("view_count").notNull().default(0),
    downloadCount: integer("download_count").notNull().default(0),
    onwardShareCount: integer("onward_share_count").notNull().default(0),
    copyClickCount: integer("copy_click_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("document_shares_document_idx").on(table.documentId),
    index("document_shares_workspace_idx").on(table.workspaceId),
  ]
);

export type DocumentShareRow = typeof documentShares.$inferSelect;

/**
 * simple.docs — native collaborative rich-text documents (migration
 * 0110). One row per `documents` row with format='simpledoc'.
 *
 * `yjsState` is the canonical CRDT state (a Yjs update); the browser
 * editor syncs against it over the embedded Hocuspocus server and the
 * agent edit API mutates it server-side. `contentJson` / `contentText`
 * / `wordCount` are a denormalised snapshot rewritten on every persist
 * (Hocuspocus Database extension `store`, or the agent edit route) so
 * search / previews / share renders never have to decode Yjs.
 * `version` is a monotonic counter for the agent API's optimistic
 * concurrency (`baseVersion`).
 *
 * RLS (migration 0110): workspace membership, joined through
 * `documents` (this table has no `workspace_id` of its own).
 */
const bytea = customType<{ data: Uint8Array; driver: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const simpleDocs = pgTable("simple_docs", {
  documentId: uuid("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  yjsState: bytea("yjs_state").notNull(),
  contentJson: jsonb("content_json").notNull().default({}),
  contentText: text("content_text").notNull().default(""),
  wordCount: integer("word_count").notNull().default(0),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  /** Smart update (0115): section sid -> own-content hash right after Moe last wrote it. */
  moeSectionHashes: jsonb("moe_section_hashes")
    .$type<Record<string, string>>()
    .notNull()
    .default({}),
});

export type SimpleDocRow = typeof simpleDocs.$inferSelect;

/**
 * Smart update (migration 0115) — restorable snapshots of a simple.doc.
 * One is saved before every Moe section update and before every restore;
 * the newest 50 per document are kept (pruned on insert). RLS: workspace
 * membership through `documents`, like `simple_docs`.
 */
export const simpleDocVersions = pgTable(
  "simple_doc_versions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    documentId: uuid("document_id")
      .references(() => documents.id, { onDelete: "cascade" })
      .notNull(),
    yjsState: bytea("yjs_state").notNull(),
    contentJson: jsonb("content_json").notNull().default({}),
    wordCount: integer("word_count").notNull().default(0),
    reason: text("reason").notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    moeUpdateId: text("moe_update_id"),
    /** `simple_docs.moe_section_hashes` at snapshot time; a restore puts it back. */
    moeSectionHashes: jsonb("moe_section_hashes")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    /** K7 (0134): a check-in's number (a check-in, a release or an expiry wrote it); exempt from the prune. */
    checkinN: integer("checkin_n"),
  },
  (table) => [
    index("simple_doc_versions_document_created_idx").on(table.documentId, table.createdAt.desc()),
  ]
);

export type SimpleDocVersionRow = typeof simpleDocVersions.$inferSelect;

/**
 * K7 (migration 0134): check-out. One row per simpledoc or Office file someone holds; a row whose expires_at has
 * passed is free. Members read; the server alone writes (lib/collab/leases.ts, on adminDb after its role check).
 */
export const itemLeases = pgTable(
  "item_leases",
  {
    itemId: uuid("item_id")
      .primaryKey()
      .references(() => documents.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    itemType: text("item_type").$type<"simpledoc" | "file">().notNull(),
    holderId: uuid("holder_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    acquiredAt: timestamp("acquired_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("item_leases_workspace_idx").on(table.workspaceId)]
);

export type ItemLeaseRow = typeof itemLeases.$inferSelect;

/** Why a file_versions row was written (migrations 0134 and 0141). */
export type FileVersionReason =
  | "save"
  | "checkin"
  | "released"
  | "expired"
  | "edit"
  | "restore"
  | "moe"
  | "undo";

/**
 * K7 (migration 0134): an Office file's versions, and a simpleslides deck's (0141). Every save keeps its own stored copy
 * (never overwritten); a check-in, a release or an expiry points a row at the copy that was current. Numbered per
 * document.
 */
export const fileVersions = pgTable(
  "file_versions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    documentId: uuid("document_id")
      .references(() => documents.id, { onDelete: "cascade" })
      .notNull(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    n: integer("n").notNull(),
    storagePath: text("storage_path").notNull(),
    sizeBytes: integer("size_bytes").notNull().default(0),
    /**
     * Why the version was written. Migration 0141 (simpleslides editing): "edit" (a code-only change to a deck's slides),
     * "restore" (an earlier version brought back), "moe" and "undo" (Moe's change to a deck and its undo, next).
     */
    reason: text("reason").$type<FileVersionReason>().notNull(),
    /** The analyst's words on a check-in, or code's line for a change (migration 0141; at most 200 characters). */
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("file_versions_document_n_key").on(table.documentId, table.n)]
);

/**
 * simplesheets (migration 0142, phase 1): which xlsx documents are simplesheets, the models Moe built, with their Sources
 * and Ties sheets, that Moe's sheet tools may change. The document stays format "xlsx" (it opens in the in-app editor and
 * keeps its versions and check-out as any Office file). Written on the privileged handle only.
 */
export const simplesheets = pgTable(
  "simplesheets",
  {
    documentId: uuid("document_id")
      .primaryKey()
      .references(() => documents.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("simplesheets_workspace_idx").on(table.workspaceId)]
);

/**
 * Moe sources — one row per source surfaced by the `web_search`
 * tool in a given Moe run. Populated live during the run by the
 * web_search tool executor (Sprint 5); consumed by the workspace
 * sources panel to render the session's provenance trail.
 *
 * Session scope: `session_id` is the orchestrator's `runId` (a UUID).
 * Source IDs are session-scoped (`s1`, `s2`, …) and assigned by the
 * in-memory `SourceRegistry` before the row is written. A unique
 * index on (session_id, source_id) makes the write idempotent if a
 * retry surfaces the same source twice.
 */
export const moeSources = pgTable(
  "moe_sources",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    sessionId: uuid("session_id").notNull(),
    /** Session-scoped stable id, format `s\d+`. */
    sourceId: text("source_id").notNull(),
    url: text("url").notNull(),
    title: text("title").notNull(),
    // Migration 0010 created this as `timestamptz`; the annotation must
    // carry { withTimezone: true } to match (matches workspace_sources.
    // published_at). Phase 4 is the first writer of this column.
    publishedAt: timestamp("published_at", { withTimezone: true }),
    excerpt: text("excerpt").notNull().default(""),
    // Phase 1b (trust substrate) — the fuller fetched body (deep_read → the
    // extracted page up to ~12KB; search → the Exa result content), so the
    // grounded/inferred labeling (Phase 1c) can judge a cited claim against
    // real content rather than the 400-char `excerpt`. Nullable: pre-1b rows
    // (and any persist that only had an excerpt) carry null, and the judge
    // treats a null/empty body conservatively (→ inferred, never a false pass).
    bodyText: text("body_text"),
    // Phase 2 (deep-read honesty, flag MOE_DEEP_READ_STATUS) — the deep_read
    // read outcome ("ok" | "degraded" | "failed") classified by
    // lib/deep-read-status.ts. Only deep_read rows carry a value; search-result
    // rows and all pre-Phase-2 rows stay null. Lets the grounded/inferred
    // labeling deterministically downgrade a claim cited to a thin/walled read,
    // and survives reload. A null value is "unknown / not a deep_read" and never
    // penalizes grounding on its own.
    readStatus: text("read_status"),
    /**
     * Redesign PR-9 (migration 0088) — source quality tier. 'standard' (the
     * default) or 'soft_deny' when the source's domain is a market-research
     * aggregator (see source_domain_tiers). Stamped at mint by web_search; a
     * soft-denied source is usable for reasoning but never lands in a citation
     * once MOE_SOFT_DENY is on.
     */
    qualityTier: text("quality_tier").notNull().default("standard"),
    /**
     * F2 (migration 0143): the title as a source line shows it and who publishes on the host, captured once when the
     * row is written (packages/shared/src/source-label.ts, from the batch saved with it). Null on rows from before;
     * `title` stays as the provider gave it.
     */
    cleanTitle: text("clean_title"),
    publisher: text("publisher"),
    // TIMESTAMPTZ in the DB (schema-drift guard finding, 2026-07-02).
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("moe_sources_session_source_unique").on(table.sessionId, table.sourceId),
    index("moe_sources_workspace_session_idx").on(table.workspaceId, table.sessionId),
  ]
);

/**
 * Moe source figures (migration 0120, wave 1 batch 1) — the figure ledger of one source of a thread: every figure read
 * from the page Moe kept (`moe_sources.body_text`), with its sentence, period, table cell and place on the page. A
 * derivative of the body plus the extractor's version, rebuilt from the body when a row is missing or older. One row per
 * (session_id, source_id); `chars` is the length of the text the offsets refer to, so a fuller read replaces a shorter.
 */
export const moeSourceFigures = pgTable(
  "moe_source_figures",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    sessionId: uuid("session_id").notNull(),
    sourceId: text("source_id").notNull(),
    extractor: integer("extractor").notNull(),
    /** full | cut | search | excerpt (CHECK in the migration). */
    state: text("state").notNull(),
    chars: integer("chars").notNull().default(0),
    head: jsonb("head")
      .notNull()
      .default(sql`'{}'::jsonb`),
    figures: jsonb("figures")
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("moe_source_figures_session_source_unique").on(table.sessionId, table.sourceId),
    index("moe_source_figures_workspace_session_idx").on(table.workspaceId, table.sessionId),
  ]
);

/**
 * Source quality tier. 'standard' = citable; 'soft_deny' = a market-research
 * aggregator (redesign PR-9) — usable to reason / triangulate, never a
 * citation; 'low_quality' = obvious junk (F2, social UGC / content farms) —
 * dropped from search results entirely, so never reasoned from or cited.
 */
export type SourceQualityTier = "standard" | "soft_deny" | "low_quality";

/**
 * Global, admin-editable domain → tier registry (migration 0088). Suffix-
 * matched: a registrable domain covers its subdomains. Seeded with the known
 * MR firms; the classifier (lib/source-quality.ts) loads it per run.
 */
export const sourceDomainTiers = pgTable("source_domain_tiers", {
  domain: text("domain").primaryKey(),
  tier: text("tier").notNull().default("soft_deny"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type SourceDomainTierRow = typeof sourceDomainTiers.$inferSelect;

/**
 * Moe citations — one row per (source → artifact) edge inside a
 * given Moe run. Written by:
 *   - `cite` tool executor (artifact_type='chat', artifact_id = tool_use_id)
 *   - the frontend after it applies a canvas / document / sheet /
 *     slide mutation tool locally, via POST /workspaces/:wsid/citations
 *
 * The compound unique index keeps writes idempotent — a replayed
 * mutation produces zero new rows. The (artifact_type, artifact_id)
 * index supports the "show me all citations for block X" filter the
 * sources panel uses when the user clicks a block's badge.
 */
export const moeCitations = pgTable(
  "moe_citations",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    sessionId: uuid("session_id").notNull(),
    /** Matches `moe_sources.source_id` under the same session. */
    sourceId: text("source_id").notNull(),
    /** One of: "block" | "document" | "sheet" | "slide" | "chat". */
    artifactType: text("artifact_type").notNull(),
    /** Block id / document id / sheet id / slide id / `cite` tool_use_id. */
    artifactId: text("artifact_id").notNull(),
    // TIMESTAMPTZ in the DB (schema-drift guard finding, 2026-07-02).
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("moe_citations_edge_unique").on(
      table.workspaceId,
      table.sessionId,
      table.sourceId,
      table.artifactType,
      table.artifactId
    ),
    index("moe_citations_workspace_session_idx").on(table.workspaceId, table.sessionId),
    index("moe_citations_artifact_idx").on(table.artifactType, table.artifactId),
  ]
);

/** Artifact kinds Moe can cite. Matches `moeCitations.artifactType`. */
export type CitationArtifactType = "block" | "document" | "sheet" | "slide" | "chat";

/**
 * Moe runs — one row per Moe conversation (Sprint 8).
 *
 * The primary key doubles as the orchestrator's `runId`/`sessionId`
 * value that already flows through SSE's `run:started` and was
 * referenced (unforeign) by `moe_sources.session_id` and
 * `moe_citations.session_id` since Sprint 5. Those references
 * intentionally stay FK-less so sources + citations survive a
 * hard-delete of the conversation row.
 *
 * Lifecycle:
 *   - `running` on insert; `completed` on clean finish;
 *     `errored` on uncaught exception; `aborted` on explicit cancel.
 *   - `ended_at` set on transition out of `running`.
 *   - `last_message_at` updated on every message append; sessions
 *     panel sorts on it so the most-recently-active conversation
 *     bubbles up.
 *   - Soft-delete via `deleted_at` (not a hard DELETE) — keeps
 *     messages recoverable and preserves any artifact-badge
 *     references.
 */
export const moeRuns = pgTable(
  "moe_runs",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    title: text("title").notNull().default(""),
    /**
     * The agent this conversation runs as (migration 0058). NULL = the
     * default Moe persona; a uuid references a user-authored `agents` row.
     * FK-less (like `moe_sources.session_id`) so a deleted agent doesn't
     * cascade into conversation history — the orchestrator null-resolves a
     * missing/disabled agent and falls back to Moe. Fixed for the life of
     * the conversation (switching agents starts a new run).
     */
    agentId: uuid("agent_id"),
    /**
     * The model this conversation runs on (migration 0074). NULL = the
     * platform default (the orchestrator's hardcoded Anthropic default).
     * A non-null value is a canonical MODEL_REGISTRY id (e.g.
     * "claude-sonnet-4-6") resolved to a provider + providerModelId at run
     * time (see providers/provider-for-model.ts). Like `agentId`, it is
     * fixed for the life of the conversation — switching models starts a
     * new run. This per-chat lock sidesteps the cross-provider history
     * incompatibility (Anthropic tool_use/tool_result vs OpenAI tool_calls).
     *
     * No longer read (A4, 28 Oct 2026): Moe's research model is the Bench's on every turn (moe-next/models.ts
     * modelFor), never pinned to the chat. New chats store null; older rows keep what they had.
     */
    modelId: text("model_id"),
    /**
     * The tier this conversation runs on (migration 0121; moe-next/models.ts TIERS): "casual" | "serious". Set when the
     * chat starts, read on every turn, copied onto the file jobs made from it.
     */
    tier: text("tier").notNull().default("casual"),
    /** One of: "running" | "completed" | "errored" | "aborted". */
    status: text("status").notNull().default("running"),
    /**
     * The turn that owns the row (migration 0127): the round id of the turn that last flipped it to running. The cancel
     * route, the cancel poll and every finalize act only while it is their own, so a stopped turn never closes or
     * aborts the turn sent after it. NULL on rows from before 0127.
     */
    roundId: uuid("round_id"),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).defaultNow().notNull(),
    totalInputTokens: integer("total_input_tokens").notNull().default(0),
    totalOutputTokens: integer("total_output_tokens").notNull().default(0),
    totalCacheCreationTokens: integer("total_cache_creation_tokens").notNull().default(0),
    totalCreditsBilled: integer("total_credits_billed").notNull().default(0),
    fallbackUsed: boolean("fallback_used").notNull().default(false),
    stopReason: text("stop_reason"),
    errorMessage: text("error_message"),
    /**
     * Cold-resume seam cursor (Inc 8.7-web-2 / PR3) — the monotonic SSE
     * frame id (sse-writer eventSeq, the 8.6a Last-Event-ID seam) of the
     * final frame of the LAST COMPLETED agentic round. Snapshotted after
     * each assistant `appendMessage`. On reload of a still-running run,
     * cold-resume opens /resume with `Last-Event-ID = this`, so the
     * existing id<=cursor dedup skips already-hydrated completed rounds
     * and only the in-flight round streams fresh. NULL = no completed
     * round yet (resume from start). Migration 0069.
     */
    lastPersistedFrameId: integer("last_persisted_frame_id"),
    templateSourceRunId: uuid("template_source_run_id"),
    templateImportedAt: timestamp("template_imported_at", { withTimezone: true }),
    templateLabelClearedAt: timestamp("template_label_cleared_at", { withTimezone: true }),
    /**
     * Fork lineage (migration 0108). NON-NULL = this run is a "side thread"
     * forked from `forked_from_run_id` at that parent's message
     * `forked_at_sequence` — a copy of the transcript + provenance up to that
     * point (see lib/fork-run.ts). Both "branch a chat" and "switch assistants
     * mid-conversation" produce one of these; the latter also promotes it
     * (clears this pointer and re-points the former parent at the new run).
     *
     * FK-less like `agentId` / `templateSourceRunId` — deleting or erasing a
     * parent run must NOT cascade away a forked child conversation. The
     * sessions panel treats an unresolvable parent as a root.
     */
    forkedFromRunId: uuid("forked_from_run_id"),
    /** The parent `moe_messages.sequence_num` the fork was taken at. */
    forkedAtSequence: integer("forked_at_sequence"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("moe_runs_workspace_last_message_idx").on(table.workspaceId, table.lastMessageAt),
    index("moe_runs_user_last_message_idx").on(table.userId, table.lastMessageAt),
    index("moe_runs_template_source_idx")
      .on(table.templateSourceRunId)
      .where(sql`template_source_run_id IS NOT NULL`),
    index("moe_runs_forked_from_run_idx")
      .on(table.forkedFromRunId)
      .where(sql`forked_from_run_id IS NOT NULL`),
  ]
);

/** Moe run status values. Matches the CHECK constraint on `moe_runs.status`. */
export type MoeRunStatus = "running" | "completed" | "errored" | "aborted";

export type MoeRunRow = typeof moeRuns.$inferSelect;

/**
 * Scoping plan (redesign PR-3, migration 0087). One live plan per
 * conversation: the findable-first proposal (preliminary cited findings +
 * gap map + quoted stage outlines) the analyst approves before the heavy
 * research runs. A re-scope abandons the old plan and inserts a fresh one,
 * so uniqueness is partial (see `moe_run_plans_run_live_uidx`).
 */
export const moeRunPlans = pgTable(
  "moe_run_plans",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    runId: uuid("run_id")
      .notNull()
      .references(() => moeRuns.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** proposed | executing | paused | completed | abandoned */
    status: text("status").notNull().default("proposed"),
    /** ScopingProposal snapshot: findings[] (cited), gaps[], stage outlines. */
    proposal: jsonb("proposal").notNull(),
    currentStageIndex: integer("current_stage_index").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("moe_run_plans_run_idx").on(table.runId)]
);

/** Plan lifecycle status. Mirrors the `status` column of `moe_run_plans`. */
export type MoeRunPlanStatus = "proposed" | "executing" | "paused" | "completed" | "abandoned";

/**
 * A single quoted stage under a scoping plan (migration 0087). Ordered by
 * `stageIndex`; carries the server-computed credit quote + the loop budgets
 * (rounds + search fan-out) the stage executes under, and a checkpoint
 * `resultSummary` once it ends.
 */
export const moeRunPlanStages = pgTable(
  "moe_run_plan_stages",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    planId: uuid("plan_id")
      .notNull()
      .references(() => moeRunPlans.id, { onDelete: "cascade" }),
    stageIndex: integer("stage_index").notNull(),
    title: text("title").notNull(),
    objective: text("objective").notNull().default(""),
    /** pending | running | completed | skipped | stopped */
    status: text("status").notNull().default("pending"),
    quoteCredits: integer("quote_credits").notNull(),
    spentCredits: integer("spent_credits").notNull().default(0),
    maxRounds: integer("max_rounds").notNull(),
    searchBudget: integer("search_budget").notNull(),
    /** Checkpoint payload once the stage ends: found[], sourceIds[], artifactIds[]. */
    resultSummary: jsonb("result_summary"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("moe_run_plan_stages_plan_stage_uidx").on(table.planId, table.stageIndex),
    index("moe_run_plan_stages_plan_idx").on(table.planId),
  ]
);

/** Stage lifecycle status. Mirrors the `status` column of `moe_run_plan_stages`. */
export type MoeRunPlanStageStatus = "pending" | "running" | "completed" | "skipped" | "stopped";

/**
 * Billing settings: admin-editable policy for translating raw provider USD
 * spend into customer-facing credits. The values are snapshotted onto every
 * metered event so future margin or credit-value changes never rewrite history.
 */
export const billingSettings = pgTable("billing_settings", {
  key: text("key").primaryKey().default("default"),
  marginPct: numeric("margin_pct", { precision: 7, scale: 4 }).notNull().default("20.0000"),
  creditValueUsd: numeric("credit_value_usd", { precision: 14, scale: 6 })
    .notNull()
    .default("0.055556"),
  // Migration 0123 (launch blocker 4): default 'enforce' (was 'warn').
  enforcementMode: text("enforcement_mode").notNull().default("enforce"),
  freeDomains: text("free_domains")
    .array()
    .notNull()
    .default(sql`ARRAY['simplesurface.ai']`),
  providerPriceOverrides: jsonb("provider_price_overrides")
    .notNull()
    .default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type BillingSettingsRow = typeof billingSettings.$inferSelect;

/**
 * Canonical provider-cost ledger. One row per cost-bearing operation:
 * model calls, tool calls, image generation, external research services, and
 * future imported costs. Raw provider USD is immutable; customer credit burn is
 * a derived snapshot that is settled into credit_ledger once the user-visible
 * run succeeds.
 */
export const meteredUsageEvents = pgTable(
  "metered_usage_events",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    idempotencyKey: text("idempotency_key").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    orgId: uuid("org_id").references(() => orgs.id, { onDelete: "set null" }),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    accountId: uuid("account_id").references(() => creditAccounts.id, { onDelete: "set null" }),
    moeRunId: uuid("moe_run_id").references(() => moeRuns.id, { onDelete: "set null" }),
    legacySkillRunId: uuid("legacy_skill_run_id"),
    provider: text("provider").notNull(),
    model: text("model"),
    tool: text("tool"),
    operation: text("operation").notNull(),
    units: jsonb("units")
      .notNull()
      .default(sql`'{}'::jsonb`),
    providerCostUsd: numeric("provider_cost_usd", { precision: 14, scale: 6 })
      .notNull()
      .default("0"),
    customerCostUsd: numeric("customer_cost_usd", { precision: 14, scale: 6 })
      .notNull()
      .default("0"),
    creditsCharged: integer("credits_charged").notNull().default(0),
    marginPct: numeric("margin_pct", { precision: 7, scale: 4 }).notNull(),
    creditValueUsd: numeric("credit_value_usd", { precision: 14, scale: 6 }).notNull(),
    status: text("status").notNull().default("pending"),
    billable: boolean("billable").notNull().default(true),
    freeReason: text("free_reason"),
    settledLedgerId: uuid("settled_ledger_id").references(() => creditLedger.id, {
      onDelete: "set null",
    }),
    metadata: jsonb("metadata")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("metered_usage_events_idempotency_uidx").on(table.idempotencyKey),
    index("metered_usage_events_created_idx").on(table.createdAt),
    index("metered_usage_events_user_created_idx").on(table.userId, table.createdAt),
    index("metered_usage_events_org_created_idx").on(table.orgId, table.createdAt),
    index("metered_usage_events_workspace_created_idx").on(table.workspaceId, table.createdAt),
    index("metered_usage_events_moe_run_idx").on(table.moeRunId),
    index("metered_usage_events_provider_created_idx").on(
      table.provider,
      table.operation,
      table.createdAt
    ),
    index("metered_usage_events_unsettled_idx")
      .on(table.billable, table.settledLedgerId)
      .where(sql`billable = true AND settled_ledger_id IS NULL`),
  ]
);

export type MeteredUsageEventRow = typeof meteredUsageEvents.$inferSelect;

/**
 * Moe messages — one row per message inside a run (Sprint 8).
 *
 * `segments` holds the interleaved text + cite shapes the frontend
 * renders (see `MessageSegment` in `apps/web/components/workspace/
 * moe-prompt.tsx`). For user messages it's a single text segment.
 * For assistant messages it's the full interleave captured over
 * the course of one LLM turn. `tool_calls` is populated only on
 * assistant messages — user messages leave it as `[]`.
 *
 * Sort order is `sequence_num ASC`. `(run_id, sequence_num)` is
 * unique so the orchestrator's `MAX(seq)+1` append pattern is
 * concurrency-safe (a second concurrent writer would duplicate
 * the number and the UNIQUE constraint rejects).
 *
 * Cascade on hard-delete: messages are worthless outside their
 * run, so FK is ON DELETE CASCADE. Soft-delete (`moe_runs.
 * deleted_at`) does NOT cascade — rows remain in DB for restore.
 */
export const moeMessages = pgTable(
  "moe_messages",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    runId: uuid("run_id")
      .references(() => moeRuns.id, { onDelete: "cascade" })
      .notNull(),
    /** One of: "user" | "assistant". */
    role: text("role").notNull(),
    segments: jsonb("segments").notNull().default([]),
    toolCalls: jsonb("tool_calls").notNull().default([]),
    sequenceNum: integer("sequence_num").notNull(),
    /**
     * Issue #3 (migration 0102) — the round's identity, minted once at round
     * start and tagged onto every SSE frame that round emits (the `send`
     * choke point in orchestrator.ts). Lets a cold-resume compare "is the
     * frame stream I just reattached to the SAME round as my hydrated tail"
     * by explicit id instead of the positional heuristic ("last message is
     * an assistant") that used to merge two different rounds into one
     * bubble. Nullable: pre-migration rows and any frame buffered before a
     * rolling deploy simply have no identity signal, which the client
     * already has to treat as "fall back to today's behavior" for the
     * mixed-version window regardless.
     */
    roundId: uuid("round_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /**
     * Migration 0122 — when a rewind took this message out of the chat (lib/rewind-run.ts). A hidden message is not
     * shown, not read into Moe's next turn and not copied into a branch; the admin and bench views still read it. Never
     * deleted, and its sequence number is never reused.
     */
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    /** The rewind that hid it, so "Undo rewind" brings back exactly that rewind's messages. */
    hiddenByRewind: uuid("hidden_by_rewind"),
  },
  (table) => [
    uniqueIndex("moe_messages_sequence_unique").on(table.runId, table.sequenceNum),
    index("moe_messages_run_sequence_idx").on(table.runId, table.sequenceNum),
    index("moe_messages_run_visible_idx")
      .on(table.runId, table.sequenceNum)
      .where(sql`hidden_at IS NULL`),
  ]
);

export type MoeMessageRole = "user" | "assistant";

/**
 * Moe-run spawn artifacts — durable record of `spawn_canvas_block`
 * canvas writes (Phase 8 / Inc 8.7-web-2, server-side canvas
 * persistence for full reload-resume).
 *
 * Canvas artifact materialization is CLIENT-DRIVEN: the
 * `spawn_canvas_block` tool emits a `canvas:block-spawned` SSE event
 * with a server-minted block id and the client applies it (addBlock →
 * debounced autosave into `canvas_states`). That works while a client
 * is listening. But a spawn that fires AFTER a full page reload —
 * while the run keeps generating under grace keep-alive (8.7b-1) with
 * no client attached — is lost forever: no client materialized it,
 * nothing autosaved it. Skill results don't have this gap
 * (`skill_runs.output_json` + the `skill:completed` narration entry are
 * already durable, keyed by `moe_run_id`); this table closes the ONE
 * genuinely-unpersisted artifact channel.
 *
 * On reload the client DRAINS this table (+ completed `skill_runs`) via
 * a read-only endpoint and re-materializes through the existing block
 * builders, deduped by `block_id`. The server NEVER writes
 * `canvas_states` (the client's versioned spatial doc — a server append
 * would 409-race the autosave version counter, the exact reason
 * `spawn_canvas_block` avoided a DB write originally). The client's own
 * next autosave folds recovered blocks back into `canvas_states`.
 *
 * `block_id` is the server-minted UUID from `spawn_canvas_block`, kept
 * as `text` (canvas block ids are opaque client strings, not UUIDs).
 * UNIQUE (workspace_id, block_id) makes a server-side SSE re-emit of the same
 * spawn an idempotent no-op insert. Cascades on workspace, run, AND
 * creating-user hard-delete — the last matching `skill_runs` so a DPDP
 * data-purge of a user wipes their artifacts instead of hitting a FK
 * RESTRICT (an artifact is meaningless without its canvas/run/author).
 */
export const moeRunSpawnArtifacts = pgTable(
  "moe_run_spawn_artifacts",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    moeRunId: uuid("moe_run_id")
      .references(() => moeRuns.id, { onDelete: "cascade" })
      .notNull(),
    /** Server-minted canvas block id (the dedup key on re-materialize). */
    blockId: text("block_id").notNull(),
    /** One of: "text" | "table" | "note" (the spawn_canvas_block primitives). */
    blockType: text("block_type").notNull(),
    title: text("title"),
    /** The validated per-type content payload (TextBlockData / TableBlockData / NoteBlockData shape). */
    content: jsonb("content").notNull(),
    /** { x, y, width, height } — the spawn-time default geometry. */
    geometry: jsonb("geometry").notNull(),
    /**
     * `moeMessages.sequenceNum` of the assistant message whose tool_use
     * spawned this block — powers the canvas → chat "Ask Moe" nav.
     * Nullable (legacy / eval paths that didn't predict a seq num).
     */
    sourceMessageSequenceNum: integer("source_message_sequence_num"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("moe_run_spawn_artifacts_ws_block_unique").on(table.workspaceId, table.blockId),
    index("moe_run_spawn_artifacts_run_idx").on(table.moeRunId),
  ]
);

export type MoeRunSpawnArtifactRow = typeof moeRunSpawnArtifacts.$inferSelect;

/**
 * Connector consent grants — Phase 5 / Inc 5.4.
 *
 * One row per (conversation, connector, user) the analyst has approved for
 * MODEL-INITIATED connector calls. The first time a custom agent wants to
 * call a given connector in a conversation, the orchestrator pauses for an
 * explicit consent card (the connector leg of the egress mandate —
 * `runConnectorChatTool` otherwise POSTs conversation-derived data to a
 * third-party host with the user's secret, silently); approval INSERTs a
 * row here and every later call to that connector in the same conversation
 * flows without re-prompting (anti-fatigue, per the skill plan-gate). User-
 * INITIATED direct runs use `/api/connectors/:id/test`, never this path.
 *
 * Cascades on run hard-delete (a grant is meaningless without its
 * conversation). `connector_id` is intentionally FK-less: the `connectors`
 * table lives in @simplesurface/knowledge and soft-deletes, so a hard FK
 * would couple the packages for no benefit — a deleted/disabled connector
 * is simply never offered, so a stale grant is never consulted. RLS is by
 * the granting user (`user_id = app_current_user_id()`): consent is
 * personal — each user manages their own grants within a conversation.
 */
export const moeConnectorConsents = pgTable(
  "moe_connector_consents",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    runId: uuid("run_id")
      .references(() => moeRuns.id, { onDelete: "cascade" })
      .notNull(),
    connectorId: uuid("connector_id").notNull(),
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("moe_connector_consents_unique").on(table.runId, table.connectorId, table.userId),
    index("moe_connector_consents_run_user_idx").on(table.runId, table.userId),
  ]
);

export type MoeConnectorConsentRow = typeof moeConnectorConsents.$inferSelect;

/**
 * PDF box-select extractions — Sprint 15.
 *
 * One row per (page, bbox) extraction the user confirms via the
 * preview panel. The `source_id` column is a synthesized
 * workspace-scoped stable id (format `p\d+`) that plugs into the
 * existing `moe_citations` table — the citations FK shape is
 * `(session_id, source_id)` where session_id is just a UUID, so we
 * write `(pdf_extraction.id, pdf_extraction.source_id)` and the
 * existing <BlockSourcesBadge> renders without code change.
 *
 * Lifecycle:
 *   - Inserted by POST /workspaces/:wsid/documents/:docId/extract-region
 *     after the Document AI call succeeds.
 *   - Cascades on document hard-delete (extraction is meaningless
 *     without source bytes).
 *   - `cost_usd` is populated from Document AI billing telemetry
 *     (one billed page per row at Standard tier ≈ $0.03). Sprint 16
 *     (billing) will roll this up to credit metering.
 *
 * Provenance vs. moe_sources: this table is for non-Moe-session
 * provenance (a region a user box-selected from a PDF). Moe runs
 * still write to moe_sources. Citations table is shared.
 */
export const pdfExtractions = pgTable(
  "pdf_extractions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    documentId: uuid("document_id")
      .references(() => documents.id, { onDelete: "cascade" })
      .notNull(),
    pageNumber: integer("page_number").notNull(),
    /** `{ x0, y0, x1, y1 }` normalized 0–1 floats, top-left origin. */
    bbox: jsonb("bbox").notNull(),
    /** One of: 'table' | 'image'. CHECK constraint enforced in 0023. */
    kind: varchar("kind", { length: 20 }).notNull(),
    /** Synthesized stable id, format `p\d+`, unique per workspace. */
    sourceId: text("source_id").notNull(),
    /** GCS object path for kind='image'. NULL for kind='table'. */
    gcsPath: varchar("gcs_path", { length: 1000 }),
    /**
     * USD cost incurred at extraction time. NUMERIC(10,6) gives
     * millicent precision so a $0.03 page bill round-trips cleanly.
     * Stored as string by drizzle-orm/pg-core's `numeric`; callers
     * use parseFloat or Decimal.js as needed. (Was mis-declared as
     * `text` — schema-drift guard finding, 2026-07-02; the runtime
     * value is a string either way.)
     */
    costUsd: numeric("cost_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    extractedBy: uuid("extracted_by").references(() => users.id, { onDelete: "set null" }),
    extractedAt: timestamp("extracted_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("pdf_extractions_workspace_idx").on(table.workspaceId),
    index("pdf_extractions_document_idx").on(table.documentId),
    uniqueIndex("pdf_extractions_source_id_unique").on(table.workspaceId, table.sourceId),
  ]
);

/** PDF extraction kinds. Matches the CHECK constraint on `pdf_extractions.kind`. */
export type PdfExtractionKind = "table" | "image";

/**
 * Sprint 37A — first-class canvas image primitive.
 *
 * One row per user-upload (drag-drop or palette-picked) image
 * displayed on the canvas. The PDF-extract image flow (Sprint 15)
 * keeps writing to `pdf_extractions` — migrating the legacy render
 * path to this table is a documented follow-up. New blocks created
 * via 37A's drop / palette flow always land here and render via
 * the `/api/images/{imageId}` proxy.
 *
 * Rationale for a new table (vs. extending `documents`): `documents`
 * is the side-panel artifact tree (PDFs, DOCX/XLSX/PPTX, OnlyOffice
 * lifecycle, soft-delete + recovery). Canvas-resident images have
 * none of that machinery; they live inside a canvas block and are
 * deleted by removing the block. Folding them into `documents`
 * would force every doc-tree query to filter them out and would
 * leak canvas-image rows into the documents API surface.
 *
 * RLS: enabled in migration 0032. Same workspace-membership policy
 * as moe_sources / pdf_extractions.
 */
export const images = pgTable(
  "images",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    /** GCS object path; canonical form `images/{workspaceId}/{uuid}.{ext}`. */
    gcsPath: varchar("gcs_path", { length: 1000 }).notNull(),
    /** MIME type validated at upload time (PNG/JPEG/WebP for user-upload). */
    mimeType: varchar("mime_type", { length: 255 }).notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    widthPx: integer("width_px").notNull(),
    heightPx: integer("height_px").notNull(),
    uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("images_workspace_idx").on(table.workspaceId)]
);

export type ImageRow = typeof images.$inferSelect;

export const canvasTemplates = pgTable(
  "canvas_templates",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    /**
     * Sprint 12.6 (migration 0018, D1.3) — tenant scope. NULL
     * means "global template, visible to every org" (the legacy
     * default; existing rows are NULL after the migration).
     * Non-null = scoped to that org. The RLS policy added in 0018
     * filters SELECTs accordingly: `org_id IS NULL OR org_id =
     * current_org`.
     *
     * New inserts from API routes set this from
     * `request.authUser!.activeOrgId` so they're always tenant-
     * scoped. The "publish a global template" admin path doesn't
     * exist yet — when it does, it needs to set NULL explicitly.
     */
    orgId: uuid("org_id").references(() => orgs.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    category: varchar("category", { length: 100 }),
    blocks: jsonb("blocks").notNull().default([]),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    // Partial index — most templates are tenant-scoped post-12.6;
    // legacy NULL rows don't need an entry.
    index("canvas_templates_org_id_idx").on(table.orgId),
  ]
);

/**
 * Sprint 19 (Admin role) PR 1 — append-only audit log for every
 * platform-admin action. Written by `lib/admin/audit.ts` via the
 * BYPASSRLS `adminDb` handle; read via the `/admin/audit-log`
 * routes (PR 2). The runtime role has no INSERT/UPDATE/DELETE
 * policy on this table — see migration 0039 for the full
 * write-boundary rationale.
 *
 * `actor_role` reserves the column for the V4 Org Admin tier so
 * we don't have to migrate it later — Sprint 19 always writes
 * 'platform'.
 */
export const adminAuditLog = pgTable(
  "admin_audit_log",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id),
    actorRole: text("actor_role").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    requestId: text("request_id"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("admin_audit_log_actor_created_idx").on(table.actorUserId, table.createdAt),
    index("admin_audit_log_target_idx").on(table.targetType, table.targetId, table.createdAt),
    index("admin_audit_log_action_created_idx").on(table.action, table.createdAt),
  ]
);

export type AdminAuditActorRole = "platform" | "org_admin" | "workspace_owner";
export type AdminAuditLogRow = typeof adminAuditLog.$inferSelect;

/**
 * Sprint 19 (Admin role) PR 3 — read-only impersonation sessions.
 *
 * One row per "admin acts as another user" event. The
 * `requirePlatformAdmin` preHandler that opens an impersonation
 * session writes a row here AND an audit row in admin_audit_log
 * (action `admin.impersonate.start`). Auth plugin looks the row up
 * by `token` on every authenticated request that carries an
 * `x-impersonate-token` header.
 *
 * Sessions auto-expire 15 min after start (`expires_at`); admins
 * can stop earlier by hitting POST /admin/impersonate/stop. The
 * write-block in the auth plugin rejects every non-GET/HEAD/OPTIONS
 * request that runs in impersonated state — read-only is the only
 * shape this PR ships.
 *
 * Token is stored raw (not hashed) because:
 *   - The table is admin-only readable; an attacker who can
 *     query admin_impersonation_sessions has already bypassed
 *     more important gates.
 *   - Lookup happens per authenticated request; hashing per
 *     lookup would be wasted CPU.
 *   - 32 bytes of entropy + 15-minute TTL = brute force is
 *     infeasible.
 */
export const adminImpersonationSessions = pgTable(
  "admin_impersonation_sessions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    impersonatorUserId: uuid("impersonator_user_id")
      .notNull()
      .references(() => users.id),
    targetUserId: uuid("target_user_id")
      .notNull()
      .references(() => users.id),
    token: text("token").notNull().unique(),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    startAuditId: uuid("start_audit_id").references(() => adminAuditLog.id),
    ip: text("ip"),
    userAgent: text("user_agent"),
  },
  (table) => [
    index("admin_impersonation_sessions_impersonator_idx").on(
      table.impersonatorUserId,
      table.startedAt
    ),
    index("admin_impersonation_sessions_target_idx").on(table.targetUserId, table.startedAt),
  ]
);

export type AdminImpersonationSessionRow = typeof adminImpersonationSessions.$inferSelect;

/**
 * Admin-editable copy for the public marketing landing. Slug →
 * body override; the landing-page.tsx Copy component falls back
 * to a hardcoded default when no row exists. Reads are public
 * (RLS `USING (true)`); writes go through adminDb + the
 * `requirePlatformAdmin` preHandler. See migration 0041 for the
 * full read/write boundary rationale.
 */
export const landingCopy = pgTable("landing_copy", {
  slug: text("slug").primaryKey(),
  body: text("body").notNull(),
  updatedByUserId: uuid("updated_by_user_id")
    .notNull()
    .references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type LandingCopyRow = typeof landingCopy.$inferSelect;

/**
 * marketing_content — unified, admin-editable content engine behind the
 * public marketing site: blog posts, docs, legal pages (Terms/Privacy),
 * and standalone pages (pricing). See migration 0045 for the full
 * read/write boundary rationale.
 *
 * Read/write boundary mirrors landing_copy with one change: content has
 * a draft/published lifecycle, so the public SELECT policy is gated on
 * `status='published' AND deleted_at IS NULL`. The runtime role cannot
 * read drafts; admin reads/writes go through adminDb (BYPASSRLS).
 *
 * `bodyJson` is the canonical Tiptap document (re-editing fidelity);
 * `bodyHtml` is the server-sanitized render the public pages + RSS emit.
 */
export const marketingContent = pgTable(
  "marketing_content",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    kind: text("kind").$type<"post" | "doc" | "legal" | "page">().notNull(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    excerpt: text("excerpt"),
    bodyJson: jsonb("body_json").notNull().default({}),
    bodyHtml: text("body_html").notNull().default(""),
    coverImageUrl: text("cover_image_url"),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: text("status").$type<"draft" | "published">().notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    docGroup: text("doc_group"),
    sortOrder: integer("sort_order").notNull().default(0),
    seoTitle: text("seo_title"),
    seoDescription: text("seo_description"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    updatedByUserId: uuid("updated_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    // Slug unique per kind among live rows only — a slug frees up after
    // soft-delete.
    uniqueIndex("marketing_content_kind_slug_live_idx")
      .on(table.kind, table.slug)
      .where(sql`deleted_at IS NULL`),
    index("marketing_content_kind_status_published_idx").on(
      table.kind,
      table.status,
      table.publishedAt
    ),
  ]
);

export type MarketingContentRow = typeof marketingContent.$inferSelect;
export type NewMarketingContentRow = typeof marketingContent.$inferInsert;

/**
 * marketing_images — bytes for cover / inline images on the PUBLIC
 * marketing site (rendered for anonymous visitors). Unlike `images`
 * (workspace-scoped, RLS by membership), these have a public-read
 * policy and are served via the public `GET /content-images/:id` proxy.
 */
export const marketingImages = pgTable("marketing_images", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  gcsPath: varchar("gcs_path", { length: 1000 }).notNull(),
  mimeType: varchar("mime_type", { length: 255 }).notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  widthPx: integer("width_px").notNull(),
  heightPx: integer("height_px").notNull(),
  uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type MarketingImageRow = typeof marketingImages.$inferSelect;

/**
 * access_requests — soft beta-gate email capture for the public
 * marketing site. During limited beta the apex routes visitors to
 * `/request-access` (instead of direct Clerk sign-up); this table
 * holds the captured leads.
 *
 * Read/write boundary (deny-by-default):
 *   RLS is enabled + FORCED with NO policy at all. Under the runtime
 *   role (`blitz_api_app`, no BYPASSRLS) every SELECT/INSERT/UPDATE/
 *   DELETE is therefore blocked — there's no public read of the lead
 *   list, and the public capture endpoint writes via `fastify.adminDb`
 *   (BYPASSRLS), matching how every other unauthenticated write in
 *   this codebase reaches a deny-by-default table. There is no user
 *   context on the capture request, so withRLS is not applicable.
 *   Reading the leads back out is an admin-only concern (adminDb).
 *
 * No PII beyond a name + email the visitor volunteered; `source`
 * tags where the lead came from (e.g. "landing").
 *
 * Approval state (migration 0050): a lead starts `pending`. The admin
 * "Access requests" surface's Approve action sends the person a Clerk
 * invitation and flips the row to `approved`, recording who approved it
 * (`approvedByUserId` → users.id) and when (`approvedAt`). The gate stays
 * SOFT — approval emails an invite link, it does NOT restrict Clerk
 * sign-up.
 */
export const accessRequests = pgTable(
  "access_requests",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text("name"),
    email: text("email").notNull(),
    source: text("source"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    status: text("status").notNull().default("pending"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedByUserId: uuid("approved_by_user_id"),
  },
  (table) => [
    // Case-insensitive unique index — backs the capture endpoint's
    // soft-dedupe (onConflictDoNothing on lower(email)).
    uniqueIndex("access_requests_email_lower_unique").on(sql`lower(${table.email})`),
  ]
);

export type AccessRequestRow = typeof accessRequests.$inferSelect;
export type NewAccessRequestRow = typeof accessRequests.$inferInsert;

/* ─────────────────────────────────────────────────────────────
 * Moe control plane (admin) — the platform-level cockpit for the
 * conversational Moe engine.
 *
 * Context: the conversational chat runs on the code-skills engine. This
 * control plane lets a platform admin manage that engine (default message,
 * default model, model registry) from an admin surface without a code
 * deploy.
 *
 * These two tables are the first slice of that control plane. They are
 * ADMIN/platform config (written only via adminDb behind
 * requirePlatformAdmin), so they live here in apps/api alongside the
 * other platform tables (payments, credit_ledger, org_seat_caps),
 * NOT in the per-user knowledge layer.
 * ───────────────────────────────────────────────────────────── */

/**
 * Singleton platform-wide Moe configuration. Exactly one row, keyed by
 * the fixed id `"singleton"` (the ensure-seed + admin PUT both upsert
 * that id).
 *   - defaultMessage: unused since release #73 (the chat's opening line is
 *     written by code; the admin greeting is gone). Drop in the next migration.
 *
 * Model governance (2026-08-13 CEO ruling) — this table used to also carry
 * `default_model_id`, a SECOND "default model" control alongside
 * `moe_models.is_default` that nothing at runtime ever read (a two-defaults
 * split brain: the config-page control saved but never took effect). That
 * field is deliberately absent from this Drizzle definition now — the DB
 * column may still physically exist (dropping it is a separate, optional
 * migration), but no code path reads or writes it. `moe_models.is_default`
 * (see below) is the one real default-model control.
 */
export const moeAdminConfig = pgTable("moe_admin_config", {
  id: varchar("id", { length: 32 }).primaryKey().default("singleton"),
  defaultMessage: text("default_message"),
  updatedByUserId: uuid("updated_by_user_id").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Admin-editable break-even cost inputs — migration 0095 (Sprint 4 /
 * item D). Singleton row; the three costs `metered_usage_events` /
 * `skill_runs.cost_usd` DON'T capture (cloud infra, fixed overhead, a
 * per-user variable estimate). Defaults to 0/0/0 so an unseeded row
 * changes today's Profitability numbers not at all. Deny-by-default
 * RLS (no runtime-role read) — admin Profitability page only.
 */
export const adminCostInputs = pgTable("admin_cost_inputs", {
  id: varchar("id", { length: 32 }).primaryKey().default("singleton"),
  monthlyCloudCostUsd: numeric("monthly_cloud_cost_usd", { precision: 14, scale: 2 })
    .notNull()
    .default("0"),
  monthlyFixedCostUsd: numeric("monthly_fixed_cost_usd", { precision: 14, scale: 2 })
    .notNull()
    .default("0"),
  variableCostPerUserUsd: numeric("variable_cost_per_user_usd", { precision: 14, scale: 2 })
    .notNull()
    .default("0"),
  updatedByUserId: uuid("updated_by_user_id").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type AdminCostInputsRow = typeof adminCostInputs.$inferSelect;

/**
 * Admin-managed DELTAS over the hardcoded MODEL_REGISTRY
 * (apps/api/src/lib/model-registry.ts), keyed by `modelId`. Seeded
 * idempotently (ensure-moe-control-plane). Lets an admin enable/disable
 * a model, set the global default, and reorder WITHOUT a code deploy.
 *
 * Deliberately stores ONLY the admin-authoritative fields — NOT the
 * catalog (provider / pricing / capabilities). MODEL_REGISTRY stays the
 * single source of truth for the catalog (the provider client + accurate
 * pricing are code anyway); the admin API joins the two at read time.
 * This avoids a second, drift-prone copy of pricing.
 */
export const moeModels = pgTable(
  "moe_models",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    // Canonical model id — the join key into MODEL_REGISTRY (e.g. "claude-sonnet-4-6").
    modelId: text("model_id").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** No longer read or set (A4, 28 Oct 2026): the Bench is the only owner of Moe's models. Kept as a column only. */
    isDefault: boolean("is_default").notNull().default(false),
    /**
     * Whether this model is offered to END USERS (migration 0075).
     * `enabled` gates whether the model runs at all; `userVisible`
     * additionally gates whether a non-admin can pick it. GET /api/models
     * filters on `enabled && userVisible` (and a present chat client); the
     * admin Models page edits this flag. Default false so a newly-seeded
     * model is never silently exposed to users.
     *
     * Model governance (2026-08-13 CEO ruling) — Moe itself no longer has a
     * user-facing model picker (its models are the Bench's, A4). `userVisible` is now exactly "assignable to a Studio Agent" —
     * the one place a user still picks a model. Don't reintroduce a chat
     * model-selector reading this flag; that's the control the ruling
     * removed.
     */
    userVisible: boolean("user_visible").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    notes: text("notes"),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("moe_models_model_id_uidx").on(table.modelId),
    // At most one model may be the global default. Partial unique index
    // over the single `true` value — Postgres allows many rows with
    // is_default=false but only one true.
    uniqueIndex("moe_models_single_default_uidx")
      .on(table.isDefault)
      .where(sql`${table.isDefault} = true`),
  ]
);

export type MoeModelRow = typeof moeModels.$inferSelect;
export type NewMoeModelRow = typeof moeModels.$inferInsert;

/**
 * Engine-runs staging test bench (migration 0112,
 * STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §2.3, §3 Round 1). One row per
 * engine run (one Cloud Run Job execution). Admin-only, same posture as
 * `adminCostInputs` above: RLS enabled + FORCED, no policy at all
 * (deny-by-default) — only `adminDb` (BYPASSRLS) ever touches this
 * table, from the engine-runs job and the forthcoming admin routes
 * (Round 2). Never a product surface (§2.3, §6 risk 10).
 *
 * The partial unique index below allows only one queued-or-running row
 * at a time — the "(true)" trick mirrors `moeModels`'s single-default
 * index above, generalised to a constant expression since there's no
 * single boolean column to key on here (status is text).
 */
export const engineRuns = pgTable(
  "engine_runs",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    planId: text("plan_id").notNull(),
    /** One of: "queued" | "running" | "done" | "stopped" | "cancelled" | "failed" | "interrupted". */
    status: text("status").notNull().default("queued"),
    stopReason: text("stop_reason"),
    error: text("error"),
    capUsd: numeric("cap_usd", { precision: 10, scale: 4 }).notNull(),
    estimate: jsonb("estimate"),
    spentUsd: numeric("spent_usd", { precision: 10, scale: 4 }).notNull().default("0"),
    startedByUserId: uuid("started_by_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    stopRequestedAt: timestamp("stop_requested_at", { withTimezone: true }),
    /** The Cloud Run Job execution name (`jobs/<name>/executions/<id>`) that ran/is running this row. */
    execution: text("execution"),
    /** The engine's own git commit, recorded at Go so a run's output can be tied to the code that produced it. */
    engineCommit: text("engine_commit"),
    results: jsonb("results"),
    scorecard: jsonb("scorecard"),
    artifactsUri: text("artifacts_uri"),
    /** The saved report this run writes (migration 0113): a free-form run of an outline. A report
     *  has one run per start or Resume; null for a single-plan run. */
    reportId: uuid("report_id").references(() => reports.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("engine_runs_one_active_uidx")
      .on(sql`(true)`)
      .where(sql`${table.status} IN ('queued', 'running')`),
    index("engine_runs_created_at_idx").on(table.createdAt),
    index("engine_runs_report_id_idx")
      .on(table.reportId)
      .where(sql`${table.reportId} IS NOT NULL`),
  ]
);

export type EngineRunRow = typeof engineRuns.$inferSelect;
export type NewEngineRunRow = typeof engineRuns.$inferInsert;
export type EngineRunStatus =
  | "queued"
  | "running"
  | "done"
  | "stopped"
  | "cancelled"
  | "failed"
  | "interrupted";

/**
 * The sink's ordered log (migration 0112) — one row per engine event AND per paid call, keyed
 * by (run_id, seq) so the admin page's poll (`GET /admin/engine-runs/:id?after=<seq>`) can
 * resume from any point with no gaps or dupes. Same admin-only RLS posture as `engineRuns`.
 */
export const engineRunEvents = pgTable(
  "engine_run_events",
  {
    runId: uuid("run_id")
      .references(() => engineRuns.id, { onDelete: "cascade" })
      .notNull(),
    seq: integer("seq").notNull(),
    /** Milliseconds since the sink started (not necessarily the engine's own "Go" clock — see db-sink.ts). */
    ms: integer("ms").notNull(),
    /** "event" | "call" — which of RunSink's two methods produced this row. */
    kind: text("kind").notNull(),
    detail: jsonb("detail").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.seq] })]
);

export type EngineRunEventRow = typeof engineRunEvents.$inferSelect;
export type NewEngineRunEventRow = typeof engineRunEvents.$inferInsert;

/**
 * One step of one Moe turn (migration 0119) — the Moe bench's turn record. Written off the answer
 * path by `moe-next/trace.ts` when MOE_TRACE=1, kept 90 days (`lib/moe-trace-reap.ts`). Admin-only
 * RLS posture as `engineRuns` (deny-by-default, adminDb only). `kind` is checked against
 * `TRACE_STEP_KINDS` (packages/shared/src/moe/bench.ts). UNIQUE (run_id, round_id, seq) makes a
 * retried flush idempotent.
 */
export const moeRunSteps = pgTable(
  "moe_run_steps",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    runId: uuid("run_id")
      .references(() => moeRuns.id, { onDelete: "cascade" })
      .notNull(),
    /** The turn's identity — same value as `moe_messages.round_id`. */
    roundId: uuid("round_id").notNull(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    seq: integer("seq").notNull(),
    parentSeq: integer("parent_seq"),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    ms: integer("ms").notNull().default(0),
    model: text("model"),
    host: text("host"),
    tokens: jsonb("tokens"),
    usd: numeric("usd", { precision: 10, scale: 6 }).notNull().default("0"),
    input: jsonb("input"),
    output: jsonb("output"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("moe_run_steps_run_round_seq_uidx").on(table.runId, table.roundId, table.seq),
    index("moe_run_steps_created_at_idx").on(table.createdAt),
  ]
);

export type MoeRunStepRow = typeof moeRunSteps.$inferSelect;
export type NewMoeRunStepRow = typeof moeRunSteps.$inferInsert;

/**
 * One graded turn of a bench set (migration 0119). No FKs to runs or workspaces — results outlive
 * the bench workspaces that produced them; `created_by` is SET NULL on user delete. A re-grade
 * upserts on (run_id, round_id, case_id, turn_index). Admin-only RLS posture as `moeRunSteps`.
 */
export const moeBenchResults = pgTable(
  "moe_bench_results",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    batchId: uuid("batch_id").notNull(),
    setId: text("set_id").notNull(),
    setVersion: integer("set_version").notNull(),
    caseId: text("case_id").notNull(),
    turnIndex: integer("turn_index").notNull(),
    runId: uuid("run_id").notNull(),
    roundId: uuid("round_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    passed: boolean("passed").notNull(),
    checks: jsonb("checks").notNull().default([]),
    usd: numeric("usd", { precision: 10, scale: 6 }).notNull().default("0"),
    ms: integer("ms").notNull().default(0),
    /** The tier the graded turn ran on (migration 0121), read from its run when graded. */
    tier: text("tier").notNull().default("casual"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("moe_bench_results_turn_uidx").on(
      table.runId,
      table.roundId,
      table.caseId,
      table.turnIndex
    ),
    index("moe_bench_results_set_created_idx").on(table.setId, table.createdAt.desc()),
    index("moe_bench_results_batch_idx").on(table.batchId),
  ]
);

export type MoeBenchResultRow = typeof moeBenchResults.$inferSelect;
export type NewMoeBenchResultRow = typeof moeBenchResults.$inferInsert;

/**
 * The Moe content store (migration 0126): published versions, each admin's drafts, and draft evals. Admin-only, the
 * same posture as 0119: RLS enabled and forced with no policy (blitz_api_app has the default-privilege grants, and sees
 * no row); only adminDb reads or writes.
 * Version 0 is the repo defaults. The version primary key is the publish compare-and-swap.
 */
export const moeContentVersions = pgTable("moe_content_versions", {
  version: integer("version").primaryKey(),
  prevVersion: integer("prev_version"),
  /** FULL snapshot { key: { v, base } }: `base` is the hash of the repo default at publish. */
  overrides: jsonb("overrides").notNull(),
  /** [{ key, before, after }]: hashes, null = the default. */
  changes: jsonb("changes").notNull().default([]),
  rolledBackFrom: integer("rolled_back_from"),
  note: text("note").notNull().default(""),
  evalId: uuid("eval_id"),
  evalSummary: jsonb("eval_summary"),
  bytes: integer("bytes").notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type MoeContentVersionRow = typeof moeContentVersions.$inferSelect;

export const moeContentDrafts = pgTable(
  "moe_content_drafts",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    /** NULL = reset to the repo default. */
    value: jsonb("value"),
    baseVersion: integer("base_version").notNull(),
    baseHash: text("base_hash"),
    /** { valueHash, results: ContentTestResult[] } */
    tests: jsonb("tests").notNull().default({}),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.key] })]
);

export type MoeContentDraftRow = typeof moeContentDrafts.$inferSelect;

export const moeContentEvals = pgTable("moe_content_evals", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  draftHash: text("draft_hash").notNull(),
  liveVersion: integer("live_version").notNull(),
  mode: text("mode").notNull(),
  capUsd: numeric("cap_usd", { precision: 8, scale: 4 }).notNull(),
  spentUsd: numeric("spent_usd", { precision: 8, scale: 4 }).notNull().default("0"),
  status: text("status").notNull(),
  plan: jsonb("plan").notNull(),
  results: jsonb("results").notNull().default([]),
  summary: jsonb("summary"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type MoeContentEvalRow = typeof moeContentEvals.$inferSelect;

/**
 * A whole report being written from an outline (migration 0113, free-form slice 2): one row per
 * report, its sections in `reportSections`, its runs in `engineRuns.reportId`. Same admin-only RLS
 * posture as `engineRuns` (deny-by-default, adminDb only).
 */
export const reports = pgTable(
  "reports",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    /** The outline file's id (free-form/reports/<id>.report.json). */
    outlineId: text("outline_id").notNull(),
    title: text("title").notNull(),
    /** One of: "running" | "done" | "incomplete". */
    status: text("status").notNull().default("running"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    /** A report started from a draft (migration 0114): the draft's outline, frozen at Go. The job
     *  loads it from here; null for a report of an outline file (`outlineId` names the file). */
    outline: jsonb("outline"),
    /** The draft this report was started from (migration 0114), or null. */
    draftId: uuid("draft_id").references(() => reportDrafts.id, { onDelete: "set null" }),
  },
  (table) => [index("reports_created_at_idx").on(table.createdAt)]
);

export type ReportRow = typeof reports.$inferSelect;
export type ReportStatus = "running" | "done" | "incomplete";

/** One section of a report, saved the moment it finishes (migration 0113). */
export const reportSections = pgTable(
  "report_sections",
  {
    reportId: uuid("report_id")
      .references(() => reports.id, { onDelete: "cascade" })
      .notNull(),
    sectionId: text("section_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    title: text("title").notNull(),
    /** One of: "waiting" | "looking" | "done" | "failed" | "stopped". */
    state: text("state").notNull().default("waiting"),
    /** The section as written and graded (engine-runs/report-run.ts SavedSection). */
    result: jsonb("result"),
    /** What this section has cost across every run that tried it. */
    usd: numeric("usd", { precision: 10, scale: 4 }).notNull().default("0"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    error: text("error"),
  },
  (table) => [primaryKey({ columns: [table.reportId, table.sectionId] })]
);

export type ReportSectionRow = typeof reportSections.$inferSelect;
export type ReportSectionState = "waiting" | "looking" | "done" | "failed" | "stopped";

/**
 * A plan made from a brief, still being shaped (migration 0114, free-form slice 3): the request as
 * sent, every version of the plan (free-form/plan/types.ts PlanVersion, oldest first; the last is
 * current), the latest quick pass, and what planning it has cost. A report started from it copies
 * the current outline into `reports.outline`. Same admin-only RLS posture as `reports`.
 */
export const reportDrafts = pgTable(
  "report_drafts",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    /** One of: "market" | "category" | "country". */
    reportType: text("report_type").notNull(),
    request: jsonb("request").notNull(),
    versions: jsonb("versions").notNull().default([]),
    scan: jsonb("scan"),
    spentUsd: numeric("spent_usd", { precision: 10, scale: 4 }).notNull().default("0"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("report_drafts_created_at_idx").on(table.createdAt)]
);

export type ReportDraftRow = typeof reportDrafts.$inferSelect;

/**
 * The Document Engine's job runner (migration 0117, lib/file-jobs.ts). One table, two kinds of row:
 *   - `offer`: what a file would be before anything runs (FileOffer: format, price, questions with answers picked);
 *     status open | started | declined. `detail` holds the offer as shown.
 *   - `job`: one making of a file from an offer (FileJob); status running | done | failed | stopped. `offer_id`
 *     points at its offer; "Try again" adds a new job row. `detail` holds the steps, answers, flags and spend trace.
 * A running job beats `heartbeat_at` every 15 s; a running job whose beat is stale is failed with nothing charged.
 * At most one running job per report and format (partial unique index). RLS: workspace membership.
 */
export const fileJobs = pgTable(
  "file_jobs",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    /** "offer" | "job". */
    kind: text("kind").notNull(),
    offerId: uuid("offer_id"),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    /** The Moe thread (moe_runs.id) the offer and its card live in. */
    threadId: uuid("thread_id")
      .references(() => moeRuns.id, { onDelete: "cascade" })
      .notNull(),
    /** The report (a simple.doc) the file is made from; null for a file made from the chat (migration 0118). */
    documentId: uuid("document_id").references(() => documents.id, { onDelete: "cascade" }),
    /** "docx" | "pptx" | "xlsx" | "pdf". */
    format: text("format").notNull(),
    /** The chat's tier when the offer was made (migration 0121); the job runs on it (moe-next/models.ts TIERS). */
    tier: text("tier").notNull().default("casual"),
    /** offer: open | started | declined; job: running | done | failed | stopped. */
    status: text("status").notNull(),
    stepIndex: integer("step_index").notNull().default(0),
    /** What the model calls are expected to cost (provider USD); the hard stop is 1.5× this. */
    estimateUsd: numeric("estimate_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    /** The price shown to the analyst (USD). */
    quoteUsd: numeric("quote_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    /** Provider spend so far (USD). */
    spentUsd: numeric("spent_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    /** What the one ledger line charged, on done only (USD). */
    chargedUsd: numeric("charged_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    /** The finished file in the workspace. */
    resultDocumentId: uuid("result_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    /** The report snapshot (lib/file-store.ts path). */
    snapshotPath: text("snapshot_path"),
    snapshotAt: timestamp("snapshot_at", { withTimezone: true }),
    stopRequested: boolean("stop_requested").notNull().default(false),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    detail: jsonb("detail").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("file_jobs_thread_created_idx").on(table.threadId, table.createdAt),
    uniqueIndex("file_jobs_one_running_uidx")
      .on(table.documentId, table.format)
      .where(sql`kind = 'job' AND status = 'running'`),
    uniqueIndex("file_jobs_one_running_per_offer_uidx")
      .on(table.offerId)
      .where(sql`kind = 'job' AND status = 'running'`),
    index("file_jobs_running_heartbeat_idx")
      .on(table.heartbeatAt)
      .where(sql`kind = 'job' AND status = 'running'`),
  ]
);

export type FileJobRow = typeof fileJobs.$inferSelect;

// --- feat/workflows: a workflow run as a background job (migration 0128, apps/api/src/workflows/jobs.ts) ---
/**
 * One row per job, from its Start card (`offered`) through `running` to how it ended (done, failed, stopped, capped,
 * interrupted) or `declined`. `state` is the runner's saved state (every step and item); a resume keeps its finished
 * items. Billing: everything metered, at cost + margin, never above the cap; `billed_provider_usd` is what earlier sessions (each Start is
 * one) already charged for. At most one running job per chat. RLS: workspace membership.
 */
export const workflowJobs = pgTable(
  "workflow_jobs",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    orgId: uuid("org_id"),
    threadId: uuid("thread_id")
      .references(() => moeRuns.id, { onDelete: "cascade" })
      .notNull(),
    workflowId: text("workflow_id").notNull(),
    tier: text("tier").notNull().default("casual"),
    status: text("status").notNull(),
    session: integer("session").notNull().default(0),
    input: jsonb("input").notNull().default({}),
    definition: jsonb("definition").notNull().default({}),
    state: jsonb("state").notNull().default({}),
    estimateUsd: numeric("estimate_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    capUsd: numeric("cap_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    spentUsd: numeric("spent_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    billedProviderUsd: numeric("billed_provider_usd", { precision: 10, scale: 6 })
      .notNull()
      .default("0"),
    chargedUsd: numeric("charged_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    stopRequested: boolean("stop_requested").notNull().default(false),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    detail: jsonb("detail").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("workflow_jobs_thread_created_idx").on(table.threadId, table.createdAt),
    uniqueIndex("workflow_jobs_one_running_uidx")
      .on(table.threadId)
      .where(sql`status = 'running'`),
    index("workflow_jobs_running_heartbeat_idx")
      .on(table.heartbeatAt)
      .where(sql`status = 'running'`),
    index("workflow_jobs_running_user_idx")
      .on(table.userId)
      .where(sql`status = 'running'`),
    index("workflow_jobs_running_org_idx")
      .on(table.orgId)
      .where(sql`status = 'running'`),
  ]
);

export type WorkflowJobRow = typeof workflowJobs.$inferSelect;

/**
 * Comms (migration 0137). `feedback`: what a person tells us from inside the app, with the workspace, chat and answer
 * it is about, and an optional picture (stored at feedback/{id}.{ext} in the files bucket). `notices`: what we tell
 * people in the app (news, a service problem, or the admin's reply to one person's feedback). `notice_states`: who has
 * read or dismissed which notice. A person reads their own feedback and states, and the notices meant for everyone
 * or for them; notices are written only on adminDb.
 */
export const feedback = pgTable(
  "feedback",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    threadId: uuid("thread_id").references(() => moeRuns.id, { onDelete: "set null" }),
    messageId: uuid("message_id").references(() => moeMessages.id, { onDelete: "set null" }),
    text: text("text").notNull(),
    picturePath: text("picture_path"),
    pictureMime: text("picture_mime"),
    pagePath: text("page_path"),
    /** "new" | "replied" | "closed". */
    status: text("status").notNull().default("new"),
    replyText: text("reply_text"),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    repliedBy: uuid("replied_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("feedback_created_idx").on(table.createdAt)]
);

/**
 * Migration 0146: what the founder has been emailed (lib/founder-alerts.ts). One row per event, keyed by (kind,
 * subject); the insert is the de-duplication. `window:*` and `host` rows hold a clock instead of an event. Ids and short
 * facts only, never personal data. Read and written only through adminDb (BYPASSRLS).
 */
export const founderAlerts = pgTable(
  "founder_alerts",
  {
    kind: text("kind").notNull(),
    subject: text("subject").notNull(),
    /** "sent" | "pending" | "down" | "up". */
    state: text("state").notNull().default("sent"),
    detail: jsonb("detail").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    prevSentAt: timestamp("prev_sent_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.kind, table.subject] })]
);

export const notices = pgTable(
  "notices",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    /** "news" | "problem" | "reply". */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** Null = everyone. */
    audienceUserId: uuid("audience_user_id").references(() => users.id, { onDelete: "cascade" }),
    /** "normal" | "serious". */
    severity: text("severity").notNull().default("normal"),
    startsAt: timestamp("starts_at", { withTimezone: true }).defaultNow().notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    feedbackId: uuid("feedback_id").references(() => feedback.id, { onDelete: "cascade" }),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("notices_audience_idx").on(table.audienceUserId, table.startsAt)]
);

export const noticeStates = pgTable(
  "notice_states",
  {
    noticeId: uuid("notice_id")
      .references(() => notices.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.noticeId, table.userId] })]
);

/**
 * The public Library (migration 0150): a publication is a deliberate, admin-made public page at /library/<slug>. Its
 * items (publicationItems) are frozen snapshots of the admin's documents; `edition` names the current set, and a
 * republish adds a new edition under the same slug. Read and written on adminDb only (RLS on, no policy).
 */
export const publications = pgTable("publications", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  /** The one-line finding the page leads with. */
  finding: text("finding").notNull(),
  summary: text("summary").notNull().default(""),
  topic: text("topic").notNull().default(""),
  edition: integer("edition").notNull().default(1),
  status: text("status").$type<"published" | "unpublished">().notNull().default("published"),
  /** The one the landing page previews. */
  featured: boolean("featured").notNull().default(false),
  firstPublishedAt: timestamp("first_published_at", { withTimezone: true }).defaultNow().notNull(),
  /** When the current edition was published. */
  publishedAt: timestamp("published_at", { withTimezone: true }).defaultNow().notNull(),
  unpublishedAt: timestamp("unpublished_at", { withTimezone: true }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type PublicationRow = typeof publications.$inferSelect;

export type PublicationItemRole = "deck" | "workbook" | "report";

/**
 * One item of one edition of a publication: a frozen snapshot of a document. `sourceDocumentId`, `sourceVersion` and
 * `sourceStoragePath` say what it was taken from and when; `snapshotWorkspaceId` / `snapshotDocumentId` are the frozen
 * copy itself (an archived workspace of the publishing admin's, made by the copy flow). `reader` holds what the public
 * page shows that is worked out once at publish (a deck's slide outline and each figure's source; a workbook's cells).
 */
export const publicationItems = pgTable(
  "publication_items",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    publicationId: uuid("publication_id")
      .references(() => publications.id, { onDelete: "cascade" })
      .notNull(),
    edition: integer("edition").notNull(),
    position: integer("position").notNull(),
    role: text("role").$type<PublicationItemRole>().notNull(),
    title: text("title").notNull(),
    format: text("format").notNull(),
    sourceDocumentId: uuid("source_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    sourceVersion: integer("source_version").notNull(),
    sourceStoragePath: text("source_storage_path"),
    snapshotWorkspaceId: uuid("snapshot_workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    snapshotDocumentId: uuid("snapshot_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    reader: jsonb("reader").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [unique().on(table.publicationId, table.edition, table.position)]
);

export type PublicationItemRow = typeof publicationItems.$inferSelect;

export type PublicationEventType =
  | "view"
  | "slide_moved"
  | "source_opened"
  | "open_clicked"
  | "copy_created"
  | "signup_completed"
  /** A reader downloaded their copy or a file made from it (migration 0152, lib/library/export-event.ts). */
  | "copy_exported";

export type ReferrerClass = "search" | "ai" | "direct" | "other";

/** The Library funnel (migration 0150): one row per thing a reader did on a publication. */
export const publicationEvents = pgTable(
  "publication_events",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    publicationId: uuid("publication_id")
      .references(() => publications.id, { onDelete: "cascade" })
      .notNull(),
    itemId: uuid("item_id").references(() => publicationItems.id, { onDelete: "set null" }),
    edition: integer("edition"),
    type: text("type").$type<PublicationEventType>().notNull(),
    referrerClass: text("referrer_class").$type<ReferrerClass>(),
    /** A random id the reader's browser keeps: never an address, a cookie or a name. */
    visitorId: text("visitor_id"),
    userId: uuid("user_id"),
    copyWorkspaceId: uuid("copy_workspace_id"),
    copyDocumentId: uuid("copy_document_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("publication_events_publication_type_idx").on(
      table.publicationId,
      table.type,
      table.createdAt
    ),
  ]
);
