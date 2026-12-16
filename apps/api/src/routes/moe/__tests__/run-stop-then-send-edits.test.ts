/**
 * Stop, then send at once, while an edit or a filing of the stopped turn is still in flight.
 *
 * Each turn owns the run row by its round id (migration 0127). The answer row already honoured that; the rows a turn
 * writes while it runs did not: an edit_file call (appendEditSent) and a filing of edit_simpledoc or put_in_report
 * (appendFiling) were appended with MAX(seq)+1, so a stopped turn's late write sorted under the next turn's question.
 *
 * Now, once another turn owns the row:
 * - edit_file: nothing is saved and no frame is sent, so the page never changes the file (nothing to undo);
 * - a filing: the simpledoc has already changed, so the filing is stored hidden. It is not in the chat, so nothing
 *   shows under the next question, and its Undo record is kept (findFiling reads hidden rows; the simpledoc's edit
 *   mark and Versions show the change).
 *
 * Real Postgres (the guard is SQL, FOR UPDATE on the run row) and a fake Redis (the cancel key); the real cancel route.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Filing } from "@simplesurface/shared";
import {
  collectSse,
  createHarness,
  type Harness,
  type SseEvent,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import type { runAgentTurn } from "../../../moe-next/run.js";
import { EMPTY_INTERNALS } from "../../../moe-next/filing/engine.js";
import { registerCancelRoute } from "../cancel.js";
import { appendFiling, findFiling, newEditId } from "../file-store.js";
import { loadRunMessages } from "../persistence.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

/** Enough ioredis for the grace coordinator (set/get/del) and the SSE event store's pipeline. */
function makeFakeRedis() {
  const store = new Map<string, string>();
  const pipeline = { xadd: () => pipeline, expire: () => pipeline, exec: async () => [] };
  const redis = {
    async set(key: string, value: string) {
      store.set(key, value);
      return "OK";
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async del(key: string) {
      return store.delete(key) ? 1 : 0;
    },
    multi: () => pipeline,
  };
  return redis as unknown as FastifyInstance["redis"];
}

describe.runIf(RUN)("Moe run — Stop, then send, with an edit or filing in flight", () => {
  const orgId = "00000000-0000-0000-0000-0000000009f1";
  const userId = "00000000-0000-0000-0000-0000000009f2";
  const clerkOrgId = "clerk_9f1";
  const clerkUserId = "clerk_u_9f2";
  const wsId = "00000000-0000-0000-0000-0000000009f3";
  const ctx = { userId, orgId };
  const previousResume = process.env.MOE_SSE_RESUME;

  let harness: Harness;
  let docId = "";
  const calls: TurnInput[] = [];
  /** Released once the follow-up has its question stored: the stopped turn's edit lands only then. */
  let release!: () => void;
  const inFlight = new Promise<void>((r) => (release = r));
  let editResult: { text: string; sent: unknown } | null = null;
  const followUp = fakeTurn({ delayMs: 500 });
  const turn = async (input: TurnInput) => {
    calls.push(input);
    if (calls.length > 1) return followUp(input);
    // The stopped turn: its edit_file call is in flight across Stop and the follow-up (it does not watch the signal).
    await inFlight;
    editResult = (await input.editFile!({
      file: docId,
      ops: [{ op: "replace", before: "Margins fell in Q3.", text: "Margins fell." }],
    })) as typeof editResult;
    const e = new Error("The run was stopped.");
    e.name = "AbortError";
    throw e;
  };

  beforeAll(async () => {
    process.env.MOE_SSE_RESUME = "1";
    harness = await createHarness({
      useRealDb: true,
      redis: makeFakeRedis(),
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn as typeof runAgentTurn },
      routes: (fastify) => registerCancelRoute(fastify),
    });
    const m = harness.migratorClient!;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 9F', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u9f2@rls.test', 'U 9F2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 9F', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
    const [doc] = await m<{ id: string }[]>`
      INSERT INTO documents (workspace_id, title, format, mime_type, uploaded_by, size_bytes, storage_path)
      VALUES (${wsId}, 'Q3 plan.docx', 'docx',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ${userId}, 1000,
              ${`workspaces/${wsId}/q3-plan.docx`})
      RETURNING id`;
    docId = doc!.id;
  });

  afterAll(async () => {
    release?.();
    if (previousResume === undefined) delete process.env.MOE_SSE_RESUME;
    else process.env.MOE_SSE_RESUME = previousResume;
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it(
    "nothing from the stopped turn appears under the new question",
    { timeout: 60_000 },
    async () => {
      const first = harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
        prompt: "Shorten the margins paragraph in Q3 plan.docx",
      });
      let started: SseEvent | undefined;
      while (!started) {
        const r = await first.next();
        if (r.done) throw new Error("turn 1 ended before run:started");
        if (r.value.type === "run:started") started = r.value;
      }
      const runId = String(started.runId);
      const firstRound = String(started.roundId);
      await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 20_000, interval: 20 });
      const firstEvents: SseEvent[] = [];
      const firstDone = (async () => {
        for await (const event of first) firstEvents.push(event);
      })();

      // Stop, then send at once. The follow-up runs to its answer while the stopped turn's edit is still in flight.
      const cancel = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/run/${runId}/cancel`, {
        method: "POST",
        headers: { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId },
      });
      expect(cancel.status).toBe(202);
      const next = await collectSse(
        harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
          prompt: "And what about Q4?",
          sessionId: runId,
        })
      );
      expect(next.some((e) => e.type === "run:completed")).toBe(true);
      const nextRound = String(next.find((e) => e.type === "run:started")!.roundId);
      expect(nextRound).not.toBe(firstRound);

      // Now the stopped turn's edit lands.
      release();
      await vi.waitFor(() => expect(editResult).not.toBeNull(), { timeout: 10_000, interval: 20 });
      await firstDone;

      // edit_file: not sent to the page (the file never changes) and not saved.
      // (Found and checked, then refused only because another turn owns the chat.)
      expect(editResult).toEqual({
        text: "Nothing was changed: this turn was stopped before the edit was sent.",
        sent: null,
      });
      expect(
        firstEvents.some((e) => e.type === "tool_call:completed" && e.name === "edit_file")
      ).toBe(false);
      // The file has stored content, so a copy could have been kept. A stopped edit leaves none behind.
      const preEdit = await harness.migratorClient!<{ id: string }[]>`
        SELECT id FROM documents
        WHERE workspace_id = ${wsId}
          AND deleted_at IS NULL
          AND title LIKE ${"%(before Moe's edit)%"}`;
      expect(preEdit).toHaveLength(0);

      // A filing of the stopped turn (edit_simpledoc, put_in_report) that lands now: the document already changed.
      const filingId = newEditId(runId);
      const filing = {
        id: filingId,
        threadId: runId,
        documentId: docId,
        documentTitle: "Report",
        createdReport: false,
        versionId: null,
        entries: [],
        question: null,
        offPlan: null,
        notAdded: null,
        next: [],
        nudge: null,
        notFiled: null,
        undone: false,
        addedSourceNs: [],
        line: "Tightened a paragraph",
        costUsd: 0,
        createdAt: new Date().toISOString(),
      } as unknown as Filing;
      const stored = await appendFiling(
        harness.fastify.db,
        ctx,
        runId,
        { filing, internals: { ...EMPTY_INTERNALS, edit: { inverse: [] } } },
        { roundId: firstRound, lost: "hide" }
      );
      expect(stored).toMatchObject({ hidden: true });
      // Its Undo record is kept: the filing routes (Undo, the margin hover) still find it.
      expect(await findFiling(harness.fastify.db, ctx, filingId)).toMatchObject({ hidden: true });

      // The chat as it reloads: the stopped turn's question, then the follow-up's question and its answer. No row of
      // the stopped turn sits under the new question.
      const messages = await loadRunMessages(harness.fastify.db, ctx, runId);
      const question = messages.findIndex(
        (m) => m.role === "user" && JSON.stringify(m.segments).includes("And what about Q4?")
      );
      expect(question).toBeGreaterThan(0);
      const after = messages.slice(question + 1);
      expect(after.every((m) => m.toolCalls.every((t) => t.name !== "edit_file"))).toBe(true);
      expect(after.every((m) => m.toolCalls.every((t) => t.name !== "moe_file"))).toBe(true);
      expect(messages.some((m) => m.toolCalls.some((t) => t.name === "edit_file"))).toBe(false);
      // The follow-up still owns the chat; the hidden filing did not move it.
      const [row] = await harness.migratorClient!<{ status: string; round_id: string }[]>`
        SELECT status, round_id FROM moe_runs WHERE id = ${runId}`;
      expect(row).toEqual({ status: "completed", round_id: nextRound });

      // While a turn still owns the chat, its filing is stored in the chat as before.
      const own = await appendFiling(
        harness.fastify.db,
        ctx,
        runId,
        {
          filing: { ...filing, id: newEditId(runId) } as Filing,
          internals: { ...EMPTY_INTERNALS },
        },
        { roundId: nextRound, lost: "hide" }
      );
      expect(own).toMatchObject({ hidden: false });
    }
  );
});
