/**
 * Pricing (Server Component) — pay as you go, in US dollars (launch
 * blocker 1, 21 Oct 2026; decision 7 Oct 2026, board #68). One card, the
 * price explainer and the FAQ. No monthly plans, no trial, no rupee
 * switch: the retired four-tier grid and its GET /payments/tiers gating
 * are gone.
 *
 * Every word on this page comes from components/marketing/pricing-copy.ts
 * (shared with the apex home's pricing panel). The page no longer reads
 * the admin Content Studio "pricing" row: its stored standfirst still
 * described the retired plans, and copy now lives in code by design.
 */

import type { Metadata } from "next";

import { Drilldown } from "@/components/marketing/landing/Drilldown";
import { PageHeader, appHref } from "@/components/marketing/site-chrome";
import {
  ABOUT_PRICE_KICKER,
  ABOUT_PRICE_TEXT,
  EVERY_ACCOUNT_FEATURES,
  EVERY_ACCOUNT_KICKER,
  PRICING_FAQ,
  PRICING_FAQ_KICKER,
  PRICING_KICKER,
  PRICING_META_DESCRIPTION,
  PRICING_STANDFIRST,
} from "@/components/marketing/pricing-copy";
import { publicPageMetadata } from "@/lib/seo";
import { PaygCard } from "./payg-card";

export const metadata: Metadata = publicPageMetadata({
  title: "Pricing — Simplesurface",
  description: PRICING_META_DESCRIPTION,
  path: "/pricing",
});

function Check() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="mt-[3px] md:mt-1 shrink-0 text-accent-amber-dark md:w-4 md:h-4"
      aria-hidden
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export default function PricingPage() {
  return (
    <section className="pt-10 pb-14 px-5 md:pt-[60px] md:pb-[80px] md:px-8">
      <div className="max-w-[1000px] mx-auto">
        <PageHeader
          kicker={PRICING_KICKER}
          title={
            <>
              Honest pricing.{" "}
              <span className="font-italic italic font-normal text-ink-medium">
                Quoted before it runs.
              </span>
            </>
          }
          standfirst={PRICING_STANDFIRST}
        />

        <div className="mb-9 md:mb-12">
          <PaygCard signUpHref={appHref("/sign-up")} appHomeHref={appHref("/dashboard")} />
        </div>

        <div className="max-w-[680px] mb-10 md:mb-16">
          <div className="font-mono text-[10.5px] md:text-[11px] font-medium text-accent-amber-dark uppercase tracking-[0.18em] mb-3 md:mb-4">
            {EVERY_ACCOUNT_KICKER}
          </div>
          <ul className="flex flex-col gap-2 md:gap-2.5">
            {EVERY_ACCOUNT_FEATURES.map((f) => (
              <li
                key={f}
                className="grid grid-cols-[14px_1fr] md:grid-cols-[16px_1fr] items-start gap-2 md:gap-2.5 text-[13px] md:text-[14.5px] leading-[1.42] md:leading-[1.45] text-ink-dark"
              >
                <Check />
                <span>{f}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="max-w-[680px] mb-10 md:mb-16">
          <div className="font-mono text-[10.5px] md:text-[11px] font-medium text-accent-amber-dark uppercase tracking-[0.18em] mb-3 md:mb-4">
            {ABOUT_PRICE_KICKER}
          </div>
          <p className="text-[14px] md:text-[16px] leading-[1.58] md:leading-[1.65] text-ink-dark">
            {ABOUT_PRICE_TEXT}
          </p>
        </div>

        <div className="max-w-[680px]">
          <div className="font-mono text-[10.5px] md:text-[11px] font-medium text-accent-amber-dark uppercase tracking-[0.18em] mb-4 md:mb-6">
            {PRICING_FAQ_KICKER}
          </div>
          <div className="flex flex-col gap-4 md:gap-5 border-t border-paper-parchment/70 pt-5 md:pt-6">
            {PRICING_FAQ.map((item) => (
              <div key={item.q} className="border-b border-paper-parchment/70 pb-4 md:pb-5">
                <Drilldown label={item.q} openLabel={item.q}>
                  <p className="text-[13.5px] md:text-[15px] leading-[1.55] md:leading-[1.6] text-ink-medium max-w-[600px]">
                    {item.a}
                  </p>
                </Drilldown>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
