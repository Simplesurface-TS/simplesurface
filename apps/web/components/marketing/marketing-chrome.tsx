"use client";

/**
 * Shared marketing nav + footer for every `(marketing)` page (the signed-out
 * home, LandingV9, draws its own from the v9 design). Client module; theme
 * toggle and account links are islands inside.
 */

import Link from "next/link";
import { NavAccountLinks } from "./account-links";
import { BrandMark } from "./landing/BrandMark";
import { SourceAvailableFooterLine } from "./landing/SourceAvailable";
import { MarketingThemeToggle } from "./marketing-theme-toggle";
import { appHref } from "./app-href";

import { TRADEMARK_NOTICE } from "./marketing-labels";

export { TRADEMARK_NOTICE };

const FOOTER_LINKS = [
  { label: "Pricing", href: "/pricing" },
  { label: "Docs", href: "/docs" },
  { label: "Privacy", href: "/legal/privacy" },
  { label: "Terms", href: "/legal/terms" },
] as const;

export function MarketingNav({
  pricingHref = "/pricing",
}: {
  /** Landing uses `#pricing` for in-page scroll; other pages use `/pricing`. */
  pricingHref?: string;
} = {}) {
  const pricingIsHash = pricingHref.startsWith("#");
  return (
    <nav className="mx-auto flex w-full max-w-[1120px] flex-wrap items-center gap-3 box-border px-4 py-4">
      <div className="flex flex-grow items-center gap-2">
        <BrandMark />
      </div>
      {pricingIsHash ? (
        <a
          href={pricingHref}
          className="inline-flex min-h-11 items-center px-2 text-[14px] text-ink-medium no-underline hover:text-ink-black"
        >
          Pricing
        </a>
      ) : (
        <Link
          href={pricingHref}
          className="inline-flex min-h-11 items-center px-2 text-[14px] text-ink-medium no-underline hover:text-ink-black"
        >
          Pricing
        </Link>
      )}
      <MarketingThemeToggle />
      <div className="flex flex-wrap items-center gap-2">
        <NavAccountLinks
          signInHref={appHref("/sign-in")}
          signUpHref={appHref("/sign-up")}
          appHomeHref={appHref("/dashboard")}
        />
      </div>
    </nav>
  );
}

export function MarketingFooter() {
  return (
    <footer className="mx-auto flex w-full max-w-[1120px] flex-col gap-4 border-t border-paper-parchment box-border px-4 pb-12 pt-6">
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 font-mono text-[12px] uppercase tracking-[0.06em] text-ink-medium">
        <span className="text-ink-dark normal-case tracking-normal">Simplesurface</span>
        {FOOTER_LINKS.map((l) => (
          <Link key={l.label} href={l.href} className="py-2 no-underline hover:text-ink-black">
            {l.label}
          </Link>
        ))}
        <SourceAvailableFooterLine />
        <span className="ml-auto py-2">© 2026</span>
      </div>
      <p
        data-testid="trademark-notice"
        className="m-0 max-w-[52rem] font-body text-[12px] leading-snug normal-case tracking-normal text-ink-light"
      >
        {TRADEMARK_NOTICE}
      </p>
    </footer>
  );
}
