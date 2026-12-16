/**
 * The maker loop with a fake model (recorded replies) and a fake box: no paid call, no docker.
 */
import { describe, expect, it } from "vitest";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import { extractCode, feedbackFor, makeFile, prepareInputs, userPrompt } from "../loop.js";
import type { BoxDriver, BoxInput, BoxRound, BoxRun, BoxSession } from "../types.js";

const SCRIPT = (n: number) => "```python\nprint('round " + n + "')\n```";

/** `usd`: a fixed cost per call, or "worst" to charge each call its whole output allowance (DeepSeek V4 Pro's price). */
function fakeModel(replies: string[], usd: number | "worst" = 0.02) {
  const calls: CallOpts[] = [];
  const chat = async (o: CallOpts): Promise<CallResult> => {
    calls.push({ ...o, messages: [...o.messages] });
    const text = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    return {
      message: { role: "assistant", content: text },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 5,
      inTok: 1000,
      cachedTok: 0,
      outTok: 500,
      thinkTok: 0,
      usd: usd === "worst" ? ((o.maxTokens ?? 0) * 3.96) / 1e6 + 0.004 : usd,
    };
  };
  return { chat, calls };
}

function run(problems: string[], over: Partial<BoxRun> = {}): BoxRun {
  return {
    exit: 0,
    timedOut: false,
    seconds: 1,
    stdout: "Built Orders (40 rows), Ties (2 rows).",
    stderr: "",
    files: [{ name: "orders.xlsx", bytes: Buffer.from("PK fake") }],
    checks: {
      type: "xlsx",
      file: "orders.xlsx",
      problems: problems.map((message) => ({ check: "ties", message })),
      details: {
        trace: { untraced: problems.length ? [{ where: "Orders!D7", value: 1234 }] : [] },
      },
    },
    ...over,
  };
}

function fakeBox(runs: BoxRun[]) {
  const seen = { opened: 0, closed: 0, rounds: [] as BoxRound[], inputs: [] as BoxInput[] };
  const box: BoxDriver = {
    kind: "fake",
    async open(inputs) {
      seen.opened++;
      seen.inputs = inputs;
      const session: BoxSession = {
        describeInputs: async () => ({}),
        async run(round) {
          seen.rounds.push(round);
          return runs[Math.min(seen.rounds.length - 1, runs.length - 1)]!;
        },
        async close() {
          seen.closed++;
        },
      };
      return session;
    },
  };
  return { box, seen };
}

const INPUT = {
  format: "xlsx" as const,
  request: "Clean this up so I can use it.",
  answer: "Revenue was 3,454 [1].",
  uploads: [{ name: "messy orders.xlsx", bytes: Buffer.from("PK") }],
  sources: [
    { n: 1, title: "Annual report", url: "https://example.com/ar.pdf", text: "Revenue 3,454" },
  ],
};

describe("makeFile", () => {
  it("stops at the first clean round and hands over that file", async () => {
    const model = fakeModel([SCRIPT(1), SCRIPT(2)]);
    const { box, seen } = fakeBox([run(["Tie broken"]), run([])]);
    const spends: number[] = [];
    const out = await makeFile(INPUT, { chat: model.chat, box, onSpend: (u) => spends.push(u) });
    expect(out.outcome).toBe("clean");
    expect(out.rounds).toHaveLength(2);
    expect(out.file?.name).toBe("orders.xlsx");
    expect(out.file?.mime).toContain("spreadsheetml");
    expect(out.untraced).toEqual([]);
    expect(spends).toEqual([0.02, 0.02]);
    expect(out.spentUsd).toBeCloseTo(0.04);
    // One box for the whole job, closed at the end.
    expect(seen.opened).toBe(1);
    expect(seen.closed).toBe(1);
    // The second call carries the checks' problems back.
    const last = model.calls[1]!.messages.at(-1)!;
    expect(last.role).toBe("user");
    expect(String(last.content)).toContain("Tie broken");
    expect(model.calls[0]!.model).toBe("deepseek-v4-pro");
  });

  it("stops when the same problems come back twice, handing over the file with them named", async () => {
    const model = fakeModel([SCRIPT(1)]);
    const { box } = fakeBox([run(["Tie broken, Ties row 3"])]);
    const out = await makeFile(INPUT, { chat: model.chat, box });
    expect(out.outcome).toBe("repeated");
    expect(out.rounds).toHaveLength(2);
    expect(out.problemsLeft).toEqual(["Tie broken, Ties row 3"]);
    expect(out.untraced).toEqual([{ where: "Orders!D7", value: 1234 }]);
    expect(out.file).not.toBeNull();
  });

  it("runs at most five rounds", async () => {
    const model = fakeModel([SCRIPT(1)]);
    const { box } = fakeBox([1, 2, 3, 4, 5, 6].map((n) => run([`problem ${n}`])));
    const out = await makeFile(INPUT, { chat: model.chat, box });
    expect(out.outcome).toBe("problems-left");
    expect(out.rounds).toHaveLength(5);
    expect(model.calls).toHaveLength(5);
  });

  it("never crosses the cost cap: it checks each call's worst case first", async () => {
    const model = fakeModel([SCRIPT(1)], "worst");
    const { box } = fakeBox([1, 2, 3, 4, 5].map((n) => run([`problem ${n}`])));
    const out = await makeFile(INPUT, { chat: model.chat, box }, { capUsd: 0.2 });
    expect(out.outcome).toBe("capped");
    expect(out.spentUsd).toBeLessThanOrEqual(0.2);
    expect(out.rounds.length).toBe(2);
    // Each call's allowance fits what is left of the cap.
    for (const c of model.calls) expect(c.maxTokens).toBeGreaterThanOrEqual(6000);
    expect(out.stopNote).toContain("cost limit");
  });

  it("fails with no file when no round made one, and still closes the box", async () => {
    const model = fakeModel(["I can't write that."]);
    const { box, seen } = fakeBox([run([])]);
    const out = await makeFile(INPUT, { chat: model.chat, box }, { maxRounds: 2 });
    expect(out.outcome).toBe("failed");
    expect(out.file).toBeNull();
    expect(seen.rounds).toHaveLength(0);
    expect(seen.closed).toBe(1);
  });

  it("does not hand over a file from a script that crashed", async () => {
    const model = fakeModel([SCRIPT(1)]);
    const crashed = run([], { exit: 1, stderr: "Traceback\nKeyError: 'Net'" });
    const { box } = fakeBox([crashed]);
    const out = await makeFile(INPUT, { chat: model.chat, box }, { maxRounds: 2 });
    expect(out.file).toBeNull();
    expect(out.rounds[0]!.problems[0]).toContain("KeyError");
  });

  it("refuses a format the maker has no skill for (pptx is the slide maker's hook)", async () => {
    const { box } = fakeBox([run([])]);
    await expect(
      makeFile({ ...INPUT, format: "pptx" }, { chat: fakeModel([]).chat, box })
    ).rejects.toThrow(/pptx/);
  });

  it("stops when the analyst stops the job", async () => {
    const controller = new AbortController();
    const model = fakeModel([SCRIPT(1)]);
    const { box, seen } = fakeBox([run(["x"])]);
    controller.abort(new Error("stopped"));
    await expect(
      makeFile(INPUT, { chat: model.chat, box, signal: controller.signal })
    ).rejects.toThrow("stopped");
    expect(seen.closed).toBe(1);
  });
});

describe("the box timing out every round", () => {
  it("ends failed with a plain stop note: no file, never a false done", async () => {
    const model = fakeModel([SCRIPT(1), SCRIPT(2)]);
    const slow = run([], {
      exit: 124,
      timedOut: true,
      stderr: "",
      files: [],
      checks: { type: "xlsx", file: null, problems: [], details: {} },
    });
    const { box } = fakeBox([slow]);
    const out = await makeFile(INPUT, { chat: model.chat, box });
    expect(out.outcome).toBe("failed");
    expect(out.file).toBeNull();
    expect(out.rounds[0]!.problems[0]).toMatch(/^exit 124/);
  });

  it("an empty upload still goes in, under its own name", () => {
    const p = prepareInputs({ ...INPUT, uploads: [{ name: "empty.csv", bytes: Buffer.alloc(0) }] });
    expect(p.files.find((f) => f.name === "empty.csv")?.bytes.length).toBe(0);
    expect(userPrompt(INPUT, p, {})).toContain("/work/in/empty.csv");
  });
});

describe("the material", () => {
  it("puts the answer, the uploads by their own names and each cited source in full into the box", () => {
    const p = prepareInputs({
      ...INPUT,
      sources: [{ n: 2, title: "Filing", url: "https://x.test/f", text: "A".repeat(150_000) }],
    });
    expect(p.files.map((f) => f.name)).toEqual(["answer.md", "messy orders.xlsx", "source-2.txt"]);
    expect(p.files[2]!.bytes.length).toBeGreaterThan(150_000);
    const prompt = userPrompt(INPUT, p, {});
    expect(prompt).toContain("Clean this up");
    expect(prompt).toContain("/work/in/source-2.txt");
    // The prompt shows a long source in part and says where the whole of it is.
    expect(prompt).toContain("the full file is at /work/in/source-2.txt");
    expect(prompt.length).toBeLessThan(120_000);
  });

  it("never cuts an emoji in half where it shows a long source in part (live, 3 Nov)", () => {
    // One of the two offsets puts the cut between an emoji's halves, whatever the source's header length.
    for (const pad of ["", "x"]) {
      const p = prepareInputs({
        ...INPUT,
        sources: [
          { n: 2, title: "Visits", url: "https://x.test/v", text: pad + "📋".repeat(5_000) },
        ],
      });
      const prompt = userPrompt(INPUT, p, {});
      expect(prompt).toContain("the full file is at /work/in/source-2.txt");
      expect(prompt).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    }
  });
});

describe("helpers", () => {
  it("extracts the longest code block and its language", () => {
    expect(extractCode("x\n```python\nprint(1)\n```")).toEqual({
      lang: "python",
      code: "print(1)\n",
    });
    expect(extractCode("```js\nconst a = require('exceljs');\n```")?.lang).toBe("node");
    expect(extractCode("no code")).toBeNull();
  });

  it("feeds back a crash, missing file and check problems in plain words", () => {
    expect(feedbackFor({ noCode: true }, "xlsx")?.text).toContain("no fenced code block");
    const fb = feedbackFor({ run: run(["Sheet!B2 holds a number stored as text"]) }, "xlsx");
    expect(fb?.problems).toEqual(["Sheet!B2 holds a number stored as text"]);
    expect(feedbackFor({ run: run([]) }, "xlsx")).toBeNull();
    const slow = run([], {
      exit: 124,
      timedOut: true,
      files: [],
      checks: { type: "xlsx", file: null, problems: [], details: {} },
    });
    expect(feedbackFor({ run: slow }, "xlsx")?.text).toContain("(stopped at the 90 s limit)");
    const none = run([], {
      files: [],
      checks: { type: "xlsx", file: null, problems: [], details: {} },
    });
    expect(feedbackFor({ run: none }, "xlsx")?.text).toContain("wrote no .xlsx file");
  });
});
