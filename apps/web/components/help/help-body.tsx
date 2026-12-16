"use client";

/**
 * Help (Comms): what the static help pages need from the running app.
 *
 * - `CollabOnly`: a page or index entry about working with colleagues shows unless that is known to be off; off, the
 *   page says so in one line and the index leaves the entry out. Until the app knows (the server's render, the first
 *   paint) the full text shows, so someone who has it is never told it isn't available.
 * - `HelpMarkdown`: a page's Markdown, in the app's type. Links to other help pages stay in the app.
 */

import type { ReactNode } from "react";
import Link from "next/link";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useCollabSwitch } from "@/lib/collab/use-collab";

export const NOT_SWITCHED_ON = "Working with colleagues isn't available on your account yet.";

export function CollabOnly({
  needs,
  children,
  fallback = null,
}: {
  needs: "collab" | null;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const on = useCollabSwitch();
  return <>{needs !== "collab" || on !== false ? children : fallback}</>;
}

const components: Components = {
  h2: ({ children }) => (
    <h2 className="mb-2 mt-7 font-display text-[17px] font-semibold text-ink-black">{children}</h2>
  ),
  p: ({ children }) => <p className="my-3">{children}</p>,
  ul: ({ children }) => <ul className="my-3 list-disc space-y-1.5 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-3 list-decimal space-y-1.5 pl-5">{children}</ol>,
  strong: ({ children }) => <strong className="font-semibold text-ink-black">{children}</strong>,
  a: ({ href = "", children }) =>
    href.startsWith("/") ? (
      <Link href={href} className="text-accent-amber-dark underline underline-offset-2">
        {children}
      </Link>
    ) : (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-accent-amber-dark underline underline-offset-2"
      >
        {children}
      </a>
    ),
};

export function HelpMarkdown({ source }: { source: string }) {
  return (
    <div className="text-[14.5px] leading-relaxed text-ink-dark" data-testid="help-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {source}
      </ReactMarkdown>
    </div>
  );
}
