"use client";

/**
 * Filing before and after (the DocDiff board), in the job panel of a filing (`fil-…`): the planner's plan, the writer
 * calls and the decision in a row, then each part the filing touched as it stood before and after, side by side, with
 * the lines it added tinted in the report's own filing wash. Only the parts the filing touched; the rest of the report
 * is on the Document tab ("Show in the document").
 *
 * Read from GET /admin/moe/bench/filings/:filingId (docs-api.ts). A record without the parts row (filed before the
 * bench kept them, or nothing was written) says so; nothing is made up in its place.
 */

import { useMemo } from "react";
import type { FilingPartSnapshot } from "@simplesurface/shared";

import { formatMs, formatUsd } from "@/lib/moe-bench/bench-api";
import { Banner, Caps, Icon, Mono, Panel, btnClass } from "./bench-ui";
import { DIFF_MAX } from "@/lib/moe-bench/content-api";
import {
  DOC_COPY,
  linesOf,
  partLines,
  useFilingDoc,
  type DiffLine,
} from "@/lib/moe-bench/docs-api";
import type { JobView } from "./trace-shapes";

export const DIFF_COPY = {
  title: (p: FilingPartSnapshot) =>
    `${p.number ? `Part ${p.number}` : p.title || "Part"}, before and after`,
  sub: (added: number, removed: number) =>
    `only the parts the filing touched · ${added} ${added === 1 ? "line" : "lines"} added · ${removed} removed`,
  before: (turn: number | null) => `Before${turn ? ` · Turn ${turn}` : ""}`,
  after: (turn: number | null) => `After${turn ? ` · Turn ${turn}` : ""}`,
  absent: "(not in the simpledoc)",
  legend: "added (the same highlight the simpledoc shows)",
  removedLegend: "removed",
  plan: "filing.planner · the plan",
  writers: "filing.writer · writer calls",
  writerLine: (i: number, n: number) => `writer ${i} of ${n}`,
  decision: "decision",
  noPlan: "No planner call recorded.",
  noWriters: "No writer call recorded.",
  noDecision: "No decision recorded.",
  missing:
    "This filing's record keeps no parts before and after: it was filed before the bench kept them, or it wrote nothing.",
  cut: (n: number) => `${n.toLocaleString()} characters were cut from the parts to fit the record.`,
  loading: "Reading the filing's parts…",
  tooLong: "A part is too long to compare line by line: it shows whole, removed and added.",
} as const;

const ADD = "bg-[rgba(212,168,67,0.16)] shadow-[inset_3px_0_0_#D4A843]";
const DEL = "bg-[var(--bench-red-bg)] text-[var(--bench-red-ink)] line-through";

function Side({ title, lines, empty }: { title: string; lines: DiffLine[]; empty: boolean }) {
  return (
    <div className="min-w-0 rounded-lg border border-[var(--bench-line)]">
      <div className="border-b border-[var(--bench-line)] bg-[#F7F8FA] px-2.5 py-1.5">
        <Caps>{title}</Caps>
      </div>
      {empty ? (
        <p className="m-0 px-2.5 py-2 text-xs text-[var(--bench-ink-3)]">{DIFF_COPY.absent}</p>
      ) : (
        <ol className="m-0 list-none p-0 font-mono text-xs leading-[18px]">
          {lines.map((l) => (
            <li
              key={l.n}
              data-mark={l.mark}
              className={`grid grid-cols-[28px_14px_1fr] gap-1 px-1.5 py-0.5 ${l.mark === "add" ? ADD : l.mark === "del" ? DEL : ""}`}
            >
              <span className="text-right text-[var(--bench-ink-3)]">{l.n}</span>
              <span aria-hidden="true">{l.mark === "add" ? "+" : l.mark === "del" ? "−" : ""}</span>
              <span className="whitespace-pre-wrap break-words">{l.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** The planner, the writers and the decision of the filing, from its record's calls and decision rows. */
function CallsRow({ v }: { v: JobView }) {
  const plan = v.calls.filter((c) => c.step.label === "filing" || c.step.label === "filing.plan");
  const writers = v.calls.filter((c) => c.step.label === "filing.write");
  const decisions = v.events.filter((e) => e.kind === "decision");
  const card =
    "flex min-w-0 flex-1 flex-col gap-1 rounded-lg border border-[var(--bench-line)] bg-white px-3 py-2.5 text-xs";
  const cost = (c: (typeof v.calls)[number]) =>
    [c.step.model, formatMs(c.step.ms), formatUsd(c.step.usd)].filter(Boolean).join(" · ");
  return (
    <div data-testid="filing-calls" className="flex flex-wrap items-stretch gap-2">
      <div className={card}>
        <Mono>{DIFF_COPY.plan}</Mono>
        {plan.length ? (
          plan.map((c) => <span key={`${c.recordId}-${c.step.seq}`}>{cost(c)}</span>)
        ) : (
          <span className="text-[var(--bench-ink-3)]">{DIFF_COPY.noPlan}</span>
        )}
      </div>
      <span aria-hidden="true" className="self-center text-[var(--bench-ink-3)]">
        →
      </span>
      <div className={card}>
        <Mono>{DIFF_COPY.writers}</Mono>
        {writers.length ? (
          writers.map((c, i) => (
            <span key={`${c.recordId}-${c.step.seq}`}>
              <b>{DIFF_COPY.writerLine(i + 1, writers.length)}</b> · {cost(c)}
            </span>
          ))
        ) : (
          <span className="text-[var(--bench-ink-3)]">{DIFF_COPY.noWriters}</span>
        )}
      </div>
      <span aria-hidden="true" className="self-center text-[var(--bench-ink-3)]">
        →
      </span>
      <div className={card}>
        <Mono>{DIFF_COPY.decision}</Mono>
        {decisions.length ? (
          decisions.map((d, i) => (
            <b key={i} className={/: pass/.test(d.text) ? "" : "text-[var(--bench-red-ink)]"}>
              {d.text}
            </b>
          ))
        ) : (
          <span className="text-[var(--bench-ink-3)]">{DIFF_COPY.noDecision}</span>
        )}
      </div>
    </div>
  );
}

export function FilingDiff({
  filingId,
  v,
  turn = null,
  onShowInDocument,
}: {
  filingId: string;
  v: JobView;
  /** The turn that filed it, when the shell knows it. */
  turn?: number | null;
  onShowInDocument?: (filingId: string) => void;
}) {
  const doc = useFilingDoc(filingId, `${v.calls.length}.${v.events.length}`);
  const parts = useMemo(
    () =>
      doc.status === "ready" ? doc.value.snapshot.parts.map((p) => ({ p, ...partLines(p) })) : [],
    [doc]
  );
  return (
    <section
      aria-label="Filing before and after"
      data-testid="filing-diff"
      className="flex flex-col gap-3.5"
    >
      <CallsRow v={v} />
      <Panel className="flex flex-col gap-3 px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-[15px] font-semibold">
            {parts.length === 1 ? DIFF_COPY.title(parts[0]!.p) : "Before and after"}
          </h3>
          <Mono>GET /admin/moe/bench/filings/:filingId</Mono>
          <span className="flex-1" />
          {onShowInDocument ? (
            <button
              type="button"
              data-testid="show-in-document"
              onClick={() => onShowInDocument(filingId)}
              className={btnClass("secondary", true)}
            >
              <Icon name="output" size={12} />
              {DOC_COPY.showInDocument}
            </button>
          ) : null}
        </div>
        {doc.status === "loading" ? (
          <p className="m-0 text-xs text-[var(--bench-ink-3)]">{DIFF_COPY.loading}</p>
        ) : doc.status === "missing" ? (
          <p data-testid="filing-no-parts" className="m-0 text-xs text-[var(--bench-ink-3)]">
            {DIFF_COPY.missing}
          </p>
        ) : doc.status === "error" ? (
          <Banner tone="red">{doc.message}</Banner>
        ) : null}
        {parts.map(({ p, before, after }) => (
          <div
            key={p.sid}
            data-testid="filing-part"
            data-change={p.change}
            className="flex flex-col gap-1.5"
          >
            {parts.length > 1 ? <b className="text-[13px]">{DIFF_COPY.title(p)}</b> : null}
            <span className="text-xs text-[var(--bench-ink-3)]">
              {DIFF_COPY.sub(
                after.filter((l) => l.mark === "add").length,
                before.filter((l) => l.mark === "del").length
              )}
            </span>
            <div className="grid gap-2 md:grid-cols-2">
              <Side
                title={`${DIFF_COPY.before(turn)} · ${p.number ? `${p.number}. ` : ""}${p.title}`}
                lines={before}
                empty={p.before === null}
              />
              <Side
                title={`${DIFF_COPY.after(turn)} · ${p.number ? `${p.number}. ` : ""}${p.title}`}
                lines={after}
                empty={p.after === null}
              />
            </div>
          </div>
        ))}
        {parts.length ? (
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--bench-ink-3)]">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className={`h-3 w-4 rounded-sm ${ADD}`} />
              {DIFF_COPY.legend}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-3 w-4 rounded-sm bg-[var(--bench-red-bg)]" />
              {DIFF_COPY.removedLegend}
            </span>
          </div>
        ) : null}
        {parts.some(
          ({ p }) => linesOf(p.before).length > DIFF_MAX || linesOf(p.after).length > DIFF_MAX
        ) ? (
          <p className="m-0 text-xs text-[var(--bench-amber-ink)]">{DIFF_COPY.tooLong}</p>
        ) : null}
        {doc.status === "ready" && doc.value.snapshot.cutChars ? (
          <p className="m-0 text-xs text-[var(--bench-amber-ink)]">
            {DIFF_COPY.cut(doc.value.snapshot.cutChars)}
          </p>
        ) : null}
      </Panel>
    </section>
  );
}
