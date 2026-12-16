/**
 * What Moe did in earlier turns (moe-next/history-did.ts, H2): every output the prompt:history.* keys reach. A chat
 * whose turns placed, drew, offered, filed, edited and ran a workflow; turns that stopped or failed before an answer;
 * and a history cut to fit, one turn and several, all through the real renderer and bound.
 */
import type { LedgerEntry } from "@simplesurface/shared";
import {
  boundEarlier,
  earlierHistory,
  ledgerCallRecord,
  type TurnEnd,
} from "../../../moe-next/history-did.js";
import { json, type AreaHarness } from "./harness.js";

type Draft = Omit<LedgerEntry, "seq" | "pass" | "ids" | "landed"> & Partial<LedgerEntry>;
const entries = (drafts: Draft[]): LedgerEntry[] =>
  drafts.map((d, i) => ({
    ids: {},
    landed: d.outcome === "done",
    ...d,
    seq: i + 1,
    pass: "first",
  }));

const ask = (text: string) => ({
  role: "user" as const,
  segments: [{ type: "text" as const, text }],
});
const answer = (
  text: string,
  ended: TurnEnd,
  did: LedgerEntry[],
  more: Record<string, unknown>[] = []
) => ({
  role: "assistant" as const,
  segments: [...(text ? [{ type: "text" as const, text }] : []), ...more] as never[],
  toolCalls: [ledgerCallRecord("r1", { ended, entries: did })],
});
const editRow = {
  role: "assistant" as const,
  segments: [],
  toolCalls: [
    {
      name: "edit_file",
      input: { documentId: "d1", name: "Q3 plan.docx" },
      output: { outcome: { status: "applied", count: 2 } },
    },
  ],
};

const busyTurn = entries([
  {
    tool: "place_on_canvas",
    outcome: "done",
    what: 'table "Peers"',
    kind: "table",
    onCanvas: true,
  },
  {
    tool: "place_on_canvas",
    outcome: "done",
    what: 'chart "Share"',
    kind: "chart",
    onCanvas: true,
  },
  {
    tool: "generate_image",
    outcome: "done",
    what: "image",
    kind: "image",
    ids: { image: "img-1" },
    onCanvas: false,
  },
  { tool: "make_file", outcome: "done", what: "xlsx", kind: "xlsx", ids: { offer: "o1" } },
  {
    tool: "put_in_report",
    outcome: "done",
    what: "content",
    kind: "content",
    ids: { filing: "f1" },
  },
  { tool: "edit_simpledoc", outcome: "done", what: "simpledoc", ids: { filing: "f2" } },
  { tool: "supplier_scan", outcome: "done", what: "supplier_scan" },
  { tool: "edit_file", outcome: "pending", what: "Q3 plan.docx", kind: "docx", ids: { doc: "d1" } },
  { tool: "change_on_canvas", outcome: "refused", what: "block" },
  { tool: "place_on_canvas", outcome: "failed", what: "place_on_canvas", mayHaveLanded: true },
]);
const picture = {
  type: "image",
  imageId: "img-1",
  alt: "A lighthouse at dusk",
  widthPx: 8,
  heightPx: 8,
};

async function compose(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  out["did.txt"] = json(
    earlierHistory([
      ask("Compare the peers and draw a lighthouse."),
      editRow,
      answer("Here is the comparison.", "answered", busyTurn, [picture]),
      ask("Thanks."),
      answer("You're welcome.", "answered", []),
    ]).map(({ role, text }) => ({ role, text }))
  );
  const landed = entries([
    {
      tool: "place_on_canvas",
      outcome: "done",
      what: 'table "Peers"',
      kind: "table",
      onCanvas: true,
    },
  ]);
  const maybe = entries([
    { tool: "generate_image", outcome: "failed", what: "generate_image", mayHaveLanded: true },
  ]);
  const nothing = entries([
    { tool: "place_on_canvas", outcome: "refused", what: "table", kind: "table" },
  ]);
  out["ended.txt"] = json(
    earlierHistory([
      ask("Put the peers on the canvas."),
      answer("", "stopped", landed),
      ask("Draw a lighthouse."),
      answer("", "failed", maybe),
      ask("Put the peers table on the canvas."),
      answer("", "stopped", nothing),
      ask("Place it again."),
      answer("", "failed", nothing),
    ]).map(({ role, text }) => ({ role, text }))
  );
  const long = (n: number) => [
    ask(`Question ${n}? ${"x".repeat(40)}`),
    answer(`Answer ${n}.`, "answered", []),
  ];
  const chat = earlierHistory([...long(1), ...long(2), ...long(3), ...long(4)]);
  const cut = (max: number) => {
    const b = boundEarlier(chat, max);
    return { turnsKept: b.turnsKept, turnsCut: b.turnsCut, history: b.history };
  };
  out["cut.txt"] = json({ one: cut(220), many: cut(150), opensOnAnswer: cut(60) });
  return out;
}

export const harness: AreaHarness = { area: "history", compose, readAtSite: {} };
