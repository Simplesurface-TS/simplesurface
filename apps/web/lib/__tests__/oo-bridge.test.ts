/**
 * OnlyOffice bridge — each editor listens only to the plugin inside its own frame. Found live 2026-09-15: with a Word
 * doc and a deck open side by side, the deck's handle took the Word plugin's "ready", so report-review comments went
 * to the Word editor ("wrong_editor_type:word") and never reached the deck.
 */
import { describe, expect, it } from "vitest";
import { isFromOwnPlugin } from "../oo-bridge";

const win = (parent?: unknown) => ({ parent }) as unknown as Window;

describe("isFromOwnPlugin", () => {
  it("accepts only messages from a plugin inside this editor's own frame", () => {
    const deckEditor = win();
    const wordEditor = win();
    expect(isFromOwnPlugin(win(deckEditor), deckEditor)).toBe(true);
    expect(isFromOwnPlugin(win(wordEditor), deckEditor)).toBe(false);
  });

  it("rejects when either side is missing or the source can't be read", () => {
    expect(isFromOwnPlugin(null, win())).toBe(false);
    expect(isFromOwnPlugin(win(win()), null)).toBe(false);
    const unreadable = {
      get parent() {
        throw new Error("cross-origin");
      },
    } as unknown as Window;
    expect(isFromOwnPlugin(unreadable, win())).toBe(false);
  });
});
