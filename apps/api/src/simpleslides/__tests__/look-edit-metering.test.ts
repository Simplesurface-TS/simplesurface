/**
 * A deck's finishing step, metered (26 Nov): the editor (edit.ts) and the look (look.ts) on Claude Sonnet 5.5, through
 * the real model client (moe-next/llm.ts) to a stubbed OpenRouter that answers as it does on our Anthropic key (BYOK:
 * `cost` is OpenRouter's fee, 0 in the free allowance; the bill is `cost_details.upstream_inference_cost`). Each step's
 * provider cost reaches the tally, the job's spend (deps.onSpend, what settle() charges) and its trace, and counts toward
 * the job's cap: a cap the edit's cost has passed leaves no room for the look. No paid call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filesChatJSON, type Msg } from "../../moe-next/llm.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { Tally } from "../../slide-maker/make.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, type Envelope } from "../assemble.js";
import { editDeck, editPrompt, wordsOf, type EditPage } from "../edit.js";
import { lookAndFix, lookSystem, type LookPage } from "../look.js";

const FACTS: Facts = readFacts({
  title: "T",
  sources: [
    {
      id: "A1",
      title: "Census",
      text: "Manufacturers cut nearly 3,000 jobs in 2024. Installed capacity reached 890 GW in 2024.",
      publisher: "Agency",
    },
  ],
});
const JOBS = [...FACTS.figures.values()].find((x) => x.written === "3,000")!.key;
const ENV: Envelope = {
  label: "Jobs",
  title: "Job cuts <em>follow the downturn</em> in Europe",
  html: `<div class="ss-card"><p class="ss-kicker">Jobs</p><p><b>Manufacturers cut nearly {${JOBS}} jobs in 2024.</b></p></div><div style="height:320px"></div>`,
  charts: [],
  facts: [],
} as unknown as Envelope;
const assemble = (env: Envelope) =>
  assemblePage(env, {
    facts: FACTS,
    palette: paletteOf("classic"),
    rowTitle: "T",
    sources: ["A1"],
  });

/** What OpenRouter bills each call on our Anthropic key (a test may raise it). */
const UPSTREAM = 0.0412;
const FEE = 0;
let bill = UPSTREAM;

const sent: { model: string; system: string }[] = [];
function stubOpenRouter() {
  vi.stubEnv("OPENROUTER_API_KEY", "or");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { model: string; messages: Msg[] };
      const system = String(body.messages[0]!.content);
      sent.push({ model: body.model, system });
      const data = system.includes(editPrompt())
        ? { slides: [2, 3].map((n) => ({ n, texts: wordsOf(ENV) })) }
        : {
            slides: [2, 3].map((n) => ({ n, verdict: "ok", issues: [] })),
            deck: [],
            brief: [],
          };
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(data) } }],
          usage: {
            prompt_tokens: 9_000,
            completion_tokens: 700,
            cost: FEE,
            is_byok: true,
            cost_details: { upstream_inference_cost: bill },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    })
  );
}

/** The job's side as lib/file-jobs.ts runs a soft-capped deck: spend summed per onSpend, over the cap stops calls. */
function job(limitUsd: number) {
  const j = { spent: 0, over: false };
  const tally = new Tally({
    model: { chatJSON: filesChatJSON },
    signal: new AbortController().signal,
    onSpend: (usd: number) => {
      j.spent += usd;
      if (j.spent > limitUsd) j.over = true;
    },
    overBudget: () => j.over,
  } as never);
  const budget = () => ({ spentUsd: j.spent, limitUsd });
  return { j, tally, budget };
}

const pages = (): { edit: EditPage[]; look: LookPage[] } => {
  const built = assemble(ENV);
  return {
    edit: [0, 1].map((i) => ({ i, page: i + 2, env: ENV, built })),
    look: [0, 1].map((i) => ({ i, page: i + 2, env: ENV, built, issues: null })),
  };
};

async function finish(limitUsd: number) {
  const { j, tally, budget } = job(limitUsd);
  const p = pages();
  const signal = new AbortController().signal;
  const edited = await editDeck({
    tally,
    signal,
    tier: "casual",
    model: "claude-sonnet-5.5",
    pages: p.edit,
    assemble: (_p, env) => assemble(env),
    budget,
    deadline: Date.now() + 600_000,
  });
  const looked = await lookAndFix({
    tally,
    signal,
    model: "claude-sonnet-5.5",
    facts: FACTS,
    brief: "THE BRIEF",
    plan: p.look.map((x) => ({ job: `job ${x.page}`, claim: "c", exhibit: "e" })),
    total: 3,
    pages: p.look,
    render: async (html) => html.map((_, k) => Buffer.from(`png${k}`)),
    frame: (x) => `<p>${x.env.title}</p>`,
    fix: async () => null,
    fixWorstUsd: () => 0.25,
    fixSees: true,
    rounds: 1,
    budget,
    deadline: Infinity,
  });
  return { j, tally, edited, looked };
}

beforeEach(() => {
  sent.length = 0;
  bill = UPSTREAM;
  stubOpenRouter();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a deck's edit and look on Claude Sonnet 5.5 are metered", () => {
  it("each call's provider cost reaches the job's spend and its trace (never $0)", async () => {
    const { j, tally, edited, looked } = await finish(10);
    expect(sent.map((s) => s.model)).toEqual([
      "anthropic/claude-sonnet-5.5",
      "anthropic/claude-sonnet-5.5",
    ]);
    expect(sent[1]!.system).toContain(lookSystem());
    expect(edited.record.ran).toBe(true);
    expect(looked.ran).toBe(true);
    const step = (s: string) => tally.timings.find((t) => t.step === s)!;
    expect(step("edit").usd).toBeCloseTo(UPSTREAM + FEE, 9);
    expect(step("look").usd).toBeCloseTo(UPSTREAM + FEE, 9);
    expect(step("look").model).toBe("claude-sonnet-5.5");
    // What settle() is handed (the job's spend) is the two calls' bills.
    expect(j.spent).toBeCloseTo(2 * (UPSTREAM + FEE), 9);
    expect(tally.usd).toBeCloseTo(j.spent, 12);
  });

  it("counts toward the job's cap: once the edit has passed it, the look makes no call", async () => {
    // A cap both steps' worst cases fit under (so each may start), which the edit's bill alone then passes. Metered at
    // $0, the edit left the whole cap to the look, and the look ran.
    bill = 0.6;
    const { j, edited, looked } = await finish(0.5);
    expect(edited.record.ran).toBe(true);
    expect(sent).toHaveLength(1);
    expect(j.spent).toBeCloseTo(0.6, 9);
    expect(looked.ran).toBe(false);
    expect(looked.skipped).toBe("cost");
  });
});
