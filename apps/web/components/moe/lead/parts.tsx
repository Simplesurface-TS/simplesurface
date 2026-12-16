"use client";

import { DOT_CLASS, LINK, LINK_PICKED } from "./styles";

export function Dot() {
  return (
    <span aria-hidden className={DOT_CLASS}>
      ·
    </span>
  );
}

export interface Choice {
  id: string;
  text: string;
  onPick: () => void;
  /** This one choice cannot be picked now (the others still can). */
  disabled?: boolean;
}

/**
 * Answers to one question, as text links on one line (contract §8.1: no pills anywhere). `chosen` marks the one
 * picked: ink-dark, no underline, ✓.
 */
export function Choices({
  label,
  testId,
  choices,
  chosen,
  disabled,
}: {
  label: string;
  testId: string;
  choices: Choice[];
  chosen?: string | null;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-baseline gap-y-1">
      {choices.map((c, i) => {
        const picked = chosen !== undefined && chosen === c.id;
        return (
          <span key={c.id} className="inline-flex items-baseline">
            {i > 0 ? <Dot /> : null}
            <button
              type="button"
              data-testid={`${testId}-${c.id}`}
              aria-pressed={chosen === undefined ? undefined : picked}
              disabled={disabled || c.disabled}
              onClick={c.onPick}
              className={picked ? LINK_PICKED : LINK}
            >
              {picked ? (
                <span aria-hidden className="mr-1">
                  ✓
                </span>
              ) : null}
              {c.text}
            </button>
          </span>
        );
      })}
    </div>
  );
}
