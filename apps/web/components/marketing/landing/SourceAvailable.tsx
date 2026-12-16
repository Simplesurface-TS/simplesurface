/**
 * Open-source signal (brief J + AGPL addendum).
 * Dormant while REPO_PUBLIC is false — flip that constant at launch.
 */

import { REPO_PUBLIC, SOURCE_AVAILABLE } from "./landing-copy";

type Props = {
  /** Override for tests; production always uses REPO_PUBLIC. */
  repoPublic?: boolean;
};

export function SourceAvailableBlock({ repoPublic = REPO_PUBLIC }: Props) {
  if (!repoPublic) return null;

  return (
    <section
      data-testid="source-available-block"
      className="mx-auto flex max-w-[1120px] flex-col gap-4 box-border px-4 py-14"
    >
      <h2 className="m-0 font-display text-[32px] font-semibold tracking-[-0.02em] text-balance text-ink-black">
        {SOURCE_AVAILABLE.heading}
      </h2>
      <ul className="m-0 flex max-w-[600px] list-none flex-col gap-2.5 p-0 font-mono text-[14px] leading-snug text-ink-dark">
        {SOURCE_AVAILABLE.facts.map((fact) => (
          <li key={fact} className="flex items-start gap-2.5">
            <span className="mt-[2px] text-ink-medium" aria-hidden="true">
              —
            </span>
            <span>{fact}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-4 font-mono text-[12px] uppercase tracking-[0.06em]">
        <a
          href={SOURCE_AVAILABLE.repoUrl}
          className="py-2 text-ink-medium no-underline hover:text-ink-black"
          rel="noopener noreferrer"
          target="_blank"
        >
          {SOURCE_AVAILABLE.repoLabel}
        </a>
        <a
          href={SOURCE_AVAILABLE.licenseHref}
          className="py-2 text-ink-medium no-underline hover:text-ink-black"
          rel="noopener noreferrer"
          target="_blank"
        >
          {SOURCE_AVAILABLE.licenseLabel}
        </a>
        <a
          href={SOURCE_AVAILABLE.trademarksHref}
          className="py-2 text-ink-medium no-underline hover:text-ink-black"
          rel="noopener noreferrer"
          target="_blank"
        >
          {SOURCE_AVAILABLE.trademarksLabel}
        </a>
      </div>
    </section>
  );
}

export function SourceAvailableFooterLine({ repoPublic = REPO_PUBLIC }: Props) {
  if (!repoPublic) return null;

  return (
    <a
      href={SOURCE_AVAILABLE.repoUrl}
      data-testid="source-available-footer"
      className="py-2 text-ink-medium no-underline hover:text-ink-black"
      rel="noopener noreferrer"
      target="_blank"
    >
      {SOURCE_AVAILABLE.footer}
    </a>
  );
}
