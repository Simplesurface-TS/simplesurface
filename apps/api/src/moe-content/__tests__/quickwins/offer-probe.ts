/**
 * The file offer as Moe hears it (document-agents/make-file.ts offerLine and makeFileTool's "No offer" results) and the
 * early returns, from fixed offers. Taken on the code before the button name and these lines moved to the store.
 *
 * The no-box line is composed through noBoxText (prompt:make-file.NO_BOX), the same path file-jobs uses when a format
 * can't be made here — so a bench draft of that key reaches this fixture.
 */
import type { FileOffer } from "@simplesurface/shared";
import { makeFileTool, offerLine, writtenLine } from "../../../document-agents/make-file.js";
import { noBoxText } from "../../../file-maker/formats.js";
import { json } from "./harness.js";

const base = {
  offerId: "o1",
  format: "pptx",
  documentId: "00000000-0000-4000-8000-000000000001",
  documentTitle: 'Coffee "pods"',
  units: "about 12 slides",
  partsWithMaterial: 5,
  partsTotal: 5,
  note: null,
  blocked: null,
} as unknown as FileOffer;

const OFFERS: Record<string, FileOffer> = {
  reportDeck: base,
  reportDeckToCome: { ...base, partsWithMaterial: 3 } as FileOffer,
  reportDeckThin: {
    ...base,
    note: "The material is thin: 4 slides, not the 10 asked.",
  } as unknown as FileOffer,
  reportDeckNote: { ...base, note: "Fewer slides than asked." } as unknown as FileOffer,
  reportWordNoUnits: { ...base, format: "docx", units: null } as unknown as FileOffer,
  chatDeck: { ...base, documentId: null } as unknown as FileOffer,
  chatDeckFlagged: {
    ...base,
    documentId: null,
    units: "4 slides",
    outline: [
      { id: "r1", title: "The market", from: { answers: [1] }, fromLabel: "From: answer 1" },
      { id: "r2", title: "Prices", from: { answers: [2] }, fromLabel: "From: answer 2" },
      {
        id: "r3",
        title: "Decisions",
        from: { parts: ["90-day decisions"] },
        fromLabel: "From: simpledoc part “90-day decisions”",
        flag: "Nothing to draw on yet.",
      },
    ],
  } as unknown as FileOffer,
  // Phase 1 S6: a first outline awaiting sign-off, with the deck's one sentence.
  chatDeckFirstOutline: {
    ...base,
    documentId: null,
    units: "3 slides",
    firstOutline: true,
    thesis: "Private label is where the growth is.",
    outline: [
      { id: "r1", title: "The market", from: {}, fromLabel: "Nothing named yet" },
      { id: "r2", title: "Prices", from: {}, fromLabel: "Nothing named yet" },
    ],
  } as unknown as FileOffer,
  // Looks S7: the card's look is one read from the analyst's own template (a workspace look).
  chatDeckTemplateLook: {
    ...base,
    documentId: null,
    units: "2 slides",
    look: "ws-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    looks: [{ id: "ws-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Acme Brand" }],
    outline: [
      { id: "r1", title: "The market", from: { answers: [1] }, fromLabel: "From: answer 1" },
    ],
  } as unknown as FileOffer,
  // 20 Nov: the card after research keeps its deck type; the one Moe named on this call is a suggestion on it.
  chatDeckTypeSuggested: {
    ...base,
    documentId: null,
    units: "3 slides",
    deckType: "general",
    deckTypeSuggested: "board-paper",
    deckTypes: [
      { id: "board-paper", name: "Board paper", when: "A board must decide." },
      { id: "general", name: "General", when: "Any other deck." },
    ],
    questions: [
      {
        id: "reader",
        label: "Who reads it",
        options: ["A client evaluating the UK market"],
        picked: "A client evaluating the UK market",
      },
    ],
    outline: [
      { id: "r1", title: "The market", from: { answers: [1] }, fromLabel: "Answer 1" },
      { id: "r2", title: "Prices", from: { answers: [2] }, fromLabel: "Answer 2" },
    ],
  } as unknown as FileOffer,
  // 23 Nov: the researched card keeps the titles the analyst signed off; Moe's are suggestions on it.
  chatKeptTitles: {
    ...base,
    documentId: null,
    units: "3 slides",
    outline: [
      { id: "r1", title: "The market", from: { answers: [1] }, fromLabel: "Answer 1" },
      {
        id: "r2",
        title: "Prices",
        from: { answers: [2] },
        fromLabel: "Answer 2",
        retitled: "Prices fell 12%",
      },
    ],
  } as unknown as FileOffer,
  chatExcel: { ...base, format: "xlsx", documentId: null, units: null } as unknown as FileOffer,
  reportExcel: { ...base, format: "xlsx" } as unknown as FileOffer,
  blocked: {
    ...base,
    blocked: { text: "Another file is being made." },
  } as unknown as FileOffer,
  // Edit walk, 4 Nov: a change card names its own button ("Change slides"; "Change the title" with no slide changed).
  changeSlides: {
    ...base,
    documentId: null,
    edit: { fileId: "00000000-0000-4000-8000-0000000000d1", changes: [{ slide: 2, change: "x" }] },
  } as unknown as FileOffer,
  changeTitle: {
    ...base,
    documentId: null,
    edit: { fileId: "00000000-0000-4000-8000-0000000000d1", changes: [], title: "Pods 2027" },
  } as unknown as FileOffer,
};

/** A change card (C3): a change, an add, a removal and a new title, with changes left off and words cut to fit. */
const CHANGE_CARD = {
  ...base,
  documentId: null,
  documentTitle: "Coffee pods",
  units: "slides 2 and 3 changed",
  edit: {
    fileId: "00000000-0000-4000-8000-0000000000d1",
    changes: [
      { slide: 2, change: "Shorter headline" },
      { kind: "add", slide: 6, change: "the top players", headline: "Five brands hold most of it" },
      { kind: "remove", slide: 3, change: "" },
    ],
    title: "Coffee pods 2027",
  },
  note: "Only the first 40 changes are on this card.",
} as unknown as FileOffer;

/**
 * A change card's new slides and changes (C3b; a change since 4 Nov): one of each with what it is made from, one of
 * each with nothing behind it.
 */
const ADD_CARD = {
  ...base,
  documentId: null,
  documentTitle: "Coffee pods",
  units: "2 slides added",
  edit: {
    fileId: "00000000-0000-4000-8000-0000000000d1",
    changes: [
      {
        kind: "add",
        slide: 5,
        change: "the top players",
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
} as unknown as FileOffer;

/** chat-copy-1 (walk 8 Dec): a deck extended by three new slides after two slides, nothing behind any of them. */
const ADDS_CARD = {
  ...base,
  documentId: null,
  documentTitle: "Coffee pods",
  units: "3 slides added",
  edit: {
    fileId: "00000000-0000-4000-8000-0000000000d1",
    changes: [6, 6, 3].map((slide, i) => ({
      kind: "add",
      slide,
      change: ["the outlook", "the risks", "the market"][i],
      fromLabel: "Nothing named yet",
      flag: "Nothing to draw on yet: Moe writes what this slide shows first.",
    })),
  },
} as unknown as FileOffer;

/** make_file's calls that make a card or none, through makeFileTool (C3): what Moe reads back. */
async function cardResults(): Promise<Record<string, string>> {
  const said = (out: unknown, args: Record<string, unknown>) =>
    makeFileTool({ offer: async () => out as FileOffer })(args).then((r) => r.text);
  const changes = [
    ...Array.from({ length: 40 }, (_, i) => ({ slide: i + 2, change: "x" })),
    { kind: "add", slide: 41, change: "y".repeat(510), headline: "z".repeat(310) },
  ];
  const lists = (over: Record<string, unknown>) => ({
    message: "Ask Moe for the slides.",
    error: "bad_reference",
    fix: {
      of: "reference",
      problems: [
        { of: "answer", slide: 3, n: 9 },
        { of: "part", slide: 4, part: "90-day decisions" },
        { of: "untitled", slide: 5 },
      ],
      answers: [
        { n: 1, label: "The market" },
        { n: 2, label: "Prices" },
      ],
      answerCount: 2,
      parts: ["1 · Market size", "2 · Suppliers"],
      ...over,
    },
  });
  return {
    changeCard: await said(CHANGE_CARD, {
      what: "fix the deck",
      reader: "r".repeat(130),
      title: "t".repeat(210),
      edit: { fileId: "00000000-0000-4000-8000-0000000000d1", changes, title: "u".repeat(210) },
    }),
    outlineCut: await said(
      {
        ...base,
        documentId: null,
        outline: [
          { id: "r1", title: "The market", from: { answers: [1] }, fromLabel: "From: answer 1" },
        ],
      },
      {
        what: "w".repeat(1010),
        assumptions: "a".repeat(2010),
        outline: Array.from({ length: 45 }, (_, i) => ({
          title: i ? `Point ${i + 1}` : "p".repeat(310),
          // 3.5.16: a section name past the card's 80 characters, cut and said.
          ...(i === 1 ? { section: "s".repeat(90) } : {}),
          from: {
            answers: Array.from({ length: 21 }, (_, n) => n + 1),
            parts: Array.from({ length: 21 }, (_, n) => `Part ${n + 1}`),
          },
        })),
      }
    ),
    addCard: await said(ADD_CARD, {
      what: "add two slides",
      edit: {
        fileId: "00000000-0000-4000-8000-0000000000d1",
        changes: [
          { kind: "add", slide: 5, change: "the top players", from: { answers: [3] } },
          { kind: "add", slide: 6, change: "the outlook" },
        ],
      },
    }),
    // chat-copy-1 (walk 8 Dec): three new slides after two slides, nothing behind them: named once, plural.
    addsCard: await said(ADDS_CARD, {
      what: "extend the deck",
      edit: {
        fileId: "00000000-0000-4000-8000-0000000000d1",
        changes: [
          { kind: "add", slide: 6, change: "the outlook" },
          { kind: "add", slide: 6, change: "the risks" },
          { kind: "add", slide: 3, change: "the market" },
        ],
      },
    }),
    badReferenceChange: await said(
      lists({
        problems: [
          { of: "answer", slide: 5, n: 9, change: 2 },
          { of: "part", slide: 5, part: "Players", change: 2 },
        ],
        toCome: 3,
      }),
      {
        what: "add a slide",
        edit: {
          fileId: "00000000-0000-4000-8000-0000000000d1",
          changes: [{ kind: "add", slide: 5, change: "top players", from: { answers: [9] } }],
        },
      }
    ),
    badReference: await said(lists({}), { what: "slides", outline: [{ title: "x" }] }),
    badReferenceNone: await said(lists({ answers: [], answerCount: 0, parts: null }), {
      what: "slides",
      outline: [{ title: "x" }],
    }),
    badReferenceNoParts: await said(lists({ parts: [] }), {
      what: "slides",
      outline: [{ title: "x" }],
    }),
    // Phase 1 S3: a row and a new slide naming a file the workspace does not have; the workspace's files, or none.
    badReferenceFile: await said(
      lists({
        problems: [
          { of: "file", slide: 3, file: "Q3 numbers.xlsx" },
          { of: "file", slide: 5, file: "Board pack.docx", change: 2 },
        ],
        files: ["Pod sales by brand.xlsx", "long-report-169.pdf"],
      }),
      { what: "slides", outline: [{ title: "x" }] }
    ),
    badReferenceFileNone: await said(
      lists({ problems: [{ of: "file", slide: 3, file: "Q3 numbers.xlsx" }], files: [] }),
      { what: "slides", outline: [{ title: "x" }] }
    ),
    badFile: await said(
      {
        message: "gone",
        error: "bad_file",
        fix: {
          of: "file",
          fileId: "00000000-0000-4000-8000-0000000000d9",
          decks: [
            {
              fileId: "00000000-0000-4000-8000-0000000000d1",
              title: "Coffee pods",
              madeAt: "2026-11-03",
            },
          ],
        },
      },
      { what: "fix it", edit: { fileId: "x", changes: [{ slide: 2, change: "x" }] } }
    ),
    badFileNone: await said(
      { message: "gone", error: "bad_file", fix: { of: "file", fileId: "x", decks: [] } },
      { what: "fix it", edit: { fileId: "x", changes: [{ slide: 2, change: "x" }] } }
    ),
    badChange: await said(base, {
      what: "fix it",
      edit: {
        changes: [
          { kind: "append", slide: 2, change: "x" },
          { slide: "two", change: "x" },
          { slide: 3, change: "" },
          // 3.5.12: a move with no place to go.
          { kind: "move", slide: 4, change: "" },
        ],
      },
    }),
    badChangeNone: await said(base, { what: "fix it", edit: { fileId: "f1", changes: [] } }),
  };
}

/** Looks (S4): the card keeps its look (the analyst's pick, the workspace's default); Moe's is a suggestion on it. */
const LOOK_SUGGESTED = {
  ...base,
  documentId: null,
  units: "3 slides",
  look: "classic",
  lookSuggested: "ledger",
  looks: [
    { id: "classic", name: "Classic", when: "Any reader.", tags: [], swatches: [] },
    { id: "ledger", name: "Ledger", when: "A finance reader.", tags: [], swatches: [] },
  ],
  outline: [
    { id: "r1", title: "The market", from: { answers: [1] }, fromLabel: "Answer 1" },
    { id: "r2", title: "Prices", from: { answers: [2] }, fromLabel: "Answer 2" },
  ],
} as unknown as FileOffer;

export async function composeOffer(): Promise<Record<string, string>> {
  const lines = Object.fromEntries(Object.entries(OFFERS).map(([k, o]) => [k, offerLine(o)]));
  const tool = (out: unknown) =>
    makeFileTool({ offer: async () => out as FileOffer })({ format: "docx" }).then((r) => r.text);
  const noOffer = {
    noReport: await tool({ message: "There is no report yet.", error: "no_report" }),
    // Same wording file-jobs hands makeFileTool when Excel can't be made (prompt:make-file.NO_BOX.xlsx).
    noBox: await tool({ message: noBoxText("xlsx"), error: "no_box" }),
    // The table's other row (non-xlsx formats that need the box).
    noBoxOther: await tool({ message: noBoxText("pptx"), error: "no_box" }),
    other: await tool({ message: "Something else.", error: "other" }),
    plain: await tool({ message: "No error named." }),
    offered: await tool(base),
    // C4b: the same card as the chat's open one: no second card, and Moe is told which is open.
    same: await tool({ ...base, same: true }),
    // S6: a new card that replaced one the analyst had changed (their edits are saved on it): Moe is told.
    replacesEdited: await tool({ ...base, replacesEdited: "o0" }),
    // Slides asked for with no outline: no offer is made, and Moe is told to send the outline.
    noOutline: await makeFileTool({ offer: async () => base })({ format: "pptx" }).then(
      (r) => r.text
    ),
  };
  return {
    "offer-lines.txt": json(lines),
    "card-results.txt": json(await cardResults()),
    "no-offer.txt": json(noOffer),
    "to-come.txt": json(toComeLines()),
    // Looks (S4): a look Moe named that the card did not take, as Moe hears it (prompt:make-file.OFFER_LINE look_suggested).
    "look-lines.txt": json({ lookSuggested: offerLine(LOOK_SUGGESTED) }),
    // 28 Nov (live walk S2-S6): a title the analyst wrote, and their reader kept over the one Moe named
    // (prompt:make-file.OFFER_LINE typed_titles, reader_kept).
    "analyst-own-lines.txt": json({
      analystOwn: offerLine(
        {
          ...LOOK_SUGGESTED,
          outline: (LOOK_SUGGESTED.outline ?? []).map((r, i) =>
            // Live walk C5: the card's note under their title reaches Moe too (OFFER_LINE typed_note).
            i === 1
              ? {
                  ...r,
                  typed: true,
                  note: "This slide's sources don't state \"23%\", so Make will put the figure they state in its place, or take it out.",
                }
              : r
          ),
        } as unknown as Parameters<typeof offerLine>[0],
        { reader: "Investors", readerNamed: "our board" }
      ),
    }),
    // Looks S7 (walk 26 Nov): what of the analyst's template in the chat the card applies (template_* lines).
    "template-lines.txt": json(await templateResults()),
  };
}

/** make_file's result for a card with the analyst's template in play, each way code can read it. */
async function templateResults(): Promise<Record<string, string>> {
  const card = OFFERS.chatDeckTemplateLook as FileOffer & { look: string };
  const said = (template: unknown, look = card.look) =>
    makeFileTool({ offer: async () => ({ ...card, look, template }) as unknown as FileOffer })({
      format: "pptx",
      outline: [{ title: "The market", from: { answers: [1] } }],
    }).then((r) => r.text);
  const read = {
    kind: "look",
    lookId: card.look,
    name: "Acme Brand",
    file: "Acme_Brand.potx",
    imported: true,
    fontsShown: ["Inter"],
    coloursAdjusted: 2,
    logo: true,
  };
  return {
    applied: await said(read),
    appliedPlain: await said({
      ...read,
      imported: false,
      fontsShown: [],
      coloursAdjusted: 0,
      logo: false,
    }),
    suggested: await said(read, "classic"),
    unread: await said({ kind: "unread", file: "Acme_Brand.potx", why: "it is too large" }),
    none: await said({ kind: "none" }),
  };
}

/**
 * Cards made while the answer they name is still being written (5 Nov, decks d1 t1, d3 t3): what Moe hears each row,
 * new slide and changed slide needs from that answer (prompt:make-file.OFFER_LINE needs_*).
 */
function toComeLines(): Record<string, string> {
  const outline = {
    ...base,
    documentId: null,
    units: "4 slides",
    toCome: 4,
    outline: [
      { id: "r1", title: "The market", from: { answers: [1] }, fromLabel: "From: answer 1" },
      {
        id: "r2",
        title: "The players",
        from: { answerParts: [{ answer: 4, part: "Key players" }] },
        fromLabel: "From: the answer this card is under, part “Key players”",
      },
      {
        id: "r3",
        title: "Players and outlook",
        from: {
          answers: [4],
          answerParts: [
            { answer: 4, part: "Key players" },
            { answer: 4, part: "Outlook" },
          ],
        },
        fromLabel: "From: the answer this card is under",
      },
    ],
  } as unknown as FileOffer;
  const change = {
    ...base,
    documentId: null,
    documentTitle: "Coffee pods",
    units: "1 slide added",
    toCome: 4,
    edit: {
      fileId: "00000000-0000-4000-8000-0000000000d1",
      changes: [
        {
          kind: "add",
          slide: 5,
          change: "the top players",
          from: { answers: [4] },
          fromLabel: "From: the answer this card is under",
        },
        {
          slide: 2,
          change: "use the new figures",
          from: { answers: [4] },
          fromLabel: "From: the answer this card is under",
        },
        { kind: "remove", slide: 3, change: "" },
      ],
    },
  } as unknown as FileOffer;
  return {
    outline: offerLine(outline),
    change: offerLine(change),
    // Walk 10 Nov: the parts the card waits on, checked against what Moe has written so far this turn.
    written:
      writtenLine(outline, ["## Key players\n\nNespresso leads.", "## Market size\n\nIt grew."]) ??
      "",
    writtenNone: writtenLine(outline, ["**Outlook** (for slide 4)\n\nIt grows."]) ?? "",
  };
}
