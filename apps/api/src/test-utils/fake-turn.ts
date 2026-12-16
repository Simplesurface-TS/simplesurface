/**
 * A scripted research turn for route tests: stands in for the lab harness (`moe-next/run.ts`) through the
 * orchestrator's `runTurn` seam, so shell behaviour (gates, streaming, persistence, metering) is tested without model
 * or search calls.
 */
import { asksTheAnalyst } from "@simplesurface/shared";
import type { runAgentTurn } from "../moe-next/run.js";
import {
  newEvidence,
  webSource,
  imageSource,
  fileSource,
  documentUrl,
  addPassage,
  calcSource,
} from "../moe-next/evidence.js";
import { extractClaims } from "../moe-next/cite.js";
import { splitChips } from "../moe-next/chips.js";
import { placeOnCanvas } from "../moe-next/canvas.js";
import { mirrorTurnStep, NOOP_TURN_RECORD } from "../moe-next/trace.js";

type RunTurn = typeof runAgentTurn;
export type TurnInput = Parameters<RunTurn>[0];

export interface FakeTurnOptions {
  /** The answer, citing the fake source as [S1.1]. Default: one cited sentence. */
  answer?: string;
  /** Wait this long before answering (honours the run's abort signal). */
  delayMs?: number;
  /** Throw this instead of answering. */
  error?: Error;
  /** Model cost of the turn, in dollars. */
  modelUsd?: number;
  /** Search cost of the turn, in dollars. */
  searchUsd?: number;
  /** The page each successive turn "reads" (default: one fixed URL for every turn). */
  urls?: string[];
  /** Workspace files the turn "read", each a source F1, F2… at its document address (like the real turn). */
  files?: { name: string; documentId: string; passages: string[] }[];
  /** place_on_canvas calls the model makes, as tool arguments; what each returned lands in `canvasResults`. */
  placements?: Record<string, unknown>[];
  /** Research rounds before the wait (default 1); each issues one search. */
  rounds?: number;
  /** Calculations the turn ran (C1, C2…), as calculate records them. */
  calcs?: Parameters<typeof calcSource>[1][];
  /** How long the citation check takes (ms), after the answer is handed to `onAnswer`. Default 0. */
  checkMs?: number;
  /** Records the order of the turn's own moments (onAnswer handed the answer, the check returned), for frame tests. */
  moments?: string[];
}

export function fakeTurn(
  opts: FakeTurnOptions = {}
): RunTurn & { calls: TurnInput[]; canvasResults: string[] } {
  const calls: TurnInput[] = [];
  const canvasResults: string[] = [];
  const run = async (input: TurnInput) => {
    calls.push(input);
    const modelUsd = opts.modelUsd ?? 0.004;
    const searchUsd = opts.searchUsd ?? 0.007;
    // Paid steps are recorded as they happen, like the real turn: a turn stopped mid-way has still spent them.
    const trace = input.trace ?? [];
    const paid = [
      {
        step: "research",
        model: "DeepSeek V4 Pro",
        modelKey: input.agent.model,
        host: "fireworks",
        ms: 10,
        usd: modelUsd,
        tokens: { in: 2000, cached: 0, out: 300 },
      },
      { step: "search", ms: 0, usd: searchUsd },
    ];
    trace.push(...paid);
    // As the real turn: each paid step also goes into the Moe bench's record when it is on.
    for (const step of paid) mirrorTurnStep(input.turnRecord ?? NOOP_TURN_RECORD, step);
    // One round (or `rounds`), like the real turn: its line as the calls are issued, then what came back.
    for (let n = 1; n <= (opts.rounds ?? 1); n++) {
      input.onRound?.({
        n,
        line: "Searching EV market share",
        calls: [{ name: "search", args: { query: "EV market share" } }],
        titles: [],
        sources: 0,
      });
      input.onActivity?.({
        at: new Date().toISOString(),
        kind: "search",
        text: "Searched EV market share · 1 result",
        detail: "EV market share",
        count: 1,
        sources: 1,
        trace: { ms: 5, input: { query: "EV market share" }, output: { count: 1, ids: ["S1"] } },
      });
    }
    if (opts.delayMs) {
      await new Promise<void>((resolve, reject) => {
        // A run stopped before the turn began (a restart right after run:started) stops it at once.
        if (input.signal?.aborted) {
          const e = new Error("The run was stopped.");
          e.name = "AbortError";
          return reject(e);
        }
        const timer = setTimeout(resolve, opts.delayMs);
        input.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            const e = new Error("The run was stopped.");
            e.name = "AbortError";
            reject(e);
          },
          { once: true }
        );
      });
    }
    if (opts.error) throw opts.error;
    const evidence = newEvidence();
    const src = webSource(evidence, {
      url: opts.urls?.[calls.length - 1] ?? "https://example.com/ev-2024",
      title: "EV Market Share 2024",
      published: "2025-01-15",
    });
    addPassage(evidence, src, "Battery-electric vehicles reached 18% of new-car sales in 2024.");
    for (const c of opts.calcs ?? []) calcSource(evidence, c);
    for (const args of opts.placements ?? [])
      canvasResults.push((await placeOnCanvas(args, evidence, input.canvas)).text);
    // Each attached image "read" as a one-passage source (I1, I2…), like the real image reader's write-up.
    input.images?.forEach((img, i) => {
      const image = imageSource(evidence, img.url, `Image ${i + 1}: Bar chart of EV share`);
      addPassage(evidence, image, "Bar chart. | Year | EV share | | 2024 | 18% |");
    });
    opts.files?.forEach((f, i) => {
      const file = fileSource(evidence, `context-${i + 1}`, f.name, documentUrl(f.documentId));
      for (const p of f.passages) addPassage(evidence, file, p, { keepLines: true });
    });
    // As run.ts: a chips block Moe wrote comes out of the answer first.
    const split = splitChips(opts.answer ?? "BEVs reached 18% of new-car sales in 2024 [S1.1].");
    const answer = split.answer;
    const claims = extractClaims(answer, evidence);
    // As run.ts: only claims that cite a source are checked, and a message that asks the analyst questions shows no
    // check step; the check's step, then its done line.
    const sourced = claims.filter((c) => c.cites.length).length;
    const checks = sourced && !asksTheAnalyst(answer);
    const checkLine = (verb: string) =>
      input.onActivity?.({
        at: new Date().toISOString(),
        kind: "check",
        text: `${verb} ${sourced} claim${sourced === 1 ? "" : "s"} against their sources`,
        count: sourced,
      });
    if (checks) checkLine("Checking");
    // As run.ts: every page read is settled first (a wait: lines already on their way, a round's phrasing, land
    // before the answer shows).
    await evidence.settled();
    // As run.ts: the answer goes to onAnswer before the check (when nothing rewrites it); the check runs meanwhile and
    // sets only the verdicts, on the same claims.
    const shown =
      input.rewrite === false
        ? input.onAnswer?.({ answer, claims, evidence }).then(() => opts.moments?.push("shown"))
        : undefined;
    shown?.catch(() => undefined);
    if (opts.checkMs) await new Promise((r) => setTimeout(r, opts.checkMs));
    for (const c of claims) c.verdict = c.cites.length ? "supported" : "unchecked";
    opts.moments?.push("checked");
    if (checks) checkLine("Checked");
    await shown;
    return {
      answer,
      claims,
      evidence,
      activity: [],
      trace,
      model: input.agent.model,
      usd: modelUsd + searchUsd,
      ms: 10,
      stats: { rounds: 1, searches: 1, reads: 0, forcedWrite: false },
      chips: split.chips,
      ...(split.dropped ? { chipsDropped: split.dropped } : {}),
    };
  };
  return Object.assign(run, { calls, canvasResults });
}
