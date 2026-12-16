/**
 * 3.5.12, reorder by asking: make_file's `edit` reads a move (the slide and its place once moved); a move with no place
 * is named back to Moe; a PPTX file's move is declined with a reason that names it.
 */
import { describe, expect, it } from "vitest";
import { deckEditOf, editedWords, slidesSeen } from "../deck-edit.js";

const FILE = "00000000-0000-4000-8000-0000000000d1";

describe("a move asked of a deck", () => {
  it("is read with its place; its words are kept; nothing of a new slide's material rides on it", () => {
    const { edit, problems } = deckEditOf({
      fileId: FILE,
      changes: [{ kind: "move", slide: 5, to: 2, change: "lead with it", from: { answers: [1] } }],
    });
    expect(problems).toEqual([]);
    expect(edit?.changes).toEqual([{ kind: "move", slide: 5, to: 2, change: "lead with it" }]);
  });

  it("with no place to go is a problem Moe fixes, and no card is made from it", () => {
    const { edit, problems } = deckEditOf({
      fileId: FILE,
      changes: [{ kind: "move", slide: 5, change: "" }],
    });
    expect(problems).toEqual([{ of: "to", n: 1, slide: 5 }]);
    expect(edit).toBeNull();
  });

  it("the card's line says each move as saved, and a move alone is not 'No slide changed'", () => {
    const line = editedWords({
      changed: [],
      total: 6,
      declined: [],
      title: null,
      fromEdits: [],
      wordsOnly: [],
      same: [],
      moved: [{ from: 5, to: 2 }],
    });
    expect(line).toBe("Slide 5 moved to 2.");
  });

  it("the card names the slide a move is about, as the file shows it", () => {
    const seen = slidesSeen(
      { fileId: FILE, changes: [{ kind: "move", slide: 2, to: 3, change: "" }] },
      [{ paragraphs: ["Deck"] }, { paragraphs: ["Margins are falling"] }],
      "Deck"
    );
    expect(seen.get(0)).toBe("Move slide 2 to 3 · “Margins are falling”");
  });
});
