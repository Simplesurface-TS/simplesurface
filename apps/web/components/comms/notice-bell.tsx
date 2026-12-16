"use client";

/**
 * cm-alert — the bell in the top bar: product news and replies to the person's own feedback, newest first, with a dot
 * while something is unread. Closing it marks what it showed as read (the dots stay while it is open). The notices
 * are loaded by the problem line (notice-line.tsx), which the shell always mounts.
 *
 * Under 640px the bell leaves the bar: the account menu carries "Notices" with its count and opens NoticesDialog, and
 * the unread dot sits on the account button (app-header.tsx).
 */

import { Bell } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@simplesurface/ui";
import { NOTICE_COPY, useNoticesStore, type NoticeItem } from "@/lib/comms";
import { cn } from "@simplesurface/ui";

function when(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** How many notices are unread: the bell's dot, and the count on the phone menu's "Notices". */
export function useUnreadNotices(): number {
  return useNoticesStore((s) => s.items.filter((n) => n.unread).length);
}

function NoticeList({ items }: { items: NoticeItem[] }) {
  return items.length === 0 ? (
    <p className="px-3 py-3 text-xs text-ink-light">{NOTICE_COPY.empty}</p>
  ) : (
    <ul className="divide-y divide-paper-parchment">
      {items.map((n) => (
        <li key={n.id} className="px-3 py-2" data-testid="notice-item">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[13px] font-medium text-ink-dark">
              {n.unread ? (
                <span
                  aria-hidden
                  className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent-amber align-middle"
                />
              ) : null}
              {n.title}
            </span>
            <span className="shrink-0 text-[11px] text-ink-light">{when(n.startsAt)}</span>
          </div>
          {n.body ? (
            <p className="mt-0.5 whitespace-pre-line text-xs text-ink-medium">{n.body}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** The phone's notices (opened from the account menu): the same list; closing it marks what it showed as read. */
export function NoticesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const items = useNoticesStore((s) => s.items);
  const markRead = useNoticesStore((s) => s.markRead);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) markRead();
        onOpenChange(next);
      }}
    >
      <DialogContent
        data-testid="notices-dialog"
        aria-describedby={undefined}
        className="max-h-[80vh] overflow-y-auto p-0"
      >
        <DialogHeader className="px-3 pt-3">
          <DialogTitle>{NOTICE_COPY.bell}</DialogTitle>
        </DialogHeader>
        <NoticeList items={items} />
      </DialogContent>
    </Dialog>
  );
}

export function NoticeBell({ className }: { className?: string }) {
  const items = useNoticesStore((s) => s.items);
  const markRead = useNoticesStore((s) => s.markRead);
  const unread = items.some((n) => n.unread);

  return (
    <DropdownMenu onOpenChange={(open) => (open ? undefined : markRead())}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={unread ? `${NOTICE_COPY.bell} (new)` : NOTICE_COPY.bell}
          title={NOTICE_COPY.bell}
          data-testid="notice-bell"
          className={cn(
            "relative w-8 h-8 shrink-0 flex items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand hover:text-ink-dark transition-all duration-fast cursor-pointer",
            className
          )}
        >
          <Bell size={16} aria-hidden />
          {unread ? (
            <span
              aria-hidden
              data-testid="notice-bell-dot"
              className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-accent-amber"
            />
          ) : null}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-h-[70vh] overflow-y-auto">
        <DropdownMenuLabel>{NOTICE_COPY.bell}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <NoticeList items={items} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
