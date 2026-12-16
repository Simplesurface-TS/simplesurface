/**
 * The new Bench's small parts: buttons, pills, check lines, the sticky Publish block and Versions. Tailwind on the
 * app's tokens; the few tints with no token are CSS variables in bench-next.css.
 */

import type { ReactNode } from "react";
import type { CheckLine, Checks, DiffPart } from "./types";

export const caps = "text-[12px] font-semibold uppercase tracking-[.05em] text-ink-medium";
export const mono = "font-mono text-[12px] leading-[1.4] text-ink-medium break-all";
export const linkClass =
  "cursor-pointer border-0 bg-transparent p-0 font-medium text-[var(--bn-teal)] no-underline hover:underline";
export const colClass =
  "flex min-h-0 flex-col overflow-auto rounded-lg border border-paper-parchment bg-block-bg";
export const colHead =
  "sticky top-0 z-[2] border-b border-paper-sand bg-block-bg px-[14px] pb-2.5 pt-3";
export const colPad = "px-4 py-[14px]";
/**
 * Headings carry `!` on weight, colour and family: the app's shared broadsheet.css sets h1–h6 to weight 400, ink-black
 * and the display face outside any layer, which beats Tailwind's utilities.
 */
export const edTitle = "m-0 font-display text-[18px] font-semibold! leading-[1.25]";
export const whereClass =
  "mb-3 mt-2.5 rounded-md border border-paper-sand bg-paper-white px-2.5 py-2 text-ink-dark";
/** A selected row in a list: amber tint with a bar on its left edge. */
export const rowOn = "bg-accent-amber/16 shadow-[inset_3px_0_0_var(--color-accent-amber-muted)]";

export function btnClass(
  o: { primary?: boolean; sm?: boolean; tall?: boolean; block?: boolean } = {}
): string {
  const size = o.sm ? "h-[26px] px-[9px] text-[12px]" : o.tall ? "h-9 px-3" : "h-8 px-3";
  const tone = o.primary
    ? "border-accent-amber-muted bg-accent-amber-muted font-semibold text-on-accent hover:border-accent-amber-dark hover:bg-accent-amber-dark"
    : "border-paper-parchment bg-paper-white font-medium text-ink-black hover:bg-paper-sand";
  return [
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border no-underline",
    size,
    tone,
    o.block ? "w-full" : "",
    "disabled:cursor-not-allowed disabled:border-dashed disabled:bg-transparent disabled:text-ink-light",
  ].join(" ");
}

type PillTone = "plain" | "draft" | "live" | "bad" | "new";

const PILL_TONE: Record<PillTone, string> = {
  plain: "border-paper-parchment bg-paper-white text-ink-dark",
  draft: "border-transparent bg-accent-amber/16 font-semibold text-[var(--bn-draft-ink)]",
  live: "border-transparent bg-[var(--bn-ok-tint)] font-semibold text-[var(--bn-ok-ink)]",
  bad: "border-transparent bg-[var(--bn-bad-tint)] font-semibold text-[var(--bn-bad-ink)]",
  new: "border-transparent bg-[var(--bn-teal-tint)] font-semibold text-[var(--bn-teal)]",
};

export function Pill({ tone = "plain", children }: { tone?: PillTone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[12px] leading-5 ${PILL_TONE[tone]}`}
    >
      {children}
    </span>
  );
}

/** The amber dot beside a key you have a draft of. */
export function DraftDot({ inline }: { inline?: boolean }) {
  return (
    <span
      title="You have a draft"
      className={`${inline ? "inline-block" : "inline-block flex-none"} h-[7px] w-[7px] rounded-full bg-accent-amber-muted`}
    />
  );
}

export function Switch(props: {
  id?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <input
      id={props.id}
      type="checkbox"
      className="bn-switch"
      disabled={props.disabled}
      checked={props.checked}
      onChange={(e) => props.onChange(e.target.checked)}
      aria-label={props.label}
    />
  );
}

/** A section of a right-hand column, with its small capitalised heading. */
export function Sec(props: {
  title?: ReactNode;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`border-t border-paper-sand px-4 py-3 first:border-t-0 ${props.className ?? ""}`}
    >
      {props.title ? (
        <h3
          className={`m-0 mb-2 flex items-center justify-between font-body! font-semibold! text-ink-medium! ${caps}`}
        >
          <span>{props.title}</span>
          {props.aside ? (
            <span className="font-normal normal-case tracking-normal">{props.aside}</span>
          ) : null}
        </h3>
      ) : null}
      {props.children}
    </div>
  );
}

function Mark({ ok, warn }: { ok: boolean; warn?: boolean }) {
  const tone = !ok
    ? "bg-semantic-error text-white"
    : warn
      ? "bg-accent-amber/16 text-[var(--bn-draft-ink)]"
      : "bg-[var(--bn-ok-tint)] text-semantic-success";
  return (
    <span
      aria-label={!ok ? "Fails" : warn ? "Warning" : "Passes"}
      className={`mt-px inline-flex h-[18px] w-[18px] flex-none items-center justify-center rounded-full text-[12px] font-bold ${tone}`}
    >
      {!ok ? "✕" : warn ? "!" : "✓"}
    </span>
  );
}

export function CheckRow({ line }: { line: CheckLine }) {
  return (
    <div className="flex items-start gap-2 py-1">
      <Mark ok={line.ok} {...(line.warn ? { warn: true } : {})} />
      <span className="min-w-0 flex-1">
        {line.score ? (
          <span className="flex items-baseline gap-[14px]">
            <span>{line.text}</span>
            <b className="font-display text-[20px] font-semibold leading-none">
              {line.score.draft}
            </b>
            <span className="text-[12px] text-ink-medium">live {line.score.live}</span>
          </span>
        ) : line.ok ? (
          line.text
        ) : (
          <b>{line.text}</b>
        )}
        {line.id ? <span className={`block ${mono}`}>{line.id}</span> : null}
      </span>
    </div>
  );
}

export function ChecksSection({
  checks,
  onRunAgain,
  busy = false,
}: {
  checks: Checks;
  /** "Run again" beside the time, when the checks can be run again. */
  onRunAgain?: () => void;
  busy?: boolean;
}) {
  return (
    <Sec
      title="Checks"
      aside={
        <>
          {checks.ranAt ? `ran ${checks.ranAt}` : null}
          {checks.runAgain && onRunAgain ? (
            <>
              {checks.ranAt ? " · " : null}
              <button type="button" className={linkClass} disabled={busy} onClick={onRunAgain}>
                {busy ? "Running…" : "Run again"}
              </button>
            </>
          ) : null}
        </>
      }
    >
      {checks.groups.map((g, i) => (
        <div key={i}>
          {g.heading ? (
            <div className={`text-[12px] text-ink-medium ${i === 0 ? "mb-0.5" : "mb-0.5 mt-2"}`}>
              {g.heading}
            </div>
          ) : null}
          {g.lines.map((l, j) => (
            <CheckRow key={`${l.id ?? l.text}-${j}`} line={l} />
          ))}
        </div>
      ))}
    </Sec>
  );
}

export function Diff({ parts }: { parts: DiffPart[] }) {
  return (
    <div
      data-testid="bn-diff"
      className="rounded-md border border-paper-sand bg-[var(--bn-field)] px-2.5 py-2 text-[12.5px] leading-[1.55]"
    >
      {parts.map((p, i) =>
        p.kind === "break" ? (
          <br key={i} />
        ) : p.kind === "add" ? (
          <span key={i} className="bg-[var(--bn-ok-tint)] text-[var(--bn-ok-ink)]">
            {p.text}
          </span>
        ) : p.kind === "del" ? (
          <span key={i} className="bg-[var(--bn-bad-tint)] text-[var(--bn-bad-ink)] line-through">
            {p.text}
          </span>
        ) : p.kind === "ctx" ? (
          <span key={i} className="text-ink-medium">
            {p.text}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        )
      )}
    </div>
  );
}

const whyClass = "mt-1.5 text-[12px] text-ink-medium";
const reasonClass = "mt-1.5 text-[12px] text-[var(--bn-bad-ink)]";

export const NO_PUBLISH_LINE = "You can't publish from this account.";

/**
 * Publish, pinned to the bottom of its column: shut, with the reason, while something blocks it. Without the publish
 * permission, one muted line and nothing else.
 */
export function PublishBlock(props: {
  canPublish: boolean;
  blockedReason?: string | null;
  onPublish?: () => void;
  footer?: string;
}) {
  const { canPublish, blockedReason } = props;
  return (
    <div className="sticky bottom-0 z-[1] flex flex-col gap-0.5 border-t-0 bg-block-bg px-4 py-3 shadow-[0_-1px_0_var(--color-paper-sand)]">
      {canPublish ? (
        <>
          <button
            type="button"
            className={btnClass({ primary: true, tall: true, block: true })}
            disabled={Boolean(blockedReason)}
            onClick={props.onPublish}
          >
            Publish to live
          </button>
          {blockedReason ? (
            <div className={reasonClass}>{blockedReason}</div>
          ) : (
            <div className={whyClass}>
              Goes live for everyone at once. You can roll it back from Versions.
            </div>
          )}
          {props.footer ? <div className={whyClass}>{props.footer}</div> : null}
        </>
      ) : (
        <div className="text-[12px] text-ink-medium">{NO_PUBLISH_LINE}</div>
      )}
    </div>
  );
}
