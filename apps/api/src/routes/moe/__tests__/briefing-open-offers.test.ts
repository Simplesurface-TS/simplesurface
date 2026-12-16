// Launch blocker A-2: the chat shows a file offer until it is started, declined or replaced by a newer offer, and
// Moe's briefing names the same offers, so Moe never sends the analyst to a button that is gone. Real Postgres
// (skipped without DATABASE_URL).
import "dotenv/config";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Database } from "../../../db/index.js";
import { gatherBriefing } from "../briefing.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("the briefing's open file offers", () => {
  const orgId = "00000000-0000-0000-0000-0000000a2f01";
  const userId = "00000000-0000-0000-0000-0000000a2f02";
  const wsId = "00000000-0000-0000-0000-0000000a2f03";
  const runId = "00000000-0000-0000-0000-0000000a2f04";
  const older = "00000000-0000-0000-0000-0000000a2f05";
  const newer = "00000000-0000-0000-0000-0000000a2f06";

  let runtime: ReturnType<typeof postgres>;
  let migrator: ReturnType<typeof postgres>;
  let db: Database;

  const briefing = () =>
    gatherBriefing(
      { db } as unknown as FastifyInstance,
      { authUser: { id: userId, activeOrgId: orgId } } as unknown as FastifyRequest,
      { workspaceId: wsId, threadId: runId, messages: [], facts: null }
    );
  const offerRow = (id: string, format: string, title: string, minutesAgo: number) => migrator`
    INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, detail, created_at)
    VALUES (${id}, 'offer', ${wsId}, ${userId}, ${runId}, ${format}, 'open',
            ${JSON.stringify({ documentTitle: title })}::jsonb, now() - make_interval(mins => ${minutesAgo}))`;

  beforeAll(async () => {
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    db = drizzle(runtime) as unknown as Database;
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, 'clerk_a2f01', 'Offers Org', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES (${userId}, 'a2f@offers.test', 'Offers', 'clerk_u_a2f02')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'Offers WS', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  beforeEach(async () => {
    await migrator`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, model_id, status)
      VALUES (${runId}, ${wsId}, ${userId}, 'Offers chat', 'claude-sonnet-5', 'completed')`;
  });

  afterAll(async () => {
    if (!migrator) return;
    await migrator`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await runtime.end();
    await migrator.end();
  });

  it("reads the canvas as closed when the app says nothing (canvas.ts canvasIsOpen, the drawing's own rule)", async () => {
    expect((await briefing()).canvas.open).toBe(false);
  });

  it("names an open offer still under its answer", async () => {
    await offerRow(older, "pptx", "Coffee pods", 5);
    expect((await briefing()).openOffers?.map((o) => o.title)).toEqual(["Coffee pods"]);
  });

  it("leaves out an older offer a newer one replaced", async () => {
    await offerRow(older, "pptx", "Coffee pods", 5);
    await offerRow(newer, "xlsx", "Pod prices", 1);
    expect((await briefing()).openOffers?.map((o) => o.title)).toEqual(["Pod prices"]);
  });

  it("names none once the newest offer was started, even with an older one still open", async () => {
    await offerRow(older, "pptx", "Coffee pods", 5);
    await offerRow(newer, "xlsx", "Pod prices", 1);
    await migrator`UPDATE file_jobs SET status = 'started' WHERE id = ${newer}`;
    expect((await briefing()).openOffers ?? []).toEqual([]);
  });
});
