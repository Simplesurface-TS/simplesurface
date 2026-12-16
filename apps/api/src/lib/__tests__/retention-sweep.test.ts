// The daily retention sweep against the real tables: a chat deleted more than 30 days ago is purged with its rows and
// its file jobs' bucket objects; a recent delete and a live chat are kept; the turn record past its 90 days goes; a bucket
// failure keeps the chat for the next night. DB-backed: skipped without DATABASE_URL.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../db/index.js";
import * as schema from "../../db/schema.js";
import { runRetentionSweep } from "../retention-sweep.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("retention sweep", () => {
  const id = (n: number) => `00000000-0000-0000-cccc-0000000002${String(n).padStart(2, "0")}`;
  const orgId = id(1);
  const userId = id(2);
  const wsId = id(3);
  const oldChat = id(4);
  const recentChat = id(5);
  const liveChat = id(6);
  const stuckChat = id(7);
  const oldJob = id(8);
  const stuckJob = id(9);
  const oldRound = id(10);
  const newRound = id(11);
  const liveOldThumbs = id(12);
  const liveNewThumbs = id(13);
  const oldEval = id(14);
  const newEval = id(15);

  let client: ReturnType<typeof postgres>;
  let db: Database;

  const count = async (table: string, col: string, value: string): Promise<number> =>
    (await client.unsafe(`SELECT count(*)::int AS n FROM ${table} WHERE ${col} = $1`, [value]))[0]!
      .n as number;

  beforeAll(async () => {
    client = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(client, { schema }) as unknown as Database;
    await client`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_cccc_c1', 'Org retention')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await client`
      INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, 'retention@rls.test', 'Retention', 'clerk_u_cccc_c2')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await client`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'retention', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await client`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, deleted_at) VALUES
        (${oldChat}, ${wsId}, ${userId}, 'deleted 31 days ago', now() - interval '31 days'),
        (${recentChat}, ${wsId}, ${userId}, 'deleted 5 days ago', now() - interval '5 days'),
        (${liveChat}, ${wsId}, ${userId}, 'live', NULL),
        (${stuckChat}, ${wsId}, ${userId}, 'deleted 40 days ago, bucket down', now() - interval '40 days')
      ON CONFLICT (id) DO NOTHING`;
    for (const chat of [oldChat, recentChat, liveChat, stuckChat]) {
      await client`
        INSERT INTO moe_messages (run_id, role, sequence_num)
        VALUES (${chat}, 'user', 1)
        ON CONFLICT DO NOTHING`;
      await client`
        INSERT INTO moe_sources (workspace_id, session_id, source_id, url, title)
        VALUES (${wsId}, ${chat}, 'S1', 'https://example.com/a', 'A') ON CONFLICT DO NOTHING`;
      await client`
        INSERT INTO moe_citations (workspace_id, session_id, source_id, artifact_type, artifact_id)
        VALUES (${wsId}, ${chat}, 'S1', 'moe_message', ${chat}) ON CONFLICT DO NOTHING`;
      await client`
        INSERT INTO moe_source_figures (workspace_id, session_id, source_id, extractor, state)
        VALUES (${wsId}, ${chat}, 'S1', 1, 'full') ON CONFLICT DO NOTHING`;
    }
    await client`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status)
      VALUES (${oldJob}, 'job', ${wsId}, ${userId}, ${oldChat}, 'pptx', 'done'),
             (${stuckJob}, 'job', ${wsId}, ${userId}, ${stuckChat}, 'pptx', 'done')
      ON CONFLICT (id) DO NOTHING`;
    // The bench's thumbnails: the old chat's job has a fresh cache (goes with the chat); a live chat's job has one
    // past 90 days (reaped) and another fresh one (kept).
    await client`
      UPDATE file_jobs SET detail = ${JSON.stringify({
        benchThumbs: { dir: `workspaces/${wsId}/1-old.pptx.thumbs/`, at: new Date().toISOString() },
        benchRenders: {
          dir: `workspaces/${wsId}/1-old.pptx.renders/1600x900/`,
          at: new Date().toISOString(),
        },
      })}::jsonb WHERE id = ${oldJob}`;
    await client`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, detail)
      VALUES (${liveOldThumbs}, 'job', ${wsId}, ${userId}, ${liveChat}, 'pptx', 'done',
              ${JSON.stringify({
                previewPath: "p.json",
                benchThumbs: {
                  dir: `workspaces/${wsId}/2-aged.pptx.thumbs/`,
                  at: new Date(Date.now() - 91 * 86_400_000).toISOString(),
                },
                benchRenders: {
                  dir: `workspaces/${wsId}/2-aged.pptx.renders/1600x900/`,
                  at: new Date(Date.now() - 91 * 86_400_000).toISOString(),
                },
              })}::jsonb),
             (${liveNewThumbs}, 'job', ${wsId}, ${userId}, ${liveChat}, 'pptx', 'done',
              ${JSON.stringify({
                benchThumbs: {
                  dir: `workspaces/${wsId}/3-new.pptx.thumbs/`,
                  at: new Date().toISOString(),
                },
                benchRenders: {
                  dir: `workspaces/${wsId}/3-new.pptx.renders/1600x900/`,
                  at: new Date().toISOString(),
                },
              })}::jsonb)
      ON CONFLICT (id) DO NOTHING`;
    // Eval arm documents: an eval past 90 days loses them, a fresh one keeps them.
    await client`
      INSERT INTO moe_content_evals (id, created_by, draft_hash, live_version, mode, cap_usd, status, plan, results, created_at)
      VALUES (${oldEval}, ${userId}, 'h', 0, 'both', 1, 'done', '[]'::jsonb,
              ${JSON.stringify([
                { arm: "draft", reply: "r", document: { parts: [] } },
                { arm: "live", reply: "l" },
              ])}::jsonb,
              now() - interval '91 days'),
             (${newEval}, ${userId}, 'h', 0, 'both', 1, 'done', '[]'::jsonb,
              ${JSON.stringify([{ arm: "draft", reply: "r", document: { parts: [] } }])}::jsonb, now())
      ON CONFLICT (id) DO NOTHING`;
    await client`
      INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, created_at)
      VALUES (${liveChat}, ${oldRound}, ${wsId}, 1, 'note', 'stale', now(), now() - interval '91 days'),
             (${liveChat}, ${newRound}, ${wsId}, 1, 'note', 'fresh', now(), now())`;
  });

  afterAll(async () => {
    await client`DELETE FROM moe_content_evals WHERE id IN (${oldEval}, ${newEval})`;
    await client`DELETE FROM moe_sources WHERE workspace_id = ${wsId}`;
    await client`DELETE FROM moe_citations WHERE workspace_id = ${wsId}`;
    await client`DELETE FROM moe_source_figures WHERE workspace_id = ${wsId}`;
    await client`DELETE FROM workspaces WHERE id = ${wsId}`;
    await client`DELETE FROM users WHERE id = ${userId}`;
    await client`DELETE FROM orgs WHERE id = ${orgId}`;
    await client.end();
  });

  it("a dry run counts what would go and removes nothing", async () => {
    const res = await runRetentionSweep(db, { dryRun: true });
    expect(res).toMatchObject({ dryRun: true });
    if (!res.dryRun) throw new Error("unreachable");
    expect(res.chatsToPurge).toBeGreaterThanOrEqual(2);
    expect(res.stepsPastRetention).toBeGreaterThanOrEqual(1);
    expect(await count("moe_runs", "id", oldChat)).toBe(1);
  });

  it("purges a chat deleted over 30 days ago with its rows and its file jobs' bucket objects; keeps the rest", async () => {
    const deleted: string[] = [];
    const res = await runRetentionSweep(
      db,
      { dryRun: false },
      {
        deleteObjectsByPrefix: async (prefix) => {
          // The stuck chat's bucket is down; the old chat's is fine.
          if (prefix.includes(stuckJob)) throw new Error("bucket down");
          deleted.push(prefix);
        },
      }
    );
    if (res.dryRun) throw new Error("unreachable");
    expect(res.chatsPurged).toBeGreaterThanOrEqual(1);
    expect(res.chatsRetained).toBeGreaterThanOrEqual(1);
    expect(res.stepsRemoved).toBeGreaterThanOrEqual(1);

    // The old chat: gone, with its messages, sources, citations, figures and file job, and its bucket prefix.
    expect(deleted).toContain(`workspaces/${wsId}/file-jobs/${oldJob}/`);
    for (const [table, col] of [
      ["moe_runs", "id"],
      ["moe_messages", "run_id"],
      ["moe_sources", "session_id"],
      ["moe_citations", "session_id"],
      ["moe_source_figures", "session_id"],
      ["file_jobs", "thread_id"],
    ] as const)
      expect(await count(table, col, oldChat), `${table} of the old chat`).toBe(0);

    // A recent delete and a live chat are untouched.
    for (const chat of [recentChat, liveChat]) {
      expect(await count("moe_runs", "id", chat)).toBe(1);
      expect(await count("moe_messages", "run_id", chat)).toBe(1);
      expect(await count("moe_sources", "session_id", chat)).toBe(1);
    }

    // A chat whose bucket delete failed stays whole for the next night.
    expect(await count("moe_runs", "id", stuckChat)).toBe(1);
    expect(await count("moe_sources", "session_id", stuckChat)).toBe(1);
    expect(await count("file_jobs", "thread_id", stuckChat)).toBe(1);

    // The bench's thumbnails: the purged chat's go with it; past 90 days they go and the job's note is cleared.
    expect(deleted).toContain(`workspaces/${wsId}/1-old.pptx.thumbs/`);
    expect(deleted).toContain(`workspaces/${wsId}/2-aged.pptx.thumbs/`);
    expect(deleted).not.toContain(`workspaces/${wsId}/3-new.pptx.thumbs/`);
    expect(res.thumbsRemoved).toBeGreaterThanOrEqual(1);
    // The score-size renders follow the same rules: with the chat, and after 90 days (the note cleared).
    expect(deleted).toContain(`workspaces/${wsId}/1-old.pptx.renders/1600x900/`);
    expect(deleted).toContain(`workspaces/${wsId}/2-aged.pptx.renders/1600x900/`);
    expect(deleted).not.toContain(`workspaces/${wsId}/3-new.pptx.renders/1600x900/`);
    expect(res.rendersRemoved).toBeGreaterThanOrEqual(1);
    const [aged] = await client`SELECT detail FROM file_jobs WHERE id = ${liveOldThumbs}`;
    expect(aged!.detail).toEqual({ previewPath: "p.json" });
    const [fresh] = await client`SELECT detail FROM file_jobs WHERE id = ${liveNewThumbs}`;
    expect(fresh!.detail).toHaveProperty("benchThumbs");
    expect(fresh!.detail).toHaveProperty("benchRenders");

    // Eval arm documents follow the 90 days; the rest of the row stays.
    expect(res.evalDocumentsRemoved).toBeGreaterThanOrEqual(1);
    const [oldE] = await client`SELECT results FROM moe_content_evals WHERE id = ${oldEval}`;
    expect(oldE!.results).toEqual([
      { arm: "draft", reply: "r" },
      { arm: "live", reply: "l" },
    ]);
    const [newE] = await client`SELECT results FROM moe_content_evals WHERE id = ${newEval}`;
    expect(newE!.results[0]).toHaveProperty("document");

    // The turn record: the row past 90 days went, the fresh one stays.
    expect(await count("moe_run_steps", "round_id", oldRound)).toBe(0);
    expect(await count("moe_run_steps", "round_id", newRound)).toBe(1);
  });

  it("the next night, with the bucket back, the stuck chat goes too", async () => {
    const res = await runRetentionSweep(
      db,
      { dryRun: false },
      { deleteObjectsByPrefix: async () => {} }
    );
    if (res.dryRun) throw new Error("unreachable");
    expect(res.chatsRetained).toBe(0);
    expect(await count("moe_runs", "id", stuckChat)).toBe(0);
    expect(await count("moe_runs", "id", liveChat)).toBe(1);
  });
});
