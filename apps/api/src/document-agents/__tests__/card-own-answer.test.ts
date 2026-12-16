/**
 * A deck card made in a turn names the answer that turn writes (5 Nov: decks d1 t1 and d5 t2 an outline row, d3 t3 a
 * new slide). No model round comes of a row the answer leaves without material: when Moe makes the card, make_file's
 * result tells him what each such row needs from the answer (a part under its heading as named, its sentences each
 * with a citation mark); once the answer is stored the card is kept as Start reads it (keepTurnCardFlags), and the
 * bench's card check reads it the same way (rowsAsStart, changesAsStart). Card, Start and grader agree, for an outline
 * card and a change card. No database, no paid call.
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, type BenchExpectation, type FileJob } from "@simplesurface/shared";
import {
  createOffer,
  keepTurnCardFlags,
  offerShown,
  readJob,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { makeFileTool } from "../make-file.js";
import { changesAsStart, rowsAsStart } from "../../evals/bench/load.js";
import { grade, type GradeCard } from "../../evals/bench/grade.js";
import { input } from "../../evals/bench/__tests__/fixtures.js";
import { fakeModel, makeDeck, sampleFacts } from "../../slide-maker/__tests__/fake-model.js";
import { planOf, withPlan } from "../../slide-maker/plan-file.js";
import { deckEditOf } from "../deck-edit.js";
import { keepAwaitedParts } from "../deck-material.js";
import type { ThreadMessage } from "../../moe-next/update/material.js";
import { chatOf, DECK_CHAT, DECK_SOURCES, fakeServices, THREAD, USER, WS } from "./helpers.js";

const DECK = "00000000-0000-4000-8000-0000000000d1";
const PART = "Key players and growth drivers";
/** The closing line d5 t2 wrote, and nothing else: no such heading. */
const CLOSING = "The outline is on the card below. Press Make slides when it looks right.";

/** The chat once the turn has stored its answer (`segments`) under the card, after the chat `before`. */
const answered = (
  before: ThreadMessage[],
  offerId: string,
  segments: ThreadMessage["segments"]
): ThreadMessage[] => [
  ...before,
  {
    sequenceNum: before.length + 1,
    role: "user",
    segments: [{ type: "text", text: "the ask" }],
    toolCalls: [],
  },
  {
    sequenceNum: before.length + 2,
    role: "assistant",
    segments: [...segments, { type: "file_offer", offerId }],
    toolCalls: [],
  },
];
/** An answer's text, its sentences cited (`[s1]` after each) or not. */
const text = (t: string): ThreadMessage["segments"] => [{ type: "text", text: t }];
const cited = (t: string): ThreadMessage["segments"] => [
  { type: "text", text: t },
  { type: "cite", sourceIds: ["s1"] },
  { type: "text", text: "." },
];

/**
 * A turn's services: the chat is whatever `setChat` last set (the turn stores its answer after the card). `over` adds
 * services a change job needs to run to its end (the deck's bytes, the save over it).
 */
function turn(start: ThreadMessage[] = DECK_CHAT, over: Partial<FileServices> = {}) {
  let chat = start;
  const made = fakeServices({
    model: fakeModel().model,
    deckSources: async () => ({
      messages: chat,
      sessionSources: DECK_SOURCES,
      report: null,
      turnRunning: false,
    }),
    fileOf: async (_ws, id) => (id === DECK ? { title: "Law firms.pptx", format: "pptx" } : null),
    ...over,
  });
  const writes: string[] = [];
  const update = made.svc.store.updateOffer.bind(made.svc.store);
  made.svc.store.updateOffer = async (id, patch) => {
    if (patch.detail?.outline || patch.detail?.hints) writes.push(id);
    return update(id, patch);
  };
  return {
    ...made,
    writes,
    setChat: (c: ThreadMessage[]) => {
      chat = c;
    },
  };
}

/** Moe's make_file, mid-turn (the answer still being written), on the real offer path. */
async function makeFile(svc: FileServices, args: Record<string, unknown>) {
  const tool = makeFileTool({
    offer: (format, request, hints) =>
      createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format,
        request,
        ...(hints ? { hints } : {}),
        answerToCome: true,
      }) as never,
  });
  const out = await tool({ format: "pptx", what: "slides", ...args });
  expect(out.segment, out.text).not.toBeNull();
  return { text: out.text, offerId: out.segment!.offerId };
}

const start = (svc: FileServices, offerId: string) =>
  startJob(svc, offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: false });

async function settled(svc: FileServices, jobId: string): Promise<FileJob> {
  await vi.waitFor(
    async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return fileJobSchema.parse(await readJob(svc, jobId));
}

/** The bench's card check, on the card as the loader reads it (rowsAsStart, changesAsStart). */
async function cardCheck(
  svc: Pick<FileServices, "deckSources" | "store">,
  offerId: string,
  want: Omit<Extract<BenchExpectation, { type: "card" }>, "type">
) {
  const o = (await svc.store.getOffer(offerId))!;
  const d = o.detail;
  const edit = d.hints?.edit ?? null;
  const base: GradeCard = {
    id: o.id,
    format: o.format,
    status: o.status,
    createdAt: null,
    title: null,
    outline: d.outline ?? null,
    edit: edit
      ? {
          fileId: edit.fileId,
          changes: edit.changes.map((c) => ({
            kind: c.kind ?? null,
            slide: c.slide,
            change: c.change,
          })),
          title: edit.title ?? null,
        }
      : null,
    signOffCapUsd: null,
    answersBefore: null,
  };
  // As the loader does: a card whose rows can't be read as Start reads them is never passed on its stored rows.
  let card: GradeCard;
  if (base.edit) {
    const now = await changesAsStart(svc, THREAD, o);
    card = now
      ? {
          ...base,
          edit: {
            ...base.edit,
            changes: base.edit.changes.map((c, i) =>
              now[i]!.flag ? { ...c, flag: now[i]!.flag! } : c
            ),
          },
        }
      : { ...base, rowsUnread: true };
  } else {
    const now = await rowsAsStart(svc, THREAD, o);
    card = now ? { ...base, outline: now } : { ...base, rowsUnread: true };
  }
  const given = input({
    offersOnTurn: [o.id],
    thread: { cards: [card], decks: [], workspaceDecks: [], answers: 4 },
  });
  const r = grade(given, [{ type: "card", ...want }]);
  return r.checks.find((c) => c.type === "card")!;
}

/** The outline d1 t1 asked for in an empty chat: five rows, each a part of the answer this turn writes (answer 1). */
const D1_PARTS = ["Market size", "Growth", "Top firms", "Fee pressure", "Outlook"];
const D1_ROWS = D1_PARTS.map((part) => ({
  title: `${part} of the Indian cold-chain market`,
  from: { answerParts: [{ answer: 1, part }] },
}));

describe("d1 t1: an outline from an empty chat whose rows are parts of the answer Moe does not write", () => {
  it("the tool result names each part as Start needs it; the rows are stored flagged; card, Start and grader agree", async () => {
    const t = turn([]);
    const made = await makeFile(t.svc, { outline: D1_ROWS });
    // Sight: every row waits on this answer, each by its part's heading as named, with what Start reads from it.
    expect(made.text).toContain(
      "Waiting on the answer you are writing now: " +
        D1_PARTS.map((p, i) => `slide ${i + 2}, the part headed “${p}”`).join("; ") +
        ". Start reads each from this answer once it is stored: a part only under a heading worded exactly as named here, and only the sentences that carry a citation mark"
    );
    // Made mid-turn, the rows wait on the answer being written: no flag yet.
    expect(t.mem.offers.get(made.offerId)!.detail.outline!.every((r) => !r.flag)).toBe(true);
    // Moe writes the outline only, as d1 asks; the parts come next turn ("Write what's missing").
    t.setChat(
      answered([], made.offerId, text("Here is the outline. Say go and I'll write each part."))
    );
    const left = await keepTurnCardFlags(t.svc, [made.offerId]);
    expect(left.map((r) => [r.slide, r.of])).toEqual(D1_PARTS.map((_, i) => [i + 2, "row"]));
    const stored = t.mem.offers.get(made.offerId)!;
    expect(stored.detail.outline!.map((r) => r.flag)).toEqual(
      D1_PARTS.map(
        (p) => `Nothing to draw on yet for answer 1’s “${p}”: remove it, or ask Moe to write it.`
      )
    );
    // The card the analyst sees, Start and the grader: all five rows wait.
    expect((await offerShown(t.svc, stored)).outline!.filter((r) => r.flag)).toHaveLength(5);
    expect(await start(t.svc, made.offerId)).toMatchObject({
      status: 422,
      error: "outline_flagged",
    });
    const wanted = await cardCheck(t.svc, made.offerId, { kind: "outline", flagged: { max: 0 } });
    expect(wanted.pass).toBe(false);
    expect(wanted.detail).toContain("5 of 5 rows flagged");
    // d1 t1's own card expectation (five rows) still passes, and says what waits.
    const d1 = await cardCheck(t.svc, made.offerId, { kind: "outline", rows: { min: 5, max: 5 } });
    expect(d1.pass).toBe(true);
    expect(d1.detail).toContain("5 rows, 5 flagged");
  });
});

describe("d5 t2: an outline whose last row is a part of the answer this turn writes", () => {
  const ROWS = [
    { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
    { title: "Private label holds a fifth of pod sales", from: { answers: [1] } },
    {
      title: "Nespresso leads, discounters grow",
      from: { answerParts: [{ answer: 4, part: PART }] },
    },
  ];

  it("Moe writes only a closing line: the row is stored flagged, and card, Start and grader agree", async () => {
    const t = turn();
    const made = await makeFile(t.svc, { outline: ROWS });
    expect(made.text).toContain(
      `Waiting on the answer you are writing now: slide 4, the part headed “${PART}”.`
    );
    // Rows that name earlier answers are not on the line.
    expect(made.text).not.toContain("slide 2, ");
    t.setChat(answered(DECK_CHAT, made.offerId, text(CLOSING)));
    expect(await keepTurnCardFlags(t.svc, [made.offerId])).toEqual([
      { offerId: made.offerId, slide: 4, of: "row" },
    ]);
    const stored = t.mem.offers.get(made.offerId)!;
    expect(stored.detail.outline!.map((r) => r.flag ?? null)).toEqual([
      null,
      null,
      `Nothing to draw on yet for answer 4’s “${PART}”: remove it, or ask Moe to write it.`,
    ]);
    expect((await offerShown(t.svc, stored)).outline!.filter((r) => r.flag)).toHaveLength(1);
    const refused = await start(t.svc, made.offerId);
    expect(refused).toMatchObject({ status: 422, error: "outline_flagged" });
    expect((refused as { message: string }).message).toMatch(/^Slide 4 has nothing to draw on yet/);
    const check = await cardCheck(t.svc, made.offerId, { kind: "outline", flagged: { max: 0 } });
    expect(check.pass).toBe(false);
    expect(check.detail).toContain("1 of 3 rows flagged");
  });

  it("the part written under its heading but with no citation mark is still nothing to draw on", async () => {
    const t = turn();
    const made = await makeFile(t.svc, { outline: ROWS });
    t.setChat(
      answered(
        DECK_CHAT,
        made.offerId,
        text(`${CLOSING}\n\n## ${PART}\n\nNespresso leads the market.`)
      )
    );
    expect((await keepTurnCardFlags(t.svc, [made.offerId])).map((r) => r.slide)).toEqual([4]);
    expect(await start(t.svc, made.offerId)).toMatchObject({ error: "outline_flagged" });
  });

  it("the part written under its heading, cited: nothing is flagged, the grader passes and Start makes the deck", async () => {
    const t = turn();
    const made = await makeFile(t.svc, { outline: ROWS });
    t.setChat(
      answered(
        DECK_CHAT,
        made.offerId,
        cited(`${CLOSING}\n\n## ${PART}\n\nNespresso holds 38% of the German pod market`)
      )
    );
    expect(await keepTurnCardFlags(t.svc, [made.offerId])).toEqual([]);
    expect(t.mem.offers.get(made.offerId)!.detail.outline!.every((r) => !r.flag)).toBe(true);
    const check = await cardCheck(t.svc, made.offerId, { kind: "outline", flagged: { max: 0 } });
    expect(check.pass).toBe(true);
    const job = await start(t.svc, made.offerId);
    expect(job).toMatchObject({ status: "running" });
    expect((await settled(t.svc, (job as FileJob).id)).status).toBe("done");
  }, 60_000);

  it('the answer heads its part "Slide 4 — …" and the row names it without the label: found, not flagged (7 Nov)', async () => {
    const t = turn();
    const made = await makeFile(t.svc, { outline: ROWS });
    t.setChat(
      answered(
        DECK_CHAT,
        made.offerId,
        cited(`${CLOSING}

## Slide 4 — ${PART}

Nespresso holds 38% of the German pod market`)
      )
    );
    expect(await keepTurnCardFlags(t.svc, [made.offerId])).toEqual([]);
    expect(t.mem.offers.get(made.offerId)!.detail.outline!.every((r) => !r.flag)).toBe(true);
    const check = await cardCheck(t.svc, made.offerId, { kind: "outline", flagged: { max: 0 } });
    expect(check.pass).toBe(true);
  });

  it("a flag a card carried from an earlier read is cleared once the answer holds the part", async () => {
    const t = turn();
    const made = await makeFile(t.svc, { outline: ROWS });
    t.setChat(answered(DECK_CHAT, made.offerId, text(CLOSING)));
    await keepTurnCardFlags(t.svc, [made.offerId]);
    expect(t.mem.offers.get(made.offerId)!.detail.outline![2]!.flag).toBeTruthy();
    t.setChat(
      answered(
        DECK_CHAT,
        made.offerId,
        cited(`## ${PART}\n\nNespresso holds 38% of the German pod market`)
      )
    );
    expect(await keepTurnCardFlags(t.svc, [made.offerId])).toEqual([]);
    expect(t.mem.offers.get(made.offerId)!.detail.outline![2]!.flag).toBeUndefined();
  });
});

describe("d3 t3: a change card whose new slide draws on the answer this turn writes", () => {
  const EDIT = {
    fileId: DECK,
    changes: [{ kind: "add", slide: 5, change: "the top players", from: { answers: [4] } }],
  };

  it("the tool result says what the new slide draws on; the answer has nothing cited: stored flagged, Start and grader agree", async () => {
    const t = turn();
    const made = await makeFile(t.svc, { edit: EDIT });
    expect(made.text).toContain(
      "Waiting on the answer you are writing now: the new slide after 5, this answer as a whole. Start reads each"
    );
    const change = () => t.mem.offers.get(made.offerId)!.detail.hints!.edit!.changes[0]!;
    expect(change()).toMatchObject({ fromLabel: "From: the answer this card is under" });
    expect(change().flag).toBeUndefined();
    // d3 t3: the answer names the players, with no citation mark: nothing reaches a slide.
    t.setChat(
      answered(DECK_CHAT, made.offerId, text("The top players are Nespresso, Tchibo and Lavazza."))
    );
    expect(await keepTurnCardFlags(t.svc, [made.offerId])).toEqual([
      { offerId: made.offerId, slide: 5, of: "add" },
    ]);
    expect(change().flag).toBe("Nothing to draw on yet for answer 4: Moe writes it first.");
    // The card shows it; Start refuses it as it did on staging; the grader fails it.
    const shown = await offerShown(t.svc, t.mem.offers.get(made.offerId)!);
    expect(shown.edit!.changes[0]!.flag).toBeTruthy();
    const refused = await start(t.svc, made.offerId);
    expect(refused).toMatchObject({ status: 422, error: "change_flagged" });
    expect((refused as { message: string }).message).toBe(
      "The new slide after 5 has nothing to draw on yet. Ask Moe to write what it shows first."
    );
    const check = await cardCheck(t.svc, made.offerId, {
      kind: "change",
      changes: ["add"],
      flagged: { max: 0 },
    });
    expect(check.pass).toBe(false);
    expect(check.detail).toContain("1 of 1 changes flagged");
    // Without a flagged expectation the card still says what waits.
    const shape = await cardCheck(t.svc, made.offerId, { kind: "change", changes: ["add"] });
    expect(shape.detail).toContain("changes [add], 1 flagged");
  });

  it("the answer cites what the new slide shows: no flag, and the grader passes", async () => {
    const t = turn();
    const made = await makeFile(t.svc, { edit: EDIT });
    t.setChat(
      answered(DECK_CHAT, made.offerId, cited("Nespresso holds 38% of the German pod market"))
    );
    expect(await keepTurnCardFlags(t.svc, [made.offerId])).toEqual([]);
    expect(t.writes).toEqual([]);
    const check = await cardCheck(t.svc, made.offerId, {
      kind: "change",
      changes: ["add"],
      flagged: { max: 0 },
    });
    expect(check.pass).toBe(true);
  });

  it("add a slide on staging (6 Nov): the part the new slide names, written beside the call, is kept in the answer", async () => {
    const t = turn();
    const tool = makeFileTool({
      offer: (format, request, hints) =>
        createOffer(t.svc, {
          threadId: THREAD,
          workspaceId: WS,
          userId: USER,
          documentId: null,
          format,
          request,
          ...(hints ? { hints } : {}),
          answerToCome: true,
        }) as never,
    });
    const args = {
      format: "pptx",
      edit: {
        fileId: DECK,
        changes: [
          {
            kind: "add",
            slide: 5,
            change: "the players",
            from: { answerParts: [{ answer: 4, part: PART }] },
          },
        ],
      },
    };
    const out = await tool(args);
    const offerId = out.segment!.offerId;
    // What the run is handed with the card: the part of the answer being written that the new slide waits on.
    expect(out.awaits).toEqual([PART]);
    // Asked again (the correction round): no second card, and the open card still waits on the part.
    const again = await tool({ format: "pptx", edit: args.edit });
    expect(again.segment).toBeNull();
    expect(again.pointer).toEqual({ type: "offer_pointer", offerId: out.segment!.offerId });
    expect(again.awaits).toEqual([PART]);
    expect(out.text).toContain(`the new slide after 5, the part headed “${PART}”`);
    // Moe wrote the part in the message that called make_file, then only a line about the card as his last message.
    const closing = "The card is up to add the new slide after slide 5, built from the part above.";
    const beside = `## ${PART}\n\nNespresso holds 38% of the German pod market`;
    // As it was stored on staging: the last message alone. The card is flagged and Start refuses it.
    t.setChat(answered(DECK_CHAT, offerId, text(closing)));
    expect(await keepTurnCardFlags(t.svc, [offerId])).toEqual([{ offerId, slide: 5, of: "add" }]);
    expect(await start(t.svc, offerId)).toMatchObject({ status: 422, error: "change_flagged" });
    // As the run now stores it: the part, by the heading the card names, before the line about the card.
    const kept = keepAwaitedParts(closing, out.awaits!, [beside]);
    expect(kept).toEqual({ answer: `${beside}\n\n${closing}`, kept: [PART] });
    t.setChat(
      answered(DECK_CHAT, offerId, [
        { type: "text", text: beside },
        { type: "cite", sourceIds: ["s1"] },
        { type: "text", text: `\n\n${closing}` },
      ])
    );
    expect(await keepTurnCardFlags(t.svc, [offerId])).toEqual([]);
    const check = await cardCheck(t.svc, offerId, {
      kind: "change",
      changes: ["add"],
      flagged: { max: 0 },
    });
    expect(check.pass).toBe(true);
  });
});

describe("keepAwaitedParts: a part the card waits on, matched as Start matches it", () => {
  const PART_MD = `## ${PART}\n\nNespresso holds 38% of the German pod market [S1.1].`;
  it("takes the latest text beside a call that holds the part, only the part, in the order the card names", () => {
    const beside = [
      `## ${PART}\n\nAn older draft [S1.1].`,
      `Offering the card now.\n\n## Market size\n\nThe market is €1.9B [S1.2].\n\n${PART_MD}`,
    ];
    const r = keepAwaitedParts("The card is up.", [PART, "Market size"], beside);
    expect(r.kept).toEqual([PART, "Market size"]);
    expect(r.answer).toBe(
      `${PART_MD}\n\n## Market size\n\nThe market is €1.9B [S1.2].\n\nThe card is up.`
    );
    expect(r.answer).not.toContain("Offering the card now");
    expect(r.answer).not.toContain("An older draft");
  });
  it("leaves the answer as it is when it holds the part, or when no text beside a call does", () => {
    const has = `### 2. **${PART.toLowerCase()}** [S1.1]\n\nAlready here [S1.1].`;
    expect(keepAwaitedParts(has, [PART], [PART_MD])).toEqual({ answer: has, kept: [] });
    expect(keepAwaitedParts("The card is up.", [PART], ["Searching."])).toEqual({
      answer: "The card is up.",
      kept: [],
    });
  });
});

describe("d3 t3 on staging (6 Nov): a new slide pointed at the cited part of an earlier answer", () => {
  const PLAYERS = "The top players";
  /** Answer 1 holds the market and, under its own heading, the players, cited, with Moe's offer after them. */
  const D3_CHAT: ThreadMessage[] = chatOf([
    {
      q: "How big is the German coffee pod market, and who leads it?",
      a: [
        {
          type: "text",
          text: "## The market\n\nThe German coffee pod market reached €1.9B in 2025",
        },
        { type: "cite", sourceIds: ["s1"] },
        {
          type: "text",
          text: `.\n\n## ${PLAYERS}\n\nNespresso holds 38% of the German pod market`,
        },
        { type: "cite", sourceIds: ["s1"] },
        { type: "text", text: ". Say the word and I'll profile each of them." },
      ],
    },
    { q: "What do pods cost?", a: DECK_CHAT[3]!.segments },
    { q: "Who should we launch with?", a: DECK_CHAT[5]!.segments },
  ]);
  /** Moe's change card as d3 t3 made it, with a short description of the slide and no citation mark. */
  const addOf = (part: string) => ({
    fileId: DECK,
    changes: [
      {
        kind: "add",
        slide: 5,
        change: "The top players: the Big Six and their shares",
        from: { answerParts: [{ answer: 1, part }] },
      },
    ],
  });

  /** A turn whose change job can run to its end: the deck's bytes, and the save over it recorded. */
  async function jobTurn() {
    const made = await makeDeck(
      sampleFacts(),
      { pages: 6, date: "13 October 2026" },
      { model: fakeModel().model, signal: new AbortController().signal }
    );
    const bytes = withPlan(made.pptx, { plan: made.plan, facts: sampleFacts() });
    const saved: Buffer[] = [];
    const t = turn(D3_CHAT, {
      readDocument: async () => bytes,
      readVersions: async () => [],
      replaceDocument: async (_job, _id, result) => {
        saved.push(result.bytes);
        return { earlier: 1 };
      },
    });
    return { ...t, saved };
  }

  it("the part is kept on the card, its cited sentences reach the new slide, and Start makes it", async () => {
    const t = await jobTurn();
    const made = await makeFile(t.svc, { edit: addOf(PLAYERS) });
    // It names an earlier answer: nothing waits on the answer being written.
    expect(made.text).not.toContain("Waiting on the answer you are writing now");
    expect(made.text).toContain(`· From: answer 1’s “${PLAYERS}”`);
    const change = () => t.mem.offers.get(made.offerId)!.detail.hints!.edit!.changes[0]!;
    expect(change()).toMatchObject({
      from: { answerParts: [{ answer: 1, part: PLAYERS }] },
      fromLabel: `From: answer 1’s “${PLAYERS}”`,
    });
    expect(change().flag).toBeUndefined();
    // The turn ends with Moe's short line; the card names no part of it, so nothing is kept again.
    t.setChat(answered(D3_CHAT, made.offerId, text("The new slide is on the card.")));
    expect(await keepTurnCardFlags(t.svc, [made.offerId])).toEqual([]);
    expect(t.writes).toEqual([]);
    // The card the analyst sees, the grader and Start agree: nothing waits.
    const shown = await offerShown(t.svc, t.mem.offers.get(made.offerId)!);
    expect(shown.edit!.changes[0]).toMatchObject({
      fromLabel: `From: answer 1’s “${PLAYERS}”`,
    });
    expect(shown.edit!.changes[0]!.flag).toBeUndefined();
    const check = await cardCheck(t.svc, made.offerId, {
      kind: "change",
      changes: ["add"],
      flagged: { max: 0 },
    });
    expect(check.pass).toBe(true);
    const job = await start(t.svc, made.offerId);
    expect(job).toMatchObject({ status: "running" });
    const done = await settled(t.svc, (job as FileJob).id);
    expect(done.status).toBe("done");
    expect(done.edited?.line).toBe("A new slide added after 5; the other 6 are as they were.");
    // The new slide is made from the part alone: its cited sentence, never the rest of answer 1 or Moe's offer.
    const added = planOf(t.saved.at(-1)!)!.facts.sources.filter((x) => x.id.startsWith("E"));
    expect(added.map((x) => x.title)).toEqual([PLAYERS]);
    const words = added.map((x) => x.text).join(" ");
    expect(words).toContain("Nespresso holds 38% of the German pod market");
    expect(words).not.toContain("€1.9B");
    expect(words).not.toContain("Say the word");
  }, 60_000);

  it("a part answer 1 does not have is flagged: card, Start and grader agree", async () => {
    const t = turn(D3_CHAT);
    const made = await makeFile(t.svc, { edit: addOf("The Big Six") });
    const flag = "Nothing to draw on yet for answer 1’s “The Big Six”: Moe writes it first.";
    const change = () => t.mem.offers.get(made.offerId)!.detail.hints!.edit!.changes[0]!;
    expect(change()).toMatchObject({ fromLabel: "From: answer 1’s “The Big Six”", flag });
    expect(made.text).toContain(`· From: answer 1’s “The Big Six” · ${flag.slice(0, -1)}`);
    const shown = await offerShown(t.svc, t.mem.offers.get(made.offerId)!);
    expect(shown.edit!.changes[0]!.flag).toBe(flag);
    const refused = await start(t.svc, made.offerId);
    expect(refused).toMatchObject({ status: 422, error: "change_flagged" });
    expect((refused as { message: string }).message).toBe(
      "The new slide after 5 has nothing to draw on yet. Ask Moe to write what it shows first."
    );
    const check = await cardCheck(t.svc, made.offerId, {
      kind: "change",
      changes: ["add"],
      flagged: { max: 0 },
    });
    expect(check.pass).toBe(false);
    expect(check.detail).toContain("1 of 1 changes flagged");
  });

  it("a change's parts are read once, by the outline's reader: kept, deduped, the malformed left out", () => {
    const read = deckEditOf({
      fileId: DECK,
      changes: [
        {
          kind: "add",
          slide: 5,
          change: "the players",
          from: {
            answerParts: [
              { answer: 1, part: "  The top   players " },
              { answer: 1, part: "The top players" },
              { answer: 0, part: "Nothing" },
              { answer: 2, part: "" },
              "The top players",
            ],
          },
        },
        {
          slide: 2,
          change: "Use the shares",
          from: { answerParts: [{ answer: 1, part: PLAYERS }] },
        },
        // A whole answer, as before: no parts on it.
        { kind: "add", slide: 6, change: "the prices", from: { answers: [2] } },
      ],
    }).edit!;
    expect(read.changes.map((c) => c.from)).toEqual([
      { answerParts: [{ answer: 1, part: PLAYERS }] },
      { answerParts: [{ answer: 1, part: PLAYERS }] },
      { answers: [2] },
    ]);
  });
});

describe("a card that names only earlier answers, cited", () => {
  it("is untouched: no line about the answer being written, nothing kept, the grader passes", async () => {
    const t = turn();
    const made = await makeFile(t.svc, {
      outline: [
        { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
        { title: "Discounters sell pods at €2.49", from: { answers: [2] } },
      ],
    });
    expect(made.text).not.toContain("Waiting on the answer you are writing now");
    t.setChat(answered(DECK_CHAT, made.offerId, text(CLOSING)));
    expect(await keepTurnCardFlags(t.svc, [made.offerId])).toEqual([]);
    expect(t.writes).toEqual([]);
    expect(
      (await cardCheck(t.svc, made.offerId, { kind: "outline", flagged: { max: 0 } })).pass
    ).toBe(true);
  });

  it("a card the grader cannot read as Start does fails its check, never passed on the rows as stored", async () => {
    const t = turn();
    const made = await makeFile(t.svc, {
      outline: [{ title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } }],
    });
    const unread = {
      store: t.svc.store,
      deckSources: async () => {
        throw new Error("the chat can't be found");
      },
    };
    const check = await cardCheck(unread, made.offerId, { kind: "outline", flagged: { max: 0 } });
    expect(check.pass).toBe(false);
    expect(check.detail).toContain("its rows could not be read as Start reads them");
  });
});
