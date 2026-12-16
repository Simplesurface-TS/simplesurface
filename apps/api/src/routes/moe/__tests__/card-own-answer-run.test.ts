/**
 * A card made in a turn names the answer that turn writes (5 Nov, decks d1 t1, d5 t2, d3 t3), in the chat shell (stub
 * DB, scripted turn and voice, the card read stubbed at the turnCards seam). The rows the answer leaves without material
 * never start a model round: once the answer is stored, the turn's cards are kept as Start reads them, and that is all.
 * The flag is on the card, never a line under the answer.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import type { ChatVoice } from "../../../moe-next/voice.js";
import type { runAgentTurn } from "../../../moe-next/run.js";
import type { RowLeft } from "../../../lib/file-jobs.js";
import type * as FilesModule from "../files.js";
import type { TurnCards } from "../files.js";

const OFFER_ID = "c71e0000-0000-4000-8000-00000000d5a2";

// make_file's offer, as the database would place it: a new card under this answer.
vi.mock("../files.js", async (orig) => {
  const real = await orig<typeof FilesModule>();
  return {
    ...real,
    makeFileOffer: async () => ({
      offerId: OFFER_ID,
      format: "pptx",
      documentTitle: "Cold chain",
      title: "Cold chain",
      status: "open",
      units: "slides",
      quoteUsd: 0.5,
      credits: 50,
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      alternatives: [],
      blocked: null,
      balanceUsd: null,
      jobId: null,
      toCome: 1,
      outline: [
        {
          id: "r1",
          title: "Market size",
          from: { answerParts: [{ answer: 1, part: "Market size" }] },
          fromLabel: "From: this answer’s “Market size”",
        },
        {
          id: "r2",
          title: "Growth",
          from: { answerParts: [{ answer: 1, part: "Growth" }] },
          fromLabel: "From: this answer’s “Growth”",
        },
      ],
    }),
  };
});

const QUESTION = "Make me a 5-slide deck on the Indian cold-chain logistics market";
const OUTLINE_ONLY = "Here is the outline. Say go and I'll write each part.";
const quiet = { round: async () => ({ line: null, call: null }) } satisfies Partial<ChatVoice>;

describe("Moe run — card rows that name what the turn's answer does not hold", () => {
  const harnesses: Harness[] = [];
  afterAll(async () => {
    for (const h of harnesses) await h.close();
  });

  async function setup(leftAtEnd: RowLeft[]) {
    const inputs: TurnInput[] = [];
    const results: string[] = [];
    const runTurn = (async (input: TurnInput) => {
      inputs.push(input);
      const made = await input.makeFile?.({
        format: "pptx",
        outline: [
          { title: "Market size", from: { answerParts: [{ answer: 1, part: "Market size" }] } },
          { title: "Growth", from: { answerParts: [{ answer: 1, part: "Growth" }] } },
        ],
      });
      if (made) results.push(made.text);
      return fakeTurn({ answer: OUTLINE_ONLY })(input);
    }) as typeof runAgentTurn;
    const keepCalls: string[][] = [];
    const cards: TurnCards = {
      keep: async (ids) => {
        keepCalls.push([...ids]);
        return leftAtEnd;
      },
    };
    const harness = await createHarness({
      orchestrator: {
        runTurn,
        turnCards: () => cards,
        voice: {
          ...quiet,
          answer: async () => ({ text: null, call: null }),
        },
      },
    });
    harnesses.push(harness);
    const info = vi.spyOn(harness.fastify.log, "info");
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        sessionId: newSessionId(),
        prompt: QUESTION,
      })
    );
    const logged = (msg: string) =>
      info.mock.calls.filter((c) => c[1] === msg).map((c) => c[0] as Record<string, unknown>);
    return { inputs, results, events, keepCalls, logged };
  }

  it("d1 t1: the rows wait on parts Moe does not write; no correction round, the card is kept as Start reads it", async () => {
    const left: RowLeft[] = [
      { offerId: OFFER_ID, slide: 2, of: "row" },
      { offerId: OFFER_ID, slide: 3, of: "row" },
    ];
    const { inputs, results, events, keepCalls, logged } = await setup(left);
    // One model turn: no correction round, no second search.
    expect(inputs).toHaveLength(1);
    expect(logged("moe: correction")).toEqual([]);
    // What Moe was told at make_file: what each row needs from the answer he was writing.
    expect(results[0]).toContain(
      "Waiting on the answer you are writing now: slide 2, the part headed “Market size”; slide 3, the part headed “Growth”."
    );
    // The card is kept as Start reads it, once the answer is stored.
    expect(keepCalls).toEqual([[OFFER_ID]]);
    expect(logged("moe: card rows left flagged")).toEqual([
      expect.objectContaining({ rows: 2, slides: [2, 3] }),
    ]);
    // The flags are the card's, never a line under the answer.
    const notes = events.flatMap((e) =>
      e.type === "answer:reflowed"
        ? (e as unknown as { segments: { type: string; note?: string }[] }).segments.filter(
            (s) => s.note === "check"
          )
        : []
    );
    expect(notes).toEqual([]);
  });

  it("a card whose rows all have their material: no round, and it is still kept as Start reads it", async () => {
    const { inputs, keepCalls, logged } = await setup([]);
    expect(inputs).toHaveLength(1);
    expect(keepCalls).toEqual([[OFFER_ID]]);
    expect(logged("moe: card rows left flagged")).toEqual([]);
  });
});
