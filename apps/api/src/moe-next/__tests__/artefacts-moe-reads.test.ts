/**
 * C2, Moe reads its own artefacts: the open card's rows and flags (or its changes) and each job's line in the briefing,
 * at every level, within the cap; and `read offer://…` / `read job://…` give the whole card or job, as Moe's own
 * record: no source, no read budget, and nothing from another chat or workspace.
 */
import { describe, expect, it } from "vitest";
import {
  BRIEFING_TOKEN_CAP,
  briefingAtLevels,
  briefingTokens,
  formatBriefing,
  type BriefingInput,
} from "../briefing.js";
import { newEvidence } from "../evidence.js";
import { withoutMarkers } from "../history-markers.js";
import { designCheckOf as designCheckRun } from "../../slide-maker/design-check.js";
import { runTool, type ToolCtx } from "../tools.js";
import { fileJobLine, openOfferLine } from "../../routes/moe/briefing.js";
import {
  artefactReader,
  cardText,
  jobText,
  type ArtefactRow,
} from "../../routes/moe/artefact-read.js";
import { changeCard, outlineCard } from "../../moe-content/__tests__/quickwins/artefact-probe.js";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OFFER = ID(1);
const JOB = ID(30);
const DECK = ID(41);

const input = (over: Partial<BriefingInput> = {}): BriefingInput => ({
  files: [],
  report: null,
  lastAddedTo: null,
  lastFiledAt: null,
  attention: null,
  canvas: { open: false, blockCount: 0, titles: [] },
  thread: { exploring: false, answers: 2, nudges: [], questionPending: null },
  ...over,
});

const offerBlock = (text: string) =>
  text.split("OPEN FILE OFFER\n")[1]!.split("\nA file starts")[0]!;

describe("the open card in the briefing", () => {
  const fifteen = openOfferLine({ id: OFFER, format: "pptx", detail: outlineCard(15, [3, 11]) });
  const change = openOfferLine({ id: ID(3), format: "pptx", detail: changeCard });
  const [l1, l2, l3] = briefingAtLevels(input({ openOffers: [fifteen, change] })).map(offerBlock);

  it("level 1: every row with ✓ or ✗ and why, by slide number; a change card's changes and new title", () => {
    expect(l1).toContain(
      // 28 Nov: who the card is for comes first (else Moe re-names his own reader on the next card).
      `· offer://${OFFER}: offered, not started.\n  For: "Procurement teams". 16 slides with the cover, 2 waiting: 2 "Row 1:`
    );
    expect(l1).toContain('✓ · 3 "Row 2:');
    // A title at 45 characters, why it waits at 40.
    expect(l1).toContain(
      `5 "Row 4: India's corporate legal market grew 6…" ✗ Nothing to draw on yet for answer 9: re… · 6 "Row 5:`
    );
    expect(l1).toContain('16 "Row 15:');
    expect(l1).toContain(
      `offer://${ID(3)} · document://${DECK}: offered, not started.\n  5 changes: change 2: "Shorter headline" · change 3: "Lead with the margin" · add after 6: "Three firms lead the market" · remove 4 · move 5 to 2 · new title "Law firms 2027"`
    );
  });

  it("level 2: the waiting rows only", () => {
    expect(l2).toContain("16 slides with the cover, 2 waiting: 5 ");
    expect(l2).toContain(" · 13 ");
    expect(l2).not.toContain("✓");
    expect(l2).toContain("5 changes: change 2:");
  });

  it("level 3: the counts and the waiting slides' numbers", () => {
    expect(l3).toContain("16 slides with the cover; waiting: slides 5, 13.");
    expect(l3).toContain("5 changes, to slides 2, 3, 4, 5, 6.");
    expect(l3).not.toContain("Row 1");
  });

  it("a card past 15 rows says how many more and where the whole card is", () => {
    const big = openOfferLine({ id: OFFER, format: "pptx", detail: outlineCard(17, []) });
    const [one] = briefingAtLevels(input({ openOffers: [big] })).map(offerBlock);
    expect(one).toContain(`18 slides with the cover, none waiting: 2 "Row 1:`);
    expect(one).toContain(`and 2 more (offer://${OFFER})`);
  });

  it("a waiting row past the first 15 is still shown", () => {
    const big = openOfferLine({ id: OFFER, format: "pptx", detail: outlineCard(17, [16]) });
    const [one] = briefingAtLevels(input({ openOffers: [big] })).map(offerBlock);
    expect(one).toContain(`16 "Row 15:`);
    expect(one).not.toContain(`17 "Row 16:`);
    expect(one).toMatch(/· 18 "Row 17: .*✗ .* · and 1 more \(offer:\/\//);
  });

  it("a change card with only a new title says just that", () => {
    const retitle = openOfferLine({
      id: OFFER,
      format: "pptx",
      detail: { documentTitle: "Retitle", hints: { edit: { fileId: DECK, title: "New name" } } },
    });
    const [one] = briefingAtLevels(input({ openOffers: [retitle] })).map(offerBlock);
    expect(one).toContain(`document://${DECK}: offered, not started.\n  new title "New name"`);
  });
});

describe("the job line", () => {
  it("steps down 700 / 300 / 160 characters, its addresses never cut", () => {
    const long = `made (12 slides). ${"Worth a look: slides 4, 7. ".repeat(40)}`;
    const j = fileJobLine({
      id: JOB,
      format: "pptx",
      status: "done",
      resultDocumentId: DECK,
      detail: { title: "Law firms", units: long },
    });
    const lines = briefingAtLevels(input({ filesMade: [j] })).map(
      (t) => t.split("(newest first)\n")[1]!.split("\n")[0]!
    );
    const after = (l: string) => l.split(`job://${JOB} · document://${DECK}: `)[1]!;
    // At most 700 / 300 / 160, the cut ending in "…" (a space before it is dropped).
    const lengths = lines.map((l) => after(l).length);
    [700, 300, 160].forEach((max, i) => {
      expect(lengths[i]).toBeLessThanOrEqual(max);
      expect(lengths[i]).toBeGreaterThanOrEqual(max - 2);
    });
    expect(after(lines[2]!).endsWith("…")).toBe(true);
  });
});

/** The worst case (§2): 20 files, 20 answers, a 40-row card with 6 flags, 4 jobs with 700-character lines. */
function worst(): BriefingInput {
  return input({
    files: Array.from({ length: 20 }, (_, i) => ({
      documentId: ID(100 + i),
      name: `A long file name number ${i} with many words in it to fill the briefing to the brim.pdf`,
      format: "pdf",
      addedAt: new Date(Date.UTC(2026, 9, 1 + i)),
      readByMoe: i % 2 === 0,
    })),
    filesMade: Array.from({ length: 4 }, (_, i) =>
      fileJobLine({
        id: ID(300 + i),
        format: "pptx",
        status: "done",
        resultDocumentId: ID(400 + i),
        detail: {
          title: `A deck with a long title that runs on and on, number ${i}, for the board`,
          units: `12 slides. ${"Worth a look: slides 4, 7. ".repeat(30)}`.slice(0, 700),
        },
      })
    ),
    openOffers: [
      openOfferLine({ id: OFFER, format: "pptx", detail: outlineCard(40, [3, 9, 14, 20, 27, 35]) }),
    ],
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
  });
}

describe("the worst case fits the cap", () => {
  it("level 3 is within 1,200 tokens without the hard cut, every id kept", () => {
    const levels = briefingAtLevels(worst());
    // C2 measured 2,782 / 1,697 / 1,067 tokens at levels 1 / 2 / 3.
    expect(briefingTokens(levels[2]!)).toBeLessThanOrEqual(BRIEFING_TOKEN_CAP);
    const text = formatBriefing(worst());
    expect(text).not.toContain("(The briefing was cut to fit.)");
    expect(text).toContain(`offer://${OFFER}`);
    for (let i = 0; i < 4; i++)
      expect(text).toContain(`job://${ID(300 + i)} · document://${ID(400 + i)}`);
    expect(text).toContain("41 slides with the cover; waiting: slides 5, 11, 16, 22, 29, 37.");
    expect(text).toContain("THREAD\n20 answers so far.");
  });

  it("a 40-row first outline whose every row names nothing fits too, each row marked as Start reads it", () => {
    // Before sign-off its card shows no flag (lib/file-jobs.ts awaitingSignOff); Moe's view still says it, every row.
    const detail = outlineCard(40, []);
    const first = {
      ...detail,
      hints: { ...detail.hints, firstOutline: true },
      outline: detail.outline.map((r) => ({ ...r, from: {}, fromLabel: "Nothing named yet" })),
    };
    const all: BriefingInput = {
      ...worst(),
      openOffers: [openOfferLine({ id: OFFER, format: "pptx", detail: first })],
    };
    const levels = briefingAtLevels(all);
    expect(briefingTokens(levels[2]!)).toBeLessThanOrEqual(BRIEFING_TOKEN_CAP);
    const text = formatBriefing(all);
    expect(text).not.toContain("(The briefing was cut to fit.)");
    expect(text).toContain(`offer://${OFFER}`);
    expect(offerBlock(levels[2]!)).toContain(
      `41 slides with the cover; waiting: slides ${Array.from({ length: 40 }, (_, i) => i + 2).join(", ")}.`
    );
    expect(offerBlock(levels[0]!)).toContain('41 "Row 40:');
    expect(offerBlock(levels[0]!)).not.toContain("✓");
  });

  it("a 40-change card of new slides, 6 of them waiting, fits too, and the waiting ones are named (C3b)", () => {
    const waiting = [3, 9, 14, 20, 27, 35];
    const changes = Array.from({ length: 40 }, (_, i) => ({
      kind: "add",
      slide: i + 2,
      change: `a new slide on the market's players and their share, number ${i + 1}`,
      headline: `New slide ${i + 1}: three firms lead the market by deal value and headcount`,
      from: { answers: [(i % 20) + 1] },
      fromLabel:
        "From: the answer “The heading of answer 1, which runs well past fifty characters”",
      ...(waiting.includes(i)
        ? { flag: "Nothing to draw on yet: Moe writes what this slide shows first." }
        : {}),
    }));
    const withAdds: BriefingInput = {
      ...worst(),
      openOffers: [
        openOfferLine({
          id: OFFER,
          format: "pptx",
          detail: { documentTitle: "Law firms", hints: { edit: { fileId: ID(400), changes } } },
        }),
      ],
    };
    const levels = briefingAtLevels(withAdds);
    expect(briefingTokens(levels[2]!)).toBeLessThanOrEqual(BRIEFING_TOKEN_CAP);
    const text = formatBriefing(withAdds);
    expect(text).not.toContain("(The briefing was cut to fit.)");
    expect(text).toContain("Waiting: the new slide after 5, 11, 16, 22, 29, 37.");
    // Level 1: a waiting new slide is never left out, and it says why.
    expect(levels[0]).toContain("add after 37:");
    expect(levels[0]).toContain("✗ Nothing to draw on yet");
  });
});

/* ───────────────────────── read offer:// and job:// ───────────────────────── */

const row = (over: Partial<ArtefactRow>): ArtefactRow => ({
  id: OFFER,
  kind: "offer",
  format: "pptx",
  status: "open",
  detail: {},
  offerId: null,
  resultDocumentId: null,
  ...over,
});

/** A loader that holds this chat's rows only, as dbArtefact's query does (this workspace and this chat). */
const thisChat = (rows: ArtefactRow[]) => async (kind: "offer" | "job", id: string) =>
  rows.find((r) => r.kind === kind && r.id === id) ?? null;

describe("read offer:// and job://", () => {
  const card = row({ detail: outlineCard(6, [5]) });
  const job = row({
    id: JOB,
    kind: "job",
    status: "done",
    offerId: OFFER,
    resultDocumentId: DECK,
    detail: {
      title: "Law firms",
      units: "7 slides",
      resultLine: "made; nothing left to fix.",
      costUsd: 0.18,
    },
  });
  const read = artefactReader(thisChat([card, job]));

  it("a card reads whole: every row with its From label and flag", async () => {
    const text = (await read(`offer://${OFFER}`))!;
    expect(text).toBe(cardText(card));
    expect(text).toContain(
      `Card offer://${OFFER} (open, not started): Slides "The Indian corporate law firm market".`
    );
    expect(text).toContain("For: Procurement teams.");
    for (let i = 0; i < 6; i++) expect(text).toContain(`${i + 2} · "Row ${i + 1}:`);
    expect(text).toContain("· From: the answer “The market and its growth”");
    expect(text).toContain(
      '7 · "Row 6: India\'s corporate legal market grew 62% over the last five years" · From: the answer “The market and its growth” · waiting: Nothing to draw on yet for answer 9: remove it, or ask Moe to write it.'
    );
  });

  it("a change card names its deck and every change", () => {
    const text = cardText(row({ detail: changeCard }));
    expect(text).toContain(`It changes the deck document://${DECK}.`);
    expect(text).toContain('- add a slide after slide 6: "Three firms lead the market"');
    expect(text).toContain("- remove slide 4");
    expect(text).toContain('- a new title: "Law firms 2027"');
  });

  it("a job reads its outcome, its card, its file and its cost", async () => {
    const text = (await read(` job://${JOB}`))!;
    expect(text).toBe(jobText(job));
    expect(text).toContain(`File job job://${JOB} (made): Slides "Law firms".`);
    expect(text).toContain(`Started from the card offer://${OFFER}.`);
    expect(text).toContain(`The file: document://${DECK}.`);
    expect(text).toContain("What the checks found: made; nothing left to fix.");
    expect(text).toContain("It cost $0.18.");
  });

  it("an id of another chat or workspace, or no id, reads as not found; anything else is not an artefact", async () => {
    const notFound = /^No card or file job of this chat has that address/;
    expect(await read(`offer://${ID(999)}`)).toMatch(notFound);
    expect(await read(`job://${OFFER}`)).toMatch(notFound); // a card's id is not a job's
    expect(await read("offer://")).toMatch(notFound);
    expect(await read(`document://${DECK}`)).toBeNull();
    expect(await read("https://example.com")).toBeNull();
  });

  it("through the read tool: no evidence source, no read budget, no spend", async () => {
    const ev = newEvidence();
    let spent = 0;
    const ctx: ToolCtx = {
      ev,
      spend: (usd) => (spent += usd),
      budget: { searches: 0, reads: 0 },
      used: { searches: 0, reads: 0, docs: 0 },
      activity: () => {},
      readArtefact: read,
    };
    const res = await runTool("read", JSON.stringify({ source: `offer://${OFFER}` }), ctx);
    expect(res.text).toBe(cardText(card));
    expect(ev.sources).toEqual([]);
    expect(ctx.used).toEqual({ searches: 0, reads: 0, docs: 0 });
    expect(spent).toBe(0);
  });
});

describe("the card's own words, echoed in an answer", () => {
  it("a dollar amount or a bracket from a card line is left as written; its address goes", () => {
    const said = "Your balance is $1.20 (about two decks); Make is on the card.";
    expect(withoutMarkers(said)).toBe(said);
    expect(withoutMarkers(`Your balance is $1.20 (offer://${OFFER}).`)).toBe(
      "Your balance is $1.20."
    );
  });
});

describe("the design check (C6) in the job line and the job read", () => {
  // A stored C6 outcome: 5 found, the fix round changed slides 2, 4 and 6 and fixed 3; 2 left.
  const finding = (page: number, fix?: string) => ({
    page,
    text: `The right half of slide ${page} is empty.`,
    severity: "medium" as const,
    ...(fix ? { fix } : {}),
  });
  const outcome = {
    made: 7,
    designCheck: designCheckRun({
      looked: [2, 3, 4, 5, 6, 7],
      first: { flags: [finding(2), finding(4), finding(4), finding(6), finding(7)], unchecked: [] },
      fixRound: true,
      changed: [2, 4, 6],
      again: { flags: [finding(4, "Move the chart left"), finding(7)], unchecked: [] },
    }).check,
  };
  const detail = { title: "Law firms", units: "7 slides", outcome };

  it("the job line ends with the summary, never cut, at every level", () => {
    const j = fileJobLine({
      id: JOB,
      format: "pptx",
      status: "done",
      resultDocumentId: DECK,
      detail,
    });
    expect(j.design).toBe("Design check: 5 found, 3 fixed on slides 2, 4, 6; 2 left: slides 4, 7.");
    for (const text of briefingAtLevels(input({ filesMade: [j] })))
      expect(text).toContain(
        `job://${JOB} · document://${DECK}: made (7 slides). Design check: 5 found, 3 fixed on slides 2, 4, 6; 2 left: slides 4, 7.`
      );
  });

  it("read job:// lists the summary, the pages the fix round changed, and each finding left with its fix", () => {
    const text = jobText(
      row({ id: JOB, kind: "job", status: "done", resultDocumentId: DECK, detail })
    );
    expect(text).toContain(
      "Design check: 5 found, 3 fixed on slides 2, 4, 6; 2 left: slides 4, 7."
    );
    expect(text).toContain("- Its fix round changed slides 2, 4, 6.");
    expect(text).toMatch(
      /- Slide 4: The right half of slide 4 is empty\. Fix: Move the chart left/
    );
    expect(text).toContain("- Slide 7: The right half of slide 7 is empty.");
  });

  it("a job from before C6 has no design line", () => {
    const j = fileJobLine({
      id: JOB,
      format: "pptx",
      status: "done",
      detail: { title: "Old", units: "6 slides" },
    });
    expect(j.design).toBeUndefined();
    expect(
      jobText(row({ id: JOB, kind: "job", status: "done", detail: { title: "Old" } }))
    ).not.toContain("Design check");
  });
});
