/**
 * Founder alerts (23 Nov 2026): the business tells its founder what happens, by email, at FOUNDER_ALERT_EMAIL.
 *
 *   alertFounder(kind, facts)   one event: a sign-up, a used-up starting balance, a payment, a failed payment, a piece
 *                               of feedback, a host out of credit (or back), a failed run
 *   sendFounderDigest(db)       the daily digest (POST /internal/founder-digest, Cloud Scheduler at 08:00 India time)
 *
 * The rules every alert keeps:
 *   - It never throws into the caller and never delays a request: `alertFounder` returns at once and does its reads and
 *     its send afterwards; any failure is logged (`founder_alerts.failed`) and dropped.
 *   - One event sends one email: the event's row in `founder_alerts` (migration 0146) is inserted before the send, and
 *     a second insert of the same (kind, subject) does nothing, on any instance. A send that fails gives the row back,
 *     so the next sighting of the same event can try again.
 *   - Each kind has a Bench switch (setting:founder_alerts.<kind>, packages/shared founder-alerts.ts), on by default.
 *     Off sends nothing of that kind and writes nothing.
 *   - The address is FOUNDER_ALERT_EMAIL, never a constant. Unset: nothing is sent and nothing is written; one log
 *     line says so (`founder_alerts.no_address`), once per instance.
 *   - Nothing private beyond what the founder needs: names, emails, amounts, counts, ids, error lines (redacted, as the
 *     run record keeps them) and the feedback's own text. Never a document, an uploaded file's text, a chat question or
 *     an answer. No secret is ever read here. Admin links open admin pages, which need an admin sign-in.
 *
 * Rate rules: more than SIGNUP_STORM_PER_HOUR sign-ups in the last hour turns the sign-up email into one hourly summary
 * until the rate calms; failed runs send at most one email per RUN_FAILED_WINDOW_MS, with the count of the others; a
 * host that is still failing is emailed again only after HOST_REPEAT_MS, and once when it recovers.
 *
 * Call sites stay one line: `alertFounder("feedback", { feedbackId })`. server.ts wires the database once
 * (`initFounderAlerts`); before that (and in a test that does not), every alert is a no-op.
 */
import { sql } from "drizzle-orm";
import {
  FOUNDER_ALERT_SWITCHES,
  founderAlertKey,
  type FounderAlertSwitch,
} from "@simplesurface/shared";
import type { Database } from "../db/index.js";
import { defineNumber } from "../moe-content/store.js";
import { redactErrorText } from "../moe-next/trace.js";
import { providerKey, type Provider } from "../moe-next/keys.js";
import { usdInrRate } from "../routes/admin/payments.js";
import { DEFAULT_CREDIT_VALUE_USD } from "./credits/metered-usage-math.js";
import { opsLog } from "./ops-log.js";
import { sendMail, textToHtml } from "./mail.js";

// ---------------------------------------------------------------------------
// Settings, rates and wiring
// ---------------------------------------------------------------------------

const switches = Object.fromEntries(
  (Object.keys(FOUNDER_ALERT_SWITCHES) as FounderAlertSwitch[]).map((s) => [
    s,
    defineNumber(founderAlertKey(s), 1),
  ])
) as Record<FounderAlertSwitch, () => number>;

/** Whether the Bench has this kind of alert on (1, the default) or off (0). */
const founderAlertOn = (s: FounderAlertSwitch): boolean => switches[s]() === 1;

const SIGNUP_STORM_PER_HOUR = 10;
const SIGNUP_SUMMARY_MS = 60 * 60_000;
const RUN_FAILED_WINDOW_MS = 15 * 60_000;
const HOST_REPEAT_MS = 60 * 60_000;
/** One instance asks the database about a failing host at most this often (a 402 can come on every call). */
const HOST_CHECK_MS = 60_000;
const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;

type Mailer = typeof sendMail;
type Deps = { db: Database; send: Mailer; now: () => number };
let deps: Deps | null = null;

/** server.ts wires the BYPASSRLS handle once at boot. Tests pass their own handle, mailer and clock. */
export function initFounderAlerts(d: { db: Database; send?: Mailer; now?: () => number }): void {
  deps = { db: d.db, send: d.send ?? sendMail, now: d.now ?? Date.now };
}

/** For tests: forget the wiring and every per-instance memory. */
export function __resetFounderAlertsForTests(): void {
  deps = null;
  warnedNoAddress = false;
  hostCheckedAt.clear();
  hostSeenDown.clear();
  hostOkCheckedAt.clear();
  balanceSettled.clear();
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

let warnedNoAddress = false;
function recipient(): string | null {
  const to = process.env.FOUNDER_ALERT_EMAIL?.trim();
  if (to) return to;
  if (!warnedNoAddress) {
    warnedNoAddress = true;
    opsLog("info", "founder_alerts.no_address", { env: "FOUNDER_ALERT_EMAIL" });
  }
  return null;
}

const inFlight = new Set<Promise<void>>();
/** For tests (and a graceful shutdown): wait for every alert started so far. */
export async function founderAlertsSettled(): Promise<void> {
  while (inFlight.size) await Promise.allSettled([...inFlight]);
}

/** Runs `work` after the caller has moved on; never throws, never rejects. */
function later(kind: string, work: (d: Deps, to: string) => Promise<void>): void {
  const d = deps;
  if (!d) return;
  const to = recipient();
  if (!to) return;
  const p = (async () => {
    await Promise.resolve();
    await work(d, to);
  })()
    .catch((err: unknown) =>
      opsLog("error", "founder_alerts.failed", { kind, error: redactErrorText(err) })
    )
    .finally(() => inFlight.delete(p));
  inFlight.add(p);
}

// ---------------------------------------------------------------------------
// The events
// ---------------------------------------------------------------------------

type FounderFacts = {
  /** A new account. `signUpMethod` is Clerk's (oauth_google, email…). `source` is the hook for utm/referrer capture. */
  signup: {
    userId: string;
    signUpMethod?: string | null;
    source?: string | null;
    landingQuestion?: string | null;
  };
  /** A user's balance reached zero, or a run was refused for it. Checked here: only a user who never paid. */
  balance_used: { userId: string };
  /** A top-up was granted (the payment's RazorPay order id). */
  payment: { orderId: string };
  /** RazorPay reported a failed payment. */
  payment_failed: { orderId: string | null; paymentId?: string | null; reason?: string | null };
  feedback: { feedbackId: string };
  /** A host answered 402 (out of credit) or 401/403 (refused our key). `fallback` = the host asked next, if any. */
  host_down: { host: string; status: number; model: string; fallback: string | null };
  /** A call to the host succeeded. Cheap: nothing happens unless this instance saw the host fail. */
  host_ok: { host: string };
  /**
   * A chat turn or file job the user saw fail (never an analyst's Stop). `eventId` makes it one event. `errorKind` is a
   * class or code (`errorKind(err)`), never the error's text: a model or parse error can quote the model's answer, and
   * no answer goes in an email. The text stays on the run's admin page.
   */
  run_failed: {
    userId: string;
    what: string;
    errorKind: string;
    runId: string | null;
    eventId: string;
  };
};
type FounderAlertKind = keyof FounderFacts;

const SWITCH_OF: Record<FounderAlertKind, FounderAlertSwitch> = {
  signup: "signup",
  balance_used: "balance_used",
  payment: "payment",
  payment_failed: "payment",
  feedback: "feedback",
  host_down: "host",
  host_ok: "host",
  run_failed: "run_failed",
};

/** Tell the founder. Returns at once; never throws. */
export function alertFounder<K extends FounderAlertKind>(kind: K, facts: FounderFacts[K]): void {
  try {
    if (kind === "host_ok" && !hostOkDue((facts as FounderFacts["host_ok"]).host)) return;
    if (
      kind === "balance_used" &&
      balanceSettled.has((facts as FounderFacts["balance_used"]).userId)
    )
      return;
    if (!founderAlertOn(SWITCH_OF[kind])) return;
    if (kind === "host_down" && !hostCheckDue((facts as FounderFacts["host_down"]).host)) return;
    later(kind, (d, to) => HANDLERS[kind](d, to, facts as never));
  } catch (err) {
    opsLog("error", "founder_alerts.failed", { kind, error: redactErrorText(err) });
  }
}

type Handler<K extends FounderAlertKind> = (
  d: Deps,
  to: string,
  f: FounderFacts[K]
) => Promise<void>;

const HANDLERS: { [K in FounderAlertKind]: Handler<K> } = {
  signup: onSignup,
  balance_used: onBalanceUsed,
  payment: onPayment,
  payment_failed: onPaymentFailed,
  feedback: onFeedback,
  host_down: onHostDown,
  host_ok: onHostOk,
  run_failed: onRunFailed,
};

// ---------------------------------------------------------------------------
// The table (migration 0146)
// ---------------------------------------------------------------------------

const rowsOf = <T>(r: unknown): T[] =>
  Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []);

async function q<T>(db: Database, query: ReturnType<typeof sql>): Promise<T[]> {
  return rowsOf<T>(await db.execute(query));
}

/** Claims an event: true only for the first claim of (kind, subject), on any instance. */
async function claimOnce(
  db: Database,
  kind: string,
  subject: string,
  o: { state?: "sent" | "pending"; detail?: Record<string, unknown> } = {}
): Promise<boolean> {
  const rows = await q<{ kind: string }>(
    db,
    sql`INSERT INTO founder_alerts (kind, subject, state, detail, last_sent_at)
        VALUES (${kind}, ${subject}, ${o.state ?? "sent"}, ${JSON.stringify(o.detail ?? {})}::jsonb,
                ${o.state === "pending" ? null : sql`now()`})
        ON CONFLICT (kind, subject) DO NOTHING
        RETURNING kind`
  );
  return rows.length > 0;
}

/** A send failed: give the claim back so the event can be sent when it is next seen. */
async function unclaim(db: Database, kind: string, subject: string): Promise<void> {
  await db.execute(sql`DELETE FROM founder_alerts WHERE kind = ${kind} AND subject = ${subject}`);
}

/**
 * Claims a window (`window:<name>`): true when no email of this window went out in the last `everyMs`, and then the
 * window is this caller's. `prev` is when the window last sent (null the first time).
 */
async function claimWindow(
  db: Database,
  name: string,
  everyMs: number
): Promise<{ claimed: boolean; prev: Date | null }> {
  const rows = await q<{ prev_sent_at: string | Date | null }>(
    db,
    sql`INSERT INTO founder_alerts (kind, subject, state, last_sent_at)
        VALUES ('window', ${name}, 'sent', now())
        ON CONFLICT (kind, subject) DO UPDATE
          SET prev_sent_at = founder_alerts.last_sent_at, last_sent_at = now()
          WHERE founder_alerts.last_sent_at IS NULL
             OR founder_alerts.last_sent_at <= now() - (${everyMs}::int * interval '1 millisecond')
        RETURNING prev_sent_at`
  );
  if (!rows.length) return { claimed: false, prev: null };
  const prev = rows[0]!.prev_sent_at;
  return { claimed: true, prev: prev ? new Date(prev) : null };
}

/** A window claimed for nothing to send: put its clock back, so the next event is not held. */
async function releaseWindow(db: Database, name: string, prev: Date | null): Promise<void> {
  await db.execute(
    sql`UPDATE founder_alerts SET last_sent_at = ${prev ? prev.toISOString() : null}::timestamptz
        WHERE kind = 'window' AND subject = ${name}`
  );
}

/** The held events of a kind, oldest first, taken (marked sent) in the same statement so two flushes never share one. */
async function takePending(
  db: Database,
  kind: string
): Promise<{ subject: string; detail: Record<string, unknown>; created_at: string | Date }[]> {
  const rows = await q<{
    subject: string;
    detail: Record<string, unknown>;
    created_at: string | Date;
  }>(
    db,
    sql`UPDATE founder_alerts SET state = 'sent', last_sent_at = now()
        WHERE kind = ${kind} AND state = 'pending'
        RETURNING subject, detail, created_at`
  );
  return rows.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
}

async function putBackPending(db: Database, kind: string, subjects: string[]): Promise<void> {
  if (!subjects.length) return;
  await db.execute(
    sql`UPDATE founder_alerts SET state = 'pending', last_sent_at = NULL
        WHERE kind = ${kind} AND subject IN (${sql.join(
          subjects.map((s) => sql`${s}`),
          sql`, `
        )})`
  );
}

/** One flush per window per instance, when the window opens again. */
const timers = new Map<string, ReturnType<typeof setTimeout>>();
function flushLater(name: string, ms: number, flush: () => void): void {
  if (timers.has(name)) return;
  const t = setTimeout(
    () => {
      timers.delete(name);
      flush();
    },
    Math.max(ms, 1_000)
  );
  t.unref?.();
  timers.set(name, t);
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

function webBase(): string {
  return (process.env.PUBLIC_WEB_URL || "https://app.simplesurface.ai").replace(/\/$/, "");
}
const adminLink = {
  user: (id: string) => `${webBase()}/admin/users/${id}`,
  run: (id: string) => `${webBase()}/admin/runs/${id}`,
  feedback: () => `${webBase()}/admin/feedback`,
  payments: () => `${webBase()}/admin/payments`,
};

const usd = (n: number) => `$${n.toFixed(2)}`;
const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
/** "23 Nov, 14:05 IST" */
function istTime(t: Date | string | number): string {
  const d = new Date(new Date(t).getTime() + IST_OFFSET_MS);
  const mon = d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${mon}, ${hh}:${mm} IST`;
}
const METHOD_WORDS: Record<string, string> = {
  google: "Google",
  linkedin: "LinkedIn",
  linkedin_oidc: "LinkedIn",
  microsoft: "Microsoft",
  github: "GitHub",
  apple: "Apple",
  email: "email",
};
/** Clerk's sign-up method ("google", "oauth_google", "email") in plain words. */
const methodWords = (m: string | null | undefined) => {
  if (!m) return "an unknown method";
  const k = m.replace(/^oauth_/, "");
  return METHOD_WORDS[k] ?? k;
};
function since(from: Date | string, now: number): string {
  const min = Math.max(0, Math.round((now - new Date(from).getTime()) / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}
const footer = () =>
  `\n\n--\nSimplesurface founder alerts. Each kind can be switched off on the Bench (setting:founder_alerts.*). Admin links need an admin sign-in.`;

async function send(d: Deps, to: string, subject: string, body: string): Promise<boolean> {
  const text = body + footer();
  const r = await d.send({ to, subject, text, html: textToHtml(text) });
  if (!r.sent)
    opsLog("warn", "founder_alerts.not_sent", {
      reason: r.reason,
      status: r.status ?? null,
    });
  return r.sent;
}

/** Claim, build, send; a send that fails gives the claim back. */
async function once(
  d: Deps,
  to: string,
  kind: string,
  subject: string,
  build: () => Promise<{ subject: string; body: string } | null>
): Promise<boolean> {
  if (!(await claimOnce(d.db, kind, subject))) return true;
  let mail: { subject: string; body: string } | null = null;
  try {
    mail = await build();
  } catch (err) {
    await unclaim(d.db, kind, subject);
    throw err;
  }
  if (!mail) return true;
  if (await send(d, to, mail.subject, mail.body)) return true;
  await unclaim(d.db, kind, subject);
  return false;
}

type UserFacts = {
  id: string;
  name: string;
  email: string;
  created_at: string | Date;
  is_team: boolean;
};
async function userFacts(db: Database, userId: string): Promise<UserFacts | null> {
  const [u] = await q<UserFacts>(
    db,
    sql`SELECT id, name, email, created_at::timestamptz AS created_at,
               (role = 'admin' OR is_admin IS TRUE) AS is_team
        FROM users WHERE id = ${userId} AND deleted_at IS NULL`
  );
  return u ?? null;
}

// ---------------------------------------------------------------------------
// 1. Sign-ups
// ---------------------------------------------------------------------------

async function onSignup(d: Deps, to: string, f: FounderFacts["signup"]): Promise<void> {
  const u = await userFacts(d.db, f.userId);
  if (!u) return;
  const detail = {
    method: f.signUpMethod ?? null,
    source: f.source ?? null,
  };
  const [{ n }] = await q<{ n: number | string }>(
    d.db,
    sql`SELECT count(*)::int AS n FROM users
        WHERE created_at::timestamptz > ${new Date(d.now() - SIGNUP_SUMMARY_MS).toISOString()}::timestamptz
          AND created_at::timestamptz <= ${new Date(d.now()).toISOString()}::timestamptz`
  );
  const storm = Number(n) > SIGNUP_STORM_PER_HOUR;
  if (storm) {
    // Held for the hourly summary (the row is the de-duplication either way).
    if (!(await claimOnce(d.db, "signup", u.id, { state: "pending", detail }))) return;
    await flushSignups(d, to);
    return;
  }
  // A calm hour: one email per sign-up. A summary still holding sign-ups from the storm goes out with its own clock.
  await once(d, to, "signup", u.id, async () => signupMail(u, f));
  void flushSignupsSoon(d, to);
}

/** FUTURE (utm/referrer capture, another PR): when `users` carries the source, read it here instead of `f.source`. */
function signupMail(u: UserFacts, f: FounderFacts["signup"]): { subject: string; body: string } {
  const via = methodWords(f.signUpMethod);
  const source = f.source?.trim() || null;
  const subject = `New sign-up: ${oneLine(u.name, 60)}, via ${via}${source ? ` / ${oneLine(source, 60)}` : ""}`;
  const lines = [
    `${u.name} <${u.email}> signed up at ${istTime(u.created_at)}.`,
    `How: ${via}.`,
    `Source: ${source ?? "not captured yet (utm/referrer capture is a separate change)"}.`,
  ];
  if (f.landingQuestion?.trim())
    lines.push(
      `Their first question, from the landing page:\n“${oneLine(f.landingQuestion, 600)}”`
    );
  lines.push(`Admin: ${adminLink.user(u.id)}`);
  return { subject, body: lines.join("\n") };
}

async function flushSignups(d: Deps, to: string): Promise<void> {
  const w = await claimWindow(d.db, "signup_summary", SIGNUP_SUMMARY_MS);
  if (!w.claimed) {
    flushLater("signup_summary", SIGNUP_SUMMARY_MS, () =>
      later("signup", (dd, tt) => flushSignups(dd, tt))
    );
    return;
  }
  const held = await takePending(d.db, "signup");
  if (!held.length) {
    await releaseWindow(d.db, "signup_summary", w.prev);
    return;
  }
  const people = await q<UserFacts>(
    d.db,
    sql`SELECT id, name, email, created_at::timestamptz AS created_at, false AS is_team
        FROM users WHERE id IN (${sql.join(
          held.map((h) => sql`${h.subject}::uuid`),
          sql`, `
        )})`
  );
  const byId = new Map(people.map((p) => [p.id, p]));
  const lines = held.map((h) => {
    const p = byId.get(h.subject);
    const via = methodWords(h.detail.method as string | null);
    const src = (h.detail.source as string | null) ?? "source not captured";
    return p
      ? `- ${p.name} <${p.email}>, via ${via} / ${src}, ${istTime(p.created_at)}: ${adminLink.user(p.id)}`
      : `- an account since deleted (${h.subject})`;
  });
  const subject = `Sign-ups: ${held.length} since ${w.prev ? istTime(w.prev) : "the last email"} (hourly summary: more than ${SIGNUP_STORM_PER_HOUR} an hour)`;
  const body = [
    `More than ${SIGNUP_STORM_PER_HOUR} people signed up in an hour, so sign-ups come as one email an hour until it calms.`,
    "",
    ...lines,
  ].join("\n");
  if (!(await send(d, to, subject, body))) {
    await putBackPending(
      d.db,
      "signup",
      held.map((h) => h.subject)
    );
    await releaseWindow(d.db, "signup_summary", w.prev);
  }
}

/** After a calm sign-up: if sign-ups are still held from a storm, their summary goes out when its hour is up. */
async function flushSignupsSoon(d: Deps, to: string): Promise<void> {
  const [row] = await q<{ n: number }>(
    d.db,
    sql`SELECT count(*)::int AS n FROM founder_alerts WHERE kind = 'signup' AND state = 'pending'`
  );
  if (Number(row?.n ?? 0) > 0) await flushSignups(d, to);
}

// ---------------------------------------------------------------------------
// 2. Starting balance used up
// ---------------------------------------------------------------------------

/**
 * Users whose used-up-balance alert is settled (sent, sent by another instance, or never theirs): a user at zero is
 * refused on every request, and each refusal would otherwise cost two reads before the claim says "already sent".
 * Per instance; the claim row stays the rule across instances.
 */
const balanceSettled = new Set<string>();

async function onBalanceUsed(d: Deps, to: string, f: FounderFacts["balance_used"]): Promise<void> {
  // Only a user who never paid, on their own balance, at or under zero. Anyone else is not this alert.
  const [acct] = await q<{ balance: number; has_purchased: boolean; granted: number }>(
    d.db,
    sql`SELECT balance_credits AS balance, has_purchased, lifetime_granted_credits AS granted
        FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${f.userId}`
  );
  if (!acct || Number(acct.balance) > 0) return;
  // A purchaser never becomes this alert again (has_purchased stays true): remembered like a settled one.
  if (acct.has_purchased) return void balanceSettled.add(f.userId);
  const u = await userFacts(d.db, f.userId);
  if (!u || u.is_team) return void (u && balanceSettled.add(f.userId));
  const settled = await once(d, to, "balance_used", f.userId, async () => {
    const [use] = await q<{
      chats: number;
      questions: number;
      decks: number;
      files: number;
      spent_usd: string | number;
    }>(
      d.db,
      sql`SELECT
            (SELECT count(*) FROM moe_runs r WHERE r.user_id = ${u.id} AND r.template_source_run_id IS NULL)::int AS chats,
            (SELECT count(*) FROM moe_messages m JOIN moe_runs r ON r.id = m.run_id
              WHERE r.user_id = ${u.id} AND r.template_source_run_id IS NULL AND m.role = 'user')::int AS questions,
            (SELECT count(*) FROM file_jobs j
              WHERE j.user_id = ${u.id} AND j.kind = 'job' AND j.status = 'done' AND j.format = 'pptx')::int AS decks,
            (SELECT count(*) FROM file_jobs j
              WHERE j.user_id = ${u.id} AND j.kind = 'job' AND j.status = 'done' AND j.format <> 'pptx')::int AS files,
            (SELECT COALESCE(sum(customer_cost_usd), 0) FROM metered_usage_events e
              WHERE e.user_id = ${u.id} AND e.billable)::numeric AS spent_usd`
    );
    const on = await q<{ what: string; usd: string | number }>(
      d.db,
      sql`SELECT COALESCE(NULLIF(e.operation, ''), e.tool, 'other') AS what, sum(e.customer_cost_usd) AS usd
          FROM metered_usage_events e
          WHERE e.user_id = ${u.id} AND e.billable
          GROUP BY 1 ORDER BY 2 DESC LIMIT 5`
    );
    const days = Math.max(0, Math.floor((d.now() - new Date(u.created_at).getTime()) / 86_400_000));
    const c = use!;
    const subject = `Starting balance used up: ${oneLine(u.name, 50)}, ${c.questions} questions, ${c.decks} decks in ${days} day${days === 1 ? "" : "s"}`;
    const body = [
      `${u.name} <${u.email}> has used up the starting balance and has never paid. A good one to follow up.`,
      "",
      `Signed up: ${istTime(u.created_at)} (${days} day${days === 1 ? "" : "s"} ago)`,
      `Chats: ${c.chats}; questions asked: ${c.questions}`,
      `Decks made: ${c.decks}; other files made: ${c.files}`,
      `Charged so far: ${usd(Number(c.spent_usd))} (granted so far: ${usd(Number(acct.granted) * DEFAULT_CREDIT_VALUE_USD)})`,
      on.length
        ? `What it went on:\n${on.map((o) => `- ${o.what}: ${usd(Number(o.usd))}`).join("\n")}`
        : "What it went on: no charged usage recorded.",
      `Balance now: ${usd(Number(acct.balance) * DEFAULT_CREDIT_VALUE_USD)}`,
      "",
      `Admin: ${adminLink.user(u.id)}`,
    ].join("\n");
    return { subject, body };
  });
  if (settled) balanceSettled.add(f.userId);
}

// ---------------------------------------------------------------------------
// 3. Payments
// ---------------------------------------------------------------------------

/** A payment's amount in US dollars: as paid, or rupees at the disclosed rate (the admin Payments page's). */
const toUsd = (minor: number, currency: string) =>
  currency === "INR" ? minor / 100 / usdInrRate() : minor / 100;
const asPaid = (minor: number, currency: string) =>
  currency === "INR"
    ? `₹${(minor / 100).toFixed(2)} (${usd(toUsd(minor, currency))} at ${usdInrRate()} to the dollar)`
    : usd(minor / 100);

async function onPayment(d: Deps, to: string, f: FounderFacts["payment"]): Promise<void> {
  await once(d, to, "payment", f.orderId, async () => {
    const [p] = await q<{
      user_id: string;
      amount_minor: number;
      currency: string;
      pack: string | null;
      kind: string;
    }>(
      d.db,
      sql`SELECT user_id, amount_minor, currency, pack, kind FROM payments
          WHERE razorpay_order_id = ${f.orderId} AND status = 'paid'`
    );
    if (!p) return null;
    const u = await userFacts(d.db, p.user_id);
    const paid = await q<{ amount_minor: number; currency: string }>(
      d.db,
      sql`SELECT amount_minor, currency FROM payments WHERE user_id = ${p.user_id} AND status = 'paid'`
    );
    const total = paid.reduce((s, r) => s + toUsd(Number(r.amount_minor), r.currency), 0);
    const first = paid.length <= 1;
    const who = u ? `${u.name}` : "a deleted account";
    const amount = usd(toUsd(Number(p.amount_minor), p.currency));
    const subject = first
      ? `First payment: ${oneLine(who, 60)} paid ${amount}`
      : `Top-up: ${oneLine(who, 60)} paid ${amount} (${usd(total)} to date)`;
    const body = [
      `${u ? `${u.name} <${u.email}>` : who} paid ${asPaid(Number(p.amount_minor), p.currency)}${p.pack ? ` for the ${p.pack} pack` : ""}.`,
      first ? "Their first payment." : `Payment ${paid.length}.`,
      `Total paid to date: ${usd(total)}`,
      "",
      `Admin: ${u ? adminLink.user(u.id) : adminLink.payments()}`,
    ].join("\n");
    return { subject, body };
  });
}

async function onPaymentFailed(
  d: Deps,
  to: string,
  f: FounderFacts["payment_failed"]
): Promise<void> {
  const key = f.paymentId ?? f.orderId;
  if (!key) return;
  await once(d, to, "payment_failed", key, async () => {
    const [p] = f.orderId
      ? await q<{ user_id: string; amount_minor: number; currency: string; pack: string | null }>(
          d.db,
          sql`SELECT user_id, amount_minor, currency, pack FROM payments WHERE razorpay_order_id = ${f.orderId}`
        )
      : [];
    const u = p ? await userFacts(d.db, p.user_id) : null;
    const who = u ? u.name : "someone (no order of ours matched)";
    const amount = p ? usd(toUsd(Number(p.amount_minor), p.currency)) : "an unknown amount";
    return {
      subject: `Payment failed: ${oneLine(who, 60)}, ${amount}`,
      body: [
        `RazorPay reported a failed payment${u ? ` by ${u.name} <${u.email}>` : ""}: ${p ? asPaid(Number(p.amount_minor), p.currency) : amount}${p?.pack ? ` for the ${p.pack} pack` : ""}.`,
        `Reason given: ${f.reason ? oneLine(f.reason, 200) : "none"}`,
        "",
        `Admin: ${u ? adminLink.user(u.id) : adminLink.payments()}`,
      ].join("\n"),
    };
  });
}

// ---------------------------------------------------------------------------
// 4. Feedback
// ---------------------------------------------------------------------------

async function onFeedback(d: Deps, to: string, f: FounderFacts["feedback"]): Promise<void> {
  await once(d, to, "feedback", f.feedbackId, async () => {
    const [fb] = await q<{
      user_id: string;
      text: string;
      page_path: string | null;
      thread_id: string | null;
      has_picture: boolean;
    }>(
      d.db,
      sql`SELECT user_id, text, page_path, thread_id, picture_path IS NOT NULL AS has_picture
          FROM feedback WHERE id = ${f.feedbackId}`
    );
    if (!fb) return null;
    const u = await userFacts(d.db, fb.user_id);
    const who = u ? u.name : "a deleted account";
    return {
      subject: `Feedback from ${oneLine(who, 40)}: “${oneLine(fb.text, 70)}”`,
      body: [
        `${u ? `${u.name} <${u.email}>` : who} wrote:`,
        "",
        fb.text.trim(),
        "",
        `Where: ${fb.page_path ?? "not given"}${fb.thread_id ? ` (about a chat: ${adminLink.run(fb.thread_id)})` : ""}`,
        fb.has_picture ? "A picture is attached (see the admin page)." : "",
        `Reply from: ${adminLink.feedback()}`,
      ]
        .filter((l) => l !== "")
        .join("\n"),
    };
  });
}

// ---------------------------------------------------------------------------
// 5. Hosts out of credit or refusing our key
// ---------------------------------------------------------------------------

const hostCheckedAt = new Map<string, number>();
const hostSeenDown = new Set<string>();
/**
 * A success is checked against the table at once on an instance that saw the host fail, and otherwise at most every
 * HOST_OK_CHECK_MS per host (an UPDATE that matches no row while the host is up): so a recovery is still emailed when
 * the instance that saw the failure has scaled away.
 */
const HOST_OK_CHECK_MS = 10 * 60_000;
const hostOkCheckedAt = new Map<string, number>();
function hostOkDue(host: string): boolean {
  if (hostSeenDown.has(host)) return true;
  const now = deps?.now() ?? Date.now();
  if (now - (hostOkCheckedAt.get(host) ?? 0) < HOST_OK_CHECK_MS) return false;
  hostOkCheckedAt.set(host, now);
  return true;
}

function hostCheckDue(host: string): boolean {
  const now = deps?.now() ?? Date.now();
  hostSeenDown.add(host);
  const at = hostCheckedAt.get(host) ?? 0;
  if (now - at < HOST_CHECK_MS) return false;
  hostCheckedAt.set(host, now);
  return true;
}

const whyWords = (status: number) =>
  status === 402 ? "is out of credit (402)" : `refuses our key (${status})`;

async function onHostDown(d: Deps, to: string, f: FounderFacts["host_down"]): Promise<void> {
  const detail = { status: f.status, model: f.model, fallback: f.fallback };
  // One statement decides: a host not down (or down but last emailed over an hour ago) is claimed and emailed. `since`
  // is the database's clock, like last_sent_at: a fresh episode's `since` equals this statement's now(), so an earlier
  // `since` means the host was already down (the "still failing" email).
  const rows = await q<{
    since: string;
    last_sent_at: string | Date;
    prev_sent_at: string | Date | null;
    was_down: boolean;
  }>(
    d.db,
    sql`INSERT INTO founder_alerts (kind, subject, state, detail, last_sent_at)
        VALUES ('host', ${f.host}, 'down', ${JSON.stringify(detail)}::jsonb || jsonb_build_object('since', now()), now())
        ON CONFLICT (kind, subject) DO UPDATE SET
          prev_sent_at = founder_alerts.last_sent_at,
          last_sent_at = now(),
          detail = ${JSON.stringify(detail)}::jsonb || jsonb_build_object('since',
            CASE WHEN founder_alerts.state = 'down' THEN founder_alerts.detail->'since'
                 ELSE to_jsonb(now()) END),
          state = 'down'
        WHERE founder_alerts.state <> 'down'
           OR founder_alerts.last_sent_at <= now() - (${HOST_REPEAT_MS}::int * interval '1 millisecond')
        RETURNING detail->>'since' AS since, last_sent_at, prev_sent_at,
                  (detail->>'since')::timestamptz < last_sent_at AS was_down`
  );
  if (!rows.length) return;
  const r = rows[0]!;
  const again = r.was_down;
  const affected = f.fallback
    ? `Users: not affected while ${f.fallback} answers; Moe now asks ${f.host} last for a minute at a time.`
    : f.host === "exa"
      ? "Users: affected. Moe has no other search host: it says search is down and answers from what it already has."
      : `Users: affected. ${f.host} was the last host for ${f.model}: calls that reached it failed.`;
  const subject = again
    ? `Still failing: ${f.host} ${whyWords(f.status)}, since ${istTime(r.since)}`
    : `Host ${whyWords(f.status)}: ${f.host}${f.fallback ? `, Moe moved to ${f.fallback}` : ", no fallback"}`;
  const body = [
    `${f.host} ${whyWords(f.status)}${again ? `, and has been failing since ${istTime(r.since)} (${since(r.since, d.now())})` : ""}.`,
    `Model: ${f.model}`,
    `Moe falls back to: ${f.fallback ?? "nothing"}`,
    affected,
    "",
    f.status === 402
      ? `Top up the ${f.host} account. You will get one more email if it is still failing in an hour, and one when it recovers.`
      : `Check the ${f.host} key in Secret Manager. You will get one more email if it is still failing in an hour, and one when it recovers.`,
  ].join("\n");
  if (!(await send(d, to, subject, body)))
    await d.db.execute(
      sql`UPDATE founder_alerts SET last_sent_at = ${r.prev_sent_at ? new Date(r.prev_sent_at).toISOString() : null}::timestamptz
          WHERE kind = 'host' AND subject = ${f.host}`
    );
}

async function onHostOk(d: Deps, to: string, f: FounderFacts["host_ok"]): Promise<void> {
  hostSeenDown.delete(f.host);
  hostCheckedAt.delete(f.host);
  const rows = await q<{ since: string; model: string | null }>(
    d.db,
    sql`UPDATE founder_alerts SET state = 'up', prev_sent_at = last_sent_at, last_sent_at = now()
        WHERE kind = 'host' AND subject = ${f.host} AND state = 'down'
        RETURNING detail->>'since' AS since, detail->>'model' AS model`
  );
  if (!rows.length) return;
  const r = rows[0]!;
  await send(
    d,
    to,
    `Host recovered: ${f.host}, after ${since(r.since, d.now())}`,
    `${f.host} is answering again (failing since ${istTime(r.since)}).${r.model ? `\nLast model seen failing: ${r.model}` : ""}`
  );
}

// ---------------------------------------------------------------------------
// 6. Failed runs
// ---------------------------------------------------------------------------

/**
 * An error as a class or code for the run-failed email, never its message: a host's refusal ("host 402"), a time
 * limit ("timeout"), or the error's own name. Duck-typed on `why` so this module never imports the model client.
 */
export function errorKind(err: unknown): string {
  if (err && typeof err === "object") {
    const why = (err as { why?: unknown }).why;
    if (typeof why === "number" || typeof why === "string") return `host ${why}`;
    const name = (err as { name?: unknown }).name;
    if (name === "TimeoutError") return "timeout";
    if (typeof name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(name)) return name;
  }
  return "unknown";
}

async function onRunFailed(d: Deps, to: string, f: FounderFacts["run_failed"]): Promise<void> {
  const u = await userFacts(d.db, f.userId);
  if (!u || u.is_team) return;
  const detail = {
    userId: f.userId,
    what: oneLine(f.what, 60),
    errorKind: oneLine(f.errorKind, 40),
    runId: f.runId,
    at: new Date(d.now()).toISOString(),
  };
  if (!(await claimOnce(d.db, "run_failed", f.eventId, { state: "pending", detail }))) return;
  await flushRunFailures(d, to);
}

async function flushRunFailures(d: Deps, to: string): Promise<void> {
  const w = await claimWindow(d.db, "run_failed", RUN_FAILED_WINDOW_MS);
  if (!w.claimed) {
    flushLater("run_failed", RUN_FAILED_WINDOW_MS, () =>
      later("run_failed", (dd, tt) => flushRunFailures(dd, tt))
    );
    return;
  }
  const held = await takePending(d.db, "run_failed");
  if (!held.length) {
    await releaseWindow(d.db, "run_failed", w.prev);
    return;
  }
  const ids = [...new Set(held.map((h) => h.detail.userId as string))];
  const people = await q<{ id: string; name: string; email: string }>(
    d.db,
    sql`SELECT id, name, email FROM users WHERE id IN (${sql.join(
      ids.map((i) => sql`${i}::uuid`),
      sql`, `
    )})`
  );
  const byId = new Map(people.map((p) => [p.id, p]));
  const line = (h: (typeof held)[number]) => {
    const p = byId.get(h.detail.userId as string);
    const run = h.detail.runId as string | null;
    return [
      `${p ? `${p.name} <${p.email}>` : "a deleted account"}: ${h.detail.what as string}, ${istTime(h.detail.at as string)}`,
      `  Error: ${(h.detail.errorKind as string | undefined) ?? "unknown"} (the error's text is on the run's admin page)`,
      `  ${run ? `Run ${run}: ${adminLink.run(run)}` : `No chat run (event ${h.subject})`}`,
    ].join("\n");
  };
  const latest = held[held.length - 1]!;
  const latestWho = byId.get(latest.detail.userId as string)?.name ?? "a deleted account";
  const subject =
    held.length === 1
      ? `Run failed: ${oneLine(latestWho, 40)}, ${latest.detail.what as string}: ${(latest.detail.errorKind as string | undefined) ?? "unknown"}`
      : `Runs failed: ${held.length} since ${w.prev ? istTime(w.prev) : "the last email"} (latest: ${oneLine(latestWho, 30)}, ${latest.detail.what as string})`;
  const body = [
    held.length === 1
      ? "A run ended in an error the user saw."
      : `${held.length} runs ended in an error the user saw (at most one of these emails every ${RUN_FAILED_WINDOW_MS / 60_000} minutes).`,
    "",
    ...held.slice(-10).reverse().map(line),
    held.length > 10 ? `\n…and ${held.length - 10} earlier.` : "",
  ]
    .filter((l) => l !== "")
    .join("\n");
  if (!(await send(d, to, subject, body))) {
    await putBackPending(
      d.db,
      "run_failed",
      held.map((h) => h.subject)
    );
    await releaseWindow(d.db, "run_failed", w.prev);
  }
}

// ---------------------------------------------------------------------------
// 7. The daily digest
// ---------------------------------------------------------------------------

/** Yesterday in India time: [00:00 IST yesterday, 00:00 IST today), and its date. */
function istYesterday(now: number): { start: Date; end: Date; day: string } {
  const istMidnight = Math.floor((now + IST_OFFSET_MS) / 86_400_000) * 86_400_000 - IST_OFFSET_MS;
  const start = new Date(istMidnight - 86_400_000);
  return {
    start,
    end: new Date(istMidnight),
    day: new Date(start.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10),
  };
}

const HOSTS: Provider[] = [
  "fireworks",
  "together",
  "anthropic",
  "openai",
  "openrouter",
  "groq",
  "exa",
];

type FounderDigest = {
  day: string;
  signups: { total: number; bySource: { source: string; count: number }[] | null };
  activated: { asked: number; askedNew: number; madeDeck: number };
  paying: {
    users: number;
    firstTime: number;
    revenueUsd: number;
    usdMinor: number;
    inrMinor: number;
  };
  spend: { providerUsd: number; chargedUsd: number; grossMarginPct: number | null };
  expensiveRuns: {
    runId: string;
    userName: string | null;
    providerUsd: number;
    chargedUsd: number;
  }[];
  failedRuns: { chats: number; files: number };
  feedback: number;
  hosts: { host: string; state: string; since: string | null }[];
};

/**
 * The digest's numbers, each from one table and one rule, for yesterday in India time:
 *   - sign-ups: `users.created_at` in the day. By source: not computable until utm/referrer capture lands (null).
 *   - asked a question: distinct owners of a non-template chat with a `moe_messages` row of role 'user' in the day;
 *     `askedNew` = those who also signed up in the day. Made a deck: distinct users with a `file_jobs` job of format
 *     pptx that ended 'done' in the day (`finished_at`).
 *   - paying: `payments` that reached 'paid' dated by when the payment was made (`created_at`, not `updated_at`: a later
 *     change to a paid row, such as a refund note, does not move its revenue to another day), any kind;
 *     distinct payers; `firstTime` = payers with no earlier paid payment. Revenue in US dollars: dollars as paid,
 *     rupees at the disclosed rate (USD_INR_RATE, the admin pages' rate).
 *   - model spend: `metered_usage_events.provider_cost_usd` created in the day (every account, the team's included);
 *     charged: `customer_cost_usd` of the same rows; gross margin = (charged − spend) ÷ charged, on metered usage
 *     only (not cash: the starting balance is charged usage that nobody paid for). Null when nothing was charged.
 *   - most expensive runs: the same rows grouped by `moe_run_id` (rows with none, outside a chat, are left out).
 *   - failed runs: the run-failed alerts' own events (`founder_alerts` kind 'run_failed') recorded in the day, split
 *     into chat turns and file jobs: one source, the same failures the founder was emailed (each failed turn counts,
 *     even in a chat that later worked). Team accounts and a time with the run_failed switch off are not in it.
 *   - feedback: `feedback` rows created in the day.
 *   - hosts: what founder alerts last saw (`founder_alerts` kind 'host'): down since when, or no failure seen.
 */
export async function computeFounderDigest(db: Database, now: number): Promise<FounderDigest> {
  const { start, end, day } = istYesterday(now);
  const s = start.toISOString();
  const e = end.toISOString();
  const [base] = await q<{
    signups: number;
    asked: number;
    asked_new: number;
    made_deck: number;
    payers: number;
    first_time: number;
    usd_minor: string | number;
    inr_minor: string | number;
    provider_usd: string | number;
    charged_usd: string | number;
    failed_chats: number;
    failed_files: number;
    feedback: number;
  }>(
    db,
    sql`WITH paid AS (
          SELECT user_id, amount_minor, currency FROM payments
          WHERE status = 'paid' AND created_at >= ${s}::timestamptz AND created_at < ${e}::timestamptz
        ),
        askers AS (
          SELECT DISTINCT r.user_id FROM moe_runs r JOIN moe_messages m ON m.run_id = r.id
          WHERE r.template_source_run_id IS NULL AND m.role = 'user'
            AND m.created_at >= ${s}::timestamptz AND m.created_at < ${e}::timestamptz
        )
        SELECT
          (SELECT count(*) FROM users u
            WHERE u.created_at::timestamptz >= ${s}::timestamptz AND u.created_at::timestamptz < ${e}::timestamptz)::int AS signups,
          (SELECT count(*) FROM askers)::int AS asked,
          (SELECT count(*) FROM askers a JOIN users u ON u.id = a.user_id
            WHERE u.created_at::timestamptz >= ${s}::timestamptz AND u.created_at::timestamptz < ${e}::timestamptz)::int AS asked_new,
          (SELECT count(DISTINCT j.user_id) FROM file_jobs j
            WHERE j.kind = 'job' AND j.status = 'done' AND j.format = 'pptx'
              AND j.finished_at >= ${s}::timestamptz AND j.finished_at < ${e}::timestamptz)::int AS made_deck,
          (SELECT count(DISTINCT user_id) FROM paid)::int AS payers,
          (SELECT count(DISTINCT p.user_id) FROM paid p WHERE NOT EXISTS (
              SELECT 1 FROM payments o WHERE o.user_id = p.user_id AND o.status = 'paid'
                AND o.created_at < ${s}::timestamptz))::int AS first_time,
          (SELECT COALESCE(sum(amount_minor) FILTER (WHERE currency = 'USD'), 0) FROM paid)::bigint AS usd_minor,
          (SELECT COALESCE(sum(amount_minor) FILTER (WHERE currency = 'INR'), 0) FROM paid)::bigint AS inr_minor,
          (SELECT COALESCE(sum(provider_cost_usd), 0) FROM metered_usage_events
            WHERE created_at >= ${s}::timestamptz AND created_at < ${e}::timestamptz)::numeric AS provider_usd,
          (SELECT COALESCE(sum(customer_cost_usd), 0) FROM metered_usage_events
            WHERE created_at >= ${s}::timestamptz AND created_at < ${e}::timestamptz)::numeric AS charged_usd,
          (SELECT count(*) FROM founder_alerts WHERE kind = 'run_failed'
            AND detail->>'what' LIKE 'Moe turn%'
            AND created_at >= ${s}::timestamptz AND created_at < ${e}::timestamptz)::int AS failed_chats,
          (SELECT count(*) FROM founder_alerts WHERE kind = 'run_failed'
            AND detail->>'what' NOT LIKE 'Moe turn%'
            AND created_at >= ${s}::timestamptz AND created_at < ${e}::timestamptz)::int AS failed_files,
          (SELECT count(*) FROM feedback
            WHERE created_at >= ${s}::timestamptz AND created_at < ${e}::timestamptz)::int AS feedback`
  );
  const runs = await q<{
    run_id: string;
    name: string | null;
    provider_usd: string | number;
    charged_usd: string | number;
  }>(
    db,
    sql`SELECT e.moe_run_id AS run_id, u.name, sum(e.provider_cost_usd) AS provider_usd, sum(e.customer_cost_usd) AS charged_usd
        FROM metered_usage_events e
        LEFT JOIN moe_runs r ON r.id = e.moe_run_id
        LEFT JOIN users u ON u.id = r.user_id
        WHERE e.moe_run_id IS NOT NULL
          AND e.created_at >= ${s}::timestamptz AND e.created_at < ${e}::timestamptz
        GROUP BY e.moe_run_id, u.name
        ORDER BY sum(e.provider_cost_usd) DESC, e.moe_run_id
        LIMIT 5`
  );
  const hostRows = await q<{ subject: string; state: string; since: string | null }>(
    db,
    sql`SELECT subject, state, detail->>'since' AS since FROM founder_alerts WHERE kind = 'host'`
  );
  const seen = new Map(hostRows.map((h) => [h.subject, h]));
  const hosts = HOSTS.filter((h) => providerKey(h) || seen.has(h)).map((h) => {
    const r = seen.get(h);
    return r?.state === "down"
      ? { host: h, state: "down", since: r.since }
      : { host: h, state: r ? "recovered" : "no failure seen", since: null };
  });
  const b = base!;
  const usdMinor = Number(b.usd_minor);
  const inrMinor = Number(b.inr_minor);
  const providerUsd = Number(b.provider_usd);
  const chargedUsd = Number(b.charged_usd);
  return {
    day,
    signups: { total: b.signups, bySource: null },
    activated: { asked: b.asked, askedNew: b.asked_new, madeDeck: b.made_deck },
    paying: {
      users: b.payers,
      firstTime: b.first_time,
      revenueUsd: Number((usdMinor / 100 + inrMinor / 100 / usdInrRate()).toFixed(2)),
      usdMinor,
      inrMinor,
    },
    spend: {
      providerUsd: Number(providerUsd.toFixed(4)),
      chargedUsd: Number(chargedUsd.toFixed(4)),
      grossMarginPct:
        chargedUsd > 0 ? Math.round(((chargedUsd - providerUsd) / chargedUsd) * 1000) / 10 : null,
    },
    expensiveRuns: runs.map((r) => ({
      runId: r.run_id,
      userName: r.name,
      providerUsd: Number(Number(r.provider_usd).toFixed(4)),
      chargedUsd: Number(Number(r.charged_usd).toFixed(4)),
    })),
    failedRuns: { chats: b.failed_chats, files: b.failed_files },
    feedback: b.feedback,
    hosts,
  };
}

function founderDigestMail(g: FounderDigest): { subject: string; body: string } {
  const dayWords = new Date(`${g.day}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const failed = g.failedRuns.chats + g.failedRuns.files;
  const subject = `Daily digest, ${dayWords}: ${g.signups.total} sign-up${g.signups.total === 1 ? "" : "s"}, ${usd(g.paying.revenueUsd)} paid, ${failed} failed run${failed === 1 ? "" : "s"}`;
  const body = [
    `Yesterday, ${dayWords} (00:00 to 24:00 India time).`,
    "",
    `Sign-ups: ${g.signups.total}`,
    `  By source: not available yet (sign-ups do not record their source until utm/referrer capture lands).`,
    `Activated:`,
    `  Asked Moe a question: ${g.activated.asked} people (${g.activated.askedNew} of them signed up yesterday)`,
    `  Made a deck: ${g.activated.madeDeck} people`,
    `Paying: ${g.paying.users} people (${g.paying.firstTime} for the first time)`,
    `  Revenue: ${usd(g.paying.revenueUsd)} (${usd(g.paying.usdMinor / 100)} in dollars${g.paying.inrMinor ? ` + ₹${(g.paying.inrMinor / 100).toFixed(2)} at ${usdInrRate()} to the dollar` : ""})`,
    `Model spend: ${usd(g.spend.providerUsd)} (what we paid hosts, every account)`,
    `  Charged for usage: ${usd(g.spend.chargedUsd)}; gross margin on usage: ${g.spend.grossMarginPct === null ? "n/a (nothing charged)" : `${g.spend.grossMarginPct}%`}`,
    `  (Usage margin, not cash: usage paid from a starting balance counts as charged.)`,
    `Five most expensive chats:`,
    ...(g.expensiveRuns.length
      ? g.expensiveRuns.map(
          (r) =>
            `  ${usd(r.providerUsd)} cost, ${usd(r.chargedUsd)} charged, ${r.userName ?? "unknown"}: ${adminLink.run(r.runId)}`
        )
      : ["  none"]),
    `Failed runs: ${g.failedRuns.chats} chat turns, ${g.failedRuns.files} file jobs (the ones emailed as run failures; team accounts left out)`,
    `Feedback: ${g.feedback} (${adminLink.feedback()})`,
    `Hosts:`,
    ...g.hosts.map((h) =>
      h.state === "down"
        ? `  ${h.host}: DOWN since ${h.since ? istTime(h.since) : "unknown"}`
        : `  ${h.host}: ${h.state}`
    ),
  ].join("\n");
  return { subject, body };
}

/**
 * The digest for yesterday (India time), sent once per day: a second call the same day (a scheduler retry) sends
 * nothing. Returns what it did; throws only on a database error (the route answers 500, so the scheduler retries).
 */
export async function sendFounderDigest(
  db: Database,
  o: { now?: number; send?: Mailer; dryRun?: boolean } = {}
): Promise<{ sent: boolean; reason?: string; digest?: FounderDigest }> {
  const now = o.now ?? Date.now();
  if (!founderAlertOn("digest")) return { sent: false, reason: "switched_off" };
  const digest = await computeFounderDigest(db, now);
  if (o.dryRun) return { sent: false, reason: "dry_run", digest };
  const to = recipient();
  if (!to) return { sent: false, reason: "no_address", digest };
  const d: Deps = { db, send: o.send ?? deps?.send ?? sendMail, now: () => now };
  if (!(await claimOnce(db, "digest", digest.day)))
    return { sent: false, reason: "already_sent", digest };
  const mail = founderDigestMail(digest);
  const sent = await send(d, to, mail.subject, mail.body);
  if (!sent) await unclaim(db, "digest", digest.day);
  return sent ? { sent: true, digest } : { sent: false, reason: "mail_failed", digest };
}
