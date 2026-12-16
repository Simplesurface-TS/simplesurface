/**
 * Live walk 28 Nov (#1345, step C5): the analyst typed row 3's title "Sales fell 23% in 2024 and have not recovered".
 * Moe said "I've kept your title as written"; the card's row note said "Make will take it out of the title"; Make drew
 * the sources' 22% in its place, and nothing said so.
 *   1. The own-title line was written, but only into the job's `resultLine`, which a made deck's card never shows (it is
 *      the bench's), and it read "leaves out 23%" when 22% stood in its place.
 *   2. The card's note, Moe's line and the writer's rule were three policies.
 * Here: the line names the swap, reaches the made deck's card (`titlesLine`), and the card's note is the one Moe hears.
 * No database, no paid call.
 */
import { describe, expect, it } from "vitest";
import { fileOfferSchema, type FileOffer } from "@simplesurface/shared";
import { createOffer, saveCard, type FileServices } from "../../lib/file-jobs.js";
import { offerLine } from "../make-file.js";
import type { OutlineIn } from "../deck-material.js";
import type { FileHints } from "../types.js";
import { seenTitle } from "../../simpleslides/make.js";
import { buildLines } from "../../simpleslides/words.js";
import { titleNote } from "../../slide-maker/make.js";
import { readFacts } from "../../slide-maker/facts.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import { DOC_ID, fakeServices, THREAD, USER, WS } from "./helpers.js";

const THEIRS = "Sales fell 23% in 2024 and have not recovered";
const facts = readFacts({ title: "Heat pumps", sources: [] });

describe("the made deck names a change to a title the analyst wrote (live walk C5)", () => {
  const swapped = buildLines().own_figure;

  it("their 23% drawn as the sources' 22%: one plain line says what changed and why", () => {
    const drawn = seenTitle(
      'Sales fell <span class="fig" data-fig="drop A1:n2">22<span class="fig-u">%</span></span> in 2024 and have not recovered'
    );
    expect(drawn).toBe("Sales fell 22% in 2024 and have not recovered");
    expect(titleNote([{ page: 4, signed: THEIRS, built: drawn }], facts, swapped)).toBe(
      "Your slide 4 title said 23%; its sources say 22%, so I used 22%."
    );
  });

  it("two figures swapped are named together", () => {
    expect(
      titleNote(
        [
          {
            page: 3,
            signed: "Sales fell 23% in 2024 after 40% growth in 2022",
            built: "Sales fell 22% in 2024 after 39% growth in 2022",
          },
        ],
        facts,
        swapped
      )
    ).toBe(
      "Your slide 3 title said 23% and 40%; its sources say 22% and 39%, so I used 22% and 39%."
    );
  });

  it("a figure taken out, a title shortened or replaced: said as before, never as a swap", () => {
    const out = (built: string) => titleNote([{ page: 4, signed: THEIRS, built }], facts, swapped);
    expect(out("Sales fell in 2024 and have not recovered")).toBe(
      `Slide 4's title leaves out "23%": its part of the sources doesn't give it.`
    );
    // Other words with another figure: not their words with a figure swapped.
    expect(out("Heat pump sales dropped 22% last year")).toBe(
      "Slide 4's title couldn't be kept as written, so it shows a line from its part."
    );
    expect(out(THEIRS)).toBeNull();
  });

  it("the .pptx path (no swap line given) says what it said", () => {
    expect(
      titleNote(
        [{ page: 4, signed: THEIRS, built: "Sales fell 22% in 2024 and have not recovered" }],
        facts
      )
    ).toBe(`Slide 4's title leaves out "23%": its part of the sources doesn't give it.`);
  });
});

/** The chat's answer 1 gives 21% (helpers DECK_CHAT); the analyst types 23% over row 2 on the card. */
const MINE = "Private label holds 23% of pod sales";
const ROWS: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Private label is gaining share", from: { answers: [1] } },
];

const services = (): FileServices =>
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
      request: { what: "slides on the German pod market" },
      hints,
    })
  );

describe("the card's note and Moe's line say one thing (live walk C5)", () => {
  async function theirCard(): Promise<FileOffer> {
    const svc = services();
    const a = await offer(svc, { outline: ROWS });
    await saveCard(svc, a.offerId, {
      cardVersion: 0,
      outline: a.outline!.map((r, i) => ({ id: r.id, title: i === 1 ? MINE : r.title })),
    });
    // Moe offers the card again, carrying their words (as research's card does).
    return offer(svc, { outline: [ROWS[0]!, { ...ROWS[1]!, title: MINE }] });
  }

  it("the note under their title is plain: no answer number, no count, no promise to take it out", async () => {
    const card = await theirCard();
    const row = card.outline![1]!;
    expect(row).toMatchObject({ title: MINE, typed: true });
    expect(row.note).toBe(
      `This slide's sources don't state "23%", so Make will put the figure they state in its place, or take it out.`
    );
    for (const r of card.outline!) {
      expect(r.note ?? "").not.toMatch(/answer \d|names none of the \d+ figures/);
    }
  });

  it("Moe hears that very note and is told never to say the deck keeps their title as written", async () => {
    const card = await theirCard();
    const said = offerLine(card);
    expect(said).toContain("titles of slides 3 themselves");
    expect(said).toContain(`Slide 3's note on the card: ${card.outline![1]!.note}`);
    expect(said).toContain("never say the deck keeps their title as written");
    expect(said).not.toContain("keep their title as written and say");
  });
});
