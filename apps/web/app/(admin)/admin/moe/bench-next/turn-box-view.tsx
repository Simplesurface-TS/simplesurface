"use client";

/**
 * Check a run's "What Moe knew" and "What Moe did" (H6), from the turn's box (GET …/turns/:roundId/box).
 *
 * What Moe knew: each text as Moe read it (its reach, the workspace briefing, the pictures block), every filled
 * placeholder marked; hovering one shows the content key its words sit in and where the value came from. Then the
 * situation's facts in a few lines. What Moe did: one row per ledger entry with its outcome, the run it came from and
 * its ids; a warning on the row when the answer's words and the ledger disagree; then the lines the analyst saw under
 * the answer.
 */

import {
  segmentsOf,
  type BenchTurnBoxResponse,
  type ClaimMismatch,
  type LedgerEntry,
  type TurnBoxText,
} from "@simplesurface/shared";

import { caps, mono, Pill } from "./bench-next-ui";

export const BOX_COPY = {
  knew: "What Moe knew",
  did: "What Moe did",
  noBox:
    "This turn kept no box (it ran before boxes were kept, or the live switch was off), so what Moe read is not here.",
  noSituation: "The turn ended before Moe read its situation.",
  content: (v: number, draft: boolean) =>
    `Ran on content version ${v}${draft ? ", with drafts" : ""}`,
  cut: (parts: string[]) => `Cut to fit: ${parts.join(", ")}.`,
  texts: { reach: "What Moe can do", briefing: "The workspace briefing", images: "Pictures" },
  matched: "found in the text",
  screen: "Screen",
  canvas: (open: boolean | null, n: number) =>
    `Canvas ${open === null ? "(the app did not say open or closed)" : open ? "open" : "closed"}, ${n} ${n === 1 ? "block" : "blocks"}`,
  docPanel: (open: boolean) => `Document panel ${open ? "open" : "closed"}`,
  inventory: "In the workspace",
  counts: (files: number, images: number, made: number) =>
    `${files} ${files === 1 ? "file" : "files"} · ${images} ${images === 1 ? "picture" : "pictures"} in the chat · ${made} made in the chat`,
  simpledoc: (title: string, parts: number) => `Simpledoc "${title}", ${parts} parts`,
  noSimpledoc: "No simpledoc",
  tools: "Tools offered",
  absent: "Not offered",
  earlier: "Earlier turns",
  earlierLine: (turn: number, ask: string, n: number, ended: string) =>
    `${turn}. "${ask}" · ${n} ${n === 1 ? "action" : "actions"} · ${ended}`,
  none: "Nothing.",
  noActions: "Moe took no action this turn (no tool that changes anything).",
  ended: (e: string) =>
    `The turn ${e === "answered" ? "answered" : e === "stopped" ? "was stopped" : "failed"}.`,
  saw: "Under the answer, the analyst saw",
  sawNothing: "No line under the answer.",
  claimsDone: (q: string) => `The answer says "${q}", but the ledger does not hold this as done.`,
  claimsNone: (q: string) => `The answer says "${q}", but no action of this turn did it.`,
  deniesDone: (q: string) => `The answer says "${q}", but the ledger holds this as done.`,
} as const;

const OUTCOME_TONE: Record<LedgerEntry["outcome"], "live" | "bad" | "draft" | "plain"> = {
  done: "live",
  refused: "bad",
  failed: "bad",
  skipped: "draft",
  pending: "plain",
};

const MARK =
  "rounded-sm bg-[var(--bn-teal-tint)] text-ink-black shadow-[inset_0_-1px_0_var(--bn-teal)]";
const MATCHED = "rounded-sm bg-accent-amber/16 text-ink-black";

function TextView({ t }: { t: TurnBoxText }) {
  return (
    <div className="mt-2" data-testid={`knew-${t.id}`}>
      <div className="flex flex-wrap items-baseline gap-2">
        <b className="text-[13px]">{BOX_COPY.texts[t.id]}</b>
        <span className={mono}>{t.key}</span>
      </div>
      <pre className="m-0 mt-1 max-h-[360px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-paper-sand bg-[var(--bn-field)] px-2.5 py-2 font-mono text-[12px] leading-[1.5]">
        {segmentsOf(t.text, t.fills).map((s, i) =>
          s.fill ? (
            <span
              key={i}
              data-fill={s.fill.key}
              title={`${s.fill.key} · {{${s.fill.name}}} · ${s.fill.source}${s.fill.exact ? "" : ` (${BOX_COPY.matched})`}`}
              className={s.fill.exact ? MARK : MATCHED}
            >
              {s.text}
            </span>
          ) : (
            <span key={i}>{s.text}</span>
          )
        )}
      </pre>
    </div>
  );
}

export function KnewPanel({ data }: { data: BenchTurnBoxResponse }) {
  const box = data.box;
  if (!box) return <p className="m-0 text-[12px] text-ink-medium">{BOX_COPY.noBox}</p>;
  const s = box.knew?.situation;
  const line = "m-0 text-[12px] text-ink-dark";
  return (
    <div data-testid="what-moe-knew">
      <p className="m-0 text-[12px] text-ink-medium">
        {BOX_COPY.content(box.content.version, box.content.draft)}
        {box.cut?.length ? ` ${BOX_COPY.cut(box.cut)}` : ""}
      </p>
      {!s ? <p className={line}>{BOX_COPY.noSituation}</p> : null}
      {s ? (
        <div className="mt-2 grid gap-1">
          <div className={caps}>{BOX_COPY.screen}</div>
          <p className={line}>
            {BOX_COPY.canvas(s.screen.canvasOpen, s.inventory.canvas.blocks.length)} ·{" "}
            {BOX_COPY.docPanel(s.screen.docPanelOpen)}
          </p>
          <div className={caps}>{BOX_COPY.inventory}</div>
          <p className={line}>
            {BOX_COPY.counts(
              s.inventory.files.length,
              s.inventory.images.length,
              s.inventory.filesMade.length
            )}{" "}
            ·{" "}
            {s.inventory.simpledoc
              ? BOX_COPY.simpledoc(s.inventory.simpledoc.title, s.inventory.simpledoc.parts.length)
              : BOX_COPY.noSimpledoc}
          </p>
          <p className={line}>
            {BOX_COPY.tools}: {s.reach.offered.join(", ") || BOX_COPY.none}
            {s.reach.absent.length
              ? ` · ${BOX_COPY.absent}: ${s.reach.absent.map((a) => `${a.tool} (${a.why})`).join(", ")}`
              : ""}
          </p>
          {s.history.earlier.length ? (
            <>
              <div className={caps}>{BOX_COPY.earlier}</div>
              {s.history.earlier.map((e) => (
                <p key={e.turn} className={line}>
                  {BOX_COPY.earlierLine(e.turn, e.ask, e.did.length, e.ended)}
                </p>
              ))}
            </>
          ) : null}
        </div>
      ) : null}
      {(box.knew?.texts ?? []).map((t) => (
        <TextView key={t.id} t={t} />
      ))}
    </div>
  );
}

function Warning({ m }: { m: ClaimMismatch }) {
  const text =
    m.kind === "denies_done"
      ? BOX_COPY.deniesDone(m.quote)
      : m.seq === null
        ? BOX_COPY.claimsNone(m.quote)
        : BOX_COPY.claimsDone(m.quote);
  return (
    <p
      role="note"
      data-testid="claim-mismatch"
      className="m-0 mt-1 rounded-md bg-[var(--bn-bad-tint)] px-2 py-1 text-[12px] text-[var(--bn-bad-ink)]"
    >
      {text}
    </p>
  );
}

const idsLine = (ids: LedgerEntry["ids"]) =>
  Object.entries(ids)
    .filter(([, v]) => !!v)
    .map(([k, v]) => `${k} ${v}`)
    .join(" · ");

export function DidPanel({ data }: { data: BenchTurnBoxResponse }) {
  const { did } = data;
  const loose = did.mismatches.filter((m) => m.seq === null);
  return (
    <div data-testid="what-moe-did">
      {did.ended ? (
        <p className="m-0 text-[12px] text-ink-medium">{BOX_COPY.ended(did.ended)}</p>
      ) : null}
      {loose.map((m, i) => (
        <Warning key={`loose-${i}`} m={m} />
      ))}
      {did.entries.length ? (
        <ol className="m-0 mt-1.5 list-none p-0">
          {did.entries.map((e) => (
            <li
              key={`${e.pass}-${e.seq}`}
              data-testid="did-row"
              data-outcome={e.outcome}
              className="border-t border-paper-sand py-1.5 first:border-t-0"
            >
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <Pill tone={OUTCOME_TONE[e.outcome]}>{e.outcome}</Pill>
                <b>{e.tool}</b>
                <span className="text-ink-dark">{e.what}</span>
                <span className="text-[12px] text-ink-medium">
                  {e.pass} run{e.reason ? ` · ${e.reason}` : ""}
                  {e.mayHaveLanded ? " · may have landed" : ""}
                </span>
              </div>
              {idsLine(e.ids) ? <div className={mono}>{idsLine(e.ids)}</div> : null}
              {did.mismatches
                .filter((m) => m.seq === e.seq)
                .map((m, i) => (
                  <Warning key={i} m={m} />
                ))}
            </li>
          ))}
        </ol>
      ) : (
        <p className="m-0 mt-1 text-[12px] text-ink-medium">{BOX_COPY.noActions}</p>
      )}
      <div className={`${caps} mt-3`}>{BOX_COPY.saw}</div>
      {did.receipt.length ? (
        <ul className="m-0 mt-1 list-none p-0 text-[13px]">
          {did.receipt.map((l, i) => (
            <li key={i} data-testid="receipt-line">
              {l.text}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 mt-1 text-[12px] text-ink-medium">{BOX_COPY.sawNothing}</p>
      )}
    </div>
  );
}
