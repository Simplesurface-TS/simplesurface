/**
 * Help (Comms): the pages the app links to, and the small "?" link that opens one beside the work.
 *
 * Help opens in a new tab, so a running answer or an unsaved line is never left behind. Every slug here must be a file
 * in packages/shared/help (a test checks).
 */

import { CircleHelp } from "lucide-react";
import { cn } from "@simplesurface/ui";

export const HELP_SLUGS = {
  askingMoe: "asking-moe",
  simpledoc: "the-simpledoc",
  addingToSimpledoc: "how-moe-adds-to-the-simpledoc",
  files: "files-made-from-the-simpledoc",
  people: "people-and-roles",
  paying: "paying-and-what-things-cost",
} as const;

export type HelpSlug = (typeof HELP_SLUGS)[keyof typeof HELP_SLUGS];

export const helpHref = (slug?: HelpSlug): string => (slug ? `/help/${slug}` : "/help");

export const HelpIcon = CircleHelp;

/** The account menu's Help: the index, in a new tab. */
export function openHelp(): void {
  window.open(helpHref(), "_blank", "noopener");
}

/** A "?" beside a heading: opens that help page in a new tab. `topic` names it for screen readers and the tooltip. */
export function HelpLink({
  slug,
  topic,
  className,
}: {
  slug: HelpSlug;
  topic: string;
  className?: string;
}) {
  return (
    <a
      href={helpHref(slug)}
      target="_blank"
      rel="noopener"
      aria-label={`Help: ${topic}`}
      title={`Help: ${topic}`}
      data-testid={`help-link-${slug}`}
      className={cn(
        "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink-light transition-colors duration-fast hover:bg-paper-sand hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30",
        className
      )}
    >
      <CircleHelp size={14} aria-hidden />
    </a>
  );
}
