"use client";

/**
 * Home v3 chips: under Home's box, and in a workspace's empty document panel ("Ask Moe"). Every chip fills Moe's box
 * and sends nothing. On Home, a chip about one of the analyst's recent workspaces (it carries `workspaceId`) opens that
 * workspace first: it shows its action as written ("Continue research on …") and an arrow, with no kind word in front,
 * and waits (disabled) until the workspace list is in (`holdWorkspaceChips`). A `continue` chip shows no kind word
 * either ("Continue · Continue …" says it twice); any other chip shows "<Kind> · <text>".
 *
 * Walk bug 11 — after a refresh a new, wider chip used to land where the refresh button had been, so a second
 * click filled the box by accident. The refresh button now sits BEFORE the prompt chips (only the chips after
 * it change width, so it never moves), and a pick within PICK_GUARD_MS of a refresh or of the chips changing
 * is ignored.
 */

import { useEffect, useRef } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  Compass,
  FileText,
  History,
  Loader2,
  Presentation,
  RefreshCw,
  Sheet,
  type LucideIcon,
} from "lucide-react";
import {
  HOME_COPY,
  PROMPT_KIND_LABEL,
  type PromptChip,
  type PromptKind,
} from "@/lib/home/home-copy";

/** A pick this soon after a refresh (or after the chips changed) is taken as the second half of a double click. */
export const PICK_GUARD_MS = 400;

/** Placeholder chip widths: about what a prompt chip takes, so nothing jumps when the real ones arrive. */
const PLACEHOLDER_WIDTHS = [236, 204, 252];

const KIND_ICON: Record<PromptKind, { Icon: LucideIcon; tone: string }> = {
  continue: { Icon: History, tone: "text-kind-explore" },
  explore: { Icon: Compass, tone: "text-kind-explore" },
  compare: { Icon: ArrowLeftRight, tone: "text-kind-compare" },
  sources: { Icon: BookOpen, tone: "text-kind-sources" },
  slides: { Icon: Presentation, tone: "text-kind-slides" },
  spreadsheet: { Icon: Sheet, tone: "text-kind-sheet" },
  document: { Icon: FileText, tone: "text-kind-doc" },
};

const chipCls =
  "inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-paper-parchment bg-paper-white px-3.5 text-[13px] text-ink-medium transition-colors hover:border-ink-light hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40";

export function HomeChips({
  promptChips,
  onPick,
  onMore,
  refreshing = false,
  loadingCount = 0,
  notice = null,
  firstVisit,
  holdWorkspaceChips = false,
  className = "mt-3",
}: {
  promptChips: readonly PromptChip[];
  onPick: (chip: PromptChip) => void;
  onMore: () => void;
  /** A refresh is on its way: the button spins and ignores further presses. */
  refreshing?: boolean;
  /**
   * The engine's first answer is on its way: this many placeholder chips (same size and shape, a quiet
   * shimmer) stand where the prompt chips will be, and refresh waits.
   */
  loadingCount?: number;
  /** A quiet line after the chips for a moment (a refresh that brought nothing new). */
  notice?: string | null;
  firstVisit?: boolean;
  /** Home, before the workspace list is in: a chip that opens a workspace shows but cannot be picked yet. */
  holdWorkspaceChips?: boolean;
  className?: string;
}) {
  // Time of the last refresh press or change of chips; a pick inside the guard window is ignored.
  const guardFromRef = useRef(0);
  const chipKey = promptChips.map((c) => c.text).join("\n");
  const seenKeyRef = useRef(chipKey);
  useEffect(() => {
    if (seenKeyRef.current === chipKey) return;
    seenKeyRef.current = chipKey;
    guardFromRef.current = Date.now();
  }, [chipKey]);

  const pick = (chip: PromptChip) => {
    if (Date.now() - guardFromRef.current < PICK_GUARD_MS) return;
    onPick(chip);
  };

  const more = (
    <button
      type="button"
      onClick={() => {
        guardFromRef.current = Date.now();
        if (!refreshing && loadingCount === 0) onMore();
      }}
      aria-label={HOME_COPY.morePrompts}
      aria-busy={refreshing || loadingCount > 0 || undefined}
      title={HOME_COPY.morePrompts}
      className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-light transition-colors hover:bg-paper-sand/70 hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
      data-testid="home-more-prompts"
    >
      {refreshing ? (
        <Loader2 size={14} className="animate-spin" aria-hidden />
      ) : (
        <RefreshCw size={14} aria-hidden />
      )}
    </button>
  );
  return (
    <div
      role="group"
      aria-label={HOME_COPY.promptsGroup}
      className={`${className} flex flex-wrap items-center gap-2`}
      data-testid="home-chips"
      data-first-visit={firstVisit}
    >
      {loadingCount > 0 ? (
        <span className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {more}
          {Array.from({ length: loadingCount }, (_, i) => (
            <span
              key={i}
              aria-hidden
              data-testid="home-prompt-chip-placeholder"
              className="inline-flex h-8 animate-pulse rounded-full border border-paper-parchment bg-paper-sand/50 motion-reduce:animate-none"
              style={{ width: PLACEHOLDER_WIDTHS[i % PLACEHOLDER_WIDTHS.length] }}
            />
          ))}
        </span>
      ) : null}
      {(loadingCount > 0 ? [] : promptChips).map((c, i) => {
        const { Icon, tone } = KIND_ICON[c.kind];
        const held = holdWorkspaceChips && Boolean(c.workspaceId);
        const chip = (
          <button
            key={`${i}-${c.text}`}
            type="button"
            onClick={() => pick(c)}
            title={c.fill}
            className={`${chipCls} disabled:cursor-wait disabled:opacity-60`}
            disabled={held}
            aria-busy={held || undefined}
            data-testid="home-prompt-chip"
            data-opens-workspace={c.workspaceId ? "true" : undefined}
          >
            <Icon size={14} className={`shrink-0 ${tone}`} aria-hidden />
            {c.workspaceId || c.kind === "continue" ? (
              <>
                <span className="truncate text-ink-dark">{c.text}</span>
                {c.workspaceId ? (
                  <ArrowRight size={13} className="shrink-0 text-ink-light" aria-hidden />
                ) : null}
              </>
            ) : (
              <>
                <span className="shrink-0 text-ink-dark">{PROMPT_KIND_LABEL[c.kind]}</span>
                <span aria-hidden className="text-ink-light">
                  ·
                </span>
                <span className="truncate">{c.text}</span>
              </>
            )}
          </button>
        );
        // Walk P5 — the refresh button rides with the first prompt chip, so on a phone it never sits on a line
        // alone; walk bug 11 — and before it, so a refresh never moves it.
        if (i > 0) return chip;
        return (
          <span key={`${i}-${c.text}`} className="flex min-w-0 max-w-full items-center gap-2">
            {more}
            {chip}
          </span>
        );
      })}
      {promptChips.length === 0 && loadingCount === 0 ? more : null}
      {notice ? (
        <span role="status" className="text-[12px] text-ink-medium" data-testid="home-chips-notice">
          {notice}
        </span>
      ) : null}
    </div>
  );
}
