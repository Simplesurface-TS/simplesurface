/**
 * The turn's gate, error, planner and persist outputs (routes/moe/refusals.ts, routes/moe/orchestrator.ts,
 * moe-next/plan.ts, routes/moe/harness-turn.ts) from fixed inputs. Taken on the code before its words and numbers moved
 * to the store.
 */
import type { Source } from "@simplesurface/shared";
import { concurrentRunsMessage } from "../../../routes/moe/refusals.js";
import {
  GATE_LINES,
  assumptionsNote,
  gateLine,
  redactInternalErrorForChat,
} from "../../../routes/moe/orchestrator.js";
import { sizingFor } from "../../../moe-next/plan.js";
import { answerToSegments, mintEvidenceSources } from "../../../routes/moe/harness-turn.js";
import { addPassage, newEvidence, webSource } from "../../../moe-next/evidence.js";
import { json } from "./harness.js";

/** A passage longer than the citation card's excerpt and the source's stored excerpt. */
const LONG = Array.from(
  { length: 60 },
  (_, i) => `Sentence ${i} says the market grew by ${i}% in the year.`
).join(" ");

function persist() {
  const ev = newEvidence();
  const a = webSource(ev, { url: "https://a.example/report", title: "Report A" });
  addPassage(ev, a, LONG);
  addPassage(ev, a, `Page 3: ${LONG}`);
  let n = 0;
  const minted = mintEvidenceSources(ev, (raw) => ({ source_id: `s${++n}`, ...raw }) as Source);
  const text = new Map(ev.passages.map((p) => [p.id, p.text]));
  const { segments } = answerToSegments(
    "The market grew [S1.1]. It grew again [S1.2].",
    [],
    minted.idMap,
    "cite",
    minted.pages,
    (id) => text.get(id)
  );
  return { excerpts: minted.minted.map((s) => s.excerpt), segments };
}

export function composeTurn(): Record<string, string> {
  return {
    "gate.txt": json({
      concurrent: [0, 1, 2, 5].map((n) => concurrentRunsMessage(n)),
      lines: Object.fromEntries(
        (Object.keys(GATE_LINES) as (keyof typeof GATE_LINES)[]).map((k) => [k, gateLine(k)])
      ),
    }),
    "error.txt": json({
      redacted: redactInternalErrorForChat("new row violates row-level security policy"),
      kept: redactInternalErrorForChat("The file name is missing."),
    }),
    "assumptions.txt": json({
      one: assumptionsNote(["the reader is the board"]),
      many: assumptionsNote(["the reader is the board", "12 slides"]),
    }),
    "plan.txt": json({ casual: sizingFor("casual"), serious: sizingFor("serious") }),
    "persist.txt": json(persist()),
  };
}
