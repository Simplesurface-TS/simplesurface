/**
 * Live walk 28 Nov (release 6, rows S2–S6): what the analyst set on the deck card did not survive research and Make.
 *   1. The reader changed to "Investors" held one card, then research's card (and the cover) said "our board" again:
 *      the analyst's reader was theirs for one hop only, and Moe, blind to it, named his first reader again.
 *   2. A row title retyped to "Sales fell 23% in 2024 and have not recovered" was rewritten by the planner
 *      ("…fell 22% in 2024; recovery remains incomplete"): after a re-offer the title sat in Moe's own rows, so Start no
 *      longer marked it the analyst's, and the HTML deck path never read the mark anyway.
 *   3. An outline edit's card left the one sentence out, and research's card brought a rewritten one back unsaid.
 *
 * Replayed here as the walk ran it: card A (reader and row 3 changed on the card) → card B (Moe's outline edit, the
 * sentence left out, "our board" named again) → card C (research: row 3 rewritten to 22%) → Start → the plan, page and
 * editor calls → the result line. No database, no paid call.
 */
import { describe, expect, it } from "vitest";
import { fileOfferSchema, type FileOffer } from "@simplesurface/shared";
import { createOffer, saveCard, startJob, type FileServices } from "../../lib/file-jobs.js";
import { analystTitles, carriedThesis, markTyped } from "../../lib/card-kept.js";
import { offerLine } from "../make-file.js";
import type { OutlineIn } from "../deck-material.js";
import type { FileHints } from "../types.js";
import { openOfferLine } from "../../routes/moe/briefing.js";
import { cardText } from "../../routes/moe/artefact-read.js";
import { planMessages } from "../../simpleslides/plan.js";
import { pageMessages, seenTitle, type Row } from "../../simpleslides/make.js";
import { editMessages, type EditPage } from "../../simpleslides/edit.js";
import { titleNote } from "../../slide-maker/make.js";
import { readFacts } from "../../slide-maker/facts.js";
import type { SimplePlan } from "@simplesurface/shared";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import { DOC_ID, fakeServices, THREAD, USER, WS } from "./helpers.js";

const MOES_READER = "our board";
const THEIR_READER = "Investors";
const THEIR_ROW3 = "Sales fell 23% in 2024 and have not recovered";
const RESEARCH_ROW3 = "Heat pump sales fell 22% in 2024; recovery remains incomplete";
const THESIS = "Europe's heat pump market stalled in 2024 and will miss its 2030 target";
const RESEARCH_THESIS =
  "Europe's heat pump market is large but stalled by cost and subsidy uncertainty";

const FIRST: OutlineIn[] = [
  { title: "Europe's heat pump market is worth billions", from: {} },
  { title: "Sales fell in 2024", from: {} },
  { title: "Policy drives demand to 2030", from: {} },
  { title: "Installer capacity limits growth", from: {} },
];

const services = () =>
  fakeServices({
    model: fakeModel().model,
    material: async () => {
      throw new Error("a deck never reads the chat file material");
    },
  }).svc;

const offer = async (svc: FileServices, hints: FileHints) =>
  fileOfferSchema.parse(
    await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "pptx",
      request: { what: "slides on the European heat pump market" },
      hints,
    })
  );

const readerOf = (o: FileOffer) => o.questions.find((q) => q.id === "reader")?.picked;

/** Card A, then the analyst's edits on it (S2): reader, row 3 retyped; optionally the one sentence too. */
async function cardA(svc: FileServices, thesis?: string) {
  const a = await offer(svc, {
    outline: FIRST,
    firstOutline: true,
    reader: MOES_READER,
    thesis: THESIS,
  });
  await saveCard(svc, a.offerId, {
    cardVersion: 0,
    outline: a.outline!.map((r, i) => ({ id: r.id, title: i === 1 ? THEIR_ROW3 : r.title })),
    reader: THEIR_READER,
    ...(thesis ? { thesis } : {}),
  });
  return a;
}

/** Card B (S3): Moe's outline edit, "drop the installer row, add a prices row"; he keeps row 3, leaves out the sentence. */
const B_ROWS: OutlineIn[] = [
  FIRST[0]!,
  { title: THEIR_ROW3, from: {} },
  FIRST[2]!,
  { title: "Heat pumps cost several times a gas boiler upfront", from: {} },
];

/** Card C (S4): research's card, row 3 rewritten to what the source states, a new sentence, the first reader again. */
const C_ROWS: OutlineIn[] = [
  { title: FIRST[0]!.title, from: { answers: [1] } },
  { title: RESEARCH_ROW3, from: { answers: [1] } },
  { title: FIRST[2]!.title, from: { answers: [1] } },
  { title: B_ROWS[3]!.title, from: { answers: [1] } },
];

describe("card choices survive research and Make (live walk 28 Nov, S2–S6)", () => {
  it("card B (outline edit): the analyst's reader, title and sentence carry; Moe is told", async () => {
    const svc = services();
    await cardA(svc);
    const b = await offer(svc, { outline: B_ROWS, firstOutline: true, reader: MOES_READER });
    expect(readerOf(b)).toBe(THEIR_READER);
    // Moe left the sentence out: the card keeps the one it showed, never none (walk S3).
    expect(b.thesis).toBe(THESIS);
    expect(b.outline![1]).toMatchObject({ title: THEIR_ROW3, typed: true });
    expect(b.outline!.filter((r) => r.typed)).toHaveLength(1);
    const said = offerLine(b, { reader: THEIR_READER, readerNamed: MOES_READER });
    expect(said).toContain("titles of slides 3 themselves");
    expect(said).toContain(`your "${MOES_READER}" is not used`);
  });

  it("card C (research): the reader stays theirs, row 3 keeps their words as theirs, the sentence stays", async () => {
    const svc = services();
    await cardA(svc);
    await offer(svc, { outline: B_ROWS, firstOutline: true, reader: MOES_READER });
    const c = await offer(svc, { outline: C_ROWS, reader: MOES_READER, thesis: RESEARCH_THESIS });
    expect(readerOf(c)).toBe(THEIR_READER);
    expect(c.outline![1]).toMatchObject({
      title: THEIR_ROW3,
      typed: true,
      retitled: RESEARCH_ROW3,
    });
    // The sentence signed off stays; research's is shown beside it, and said.
    expect(c.thesis).toBe(THESIS);
    expect(c.note).toContain(RESEARCH_THESIS);

    // What Moe reads of the open card in his briefing, and in the card's read: the analyst's reader and title.
    const open = (await svc.store.getOffer(c.offerId))!;
    const line = openOfferLine({ id: open.id, format: open.format, detail: open.detail });
    expect(line.card?.reader).toEqual({ who: THEIR_READER, theirs: true });
    expect(line.card?.rows?.[1]).toMatchObject({ title: THEIR_ROW3, typed: true });
    const read = cardText({
      id: open.id,
      kind: open.kind,
      format: open.format,
      status: open.status,
      detail: open.detail,
      offerId: null,
      resultDocumentId: null,
    });
    expect(read).toContain(`${THEIR_READER}, the analyst's own reader`);
    expect(read).toContain("titles of slides 3 themselves");
  });

  it("a later card goes on carrying the reader as theirs (no one-hop limit)", async () => {
    const svc = services();
    await cardA(svc);
    await offer(svc, { outline: B_ROWS, firstOutline: true, reader: MOES_READER });
    await offer(svc, { outline: C_ROWS, reader: MOES_READER, thesis: RESEARCH_THESIS });
    const d = await offer(svc, { outline: C_ROWS, reader: "the board" });
    expect(readerOf(d)).toBe(THEIR_READER);
  });

  it("Start: the job gets their reader, row 3 marked theirs, and the sentence", async () => {
    const svc = services();
    await cardA(svc);
    await offer(svc, { outline: B_ROWS, firstOutline: true, reader: MOES_READER });
    const c = await offer(svc, { outline: C_ROWS, reader: MOES_READER, thesis: RESEARCH_THESIS });
    const job = await startJob(svc, c.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(job).toHaveProperty("id");
    const stored = (await svc.store.getJob((job as { id: string }).id))!;
    const answers = stored.detail.answers;
    expect(answers.reader).toBe(THEIR_READER);
    const rows = JSON.parse(answers.outline!) as OutlineIn[];
    expect(rows[1]).toMatchObject({ title: THEIR_ROW3, signed: true });
    expect(rows.filter((r) => r.signed)).toHaveLength(1);
    expect(answers.thesis).toBe(THESIS);
    // Moe's sentence, kept through research, is not the analyst's.
    expect(answers.thesis_own).toBeUndefined();
  });

  it("a sentence the analyst changed on card A is theirs through B and C, and the job is told", async () => {
    const svc = services();
    const mine = "Europe's heat pump sales fell in 2024 and are not back";
    await cardA(svc, mine);
    const b = await offer(svc, {
      outline: B_ROWS,
      firstOutline: true,
      reader: MOES_READER,
      thesis: "Moe's own new sentence",
    });
    expect(b.thesis).toBe(mine);
    const c = await offer(svc, { outline: C_ROWS, reader: MOES_READER, thesis: RESEARCH_THESIS });
    expect(c.thesis).toBe(mine);
    const job = await startJob(svc, c.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    const stored = (await svc.store.getJob((job as { id: string }).id))!;
    expect(stored.detail.answers.thesis).toBe(mine);
    expect(stored.detail.answers.thesis_own).toBe("1");
  });

  it("a title Moe rewrote himself on card B is not marked theirs", async () => {
    const svc = services();
    await cardA(svc);
    const b = await offer(svc, {
      outline: [
        FIRST[0]!,
        { title: "Sales dropped sharply in 2024", from: {} },
        ...B_ROWS.slice(2),
      ],
      firstOutline: true,
    });
    expect(b.outline!.some((r) => r.typed)).toBe(false);
  });
});

describe("the HTML deck path keeps the analyst's title and names any change", () => {
  const facts = readFacts({ title: "Heat pumps", sources: [] });
  const rows: Row[] = [
    { title: FIRST[0]!.title, settled: FIRST[0]!.title, sources: [] },
    { title: THEIR_ROW3, settled: THEIR_ROW3, sources: [], own: true },
  ];

  it("the planner is told row 2 is the analyst's own title, and the thesis when it is theirs", () => {
    const user = String(
      planMessages(
        facts,
        THEIR_READER,
        THESIS,
        rows.map((r) => ({ title: r.title, sources: r.sources, ...(r.own ? { own: r.own } : {}) })),
        [],
        0,
        true
      )[1]!.content
    );
    expect(user).toContain(`2. ${THEIR_ROW3}`);
    expect(user).toContain("the analyst wrote this title themselves");
    expect(user.match(/the analyst wrote this title themselves/g)).toHaveLength(1);
    expect(user).toContain("THE DECK'S ANSWER, in the analyst's own words");
    // Not theirs: the plain thesis line, and no row marked.
    const plain = String(
      planMessages(facts, null, THESIS, [{ title: "x", sources: [] }], [], 0)[1]!.content
    );
    expect(plain).not.toContain("analyst's own words");
    expect(plain).not.toContain("the analyst wrote this title themselves");
  });

  it("the writer is told the slide's title is theirs; another slide is not", () => {
    const plan = { cover: "", rows: [] } as unknown as SimplePlan;
    const own = String(pageMessages(facts, null, rows, 1, plan, [])[1]!.content);
    expect(own).toContain(`ITS TITLE IS THE ANALYST'S OWN: "${THEIR_ROW3}"`);
    const other = String(pageMessages(facts, null, rows, 0, plan, [])[1]!.content);
    expect(other).not.toContain("ITS TITLE IS THE ANALYST'S OWN");
  });

  it("the editor is told which slide's title to return as it is", () => {
    const page = (n: number, ownTitle?: true): EditPage =>
      ({
        i: n - 2,
        page: n,
        env: { title: `<h1>Title ${n}</h1>`, label: "", html: "<p>Body</p>" },
        built: {},
        ...(ownTitle ? { ownTitle } : {}),
      }) as unknown as EditPage;
    const mixed = String(editMessages([page(2), page(3, true)])[1]!.content);
    expect(mixed).toContain('marked "analyst_title": true');
    expect(mixed).toContain('{"n":3,"analyst_title":true');
    expect(mixed).not.toContain('{"n":2,"analyst_title"');
    const none = String(editMessages([page(2)])[1]!.content);
    expect(none.startsWith("{")).toBe(true);
  });

  it("the result line names a title not built as written (22% in place of their 23%)", () => {
    const built = seenTitle("<span>Sales fell 22% in 2024 and have not recovered</span>");
    expect(built).toBe("Sales fell 22% in 2024 and have not recovered");
    expect(titleNote([{ page: 3, signed: THEIR_ROW3, built }], facts)).toBe(
      `Slide 3's title leaves out "23%": its part of the sources doesn't give it.`
    );
    // Review of #1345: the drawn title is read with its figures printed, a worked figure's unit span included, so a
    // figure it shows is never said to be left out.
    const drawn = seenTitle(
      'Sales fell <span class="fig" data-fig="growth A1:n3 A1:n9">23<span class="fig-u">%</span></span> in 2024 and have not recovered'
    );
    expect(drawn).toBe(THEIR_ROW3);
    expect(titleNote([{ page: 3, signed: THEIR_ROW3, built: drawn }], facts)).toBeNull();
    // Built as written: nothing to say.
    expect(titleNote([{ page: 3, signed: THEIR_ROW3, built: THEIR_ROW3 }], facts)).toBeNull();
  });
});

describe("the pure helpers", () => {
  it("analystTitles: retitled on this card, or carried as theirs", () => {
    const stored = [
      { id: "r1", title: "A" },
      { id: "r2", title: "B", typed: true as const },
      { id: "r3", title: "C" },
    ];
    expect([
      ...analystTitles(stored, [
        { id: "r1", title: "A" },
        { id: "r2", title: "B" },
        { id: "r3", title: " C2 " },
      ]),
    ]).toEqual(["B", "C2"]);
    expect(analystTitles(undefined, undefined).size).toBe(0);
  });

  it("markTyped marks by the title, word for word", () => {
    const rows = markTyped([{ title: "A" }, { title: "B  " }, { title: "b" }], new Set(["B"]));
    expect(rows.map((r) => !!(r as { typed?: true }).typed)).toEqual([false, true, false]);
  });

  it("carriedThesis: theirs stays with Moe's as a suggestion; Moe's left out is the open card's", () => {
    expect(carriedThesis({ thesis: "Mine", theirs: true }, "His")).toEqual({
      thesis: "Mine",
      thesisSuggested: "His",
      picked: true,
    });
    expect(carriedThesis({ thesis: "Was", theirs: false }, undefined)).toEqual({
      thesis: "Was",
      thesisSuggested: null,
      picked: false,
    });
    expect(carriedThesis({ thesis: "Was", theirs: false }, "New")).toEqual({
      thesis: "New",
      thesisSuggested: null,
      picked: false,
    });
    expect(carriedThesis(null, null)).toEqual({
      thesis: null,
      thesisSuggested: null,
      picked: false,
    });
  });
});
