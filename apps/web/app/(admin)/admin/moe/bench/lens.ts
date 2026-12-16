/**
 * The robustness lenses: one question at a time over the whole map, each node answered yes, partly, no or not asked.
 * Traced? and Prompt captured? are answered from the registry and the run on screen; Has eval? and Code-verified?
 * need what the contract does not carry yet (a node → eval cases map, a per-node verifiedBy), so they are listed and
 * off. Owner node exists? looks for rows no node claims.
 *
 * The findings are a static list (the 13 Oct stress test's misses and the small wins that fix them); each miss pins a
 * node, and the numbers match the pins.
 */

import type { MoeNode, TraceStep } from "@simplesurface/shared";

import type { LensAnswer } from "./map-node";
import { promptOf, replyOf } from "./trace-shapes";

export const LENSES = [
  { id: "traced", name: "Traced?", q: "Does a turn write rows for this node?", needs: null },
  {
    id: "prompt",
    name: "Prompt captured?",
    q: "Do its model rows keep what was sent and what came back?",
    needs: null,
  },
  {
    id: "evals",
    name: "Has eval?",
    q: "Does an eval case check what this node does?",
    needs: "5 · node → eval cases",
  },
  {
    id: "verified",
    name: "Code-verified?",
    q: "Does code check what the model says or decides here?",
    needs: "6 · verifiedBy per node",
  },
  {
    id: "owner",
    name: "Owner node exists?",
    q: "Does every recorded row have a node that claims it?",
    needs: null,
  },
] as const;
export type LensId = (typeof LENSES)[number]["id"];

export function isLensId(v: unknown): v is LensId {
  return LENSES.some((l) => l.id === v && l.needs === null);
}

/** A row kept what was sent (or would have, were its body served whole). */
function captured(row: TraceStep): boolean {
  const sent = promptOf(row) !== null || (row.bodies?.prompt ?? 0) > 0;
  const back = replyOf(row) !== null || (row.bodies?.reply ?? 0) > 0;
  return sent && back;
}

/**
 * The lens's answer per node. `rowsOf` is the run on screen's rows for a node (empty when no run is loaded);
 * `reached` the nodes this run reached through its other records.
 */
export function lensAnswers(
  lens: LensId,
  nodes: readonly MoeNode[],
  rowsOf: (id: string) => readonly TraceStep[],
  reached: ReadonlySet<string>
): Record<string, LensAnswer> {
  const out: Record<string, LensAnswer> = {};
  for (const n of nodes) {
    let a: LensAnswer = "na";
    if (lens === "traced") {
      if (n.lane === "skill" || n.lane === "render") a = "na";
      else a = n.records || reached.has(n.id) ? "yes" : "no";
    } else if (lens === "prompt") {
      const calls = rowsOf(n.id).filter((r) => r.kind === "model");
      if (n.type === "model" && calls.length > 0) {
        const kept = calls.filter(captured).length;
        a = kept === calls.length ? "yes" : kept > 0 ? "partly" : "no";
      }
    } else if (lens === "owner") {
      a = rowsOf(n.id).length > 0 ? "yes" : "na";
    }
    out[n.id] = a;
  }
  return out;
}

export function tallyLine(answers: Record<string, LensAnswer>): string {
  const t = { yes: 0, partly: 0, no: 0, na: 0 };
  for (const a of Object.values(answers)) t[a] += 1;
  return `${t.yes} yes · ${t.partly} partly · ${t.no} no · ${t.na} not asked`;
}

/** The obvious misses: [pinned node, what goes wrong, refs]. Numbered 1… in this order on the map. */
export const MISSES: readonly [string, string, string][] = [
  [
    "job.runner",
    "Slide jobs leave no trace at all: slide maker, document agents, file jobs.",
    "Tracing",
  ],
  [
    "chat.next_questions",
    "Next questions and reply chips record nothing (their nodes are new in Move 2a).",
    "Tracing · D8",
  ],
  ["filing.planner", "The filing planner and writers record no model rows.", "Tracing · D4"],
  [
    "turn.research",
    "Traced model rows keep model, tokens and cost, never the prompt or the output.",
    "Tracing",
  ],
  [
    "tool.put_in_report",
    "Filing runs even when the reply ends with a question to the analyst.",
    "D4",
  ],
  [
    "job.offer",
    "A “yes” links to the approved plan by one pattern that misses “5-slide” and “five slides”.",
    "D4",
  ],
  [
    "tool.make_file",
    "A one-slide edit silently becomes a full rebuild when the file or the change is missing.",
    "D1",
  ],
  [
    "job.pptx",
    "The deck writer gets chat answers only as storyline, so slides can contradict chat corrections.",
    "D2",
  ],
  [
    "skill.tooldesc",
    "Internal words like “offer” reach the answer; the filter covers only one-line voice moments.",
    "D7",
  ],
  [
    "job.pptx.checks",
    "The visual review model is hard-coded, and next questions ignore the tier.",
    "Hard-coded",
  ],
];

/** The quick wins: [what, which misses it fixes]. Lettered A… in this order. */
export const WINS: readonly [string, string][] = [
  ["Capture the prompt and the output on every model row.", "fixes 4"],
  ["Trace file jobs and next-question suggestions.", "fixes 1, 2"],
  ["Add an asks-the-analyst guard before filing.", "fixes 5 · D4"],
  ["Store the approved plan; stop matching “yes” with a pattern.", "fixes 6 · D4"],
  ["Pass chat findings to the deck writer as facts.", "fixes 8 · D2"],
  ["Currency fix for ranges: “₹50,000–₹1,25,000”, not “INR 50,000–₹1,25,000”.", "D6"],
  ["Drop the default “SLIDES” kicker.", "D6"],
  ["Run the internal-words filter on answers too.", "fixes 10 · D7"],
  ["Give suggestions the full turn facts and a length cap.", "fixes 2 · D8"],
  ["Add a words-versus-tool-calls check.", "fixes 9 · D1"],
];

/** Each pinned node's finding number. */
export const PIN_OF: ReadonlyMap<string, number> = new Map(MISSES.map(([id], i) => [id, i + 1]));
