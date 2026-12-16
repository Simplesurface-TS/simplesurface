/**
 * A deck Moe made is a source like any other (founder, 21 Nov; reverts #1199's bar). Which file is a source, and how to
 * cite through it, is Moe's judgment; code keeps only the figure guarantee: a figure reaches a slide when a cited
 * passage states it. Code only: no model, no database.
 */
import { describe, expect, it } from "vitest";
import { SIMPLESLIDES_MIME } from "@simplesurface/shared";
import { coverPage, framePage } from "../../simpleslides/frame.js";
import { readerFor } from "../../moe-next/readers/index.js";
import { documentUrl } from "../../moe-next/evidence.js";
import type { SessionSourceRow } from "../../moe-next/update/material.js";
import { addMaterial, deckMaterial, type DeckSources } from "../deck-material.js";
import { chatOf } from "./helpers.js";

const DECK = "00000000-0000-4000-8000-0000000005d1";

const deckBytes = new TextEncoder().encode(
  JSON.stringify({
    kind: "simpleslides",
    v: 1,
    theme: "classic",
    title: "Battery deck",
    css: ".ss-slide{}",
    slides: [
      {
        id: "p1",
        html: coverPage({
          title: "Battery storage outlook",
          subtitleHtml: 'Installed capacity reaches <span class="fig">790 GW</span> by 2030.',
          kicker: "Market outlook",
          date: "20 Nov 2026",
          source: "Source: BNEF (2025)",
        }),
      },
      {
        id: "p2",
        html: framePage({
          label: "Cost",
          titleHtml: "A system costs €7,374",
          body: '<div class="ss-panel"><p>Each system costs €7,374 installed.</p></div>',
          source: "",
          page: 2,
          total: 2,
        }),
      },
    ].map((s) => ({ ...s, refs: [], charts: [] })),
  })
);

async function sources(): Promise<DeckSources> {
  const reading = await readerFor("simpleslides")({
    name: "Battery deck",
    mimeType: SIMPLESLIDES_MIME,
    bytes: deckBytes,
  });
  if (!reading.ok) throw new Error(reading.reason);
  const deck: SessionSourceRow = {
    sourceId: "s-deck",
    url: documentUrl(DECK),
    title: "Battery deck",
    bodyText: reading.passages.join("\n\n"),
    readStatus: "full",
  };
  return {
    messages: chatOf([
      {
        q: "What does the battery deck say?",
        a: [
          { type: "text", text: "## Capacity\n\nInstalled capacity reaches 790 GW by 2030" },
          { type: "cite", sourceIds: ["s-deck"] },
          { type: "text", text: ". Moe thinks prices will halve." },
        ],
      },
    ]),
    sessionSources: [deck],
    report: null,
    files: [{ documentId: DECK, name: "Battery deck" }],
  };
}

describe("a deck Moe made is a source", () => {
  it("a row naming the deck draws on it, on an outline and on a change card", async () => {
    const src = await sources();
    const read = deckMaterial(
      src,
      [{ title: "Cost", from: { files: ["Battery deck"] } }],
      "Storage"
    );
    expect(read.unresolved).toEqual([]);
    expect(read.rows[0]).toMatchObject({ sources: ["F1"], flag: null });
    expect(read.facts.sources[0]!.text).toContain("790 GW");
    const add = addMaterial(
      src,
      [{ kind: "add", slide: 2, change: "From the deck", from: { files: ["Battery deck"] } }],
      "Storage"
    );
    expect(add.rows.get(0)).toMatchObject({ sources: ["F1"], flag: null });
  });

  it("an answer citing the deck passes its cited figure; the uncited sentence still goes", async () => {
    const read = deckMaterial(
      await sources(),
      [{ title: "Capacity", from: { answers: [1] } }],
      "Storage"
    );
    expect(read.rows[0]).toMatchObject({ sources: ["A1"], flag: null });
    const text = read.facts.sources[0]!.text;
    expect(text).toContain("790 GW by 2030 [1]");
    expect(text).not.toContain("halve");
    expect((read.facts.citations ?? []).map((c) => c.url)).toEqual([documentUrl(DECK)]);
  });
});
