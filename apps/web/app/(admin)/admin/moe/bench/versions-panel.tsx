"use client";

/**
 * Versions (the EditVersions board): every published version, newest first, with who, when, what changed, the note
 * and the evals at publish. Pick any two for a diff (by default the newest against the one before it). "Roll back to
 * this" opens the publish dialog for that version's content; it goes live as a new version.
 */

import { useCallback, useEffect, useState } from "react";
import type { DiffResponse, VersionRow, VersionsResponse } from "@simplesurface/shared";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { HereLine } from "./bench-tour";
import { Banner, Caps, Icon, KindChip, NameAndKey, Pill, btnClass } from "./bench-ui";
import {
  costWords,
  changeLine,
  diffContentVersions,
  keyLabel,
  kindChipOf,
  lineDiff,
  type DiffOp,
  listContentVersions,
} from "@/lib/moe-bench/content-api";
import { evalArms } from "./publish-dialog";

export const VERSIONS_COPY = {
  title: "Versions",
  head: ["", "Version", "Who", "When", "What changed", "Evals at publish", ""] as const,
  live: "live",
  rollback: "Roll back to this",
  rolledBack: (v: number) => `rolled back to v${v}`,
  changes: (n: number) => `${n} ${n === 1 ? "change" : "changes"}`,
  notRun: "not run",
  pickTwo: "Pick two to diff",
  diff: (a: number, b: number) => `Diff · v${a} → v${b}`,
  noDiff: "No content differs between these two versions.",
  defaults: "Built-in defaults",
  note: (live: number | null) =>
    `Roll back opens the publish dialog for that version's content; it goes live as a new version${
      live !== null ? ` (v${live} → v${live + 1})` : ""
    }.`,
  invalid: "Draft not applied · eval invalid",
  /** The stored summary counts whole turns that pass every check. */
  evalUnit: "turns pass every check",
  loading: "Loading versions…",
  none: "No versions yet",
  more: "Older versions",
  close: "Close",
  storeOff: "Roll back is off while the content store is off on this server.",
  noPermission: "Publishing needs the publish permission.",
} as const;

export const VERSIONS_PAGE = 20;

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

/** Lines of context kept around each change in the version diff. */
export const DIFF_CONTEXT = 1;

/** The diff's changed lines in order, with DIFF_CONTEXT lines around each and "…" for what is left out. */
export function diffLines(ops: readonly DiffOp[]): (DiffOp | { op: "gap"; text: "" })[] {
  const keep = ops.map((o) => o.op !== "same");
  const near = ops.map((_, i) => {
    for (let d = -DIFF_CONTEXT; d <= DIFF_CONTEXT; d += 1) if (keep[i + d]) return true;
    return false;
  });
  const out: (DiffOp | { op: "gap"; text: "" })[] = [];
  ops.forEach((o, i) => {
    if (near[i]) out.push(o);
    else if (out[out.length - 1]?.op !== "gap" && out.length > 0) out.push({ op: "gap", text: "" });
  });
  while (out[out.length - 1]?.op === "gap") out.pop();
  return out;
}

const asText = (v: unknown): string =>
  typeof v === "string" ? v : v === null || v === undefined ? "" : JSON.stringify(v, null, 2);

function DiffView({ a, b }: { a: number; b: number }) {
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    setDiff(null);
    setError(null);
    diffContentVersions(a, b)
      .then((d) => !gone && setDiff(d))
      .catch((err: unknown) => !gone && setError(errorLine(err, "Could not read the diff.")));
    return () => {
      gone = true;
    };
  }, [a, b]);
  return (
    <div data-testid="versions-diff" className="flex flex-col gap-2">
      <Caps>{VERSIONS_COPY.diff(a, b)}</Caps>
      {error ? <Banner tone="red">{error}</Banner> : null}
      {diff && diff.keys.length === 0 ? (
        <p className="m-0 text-xs text-[var(--bench-ink-3)]">{VERSIONS_COPY.noDiff}</p>
      ) : null}
      {diff?.keys.map((k) => {
        const lines = lineDiff(asText(k.a), asText(k.b));
        return (
          <div key={k.key} className="flex flex-col gap-1 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <KindChip kind={kindChipOf(k.key)} />
              <NameAndKey name={keyLabel(k.key)} techKey={k.key} />
              <span>{changeLine(k.a, k.b)}</span>
            </div>
            {typeof k.a === "string" || typeof k.b === "string" ? (
              <pre className="m-0 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded border border-[var(--bench-line)] bg-[var(--bench-code-bg)] p-2 font-mono text-xs">
                {diffLines(lines.ops).map((o, i) =>
                  o.op === "gap" ? (
                    <div key={i} className="text-[var(--bench-ink-3)]">
                      {"…"}
                    </div>
                  ) : (
                    <div
                      key={i}
                      data-op={o.op}
                      className={
                        o.op === "del"
                          ? "text-[var(--bench-red-ink)]"
                          : o.op === "add"
                            ? "text-[var(--bench-green-ink)]"
                            : "text-[var(--bench-ink-3)]"
                      }
                    >{`${o.op === "del" ? "−" : o.op === "add" ? "+" : " "} ${o.text}`}</div>
                  )
                )}
              </pre>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function VersionsPanel({
  storeOn,
  canPublish = true,
  refreshKey = 0,
  onRollback,
  onClose,
}: {
  storeOn: boolean;
  /** False without the publish permission: Roll back is hidden (A3). */
  canPublish?: boolean;
  /** Bumped after a publish or a rollback, so the list reads again. */
  refreshKey?: number;
  onRollback: (version: number, liveVersion: number) => void;
  onClose: () => void;
}) {
  const [data, setData] = useState<VersionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);

  const load = useCallback(async (before?: number) => {
    try {
      const res = await listContentVersions({
        limit: VERSIONS_PAGE,
        ...(before !== undefined ? { before } : {}),
      });
      setData((d) =>
        before !== undefined && d ? { ...res, versions: [...d.versions, ...res.versions] } : res
      );
      setError(null);
      if (before === undefined) {
        const [newest, prev] = res.versions;
        setPicked(newest && prev ? [prev.version, newest.version] : []);
      }
    } catch (err) {
      setError(errorLine(err, "Could not load the versions."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const toggle = (v: number) =>
    setPicked((p) =>
      p.includes(v) ? p.filter((x) => x !== v) : [...p, v].slice(-2).sort((a, b) => a - b)
    );

  const versions = data?.versions ?? [];
  const live = data?.liveVersion ?? null;
  const last = versions[versions.length - 1];

  return (
    <section
      aria-label="Versions"
      data-testid="versions-panel"
      className="box-border flex flex-col gap-3 rounded-[10px] border border-[var(--bench-line)] bg-white p-4"
    >
      <div className="flex items-center gap-2">
        <h2 className="m-0 text-[15px] font-semibold">{VERSIONS_COPY.title}</h2>
        {live !== null ? <Pill tone="tint">{`Live · v${live}`}</Pill> : null}
        <span className="flex-1" />
        <button
          type="button"
          aria-label={VERSIONS_COPY.close}
          onClick={onClose}
          className={btnClass("secondary", true)}
        >
          <Icon name="x" size={12} />
        </button>
      </div>
      <HereLine id="versions" className="-mt-2" />
      {error ? <Banner tone="red">{error}</Banner> : null}
      {!storeOn ? <Banner tone="amber">{VERSIONS_COPY.storeOff}</Banner> : null}
      {!canPublish ? (
        <p data-testid="rollback-no-permission" className="text-xs text-[var(--bench-ink-3)]">
          {VERSIONS_COPY.noPermission}
        </p>
      ) : null}
      <table className="w-full border-collapse text-xs leading-[18px]">
        <thead>
          <tr className="text-left text-[var(--bench-ink-3)]">
            {VERSIONS_COPY.head.map((h, i) => (
              <th key={i} className="pb-1.5 pr-3 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data === null && !error ? (
            <tr data-testid="versions-loading">
              <td colSpan={VERSIONS_COPY.head.length} className="py-3 text-[var(--bench-ink-3)]">
                {VERSIONS_COPY.loading}
              </td>
            </tr>
          ) : null}
          {data !== null && versions.length === 0 ? (
            <tr data-testid="versions-empty">
              <td colSpan={VERSIONS_COPY.head.length} className="py-3 text-[var(--bench-ink-3)]">
                {VERSIONS_COPY.none}
              </td>
            </tr>
          ) : null}
          {versions.map((v: VersionRow) => (
            <tr
              key={v.version}
              data-testid="version-row"
              data-version={v.version}
              className="border-t border-[var(--bench-line)] align-top"
            >
              <td className="py-2 pr-2">
                <input
                  type="checkbox"
                  aria-label={`Pick v${v.version} to diff`}
                  checked={picked.includes(v.version)}
                  onChange={() => toggle(v.version)}
                />
              </td>
              <td className="py-2 pr-3 font-semibold">
                <span className="inline-flex items-center gap-1">
                  {`v${v.version}`}
                  {v.version === live ? <Pill tone="ran">{VERSIONS_COPY.live}</Pill> : null}
                </span>
              </td>
              <td className="py-2 pr-3">{v.who?.email ?? "—"}</td>
              <td className="whitespace-nowrap py-2 pr-3">{when(v.at)}</td>
              <td className="py-2 pr-3">
                <div>
                  {v.version === 0
                    ? VERSIONS_COPY.defaults
                    : VERSIONS_COPY.changes(v.changes.length)}
                  {v.rolledBackFrom !== null ? (
                    <span className="text-[var(--bench-ink-3)]">{` · ${VERSIONS_COPY.rolledBack(v.rolledBackFrom)}`}</span>
                  ) : null}
                </div>
                {v.note && v.version !== 0 ? (
                  <div className="text-[var(--bench-ink-3)]">{v.note}</div>
                ) : null}
              </td>
              <td className="py-2 pr-3">
                {v.evalSummary?.invalid
                  ? VERSIONS_COPY.invalid
                  : v.evalSummary
                    ? evalArms(v.evalSummary, VERSIONS_COPY.evalUnit)
                    : VERSIONS_COPY.notRun}
                {!v.evalSummary?.invalid && costWords(v.evalSummary?.cost) ? (
                  <div data-testid="version-cost" className="text-[var(--bench-ink-3)]">
                    {costWords(v.evalSummary?.cost)}
                  </div>
                ) : null}
              </td>
              <td className="py-2 text-right">
                {canPublish && v.version !== live && live !== null ? (
                  <button
                    type="button"
                    data-testid="version-rollback"
                    disabled={!storeOn}
                    onClick={() => onRollback(v.version, live)}
                    className={btnClass("secondary", true)}
                  >
                    {VERSIONS_COPY.rollback}
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {last && last.version > 0 && versions.length % VERSIONS_PAGE === 0 ? (
        <button
          type="button"
          onClick={() => void load(last.version)}
          className={`${btnClass("secondary", true)} self-start`}
        >
          {VERSIONS_COPY.more}
        </button>
      ) : null}
      {picked.length === 2 ? (
        <DiffView a={picked[0]!} b={picked[1]!} />
      ) : (
        <p className="m-0 text-xs text-[var(--bench-ink-3)]">{VERSIONS_COPY.pickTwo}</p>
      )}
      <p className="m-0 text-xs text-[var(--bench-ink-3)]">{VERSIONS_COPY.note(live)}</p>
    </section>
  );
}
