/**
 * C2: `read offer://…` / `read job://…` read a card or a job of this chat only, against a real Postgres, as the runtime
 * role (RLS on): another chat's card in the same workspace, and another workspace's job, read as not found.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Database } from "../../../db/index.js";
import { artefactReader, dbArtefact } from "../artefact-read.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("C2 reading a card or a job — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-0000000c2a01";
  const ana = "00000000-0000-0000-0000-0000000c2a02";
  const ws = "00000000-0000-0000-0000-0000000c2a03";
  const otherWs = "00000000-0000-0000-0000-0000000c2a04";
  const chat = "00000000-0000-0000-0000-0000000c2a05";
  const otherChat = "00000000-0000-0000-0000-0000000c2a06";
  const otherWsChat = "00000000-0000-0000-0000-0000000c2a07";
  const offer = "00000000-0000-0000-0000-0000000c2a11";
  const otherChatOffer = "00000000-0000-0000-0000-0000000c2a12";
  const job = "00000000-0000-0000-0000-0000000c2a13";
  const otherWsJob = "00000000-0000-0000-0000-0000000c2a14";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let db: Database;

  const detail = (title: string) =>
    JSON.stringify({
      documentTitle: title,
      title,
      outline: [
        { id: "r1", title: "The market grew", from: { answers: [1] }, fromLabel: "From: answer 1" },
      ],
    });

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(runtime) as unknown as Database;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_c2a_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES (${ana}, 'ana@c2a.test', 'Ana Rao', 'clerk_c2a_ana')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${ws}, 'One', ${ana}, ${orgId}), (${otherWs}, 'Two', ${ana}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${ws}, ${ana}, 'owner'), (${otherWs}, ${ana}, 'owner')
      ON CONFLICT DO NOTHING`;
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
        (${chat}, ${ws}, ${ana}, 'chat'), (${otherChat}, ${ws}, ${ana}, 'other chat'),
        (${otherWsChat}, ${otherWs}, ${ana}, 'other workspace chat')
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, detail) VALUES
        (${offer}, 'offer', ${ws}, ${ana}, ${chat}, 'pptx', 'open', ${detail("This chat's deck")}::jsonb),
        (${otherChatOffer}, 'offer', ${ws}, ${ana}, ${otherChat}, 'pptx', 'open', ${detail("Another chat's deck")}::jsonb),
        (${job}, 'job', ${ws}, ${ana}, ${chat}, 'pptx', 'done', '{"title":"This chat''s deck","units":"2 slides"}'::jsonb),
        (${otherWsJob}, 'job', ${otherWs}, ${ana}, ${otherWsChat}, 'pptx', 'done', '{"title":"Elsewhere"}'::jsonb)
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM file_jobs WHERE workspace_id IN (${ws}, ${otherWs})`;
    await migrator`DELETE FROM moe_runs WHERE workspace_id IN (${ws}, ${otherWs})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${ws}, ${otherWs})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${ws}, ${otherWs})`;
    await migrator`DELETE FROM users WHERE id = ${ana}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await runtime.end();
  });

  const read = () =>
    artefactReader(dbArtefact(db, { userId: ana, orgId }, { workspaceId: ws, threadId: chat }));
  const notFound = /^No card or file job of this chat has that address/;

  it("reads this chat's card and job", async () => {
    expect(await read()(`offer://${offer}`)).toContain(`Card offer://${offer} (open, not started)`);
    expect(await read()(`job://${job}`)).toContain(`File job job://${job} (made)`);
  });

  it("another chat's card, even in this workspace, reads as not found", async () => {
    expect(await read()(`offer://${otherChatOffer}`)).toMatch(notFound);
  });

  it("another workspace's job reads as not found", async () => {
    expect(await read()(`job://${otherWsJob}`)).toMatch(notFound);
  });
});
