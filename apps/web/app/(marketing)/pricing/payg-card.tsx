import Link from "next/link";

import { Button } from "@/components/marketing/landing/Button";
import { PAYG_CARD } from "@/components/marketing/pricing-copy";
import { OPEN_APP_LABEL, SignedInSwap } from "@/components/marketing/account-links";

/**
 * The one pricing card on /pricing: pay as you go, in US dollars (launch
 * blocker 1). Replaces the retired four-plan grid, its USD/INR switch and
 * its per-tier "Coming soon" gating. Server Component; only the call to
 * action reads the session (SignedInSwap).
 */
export function PaygCard({
  signUpHref,
  appHomeHref = "/dashboard",
}: {
  signUpHref: string;
  /** Where a signed-in visitor goes instead of sign-up. */
  appHomeHref?: string;
}) {
  return (
    <div
      data-testid="pricing-payg-card"
      className="relative rounded-xl border border-accent-amber/50 bg-paper-white p-4 md:p-6 flex flex-col max-w-[420px]"
    >
      <div className="font-mono text-[10.5px] md:text-[11px] uppercase tracking-[0.18em] text-ink-medium mb-3 md:mb-4">
        {PAYG_CARD.name}
      </div>
      <div className="flex items-baseline gap-1.5 md:gap-2 mb-1">
        <span className="font-display font-bold text-[26px] md:text-[34px] tracking-[-0.02em] text-ink-black">
          {PAYG_CARD.price}
        </span>
        <span className="font-body text-[12px] md:text-[13px] text-ink-medium">
          {PAYG_CARD.priceNote}
        </span>
      </div>
      <div className="text-[13px] md:text-[14px] font-medium text-ink-dark mb-2">
        {PAYG_CARD.budget}
      </div>
      <p className="text-[12.5px] md:text-[13.5px] leading-[1.45] md:leading-[1.5] text-ink-medium mb-4 md:mb-6">
        {PAYG_CARD.blurb}
      </p>
      <div className="mt-auto">
        <SignedInSwap
          signedIn={
            <Link href={appHomeHref} className="no-underline">
              <Button variant="primary" size="lg" className="w-full md:w-auto">
                {OPEN_APP_LABEL}&nbsp;&rarr;
              </Button>
            </Link>
          }
        >
          <Link href={signUpHref} className="no-underline">
            <Button variant="primary" size="lg" className="w-full md:w-auto">
              {PAYG_CARD.cta}&nbsp;&rarr;
            </Button>
          </Link>
        </SignedInSwap>
      </div>
    </div>
  );
}
