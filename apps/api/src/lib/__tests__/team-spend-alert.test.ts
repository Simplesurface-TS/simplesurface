// The team-account spend alert against the real tables: a team account over the line today is logged, one under it, a
// paying account over it, and yesterday's spend are not. DB-backed: skipped without DATABASE_URL.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../db/index.js";
import * as schema from "../../db/schema.js";
import {
  DEFAULT_TEAM_DAILY_SPEND_ALERT_USD,
  checkTeamDailySpend,
  teamDailySpendLineUsd,
  utcDayStart,
} from "../team-spend-alert.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe("the daily line", () => {
  it("is $25 unless TEAM_DAILY_SPEND_ALERT_USD says otherwise", () => {
    const prior = process.env.TEAM_DAILY_SPEND_ALERT_USD;
    delete process.env.TEAM_DAILY_SPEND_ALERT_USD;
    expect(teamDailySpendLineUsd()).toBe(DEFAULT_TEAM_DAILY_SPEND_ALERT_USD);
    expect(DEFAULT_TEAM_DAILY_SPEND_ALERT_USD).toBe(25);
    process.env.TEAM_DAILY_SPEND_ALERT_USD = "40";
    expect(teamDailySpendLineUsd()).toBe(40);
    process.env.TEAM_DAILY_SPEND_ALERT_USD = "nonsense";
    expect(teamDailySpendLineUsd()).toBe(25);
    if (prior === undefined) delete process.env.TEAM_DAILY_SPEND_ALERT_USD;
    else process.env.TEAM_DAILY_SPEND_ALERT_USD = prior;
  });

  it("a day runs from 00:00 UTC", () => {
    expect(utcDayStart(Date.parse("2026-10-19T23:59:59Z")).toISOString()).toBe(
      "2026-10-19T00:00:00.000Z"
    );
  });
});

describe.runIf(RUN)("team spend alert", () => {
  const id = (n: number) => `00000000-0000-0000-dddd-0000000003${String(n).padStart(2, "0")}`;
  const teamBig = id(1);
  const teamSmall = id(2);
  const payingBig = id(3);
  const teamYesterday = id(4);
  const teamFlag = id(5);
  const all = [teamBig, teamSmall, payingBig, teamYesterday, teamFlag];
  let client: ReturnType<typeof postgres>;
  let db: Database;

  // `hoursAgo` places the event in the past; `reason` is the free_reason the spend was filed under.
  const spend = (user: string, key: string, usd: number, hoursAgo = 0, reason = "internal") =>
    client`
      INSERT INTO metered_usage_events
        (idempotency_key, user_id, provider, operation, provider_cost_usd, margin_pct, credit_value_usd, billable, free_reason, status, created_at)
      VALUES (${"team-spend-test:" + key}, ${user}, 'together', 'chat', ${usd}, 0.2, 0.01, ${reason === "billable"}, ${reason === "billable" ? null : reason}, 'succeeded', now() - make_interval(hours => ${hoursAgo}))`;

  beforeAll(async () => {
    client = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(client, { schema }) as unknown as Database;
    await client`
      INSERT INTO users (id, email, name, clerk_user_id, role, is_admin) VALUES
        (${teamBig}, 'ts-big@rls.test', 'Team big', 'clerk_u_dddd_1', 'admin', false),
        (${teamSmall}, 'ts-small@rls.test', 'Team small', 'clerk_u_dddd_2', 'admin', false),
        (${payingBig}, 'ts-paying@rls.test', 'Paying', 'clerk_u_dddd_3', 'member', false),
        (${teamYesterday}, 'ts-yday@rls.test', 'Team yesterday', 'clerk_u_dddd_4', 'admin', false),
        (${teamFlag}, 'ts-flag@rls.test', 'Team flag', 'clerk_u_dddd_5', 'member', true)
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    // Chat spend filed `internal` plus file spend filed `no_account` (the trap in launch check A): both count.
    await spend(teamBig, "big-1", 20);
    await spend(teamBig, "big-2", 8, 0, "no_account");
    await spend(teamSmall, "small-1", 24);
    await spend(payingBig, "paying-1", 60, 0, "billable");
    await spend(teamFlag, "flag-1", 30);
    await spend(teamYesterday, "yday-1", 90, 30);
  });

  afterAll(async () => {
    await client`DELETE FROM metered_usage_events WHERE idempotency_key LIKE 'team-spend-test:%'`;
    await client`DELETE FROM users WHERE id IN ${client(all)}`;
    await client.end();
  });

  it("logs each team account over the line, once, with its total, and no one else", async () => {
    const lines: { obj: Record<string, unknown>; msg: string }[] = [];
    const res = await checkTeamDailySpend(db, {
      lineUsd: 25,
      log: { error: (obj, msg) => lines.push({ obj, msg }) },
    });
    const mine = res.over.filter((o) => all.includes(o.userId));
    expect(mine.map((o) => o.userId).sort()).toEqual([teamBig, teamFlag].sort());
    expect(mine.find((o) => o.userId === teamBig)!.usd).toBe(28);
    const logged = lines.filter((l) => [teamBig, teamFlag].includes(l.obj.userId as string));
    expect(logged).toHaveLength(2);
    expect(logged.every((l) => l.msg === "moe.team.daily_spend_over")).toBe(true);
    expect(logged[0]!.obj).toMatchObject({ lineUsd: 25 });
  });

  it("a dry run reports the same and logs nothing", async () => {
    const lines: unknown[] = [];
    const res = await checkTeamDailySpend(db, {
      dryRun: true,
      lineUsd: 25,
      log: { error: (o) => lines.push(o) },
    });
    expect(res.over.some((o) => o.userId === teamBig)).toBe(true);
    expect(lines).toEqual([]);
  });
});
