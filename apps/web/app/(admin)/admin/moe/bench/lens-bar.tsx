"use client";

/**
 * The lens switcher (a map mode under the tabs) and the findings panel beside a lensed map. Lenses that need what the
 * contract lacks are drawn off, with what they need on hover.
 */

import { TERM_HINTS } from "./bench-help";
import { Caps, Panel, Seg, segClass } from "./bench-ui";
import { LENSES, MISSES, WINS, type LensId } from "./lens";

export function LensBar({
  lens,
  onLens,
  tally,
}: {
  lens: LensId | null;
  onLens: (lens: LensId | null) => void;
  tally: string | null;
}) {
  const current = LENSES.find((l) => l.id === lens);
  return (
    <div
      data-testid="lens-bar"
      style={{ scrollbarWidth: "none" }}
      className="flex flex-nowrap items-center gap-2.5 overflow-x-auto whitespace-nowrap border-b border-[var(--bench-line)] px-4 py-2"
    >
      <span title={TERM_HINTS.lens}>
        <Caps>Lens</Caps>
      </span>
      <Seg label="Lens">
        <button
          type="button"
          aria-pressed={lens === null}
          className={segClass(lens === null)}
          onClick={() => onLens(null)}
        >
          Off
        </button>
        {LENSES.map((l) => (
          <button
            key={l.id}
            type="button"
            aria-pressed={lens === l.id}
            disabled={l.needs !== null}
            title={l.needs ? `Needs API ${l.needs}` : l.q}
            className={`${segClass(lens === l.id)} disabled:cursor-not-allowed disabled:text-[var(--bench-ink-3)] disabled:opacity-70`}
            onClick={() => onLens(l.id)}
          >
            {l.name}
          </button>
        ))}
      </Seg>
      <span className="text-xs text-[var(--bench-ink-3)]">
        {current ? (
          <>
            <b className="font-semibold text-[var(--bench-ink)]">{current.q}</b>
            {tally ? ` · ${tally}` : ""}
          </>
        ) : (
          "Pick a lens to recolour the map by one question."
        )}
      </span>
    </div>
  );
}

function Item({
  mark,
  dark,
  text,
  refs,
  onClick,
}: {
  mark: string;
  dark: boolean;
  text: string;
  refs: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span
        className={`h-[22px] w-[22px] rounded-full text-center text-xs font-bold leading-[22px] ${
          dark
            ? "bg-[var(--bench-ink)] text-white"
            : "bg-[var(--bench-accent-tint)] text-[var(--bench-accent-ink)]"
        }`}
      >
        {mark}
      </span>
      <span className="text-[13px] leading-[18px]">
        {text} <span className="whitespace-nowrap text-xs text-[var(--bench-ink-3)]">{refs}</span>
      </span>
    </>
  );
  const grid = "grid w-full grid-cols-[24px_1fr] gap-2 py-[5px] text-left";
  return (
    <li className="list-none border-t border-[var(--bench-line)]">
      {onClick ? (
        <button
          type="button"
          className={`${grid} hover:bg-[var(--bench-ground)]`}
          onClick={onClick}
        >
          {body}
        </button>
      ) : (
        <div className={grid}>{body}</div>
      )}
    </li>
  );
}

/** The obvious misses (numbered as the pins on the map) and the quick wins that fix them. */
export function FindingsPanel({ onOpenNode }: { onOpenNode: (id: string) => void }) {
  return (
    <Panel aria-label="Findings" data-testid="findings-panel" className="w-[360px] flex-none p-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-[15px] font-semibold leading-[22px]">Obvious misses</h2>
        <span className="text-xs text-[var(--bench-ink-3)]">numbers match the pins</span>
      </div>
      <ol className="mt-1.5 list-none p-0">
        {MISSES.map(([node, text, refs], i) => (
          <Item
            key={node}
            mark={String(i + 1)}
            dark
            text={text}
            refs={refs}
            onClick={() => onOpenNode(node)}
          />
        ))}
      </ol>
      <div className="mt-3 flex items-baseline justify-between">
        <h2 className="text-[15px] font-semibold leading-[22px]">Quick wins</h2>
        <span className="text-xs text-[var(--bench-ink-3)]">each one small</span>
      </div>
      <ol className="mt-1.5 list-none p-0">
        {WINS.map(([text, refs], i) => (
          <Item
            key={text}
            mark={String.fromCharCode(65 + i)}
            dark={false}
            text={text}
            refs={refs}
          />
        ))}
      </ol>
    </Panel>
  );
}

export function LensLegend() {
  const items: [string, string, string][] = [
    ["yes", "#DCFCE7", "1.5px solid #15803D"],
    ["partly", "#FEF3C7", "1.5px solid #B45309"],
    ["no", "#FDECEA", "2px dashed #B42318"],
    ["not asked", "#F1F3F6", "1.5px solid #C3CAD4"],
  ];
  return (
    <div className="flex flex-wrap gap-3.5 text-xs text-[var(--bench-ink-2)]">
      {items.map(([t, bg, b]) => (
        <span key={t} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="box-border h-3.5 w-[22px] rounded-[3px]"
            style={{ background: bg, border: b }}
          />
          {t}
        </span>
      ))}
      <span>The glyph and border say it too; the type shows as icon and stripe.</span>
    </div>
  );
}
