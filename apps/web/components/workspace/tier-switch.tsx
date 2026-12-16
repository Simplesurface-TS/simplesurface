"use client";

/**
 * The chat's tier switch: `$` (everyday) and `$$` (in-depth), two radio segments in the composer's strip. Hovering,
 * focusing or tapping a segment shows what that tier is: its plain name, the models it uses, what it costs and how
 * fast it is, all read from GET /moe/tiers. Locked while an answer is running.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { MOE_TIERS, TIER_MARKS, fetchTierInfo, type MoeTier, type TierInfo } from "@/lib/moe-tier";

export const TIER_LOCKED_HINT = "Switch after this answer finishes";

interface TierSwitchProps {
  value: MoeTier;
  onChange: (tier: MoeTier) => void;
  /** An answer is running: the switch is locked. */
  disabled?: boolean;
}

export function TierSwitch({ value, onChange, disabled = false }: TierSwitchProps) {
  const [info, setInfo] = useState<TierInfo[]>([]);
  const [shown, setShown] = useState<MoeTier | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const refs = useRef<Record<MoeTier, HTMLButtonElement | null>>({ casual: null, serious: null });
  const popId = useId();

  useEffect(() => {
    let live = true;
    void fetchTierInfo().then((t) => {
      if (live) setInfo(t);
    });
    return () => {
      live = false;
    };
  }, []);

  // A tap or click outside closes the details (touch has no mouse-leave).
  useEffect(() => {
    if (!shown) return;
    const away = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setShown(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [shown]);

  const pick = useCallback(
    (tier: MoeTier) => {
      if (disabled) return;
      if (tier !== value) onChange(tier);
    },
    [disabled, onChange, value]
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && shown) {
      setShown(null);
      return;
    }
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) return;
    // Two segments: any arrow goes to the other one.
    const next = MOE_TIERS[(MOE_TIERS.indexOf(value) + 1) % MOE_TIERS.length]!;
    e.preventDefault();
    pick(next);
    refs.current[next]?.focus();
  };

  const details = info.find((t) => t.id === shown);

  return (
    <div
      ref={rootRef}
      role="presentation"
      className="relative"
      title={disabled ? TIER_LOCKED_HINT : undefined}
      onKeyDown={onKeyDown}
    >
      <div
        role="radiogroup"
        aria-label="Research depth"
        aria-disabled={disabled || undefined}
        data-testid="moe-tier-switch"
        className="inline-flex h-6 items-stretch overflow-hidden rounded-md border border-paper-sand text-[11px] font-medium"
      >
        {MOE_TIERS.map((tier) => {
          const on = tier === value;
          const label = info.find((t) => t.id === tier)?.label;
          return (
            <button
              key={tier}
              ref={(el) => {
                refs.current[tier] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={label ? `${TIER_MARKS[tier]} ${label}` : TIER_MARKS[tier]}
              aria-describedby={shown === tier ? popId : undefined}
              aria-disabled={disabled || undefined}
              tabIndex={on ? 0 : -1}
              data-testid={`moe-tier-${tier}`}
              onClick={() => {
                pick(tier);
                setShown(tier);
              }}
              onMouseEnter={() => setShown(tier)}
              onMouseLeave={() => setShown((s) => (s === tier ? null : s))}
              onFocus={() => setShown(tier)}
              onBlur={() => setShown((s) => (s === tier ? null : s))}
              className={`min-w-6 px-1.5 transition-colors duration-fast focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-amber ${
                disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer"
              } ${
                on
                  ? "bg-accent-amber/20 text-accent-amber-dark"
                  : "text-ink-light hover:bg-paper-sand hover:text-ink-dark"
              }`}
            >
              {TIER_MARKS[tier]}
            </button>
          );
        })}
      </div>
      {disabled && (
        <span className="sr-only" data-testid="moe-tier-locked">
          {TIER_LOCKED_HINT}
        </span>
      )}
      {details && (
        <div
          id={popId}
          role="tooltip"
          data-testid="moe-tier-details"
          className="absolute bottom-full right-0 z-50 mb-2 w-72 rounded-lg border border-paper-sand bg-paper-cream p-3 text-left text-[12px] leading-snug text-ink-dark shadow-lg"
        >
          <p className="text-[13px] font-semibold text-ink-black">
            {TIER_MARKS[details.id]} {details.label}
          </p>
          <ul className="mt-1.5 space-y-0.5">
            {details.models.map((m) => (
              <li key={m.role}>
                <span className="text-ink-light">{m.role}: </span>
                {m.name}
              </li>
            ))}
          </ul>
          <p className="mt-2">{details.cost}</p>
          <p>{details.speed}</p>
        </div>
      )}
    </div>
  );
}
