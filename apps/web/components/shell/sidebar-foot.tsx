"use client";

/**
 * The foot of the left panel (12 Nov, decluttering the top bar): Help · Send feedback · the light/dark switch, one
 * quiet row. In a workspace these are not in the top bar or the account menu (app-header.tsx); the left panel is the
 * drawer on a phone, so they are reachable there too. Folded to its rail, the three stack as icons.
 *
 * Help opens the help pages in a new tab (nothing in progress is left behind); Send feedback opens the one feedback
 * dialog with the open workspace and its current chat (lib/comms.ts).
 */

import type { ReactNode } from "react";
import { MessageSquare, Moon, Sun } from "lucide-react";
import { HelpIcon, helpHref } from "@/components/help/help-link";
import { FEEDBACK_COPY, openFeedback } from "@/lib/comms";
import { SIDEBAR_COPY } from "@/lib/home/home-copy";
import { useWorkspaceStore } from "@/lib/workspace-store";

const icon =
  "w-7 h-7 flex items-center justify-center rounded-md text-ink-light hover:bg-paper-sand hover:text-ink-dark transition-colors duration-fast cursor-pointer";
const word =
  "shrink-0 whitespace-nowrap rounded-sm text-[12px] text-ink-medium hover:text-ink-dark hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30";

function ThemeSwitch() {
  const darkMode = useWorkspaceStore((s) => s.darkMode);
  const toggleDarkMode = useWorkspaceStore((s) => s.toggleDarkMode);
  const label = darkMode ? SIDEBAR_COPY.toLight : SIDEBAR_COPY.toDark;
  return (
    <button
      type="button"
      onClick={toggleDarkMode}
      aria-label={label}
      title={label}
      data-testid="sidebar-foot-theme"
      className={icon}
    >
      {darkMode ? <Sun size={14} aria-hidden /> : <Moon size={14} aria-hidden />}
    </button>
  );
}

/** The open panel's row: the two words on the left; the light/dark switch, then `trailing` (the bin), on the right. */
export function SidebarFootRow({ trailing }: { trailing?: ReactNode }) {
  return (
    // Fits the panel's narrowest (200px) on one line: tight gaps, words that never wrap.
    <div data-testid="sidebar-foot-row" className="flex h-9 items-center gap-0.5 px-3">
      <a
        href={helpHref()}
        target="_blank"
        rel="noopener"
        data-testid="sidebar-foot-help"
        className={word}
      >
        {SIDEBAR_COPY.help}
      </a>
      <span aria-hidden className="mx-0.5 text-[12px] text-ink-light">
        ·
      </span>
      <button
        type="button"
        onClick={() => openFeedback()}
        data-testid="sidebar-foot-feedback"
        className={word}
      >
        {FEEDBACK_COPY.menuItem}
      </button>
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        <ThemeSwitch />
        {trailing}
      </div>
    </div>
  );
}

/** The folded rail: the same three as icons, stacked above `trailing` (the bin). */
export function SidebarFootRail({ trailing }: { trailing?: ReactNode }) {
  return (
    <div data-testid="sidebar-foot-rail" className="flex flex-col items-center gap-1 py-2">
      <a
        href={helpHref()}
        target="_blank"
        rel="noopener"
        aria-label={SIDEBAR_COPY.help}
        title={SIDEBAR_COPY.help}
        data-testid="sidebar-foot-help"
        className={icon}
      >
        <HelpIcon size={14} aria-hidden />
      </a>
      <button
        type="button"
        onClick={() => openFeedback()}
        aria-label={FEEDBACK_COPY.menuItem}
        title={FEEDBACK_COPY.menuItem}
        data-testid="sidebar-foot-feedback"
        className={icon}
      >
        <MessageSquare size={14} aria-hidden />
      </button>
      <ThemeSwitch />
      {trailing}
    </div>
  );
}
