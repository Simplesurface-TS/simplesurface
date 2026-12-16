"use client";

/**
 * Draft vs live document (the DocEval board): when both arms of an eval turn kept the document they wrote
 * (EvalResultRow.document), the two side by side, part by part, with the sentences that differ tinted on both sides.
 * Only the parts the arms' filings touched. An invalid eval never gets here (the caller shows "Draft not applied ·
 * eval invalid" instead).
 */

import { useMemo } from "react";
import type { EvalArmDocument } from "@simplesurface/shared";

import { Caps, Mono } from "./bench-ui";
import { DIFF_MAX, lcsDiff } from "@/lib/moe-bench/content-api";

export const DOC_EVAL_COPY = {
  title: "Draft vs live simpledoc",
  live: "Live",
  draft: "Draft · your change",
  changed: (n: number) => `${n} changed ${n === 1 ? "sentence" : "sentences"}`,
  legend: "changed sentence (live and draft differ)",
  removed: "(removed on this side)",
  absent: "(this side did not write this part)",
  tooLong: "A part is too long to compare sentence by sentence: it shows whole on each side.",
} as const;

type Part = EvalArmDocument["parts"][number];
export type Sentence = { text: string; changed: boolean };

/** A part's text as sentences (and table rows, list items and lines), spacing kept with each. */
export function sentencesOf(md: string | null): string[] {
  if (!md) return [];
  // A sentence ends at . ! or ? followed by a space or the end ("3.2%" and "Dr.Smith" stay whole), or at a line end.
  return (
    md.match(/\S[\s\S]*?(?:[.!?]+(?=\s|$)|(?=\n)|$)\s*/g)?.filter((s) => s.trim().length > 0) ?? []
  );
}

/** Both arms' sentences of one part, the ones that differ marked on each side. */
export function sentenceDiff(live: string | null, draft: string | null) {
  const ops = lcsDiff(sentencesOf(live), sentencesOf(draft), (s) => s.trim());
  const L: Sentence[] = [];
  const D: Sentence[] = [];
  for (const o of ops) {
    if (o.op !== "add") L.push({ text: o.text, changed: o.op === "del" });
    if (o.op !== "del") D.push({ text: o.text, changed: o.op === "add" });
  }
  return {
    live: L,
    draft: D,
    changed: Math.max(L.filter((s) => s.changed).length, D.filter((s) => s.changed).length),
  };
}

/** The parts of both arms, in the live arm's order and then the draft's own. */
export function pairParts(live: EvalArmDocument, draft: EvalArmDocument) {
  const bySid = new Map<string, { live?: Part; draft?: Part }>();
  for (const p of live.parts) bySid.set(p.sid, { live: p });
  for (const p of draft.parts) bySid.set(p.sid, { ...bySid.get(p.sid), draft: p });
  return [...bySid.entries()].map(([sid, pair]) => {
    const head = pair.live ?? pair.draft!;
    const diff = sentenceDiff(pair.live?.markdown ?? null, pair.draft?.markdown ?? null);
    return {
      sid,
      heading: `${head.number ? `${head.number}. ` : ""}${head.title}`,
      parts: { live: pair.live, draft: pair.draft },
      sentences: { live: diff.live, draft: diff.draft },
      changed: diff.changed,
    };
  });
}

const TINT = "rounded-sm bg-[rgba(212,168,67,0.22)] shadow-[inset_0_-2px_0_#D4A843]";

function Pane({
  title,
  score,
  parts,
  side,
}: {
  title: string;
  score: string;
  parts: ReturnType<typeof pairParts>;
  side: "live" | "draft";
}) {
  return (
    <div
      data-testid={`doc-pane-${side}`}
      className="min-w-0 rounded-lg border border-[#DED4C2] bg-[#F5EDDE]"
    >
      <div className="flex items-center gap-2 border-b border-[#DED4C2] bg-[#FFF8F0] px-3 py-1.5">
        <Caps>{title}</Caps>
        <span className="flex-1" />
        <Mono>{score}</Mono>
      </div>
      <div className="flex flex-col gap-3 px-4 py-3 text-[13px] leading-[21px] text-[#1A1A1A]">
        {parts.map((p) => {
          const own = p.parts[side];
          const sentences = p.sentences[side];
          return (
            <div key={p.sid}>
              <h4 className="m-0 mb-1 text-[15px] font-semibold">{p.heading}</h4>
              {!own ? (
                <p className="m-0 text-xs text-[var(--bench-ink-3)]">{DOC_EVAL_COPY.absent}</p>
              ) : own.markdown === null ? (
                <p className="m-0 text-xs text-[var(--bench-ink-3)]">{DOC_EVAL_COPY.removed}</p>
              ) : (
                <p className="m-0 whitespace-pre-wrap">
                  {sentences.map((s, i) =>
                    s.changed ? (
                      <mark
                        key={i}
                        data-testid="changed-sentence"
                        className={`text-inherit ${TINT}`}
                      >
                        {s.text}
                      </mark>
                    ) : (
                      <span key={i}>{s.text}</span>
                    )
                  )}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function DocEval({
  live,
  draft,
  liveScore,
  draftScore,
  liveTitle = DOC_EVAL_COPY.live,
}: {
  live: EvalArmDocument;
  draft: EvalArmDocument;
  liveScore: string;
  draftScore: string;
  liveTitle?: string;
}) {
  const parts = useMemo(() => pairParts(live, draft), [live, draft]);
  const changed = parts.reduce((n, p) => n + p.changed, 0);
  const tooLong = parts.some(
    (p) => p.sentences.live.length > DIFF_MAX || p.sentences.draft.length > DIFF_MAX
  );
  return (
    <div data-testid="doc-eval" className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Caps>{DOC_EVAL_COPY.title}</Caps>
        <Mono>{DOC_EVAL_COPY.changed(changed)}</Mono>
      </div>
      {tooLong ? (
        <p className="m-0 text-xs text-[var(--bench-amber-ink)]">{DOC_EVAL_COPY.tooLong}</p>
      ) : null}
      <div className="grid gap-2 md:grid-cols-2">
        <Pane title={liveTitle} score={liveScore} parts={parts} side="live" />
        <Pane title={DOC_EVAL_COPY.draft} score={draftScore} parts={parts} side="draft" />
      </div>
      <span className="inline-flex items-center gap-1.5 text-xs text-[var(--bench-ink-3)]">
        <span aria-hidden="true" className={`h-3 w-4 ${TINT}`} />
        {DOC_EVAL_COPY.legend}
      </span>
    </div>
  );
}
