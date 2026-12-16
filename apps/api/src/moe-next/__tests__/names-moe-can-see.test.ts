/**
 * C1, names Moe can see: one numbering of the chat's answers everywhere (the history's `[Answer n]`, the briefing's
 * THREAD list, the outline's `from.answers`), cards and jobs by address in the history and the briefing, one form for
 * a file (document://), and none of these marks ever reaching the analyst (§8.4).
 */
import { describe, expect, it } from "vitest";
import type { LedgerEntry, Source } from "@simplesurface/shared";
import {
  answerNumbers,
  researchAnswers,
  UPDATE_TOOL,
  type ThreadMessage,
} from "../update/material.js";
import { earlierHistory, ledgerCallRecord } from "../history-did.js";
import { withoutMarkers } from "../history-markers.js";
import { addPassage, documentIdOf, newEvidence, webSource } from "../evidence.js";
import { extractClaims } from "../cite.js";
import {
  BRIEFING_TOKEN_CAP,
  briefingAtLevels,
  briefingTokens,
  formatBriefing,
  type BriefingInput,
} from "../briefing.js";
import { answerList, chatImages } from "../../routes/moe/briefing.js";
import { answerToSegments, mintEvidenceSources } from "../../routes/moe/harness-turn.js";
import { deckMaterial } from "../../document-agents/deck-material.js";
import { deckEditOf } from "../../document-agents/deck-edit.js";
import { createOffer } from "../../lib/file-jobs.js";
import { fakeServices, THREAD, USER, WS } from "../../document-agents/__tests__/helpers.js";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OFFER = ID(901);
const JOB = ID(902);
const DECK = ID(903);

const TABLE: LedgerEntry = {
  seq: 1,
  tool: "place_on_canvas",
  what: "place_on_canvas",
  outcome: "done",
  kind: "table",
  onCanvas: true,
  ids: { block: "b1" },
  landed: true,
  pass: "first",
};

let seq = 0;
const msg = (
  role: "user" | "assistant",
  text: string,
  more: { segments?: unknown[]; toolCalls?: unknown[] } = {}
): ThreadMessage =>
  ({
    sequenceNum: ++seq,
    role,
    segments: [...(text ? [{ type: "text", text }] : []), ...(more.segments ?? [])],
    toolCalls: more.toolCalls ?? [],
  }) as ThreadMessage;

/**
 * answer · a turn stopped before its answer (a ledger, no text) · an offer-only turn with one line · an /update
 * exchange · answer · a started job's own row (no text).
 */
function chat(): ThreadMessage[] {
  seq = 0;
  return [
    msg("user", "How big is the market?"),
    msg("assistant", "## The market\n\nThe market is large and growing."),
    msg("user", "Compare the peers on the canvas."),
    msg("assistant", "", {
      toolCalls: [ledgerCallRecord("r2", { ended: "stopped", entries: [TABLE] })],
    }),
    msg("user", "Make slides on the first one."),
    msg("assistant", "Here is the outline for your slides.", {
      segments: [{ type: "file_offer", offerId: OFFER }],
    }),
    msg("user", "/update"),
    msg("assistant", "The simpledoc took in two answers.", {
      toolCalls: [{ tool_use_id: "u1", name: UPDATE_TOOL, output: {} }],
    }),
    msg("user", "Who are the top players?"),
    msg("assistant", "## Top players\n\nThree firms lead the market."),
    msg("assistant", "", { segments: [{ type: "file_job", jobId: JOB }] }),
  ];
}

describe("one numbering of the chat's answers", () => {
  it("numbers the answer, the offer-only line and the last answer 1, 2, 3; the stopped turn, /update and the job row none", () => {
    const m = chat();
    const n = answerNumbers(m);
    expect([...n]).toEqual([
      [1, 1],
      [5, 2],
      [9, 3],
    ]);
    const answers = researchAnswers(m);
    for (const [i, k] of n) expect(answers[k - 1]!.m).toBe(m[i]);
    expect(answers.map((a) => a.question)).toEqual([
      "How big is the market?",
      "Make slides on the first one.",
      "Who are the top players?",
    ]);
  });

  it("the history marks the same messages [Answer 1], [Answer 2], [Answer 3], keeps the stopped turn's line, and marks the card and the job", () => {
    const h = earlierHistory(chat() as never);
    const texts = h.map((x) => x.text);
    expect(texts[1]).toBe("[Answer 1]\n## The market\n\nThe market is large and growing.");
    expect(texts[3]).toMatch(
      /^\[The analyst stopped this turn before the answer\. By then Moe had: /
    );
    expect(texts[3]).not.toMatch(/\[Answer/);
    expect(texts[5]).toBe(
      `[Answer 2]\nHere is the outline for your slides.\n\n[Card offer://${OFFER}]`
    );
    expect(texts[7]).toBe("The simpledoc took in two answers.");
    // The job's own row joins the answer before it: never two Moe messages in a row.
    expect(texts[9]).toBe(
      `[Answer 3]\n## Top players\n\nThree firms lead the market.\n\n[File job job://${JOB}, started from its card]`
    );
    expect(h).toHaveLength(10);
    expect(h.every((x, i) => i === 0 || x.role !== h[i - 1]!.role)).toBe(true);
  });

  it("a row naming answer 3 draws on the message the history marks [Answer 3] (the one-derivation pin)", () => {
    const m = chat();
    // Answer 3 cites its source after the stop: only an answer's cited content is slide material (citedOnly).
    const cited = m.map((x) =>
      x.sequenceNum === 10
        ? { ...x, segments: [...x.segments, { type: "cite", sourceIds: ["s1"] }] }
        : x
    ) as ThreadMessage[];
    const deck = deckMaterial(
      {
        messages: cited,
        sessionSources: [{ sourceId: "s1", url: "https://example.com/firms", title: "Firms" }],
        report: null,
      },
      [{ title: "Who leads", from: { answers: [3] } }],
      "Law firms"
    );
    expect(deck.rows[0]!.flag).toBeNull();
    expect(deck.rows[0]!.fromLabel).toContain("Top players");
    const marked = earlierHistory(m as never).find((x) => x.text.startsWith("[Answer 3]"));
    expect(marked!.text).toContain("## Top players");
    expect(deck.facts.sources.find((s) => s.id === "A3")!.text).toContain("Three firms lead");
  });

  it("THREAD lists the answers by the same numbers, each by its first heading, else its question", () => {
    const rows = chat().map((m, i) => ({ ...m, id: `m${i}`, createdAt: new Date(0) }));
    expect(answerList(rows)).toEqual([
      { n: 1, label: "The market" },
      { n: 2, label: "Make slides on the first one." },
      { n: 3, label: "Top players" },
    ]);
  });
});

describe("pictures by the same numbers", () => {
  it("a picture is drawn in the answer the history numbers; /update and a job row never shift it", () => {
    seq = 0;
    const pic = (id: string) => ({ type: "image", imageId: id, alt: id, widthPx: 8, heightPx: 8 });
    const m = [
      msg("user", "How big is the market?"),
      msg("assistant", "Large."),
      msg("user", "/update"),
      msg("assistant", "The simpledoc took it in.", {
        toolCalls: [{ tool_use_id: "u1", name: UPDATE_TOOL, output: {} }],
      }),
      msg("assistant", "", { segments: [{ type: "file_job", jobId: JOB }] }),
      msg("user", "Draw the leaders."),
      msg("assistant", "Here they are.", { segments: [pic("img-2")] }),
    ];
    expect(chatImages(m as never, null).map((i) => [i.id, i.turn])).toEqual([["img-2", 2]]);
    expect(earlierHistory(m as never).find((x) => x.text.includes("Here they are"))!.text).toMatch(
      /^\[Answer 2\]/
    );
  });
});

describe("one form for a file", () => {
  it("documentIdOf takes the address or the bare id", () => {
    expect(documentIdOf(` document://${DECK} `)).toBe(DECK);
    expect(documentIdOf(`DOCUMENT://${DECK}/slide/2`)).toBe(DECK);
    expect(documentIdOf(DECK)).toBe(DECK);
    expect(documentIdOf("document://")).toBe("");
  });

  it("an edit named by the briefing's address carries the bare id, and the offer finds the deck", async () => {
    expect(
      deckEditOf({ fileId: `document://${DECK}`, changes: [{ slide: 2, change: "Shorter" }] }).edit
        ?.fileId
    ).toBe(DECK);
    expect(
      deckEditOf({ fileId: "document://", changes: [{ slide: 2, change: "x" }] }).edit
    ).toBeNull();
    const seen: string[] = [];
    const { svc } = fakeServices({
      fileOf: async (_ws, id) => {
        seen.push(id);
        return id === DECK ? { title: "Law firms.pptx", format: "pptx" } : null;
      },
      heldBy: async () => null,
    });
    const offer = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "shorter slide 2" },
      hints: {
        edit: { fileId: `document://${DECK}`, changes: [{ slide: 2, change: "Shorter" }] } as never,
      },
    });
    expect(seen).toEqual([DECK]);
    expect("error" in offer).toBe(false);
    expect((offer as { edit?: { fileId: string } }).edit?.fileId).toBe(DECK);
  });
});

/* ───────────────────────── the briefing ───────────────────────── */

const longName = (i: number) =>
  `A long file name number ${i} with many words in it to fill the briefing to the brim.pdf`;

/** C1's worst case: 20 files, 20 answers with long labels, 4 jobs with their files, 3 open offers, a report. */
function worst(): BriefingInput {
  return {
    files: Array.from({ length: 20 }, (_, i) => ({
      documentId: ID(100 + i),
      name: longName(i),
      format: "pdf",
      addedAt: new Date(Date.UTC(2026, 9, 1 + i)),
      readByMoe: i % 2 === 0,
    })),
    filesMade: Array.from({ length: 4 }, (_, i) => ({
      id: ID(300 + i),
      fileId: ID(400 + i),
      kind: "Slides",
      format: "pptx",
      title: `A deck with a long title that runs on and on, number ${i}, for the board`,
      status: "done" as const,
      line: `made (12 slides). ${"Worth a look: slides 4, 7. ".repeat(5)}`.trim(),
    })),
    openOffers: Array.from({ length: 3 }, (_, i) => ({
      id: ID(500 + i),
      kind: "Slides",
      title: `An outline card with a long title, number ${i}, for the investment committee`,
      ...(i === 0 ? { fileId: ID(400) } : {}),
    })),
    report: {
      documentId: ID(1),
      title: "Indian corporate law firms",
      aim: "Size the market and name who leads it",
      parts: Array.from({ length: 6 }, (_, i) => ({
        sid: `s${i}`,
        where: `${i + 1} · Part ${i + 1} with a longer name`,
        words: 300 * i,
        empty: i === 0,
        cites: i,
        tables: i % 2,
        edited: false,
        unseen: 0,
      })),
      words: 4_500,
      tables: 3,
      unseen: 0,
    },
    lastAddedTo: "2 · Part 2",
    lastFiledAt: "2026-10-20T10:00:00.000Z",
    attention: {
      activeDocumentId: ID(100),
      docPanelOpen: true,
      openTabs: Array.from({ length: 6 }, (_, i) => ({
        documentId: ID(100 + i),
        lastActiveAt: "2026-10-20T11:00:00.000Z",
      })),
      previousOpenTabIds: [ID(100)],
    },
    canvas: {
      open: true,
      blockCount: 12,
      titles: Array.from({ length: 12 }, (_, i) => `Block ${i}`),
    },
    thread: {
      exploring: false,
      answers: 20,
      answerList: Array.from({ length: 20 }, (_, i) => ({
        n: i + 1,
        label: `The heading of answer ${i + 1}, which runs well past fifty characters`,
      })),
      nudges: [],
      questionPending: "Which year should the totals use?",
    },
  };
}

describe("the briefing names jobs, offers and answers", () => {
  it("every level carries each job's, file's and offer's address: ids are never cut", () => {
    const input = worst();
    for (const text of briefingAtLevels(input)) {
      for (const j of input.filesMade!) {
        expect(text).toContain(`job://${j.id} · document://${j.fileId}`);
      }
      for (const o of input.openOffers!) expect(text).toContain(`offer://${o.id}`);
      expect(text).toContain(`offer://${ID(500)} · document://${ID(400)}`);
    }
  });

  it("THREAD lists the newest 12 answers at level 1, 5 at level 2, the count at level 3", () => {
    const [l1, l2, l3] = briefingAtLevels(worst()).map(
      (t) => t.split("THREAD\n")[1]!.split("\n")[0]!
    );
    expect(l1).toMatch(
      /^20 answers so far: 9 "The heading of answer 9, which runs well past fif…" · 10 /
    );
    expect(l1).toContain("· 20 ");
    expect(l1).not.toContain(" 8 ");
    expect(l2).toMatch(/^20 answers so far: 16 "/);
    expect(l3).toBe("20 answers so far.");
  });

  it("the worst case fits the cap at level 3 without the hard cut", () => {
    const levels = briefingAtLevels(worst()).map(briefingTokens);
    // C1 measured 2,074 / 1,495 / 1,141 tokens at levels 1 / 2 / 3.
    expect(levels[2]).toBeLessThanOrEqual(BRIEFING_TOKEN_CAP);
    const text = formatBriefing(worst());
    expect(text).not.toContain("(The briefing was cut to fit.)");
    expect(text).toContain("THREAD\n");
  });
});

/* ───────────────────────── §8.4: the analyst never sees them ───────────────────────── */

describe("Moe's own marks never reach the analyst", () => {
  const ECHO = [
    "[Answer 4]",
    "The market grew 12% in 2025 [S1.1]. As in [Answer 2], three firms lead.",
    `The card is ready [Card offer://${OFFER}] and the deck [File job job://${JOB}, started from its card] is made.`,
    `See the deck (document://${DECK}) or [the deck](document://${DECK}), and offer://${OFFER}, job://${JOB}.`,
    "[Moe did: Placed on the canvas: a table]",
    "[The analyst stopped this turn before the answer. Nothing had been done yet.]",
    "[The 2 earliest turns of this chat are not shown: they did not fit.]",
    "Read more in [The Economist](https://economist.example/x).",
  ].join("\n\n");

  it("an answer echoing every mark shows none of them; the citation keeps its chip and label", () => {
    const ev = newEvidence();
    const page = webSource(ev, { url: "https://a.example/r", title: "Report A" });
    addPassage(ev, page, "The market grew 12% in 2025.");
    let k = 0;
    const minted = mintEvidenceSources(ev, (raw) => ({ source_id: `s${++k}`, ...raw }) as Source);
    const claims = extractClaims(ECHO, ev).map((c) => ({ ...c, verdict: "supported" as const }));
    const { segments, labels } = answerToSegments(ECHO, claims, minted.idMap, "cite");
    const shown = segments.flatMap((s) => (s.type === "text" ? [s.text] : [])).join("");
    for (const mark of [
      "[Answer",
      "[Card",
      "[File job",
      "document://",
      "offer://",
      "job://",
      "[Moe did",
      "[The analyst stopped",
      "earliest turns",
    ])
      expect(shown).not.toContain(mark);
    expect(shown).toContain("As in answer 2, three firms lead.");
    expect(shown).toContain("See the deck or the deck, and");
    expect(shown).toContain("The card is ready and the deck is made.");
    expect(shown).toContain("[The Economist](https://economist.example/x)");
    expect(shown.startsWith("The market grew 12% in 2025")).toBe(true);
    const cite = segments.find((s) => s.type === "cite");
    expect(cite).toMatchObject({ sourceIds: ["s1"], claim: "The market grew 12% in 2025." });
    expect(labels).toEqual([{ toolUseId: "cite-1", label: "grounded" }]);
  });

  it("text with no mark comes back as it was", () => {
    const plain = "## The market\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n- one\n- [ ] two\n";
    expect(withoutMarkers(plain)).toBe(plain);
  });
});
