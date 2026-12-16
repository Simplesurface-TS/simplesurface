// An eval arm's document (evals.ts armDocument) from the turn's filing records: the last filing wins per part, a part
// the turn added and then removed is not there, a part added and then changed stays "added", only the last report's
// parts are kept, and the parts are cut to the cap. DB-backed: skipped without DATABASE_URL.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { FilingPartSnapshot } from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import * as schema from "../../db/schema.js";
import { armDocument } from "../evals.js";

const URL_ = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
const RUN = typeof URL_ === "string" && URL_.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("armDocument", () => {
  const id = (k: number) => `00000000-0000-0000-dddd-0000000003${String(k).padStart(2, "0")}`;
  const orgId = id(1);
  const userId = id(2);
  const ws = id(3);
  let client: ReturnType<typeof postgres>;
  let db: Database;

  beforeAll(async () => {
    client = postgres(URL_!, { max: 2, idle_timeout: 5 });
    db = drizzle(client, { schema }) as unknown as Database;
    await client`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_dddd_03', 'Org arm doc')
                 ON CONFLICT (clerk_org_id) DO NOTHING`;
    await client`INSERT INTO users (id, email, name, clerk_user_id)
                 VALUES (${userId}, 'armdoc@rls.test', 'Arm', 'clerk_u_dddd_03') ON CONFLICT (clerk_user_id) DO NOTHING`;
    await client`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${ws}, 'bench eval aaaaaaaa draft 0', ${userId}, ${orgId})
                 ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await client`DELETE FROM moe_run_steps WHERE workspace_id = ${ws}`;
    await client`DELETE FROM moe_runs WHERE workspace_id = ${ws}`;
    await client`DELETE FROM workspaces WHERE id = ${ws}`;
    await client`DELETE FROM users WHERE id = ${userId}`;
    await client`DELETE FROM orgs WHERE id = ${orgId}`;
    await client.end();
  });

  const part = (
    sid: string,
    number: string,
    change: FilingPartSnapshot["change"],
    after: string | null
  ): FilingPartSnapshot => ({ sid, number, title: `Part ${number}`, change, before: null, after });

  /** A chat whose turn made these filings, oldest first: each one's document and parts. */
  async function turnWith(filings: Array<{ documentId: string; parts: FilingPartSnapshot[] }>) {
    const run = randomUUID();
    const round = randomUUID();
    await client`INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${run}, ${ws}, ${userId}, 'arm')`;
    for (const [i, f] of filings.entries()) {
      const rec = randomUUID();
      const header = {
        record: {
          scope: "filing",
          jobId: `fil-${run}-0000000${i}`,
          parentJobId: null,
          forRoundId: round,
          messageId: null,
        },
      };
      const ids = (c: string) => f.parts.filter((p) => p.change === c).map((p) => p.sid);
      const parts = {
        documentId: f.documentId,
        added: ids("added"),
        changed: ids("changed"),
        removed: ids("removed"),
        blocks: 1,
      };
      await client`
        INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, input, output)
        VALUES (${run}, ${rec}, ${ws}, 1, 'note', 'record', now() + make_interval(secs => ${i}),
                ${JSON.stringify(header)}::jsonb, null),
               (${run}, ${rec}, ${ws}, 2, 'report', 'filing.parts', now() + make_interval(secs => ${i}),
                null, ${JSON.stringify({ parts, toolResult: { documentId: f.documentId, parts: f.parts } })}::jsonb)`;
    }
    return { run, round };
  }

  it("keeps a part added then changed as added, drops one added then removed, orders by number", async () => {
    const d = randomUUID();
    const t = await turnWith([
      {
        documentId: d,
        parts: [
          part("x", "3", "added", "## Part 3\n\nfirst"),
          part("y", "4", "added", "## Part 4"),
          part("b", "2", "changed", "## Part 2\n\nmore"),
        ],
      },
      {
        documentId: d,
        parts: [part("x", "3", "changed", "## Part 3\n\nsecond"), part("y", "4", "removed", null)],
      },
    ]);
    const doc = await armDocument(db, t.run, t.round);
    expect(doc).toEqual({
      documentId: d,
      filingIds: [`fil-${t.run}-00000000`, `fil-${t.run}-00000001`],
      parts: [
        {
          sid: "b",
          number: "2",
          title: "Part 2",
          change: "changed",
          markdown: "## Part 2\n\nmore",
        },
        {
          sid: "x",
          number: "3",
          title: "Part 3",
          change: "added",
          markdown: "## Part 3\n\nsecond",
        },
      ],
    });
  });

  it("a turn that filed into two reports keeps the last report's parts only", async () => {
    const first = randomUUID();
    const last = randomUUID();
    const t = await turnWith([
      { documentId: first, parts: [part("a", "1", "added", "## Part 1\n\nold report")] },
      { documentId: last, parts: [part("a", "1", "changed", "## Part 1\n\nnew report")] },
    ]);
    const doc = await armDocument(db, t.run, t.round);
    expect(doc!.documentId).toBe(last);
    expect(doc!.filingIds).toEqual([`fil-${t.run}-00000001`]);
    expect(doc!.parts.map((p) => p.markdown)).toEqual(["## Part 1\n\nnew report"]);
  });

  it("cuts long parts to the cap, head and tail kept; null when nothing was filed", async () => {
    const d = randomUUID();
    const long = `START ${"word ".repeat(2_000)}END`;
    const t = await turnWith([
      { documentId: d, parts: [part("a", "1", "added", long), part("b", "2", "added", "short")] },
    ]);
    const doc = await armDocument(db, t.run, t.round, 1_000);
    const a = doc!.parts[0]!.markdown!;
    expect(a).toContain("START");
    expect(a).toContain("END");
    expect(a).toMatch(/characters cut/);
    // What the short part leaves goes to the long one.
    expect(a.length).toBeGreaterThan(900);
    expect(doc!.parts[1]!.markdown).toBe("short");
    expect(doc!.cutChars).toBeGreaterThan(9_000);

    const none = await turnWith([]);
    expect(await armDocument(db, none.run, none.round)).toBeNull();
  });
});
