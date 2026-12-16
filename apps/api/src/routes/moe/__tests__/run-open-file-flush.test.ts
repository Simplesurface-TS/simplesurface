/**
 * Walk 5 Nov, Check A: the analyst added a slide by hand ("Cold chain players"), the editor said "All changes saved" of
 * its own copy, and seconds later asked Moe to change "the slide titled Cold chain players". The stored file still had
 * Moe's 6 slides (the editor's copy reaches the file only on a force-save or when it closes), so the turn read a deck
 * without the hand slide and the card named slide 3. A turn sent with a file open in the editor saves what the editor
 * holds first, before anything of the turn reads a file; a turn with the panel closed asks nothing.
 */
import { describe, expect, it } from "vitest";
import { collectSse, createHarness, newSessionId } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";

const DECK = "00000000-0000-4000-8000-00000000d3c4";

describe("a turn sent with a file open in the editor", () => {
  it("saves the editor's unsaved work before the turn starts", async () => {
    const order: string[] = [];
    const turn = fakeTurn({ answer: "The change is on the card." });
    const h = await createHarness({
      orchestrator: {
        runTurn: async (...args) => {
          order.push("turn");
          return turn(...args);
        },
        flushOpenFile: async (workspaceId, documentId) => {
          order.push(`flush ${documentId} in ${workspaceId}`);
          return "saved";
        },
      },
    });
    try {
      const events = await collectSse(
        h.injectSseStream(`/workspaces/${h.fixtures.workspaceId}/moe/run`, {
          prompt: 'On the slide titled "Cold chain players", change the title',
          sessionId: newSessionId(),
          activeDocumentId: DECK,
          workspace: { openTabs: [], docPanelOpen: true, canvasOpen: false },
        })
      );
      expect(events.at(-1)?.type).toBe("run:completed");
      expect(order).toEqual([`flush ${DECK} in ${h.fixtures.workspaceId}`, "turn"]);
    } finally {
      await h.close();
    }
  });

  it("asks nothing when the editor panel is closed, and a flush that fails never fails the turn", async () => {
    const asked: string[] = [];
    const turn = fakeTurn({ answer: "Done." });
    const closed = await createHarness({
      orchestrator: {
        runTurn: turn,
        flushOpenFile: async (_w, id) => {
          asked.push(id);
          return "none";
        },
      },
    });
    const failing = await createHarness({
      orchestrator: {
        runTurn: fakeTurn({ answer: "Done." }),
        flushOpenFile: async () => {
          throw new Error("document server down");
        },
      },
    });
    try {
      await collectSse(
        closed.injectSseStream(`/workspaces/${closed.fixtures.workspaceId}/moe/run`, {
          prompt: "Hello",
          sessionId: newSessionId(),
          activeDocumentId: DECK,
          workspace: { openTabs: [], docPanelOpen: false, canvasOpen: false },
        })
      );
      expect(asked).toEqual([]);
      const events = await collectSse(
        failing.injectSseStream(`/workspaces/${failing.fixtures.workspaceId}/moe/run`, {
          prompt: "Hello",
          sessionId: newSessionId(),
          activeDocumentId: DECK,
          workspace: { openTabs: [], docPanelOpen: true, canvasOpen: false },
        })
      );
      expect(events.at(-1)?.type).toBe("run:completed");
    } finally {
      await closed.close();
      await failing.close();
    }
  });
});
