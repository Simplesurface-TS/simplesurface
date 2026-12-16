/**
 * The chat voice in the chat shell (stub DB, scripted turn and voice): the "so far" line comes on its timer once a run
 * has two rounds and is still going, and never before; the answer's re-flow, the check and its one correction round all
 * run before any of the answer is sent (12 Nov: an answer the analyst has seen never changes), and only the answer
 * that comes of them is shown, saved and priced, once.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import { PLAIN_ACK, type ChatVoice } from "../../../moe-next/voice.js";
import type { runAgentTurn } from "../../../moe-next/run.js";

const quiet = { round: async () => ({ line: null, call: null }) } satisfies Partial<ChatVoice>;

async function run(harness: Harness, prompt: string) {
  return collectSse(
    harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
      sessionId: newSessionId(),
      prompt,
    })
  );
}

describe("Moe run — the chat voice's so-far line", () => {
  const harnesses: Harness[] = [];
  afterAll(async () => {
    for (const h of harnesses) await h.close();
  });

  it("comes as a note step while a run of two rounds is going, given the run's log", async () => {
    const asked: Parameters<ChatVoice["sofar"]>[0][] = [];
    const harness = await createHarness({
      orchestrator: {
        runTurn: fakeTurn({ rounds: 2, delayMs: 150 }),
        sofarEveryMs: 30,
        voice: {
          ...quiet,
          sofar: async (input) => {
            asked.push(input);
            return {
              line: "Found one source on EV share. Now checking it.",
              voiced: true,
              call: null,
            };
          },
        },
      },
    });
    harnesses.push(harness);
    const events = await run(harness, "What was EV market share in 2024?");
    const types = events.map((e) => e.type);
    const sofar = events.find(
      (e) => e.type === "activity" && String(e.stepId).startsWith("so")
    ) as unknown as { kind: string; label: string; stepId: string } | undefined;
    expect(sofar).toMatchObject({
      kind: "note",
      stepId: "so1",
      label: "Found one source on EV share. Now checking it.",
      // Narration, not a fact: the web shows steps by this flag.
      fact: false,
    });
    // Asked more than once, the same words go out once.
    expect(asked.length).toBeGreaterThan(1);
    expect(
      events.filter((e) => e.type === "activity" && String(e.stepId).startsWith("so"))
    ).toHaveLength(1);
    const steps = events.filter((e) => e.type === "activity") as unknown as {
      label: string;
      kind: string;
      fact?: boolean;
    }[];
    expect(steps.find((s) => s.label === "Working on it")).toBeUndefined();
    expect(steps.find((s) => s.kind === "search")).not.toHaveProperty("fact");
    expect(types.indexOf("activity")).toBeLessThan(types.indexOf("text"));
    // Code's record of the run, one fact per step: never the round's intentions.
    expect(asked[0]!.facts).toContain('search: query "EV market share"; results 1');
    expect(asked[0]!.facts.some((f) => f.startsWith("Searching"))).toBe(false);
    // Not a fact: the done line's steps leave it out.
    const summary = events.find((e) => e.type === "run:summary") as unknown as {
      steps: { text: string }[];
    };
    expect(summary.steps.map((s) => s.text)).not.toContain(
      "Found one source on EV share. Now checking it."
    );
  });

  it("never before the second round", async () => {
    let calls = 0;
    const harness = await createHarness({
      orchestrator: {
        runTurn: fakeTurn({ rounds: 1, delayMs: 150 }),
        sofarEveryMs: 30,
        voice: {
          ...quiet,
          sofar: async () => {
            calls++;
            return { line: "Found something.", voiced: true, call: null };
          },
        },
      },
    });
    harnesses.push(harness);
    const events = await run(harness, "What was EV market share in 2024?");
    expect(calls).toBe(0);
    expect(events.some((e) => String(e.stepId ?? "").startsWith("so"))).toBe(false);
  });
});

describe("Moe run — the start line dropped", () => {
  let harness: Harness;
  afterAll(async () => {
    await harness?.close();
  });

  it("code's plain ack is sent in its place and the drop is logged with why; the fallback note is neutral", async () => {
    harness = await createHarness({
      orchestrator: {
        runTurn: fakeTurn(),
        voice: {
          ...quiet,
          start: async () => ({
            ack: PLAIN_ACK,
            voiced: false,
            call: null,
            dropped: { moment: "start", reason: "markdown", raw: "Researching **pods**…" },
          }),
        },
      },
    });
    const info = vi.spyOn(harness.fastify.log, "info");
    const events = await run(harness, "Make me 12 slides on coffee pods");
    expect(events.find((e) => e.type === "run:ack")).toMatchObject({ text: "Looking at this…" });
    const labels = events.filter((e) => e.type === "activity").map((e) => e.label);
    expect(labels).not.toContain("Working on it");
    expect(labels).not.toContain("Starting research");
    expect(
      info.mock.calls
        .filter((c) => c[1] === "moe: voice dropped")
        .map((c) => c[0] as { moment: string })
        .filter((d) => d.moment === "start")
    ).toEqual([
      expect.objectContaining({
        moment: "start",
        reason: "markdown",
        rawChars: "Researching **pods**…".length,
      }),
    ]);
    // The line itself never reaches the log.
    expect(
      JSON.stringify(info.mock.calls.filter((c) => c[1] === "moe: voice dropped"))
    ).not.toContain("Researching **pods**");
  });
});

describe("Moe run — a progress line that cannot be written is never a missing line", () => {
  let harness: Harness;
  afterAll(async () => {
    await harness?.close();
  });

  it("the ack call failing shows code's plain ack", async () => {
    harness = await createHarness({
      orchestrator: {
        runTurn: fakeTurn(),
        voice: {
          ...quiet,
          start: async () => {
            throw new Error("host down");
          },
        },
      },
    });
    const events = await run(harness, "How big is the EV market?");
    expect(events.find((e) => e.type === "run:ack")).toMatchObject({ text: PLAIN_ACK.text });
  });

  it("the so-far call failing shows code's own count", async () => {
    const h = await createHarness({
      orchestrator: {
        runTurn: fakeTurn({ rounds: 2, delayMs: 150 }),
        sofarEveryMs: 30,
        voice: {
          ...quiet,
          sofar: async () => {
            throw new Error("host down");
          },
        },
      },
    });
    try {
      const events = await run(h, "What was EV market share in 2024?");
      const sofar = events.find(
        (e) => e.type === "activity" && String(e.stepId).startsWith("so")
      ) as unknown as { label: string; fact: boolean } | undefined;
      expect(sofar?.label).toMatch(/^Searched (once|twice|\d+ times).*so far\.$/);
      expect(sofar?.fact).toBe(false);
    } finally {
      await h.close();
    }
  });
});

describe("Moe run — the chat voice's re-flow of the answer", () => {
  const broken =
    "EV share by market:\nMarket | Share\nNorway | 18% [S1.1]\nBEVs led in 2024.Hybrids followed [S1.1].";
  const fixed =
    "EV share by market:\n\n| Market | Share |\n|---|---|\n| Norway | 18% [S1.1] |\n\nBEVs led in 2024. Hybrids followed [S1.1].";
  let reflow: string | null = fixed;
  const reflowed: string[] = [];
  let harness: Harness;

  afterAll(async () => {
    await harness?.close();
  });

  /** The answer as the analyst is shown it: its text frames, sent once. */
  const shownText = (events: Awaited<ReturnType<typeof run>>) =>
    events
      .filter((e) => e.type === "text")
      .map((e) => (e as unknown as { content: string }).content)
      .join("");

  it("is applied before the answer shows: only the re-flowed text is sent, and nothing replaces it after", async () => {
    harness = await createHarness({
      orchestrator: {
        runTurn: fakeTurn({ answer: broken }),
        voice: {
          ...quiet,
          answer: async (input) => {
            reflowed.push(input.markdown);
            return { text: reflow, call: null };
          },
        },
      },
    });
    const events = await run(harness, "EV share by market?");
    expect(reflowed).toEqual([broken]);
    const types = events.map((e) => e.type);
    expect(types).not.toContain("answer:reflowed");
    expect(types.lastIndexOf("text")).toBeLessThan(types.indexOf("run:completed"));
    const text = shownText(events);
    expect(text).toContain("| Market | Share |");
    expect(text).toContain("BEVs led in 2024. Hybrids followed");
    expect(text).not.toContain("BEVs led in 2024.Hybrids");
    expect(events.filter((e) => e.type === "tool_call:completed").length).toBeGreaterThan(0);
    // One done line, before run:completed, never re-priced after.
    expect(types.filter((t) => t === "run:summary")).toHaveLength(1);
    expect(types.indexOf("run:summary")).toBeLessThan(types.indexOf("run:completed"));
  });

  it("sends Moe's own answer when the layout stands", async () => {
    reflow = null;
    const events = await run(harness, "EV share by market?");
    expect(events.map((e) => e.type)).not.toContain("answer:reflowed");
    expect(shownText(events)).toContain("BEVs led in 2024.Hybrids followed");
    expect(events.at(-1)?.type).toBe("run:completed");
  });
});

describe("Moe run — the answer shows once: no after-answer check, no correction round (12 Nov)", () => {
  const QUESTION = "Find the top heat pump makers in Germany and make me slides on them.";
  const ANSWER = "Viessmann and Vaillant lead the German market [S1.1].";
  const harnesses: Harness[] = [];
  afterAll(async () => {
    for (const h of harnesses) await h.close();
  });

  async function setup() {
    const inputs: TurnInput[] = [];
    const first = fakeTurn({ answer: ANSWER });
    const runTurn = (async (input: TurnInput) => {
      inputs.push(input);
      return first(input);
    }) as typeof runAgentTurn;
    const harness = await createHarness({
      orchestrator: {
        runTurn,
        voice: { ...quiet, answer: async () => ({ text: null, call: null }) },
      },
    });
    harnesses.push(harness);
    const info = vi.spyOn(harness.fastify.log, "info");
    const events = await run(harness, QUESTION);
    const logged = (msg: string) => info.mock.calls.filter((c) => c[1] === msg);
    return { inputs, events, logged };
  }

  it("one model turn, its answer sent once before run:completed; nothing checks it after or sends Moe back", async () => {
    const { inputs, events, logged } = await setup();
    expect(inputs).toHaveLength(1);
    const types = events.map((e) => e.type);
    expect(types).not.toContain("answer:reflowed");
    expect(types.lastIndexOf("text")).toBeLessThan(types.indexOf("run:completed"));
    const text = events
      .filter((e) => e.type === "text")
      .map((e) => (e as unknown as { content: string }).content)
      .join("");
    expect(text).toContain("Viessmann and Vaillant lead the German market");
    const notes = events
      .filter((e) => e.type === "activity")
      .map((e) => (e as unknown as { label?: string }).label ?? "");
    expect(notes).not.toContain("Checking the answer against your question");
    expect(notes).not.toContain("Going back for what the answer missed");
    expect(logged("moe: correction")).toEqual([]);
    expect(logged("moe: check claim")).toEqual([]);
  });

  it("the claim check's strip line reads as done once it returns: one step, 'Checking' then 'Checked', kept so", async () => {
    const { events } = await setup();
    const checks = events.filter(
      (e) => e.type === "activity" && (e as unknown as { kind: string }).kind === "check"
    ) as unknown as { stepId: string; label: string }[];
    expect(checks.length).toBeGreaterThanOrEqual(2);
    expect(checks[0]!.label).toMatch(/^Checking \d+ claims? against their sources$/);
    expect(checks.at(-1)!.label).toMatch(/^Checked \d+ claims? against their sources$/);
    // The same step, so the strip replaces its text (web working/state.ts applyActivity) rather than adding a line.
    expect(new Set(checks.map((c) => c.stepId)).size).toBe(1);
    const summary = events.find((e) => e.type === "run:summary") as unknown as {
      summary?: { steps: { kind: string; text: string }[] };
      steps?: { kind: string; text: string }[];
    };
    const steps = summary.summary?.steps ?? summary.steps ?? [];
    expect(steps.filter((st) => st.kind === "check")).toEqual([
      { kind: "check", text: checks.at(-1)!.label },
    ]);
  });
});
