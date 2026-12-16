/**
 * What Moe did in earlier turns (H2): each earlier answer reaches Moe with what its turn did, in the strip's own words;
 * a turn stopped or failed before its answer keeps what it had done by then; a cut history says how much it cut; the
 * history reads Moe's own words, not the voice's re-flow.
 */
import { describe, expect, it } from "vitest";
import type { LedgerEntry } from "@simplesurface/shared";
import {
  boundEarlier,
  earlierHistory,
  ledgerCallRecord,
  storedLedger,
  ANSWER_ORIGINAL_CALL,
  type TurnEnd,
} from "../history-did.js";
import { drawnLine } from "../image.js";
import { toolLines } from "../tools.js";
import {
  EMPTY_SNAPSHOT,
  registeredDefaults,
  withContentScope,
  type ContentScope,
} from "../../moe-content/store.js";
import { codeFactsIn } from "../../moe-content/contract.js";

const entry = (e: Partial<LedgerEntry> & Pick<LedgerEntry, "tool" | "outcome">): LedgerEntry => ({
  seq: 1,
  what: e.tool,
  ids: {},
  landed: e.outcome === "done",
  pass: "first",
  ...e,
});
const TABLE = entry({
  tool: "place_on_canvas",
  outcome: "done",
  kind: "table",
  onCanvas: true,
  ids: { block: "b1" },
});
const PICTURE = entry({
  tool: "generate_image",
  outcome: "done",
  kind: "image",
  ids: { image: "img-1" },
  onCanvas: false,
});
const ask = (text: string) => ({
  role: "user" as const,
  segments: [{ type: "text" as const, text }],
});
const said = (text: string, ended: TurnEnd, did: LedgerEntry[], more: unknown[] = []) => ({
  role: "assistant" as const,
  segments: [...(text ? [{ type: "text" as const, text }] : []), ...more] as never[],
  toolCalls: [ledgerCallRecord("r1", { ended, entries: did })],
});
const lighthouse = {
  type: "image",
  imageId: "img-1",
  alt: "A lighthouse at dusk",
  widthPx: 8,
  heightPx: 8,
};

describe("the line in front of an earlier answer", () => {
  it("turn 2's history says turn 1 placed a table and drew a picture, in the receipt's words, naming the picture", () => {
    const h = earlierHistory([
      ask("Compare the peers and draw a lighthouse."),
      said("Here they are.", "answered", [TABLE, PICTURE], [lighthouse]),
    ]);
    const receipt = toolLines.landed({ placed: ["table"], changed: [] });
    expect(h[1]!.text).toBe(
      `[Moe did: ${receipt}; ${drawnLine(false)} (A lighthouse at dusk)]\n\n[Answer 1]\nHere they are.`
    );
    expect(h[1]!.did).toEqual({ turn: 1, did: [TABLE, PICTURE], ended: "answered" });
  });

  it("the words come from the receipt's keys: a draft of the canvas receipt changes the line", async () => {
    const scope: ContentScope = {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([
        [
          "copy:receipt.CANVAS",
          {
            placed: "On the board: {{kinds}}",
            changed: "x {{kinds}}",
            both: "{{placed}} {{changed}}",
          },
        ],
      ]),
      draftOf: "00000000-0000-4000-8000-000000000001",
    };
    await withContentScope(scope, async () => {
      const h = earlierHistory([ask("Peers?"), said("Done.", "answered", [TABLE])]);
      expect(h[1]!.text).toMatch(/^\[Moe did: On the board: a table\]/);
    });
  });

  it("refused and failed actions are not said as done; one that may have landed is said so", () => {
    const h = earlierHistory([
      ask("Peers?"),
      said("Done.", "answered", [
        entry({ tool: "place_on_canvas", outcome: "refused", kind: "table" }),
        entry({ tool: "generate_image", outcome: "failed", mayHaveLanded: true }),
      ]),
    ]);
    expect(h[1]!.text).toBe(
      `[Moe did: ${toolLines.failed("generate_image").text}, but it may have gone through anyway]\n\n[Answer 1]\nDone.`
    );
  });

  it("an answer whose turn did nothing has no line", () => {
    const h = earlierHistory([ask("Peers?"), said("Done.", "answered", [])]);
    expect(h[1]).toEqual({ role: "assistant", text: "[Answer 1]\nDone." });
  });
});

describe("a turn that ended before its answer", () => {
  it("stopped with one block placed and no prose: kept, and the next turn reads what had landed", () => {
    const h = earlierHistory([ask("Put the peers on the canvas."), said("", "stopped", [TABLE])]);
    expect(h).toHaveLength(2);
    expect(h[1]!.text).toBe(
      `[The analyst stopped this turn before the answer. By then Moe had: ${toolLines.landed({ placed: ["table"], changed: [] })}]`
    );
    expect(h[1]!.did?.ended).toBe("stopped");
  });

  it("failed with an action that may have landed: kept, saying so", () => {
    const h = earlierHistory([
      ask("Put the peers on the canvas."),
      said("", "failed", [
        entry({ tool: "place_on_canvas", outcome: "failed", mayHaveLanded: true }),
      ]),
    ]);
    expect(h[1]!.text).toBe(
      `[This turn failed before the answer. By then Moe had: ${toolLines.failed("place_on_canvas").text}, but it may have gone through anyway]`
    );
  });

  it("a turn with no entries and no prose stays dropped", () => {
    const h = earlierHistory([ask("Peers?"), said("", "stopped", [])]);
    expect(h).toEqual([{ role: "user", text: "Peers?" }]);
  });

  it("a failure after the answer keeps the answer, with what it did, not an ended line", () => {
    const h = earlierHistory([ask("Peers?"), said("The share was 18%.", "failed", [TABLE])]);
    expect(h[1]!.text).toMatch(/^\[Moe did: .*\]\n\n\[Answer 1\]\nThe share was 18%\.$/);
  });
});

describe("a history cut to fit", () => {
  const turn = (n: number) => [
    ask(`Question ${n}? ${"x".repeat(40)}`),
    said(`Answer ${n}.`, "answered", []),
  ];
  const chat = earlierHistory([...turn(1), ...turn(2), ...turn(3), ...turn(4)]);

  it("says how many of the earliest turns it left out, at its head", () => {
    const b = boundEarlier(chat, 150);
    expect(b.turnsCut).toBe(2);
    expect(b.turnsKept).toBe(2);
    expect(b.history[0]!.text).toMatch(
      /^\[The 2 earliest turns of this chat are not shown: they did not fit\.\]\n\nQuestion 3\?/
    );
  });

  it("one turn left out reads as one", () => {
    expect(boundEarlier(chat, 220).history[0]!.text).toMatch(/^\[The earliest turn of this chat/);
  });

  it("under the bound: no line", () => {
    const b = boundEarlier(chat);
    expect(b.turnsCut).toBe(0);
    expect(b.turnsKept).toBe(4);
    expect(b.history.map((m) => m.text).join("\n")).not.toMatch(/not shown/);
  });

  it("a kept history that opens on an answer gets the line as the analyst's side", () => {
    const b = boundEarlier(chat, 60);
    expect(b.history[0]).toEqual({
      role: "user",
      text: "[The 4 earliest turns of this chat are not shown: they did not fit.]",
    });
    expect(b.history[1]!.role).toBe("assistant");
  });

  it("the kept turns that did something come back for the situation, oldest first", () => {
    const b = boundEarlier(
      earlierHistory([
        ...turn(1),
        ask("Peers?"),
        said("Done.", "answered", [TABLE]),
        ask("Stop."),
        said("", "stopped", [PICTURE]),
      ])
    );
    expect(b.earlier).toEqual([
      { turn: 2, did: [TABLE], ended: "answered" },
      { turn: 3, did: [PICTURE], ended: "stopped" },
    ]);
  });
});

describe("Moe's own words", () => {
  it("the history carries Moe's markdown, not the voice's re-flow", () => {
    const h = earlierHistory([
      ask("EV share?"),
      {
        role: "assistant",
        // What the chat shows: the voice's re-flow.
        segments: [{ type: "text", text: "REFLOWED: Norway leads at 18%." }],
        toolCalls: [
          {
            name: ANSWER_ORIGINAL_CALL,
            output: {
              text: "Norway 18% ...",
              segments: [{ type: "text", text: "Norway leads, at 18%, as Moe wrote it." }],
            },
          },
        ],
      },
    ]);
    expect(h[1]!.text).toBe("[Answer 1]\nNorway leads, at 18%, as Moe wrote it.");
  });

  it("an older record with Moe's text only: the message as saved", () => {
    const h = earlierHistory([
      ask("EV share?"),
      {
        role: "assistant",
        segments: [{ type: "text", text: "Shown text." }],
        toolCalls: [{ name: ANSWER_ORIGINAL_CALL, output: { text: "Moe text." } }],
      },
    ]);
    expect(h[1]!.text).toBe("[Answer 1]\nShown text.");
  });
});

describe("the stored record", () => {
  it("reads back what was written, and nothing from a call it did not write", () => {
    const rec = ledgerCallRecord("r9", { ended: "failed", entries: [TABLE] });
    expect(rec.name).toBe("moe_ledger");
    expect(storedLedger([rec])).toEqual({ ended: "failed", entries: [TABLE] });
    expect(storedLedger([{ name: "moe_ledger", output: { ended: "nope" } }])).toBeNull();
    expect(storedLedger([{ name: "edit_file", output: {} }])).toBeNull();
    expect(storedLedger(undefined)).toBeNull();
  });
});

describe("anti-drift", () => {
  it("the prompt:history.* defaults name no tool and no briefing block (no_code_facts)", () => {
    const keys = [...registeredDefaults().keys()].filter((k) => k.startsWith("prompt:history."));
    expect(keys.sort()).toEqual([
      "prompt:history.CUT",
      "prompt:history.DID",
      "prompt:history.ENDED",
    ]);
    for (const k of keys)
      expect(codeFactsIn(registeredDefaults().get(k)), k).toEqual({ tools: [], headers: [] });
  });
});
