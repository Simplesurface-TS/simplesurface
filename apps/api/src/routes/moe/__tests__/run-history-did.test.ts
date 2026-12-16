/**
 * H2 through the chat shell (real database, scripted turn and voice): a turn's ledger is saved on its answer, or on
 * the done line of a turn that failed before one, and the next turn's history says what it did. A Retry of a failed
 * turn sees what that attempt did, and keeps it once the attempt's done line is gone. The next turn hears the earlier
 * turns too. The history reads Moe's own words, not the voice's re-flow.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LedgerDraft } from "@simplesurface/shared";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import { HostError } from "../../../moe-next/llm.js";
import type { runAgentTurn } from "../../../moe-next/run.js";
import { drawnLine } from "../../../moe-next/image.js";
import { toolLines } from "../../../moe-next/tools.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

const TABLE: LedgerDraft = {
  tool: "place_on_canvas",
  outcome: "done",
  what: 'table "Peers"',
  kind: "table",
  ids: { block: "b1" },
  onCanvas: true,
  landed: true,
};
const PICTURE: LedgerDraft = {
  tool: "generate_image",
  outcome: "done",
  what: "image",
  kind: "image",
  ids: { image: "img-1" },
  onCanvas: false,
  landed: true,
};
const PLACED = toolLines.landed({ placed: ["table"], changed: [] });
const REFLOWED = "REFLOWED BY THE VOICE";

const hostsDown = () => new HostError("fireworks 404: Model not found", false);

/** Scripted by the question: what each run's acting calls did (as run.ts appends them), then its answer or failure. */
function scripted() {
  const answer = fakeTurn();
  const calls: TurnInput[] = [];
  /** A "Place, then fail" question fails once (its first attempt); a Retry of it answers. */
  const failed = new Set<string>();
  const run = async (input: TurnInput) => {
    calls.push(input);
    const q = input.question;
    const did = (d: LedgerDraft) => input.ledger?.append(d, input.pass ?? "first");
    if (q.includes("Place and draw")) {
      did(TABLE);
      did(PICTURE);
    }
    if (q.includes("Place, then fail") && !failed.has(q)) {
      failed.add(q);
      did(TABLE);
      throw hostsDown();
    }
    return answer(input);
  };
  return Object.assign(run as typeof runAgentTurn, { calls });
}

describe.runIf(RUN)("Moe run — what earlier turns did (H2)", () => {
  const orgId = "00000000-0000-0000-0000-0000000048a1";
  const userId = "00000000-0000-0000-0000-0000000048a2";
  const clerkOrgId = "clerk_48a1";
  const clerkUserId = "clerk_u_48a2";
  const wsId = "00000000-0000-0000-0000-0000000048a3";

  let harness: Harness;
  const turn = scripted();
  let reflow = false;

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: {
        runTurn: turn,
        voice: {
          round: async () => ({ line: null, call: null }),
          answer: async () => ({ text: reflow ? REFLOWED : null, call: null }),
        },
      },
    });
    const m = harness.migratorClient!;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 48A', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u48a2@rls.test', 'U 48A2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 48A', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  const send = (prompt: string, more: Record<string, unknown> = {}) =>
    collectSse(harness.injectSseStream(`/workspaces/${wsId}/moe/run`, { prompt, ...more }));
  const runIdOf = (events: Awaited<ReturnType<typeof send>>) =>
    (events.find((e) => e.type === "run:started") as unknown as { runId: string }).runId;
  const ledgersOf = async (runId: string) => {
    const rows = await harness.migratorClient!<
      { tool_calls: { name: string; output: unknown }[] }[]
    >`
      SELECT tool_calls FROM moe_messages WHERE run_id = ${runId} AND role = 'assistant'
      ORDER BY sequence_num`;
    return rows.flatMap((r) =>
      r.tool_calls.filter((t) => t.name === "moe_ledger").map((t) => t.output)
    );
  };
  const lastInput = () => turn.calls.at(-1)!;

  it(
    "two turns after placing and drawing, the history says both",
    { timeout: 60_000 },
    async () => {
      const first = await send("Place and draw the peers.");
      const runId = runIdOf(first);
      expect(await ledgersOf(runId)).toEqual([
        expect.objectContaining({
          ended: "answered",
          entries: [
            expect.objectContaining({ tool: "place_on_canvas" }),
            expect.objectContaining({ tool: "generate_image" }),
          ],
        }),
      ]);
      await send("Did you draw anything?", { sessionId: runId });
      const history = lastInput().history ?? [];
      expect(history[1]!.text).toMatch(
        new RegExp(`^\\[Moe did: ${PLACED}; ${drawnLine(false)}\\]`.replace(/[()]/g, "\\$&"))
      );
    }
  );

  it(
    "a turn that failed after placing, with no prose: saved, and the next turn reads what had landed",
    { timeout: 60_000 },
    async () => {
      const first = await send("Place, then fail, please.");
      const runId = runIdOf(first);
      expect(first.some((e) => e.type === "run:errored")).toBe(true);
      expect(await ledgersOf(runId)).toEqual([
        expect.objectContaining({ ended: "failed", entries: [expect.objectContaining(TABLE)] }),
      ]);
      // A new question (not a Retry): the failed turn is in its history as what it had done.
      await send("What is on the canvas now?", { sessionId: runId });
      const texts = (lastInput().history ?? []).map((m) => m.text);
      expect(texts).toContain(`[This turn failed before the answer. By then Moe had: ${PLACED}]`);
    }
  );

  it(
    "a Retry of a failed turn sees what the attempt did, and keeps it after the attempt's line goes",
    { timeout: 60_000 },
    async () => {
      const prompt = "Place, then fail, again.";
      const first = await send(prompt);
      const runId = runIdOf(first);
      expect(first.some((e) => e.type === "run:errored")).toBe(true);
      const retry = await send(prompt, { sessionId: runId, retry: true });
      expect(retry.some((e) => e.type === "run:completed")).toBe(true);
      const history = lastInput().history ?? [];
      expect(history.map((m) => m.text)).toEqual([
        prompt,
        `[This turn failed before the answer. By then Moe had: ${PLACED}]`,
      ]);
      const rows = await harness.migratorClient!<{ role: string }[]>`
        SELECT role FROM moe_messages WHERE run_id = ${runId} ORDER BY sequence_num`;
      expect(rows.map((r) => r.role)).toEqual(["user", "assistant"]);
      expect(await ledgersOf(runId)).toEqual([
        expect.objectContaining({ ended: "answered", entries: [expect.objectContaining(TABLE)] }),
      ]);
    }
  );

  it(
    "the next turn reads Moe's own words, not the voice's re-flow",
    { timeout: 60_000 },
    async () => {
      reflow = true;
      const first = await send("EV share by market?");
      reflow = false;
      const runId = runIdOf(first);
      // The re-flow is what the analyst was shown (before run:completed, never after: 12 Nov).
      expect(
        first.some(
          (e) =>
            e.type === "text" && String((e as { content?: unknown }).content).includes(REFLOWED)
        )
      ).toBe(true);
      expect(first.some((e) => e.type === "answer:reflowed")).toBe(false);
      await send("And in 2023?", { sessionId: runId });
      const answer = (lastInput().history ?? [])[1]!.text;
      expect(answer).not.toContain(REFLOWED);
      expect(answer.length).toBeGreaterThan(0);
    }
  );
});
