/**
 * The small parts the Bench's shared pieces draw with (the research budgets grid, a workflow's step list, the eval and
 * file rows): caps labels, mono text, pills, panels, banners and buttons. Tailwind on the app's tokens
 * (styles/globals.css), so they read in light and dark alike; the same look as the new Bench's own parts.
 */

import type { ReactNode } from "react";

/** Button looks: 32 high (26 when `small`), radius 8, amber when primary. */
export function btnClass(kind: "primary" | "secondary" = "secondary", small = false): string {
  const size = small ? "h-[26px] px-[9px] text-[12px]" : "h-8 px-3 text-[13px]";
  const look =
    kind === "primary"
      ? "border-accent-amber-muted bg-accent-amber-muted font-semibold text-on-accent hover:border-accent-amber-dark hover:bg-accent-amber-dark"
      : "border-paper-parchment bg-paper-white font-medium text-ink-black hover:bg-paper-sand";
  return `inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border disabled:cursor-not-allowed disabled:border-dashed disabled:bg-transparent disabled:text-ink-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-amber ${size} ${look}`;
}

/** A field's look: a step lighter than the panel it sits in, amber focus ring. */
export const fieldClass =
  "rounded-md border border-paper-parchment bg-paper-white text-ink-black focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-accent-amber";

type PillTone = "plain" | "tint";

const PILL: Record<PillTone, string> = {
  plain: "border-paper-parchment bg-paper-white text-ink-dark",
  tint: "border-transparent bg-accent-amber/16 font-semibold text-accent-amber-dark",
};

export function Pill({
  tone = "plain",
  children,
  className = "",
}: {
  tone?: PillTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[12px] leading-[18px] ${PILL[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function Caps({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`text-[12px] font-semibold uppercase leading-4 tracking-[0.05em] text-ink-medium ${className}`}
    >
      {children}
    </div>
  );
}

export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <span className={`font-mono text-[12px] leading-[18px] text-ink-medium ${className}`}>
      {children}
    </span>
  );
}

/** A content key in plain words first, with its technical key small and muted beneath. */
export function NameAndKey({
  name,
  techKey,
  className = "",
}: {
  name: ReactNode;
  techKey: string;
  className?: string;
}) {
  return (
    <span data-testid="name-and-key" className={`inline-flex min-w-0 flex-col ${className}`}>
      <span className="text-ink-black">{name}</span>
      <Mono className="break-all text-[11px] leading-4">{techKey}</Mono>
    </span>
  );
}

export function Panel({
  children,
  className = "",
  ...rest
}: {
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
  "data-testid"?: string;
}) {
  return (
    <section
      {...rest}
      className={`box-border rounded-[10px] border border-paper-parchment bg-paper-white text-ink-black ${className}`}
    >
      {children}
    </section>
  );
}

/** Amber: a note. Red: something failed. */
export function Banner({
  tone,
  children,
  className = "",
  testId,
}: {
  tone: "amber" | "red";
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  const look =
    tone === "red"
      ? "border-semantic-error/40 bg-semantic-error/10 text-semantic-error"
      : "border-accent-amber/40 bg-accent-amber/16 text-accent-amber-dark";
  return (
    <div
      role={tone === "red" ? "alert" : "status"}
      data-testid={testId}
      className={`rounded-md border px-2.5 py-2 text-[12px] leading-[18px] ${look} ${className}`}
    >
      {children}
    </div>
  );
}
