"use client";

/**
 * The inspector's Code tab, read-only (NEEDS API 4): each code slot's source as the deployed build has it, from
 * GET /admin/moe/bench/code (registry code paths only). The slot's line range shows first: its `lines` when the
 * registry gives them, else a window from its anchor; "Whole file" shows the rest. Nothing here edits code: code slots
 * are scaffold, changed by a pull request.
 */

import { useEffect, useState } from "react";
import type { MoeCodeViewResponse, MoeSlot } from "@simplesurface/shared";

import { apiFetch } from "@/lib/api";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { Banner, FenceBadge, KindChip, Mono, btnClass } from "./bench-ui";

export const CODE_COPY = {
  show: "Show code",
  hide: "Hide code",
  whole: "Whole file",
  slot: "The slot's lines",
  loading: "Reading the code…",
  none: "No code slot on this node.",
  notInBuild: "This file is not in the deployed build's code view.",
  from: (r: Pick<MoeCodeViewResponse, "commit" | "source">) =>
    r.source === "working-tree"
      ? `working tree (local)${r.commit ? ` · ${r.commit}` : ""}`
      : `deployed build${r.commit ? ` · commit ${r.commit}` : ""}`,
  lines: (a: number, b: number, total: number) => `lines ${a}–${b} of ${total}`,
} as const;

/** Lines a slot shows by default when the registry names only an anchor. */
export const ANCHOR_WINDOW = 60;

const files = new Map<string, Promise<MoeCodeViewResponse>>();

/** The whole file, read once per page. */
export function readCode(path: string): Promise<MoeCodeViewResponse> {
  let p = files.get(path);
  if (!p) {
    p = apiFetch<MoeCodeViewResponse>(`/admin/moe/bench/code?path=${encodeURIComponent(path)}`);
    files.set(path, p);
    p.catch(() => files.delete(path));
  }
  return p;
}

/** The 1-based inclusive range a slot shows first: its lines, else a window from its anchor, else the top. */
export function slotRange(
  slot: Pick<MoeSlot, "lines" | "anchor">,
  lines: readonly string[]
): [number, number] {
  const total = lines.length;
  if (slot.lines) return [Math.min(slot.lines[0], total), Math.min(slot.lines[1], total)];
  const at = slot.anchor ? lines.findIndex((l) => l.includes(slot.anchor!)) : -1;
  const from = at >= 0 ? at + 1 : 1;
  return [from, Math.min(total, from + ANCHOR_WINDOW - 1)];
}

function Source({ slot }: { slot: MoeSlot }) {
  const [res, setRes] = useState<MoeCodeViewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    let gone = false;
    readCode(slot.path)
      .then((r) => !gone && setRes(r))
      .catch((err: unknown) => {
        if (gone) return;
        const status = (err as { status?: number })?.status;
        setError(
          status === 404 ? CODE_COPY.notInBuild : errorLine(err, "Could not read the code.")
        );
      });
    return () => {
      gone = true;
    };
  }, [slot.path]);
  if (error) return <Banner tone="amber">{error}</Banner>;
  if (!res) return <p className="m-0 text-xs text-[var(--bench-ink-3)]">{CODE_COPY.loading}</p>;
  const [a, b] = whole ? [1, res.lines.length] : slotRange(slot, res.lines);
  const shown = res.lines.slice(a - 1, b);
  const pad = String(b).length;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <Mono>{`${CODE_COPY.from(res)} · ${CODE_COPY.lines(a, b, res.total)}`}</Mono>
        <button
          type="button"
          aria-pressed={whole}
          onClick={() => setWhole((w) => !w)}
          className={`${btnClass("secondary", true)} ml-auto`}
        >
          {whole ? CODE_COPY.slot : CODE_COPY.whole}
        </button>
      </div>
      <pre
        data-testid="code-view"
        aria-label={`${slot.path} ${CODE_COPY.lines(a, b, res.total)}`}
        className="m-0 max-h-[420px] overflow-auto rounded-md border border-[var(--bench-line)] bg-[var(--bench-ground)] p-2 font-mono text-[11px] leading-4 text-[var(--bench-ink)]"
      >
        {shown.map((line, i) => (
          <div key={a + i} className="whitespace-pre">
            <span className="select-none pr-2 text-[var(--bench-ink-3)]">
              {String(a + i).padStart(pad, " ")}
            </span>
            {line}
          </div>
        ))}
      </pre>
    </div>
  );
}

/** The node's code slots, each with its source on demand. */
export function CodeSlots({ slots }: { slots: readonly MoeSlot[] }) {
  const code = slots.filter((s) => s.kind === "code");
  const [open, setOpen] = useState<string | null>(code.length === 1 ? code[0]!.id : null);
  if (!code.length)
    return <p className="m-0 text-xs text-[var(--bench-ink-3)]">{CODE_COPY.none}</p>;
  return (
    <ul data-testid="code-slots" className="m-0 flex list-none flex-col gap-2 p-0">
      {code.map((s) => (
        <li key={s.id} data-slot={s.id} className="flex flex-col gap-1 text-xs leading-[18px]">
          <span className="flex flex-wrap items-center gap-1.5">
            <KindChip kind={s.kind} />
            <span className="font-mono text-[var(--bench-ink-2)]">{s.id}</span>
            <FenceBadge fence={s.fence} />
            <button
              type="button"
              aria-expanded={open === s.id}
              onClick={() => setOpen((o) => (o === s.id ? null : s.id))}
              className={`${btnClass("secondary", true)} ml-auto`}
            >
              {open === s.id ? CODE_COPY.hide : CODE_COPY.show}
            </button>
          </span>
          <span className="text-[var(--bench-ink-3)]">{s.label}</span>
          <span className="break-all font-mono text-[var(--bench-ink-3)]">
            {s.lines ? `${s.path}:${s.lines[0]}-${s.lines[1]}` : s.path}
            {s.anchor ? ` · ${s.anchor}` : ""}
          </span>
          {open === s.id ? <Source slot={s} /> : null}
        </li>
      ))}
    </ul>
  );
}
