/**
 * C2, Moe reads its own artefacts: the open card in the briefing at each level (routes/moe/briefing.ts openOfferLine,
 * moe-next/briefing.ts OFFER_ROWS) and what `read offer://…` / `read job://…` return (routes/moe/artefact-read.ts),
 * from fixed card and job rows.
 */
import {
  briefingAtLevels,
  firstOutlineNote,
  waitingCardNote,
  formatBriefing,
  openOffersBlock,
  type BriefingInput,
} from "../../../moe-next/briefing.js";
import { fileJobLine, openOfferLine } from "../../../routes/moe/briefing.js";
import {
  artefactReader,
  cardText,
  jobText,
  type ArtefactRow,
} from "../../../routes/moe/artefact-read.js";
import { json } from "./harness.js";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A new deck's card: `rows` rows, the ones at `flagged` (0-based) waiting. */
export const outlineCard = (
  rows: number,
  flagged: number[],
  extra: Record<string, unknown> = {}
) => ({
  documentTitle: "The Indian corporate law firm market",
  units: `${rows + 1} slides`,
  outline: Array.from({ length: rows }, (_, i) => ({
    id: `r${i + 1}`,
    title: `Row ${i + 1}: India's corporate legal market grew 62% over the last five years`,
    from: { answers: [2] },
    fromLabel: "From: the answer “The market and its growth”",
    ...(flagged.includes(i)
      ? { flag: "Nothing to draw on yet for answer 9: remove it, or ask Moe to write it." }
      : {}),
  })),
  hints: { reader: "Procurement teams" },
  ...extra,
});

/** Walk 5 Dec: a long deck's card, 20 rows in two sections, its maker adding an opener before each and a summary. */
const sectionedCard = () => {
  const c = outlineCard(20, []);
  return {
    ...c,
    units: "24 slides",
    outline: c.outline.map((r, i) => ({ ...r, section: `Section ${Math.floor(i / 10) + 1}` })),
  };
};

export const changeCard = {
  documentTitle: "Law firms",
  units: "slides 2 and 3 changed, 1 added",
  hints: {
    edit: {
      fileId: ID(41),
      title: "Law firms 2027",
      changes: [
        { kind: "change", slide: 2, change: "Shorter headline" },
        { slide: 3, change: "Lead with the margin" },
        {
          kind: "add",
          slide: 6,
          change: "the top players",
          headline: "Three firms lead the market",
        },
        { kind: "remove", slide: 4, change: "" },
        // 3.5.12: a slide moved by asking.
        { kind: "move", slide: 5, to: 2, change: "" },
      ],
    },
  },
};

/**
 * A change card's new slides and changes read from what they name (C3b; a change since 4 Nov): one of each with
 * material, one of each waiting.
 */
const addCard = {
  documentTitle: "Law firms",
  units: "2 slides added",
  hints: {
    edit: {
      fileId: ID(41),
      changes: [
        {
          kind: "add",
          slide: 5,
          change: "the top players",
          headline: "Three firms lead the market",
          from: { answers: [3] },
          fromLabel: "From: the answer “Top players”",
        },
        {
          kind: "add",
          slide: 6,
          change: "the outlook",
          fromLabel: "Nothing named yet",
          flag: "Nothing to draw on yet: Moe writes what this slide shows first.",
        },
        {
          slide: 2,
          change: "use the 2025 figures",
          from: { answers: [3] },
          fromLabel: "From: the answer “Top players”",
        },
        {
          slide: 3,
          change: "name the suppliers",
          from: { parts: ["Suppliers"] },
          fromLabel: "From: simpledoc part “Suppliers”",
          flag: "Nothing to draw on yet for simpledoc part “Suppliers”: Moe writes it first.",
          waits: true,
        },
      ],
    },
  },
};

const offers = (): BriefingInput["openOffers"] => [
  openOfferLine({ id: ID(1), format: "pptx", detail: outlineCard(5, [4]) }),
  openOfferLine({ id: ID(2), format: "pptx", detail: outlineCard(17, []) }),
  openOfferLine({ id: ID(3), format: "pptx", detail: changeCard }),
  openOfferLine({
    id: ID(4),
    format: "pptx",
    detail: {
      ...outlineCard(39, [6, 9]),
      blocked: {
        reason: "balance_low",
        text: "Your balance is $1.20; these slides need about $3.",
      },
      signOff: { capUsd: 14.5, estimateUsd: 9.4, slides: 40 },
    },
  }),
  openOfferLine({
    id: ID(5),
    format: "pptx",
    detail: { documentTitle: "Retitle", hints: { edit: { fileId: ID(42), title: "New name" } } },
  }),
  openOfferLine({ id: ID(6), format: "pptx", detail: addCard }),
];

const brief = (): BriefingInput => ({
  files: [],
  openOffers: offers(),
  filesMade: [
    fileJobLine({
      id: ID(30),
      format: "pptx",
      status: "done",
      resultDocumentId: ID(41),
      detail: { title: "Law firms", units: "6 slides" },
    }),
  ],
  report: null,
  lastAddedTo: null,
  lastFiledAt: null,
  attention: null,
  canvas: { open: false, blockCount: 0, titles: [] },
  thread: { exploring: false, answers: 2, nudges: [], questionPending: null },
});

/** S6: a card the analyst changed (their edits saved on it): row 2 removed, row 3 first, row 1 retitled. */
const editedCard = () =>
  outlineCard(3, [], {
    title: "Law firms",
    kept: {
      v: 2,
      outline: [
        { id: "r3", title: "" },
        { id: "r1", title: "The market grew 62% in five years" },
      ],
      title: "Law firms in India",
      thesis: "The growth is in the mid-tier firms",
      // 28 Nov: the reader changed on the card is theirs (OFFER_ROWS reader_theirs, ARTEFACT card_reader_theirs).
      reader: "The general counsel",
    },
  });

/** 28 Nov (live walk C4): a first outline of 8 rows, before research, the analyst's reader, sentence and two titles. */
const firstOutline = () => ({
  id: ID(8),
  format: "pptx",
  detail: outlineCard(7, [], {
    title: "European residential heat pump market to 2030",
    hints: {
      reader: "our board",
      thesis: "Europe's heat pump market is growing fast, but the pace depends on policy.",
      firstOutline: true,
    },
    kept: {
      v: 2,
      outline: [
        { id: "r1", title: "" },
        { id: "r2", title: "" },
        { id: "r3", title: "Sales fell 23% in 2024 and have not recovered" },
        { id: "r4", title: "" },
        { id: "r5", title: "" },
        { id: "r6", title: "" },
        { id: "r7", title: "" },
      ],
      thesis: "Europe's heat pump market is in a slump that policy alone will not end.",
      reader: "Investors",
    },
  }),
});

/** The OPEN FILE OFFER block of a briefing (up to the next blank line). */
const openOfferBlockOf = (text: string) => {
  const at = text.indexOf("OPEN FILE OFFER");
  if (at < 0) return "(no OPEN FILE OFFER block)";
  const end = text.indexOf("\n\n", at);
  return text.slice(at, end < 0 ? undefined : end);
};

const card = (status: string, detail: unknown, id = ID(1)): ArtefactRow => ({
  id,
  kind: "offer",
  format: "pptx",
  status,
  detail,
  offerId: null,
  resultDocumentId: null,
});
const job = (status: string, detail: unknown, more: Partial<ArtefactRow> = {}): ArtefactRow => ({
  id: ID(30),
  kind: "job",
  format: "pptx",
  status,
  detail,
  offerId: ID(1),
  resultDocumentId: null,
  ...more,
});

export async function composeArtefacts(): Promise<Record<string, string>> {
  const [l1, l2, l3] = briefingAtLevels(brief());
  return {
    "briefing-cards-level1.txt": l1!,
    "briefing-cards-level2.txt": l2!,
    "briefing-cards-level3.txt": l3!,
    // S6: the open card the analyst changed, as the briefing names it.
    "briefing-card-edited.txt":
      openOffersBlock({
        ...brief(),
        openOffers: [openOfferLine({ id: ID(8), format: "pptx", detail: editedCard() })],
      }) ?? "",
    // 28 Nov (live walk C4): an open first outline (its reader and one sentence the analyst's, two titles typed), as the
    // briefing names it at every level, and what the run tells Moe while its card is still to offer again.
    "briefing-card-first-outline.txt": [
      ...briefingAtLevels({ ...brief(), openOffers: [openOfferLine(firstOutline())] }).map(
        (text, i) => `--- level ${i + 1}\n${openOfferBlockOf(text)}`
      ),
      `--- formatted\n${openOfferBlockOf(formatBriefing({ ...brief(), openOffers: [openOfferLine(firstOutline())] }))}`,
      `--- rounds left\n${firstOutlineNote("rounds_left", ID(8))}`,
      `--- forced write\n${firstOutlineNote("no_card", ID(8))}`,
    ].join("\n"),
    // Walk 5 Dec (N-B1): a researched card with a waiting slide, as the briefing names it at every level, and what the
    // run tells Moe on a turn "Ask Moe to write it" started, while its card is still to offer again.
    "briefing-card-waiting.txt": [
      ...briefingAtLevels({
        ...brief(),
        openOffers: [openOfferLine({ id: ID(8), format: "pptx", detail: outlineCard(6, [1]) })],
      }).map((text, i) => `--- level ${i + 1}\n${openOfferBlockOf(text)}`),
      `--- rounds left\n${waitingCardNote("rounds_left", ID(8))}`,
      `--- forced write\n${waitingCardNote("no_card", ID(8))}`,
    ].join("\n"),
    // Walk 5 Dec: a long deck's open card in the briefing and its read, counted as the HTML deck path counts it (40 the
    // most a deck holds): the pages the maker adds are in the count, and the rows are numbered around them.
    "briefing-card-added.txt":
      openOffersBlock({
        ...brief(),
        openOffers: [openOfferLine({ id: ID(9), format: "pptx", detail: sectionedCard() }, 40)],
      }) ?? "",
    "read-artefact-added.txt": cardText(card("open", sectionedCard()), 40),
    "read-artefact.txt": json({
      notFound: await artefactReader(async () => null)(`offer://${ID(9)}`),
      open: cardText(card("open", outlineCard(6, [5], { note: "Only 39 slides fit one set." }))),
      started: cardText(card("started", outlineCard(2, []))),
      replaced: cardText(card("replaced", outlineCard(2, []))),
      declined: cardText(card("declined", outlineCard(2, []))),
      change: cardText(card("open", changeCard)),
      adds: cardText(card("open", addCard)),
      cardEdited: cardText(card("open", editedCard())),
      held: cardText(
        card("open", {
          ...outlineCard(3, []),
          blocked: { reason: "balance_low", text: "Your balance is $1.20." },
          signOff: { capUsd: 14.5, estimateUsd: 9.4, slides: 40 },
        })
      ),
      running: jobText(job("running", { title: "Law firms", units: "6 slides" })),
      done: jobText(
        job(
          "done",
          {
            title: "Law firms",
            units: "6 slides",
            resultLine: "made; nothing left to fix.",
            costUsd: 0.18,
            charged: true,
          },
          { resultDocumentId: ID(41) }
        )
      ),
      edited: jobText(
        job(
          "done",
          {
            title: "Law firms",
            units: "7 slides",
            edited: {
              fileId: ID(41),
              line: "A new slide added after 6; the other 6 are as they were.",
              earlier: 2,
            },
            costUsd: 0.04,
            charged: false,
          },
          { resultDocumentId: ID(41) }
        )
      ),
      unchanged: jobText(
        job(
          "done",
          {
            title: "Law firms",
            units: "6 slides",
            edited: {
              fileId: ID(41),
              line: "The sources say otherwise, so slide 3 wasn't changed.",
              earlier: null,
              unchanged: true,
            },
            // chat-copy-1: what the writer said it could not do, kept for Moe in its own words.
            outcome: { notDone: [{ page: 3, why: "the kit has no burgundy background" }] },
          },
          { resultDocumentId: ID(41) }
        )
      ),
      failed: jobText(job("failed", { title: "Law firms", endedNote: "The renderer was down." })),
      stopped: jobText(job("stopped", { title: "Law firms", endedNote: "It was stopped." })),
    }),
    // Looks (S4): the look a new deck's card shows, whose it is, and Moe's suggestion on it. The two looks are the
    // probe's own (quickwins.test.ts offers them beside the catalogue's).
    "read-artefact-look.txt": json({
      moes: cardText(
        card("open", outlineCard(2, [], { hints: { look: "probe-a", lookSuggested: "probe-b" } }))
      ),
      analyst: cardText(
        card(
          "open",
          outlineCard(2, [], {
            kept: {
              v: 1,
              outline: [
                { id: "r1", title: "" },
                { id: "r2", title: "" },
              ],
              look: "probe-a",
            },
          })
        )
      ),
      workspace: cardText(card("open", outlineCard(2, [], { defaultLook: "probe-a" }))),
    }),
  };
}
