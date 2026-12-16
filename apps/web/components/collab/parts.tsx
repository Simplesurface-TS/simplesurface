"use client";

/**
 * Collaboration V1 (K1): the small pieces every collaboration element shares. Tokens only (styles/globals.css @theme);
 * every element carries a `collab-` test id, so one sweep proves the switch-off screens have none.
 */

import type { ReactNode } from "react";
import { cn } from "@simplesurface/ui";
import { useCollabStore } from "@/lib/collab/store";
import { accentFor, type CollabT } from "@/lib/collab/use-collab";

/**
 * Top bar B: two letters, so two people who share a first name differ ("Joshua Soans" JS, "Joshua Abraham" JA). First
 * and last word's first letters; one word gives its first two letters; a single character stays one.
 */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const first = [...words[0]!];
  const two =
    words.length > 1
      ? `${first[0]}${[...words[words.length - 1]!][0]}`
      : first.slice(0, 2).join("");
  return two.toUpperCase();
}

export function CollabAvatar({
  id,
  name,
  size = "md",
  online,
  dim,
  className,
}: {
  id: string;
  name: string;
  size?: "sm" | "md";
  /** Shows the green "here now" dot. */
  online?: boolean;
  dim?: boolean;
  className?: string;
}) {
  const a = id === "moe" ? { bg: "bg-accent-amber-muted", ink: "text-on-accent" } : accentFor(id);
  return (
    <span
      data-testid="collab-avatar"
      data-person={id}
      aria-hidden
      className={cn(
        "relative inline-flex flex-none items-center justify-center rounded-full font-semibold leading-none",
        size === "sm"
          ? "h-[18px] w-[18px] text-[8px]"
          : "h-6 w-6 border-2 border-paper-white text-[10px]",
        a.bg,
        a.ink,
        dim && "opacity-45",
        className
      )}
    >
      {initialsOf(name)}
      {online ? (
        <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border-2 border-paper-white bg-semantic-success" />
      ) : null}
    </span>
  );
}

export function CollabPill({
  tone,
  children,
  testId,
}: {
  tone: "mine" | "shared" | "view" | "invited";
  children: ReactNode;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId ?? "collab-pill"}
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full px-2 text-[11.5px] leading-5",
        tone === "mine" && "bg-paper-sand text-ink-medium",
        tone === "shared" && "bg-kind-explore/15 font-semibold text-kind-explore",
        tone === "view" && "bg-semantic-info/15 font-semibold text-semantic-info",
        tone === "invited" && "bg-paper-sand font-semibold text-ink-medium"
      )}
    >
      {children}
    </span>
  );
}

export function CollabSwitch({
  checked,
  onChange,
  label,
  testId,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId ?? "collab-switch"}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-[17px] w-[30px] flex-none cursor-pointer rounded-full transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40",
        checked ? "bg-accent-teal-dark" : "bg-paper-parchment"
      )}
    >
      <span
        className={cn(
          "absolute top-[2px] h-[13px] w-[13px] rounded-full bg-white shadow-elevation-1 transition-[left] duration-fast",
          checked ? "left-[15px]" : "left-[2px]"
        )}
      />
    </button>
  );
}

/**
 * The one Can view line, shown once (dismissible) wherever the viewer can only view. `viewing` is the caller's real
 * role (Team, check-out).
 */
export function CanViewLine({ t, viewing }: { t: CollabT; viewing: boolean }) {
  const s = useCollabStore();
  if (!viewing || s.viewLineDismissed) return null;
  return (
    <div
      data-testid="collab-can-view-line"
      className="flex items-center gap-2 bg-semantic-info/15 px-3.5 py-2 text-[12.5px] font-semibold text-semantic-info"
    >
      <span className="min-w-0 flex-1">{t("can_view")}</span>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={s.dismissViewLine}
        className="flex h-6 w-6 flex-none cursor-pointer items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand"
      >
        ×
      </button>
    </div>
  );
}
