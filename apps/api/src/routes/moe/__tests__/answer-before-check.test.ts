/**
 * The answer shows as soon as it is written, before the citation check returns (26 Nov: the answer's text went out only
 * after the whole turn, the check included: ~10 s on average, up to 60 s). The turn hands the written answer to
 * onAnswer (run.ts) and the chat shell sends its sources, text and chips then; the check's labels follow in their own
 * frame once it returns. Stub DB, scripted turn (test-utils/fake-turn.ts), whose check takes `checkMs`.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";
import { HostError } from "../../../moe-next/llm.js";

const ANSWER =
  "BEVs reached 18% of new-car sales in 2024 [S1.1].\n\n| Year | Share |\n|---|---|\n| 2024 | 18% [S1.1] |";

type Frame = Record<string, unknown> & { type: string };
const isText = (e: Frame) => e.type === "text";
const isCite = (e: Frame) => e.type === "tool_call:completed" && e.name === "cite";
const isSources = (e: Frame) => e.type === "tool_call:completed" && e.name === "web_search";
const isLabels = (e: Frame) => e.type === "citations:labeled";
/** The strip's step for the check, by its words ("Checking…", "Checked…"). */
const checkStep = (verb: string) => (e: Frame) =>
  e.type === "activity" && JSON.stringify(e).includes(`${verb} 2 claims against their sources`);

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function run(opts: Parameters<typeof fakeTurn>[0]) {
  const turn = fakeTurn(opts);
  harness = await createHarness({ orchestrator: { runTurn: turn } });
  const events = (await collectSse(
    harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
      prompt: "What was EV market share in 2024?",
      sessionId: newSessionId(),
    })
  )) as Frame[];
  return { turn, events };
}

describe("the answer before the check", () => {
  it("sends sources, text and chips before the check returns, then the labels, then completes", async () => {
    const moments: string[] = [];
    const { events } = await run({ answer: ANSWER, checkMs: 300, moments });
    // The turn showed its answer before its check returned.
    expect(moments).toEqual(["shown", "checked"]);

    const first = (p: (e: Frame) => boolean) => events.findIndex(p);
    const last = (p: (e: Frame) => boolean) => events.map(p).lastIndexOf(true);
    const sources = first(isSources);
    const text = first(isText);
    const checking = first(checkStep("Checking"));
    const checked = first(checkStep("Checked"));
    const labels = first(isLabels);
    for (const i of [sources, text, checking, checked, labels]) expect(i).toBeGreaterThan(-1);

    // Checking… → sources → the whole answer (text and chips) → Checked… → labels → run:completed.
    expect(checking).toBeLessThan(sources);
    expect(sources).toBeLessThan(text);
    expect(last(isText)).toBeLessThan(checked);
    expect(last(isCite)).toBeLessThan(checked);
    expect(checked).toBeLessThan(labels);
    expect(labels).toBeLessThan(first((e) => e.type === "run:completed"));

    // The chips arrive inline, each after the text it cites, as before: text, chip, text (the table), chip.
    const answerFrames = events.filter((e) => isText(e) || isCite(e)).map((e) => e.type);
    expect(answerFrames[0]).toBe("text");
    expect(answerFrames.filter((t) => t !== "text")).toHaveLength(2);

    // The labels name the chips that were sent, by their ids, with the check's verdict.
    const citeIds = events.filter(isCite).map((e) => e.tool_use_id);
    const labelled = (events[labels]!.labels as { toolUseId: string; label: string }[]).map((l) => [
      l.toolUseId,
      l.label,
    ]);
    expect(labelled).toEqual(citeIds.map((id) => [id, "grounded"]));
  });

  it("sends the same frames as a turn whose answer waited on its check", async () => {
    // A turn that never calls onAnswer (no check ran on its answer) is shown after it returns, as before 26 Nov.
    const strip = (events: Frame[]) =>
      events
        .filter((e) => isText(e) || isCite(e) || isLabels(e) || isSources(e))
        .map((e) => {
          const { runId: _r, ...rest } = e;
          void _r;
          // Ids that carry the turn's own uuid (round id) are compared by shape.
          return JSON.stringify(rest).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>");
        });
    const early = await run({ answer: ANSWER, checkMs: 50 });
    await harness?.close();
    const late = fakeTurn({ answer: ANSWER, checkMs: 50 });
    // Stands in for a turn that hands no answer early: rewrite is forced off for this call only.
    const wrapped = Object.assign(
      (input: Parameters<typeof late>[0]) => late({ ...input, onAnswer: undefined }),
      { calls: late.calls, canvasResults: late.canvasResults }
    );
    harness = await createHarness({ orchestrator: { runTurn: wrapped } });
    const after = (await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        prompt: "What was EV market share in 2024?",
        sessionId: newSessionId(),
      })
    )) as Frame[];
    expect(strip(early.events)).toEqual(strip(after));
  });

  it("does not run the fallback turn once the answer is on screen", async () => {
    // A $$ turn that showed its answer, then its OpenAI host failed (the error that moves a turn to the $ models,
    // moe-next/fallback.ts): the analyst already reads the answer, so no second run may write another under it.
    const turn = fakeTurn({ answer: ANSWER });
    let runs = 0;
    const failing = Object.assign(
      async (input: Parameters<typeof turn>[0]) => {
        runs++;
        await turn(input);
        throw new HostError("openai: 503", true);
      },
      { calls: turn.calls, canvasResults: turn.canvasResults }
    );
    harness = await createHarness({ orchestrator: { runTurn: failing } });
    const events = (await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        prompt: "What was EV market share in 2024?",
        sessionId: newSessionId(),
        tier: "serious",
      })
    )) as Frame[];
    expect(runs).toBe(1);
    expect(events.filter(isText).length).toBeGreaterThan(0);
    expect(events.at(-1)?.type).toBe("run:errored");
  });
});
