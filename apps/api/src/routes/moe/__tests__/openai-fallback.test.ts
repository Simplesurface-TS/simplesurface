/**
 * When the $$ models do not answer (OpenAI down), the turn runs again on the $ models with one plain line in the chat,
 * and the answer comes. Stub database, scripted turn: no model call.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult, ReplyMsg } from "../../../moe-next/llm.js";

// The research loop's model is scripted for the ledger case below (H1): `chat` takes the next step of `research`
// (a reply, or an error to throw); every other model call keeps the real module, which has no key here.
const research: (ReplyMsg | Error)[] = [];
vi.mock("../../../moe-next/llm.js", async (orig) => {
  const real = (await orig()) as typeof import("../../../moe-next/llm.js");
  return {
    ...real,
    chat: vi.fn(async (o: CallOpts): Promise<CallResult> => {
      const next = research.shift();
      if (!next) return real.chat(o);
      if (next instanceof Error) throw next;
      return {
        message: next,
        finish: "stop",
        host: "openai",
        model: o.model,
        ms: 1,
        inTok: 10,
        cachedTok: 0,
        outTok: 5,
        thinkTok: 0,
        usd: 0.0001,
      };
    }),
  };
});
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import { HostError } from "../../../moe-next/llm.js";
import { FALLBACK_LINE, openAiFallback } from "../../../moe-next/fallback.js";
import { runAgentTurn } from "../../../moe-next/run.js";
import type { ImageShell } from "../../../moe-next/image.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../../moe-content/store.js";
import { snapshotOf } from "../../../moe-content/cache.js";

describe("openAiFallback", () => {
  const down = new HostError("openai: 503", true);

  it("moves a $$ turn whose OpenAI model failed to the $ research model", () => {
    expect(
      openAiFallback({
        err: down,
        tier: "serious",
        model: "gpt-6.1-sol",
        aborted: false,
        started: false,
      })
    ).toEqual({ tier: "casual", model: "deepseek-v4-pro" });
  });

  it("does nothing for a $ turn, another kind of error, a stopped run, or a turn that already filed or offered", () => {
    const base = {
      err: down,
      tier: "serious" as const,
      model: "gpt-6.1-sol" as const,
      aborted: false,
      started: false,
    };
    expect(openAiFallback({ ...base, tier: "casual", model: "deepseek-v4-pro" })).toBeNull();
    expect(openAiFallback({ ...base, err: new Error("bad request") })).toBeNull();
    expect(openAiFallback({ ...base, aborted: true })).toBeNull();
    expect(openAiFallback({ ...base, started: true })).toBeNull();
    expect(openAiFallback({ ...base, model: "deepseek-v4-pro" })).toBeNull();
  });

  it("the line is plain: no model names, no price", () => {
    expect(FALLBACK_LINE).toBe("The $$ models aren't answering right now, so this one runs on $.");
    expect(FALLBACK_LINE).not.toMatch(/gpt|openai|\d/i);
  });
});

describe("Moe run: OpenAI does not answer on a $$ chat", () => {
  const harnesses: Harness[] = [];
  afterAll(async () => {
    for (const h of harnesses) await h.close();
  });

  const quiet = { round: async () => ({ line: null, call: null }) };

  async function setup(fail: boolean) {
    const inputs: TurnInput[] = [];
    const ok = fakeTurn({ answer: "Viessmann leads the German market [S1.1]." });
    const runTurn = (async (input: TurnInput) => {
      inputs.push(input);
      if (fail && inputs.length === 1) throw new HostError("openai: 503", true);
      return ok(input);
    }) as typeof runAgentTurn;
    const harness = await createHarness({ orchestrator: { runTurn, voice: quiet } });
    harnesses.push(harness);
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        sessionId: newSessionId(),
        prompt: "Who leads the German heat pump market?",
        tier: "serious",
      })
    );
    return { inputs, events };
  }

  it("runs again on the $ models with one plain line, and the answer comes", async () => {
    const { inputs, events } = await setup(true);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toMatchObject({ tier: "serious" });
    expect(inputs[0]!.agent.model).toBe("gpt-6.1-sol");
    expect(inputs[1]).toMatchObject({ tier: "casual" });
    expect(inputs[1]!.agent.model).toBe("deepseek-v4-pro");
    const lines = events.filter((e) => e.type === "activity" && e.label === FALLBACK_LINE);
    expect(lines).toHaveLength(1);
    const types = events.map((e) => e.type);
    expect(types).toContain("run:completed");
    expect(types).not.toContain("run:errored");
  });

  it("says the line as the content store has it (copy:fallback.LINE, review of quickwins finding 3)", async () => {
    const edited = "The faster models are busy, so this answer comes from the everyday ones.";
    setSnapshot(snapshotOf(5, { "copy:fallback.LINE": { v: edited, base: "x" } }));
    try {
      const { events } = await setup(true);
      expect(events.filter((e) => e.type === "activity" && e.label === edited)).toHaveLength(1);
      expect(events.filter((e) => e.type === "activity" && e.label === FALLBACK_LINE)).toHaveLength(
        0
      );
    } finally {
      setSnapshot(EMPTY_SNAPSHOT);
    }
  });

  it("says nothing when OpenAI answers", async () => {
    const { inputs, events } = await setup(false);
    expect(inputs).toHaveLength(1);
    expect(events.filter((e) => e.type === "activity" && e.label === FALLBACK_LINE)).toHaveLength(
      0
    );
  });
});

// H1: the fallback re-runs a turn only when its ledger shows it has not acted. A turn that drew a picture and placed a
// block before OpenAI dropped is not run again: one picture, one placement, one charge. The real research loop runs
// (run.ts and its tools), its model scripted, the picture and the canvas stand-ins that count what they do.
describe("Moe run: OpenAI drops after the turn has acted", () => {
  const harnesses: Harness[] = [];
  afterAll(async () => {
    for (const h of harnesses) await h.close();
    setSnapshot(EMPTY_SNAPSHOT);
  });
  const quiet = { round: async () => ({ line: null, call: null }) };
  const toolCall = (id: string, name: string, args: Record<string, unknown>) => ({
    id,
    type: "function" as const,
    function: { name, arguments: JSON.stringify(args) },
  });

  async function setup(firstRound: ReplyMsg) {
    // The picture check is a model call of its own: off, so the scripted steps are the research loop's. Drawing is
    // switched on, so the turn's situation offers generate_image (H3); the drawer itself is this test's.
    setSnapshot(
      snapshotOf(9, {
        "setting:image.check": { v: 0, base: "x" },
        "setting:image.enabled": { v: 1, base: "x" },
      })
    );
    research.length = 0;
    research.push(firstRound, new HostError("openai: 503", true));
    const inputs: TurnInput[] = [];
    let draws = 0;
    const placed: unknown[] = [];
    const image: ImageShell = {
      gate: async () => null,
      release: () => {},
      draw: async () => {
        draws++;
        return {
          ok: true,
          imageId: `img-${draws}`,
          widthPx: 1024,
          heightPx: 1024,
          alt: "a heat pump",
          onCanvas: false,
          usd: 0.04,
          ms: 5,
          modelId: "gpt-image-1",
        };
      },
    };
    const runTurn = (async (input: TurnInput) => {
      inputs.push(input);
      return runAgentTurn({
        ...input,
        image,
        canvas: async (p) => {
          placed.push(p);
          return { ok: true, blockId: `b-${placed.length}` };
        },
      });
    }) as typeof runAgentTurn;
    const harness = await createHarness({ orchestrator: { runTurn, voice: quiet } });
    harnesses.push(harness);
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        sessionId: newSessionId(),
        prompt: "Draw a cover for the heat pump note and put a note on the canvas.",
        tier: "serious",
      })
    );
    return { inputs, events, draws: () => draws, placed };
  }

  it("a picture drawn and a block placed: no second run, so no second draw, placement or charge", async () => {
    const { inputs, events, draws, placed } = await setup({
      role: "assistant",
      content: "",
      tool_calls: [
        toolCall("t1", "generate_image", { prompt: "A heat pump, flat illustration" }),
        toolCall("t2", "place_on_canvas", { kind: "note", text: "Check the margins" }),
      ],
    });
    expect(inputs).toHaveLength(1);
    expect(draws()).toBe(1);
    expect(placed).toHaveLength(1);
    // One paid draw on the turn's trace: the one the meter charges.
    expect(inputs[0]!.trace!.filter((st) => st.step === "draw")).toHaveLength(1);
    expect(inputs[0]!.ledger!.entries.map((e) => [e.tool, e.outcome, e.landed])).toEqual([
      ["generate_image", "done", true],
      ["place_on_canvas", "done", true],
    ]);
    expect(events.filter((e) => e.type === "activity" && e.label === FALLBACK_LINE)).toHaveLength(
      0
    );
    expect(events.map((e) => e.type)).toContain("run:errored");
  });

  it("a placement that was refused did nothing: the turn still runs again on the $ models", async () => {
    const { inputs, placed } = await setup({
      role: "assistant",
      content: "",
      // No such block kind: refused before anything is placed.
      tool_calls: [toolCall("t1", "place_on_canvas", { kind: "video", text: "x" })],
    });
    expect(placed).toHaveLength(0);
    expect(inputs).toHaveLength(2);
    expect(inputs[1]).toMatchObject({ tier: "casual", pass: "fallback" });
    expect(inputs[0]!.ledger).toBe(inputs[1]!.ledger);
  });
});
