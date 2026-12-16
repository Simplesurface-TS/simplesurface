/**
 * Founder alerts (lib/founder-alerts.ts), against the real schema (migration 0146):
 *   - each alert sends once and not twice (sign-up, used-up balance, payment, failed payment, feedback, host, run);
 *   - more than 10 sign-ups in an hour switches to one hourly summary;
 *   - failed runs: one email per 15 minutes, the next one with the count;
 *   - a host still failing an hour later is emailed again, and once when it recovers;
 *   - a mail failure (or a database failure) never reaches the caller, and gives the claim back;
 *   - a Bench switch off sends nothing and writes nothing; no address sends nothing;
 *   - the digest's numbers match a seeded day.
 *
 * DB-backed (CI's db-tests job; skips without DATABASE_URL). Writes through the migrator (BYPASSRLS), as adminDb does.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../db/index.js";
import {
  __resetFounderAlertsForTests,
  alertFounder,
  computeFounderDigest,
  errorKind,
  founderAlertsSettled,
  initFounderAlerts,
  sendFounderDigest,
} from "../founder-alerts.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../moe-content/store.js";
import type { sendMail } from "../mail.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

type Sent = { to: string; subject: string; text: string };

describe.runIf(RUN)("founder alerts", () => {
  const m = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
  const db = drizzle(m) as unknown as Database;
  const tag = `fa_${Math.random().toString(36).slice(2, 10)}`;
  const users: string[] = [];
  const orgId = randomUUID();
  const workspaceId = randomUUID();
  const runs: string[] = [];

  let sent: Sent[] = [];
  let mailOk = true;
  // Each test runs in its own far-off hour, so sign-ups made by other suites never count in its "last hour".
  let testHour = 0;
  let clock = Date.now();
  const mailer: typeof sendMail = async (msg) => {
    if (!mailOk) return { sent: false, reason: "refused", status: 500 };
    sent.push({ to: msg.to, subject: msg.subject, text: msg.text });
    return { sent: true, id: "test" };
  };
  const savedEnv = { to: process.env.FOUNDER_ALERT_EMAIL, rate: process.env.USD_INR_RATE };

  async function user(
    name: string,
    createdAt?: Date,
    o: { admin?: boolean } = {}
  ): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await m`INSERT INTO users (id, email, name, clerk_user_id, created_at, is_admin)
      VALUES (${id}, ${`${tag}_${users.length}@test.local`}, ${name}, ${`clerk_${tag}_${users.length}`},
              ${(createdAt ?? new Date(clock)).toISOString()}::timestamptz, ${o.admin ?? false})`;
    return id;
  }
  async function run(userId: string, o: { status?: string; last?: Date } = {}): Promise<string> {
    const id = randomUUID();
    runs.push(id);
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status, last_message_at)
      VALUES (${id}, ${workspaceId}, ${userId}, 'chat', ${o.status ?? "completed"},
              ${(o.last ?? new Date()).toISOString()}::timestamptz)`;
    return id;
  }
  const settle = async () => {
    await founderAlertsSettled();
  };

  beforeAll(async () => {
    const owner = await user("Workspace Owner");
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${`org_${tag}`}, 'FA Org', true)`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${workspaceId}, 'FA WS', ${owner}, ${orgId})`;
  });

  beforeEach(async () => {
    sent = [];
    mailOk = true;
    clock = Date.UTC(2033, 0, 1) + ++testHour * 2 * 60 * 60_000;
    process.env.FOUNDER_ALERT_EMAIL = "founder@test.local";
    delete process.env.USD_INR_RATE;
    __resetFounderAlertsForTests();
    initFounderAlerts({ db, send: mailer, now: () => clock });
    setSnapshot(EMPTY_SNAPSHOT);
    await m`DELETE FROM founder_alerts WHERE kind = 'window'`;
  });

  afterEach(async () => {
    await settle();
    __resetFounderAlertsForTests();
    setSnapshot(EMPTY_SNAPSHOT);
  });

  afterAll(async () => {
    process.env.FOUNDER_ALERT_EMAIL = savedEnv.to;
    if (savedEnv.rate === undefined) delete process.env.USD_INR_RATE;
    else process.env.USD_INR_RATE = savedEnv.rate;
    await m`DELETE FROM founder_alerts WHERE subject LIKE ${`%${tag}%`} OR kind = 'window'
      OR subject IN ${m(users.length ? users : [""])}
      OR detail->>'userId' IN ${m(users)}`;
    await m`DELETE FROM feedback WHERE user_id IN ${m(users)}`;
    await m`DELETE FROM metered_usage_events WHERE user_id IN ${m(users)}`;
    await m`DELETE FROM payments WHERE user_id IN ${m(users)}`;
    await m`DELETE FROM credit_accounts WHERE owner_id IN ${m(users)}`;
    await m`DELETE FROM file_jobs WHERE workspace_id = ${workspaceId}`;
    await m`DELETE FROM moe_messages WHERE run_id IN ${m(runs.length ? runs : [randomUUID()])}`;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${workspaceId}`;
    await m`DELETE FROM workspaces WHERE id = ${workspaceId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await m`DELETE FROM users WHERE id IN ${m(users)}`;
    await m.end();
  });

  it("a sign-up sends one email, not two, with how they signed up", async () => {
    const id = await user("Asha Rao");
    alertFounder("signup", { userId: id, signUpMethod: "oauth_google" });
    alertFounder("signup", { userId: id, signUpMethod: "oauth_google" });
    await settle();
    alertFounder("signup", { userId: id, signUpMethod: "oauth_google" });
    await settle();
    const mine = sent.filter((s) => s.subject.includes("Asha Rao"));
    expect(mine).toHaveLength(1);
    expect(mine[0]!.to).toBe("founder@test.local");
    expect(mine[0]!.subject).toBe("New sign-up: Asha Rao, via Google");
    expect(mine[0]!.text).toContain(`/admin/users/${id}`);
    expect(mine[0]!.text).toContain("Source: not captured yet");
  });

  it("more than 10 sign-ups in an hour switch to one hourly summary", async () => {
    // A far-off hour, so other suites' sign-ups never count in it.
    const base = Date.UTC(2031, 5, 1, 10, 0);
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      clock = base + i * 60_000;
      const id = await user(`Storm ${i} ${tag}`, new Date(clock));
      ids.push(id);
      alertFounder("signup", { userId: id, signUpMethod: "email" });
      await settle();
    }
    const single = sent.filter((s) => s.subject.startsWith("New sign-up: Storm"));
    const summaries = sent.filter((s) => s.subject.startsWith("Sign-ups:"));
    // The first 10 one by one; the 11th tips it into a summary (sent at once: the window was free); the 12th is held.
    expect(single).toHaveLength(10);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.text).toContain(`Storm 10 ${tag}`);
    const held =
      await m`SELECT subject FROM founder_alerts WHERE kind = 'signup' AND state = 'pending'`;
    expect(held.map((r) => r.subject)).toEqual([ids[11]]);

    // An hour on, the held sign-up goes out in the next summary, once.
    await m`UPDATE founder_alerts SET last_sent_at = now() - interval '61 minutes'
      WHERE kind = 'window' AND subject = 'signup_summary'`;
    clock = base + 13 * 60_000;
    const late = await user(`Storm 12 ${tag}`, new Date(clock));
    alertFounder("signup", { userId: late, signUpMethod: "email" });
    await settle();
    const second = sent.filter((s) => s.subject.startsWith("Sign-ups:"));
    expect(second).toHaveLength(2);
    expect(second[1]!.text).toContain(`Storm 11 ${tag}`);
    expect(second[1]!.text).toContain(`Storm 12 ${tag}`);
    expect(sent.filter((s) => s.subject.startsWith("New sign-up: Storm"))).toHaveLength(10);

    // Calm again (two hours later, one sign-up in the hour): one email per sign-up.
    clock = base + 3 * 60 * 60_000;
    const calm = await user(`Calm ${tag}`, new Date(clock));
    alertFounder("signup", { userId: calm });
    await settle();
    expect(sent.filter((s) => s.subject.startsWith(`New sign-up: Calm ${tag}`))).toHaveLength(1);
  });

  it("starting balance used up: once per user, only for one who never paid", async () => {
    const lead = await user("Lead Person");
    await m`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits, lifetime_granted_credits, has_purchased)
      VALUES ('user', ${lead}, 'payg', 0, 20, false)`;
    const r = await run(lead);
    await m`INSERT INTO moe_messages (run_id, role, sequence_num) VALUES (${r}, 'user', 1), (${r}, 'user', 2)`;
    await m`INSERT INTO file_jobs (kind, workspace_id, user_id, thread_id, format, status)
      VALUES ('job', ${workspaceId}, ${lead}, ${r}, 'pptx', 'done')`;
    await m`INSERT INTO metered_usage_events (idempotency_key, user_id, provider, operation, provider_cost_usd,
        customer_cost_usd, margin_pct, credit_value_usd, status, billable)
      VALUES (${`${tag}:lead1`}, ${lead}, 'together', 'files.pptx', 1.2, 1.5, 25, 0.1, 'succeeded', true),
             (${`${tag}:lead2`}, ${lead}, 'together', 'llm.chat', 0.4, 0.5, 25, 0.1, 'succeeded', true)`;
    const payer = await user("Paying Person");
    await m`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits, has_purchased)
      VALUES ('user', ${payer}, 'payg', 0, true)`;

    alertFounder("balance_used", { userId: lead });
    alertFounder("balance_used", { userId: lead });
    alertFounder("balance_used", { userId: payer });
    await settle();
    alertFounder("balance_used", { userId: lead });
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe(
      "Starting balance used up: Lead Person, 2 questions, 1 decks in 0 days"
    );
    expect(sent[0]!.text).toContain("Charged so far: $2.00");
    expect(sent[0]!.text).toContain("- files.pptx: $1.50");
    expect(sent[0]!.text).toContain(`/admin/users/${lead}`);
  });

  it("a user at zero who was already emailed costs no database reads on later refusals", async () => {
    const lead = await user("Zero Again");
    await m`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits, has_purchased)
      VALUES ('user', ${lead}, 'payg', 0, false)`;
    let reads = 0;
    const counting = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "execute")
          return (...args: unknown[]) => {
            reads++;
            return (target.execute as (...a: unknown[]) => unknown).apply(target, args);
          };
        return Reflect.get(target, prop, receiver);
      },
    });
    initFounderAlerts({ db: counting, send: mailer, now: () => clock });
    alertFounder("balance_used", { userId: lead });
    await settle();
    expect(sent).toHaveLength(1);
    const after = reads;
    for (let i = 0; i < 5; i++) alertFounder("balance_used", { userId: lead });
    await settle();
    expect(reads).toBe(after);
    expect(sent).toHaveLength(1);
  });

  it("payments: first payment, then a top-up with the total to date; a failed payment once", async () => {
    const buyer = await user("Buyer One");
    const [acct] = await m`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${buyer}, 'payg', 100) RETURNING id`;
    const o1 = `order_${tag}_1`;
    const o2 = `order_${tag}_2`;
    await m`INSERT INTO payments (user_id, account_id, kind, pack, credits, amount_minor, currency, status, razorpay_order_id)
      VALUES (${buyer}, ${acct!.id}, 'topup', 'small', 50, 500, 'USD', 'paid', ${o1})`;
    alertFounder("payment", { orderId: o1 });
    alertFounder("payment", { orderId: o1 });
    await settle();
    await m`INSERT INTO payments (user_id, account_id, kind, pack, credits, amount_minor, currency, status, razorpay_order_id)
      VALUES (${buyer}, ${acct!.id}, 'topup', 'large', 100, 83000, 'INR', 'paid', ${o2})`;
    alertFounder("payment", { orderId: o2 });
    await settle();
    expect(sent.map((s) => s.subject)).toEqual([
      "First payment: Buyer One paid $5.00",
      "Top-up: Buyer One paid $10.00 ($15.00 to date)",
    ]);

    const o3 = `order_${tag}_3`;
    await m`INSERT INTO payments (user_id, account_id, kind, credits, amount_minor, currency, status, razorpay_order_id)
      VALUES (${buyer}, ${acct!.id}, 'topup', 50, 500, 'USD', 'created', ${o3})`;
    alertFounder("payment_failed", {
      orderId: o3,
      paymentId: `pay_${tag}`,
      reason: "Card declined",
    });
    alertFounder("payment_failed", {
      orderId: o3,
      paymentId: `pay_${tag}`,
      reason: "Card declined",
    });
    await settle();
    expect(sent).toHaveLength(3);
    expect(sent[2]!.subject).toBe("Payment failed: Buyer One, $5.00");
    expect(sent[2]!.text).toContain("Card declined");
  });

  it("feedback: every entry once, with the text, where, and the admin link", async () => {
    const id = await user("Fee Dback");
    const fb = randomUUID();
    await m`INSERT INTO feedback (id, user_id, text, page_path) VALUES (${fb}, ${id}, 'The deck export is slow.', '/workspace/x')`;
    alertFounder("feedback", { feedbackId: fb });
    alertFounder("feedback", { feedbackId: fb });
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe("Feedback from Fee Dback: “The deck export is slow.”");
    expect(sent[0]!.text).toContain("Where: /workspace/x");
    expect(sent[0]!.text).toContain("/admin/feedback");
  });

  it("a host: once on the first 402, again only an hour later if still failing, once when it recovers", async () => {
    const host = `host_${tag}`;
    const down = { host, status: 402, model: "DeepSeek V4", fallback: "openrouter" };
    alertFounder("host_down", down);
    await settle();
    clock += 61_000; // past this instance's one-minute check
    alertFounder("host_down", down);
    await settle();
    expect(sent.map((s) => s.subject)).toEqual([
      `Host is out of credit (402): ${host}, Moe moved to openrouter`,
    ]);
    expect(sent[0]!.text).toContain("Users: not affected while openrouter answers");

    await m`UPDATE founder_alerts SET last_sent_at = now() - interval '61 minutes' WHERE kind = 'host' AND subject = ${host}`;
    clock += 61_000;
    alertFounder("host_down", down);
    await settle();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.subject).toMatch(
      new RegExp(`^Still failing: ${host} is out of credit \\(402\\), since `)
    );

    alertFounder("host_ok", { host });
    await settle();
    alertFounder("host_ok", { host });
    await settle();
    expect(sent).toHaveLength(3);
    expect(sent[2]!.subject).toMatch(new RegExp(`^Host recovered: ${host}, after `));
  });

  it("failed runs: the first at once, the next held, then one email with the count", async () => {
    const id = await user("Run Failer");
    const r = await run(id, { status: "errored" });
    // The call sites pass errorKind(err): a class or code, never the text (which can quote the model's answer).
    const errors = [
      Object.assign(new Error("Together 402: out of credit"), { why: 402 }),
      Object.assign(new Error("Unexpected token in JSON: the market reached USD 4.2bn"), {
        name: "SyntaxError",
      }),
      Object.assign(new Error("took too long"), { name: "TimeoutError" }),
    ];
    const fail = (n: number) =>
      alertFounder("run_failed", {
        userId: id,
        what: "Moe turn",
        errorKind: errorKind(errors[n - 1]),
        runId: r,
        eventId: `${r}@${n}`,
      });
    fail(1);
    fail(1);
    await settle();
    fail(2);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe("Run failed: Run Failer, Moe turn: host 402");
    expect(sent[0]!.text).toContain(`/admin/runs/${r}`);
    expect(sent[0]!.text).not.toContain("out of credit");

    await m`UPDATE founder_alerts SET last_sent_at = now() - interval '16 minutes' WHERE kind = 'window' AND subject = 'run_failed'`;
    fail(3);
    await settle();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.subject).toMatch(/^Runs failed: 2 since /);
    expect(sent[1]!.text).toContain("Error: SyntaxError");
    expect(sent[1]!.text).toContain("Error: timeout");
    expect(sent[1]!.text).not.toContain("USD 4.2bn");
  });

  it("a team account's failed run is not emailed", async () => {
    const id = await user("Team Member", undefined, { admin: true });
    alertFounder("run_failed", {
      userId: id,
      what: "Moe turn",
      errorKind: "Error",
      runId: null,
      eventId: `team-${tag}`,
    });
    await settle();
    expect(sent).toHaveLength(0);
  });

  it("a mail failure never reaches the caller, and the event can be sent next time", async () => {
    const id = await user("Mail Fails");
    mailOk = false;
    expect(() => alertFounder("signup", { userId: id })).not.toThrow();
    await settle();
    expect(sent).toHaveLength(0);
    expect(
      await m`SELECT 1 FROM founder_alerts WHERE kind = 'signup' AND subject = ${id}`
    ).toHaveLength(0);
    mailOk = true;
    alertFounder("signup", { userId: id });
    await settle();
    expect(sent).toHaveLength(1);
  });

  it("returns at once: a mailer that never answers, or a database that throws, does not hold or fail the caller", async () => {
    const id = await user("Slow Mail");
    let release: () => void = () => {};
    initFounderAlerts({
      db,
      send: () =>
        new Promise((r) => {
          release = () => r({ sent: true, id: null });
        }),
      now: () => clock,
    });
    const t0 = Date.now();
    const out = alertFounder("signup", { userId: id });
    expect(out).toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(50);
    // Let the reads finish, then answer the mail.
    await new Promise((r) => setTimeout(r, 300));
    release();
    await settle();

    const broken = {
      execute: () => Promise.reject(new Error("db down")),
    } as unknown as Database;
    initFounderAlerts({ db: broken, send: mailer, now: () => clock });
    expect(() => alertFounder("feedback", { feedbackId: randomUUID() })).not.toThrow();
    await settle();
    expect(sent).toHaveLength(0);
  });

  it("a Bench switch off sends nothing and writes nothing; no address sends nothing", async () => {
    const id = await user("Switched Off");
    const fb = randomUUID();
    await m`INSERT INTO feedback (id, user_id, text) VALUES (${fb}, ${id}, 'hello')`;
    setSnapshot({
      version: 1,
      values: new Map<string, unknown>([["setting:founder_alerts.feedback", 0]]),
      hashes: new Map([["setting:founder_alerts.feedback", "off"]]),
    });
    alertFounder("feedback", { feedbackId: fb });
    await settle();
    expect(sent).toHaveLength(0);
    expect(await m`SELECT 1 FROM founder_alerts WHERE subject = ${fb}`).toHaveLength(0);

    setSnapshot(EMPTY_SNAPSHOT);
    delete process.env.FOUNDER_ALERT_EMAIL;
    alertFounder("feedback", { feedbackId: fb });
    await settle();
    expect(sent).toHaveLength(0);
    expect(await m`SELECT 1 FROM founder_alerts WHERE subject = ${fb}`).toHaveLength(0);
  });

  describe("the daily digest", () => {
    // 08:30 IST on 2 Jan 2030: the digest is for 1 Jan 2030, India time = [31 Dec 18:30Z, 1 Jan 18:30Z).
    const NOW = Date.UTC(2030, 0, 2, 3, 0);
    const at = (iso: string) => new Date(iso);
    let r1 = "";
    let r2 = "";

    beforeAll(async () => {
      const a = await user(`Digest A ${tag}`, at("2030-01-01T05:00:00Z"));
      const b = await user(`Digest B ${tag}`, at("2029-12-01T05:00:00Z"));
      await user(`Digest C ${tag}`, at("2030-01-01T10:00:00Z"));
      await user(`Digest late ${tag}`, at("2030-01-01T19:00:00Z")); // 00:30 IST on the 2nd: not yesterday
      r1 = await run(a, { last: at("2030-01-01T06:00:00Z") });
      r2 = await run(b, { last: at("2030-01-01T07:00:00Z") });
      await run(b, { status: "errored", last: at("2030-01-01T08:00:00Z") });
      await run(b, { status: "errored", last: at("2030-01-02T08:00:00Z") }); // today: not counted
      await m`INSERT INTO moe_messages (run_id, role, sequence_num, created_at) VALUES
        (${r1}, 'user', 1, '2030-01-01T06:00:00Z'), (${r1}, 'assistant', 2, '2030-01-01T06:01:00Z'),
        (${r2}, 'user', 1, '2030-01-01T07:00:00Z'), (${r2}, 'user', 2, '2030-01-01T07:05:00Z')`;
      await m`INSERT INTO file_jobs (kind, workspace_id, user_id, thread_id, format, status, finished_at) VALUES
        ('job', ${workspaceId}, ${a}, ${r1}, 'pptx', 'done', '2030-01-01T06:30:00Z'),
        ('job', ${workspaceId}, ${a}, ${r1}, 'docx', 'failed', '2030-01-01T06:40:00Z')`;
      const [acA] =
        await m`INSERT INTO credit_accounts (owner_type, owner_id, plan) VALUES ('user', ${a}, 'payg') RETURNING id`;
      const [acB] =
        await m`INSERT INTO credit_accounts (owner_type, owner_id, plan) VALUES ('user', ${b}, 'payg') RETURNING id`;
      await m`INSERT INTO payments (user_id, account_id, kind, credits, amount_minor, currency, status, razorpay_order_id, created_at, updated_at) VALUES
        (${a}, ${acA!.id}, 'topup', 100, 1000, 'USD', 'paid', ${`dg_${tag}_1`}, '2030-01-01T06:10:00Z', '2030-01-03T06:10:00Z'),
        (${b}, ${acB!.id}, 'topup', 100, 83000, 'INR', 'paid', ${`dg_${tag}_2`}, '2030-01-01T07:10:00Z', '2030-01-01T07:10:00Z'),
        (${b}, ${acB!.id}, 'topup', 100, 500, 'USD', 'paid', ${`dg_${tag}_3`}, '2029-12-05T07:10:00Z', '2029-12-05T07:10:00Z'),
        (${b}, ${acB!.id}, 'topup', 100, 900, 'USD', 'failed', ${`dg_${tag}_4`}, '2030-01-01T07:20:00Z', '2030-01-01T07:20:00Z')`;
      await m`INSERT INTO metered_usage_events (idempotency_key, user_id, moe_run_id, provider, operation,
          provider_cost_usd, customer_cost_usd, margin_pct, credit_value_usd, status, billable, created_at) VALUES
        (${`${tag}:d1`}, ${a}, ${r1}, 'together', 'llm.chat', 1.0, 1.5, 25, 0.1, 'succeeded', true, '2030-01-01T06:00:00Z'),
        (${`${tag}:d2`}, ${b}, ${r2}, 'together', 'llm.chat', 0.5, 0.6, 25, 0.1, 'succeeded', true, '2030-01-01T07:00:00Z'),
        (${`${tag}:d3`}, ${b}, NULL, 'exa', 'search', 0.2, 0.25, 25, 0.1, 'succeeded', true, '2030-01-01T07:30:00Z'),
        (${`${tag}:d4`}, ${b}, ${r2}, 'together', 'llm.chat', 9.0, 9.0, 25, 0.1, 'succeeded', true, '2030-01-02T07:30:00Z')`;
      await m`INSERT INTO founder_alerts (kind, subject, state, detail, created_at) VALUES
        ('run_failed', ${`dg_${tag}_f1`}, 'sent', ${JSON.stringify({ userId: b, what: "Moe turn" })}::jsonb, '2030-01-01T08:00:00Z'),
        ('run_failed', ${`dg_${tag}_f2`}, 'sent', ${JSON.stringify({ userId: b, what: "Moe turn (ran out of time)" })}::jsonb, '2030-01-01T09:00:00Z'),
        ('run_failed', ${`dg_${tag}_f3`}, 'sent', ${JSON.stringify({ userId: a, what: "docx file job" })}::jsonb, '2030-01-01T06:40:00Z'),
        ('run_failed', ${`dg_${tag}_f4`}, 'sent', ${JSON.stringify({ userId: b, what: "Moe turn" })}::jsonb, '2030-01-02T08:00:00Z')`;
      await m`INSERT INTO feedback (user_id, text, created_at) VALUES
        (${a}, 'one', '2030-01-01T06:00:00Z'), (${b}, 'two', '2030-01-01T12:00:00Z'), (${b}, 'three', '2030-01-02T12:00:00Z')`;
    });

    it("computes each number from its own table for yesterday, India time", async () => {
      const g = await computeFounderDigest(db, NOW);
      expect(g.day).toBe("2030-01-01");
      expect(g.signups).toEqual({ total: 2, bySource: null });
      expect(g.activated).toEqual({ asked: 2, askedNew: 1, madeDeck: 1 });
      expect(g.paying).toEqual({
        users: 2,
        firstTime: 1,
        revenueUsd: 20,
        usdMinor: 1000,
        inrMinor: 83000,
      });
      expect(g.spend).toEqual({ providerUsd: 1.7, chargedUsd: 2.35, grossMarginPct: 27.7 });
      expect(g.expensiveRuns.map((r) => [r.runId, r.providerUsd, r.chargedUsd])).toEqual([
        [r1, 1, 1.5],
        [r2, 0.5, 0.6],
      ]);
      expect(g.expensiveRuns[0]!.userName).toBe(`Digest A ${tag}`);
      // From the run-failed alerts' rows: two failed turns (one chat failed twice) and one file job; the 2nd is today.
      expect(g.failedRuns).toEqual({ chats: 2, files: 1 });
      expect(g.feedback).toBe(2);
    });

    it("sends once a day, and says what it left out", async () => {
      await m`DELETE FROM founder_alerts WHERE kind = 'digest' AND subject = '2030-01-01'`;
      const first = await sendFounderDigest(db, { now: NOW, send: mailer });
      const again = await sendFounderDigest(db, { now: NOW, send: mailer });
      expect(first.sent).toBe(true);
      expect(again).toMatchObject({ sent: false, reason: "already_sent" });
      expect(sent).toHaveLength(1);
      expect(sent[0]!.subject).toBe(
        "Daily digest, Tue 1 Jan: 2 sign-ups, $20.00 paid, 3 failed runs"
      );
      expect(sent[0]!.text).toContain("By source: not available yet");
      expect(sent[0]!.text).toContain("gross margin on usage: 27.7%");
      await m`DELETE FROM founder_alerts WHERE kind = 'digest' AND subject = '2030-01-01'`;
    });

    it("sends nothing with its switch off", async () => {
      setSnapshot({
        version: 1,
        values: new Map<string, unknown>([["setting:founder_alerts.digest", 0]]),
        hashes: new Map([["setting:founder_alerts.digest", "off"]]),
      });
      expect(await sendFounderDigest(db, { now: NOW, send: mailer })).toEqual({
        sent: false,
        reason: "switched_off",
      });
      expect(sent).toHaveLength(0);
    });
  });
});
