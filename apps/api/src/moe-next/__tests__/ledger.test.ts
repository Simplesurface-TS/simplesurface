/**
 * The turn ledger (H1): every acting tool call writes one typed entry, appended at one place (run.ts, the tool round),
 * stamped with the run's pass; the canvas receipt is built from it; a tool that throws after it could have acted is
 * recorded as maybe landed, and Moe is told not to call it again. The model is scripted: no paid calls.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult, ReplyMsg as Msg } from "../llm.js";

const calls: CallOpts[] = [];
let script: Msg[] = [];
const result = (message: Msg, model: CallOpts["model"]): CallResult => ({
  message,
  finish: "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});
vi.mock("../llm.js", async (orig) => ({
  ...((await orig()) as object),
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    return result(script.shift() ?? { role: "assistant", content: "Done." }, o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ role: "assistant", content: "{}" }, o.model)],
  })),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import { newTurnLedger } from "../ledger.js";
import type { ImageShell } from "../image.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../moe-content/store.js";
import { snapshotOf } from "../../moe-content/cache.js";

const call = (id: string, name: string, args: Record<string, unknown>) => ({
  id,
  type: "function" as const,
  function: { name, arguments: JSON.stringify(args) },
});
const round = (...tool_calls: ReturnType<typeof call>[]): Msg => ({
  role: "assistant",
  content: "",
  tool_calls,
});
const NOTE = { kind: "note", title: "Follow up", text: "Ask about margins" };
const toolReplies = () =>
  calls.flatMap((c) => c.messages.filter((m) => m.role === "tool").map((m) => m.content));

/** A picture shell that counts what it draws. */
function shell(onCanvas = false): ImageShell & { drawn: number } {
  const s = {
    drawn: 0,
    gate: async () => null,
    release: () => {},
    draw: async () => {
      s.drawn++;
      return {
        ok: true as const,
        imageId: `img-${s.drawn}`,
        widthPx: 1024,
        heightPx: 1024,
        alt: "a heat pump",
        onCanvas,
        usd: 0.04,
        ms: 5,
        modelId: "gpt-image-1",
      };
    },
  };
  return s;
}

beforeEach(() => {
  calls.length = 0;
  script = [];
  // The picture check is a model call: off here, so the scripted rounds are the research loop's alone.
  setSnapshot(snapshotOf(7, { "setting:image.check": { v: 0, base: "x" } }));
});
afterAll(() => setSnapshot(EMPTY_SNAPSHOT));

describe("one ledger entry per acting call, appended in the tool round", () => {
  it("a placement and a picture are done and landed, in call order, stamped with the pass", async () => {
    const ledger = newTurnLedger();
    const pictures = shell(true);
    script = [
      round(
        call("t1", "generate_image", { prompt: "A heat pump, flat illustration" }),
        call("t2", "place_on_canvas", NOTE),
        call("t3", "search", { query: "heat pumps" })
      ),
      { role: "assistant", content: "Here you are." },
    ];
    const activity: string[] = [];
    await runAgentTurn({
      agent: MOE,
      question: "Draw a cover and put a note on the canvas",
      depth: "quick",
      ledger,
      pass: "fallback",
      image: pictures,
      canvas: async () => ({ ok: true, blockId: "b-1", ref: "B1" }),
      onActivity: (a) => activity.push(a.text),
    });
    expect(ledger.entries).toEqual([
      {
        seq: 1,
        tool: "generate_image",
        outcome: "done",
        what: "image",
        kind: "image",
        ids: { image: "img-1" },
        onCanvas: true,
        landed: true,
        pass: "fallback",
      },
      {
        seq: 2,
        tool: "place_on_canvas",
        outcome: "done",
        what: 'note "Follow up"',
        kind: "note",
        ids: { block: "b-1" },
        onCanvas: true,
        landed: true,
        pass: "fallback",
      },
    ]);
    expect(pictures.drawn).toBe(1);
    // The receipt is built from the ledger: the picture's own line, then the receipt naming both.
    expect(activity).toContain("Drew an image and placed it on the canvas");
    expect(activity).toContain("Placed on the canvas: a picture and a note");
  });

  it("a refused placement is recorded as refused, not landed, and makes no receipt", async () => {
    const ledger = newTurnLedger();
    script = [round(call("t1", "place_on_canvas", NOTE)), { role: "assistant", content: "Ok." }];
    const activity: string[] = [];
    await runAgentTurn({
      agent: MOE,
      question: "Put a note on the canvas",
      depth: "quick",
      ledger,
      canvas: async () => ({ ok: false, message: "5 blocks is the most for one answer." }),
      onActivity: (a) => activity.push(a.text),
    });
    expect(ledger.entries).toEqual([
      expect.objectContaining({
        tool: "place_on_canvas",
        outcome: "refused",
        landed: false,
        pass: "first",
      }),
    ]);
    expect(activity.some((t) => t.startsWith("Placed on the canvas"))).toBe(false);
  });

  it("two runs sharing one ledger number on from each other; the receipt names both runs' blocks", async () => {
    const ledger = newTurnLedger();
    const place = async () => ({ ok: true as const, blockId: `b-${ledger.entries.length + 1}` });
    script = [round(call("t1", "place_on_canvas", NOTE)), { role: "assistant", content: "Ok." }];
    await runAgentTurn({ agent: MOE, question: "a note", depth: "quick", ledger, canvas: place });
    script = [
      round(call("t2", "place_on_canvas", { kind: "text", text: "More on margins" })),
      { role: "assistant", content: "Ok." },
    ];
    const activity: string[] = [];
    await runAgentTurn({
      agent: MOE,
      question: "and a text block",
      depth: "quick",
      ledger,
      pass: "correction",
      canvas: place,
      onActivity: (a) => activity.push(a.text),
    });
    expect(ledger.entries.map((e) => [e.seq, e.pass, e.kind])).toEqual([
      [1, "first", "note"],
      [2, "correction", "text"],
    ]);
    expect(activity).toContain("Placed on the canvas: a note and a text block");
  });
});

describe("failure guidance: never invite a retry of an action that may have landed", () => {
  it("a placement that throws is failed and maybe landed; Moe hears the check-first line", async () => {
    const ledger = newTurnLedger();
    script = [round(call("t1", "place_on_canvas", NOTE)), { role: "assistant", content: "Ok." }];
    const activity: string[] = [];
    await runAgentTurn({
      agent: MOE,
      question: "a note",
      depth: "quick",
      ledger,
      canvas: async () => {
        throw new Error("socket closed after the block was saved");
      },
      onActivity: (a) => activity.push(a.text),
    });
    expect(ledger.entries).toEqual([
      expect.objectContaining({
        tool: "place_on_canvas",
        outcome: "failed",
        landed: false,
        mayHaveLanded: true,
      }),
    ]);
    const reply = toolReplies()[0]!;
    expect(reply).toContain("place_on_canvas failed: socket closed after the block was saved.");
    expect(reply).toContain("don't call it again this turn");
    expect(reply).not.toContain("Try again differently");
    expect(activity).toContain("Placing on the canvas failed");
  });

  it("walk 5 Dec (N-B1): a make_file that throws says asking again is safe, never that it may have gone through", async () => {
    const ledger = newTurnLedger();
    script = [
      round(call("t1", "make_file", { format: "pptx", outline: [{ title: "The ask" }] })),
      { role: "assistant", content: "Ok." },
    ];
    await runAgentTurn({
      agent: MOE,
      question: 'Slide 2 ("The ask") has nothing to draw on yet: write what it needs.',
      depth: "quick",
      ledger,
      makeFile: async () => {
        throw new Error("could not read the open card");
      },
    });
    expect(ledger.entries).toEqual([
      expect.objectContaining({ tool: "make_file", outcome: "failed", landed: false }),
    ]);
    const reply = toolReplies()[0]!;
    expect(reply).toContain(
      "make_file failed: could not read the open card. Calling it again with the same card is safe"
    );
    expect(reply).toContain("Call it once more.");
    expect(reply).toContain("never say it is back");
    // Not the check-first line, which told Moe the card may have gone through and not to try again.
    expect(reply).not.toContain("may have gone through anyway");
  });

  it("an edit_file that throws reads as its own failed line, not 'A step failed'", async () => {
    script = [
      round(call("t1", "edit_file", { file: "Q3 plan.docx", changes: [] })),
      { role: "assistant", content: "Ok." },
    ];
    const activity: string[] = [];
    await runAgentTurn({
      agent: MOE,
      question: "shorten the intro of Q3 plan.docx",
      depth: "quick",
      editFile: async () => {
        throw new Error("editor gone");
      },
      onActivity: (a) => activity.push(a.text),
    });
    expect(activity).toContain("Changing the file failed");
    expect(activity).not.toContain("A step failed");
  });

  it("the two failure lines are content keys", async () => {
    setSnapshot(
      snapshotOf(8, {
        "setting:image.check": { v: 0, base: "x" },
        "prompt:tools.FAILED_CHECK_FIRST": { v: "CHECK FIRST {{name}} / {{error}}", base: "x" },
      })
    );
    try {
      script = [round(call("t1", "place_on_canvas", NOTE)), { role: "assistant", content: "Ok." }];
      await runAgentTurn({
        agent: MOE,
        question: "a note",
        depth: "quick",
        canvas: async () => {
          throw new Error("boom");
        },
      });
      expect(toolReplies()[0]).toBe("CHECK FIRST place_on_canvas / boom");
    } finally {
      setSnapshot(EMPTY_SNAPSHOT);
    }
  });
});
