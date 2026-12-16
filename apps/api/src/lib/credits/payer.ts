/**
 * K6 — who pays for what Moe spends in a workspace (collaboration V1). One resolver, used by every charge path: the
 * chat run, filing, file jobs, suggestions, the slide review and workflow jobs.
 *
 *   - A member (Can edit) whose pay switch is on (workspace_members.pays_from_workspace, K3): the workspace's funding,
 *     i.e. `resolveBillingAccountId` for the workspace's OWNER and the workspace's org (the company's account when the
 *     org has one, else the owner's own).
 *   - Everyone else, the owner included, and everyone while collaboration is off (setting:collab.enabled = 0): their
 *     own account, exactly as before K6.
 *
 * The workspace's funding is someone else's account, which the caller's RLS cannot read or debit (credit_accounts and
 * credit_ledger are owner-only, migration 0051). So every read and write against it runs through ONE privileged path,
 * `fundedRunner`: a BYPASSRLS transaction (adminDb) that first checks, inside that same transaction, that the caller
 * is a Can edit member of the workspace with the switch on. A caller who is not is refused before anything is read.
 *
 * Whoever pays, the charge row names who asked: credit_ledger.spent_by_user_id (migration 0053) is set from the asker
 * at settlement, and metered_usage_events.user_id is the asker.
 *
 * No fallback between payers: an empty workspace balance never falls back to the member's own, nor the other way. The
 * refusal lines (copy:collab.LINES ws_empty / me_empty) come from `payerRefusal`.
 */
import { sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { withRLS, type RlsContext, type RlsRunner } from "../../db/with-rls.js";
import { collabEnabled, collabLines } from "../../moe-content/collab.js";
import { fill } from "../../moe-content/store.js";
import { resolveBillingAccountId, type BillingAccount } from "./ledger.js";
import { loadCompanyOrg } from "./org-billing.js";

/** What resolving a payer needs: the app's two handles and the lazy provision (plugins/db.ts). */
export interface PayerDeps {
  db: Database;
  adminDb: Database;
  ensureUserBillingAccount: (userId: string) => Promise<void>;
}

/** In a workspace with more than one person (collaboration on): what the refusal lines need. */
export interface PayerTeam {
  /** The caller's place: the owner, or anyone else. */
  role: "owner" | "member";
  ownerName: string;
}

export interface Payer {
  /** "workspace": the workspace's funding pays (a member with the switch on); "own": the caller's own account. */
  kind: "own" | "workspace";
  /** The account that pays; null when none exists (own: before the caller's lazy provision). */
  account: BillingAccount | null;
  /** Set in a workspace with more than one person while collaboration is on; null otherwise (solo: today's words). */
  team: PayerTeam | null;
  /**
   * Runs a read or write of the paying account: the caller's own RLS for their own account; the privileged path (the
   * member check first, in the same transaction) for the workspace's.
   */
  run: RlsRunner;
}

/** The privileged path was asked for by someone who is not a Can edit member with the pay switch on. */
export class NotAFundedMemberError extends Error {
  constructor(
    readonly workspaceId: string,
    readonly userId: string
  ) {
    super("not_a_funded_member");
    this.name = "NotAFundedMemberError";
  }
}

/**
 * The privileged path's check, in the caller's transaction: the user is a Can edit member (not the owner, not Can view)
 * of the workspace with the pay switch on, and collaboration is on. Returns the workspace's owner and org.
 */
export async function assertFundedMember(
  tx: Database,
  workspaceId: string,
  userId: string
): Promise<{ ownerId: string; orgId: string | null }> {
  if (collabEnabled() !== 1) throw new NotAFundedMemberError(workspaceId, userId);
  const rows = (await tx.execute(sql`
    SELECT w.owner_id, w.org_id
      FROM workspace_members m
      JOIN workspaces w ON w.id = m.workspace_id
     WHERE m.workspace_id = ${workspaceId}
       AND m.user_id = ${userId}
       AND m.role = 'editor'
       AND m.pays_from_workspace = true
       AND w.owner_id IS NOT NULL
       AND w.owner_id <> ${userId}
     LIMIT 1`)) as unknown as Array<{ owner_id: string; org_id: string | null }>;
  const row = rows[0];
  if (!row) throw new NotAFundedMemberError(workspaceId, userId);
  return { ownerId: row.owner_id, orgId: row.org_id };
}

/**
 * The one privileged path to the workspace's funding: each call is one BYPASSRLS transaction that checks the caller
 * first (assertFundedMember) and only then runs `fn`. Throws NotAFundedMemberError for anyone else.
 */
export function fundedRunner(adminDb: Database, workspaceId: string, userId: string): RlsRunner {
  return (fn) =>
    adminDb.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      await assertFundedMember(tx, workspaceId, userId);
      return fn(tx);
    }) as never;
}

/**
 * Settles on the payer chosen at the gate. If the member lost the switch (or the workspace) while the work ran, the
 * privileged path refuses: the work was asked for on the switch, so its events stay on the workspace's funding,
 * unsettled, and the settlement reconciler (adminDb, by each event's own account) settles them on its next sweep. The
 * turn itself carries on. Null in that case; any other failure is the caller's, as before.
 */
export async function settleOnPayer<T>(
  payer: Payer,
  fn: (tx: Database) => Promise<T>,
  log: { warn: (obj: object, msg: string) => void }
): Promise<T | null> {
  try {
    return await payer.run(fn);
  } catch (err) {
    if (!(err instanceof NotAFundedMemberError)) throw err;
    log.warn(
      { workspaceId: err.workspaceId, userId: err.userId },
      "payer: the pay switch changed during the work; its charge is left for the reconciler"
    );
    return null;
  }
}

/** The caller's own account, as every path resolved it before K6. */
export async function ownPayer(
  db: Database,
  ctx: RlsContext,
  team: PayerTeam | null = null
): Promise<Payer> {
  const run: RlsRunner = (fn) => withRLS(db, ctx, fn);
  return { kind: "own", account: await run((tx) => resolveBillingAccountId(tx, ctx)), team, run };
}

interface Facts {
  role: string;
  pays: boolean;
  owner_id: string | null;
  org_id: string | null;
  members: number;
  owner_name: string | null;
}

/**
 * Who pays for the caller's next piece of Moe work in this workspace. With `provision` (the default), a workspace
 * funding that has no account yet gets the owner's own account made, as every path already does for a caller, unless
 * the workspace's org is a company (no personal balance is ever minted there; launch A-N5): then `account` is null and
 * the caller refuses with the workspace line. An unmetered (admin) owner gets an account too: a member's spend on the
 * switch is always charged to a real account.
 */
export async function resolvePayer(
  deps: PayerDeps,
  ctx: RlsContext,
  workspaceId: string | null | undefined,
  opts: { provision?: boolean } = {}
): Promise<Payer> {
  if (!workspaceId || collabEnabled() !== 1) return ownPayer(deps.db, ctx);
  const rows = (await withRLS(deps.db, ctx, (tx) =>
    tx.execute(sql`
      SELECT m.role, m.pays_from_workspace AS pays, w.owner_id, w.org_id,
             (SELECT count(*)::int FROM workspace_members x WHERE x.workspace_id = w.id) AS members,
             (SELECT coalesce(nullif(u.name, ''), u.email) FROM users u WHERE u.id = w.owner_id) AS owner_name
        FROM workspace_members m
        JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.workspace_id = ${workspaceId} AND m.user_id = ${ctx.userId}
       LIMIT 1`)
  )) as unknown as Facts[];
  const facts = rows[0];
  // Not a member (the route refuses that itself) or a workspace of one: today's path, today's words.
  if (!facts || Number(facts.members) <= 1 || !facts.owner_id) return ownPayer(deps.db, ctx);
  const team: PayerTeam = {
    role: facts.role === "owner" ? "owner" : "member",
    ownerName: facts.owner_name ?? "",
  };
  // The owner always pays as before; so does a member with the switch off (and Can view, who has no Moe).
  if (facts.role !== "editor" || !facts.pays || facts.owner_id === ctx.userId)
    return ownPayer(deps.db, ctx, team);

  const run = fundedRunner(deps.adminDb, workspaceId, ctx.userId);
  const funding = { userId: facts.owner_id, orgId: facts.org_id };
  let account = await run((tx) => resolveBillingAccountId(tx, funding));
  if (!account && opts.provision !== false) {
    const company = await loadCompanyOrg(deps.adminDb, facts.org_id);
    if (!company) {
      await deps.ensureUserBillingAccount(facts.owner_id);
      account = await run((tx) => resolveBillingAccountId(tx, funding));
    }
  }
  return { kind: "workspace", account, team, run };
}

/**
 * The line a refused run (or file, or review) shows when the paying balance is empty, in a workspace with more than
 * one person: "This workspace's balance is empty. …" for whoever the workspace pays for (the owner included), "Your
 * balance is empty. …" for a member who pays their own. Null in a workspace of one: today's words stay.
 */
export function payerRefusal(
  payer: Payer
): { line: "ws_empty" | "me_empty"; vars: { name: string }; message: string } | null {
  if (!payer.team) return null;
  const line = payer.kind === "workspace" || payer.team.role === "owner" ? "ws_empty" : "me_empty";
  const vars = { name: payer.team.ownerName };
  return { line, vars, message: fill(collabLines()[line], vars) };
}

/**
 * "Moe's work here": what Moe cost this month (UTC) in ONE workspace, per person, paid from the workspace's funding
 * (resolveBillingAccountId for the owner and the workspace's org, the account a member on the switch is charged to).
 * Asks are the questions and pieces of work charged (money M2): every metered event names the ask it belongs to
 * (`metadata.ask`: a chat turn, a filing, a file or workflow job), so one question is one ask however many charges it
 * settled in (the answer, the voice's re-flow, the correction round; a failed job and its outcome line). A row written
 * before asks were named counts as its own charge, as it did. Scoped by workspace: the owner's account also pays for
 * their other workspaces. The caller (GET /workspaces/:id/people/spend) has already checked the caller is the owner.
 */
export async function workspaceSpendThisMonth(
  deps: Pick<PayerDeps, "adminDb">,
  args: { workspaceId: string; ownerId: string; orgId: string | null },
  now = new Date()
): Promise<{ since: string; people: Array<{ userId: string; asks: number; usd: number }> }> {
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const account = await resolveBillingAccountId(deps.adminDb, {
    userId: args.ownerId,
    orgId: args.orgId,
  });
  if (!account) return { since: since.toISOString(), people: [] };
  const rows = (await deps.adminDb.execute(sql`
    SELECT user_id::text AS user_id,
           count(DISTINCT coalesce(metadata->>'ask', settled_ledger_id::text))::int AS asks,
           coalesce(sum(customer_cost_usd), 0)::text AS usd
      FROM metered_usage_events
     WHERE workspace_id = ${args.workspaceId}
       AND account_id = ${account.accountId}
       AND billable = true
       AND settled_ledger_id IS NOT NULL
       AND user_id IS NOT NULL
       AND created_at >= ${since.toISOString()}
     GROUP BY user_id`)) as unknown as Array<{ user_id: string; asks: number; usd: string }>;
  return {
    since: since.toISOString(),
    people: rows.map((r) => ({
      userId: r.user_id,
      asks: Number(r.asks) || 0,
      usd: Math.round((Number(r.usd) || 0) * 100) / 100,
    })),
  };
}
