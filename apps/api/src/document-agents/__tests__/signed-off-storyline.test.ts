/**
 * Live, 23 Nov: after the analyst signed the storyline off ("Looks right, research it"), research rewrote the cover's
 * subtitle and rows 2, 4 and 7 without asking. The researched card is a new offer that replaces the first outline, and
 * it took Moe's new wording whole. Now the titles and the one sentence the analyst signed off stay as signed off, and a
 * different one Moe wrote is shown on the card as a suggestion only they can take (by retitling the row). Only the
 * card that follows the sign-off is held so: a later card's titles are Moe's to change when the analyst asks.
 *
 * No database, no paid call.
 */
import { describe, expect, it } from "vitest";
import { fileOfferSchema } from "@simplesurface/shared";
import { createOffer, saveCard, type FileServices } from "../../lib/file-jobs.js";
import { keepSignedOff } from "../../lib/card-kept.js";
import { offerLine } from "../make-file.js";
import type { OutlineIn } from "../deck-material.js";
import type { FileHints } from "../types.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import { DOC_ID, fakeServices, THREAD, USER, WS } from "./helpers.js";

const SIGNED = [
  "Poland is a large market worth entering",
  "Subsidies pay for most of a household's heat pump",
  "Three brands hold most of the market",
  "Installers decide which brand a household buys",
];
const FIRST: OutlineIn[] = SIGNED.map((title) => ({ title, from: {} }));
const THESIS = "Enter Poland through installers, before subsidies taper";

/** Research's card: the same rows in order, rows 2 and 4 retitled, the one sentence rewritten. */
const RESEARCHED: OutlineIn[] = [
  { title: SIGNED[0]!, from: { answers: [1] } },
  { title: "Subsidies cover up to 90% of a heat pump's cost", from: { answers: [1] } },
  { title: SIGNED[2]!, from: { answers: [1] } },
  { title: "Installer networks are the real gatekeepers in Poland", from: { answers: [1] } },
];
const RESEARCH_THESIS = "Poland's subsidised heat pump market rewards an installer-led entry";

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
      request: { what: "slides on entering Poland" },
      hints,
    })
  );

describe("keepSignedOff: the signed-off storyline stays, Moe's wording is a suggestion", () => {
  it("keeps each signed-off title by its place and the signed-off sentence", () => {
    const out = keepSignedOff({ rows: FIRST, thesis: THESIS }, RESEARCHED, RESEARCH_THESIS);
    expect(out.rows.map((r) => r.title)).toEqual(SIGNED);
    // What each row draws on is research's: only the titles are held.
    expect(out.rows[1]!.from).toEqual({ answers: [1] });
    expect(out.retitled).toEqual([null, RESEARCHED[1]!.title, null, RESEARCHED[3]!.title]);
    expect(out.thesis).toBe(THESIS);
    expect(out.thesisSuggested).toBe(RESEARCH_THESIS);
  });

  it("touches nothing with no sign-off, and no row when the rows can't be paired", () => {
    const none = keepSignedOff(null, RESEARCHED, RESEARCH_THESIS);
    expect(none.rows.map((r) => r.title)).toEqual(RESEARCHED.map((r) => r.title));
    expect(none.thesis).toBe(RESEARCH_THESIS);
    expect(none.thesisSuggested).toBeNull();
    const fewer = keepSignedOff({ rows: FIRST, thesis: THESIS }, RESEARCHED.slice(0, 3), null);
    expect(fewer.rows.map((r) => r.title)).toEqual(RESEARCHED.slice(0, 3).map((r) => r.title));
    expect(fewer.retitled).toEqual([null, null, null]);
    // The sentence is still the one signed off when Moe sends none.
    expect(fewer.thesis).toBe(THESIS);
  });
});

describe("the researched card after sign-off (live, 23 Nov)", () => {
  it("keeps the signed-off titles and subtitle, flags each rewritten row on the card, and tells Moe", async () => {
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true, thesis: THESIS });
    expect(first.firstOutline).toBe(true);
    // The analyst signs it off as is: research runs and Moe offers the card again with new wording.
    const researched = await offer(svc, { outline: RESEARCHED, thesis: RESEARCH_THESIS });
    expect(researched.offerId).not.toBe(first.offerId);
    expect(researched.outline!.map((r) => r.title)).toEqual(SIGNED);
    expect(researched.thesis).toBe(THESIS);
    // Rows 2 and 4 (slides 3 and 5) are flagged for the analyst's OK; the others are not.
    const notes = researched.outline!.map((r) => r.note ?? "");
    expect(notes[1]).toContain(`“${RESEARCHED[1]!.title}”`);
    expect(notes[3]).toContain(`“${RESEARCHED[3]!.title}”`);
    expect(notes[0]).not.toContain("Research suggests");
    expect(notes[2]).not.toContain("Research suggests");
    // A flag would hold Make slides: the suggestion never does.
    expect(researched.outline!.every((r) => !r.flag)).toBe(true);
    expect(researched.note).toContain(`“${RESEARCH_THESIS}”`);
    // Moe hears that the titles were kept, so it never says they changed.
    expect(offerLine(researched)).toContain("keeps their titles on slides 3, 5");
  });

  it("the analyst who signed off an edited title keeps their edit through research", async () => {
    const svc = services();
    const first = await offer(svc, { outline: FIRST, firstOutline: true, thesis: THESIS });
    const mine = "Subsidies make heat pumps cheaper than gas boilers";
    await saveCard(svc, first.offerId, {
      cardVersion: 0,
      outline: first.outline!.map((r, i) => ({ id: r.id, title: i === 1 ? mine : r.title })),
    });
    const researched = await offer(svc, { outline: RESEARCHED, thesis: RESEARCH_THESIS });
    expect(researched.outline![1]!.title).toBe(mine);
  });

  it("a retitle the analyst makes on the card takes the suggestion off the row", async () => {
    const svc = services();
    await offer(svc, { outline: FIRST, firstOutline: true, thesis: THESIS });
    const researched = await offer(svc, { outline: RESEARCHED, thesis: RESEARCH_THESIS });
    const taken = fileOfferSchema.parse(
      await saveCard(svc, researched.offerId, {
        cardVersion: 0,
        outline: researched.outline!.map((r, i) => ({
          id: r.id,
          title: i === 1 ? RESEARCHED[1]!.title : r.title,
        })),
      })
    );
    expect(taken.outline![1]!.title).toBe(RESEARCHED[1]!.title);
    expect(taken.outline![1]!.note ?? "").not.toContain("Research suggests");
    expect(taken.outline![3]!.note).toContain("Research suggests");
  });

  it("a later card is Moe's to retitle: only the card after the sign-off holds the titles", async () => {
    const svc = services();
    await offer(svc, { outline: FIRST, firstOutline: true, thesis: THESIS });
    await offer(svc, { outline: RESEARCHED, thesis: RESEARCH_THESIS });
    const asked = RESEARCHED.map((r, i) => (i === 2 ? { ...r, title: "Two brands now lead" } : r));
    const later = await offer(svc, { outline: asked, thesis: RESEARCH_THESIS });
    expect(later.outline![2]!.title).toBe("Two brands now lead");
  });
});
