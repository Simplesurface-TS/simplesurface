/**
 * Walk 10 Nov (staging, workspace "walk 10 nov"): the stuck card. In chat d4eb7c15, round 23865b54, Moe re-offered the
 * outline after research (offer d33ee65d). Slide 6 named the part "Growth drivers" of the answer he was writing, and
 * beside that same make_file call (step seq 88) he wrote the part under a bold line, "**Growth drivers** (for slide 6)",
 * never under a heading. The make_file result (seq 90) gave only the general rule, the card was flagged when the turn
 * ended, no model round came of it, and Make slides "waits for slide 6".
 *
 * The cure: at the offer, every part of the answer still being written that the card names is checked against what Moe
 * has written so far this turn, with Start's own matcher (deck-material.ts awaitedWritten), and the result says which are
 * found and which are not under a heading yet, with the headings he did write. Advice only: the card is still made,
 * since writing the part after the call works (round bcb27fd6, the new chat). No database, no paid call.
 */
import { describe, expect, it } from "vitest";
import {
  createOffer,
  keepTurnCardFlags,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import { makeFileTool } from "../make-file.js";
import { awaitedWritten } from "../deck-material.js";
import type { ThreadMessage } from "../../moe-next/update/material.js";
import { DECK_CHAT, DECK_SOURCES, fakeServices, THREAD, USER, WS } from "./helpers.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";

/**
 * What Moe wrote beside the make_file call in round 23865b54 (step seq 88), verbatim. Its passage marks ([S2.1]) are as
 * written before storing.
 */
const SEQ_88 = `The material's now researched. Slides 2–5 draw on what's already in the simpledoc; slide 6 needed the driver figures, which I've found. Here's the new material, then the card.

**Growth drivers** (for slide 6)

The market's growth rests on three demand streams [S2.1]:

| Driver | 2025 | Forecast | CAGR |
|---|---|---|---|
| Healthcare cold chain | US$8.72 bn | US$12.40 bn by 2031 | 5.99% [S19.1] |
| Frozen foods | INR 216.59 bn | INR 643.64 bn by 2034 | 12.86% [S3.1] |
| Frozen-food exports | ₹1,968 cr (FY25) | ₹4,809 cr by FY30 | 16% [S7.1] |

Two things to flag before you press Make slides:

- **Slide 3's "399 cold-chain projects"** is the count as of June 2024 [S34.1]. It has since moved to 395 (June 2025) [S37.1] and 409 (June 2026) [S18.1]. Your simpledoc already uses 399, so I've left the title as you wrote it — but if you want the current number, it's 409.
- **Slide 4's title** still carries your "WALK TITLE" flag. I've kept the title as "A fragmented market, 80-85% unorganised, led by Snowman and ColdEX" and dropped the flag prefix; say the word if you want to rework it.`;

/**
 * The stuck card's slide 6, as sent (seq 88): the part "Growth drivers" of the answer being written. In the record that
 * answer was answer 2; DECK_CHAT holds three answers, so here it is answer 4. Slides 2 to 5 drew on simpledoc parts in
 * the record; here they draw on the chat's earlier answers (the chat has no simpledoc), which changes nothing about
 * slide 6.
 */
const TO_COME = 4;
const ROWS = [
  { title: "India's cold-chain market will nearly double by 2034", from: { answers: [1] } },
  { title: "Government schemes have sanctioned 1,601 projects", from: { answers: [2] } },
  { title: "A fragmented market, 80-85% unorganised", from: { answers: [3] } },
  { title: "Cold-storage capacity covers less than half of production", from: { answers: [1] } },
  {
    title:
      "Growth is driven by pharma, frozen foods and exports requiring certified temperature-controlled storage.",
    message: "structure",
    from: { answerParts: [{ answer: TO_COME, part: "Growth drivers" }] },
  },
];

/** The exact words make_file now adds for the stuck chat (what PR body quotes). */
const STUCK_LINE =
  "Not written under a heading worded as named yet: slide 6, the part headed “Growth drivers”. You have written no heading line this turn. Start reads a part only from under its own heading line (a line starting with #), so bold or plain words over it are not its heading. Before you end the turn, write each one under a heading line worded as named, or offer the card again naming the part by a heading you wrote; else it is flagged on the card when the turn ends, and the card's button waits for it.";

function services(): { svc: FileServices; setChat: (c: ThreadMessage[]) => void } {
  let chat = DECK_CHAT;
  const made = fakeServices({
    model: fakeModel().model,
    deckSources: async () => ({
      messages: chat,
      sessionSources: DECK_SOURCES,
      report: null,
      turnRunning: false,
    }),
  });
  return { svc: made.svc, setChat: (c) => (chat = c) };
}

/** make_file mid-turn, on the real offer path, with what Moe has written beside his calls so far (`written`). */
async function makeFile(svc: FileServices, written?: readonly string[]) {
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
  const out = await tool(
    {
      format: "pptx",
      what: "Make me a 5-slide deck on India's cold-chain logistics market",
      title: "India's Cold-Chain Logistics Market",
      outline: ROWS,
    },
    written
  );
  // Advice, never a refusal: the card is made whatever is written.
  expect(out.segment, out.text).not.toBeNull();
  return { text: out.text, offerId: out.segment!.offerId };
}

/** The chat once the turn stores `answer` under the card. */
const stored = (offerId: string, answer: ThreadMessage["segments"]): ThreadMessage[] => [
  ...DECK_CHAT,
  {
    sequenceNum: DECK_CHAT.length + 1,
    role: "user",
    segments: [{ type: "text", text: "Looks right, go ahead" }],
    toolCalls: [],
  },
  {
    sequenceNum: DECK_CHAT.length + 2,
    role: "assistant",
    segments: [...answer, { type: "file_offer", offerId }],
    toolCalls: [],
  },
];

describe("walk 10 Nov, offer d33ee65d: the stuck card's make_file result says the part is not under a heading", () => {
  it("replayed from round 23865b54: Moe is told, in the same result, before his last message", async () => {
    const { svc } = services();
    const made = await makeFile(svc, [SEQ_88]);
    // Before this change the result held only the general rule: this line was not there.
    expect(made.text).toContain(STUCK_LINE);
    expect(made.text).not.toContain("Already written under a heading");
  });

  it("left as it was, the card is flagged when the turn ends and Start refuses, as in the walk", async () => {
    const { svc, setChat } = services();
    const made = await makeFile(svc, [SEQ_88]);
    // The answer as stored: the seq 88 text (kept as the answer, step seq 96), its marks now citations.
    setChat(
      stored(made.offerId, [
        { type: "text", text: SEQ_88.replace(/\s*\[S[\d.]+\]/g, "") },
        { type: "cite", sourceIds: ["s1"] },
      ])
    );
    expect(await keepTurnCardFlags(svc, [made.offerId])).toEqual([
      { offerId: made.offerId, slide: 6, of: "row" },
    ]);
    expect(
      (await startJob(svc, made.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })) as unknown
    ).toMatchObject({ status: 422, error: "outline_flagged" });
  });

  it("written under its heading as named, the result says it is found, and the card is not flagged", async () => {
    const { svc, setChat } = services();
    // A figure the chat's source bears out (DECK_SOURCES s1), so its cited sentence passes the figure check.
    const part = "## Growth drivers\n\nPrivate label holds 21% of pod sales";
    const made = await makeFile(svc, [part]);
    expect(made.text).toContain(
      "Already written under a heading Start reads: slide 6, the part headed “Growth drivers”."
    );
    expect(made.text).not.toContain("Not written under a heading");
    setChat(
      stored(made.offerId, [
        { type: "text", text: part },
        { type: "cite", sourceIds: ["s1"] },
        { type: "text", text: "." },
      ])
    );
    expect(await keepTurnCardFlags(svc, [made.offerId])).toEqual([]);
  });

  it("nothing written yet (the new chat, round bcb27fd6, wrote the part after the call): the card is still made", async () => {
    const { svc } = services();
    const made = await makeFile(svc, []);
    expect(made.text).toContain(
      "Not written under a heading worded as named yet: slide 6, the part headed “Growth drivers”. You have written no heading line this turn."
    );
  });

  it("no `written` passed (a caller outside a turn): no line, as before", async () => {
    const { svc } = services();
    const made = await makeFile(svc);
    expect(made.text).not.toContain("under a heading worded as named");
    expect(made.text).not.toContain("Already written under a heading");
  });
});

describe("awaitedWritten: Start's one matcher, applied to what is written so far", () => {
  const GROWTH = "Growth drivers";

  it("the earlier shapes still match: '## Slide 6 — Growth drivers' (PR 1061) and '## 1. Growth drivers — claim' (PR 1067)", () => {
    expect(awaitedWritten([GROWTH], ["## Slide 6 — Growth drivers\n\nText [S1.1]."])).toEqual({
      found: [GROWTH],
      missing: [],
      headings: ["Slide 6 — Growth drivers"],
    });
    expect(
      awaitedWritten([GROWTH], ["## 1. Growth drivers — pharma and exports lead\n\nText."]).found
    ).toEqual([GROWTH]);
    // A heading with passage marks and bold, as written before storing.
    expect(awaitedWritten([GROWTH], ["### **Growth drivers** [S2.1]\n\nText."]).found).toEqual([
      GROWTH,
    ]);
  });

  it("a wrong heading still fails: a bold line, a heading with a tail, another part, or a fenced line", () => {
    expect(awaitedWritten([GROWTH], ["**Growth drivers** (for slide 6)\n\nText."])).toEqual({
      found: [],
      missing: [GROWTH],
      headings: [],
    });
    expect(awaitedWritten([GROWTH], ["## Growth drivers (for slide 6)\n\nText."])).toEqual({
      found: [],
      missing: [GROWTH],
      headings: ["Growth drivers (for slide 6)"],
    });
    expect(awaitedWritten([GROWTH], ["## Market size\n\nText."]).missing).toEqual([GROWTH]);
    expect(awaitedWritten([GROWTH], ["```\n## Growth drivers\n```"]).missing).toEqual([GROWTH]);
  });

  it("reads every text written this turn, and lists each heading once", () => {
    const r = awaitedWritten(
      [GROWTH, "Outlook"],
      ["## Market size\n\nA.", "## Growth drivers\n\nB.\n\n## Market size\n\nC."]
    );
    expect(r).toEqual({
      found: [GROWTH],
      missing: ["Outlook"],
      headings: ["Market size", "Growth drivers"],
    });
  });
});
