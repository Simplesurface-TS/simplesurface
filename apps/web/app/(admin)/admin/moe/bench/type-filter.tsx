"use client";

/**
 * "Highlight a type": All, then the six types with their stripe, icon and count. One type at a time; picking it again
 * (or All) clears it. The rest fade on the map. Tidy and Guides sit at the right end of the same bar.
 */

import type { MoeNodeType } from "@simplesurface/shared";

import { Caps, Icon, Seg, TYPE_ORDER, TYPE_STYLE, segClass } from "./bench-ui";

export function TypeFilter({
  counts,
  total,
  type,
  onType,
  children,
}: {
  counts: Readonly<Record<MoeNodeType, number>>;
  total: number;
  type: MoeNodeType | null;
  onType: (type: MoeNodeType | null) => void;
  /** The map's own tools (Tidy, Guides), at the right end. */
  children?: React.ReactNode;
}) {
  return (
    <div
      data-testid="type-filter"
      style={{ scrollbarWidth: "none" }}
      className="flex flex-nowrap items-center gap-2.5 overflow-x-auto whitespace-nowrap border-b border-[var(--bench-line)] px-4 py-2"
    >
      <Caps>Highlight a type</Caps>
      <Seg label="Highlight a type">
        <button
          type="button"
          aria-pressed={type === null}
          className={segClass(type === null)}
          onClick={() => onType(null)}
        >
          All
          <span className="text-xs font-medium text-[var(--bench-ink-3)]">{total}</span>
        </button>
        {TYPE_ORDER.map((t) => {
          const s = TYPE_STYLE[t];
          const on = type === t;
          return (
            <button
              key={t}
              type="button"
              aria-pressed={on}
              className={`${segClass(on)} ${on ? "text-[var(--bench-ink)]" : ""}`}
              style={
                on
                  ? { boxShadow: `0 1px 2px rgba(20,26,35,0.14), inset 0 0 0 1.5px ${s.ink}` }
                  : undefined
              }
              onClick={() => onType(on ? null : t)}
            >
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 rounded-sm"
                style={{ background: s.stripe }}
              />
              <span style={{ color: s.ink }}>
                <Icon name={t} size={14} />
              </span>
              {s.name}
              <span className="text-xs font-medium text-[var(--bench-ink-3)]">
                {counts[t] ?? 0}
              </span>
            </button>
          );
        })}
      </Seg>
      <span className="text-xs text-[var(--bench-ink-3)]">
        {type ? "The rest fade." : "Pick a type to fade the rest."}
      </span>
      <div className="ml-auto flex items-center gap-2">{children}</div>
    </div>
  );
}
