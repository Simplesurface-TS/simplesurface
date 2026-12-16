"use client";

/**
 * /admin/users/:userId — one page per person (A3, 28 Oct): their money and the actions on them.
 *
 * Reads GET /admin/users/:userId (apps/api/src/routes/admin/users.ts): the person, their own balance, payments and
 * balance ledger, their last 20 chats, memberships (Bench workspaces hidden behind "Show") and BYOK key metadata.
 *
 * Actions, each confirmed in our own dialog and audited by the API's admin guard:
 *   See as this user        POST /admin/impersonate/:userId/start (read-only, 15 minutes)
 *   Add to balance          POST /admin/users/:userId/balance (dollars + a required reason; refunds are in Razorpay)
 *   Stop chat               POST /admin/users/:userId/runs/:runId/stop
 *   Make / Remove admin     PATCH /admin/users/:id/role (not on yourself)
 *   Publish permission      POST /admin/users/:userId/publish-permission
 *   Erase account           POST /admin/users/:id/erase, after typing their email exactly (not on yourself)
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { formatBalanceUsd, formatSpentUsd } from "@/lib/money-format";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { startImpersonation } from "../impersonate";
import { AddBalanceDialog, EraseDialog } from "./person-dialogs";

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  role: string;
  isAdmin: boolean;
  canPublishMoeContent: boolean;
  createdAt: string;
  deletedAt: string | null;
}

interface MembershipRow {
  workspaceId: string;
  workspaceName: string;
  role: string;
  joinedAt: string;
  orgId: string;
  orgName: string;
  isTest: boolean;
}

interface ByokKeyRow {
  provider: string;
  validatedAt: string | null;
  validationError: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ChatRow {
  id: string;
  title: string;
  status: string;
  errorMessage: string | null;
  startedAt: string;
  endedAt: string | null;
  workspaceId: string;
  workspaceName: string;
}

interface PaymentRow {
  id: string;
  kind: string;
  pack: string | null;
  amountMinor: number;
  currency: string;
  status: string;
  createdAt: string;
}

interface LedgerRow {
  id: string;
  kind: string;
  credits: number;
  balanceAfter: number;
  description: string;
  createdAt: string;
}

interface PersonResponse {
  user: UserRow;
  memberships: MembershipRow[];
  byokKeys: ByokKeyRow[];
  recentRuns: ChatRow[];
  money: { balanceCredits: number | null; payments: PaymentRow[]; ledger: LedgerRow[] };
}

type Pending =
  | { kind: "balance" }
  | { kind: "erase" }
  | { kind: "admin"; makeAdmin: boolean }
  | { kind: "publish"; canPublish: boolean }
  | { kind: "stop"; run: ChatRow };

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

function formatPayment(p: PaymentRow): string {
  const major = p.amountMinor / 100;
  if (p.currency === "USD") return `$${major.toFixed(2)}`;
  if (p.currency === "INR") return `₹${major.toLocaleString("en-IN")}`;
  return `${major.toFixed(2)} ${p.currency}`;
}

const LEDGER_KIND: Record<string, string> = {
  admin_grant: "Added by admin",
  topup: "Payment",
  debit: "Used",
  refund: "Returned",
  grant: "Plan allowance",
  reset: "Plan reset",
  adjustment: "Adjustment",
};

/** The ledger's reason column: what an admin typed. Other rows' system notes are not shown. */
const SHOWS_REASON = new Set(["admin_grant", "adjustment"]);

function ledgerAmount(credits: number): string {
  return `${credits < 0 ? "−" : "+"}${formatSpentUsd(Math.abs(credits))}`;
}

const RUN_STATUS: Record<string, { label: string; cls: string }> = {
  completed: { label: "finished", cls: "bg-emerald-50 text-emerald-700" },
  running: { label: "running", cls: "bg-blue-50 text-blue-700" },
  errored: { label: "failed", cls: "bg-red-50 text-red-700" },
  aborted: { label: "stopped", cls: "bg-gray-100 text-gray-600" },
};

const ERRORS: Record<string, string> = {
  cannot_demote_self: "You can't remove your own admin.",
  cannot_erase_self: "You can't erase your own account here.",
  cannot_erase_system_user: "This is a system account and can't be erased.",
  user_not_found: "This person no longer exists.",
  run_not_found: "That chat no longer exists.",
  amount_not_in_10_cent_steps: "Use steps of 10¢.",
};

const say = (err: unknown): string =>
  ERRORS[(err as Error)?.message ?? ""] ?? "That didn't work. Try again.";

const BTN =
  "rounded border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-800 hover:bg-gray-50 disabled:opacity-50";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
      <header className="border-b border-gray-100 px-4 py-3">
        <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
      </header>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => (
  <div className="p-6 text-sm text-gray-500">{children}</div>
);

export default function AdminPersonPage() {
  const params = useParams<{ userId: string }>();
  const userId = params?.userId;
  const router = useRouter();
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [data, setData] = useState<PersonResponse | null>(null);
  const [meId, setMeId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [showTests, setShowTests] = useState(false);

  const load = useCallback(async () => {
    if (!userId) return;
    const res = await apiFetch<PersonResponse>(`/admin/users/${userId}`);
    setData(res);
  }, [userId]);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn || !userId) return;
    let cancelled = false;
    setData(null);
    setError(null);
    apiFetch<PersonResponse>(`/admin/users/${userId}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch(() => {
        if (!cancelled) setError("Couldn't load this person.");
      });
    apiFetch<{ userId: string }>("/admin/me")
      .then((me) => {
        if (!cancelled) setMeId(me.userId);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn, userId]);

  const open = (p: Pending) => {
    setDialogError(null);
    setNotice(null);
    setPending(p);
  };
  const close = () => {
    if (!busy) setPending(null);
  };

  /** Run one confirmed action: the dialog stays open with the error if it fails. */
  async function act(run: () => Promise<string | null>) {
    setBusy(true);
    setDialogError(null);
    try {
      const done = await run();
      setPending(null);
      if (done) setNotice(done);
      await load().catch(() => {});
    } catch (err) {
      setDialogError(say(err));
    } finally {
      setBusy(false);
    }
  }

  const post = (path: string, body?: unknown, method = "POST") =>
    apiFetch<Record<string, unknown>>(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  async function onSeeAs() {
    if (!data) return;
    setBusy(true);
    setNotice(await startImpersonation(data.user.id));
    setBusy(false);
  }

  if (error)
    return (
      <div className="p-6">
        <BackLink />
        <div className="mt-4 rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      </div>
    );
  if (!data)
    return (
      <div className="p-6">
        <BackLink />
        <div className="mt-4 rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading…
        </div>
      </div>
    );

  const { user, money } = data;
  const isAdmin = user.isAdmin || user.role === "admin";
  const isMe = meId === user.id;
  const erased = user.deletedAt !== null;
  const tests = data.memberships.filter((m) => m.isTest);
  const memberships = showTests ? data.memberships : data.memberships.filter((m) => !m.isTest);
  const errorText = pending ? dialogError : null;

  return (
    <div className="p-6">
      <BackLink />
      <div className="mt-3 space-y-6">
        <header>
          <div className="flex flex-wrap items-baseline gap-3">
            <h1 className="text-xl font-semibold text-gray-900">{user.name || user.email}</h1>
            {isAdmin ? (
              <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
                admin
              </span>
            ) : null}
            {user.canPublishMoeContent ? (
              <span
                data-testid="badge-publish"
                className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800"
              >
                can publish Moe content
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-gray-500">{user.email}</p>
          <p className="mt-1 text-sm text-gray-600">Joined {formatDate(user.createdAt)}</p>
        </header>

        {erased ? (
          <div className="rounded border border-gray-200 bg-gray-50 p-4 text-sm text-gray-700">
            This account was erased on {formatDate(user.deletedAt)}.
          </div>
        ) : (
          <div className="flex flex-wrap gap-2" data-testid="person-actions">
            {!isMe ? (
              <button type="button" className={BTN} disabled={busy} onClick={() => void onSeeAs()}>
                See as this user
              </button>
            ) : null}
            <button type="button" className={BTN} onClick={() => open({ kind: "balance" })}>
              Add to balance
            </button>
            {isAdmin && !isMe ? (
              <button
                type="button"
                className={BTN}
                onClick={() => open({ kind: "admin", makeAdmin: false })}
              >
                Remove admin
              </button>
            ) : !isAdmin ? (
              <button
                type="button"
                className={BTN}
                onClick={() => open({ kind: "admin", makeAdmin: true })}
              >
                Make admin
              </button>
            ) : null}
            {isAdmin ? (
              <button
                type="button"
                className={BTN}
                data-testid="toggle-publish"
                onClick={() => open({ kind: "publish", canPublish: !user.canPublishMoeContent })}
              >
                {user.canPublishMoeContent
                  ? "Take publish permission"
                  : "Let them publish Moe content"}
              </button>
            ) : null}
            {!isMe ? (
              <button
                type="button"
                className="rounded border border-red-300 bg-white px-3 py-1.5 text-sm text-red-700 hover:bg-red-50"
                onClick={() => open({ kind: "erase" })}
              >
                Erase account
              </button>
            ) : null}
          </div>
        )}

        {notice ? (
          <div
            data-testid="person-notice"
            className="rounded border border-gray-200 bg-gray-50 p-3 text-sm text-gray-800"
          >
            {notice}
          </div>
        ) : null}

        <Section title="Money">
          <div className="flex items-baseline gap-3 px-4 py-3">
            <span className="text-sm text-gray-600">Balance</span>
            <span className="text-lg font-semibold text-gray-900" data-testid="person-balance">
              {money.balanceCredits === null
                ? "Not set up yet"
                : formatBalanceUsd(money.balanceCredits)}
            </span>
          </div>
          <div className="border-t border-gray-100 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500">
            Payments
          </div>
          {money.payments.length === 0 ? (
            <Empty>No payments.</Empty>
          ) : (
            <table className="w-full text-sm">
              <tbody className="divide-y divide-gray-100">
                {money.payments.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2 text-gray-700">{formatDate(p.createdAt)}</td>
                    <td className="px-4 py-2 font-medium text-gray-900">{formatPayment(p)}</td>
                    <td className="px-4 py-2 text-gray-700">{p.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="border-t border-gray-100 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500">
            Balance history
          </div>
          {money.ledger.length === 0 ? (
            <Empty>Nothing yet.</Empty>
          ) : (
            <table className="w-full text-sm" data-testid="person-ledger">
              <tbody className="divide-y divide-gray-100">
                {money.ledger.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2 text-gray-700">{formatDate(l.createdAt)}</td>
                    <td className="px-4 py-2 text-gray-700">{LEDGER_KIND[l.kind] ?? l.kind}</td>
                    <td className="px-4 py-2 text-right font-medium text-gray-900">
                      {ledgerAmount(l.credits)}
                    </td>
                    <td className="px-4 py-2 text-right text-gray-500">
                      {formatBalanceUsd(l.balanceAfter)}
                    </td>
                    <td className="px-4 py-2 text-gray-700">
                      {SHOWS_REASON.has(l.kind) ? l.description : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>

        <Section title="Recent chats">
          {data.recentRuns.length === 0 ? (
            <Empty>No chats yet.</Empty>
          ) : (
            <table className="w-full text-sm">
              <tbody className="divide-y divide-gray-100">
                {data.recentRuns.map((r) => {
                  const st = RUN_STATUS[r.status] ?? {
                    label: r.status,
                    cls: "bg-gray-100 text-gray-600",
                  };
                  return (
                    <tr key={r.id} className="hover:bg-gray-50">
                      <td className="px-4 py-2">
                        <span className="font-medium text-gray-900">{r.title || "Untitled"}</span>
                        <div className="text-xs text-gray-500">{r.workspaceName}</div>
                        {r.errorMessage ? (
                          <div
                            className="max-w-md truncate text-xs text-red-600"
                            title={r.errorMessage}
                          >
                            {r.errorMessage}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-2">
                        <span className={`rounded px-2 py-0.5 text-xs ${st.cls}`}>{st.label}</span>
                      </td>
                      <td className="px-4 py-2 text-gray-700">{formatDate(r.startedAt)}</td>
                      <td className="px-4 py-2 text-right">
                        {r.status === "running" ? (
                          <button
                            type="button"
                            className={BTN}
                            data-testid="stop-chat"
                            onClick={() => open({ kind: "stop", run: r })}
                          >
                            Stop chat
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Section>

        <Section title="Workspaces">
          {tests.length > 0 ? (
            <div className="border-b border-gray-100 px-4 py-2 text-xs text-gray-500">
              {showTests
                ? `Showing ${tests.length} Bench test ${tests.length === 1 ? "workspace" : "workspaces"} · `
                : `${tests.length} Bench test ${tests.length === 1 ? "workspace" : "workspaces"} hidden · `}
              <button
                type="button"
                className="text-red-700 hover:underline"
                data-testid="toggle-test-workspaces"
                onClick={() => setShowTests((v) => !v)}
              >
                {showTests ? "Hide" : "Show"}
              </button>
            </div>
          ) : null}
          {memberships.length === 0 ? (
            <Empty>No workspaces.</Empty>
          ) : (
            <table className="w-full text-sm" data-testid="person-memberships">
              <tbody className="divide-y divide-gray-100">
                {memberships.map((m) => (
                  <tr key={m.workspaceId} className="hover:bg-gray-50">
                    <td className="px-4 py-2 font-medium text-gray-900">{m.workspaceName}</td>
                    <td className="px-4 py-2">
                      <Link
                        href={`/admin/tenants/${m.orgId}`}
                        className="text-red-700 hover:underline"
                      >
                        {m.orgName}
                      </Link>
                    </td>
                    <td className="px-4 py-2 text-gray-700">{m.role}</td>
                    <td className="px-4 py-2 text-gray-700">{formatDate(m.joinedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>

        <Section title="Own model keys">
          {data.byokKeys.length === 0 ? (
            <Empty>None.</Empty>
          ) : (
            <ul className="divide-y divide-gray-100">
              {data.byokKeys.map((k) => {
                const ok = k.validatedAt && !k.validationError;
                return (
                  <li key={k.provider} className="flex items-center justify-between px-4 py-2.5">
                    <span className="text-sm font-medium text-gray-900">{k.provider}</span>
                    <span
                      className={`rounded px-2 py-0.5 text-xs ${
                        ok ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"
                      }`}
                      title={k.validationError ?? undefined}
                    >
                      {ok ? "works" : k.validationError ? "error" : "not checked"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </div>

      <AddBalanceDialog
        open={pending?.kind === "balance"}
        email={user.email}
        busy={busy}
        error={errorText}
        onCancel={close}
        onSubmit={(amountUsd, reason) =>
          void act(async () => {
            await post(`/admin/users/${user.id}/balance`, { amountUsd, reason });
            return `Added $${amountUsd.toFixed(2)} to the balance.`;
          })
        }
      />

      <EraseDialog
        open={pending?.kind === "erase"}
        email={user.email}
        busy={busy}
        error={errorText}
        onCancel={close}
        onConfirm={() =>
          void act(async () => {
            await post(`/admin/users/${user.id}/erase`);
            router.push("/admin/users");
            return null;
          })
        }
      />

      <ConfirmDialog
        open={pending?.kind === "admin"}
        title={pending?.kind === "admin" && pending.makeAdmin ? "Make admin" : "Remove admin"}
        description={
          <>
            {pending?.kind === "admin" && pending.makeAdmin
              ? "They can open Admin and the Bench, see every account and act on it, and use the app without being charged."
              : "They lose Admin, the Bench and the publish permission. Their own account and work stay as they are."}
            {errorText ? <span className="mt-2 block text-red-700">{errorText}</span> : null}
          </>
        }
        confirmLabel={
          pending?.kind === "admin" && pending.makeAdmin ? "Make admin" : "Remove admin"
        }
        destructive={!(pending?.kind === "admin" && pending.makeAdmin)}
        busy={busy}
        testId="admin-dialog"
        onCancel={close}
        onConfirm={() => {
          if (pending?.kind !== "admin") return;
          const makeAdmin = pending.makeAdmin;
          void act(async () => {
            await post(
              `/admin/users/${user.id}/role`,
              { role: makeAdmin ? "admin" : "member" },
              "PATCH"
            );
            return makeAdmin ? "They are now an admin." : "They are no longer an admin.";
          });
        }}
      />

      <ConfirmDialog
        open={pending?.kind === "publish"}
        title={
          pending?.kind === "publish" && pending.canPublish
            ? "Let them publish Moe content"
            : "Take the publish permission"
        }
        description={
          <>
            {pending?.kind === "publish" && pending.canPublish
              ? "They can publish a new version of Moe's content, live for every user, and roll one back."
              : "They can still draft, test and run evals on the Bench, but not publish or roll back."}
            {errorText ? <span className="mt-2 block text-red-700">{errorText}</span> : null}
          </>
        }
        confirmLabel={
          pending?.kind === "publish" && pending.canPublish ? "Let them publish" : "Take it"
        }
        destructive={!(pending?.kind === "publish" && pending.canPublish)}
        busy={busy}
        testId="publish-dialog"
        onCancel={close}
        onConfirm={() => {
          if (pending?.kind !== "publish") return;
          const canPublish = pending.canPublish;
          void act(async () => {
            await post(`/admin/users/${user.id}/publish-permission`, { canPublish });
            return canPublish ? "They can now publish Moe content." : "They can no longer publish.";
          });
        }}
      />

      <ConfirmDialog
        open={pending?.kind === "stop"}
        title="Stop chat"
        description={
          <>
            {pending?.kind === "stop"
              ? `“${pending.run.title || "Untitled"}” stops now, as if they had pressed Stop.`
              : ""}
            {errorText ? <span className="mt-2 block text-red-700">{errorText}</span> : null}
          </>
        }
        confirmLabel="Stop chat"
        busy={busy}
        testId="stop-dialog"
        onCancel={close}
        onConfirm={() => {
          if (pending?.kind !== "stop") return;
          const runId = pending.run.id;
          void act(async () => {
            const res = await post(`/admin/users/${user.id}/runs/${runId}/stop`);
            if (res.stopped !== true) return "That chat had already ended.";
            return res.signalled === true
              ? "Chat stopped."
              : "Marked as stopped. The running chat couldn't be signalled, so it may finish this turn.";
          });
        }}
      />
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/admin/users" className="text-sm text-red-700 hover:underline">
      ← Users
    </Link>
  );
}
