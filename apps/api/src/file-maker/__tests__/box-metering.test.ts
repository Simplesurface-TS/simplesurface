/**
 * The box's own compute is metered like a model call: each Cloud Run box request's wall time, at BOX_USD_PER_SECOND in
 * 100 ms steps, goes into the job's spend, onSpend and the round's trace. The local docker box and fakes cost nothing.
 * A fake model and a fake box on a fake clock: no paid call, no network, no docker.
 */
import { describe, expect, it } from "vitest";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import { BOX_USD_PER_SECOND, boxUsd, makeFile } from "../loop.js";
import type { BoxDriver, BoxRun, BoxSession } from "../types.js";

const SCRIPT = "```python\nprint('built')\n```";

function fakeModel(usd: number) {
  const chat = async (o: CallOpts): Promise<CallResult> => ({
    message: { role: "assistant", content: SCRIPT },
    finish: "stop",
    host: "openai",
    model: o.model,
    ms: 7,
    inTok: 1000,
    cachedTok: 0,
    outTok: 500,
    thinkTok: 0,
    usd,
  });
  return { chat };
}

const CLEAN: BoxRun = {
  exit: 0,
  timedOut: false,
  seconds: 1,
  stdout: "Built.",
  stderr: "",
  files: [{ name: "orders.xlsx", bytes: Buffer.from("PK fake") }],
  checks: { type: "xlsx", file: "orders.xlsx", problems: [], details: {} },
};

/** A box of the given kind on a shared fake clock: describe takes `describeMs`, each round `runMs`. */
function clockedBox(kind: string, clock: { t: number }, describeMs: number, runMs: number) {
  const box: BoxDriver = {
    kind,
    async open() {
      const s: BoxSession = {
        describeInputs: async () => {
          clock.t += describeMs;
          return {};
        },
        run: async () => {
          clock.t += runMs;
          return CLEAN;
        },
        close: async () => {},
      };
      return s;
    },
  };
  return box;
}

const INPUT = {
  format: "xlsx" as const,
  request: "Clean this up so I can use it.",
  answer: "Revenue was 3,454 [1].",
};

describe("boxUsd", () => {
  it("bills the Cloud Run box by wall time in 100 ms steps, rounded up", () => {
    expect(boxUsd("cloud-run", 8_000)).toBeCloseTo(80 * 0.1 * BOX_USD_PER_SECOND, 12);
    expect(boxUsd("cloud-run", 8_001)).toBeCloseTo(81 * 0.1 * BOX_USD_PER_SECOND, 12);
    expect(boxUsd("cloud-run", 1)).toBeCloseTo(0.1 * BOX_USD_PER_SECOND, 12);
  });

  it("costs nothing on the local docker box, a fake, or with no time", () => {
    expect(boxUsd("docker", 8_000)).toBe(0);
    expect(boxUsd("fake", 8_000)).toBe(0);
    expect(boxUsd("cloud-run", 0)).toBe(0);
  });
});

describe("makeFile meters the box's compute", () => {
  it("adds each Cloud Run box request to the spend, onSpend and the round's trace", async () => {
    const clock = { t: 1_000_000 };
    const heard: number[] = [];
    const out = await makeFile(
      INPUT,
      {
        chat: fakeModel(0.02).chat,
        box: clockedBox("cloud-run", clock, 1_000, 8_000),
        now: () => clock.t,
        onSpend: (usd) => heard.push(usd),
      },
      { capUsd: 0.5 }
    );
    const describeUsd = 1 * BOX_USD_PER_SECOND;
    const roundUsd = 8 * BOX_USD_PER_SECOND;
    expect(out.outcome).toBe("clean");
    expect(out.spentUsd).toBeCloseTo(0.02 + describeUsd + roundUsd, 10);
    // Every dollar the spend counts was heard by onSpend (the job's charge and its cap).
    expect(heard.reduce((a, b) => a + b, 0)).toBeCloseTo(out.spentUsd, 10);
    expect(heard).toEqual([expect.closeTo(describeUsd, 10), 0.02, expect.closeTo(roundUsd, 10)]);
    expect(out.trace.find((s) => s.step === "Round 1: running and checking")?.usd).toBeCloseTo(
      roundUsd,
      10
    );
    expect(out.trace.find((s) => s.step === "Reading the inputs in the box")?.usd).toBeCloseTo(
      describeUsd,
      10
    );
    expect(out.rounds[0]!.usd).toBeCloseTo(0.02 + roundUsd, 10);
  });

  it("charges nothing for the local docker box: the spend is the model's alone", async () => {
    const clock = { t: 0 };
    const heard: number[] = [];
    const out = await makeFile(
      INPUT,
      {
        chat: fakeModel(0.02).chat,
        box: clockedBox("docker", clock, 1_000, 8_000),
        now: () => clock.t,
        onSpend: (usd) => heard.push(usd),
      },
      { capUsd: 0.5 }
    );
    expect(out.spentUsd).toBe(0.02);
    expect(heard).toEqual([0.02]);
    expect(out.trace.some((s) => s.step === "Reading the inputs in the box")).toBe(false);
    expect(out.trace.find((s) => s.step === "Round 1: running and checking")?.usd).toBe(0);
  });
});
