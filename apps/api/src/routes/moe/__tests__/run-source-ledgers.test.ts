/**
 * Wave 1 batch 1: the figure ledgers of a turn's sources, end to end through the orchestrator (DB-backed).
 *
 *   - they are saved before the turn is done (not fire-and-forget), and a source with no figure still has its row, which
 *     carries the passages Moe was shown (`head.shown`);
 *   - a follow-up turn reads the passages shown whatever the extractor's version, rebuilds a stale ledger from the stored
 *     page, and saves it so the next turn finds it.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXTRACTOR_VERSION } from "@simplesurface/shared/figures";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe run — the figure ledgers of a turn's sources", () => {
  const orgId = "00000000-0000-0000-0000-0000000009c1";
  const userId = "00000000-0000-0000-0000-0000000009c2";
  const clerkOrgId = "clerk_9c1";
  const clerkUserId = "clerk_u_9c2";
  const wsId = "00000000-0000-0000-0000-0000000009c3";
  const docId = "00000000-0000-0000-0000-0000000009c4";

  let harness: Harness;
  const turn = fakeTurn({
    urls: ["https://example.com/ledger-a", "https://example.com/ledger-b"],
    files: [
      {
        name: "notes.txt",
        documentId: docId,
        passages: ["The note says nothing that can be counted."],
      },
    ],
  });

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn },
    });
    const m = harness.migratorClient!;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 9C', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u9c2@rls.test', 'U 9C2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 9C', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DROP TRIGGER IF EXISTS slow_figures_9c ON moe_source_figures`;
    await m`DROP FUNCTION IF EXISTS slow_figures_9c()`;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it("saves the ledgers before the turn is done, a source with no figure included", async () => {
    const m = harness.migratorClient!;
    // Each save takes a moment: a save left running behind the answer would still be missing when the turn ends.
    await m`
      CREATE OR REPLACE FUNCTION slow_figures_9c() RETURNS trigger AS $f$
      BEGIN PERFORM pg_sleep(0.6); RETURN NEW; END $f$ LANGUAGE plpgsql`;
    await m`
      CREATE TRIGGER slow_figures_9c BEFORE INSERT ON moe_source_figures
      FOR EACH ROW EXECUTE FUNCTION slow_figures_9c()`;
    let runId: string;
    try {
      const events = await collectSse(
        harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
          prompt: "What was EV market share in 2024?",
        })
      );
      expect(events.some((e) => e.type === "run:completed")).toBe(true);
      runId = (events.find((e) => e.type === "run:started") as unknown as { runId: string }).runId;
      const rows = (await m`
        SELECT source_id, head, jsonb_array_length(figures) AS n
        FROM moe_source_figures WHERE session_id = ${runId} ORDER BY source_id`) as unknown as {
        source_id: string;
        head: { shown?: string[] };
        n: number;
      }[];
      expect(rows.map((r) => r.source_id)).toEqual(["s1", "s2"]);
      expect(rows[0]!.n).toBeGreaterThan(0);
      // The note has no figure, and its row still carries the passage Moe was shown.
      expect(rows[1]!.n).toBe(0);
      expect(rows[1]!.head.shown).toEqual(["The note says nothing that can be counted."]);
    } finally {
      await m`DROP TRIGGER IF EXISTS slow_figures_9c ON moe_source_figures`;
    }
  });

  it("a follow-up reads the passages shown whatever the extractor's version, and rebuilds the ledger from the page", async () => {
    const m = harness.migratorClient!;
    const first = await collectSse(
      harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
        prompt: "EV market share, again?",
      })
    );
    const runId = (first.find((e) => e.type === "run:started") as unknown as { runId: string })
      .runId;
    const shown = ["The passage as Moe was shown it."];
    // The ledger of s1 is from an older extractor; the page itself is stored whole.
    await m`
      UPDATE moe_source_figures
      SET extractor = 0, figures = '[]'::jsonb, head = ${JSON.stringify({ shown })}::jsonb
      WHERE session_id = ${runId} AND source_id = 's1'`;
    await m`
      UPDATE moe_sources
      SET body_text = 'Page 1: Battery-electric vehicles reached 18% of new-car sales in 2024.', read_status = 'full'
      WHERE session_id = ${runId} AND source_id = 's1'`;
    const before = turn.calls.length;
    const second = await collectSse(
      harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
        prompt: "Break that down by region.",
        sessionId: runId,
      })
    );
    expect(second.some((e) => e.type === "run:completed")).toBe(true);
    const earlier = turn.calls[before]!.earlierSources!;
    const a = earlier.find((e) => e.url.startsWith("https://example.com/ledger"))!;
    // The old ledger's passages, not the page split into paragraphs.
    expect(a.passages).toEqual(shown);
    // Its figures were read again from the stored page, under the current extractor, with the passages kept.
    expect(a.figures).toMatchObject({
      extractor: EXTRACTOR_VERSION,
      state: "full",
      head: { shown },
    });
    expect(a.figures!.figures.map((f) => f.value)).toContain(18);
    // And saved, so the next turn finds it.
    const [row] = (await m`
      SELECT extractor, jsonb_array_length(figures) AS n, head
      FROM moe_source_figures WHERE session_id = ${runId} AND source_id = 's1'`) as unknown as {
      extractor: number;
      n: number;
      head: { shown?: string[] };
    }[];
    expect(row!.extractor).toBe(EXTRACTOR_VERSION);
    expect(row!.n).toBeGreaterThan(0);
    expect(row!.head.shown).toEqual(shown);
  });
});
