/**
 * Walk 5 Dec, N-B1 (staging run 3b944110): after "Ask Moe to write it" the card never came back, and nothing was at
 * WARNING in the API log for either turn. In the chat shell (stub DB, scripted turn and voice, the offer stubbed at
 * makeFileOffer, the briefing's open cards at gatherBriefing):
 *   - the button's turn hears, at its last tool rounds and in a write with no tools, that the waiting card is still to
 *     offer again, until a new deck card is offered;
 *   - each way the button's turn ends with no card back is logged at warn, with its reason: no card offered (step 2), a
 *     make_file that threw (step 3), and a card back with the asked slide still waiting (naming this answer, or an
 *     earlier one, flagged as it was offered); another slide still waiting is not this warning;
 *   - a refused make_file is logged at info, and at warn only when the turn ends with no card.
 * No paid model.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { askWriteText } from "@simplesurface/shared";
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import type { ChatVoice } from "../../../moe-next/voice.js";
import type { runAgentTurn } from "../../../moe-next/run.js";
import { waitingCardNote } from "../../../moe-next/briefing.js";
import type * as FilesModule from "../files.js";
import type * as BriefingModule from "../briefing.js";
import type { TurnCards } from "../files.js";

const OFFER_ID = "c71e0000-0000-4000-8000-00000000a5c2";
const WAITING_ID = "c71e0000-0000-4000-8000-00000000a5c1";
const offer = vi.hoisted(() => ({
  throws: false,
  /** The card as offered flags its slide 3, which names an earlier answer. */
  flagsEarlier: false,
}));
/** The rows the card still flags once the answer is stored (keepTurnCardFlags, stubbed at the turnCards seam). */
const left = vi.hoisted(() => ({ rows: [] as { offerId: string; slide: number; of: "row" }[] }));
/** The briefing shows the chat's open card with slide 2 waiting. */
const brief = vi.hoisted(() => ({ waiting: false }));

// make_file's offer, as the database would place it: a new card whose slide 2 names this answer's "The ask".
vi.mock("../files.js", async (orig) => {
  const real = await orig<typeof FilesModule>();
  return {
    ...real,
    makeFileOffer: async () => {
      if (offer.throws) throw new Error("could not read the open card");
      return {
        offerId: OFFER_ID,
        format: "pptx",
        documentTitle: "Ward round",
        title: "Ward round",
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
        toCome: 3,
        outline: [
          {
            id: "r1",
            title: "The ask",
            from: { answerParts: [{ answer: 3, part: "The ask" }] },
            fromLabel: "From: this answer’s “The ask”",
          },
          {
            id: "r2",
            title: "Occupancy",
            from: { answerParts: [{ answer: 1, part: "Occupancy" }] },
            fromLabel: "From: answer 1’s “Occupancy”",
            ...(offer.flagsEarlier ? { flag: "Nothing to draw on yet" } : {}),
          },
        ],
      };
    },
  };
});

vi.mock("../briefing.js", async (orig) => {
  const real = await orig<typeof BriefingModule>();
  return {
    ...real,
    gatherBriefing: async (...a: Parameters<typeof real.gatherBriefing>) => {
      if (!brief.waiting) return real.gatherBriefing(...a);
      // The stub database holds no chat to brief from: the briefing as it reads with the waiting card open, alone.
      const input = {
        files: [],
        report: null,
        lastAddedTo: null,
        lastFiledAt: null,
      } as unknown as Awaited<ReturnType<typeof real.gatherBriefing>>;
      return {
        ...input,
        openOffers: [
          real.openOfferLine({
            id: WAITING_ID,
            format: "pptx",
            detail: {
              documentTitle: "Ward round",
              outline: [
                {
                  id: "r1",
                  title: "The ask",
                  from: {},
                  fromLabel: "",
                  flag: "Nothing to draw on yet",
                },
                { id: "r2", title: "Occupancy", from: {}, fromLabel: "" },
              ],
            },
          }),
        ],
      };
    },
  };
});

const ASK = askWriteText(2, "The ask");
const MATERIAL = "## The ask\n\nA second ward of 24 beds, open by March [1].";
const OUTLINE = [
  { title: "The ask", from: { answerParts: [{ answer: 3, part: "The ask" }] } },
  { title: "Occupancy", from: { answerParts: [{ answer: 1, part: "Occupancy" }] } },
];
const quiet = { round: async () => ({ line: null, call: null }) } satisfies Partial<ChatVoice>;
const ALL_WARN = [
  "make_file.ask_write_no_card",
  "make_file.ask_write_still_flagged",
  "make_file.failed",
  "make_file.no_card",
];

describe("Moe run: the card the button asks for, and every turn that ends without it", () => {
  const harnesses: Harness[] = [];
  afterAll(async () => {
    for (const h of harnesses) await h.close();
  });

  async function setup(prompt: string, make: Record<string, unknown> | null) {
    const results: string[] = [];
    const thrown: string[] = [];
    /** The notes the turn was handed, read before and after its make_file call. */
    const notes: { before: (string | null)[]; after: (string | null)[] } = {
      before: [],
      after: [],
    };
    const runTurn = (async (input: TurnInput) => {
      notes.before = [input.roundsLeftNote?.() ?? null, input.forcedWriteNote?.() ?? null];
      if (make)
        try {
          const made = await input.makeFile?.(make);
          if (made) results.push(made.text);
        } catch (e) {
          thrown.push((e as Error).message);
        }
      notes.after = [input.roundsLeftNote?.() ?? null, input.forcedWriteNote?.() ?? null];
      return fakeTurn({ answer: MATERIAL })(input);
    }) as typeof runAgentTurn;
    const cards: TurnCards = { keep: async () => left.rows };
    const harness = await createHarness({
      orchestrator: {
        runTurn,
        turnCards: () => cards,
        voice: { ...quiet, answer: async () => ({ text: null, call: null }) },
      },
    });
    harnesses.push(harness);
    const warn = vi.spyOn(harness.fastify.log, "warn");
    const info = vi.spyOn(harness.fastify.log, "info");
    await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        sessionId: newSessionId(),
        prompt,
      })
    );
    const of = (spy: typeof warn) => (msg: string) =>
      spy.mock.calls.filter((c) => c[1] === msg).map((c) => c[0] as Record<string, unknown>);
    return { results, thrown, notes, logged: of(warn), infoLogged: of(info) };
  }

  it("the button's turn with the waiting card open hears it is still to offer, until a new card is offered", async () => {
    brief.waiting = true;
    try {
      const { notes, logged } = await setup(ASK, { format: "pptx", outline: OUTLINE });
      const [roundsLeft, forced] = notes.before;
      expect(roundsLeft).toContain(waitingCardNote("rounds_left", WAITING_ID));
      expect(forced).toContain(waitingCardNote("no_card", WAITING_ID));
      // Once the new card is offered, neither is said.
      expect(notes.after).toEqual([null, null]);
      for (const m of ALL_WARN) expect(logged(m)).toEqual([]);
    } finally {
      brief.waiting = false;
    }
  });

  it("any other message, with the waiting card open, hears nothing of it", async () => {
    brief.waiting = true;
    try {
      const { notes } = await setup("What is the bed occupancy in winter?", null);
      expect(notes.before).toEqual([null, null]);
    } finally {
      brief.waiting = false;
    }
  });

  it("step 2: the button's turn writes the material and offers no card: warn, with the slide", async () => {
    brief.waiting = true;
    try {
      const { logged } = await setup(ASK, null);
      expect(logged("make_file.ask_write_no_card")).toEqual([
        expect.objectContaining({ slide: 2, offerId: WAITING_ID, forcedWrite: false, why: [] }),
      ]);
    } finally {
      brief.waiting = false;
    }
  });

  it("step 3: a make_file that throws is logged at warn with its error", async () => {
    offer.throws = true;
    try {
      const { thrown, logged } = await setup(ASK, { format: "pptx", outline: OUTLINE });
      expect(thrown).toEqual(["could not read the open card"]);
      expect(logged("make_file.failed")).toEqual([
        expect.objectContaining({ askWrite: true, format: "pptx", err: expect.any(Error) }),
      ]);
      expect(logged("make_file.ask_write_no_card")).toEqual([
        expect.objectContaining({ why: ["could not read the open card"] }),
      ]);
    } finally {
      offer.throws = false;
    }
  });

  it("a make_file that is refused: info at the call, warn when the turn ends with no card", async () => {
    const { results, logged, infoLogged } = await setup("Make me a deck on the second ward", {
      format: "pptx",
    });
    expect(results[0]).toMatch(/^No offer: slides need their outline/);
    expect(infoLogged("make_file.refused")).toEqual([
      expect.objectContaining({ askWrite: false, reason: expect.stringMatching(/^No offer/) }),
    ]);
    expect(logged("make_file.no_card")).toEqual([
      expect.objectContaining({
        why: [expect.stringMatching(/^No offer: slides need their outline/)],
      }),
    ]);
    expect(logged("make_file.ask_write_no_card")).toEqual([]);
  });

  it("the button's turn whose card comes back with this answer's slide still waiting: warn, with the slides", async () => {
    left.rows = [{ offerId: OFFER_ID, slide: 2, of: "row" }];
    try {
      const { logged } = await setup(ASK, { format: "pptx", outline: OUTLINE });
      expect(logged("make_file.ask_write_still_flagged")).toEqual([
        expect.objectContaining({ slide: 2, slides: [2] }),
      ]);
      expect(logged("make_file.ask_write_no_card")).toEqual([]);
    } finally {
      left.rows = [];
    }
  });

  it("…or with the asked slide, naming an earlier answer, flagged as it was offered: warn, with that slide", async () => {
    offer.flagsEarlier = true;
    try {
      const { logged } = await setup(askWriteText(3, "Occupancy"), {
        format: "pptx",
        outline: OUTLINE,
      });
      expect(logged("make_file.ask_write_still_flagged")).toEqual([
        expect.objectContaining({ slide: 3, slides: [3] }),
      ]);
    } finally {
      offer.flagsEarlier = false;
    }
  });

  it("the card comes back with the asked slide drawn on and another slide still waiting: nothing at warn", async () => {
    offer.flagsEarlier = true;
    try {
      const { logged } = await setup(ASK, { format: "pptx", outline: OUTLINE });
      expect(logged("make_file.ask_write_still_flagged")).toEqual([]);
      for (const m of ALL_WARN) expect(logged(m)).toEqual([]);
    } finally {
      offer.flagsEarlier = false;
    }
  });

  it("the button's turn that offers the card again, every slide drawn on: nothing at warn", async () => {
    const { results, logged } = await setup(ASK, { format: "pptx", outline: OUTLINE });
    expect(results[0]).toContain("Waiting on the answer you are writing now");
    for (const m of ALL_WARN) expect(logged(m)).toEqual([]);
  });

  it("any other message that offers no card: nothing at warn", async () => {
    const { logged } = await setup("What is the bed occupancy in winter?", null);
    for (const m of ALL_WARN) expect(logged(m)).toEqual([]);
  });
});
