/**
 * The bench's small parts, copied from the spec's Tokens board: icons, pills, buttons, caps labels, sections, the
 * node type swatch, slot kind chips and fence badges, banners, segmented groups. Colours come from the tokens on
 * .moe-bench (map.css). Text never under 12 px.
 */

import type { ReactNode } from "react";
import type { MoeNodeType, MoeSlot } from "@simplesurface/shared";

import { TERM_HINTS } from "./bench-help";

// ---------------------------------------------------------------------------
// Icons (24 × 24 strokes)
// ---------------------------------------------------------------------------

const ICON_PATHS = {
  model: (
    <>
      <rect x="5" y="5" width="14" height="14" rx="2" />
      <path d="M9 1.5v3.5M15 1.5v3.5M9 19v3.5M15 19v3.5M1.5 9H5M1.5 15H5M19 9h3.5M19 15h3.5" />
    </>
  ),
  code: (
    <>
      <path d="M9 7l-5 5 5 5" />
      <path d="M15 7l5 5-5 5" />
    </>
  ),
  tool: (
    <>
      <path d="M9 3v5M15 3v5" />
      <path d="M6 8h12v3a6 6 0 0 1-12 0z" />
      <path d="M12 17v4" />
    </>
  ),
  skill: (
    <>
      <path d="M14 3H6v18h12V7z" />
      <path d="M14 3v4h4" />
      <path d="M9 12h6M9 16h6" />
    </>
  ),
  output: <path d="M4 5h16v11H9l-5 4z" />,
  other: (
    <>
      <circle cx="5" cy="12" r="2.5" />
      <circle cx="19" cy="5" r="2.5" />
      <circle cx="19" cy="19" r="2.5" />
      <path d="M7.5 12H12M12 12l4.8-6M12 12l4.8 6" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  half: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4v16" />
    </>
  ),
  x: <path d="M6 6l12 12M18 6L6 18" />,
  play: <path d="M7 5l11 7-11 7z" />,
  pause: <path d="M7 5h3v14H7zM14 5h3v14h-3z" />,
  chev: <path d="M6 9l6 6 6-6" />,
  chevR: <path d="M9 6l6 6-6 6" />,
  shield: (
    <>
      <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  dock: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </>
  ),
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function Icon({
  name,
  size = 14,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={className}
      style={{
        flex: "none",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.8,
        strokeLinecap: "round",
        strokeLinejoin: "round",
      }}
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Node types
// ---------------------------------------------------------------------------

/** The six node types' looks (Tokens §1): stripe, fill, border, icon ink. The map draws them from CSS variables. */
export const TYPE_STYLE: Record<
  MoeNodeType,
  { name: string; stripe: string; fill: string; border: string; ink: string }
> = {
  model: { name: "Model", stripe: "#23307A", fill: "#ECEEFB", border: "#9AA3D6", ink: "#23307A" },
  code: { name: "Code", stripe: "#9AA2AD", fill: "#F7F8FA", border: "#C3CAD4", ink: "#4F5966" },
  tool: { name: "Tool", stripe: "#2F7FB0", fill: "#EAF4FA", border: "#9CC6E0", ink: "#1F6A97" },
  skill: { name: "Skill", stripe: "#C9B3EA", fill: "#FFFFFF", border: "#D8CBEB", ink: "#6E4FA0" },
  output: { name: "Output", stripe: "#D27A93", fill: "#FCF0F4", border: "#E3A7B9", ink: "#A1415E" },
  other: { name: "Other", stripe: "#3F4957", fill: "#E4E7EC", border: "#8A93A0", ink: "#3F4957" },
};

export const TYPE_ORDER: readonly MoeNodeType[] = [
  "model",
  "code",
  "tool",
  "skill",
  "output",
  "other",
];

export function TypeSwatch({
  type,
  w = 26,
  h = 20,
}: {
  type: MoeNodeType;
  w?: number;
  h?: number;
}) {
  const s = TYPE_STYLE[type];
  return (
    <span
      aria-hidden="true"
      className="inline-flex flex-none items-center justify-center rounded"
      style={{
        width: w,
        height: h,
        boxSizing: "border-box",
        background: s.fill,
        border: `1px solid ${s.border}`,
        borderTop: `4px solid ${s.stripe}`,
        color: s.ink,
      }}
    >
      <Icon name={type} size={11} />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Pills, buttons, labels
// ---------------------------------------------------------------------------

export type PillTone = "plain" | "ran" | "running" | "failed" | "teal" | "tint" | "red";

const PILL: Record<PillTone, string> = {
  plain: "border border-[var(--bench-line)] text-[var(--bench-ink-2)]",
  ran: "bg-[var(--bench-green-bg)] font-semibold text-[var(--bench-green-ink)]",
  running: "bg-[var(--bench-amber-bg)] font-semibold text-[var(--bench-amber-ink)]",
  failed: "bg-[var(--bench-red)] font-semibold text-white",
  red: "bg-[var(--bench-red-bg)] font-semibold text-[var(--bench-red-ink)]",
  teal: "bg-[var(--bench-accent)] font-semibold text-white",
  tint: "bg-[var(--bench-accent-tint)] font-semibold text-[var(--bench-accent-ink)]",
};

export function Pill({
  tone = "plain",
  children,
  className = "",
  ...rest
}: {
  tone?: PillTone;
  children: ReactNode;
  className?: string;
  "data-testid"?: string;
  title?: string;
}) {
  return (
    <span
      {...rest}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-px text-xs leading-[18px] ${PILL[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

/** Button looks (Tokens §4): 32 high, radius 6; `small` is the inspector's 26. */
export function btnClass(kind: "primary" | "secondary" = "secondary", small = false): string {
  const size = small ? "h-[26px] px-2 text-xs" : "h-8 px-3 text-[13px]";
  const look =
    kind === "primary"
      ? "border border-[var(--bench-accent)] bg-[var(--bench-accent)] text-white hover:bg-[var(--bench-accent-ink)]"
      : "border border-[var(--bench-tile-line)] bg-white text-[var(--bench-ink)] hover:bg-[var(--bench-ground)]";
  return `inline-flex items-center gap-1.5 whitespace-nowrap rounded-md font-medium disabled:cursor-not-allowed disabled:border-dashed disabled:bg-transparent disabled:text-[var(--bench-ink-3)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bench-accent)] ${size} ${look}`;
}

/** A segmented group's button (type filter, lens bar, mode): white and raised when on. */
export function segClass(on: boolean): string {
  return `inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-md border-0 px-2.5 text-[13px] focus-visible:outline-2 focus-visible:outline-[var(--bench-accent)] ${
    on
      ? "bg-white font-semibold text-[var(--bench-accent)] shadow-[0_1px_2px_rgba(20,26,35,0.12)]"
      : "bg-transparent text-[var(--bench-ink-2)] hover:text-[var(--bench-ink)]"
  }`;
}

export function Seg({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-none flex-nowrap gap-0.5 rounded-lg bg-[var(--bench-seg)] p-[3px]"
    >
      {children}
    </div>
  );
}

export function Caps({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`text-xs font-semibold uppercase leading-4 tracking-[0.05em] text-[var(--bench-ink-3)] ${className}`}
    >
      {children}
    </div>
  );
}

export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <span className={`font-mono text-xs leading-[18px] text-[var(--bench-ink-3)] ${className}`}>
      {children}
    </span>
  );
}

/**
 * A content key or node in plain words first, with its technical key small and muted beneath (the ease pass: the CEO
 * reads the name; we and the coding agent read the key).
 */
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
      <span className="text-[var(--bench-ink)]">{name}</span>
      <Mono className="break-all text-[11px] leading-4">{techKey}</Mono>
    </span>
  );
}

/** A section of the inspector: caps title, something on the right, a top rule. */
export function Section({
  title,
  right,
  children,
  testId,
}: {
  title: string;
  right?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className="flex flex-col gap-1.5 border-t border-[var(--bench-line)] pt-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <Caps>{title}</Caps>
        {right ?? null}
      </div>
      {children}
    </div>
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
      className={`box-border rounded-[10px] border border-[var(--bench-line)] bg-white ${className}`}
    >
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Slots
// ---------------------------------------------------------------------------

const KIND: Record<string, [string, string, string]> = {
  code: ["#E8ECF3", "#2B3A55", "Code"],
  prompt: ["#E2F0EF", "#0A5050", "Prompt"],
  skill: ["#F1EAFB", "#5B3F8C", "Skill"],
  copy: ["#F3ECE0", "#6B4A12", "Copy"],
  config: ["#ECE8F4", "#46356E", "Config"],
};

export function KindChip({ kind }: { kind: string }) {
  const [bg, fg, name] = KIND[kind] ?? ["#F1F3F6", "#3F4957", kind];
  return (
    <span
      className="inline-flex whitespace-nowrap rounded px-[7px] text-xs font-semibold leading-[18px]"
      style={{ background: bg, color: fg }}
    >
      {name}
    </span>
  );
}

const FENCE_WORDS: Record<string, string> = {
  content: "Editable",
  scaffold: "Engine code",
  sandboxed: "Editable code",
};
const FENCE_HINTS: Record<string, string> = {
  content: TERM_HINTS.liveContent,
  scaffold: TERM_HINTS.engineCode,
  sandboxed: TERM_HINTS.sandboxedCode,
};

/**
 * The slot's fence as its badge, in plain words (the fence ids stay): content → Editable, scaffold → Engine code,
 * sandboxed → Editable code; the tooltip says what each means.
 */
export function FenceBadge({ fence }: { fence: MoeSlot["fence"] | string | undefined }) {
  const words = fence ? FENCE_WORDS[fence] : undefined;
  if (!words) return null;
  const look =
    fence === "content"
      ? "bg-[var(--bench-accent-tint)] text-[var(--bench-accent-ink)]"
      : fence === "sandboxed"
        ? "border border-[var(--bench-accent)] text-[var(--bench-accent-ink)]"
        : "border border-[var(--bench-tile-line)] text-[var(--bench-ink-3)]";
  return (
    <span
      data-testid="slot-fence"
      data-fence={fence}
      title={FENCE_HINTS[fence!]}
      className={`whitespace-nowrap rounded-full px-1.5 text-xs leading-4 ${look}`}
    >
      {words}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Banners and notes
// ---------------------------------------------------------------------------

/** Amber: still being recorded, tracing off, a review note. Red: a route error or a failed step. */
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
      ? "border-[var(--bench-red-line)] bg-[var(--bench-red-bg)] text-[var(--bench-red-ink)]"
      : "border-[var(--bench-amber-line)] bg-[var(--bench-amber-bg)] text-[var(--bench-amber-ink)]";
  return (
    <div
      role={tone === "red" ? "alert" : "status"}
      data-testid={testId}
      className={`rounded-md border px-2.5 py-2 text-xs leading-[18px] ${look} ${className}`}
    >
      {children}
    </div>
  );
}

/** What the contract does not carry yet: shown where the part would be, never as a working control. */
export function NeedsApi({ n, children }: { n?: string; children: ReactNode }) {
  return (
    <div
      data-testid="needs-api"
      className="flex items-center gap-2 text-xs leading-[17px] text-[var(--bench-ink-3)]"
    >
      <span className="flex-none rounded bg-[var(--bench-amber-bg)] px-1.5 font-semibold leading-[18px] text-[var(--bench-amber-ink)]">
        {`NEEDS API${n ? ` ${n}` : ""}`}
      </span>
      <span>{children}</span>
    </div>
  );
}
