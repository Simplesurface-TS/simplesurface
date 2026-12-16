/**
 * Shared marketing helpers + PageHeader for `(marketing)` routes.
 * Nav/footer live in `marketing-chrome.tsx` (client); `appHref` and the
 * label constants stay server-readable.
 */

import type { ReactNode } from "react";

export { appHref } from "./app-href";
export { MarketingNav, MarketingFooter } from "./marketing-chrome";
export { TRADEMARK_NOTICE } from "./marketing-labels";

/**
 * Editorial page header (mono kicker + display title + optional
 * standfirst). Used by `(marketing)` content routes.
 */
export function PageHeader({
  kicker,
  title,
  standfirst,
  meta,
}: {
  kicker: string;
  title: ReactNode;
  standfirst?: ReactNode;
  /** A small line under the standfirst (a docs page's updated day and release). */
  meta?: ReactNode;
}) {
  return (
    <header className="mb-10 md:mb-14">
      <div className="font-mono text-[10.5px] md:text-[11px] font-medium text-accent-amber-dark uppercase tracking-[0.18em] mb-3 md:mb-4">
        {kicker}
      </div>
      <h1 className="font-display font-bold text-[28px] sm:text-[38px] md:text-[50px] leading-[1.12] sm:leading-[1.06] tracking-[-0.02em] md:tracking-[-0.022em] text-ink-black">
        {title}
      </h1>
      {standfirst ? (
        <p className="mt-3 md:mt-5 font-display text-[15px] sm:text-[19px] md:text-[21px] leading-[1.5] tracking-[-0.005em] text-ink-medium max-w-[600px]">
          {standfirst}
        </p>
      ) : null}
      {meta ? (
        <p className="mt-4 md:mt-5 font-mono text-[11px] md:text-[12px] uppercase tracking-[0.12em] text-ink-medium">
          {meta}
        </p>
      ) : null}
    </header>
  );
}
