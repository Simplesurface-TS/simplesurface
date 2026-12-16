/**
 * Pricing copy — the ONE place the public pricing words live (launch
 * blocker 1, 21 Oct 2026). Read by /pricing (app/(marketing)/pricing),
 * the apex home's pricing panel (landing-content-pages.tsx) and the
 * home's hidden SEO text (landing-content-copy.ts).
 *
 * Rules (decision 7 Oct 2026, board #68): pay as you go only, US dollars
 * only, no monthly plans, no trial, no "credits" on screen.
 *
 * Lines marked TODO(copy) are working wording that needs Joshua's
 * sign-off; they are honest as written, so they can ship as-is.
 */

/**
 * What a new account starts with. MUST match STARTING_BALANCE_CREDITS
 * (20 credits = $2) in apps/api/src/lib/credits/burn-table.ts — that
 * constant is the source of truth; change both together.
 */
export const STARTING_BALANCE_LABEL = "$2";

/** Top-up amounts, mirroring TOPUP_PRICING in apps/api/src/lib/payments/razorpay.ts. */
export const TOPUP_AMOUNTS_LABEL = "$10, $25 or $50";

export const PRICING_KICKER = "Pricing";

// TODO(copy): meta description for /pricing (search results, link previews).
export const PRICING_META_DESCRIPTION = `Pay as you go, in US dollars. Every new account starts with ${STARTING_BALANCE_LABEL}; add ${TOPUP_AMOUNTS_LABEL} when you need more. No plans, no subscription.`;

// TODO(copy): the standfirst under "Honest pricing. Quoted before it runs."
export const PRICING_STANDFIRST = `Pay as you go, in US dollars. You get the complete product from day one and pay only for the research you run, quoted before it runs. Every new account starts with ${STARTING_BALANCE_LABEL}.`;

/**
 * The one marketing CTA label (nav, landing, /pricing card). Keep in
 * sync with STARTING_BALANCE_LABEL — never hard-code "Start free" elsewhere.
 */
export function marketingStartCta(): string {
  return `Start with ${STARTING_BALANCE_LABEL}`;
}

/** The single pay-as-you-go card that replaced the four plan cards. */
export const PAYG_CARD = {
  name: "Pay as you go",
  // TODO(copy): the card's headline figure and its two short lines.
  price: STARTING_BALANCE_LABEL,
  priceNote: "to start",
  budget: "No card needed to sign up",
  blurb: `Top up ${TOPUP_AMOUNTS_LABEL} when you need more. Your balance never expires.`,
  get cta() {
    return marketingStartCta();
  },
};

export const EVERY_ACCOUNT_KICKER = "Every account includes";

export const EVERY_ACCOUNT_FEATURES = [
  "Everything included — no feature walls",
  "Research help on every document and task",
  "Native DOCX, XLSX, and PPTX editing in the browser",
  "Sources, citations, and the audit trail on everything",
  "As many documents as you need",
  "Download anything with its formatting intact",
] as const;

export const ABOUT_PRICE_KICKER = "About the price";

export const ABOUT_PRICE_TEXT = `Research is priced in US dollars and cents, flat, everywhere. Quick questions cost about 10¢; a scoped research session typically runs 30¢ to 80¢. For bigger jobs, you get a plan with a price first and work only proceeds once you approve, so the spend is always yours to decide. Need more? Add ${TOPUP_AMOUNTS_LABEL}; it never expires.`;

export const PRICING_FAQ_KICKER = "Questions";

export const PRICING_FAQ: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: "What does research cost?",
    a: "Research is priced in US dollars and cents. A quick lookup costs about 10¢; a scoped research session typically runs 30¢ to 80¢. Heavier work is quoted before it runs, so you approve the spend up front — never a surprise bill.",
  },
  {
    // TODO(copy): replaces the retired "monthly budget roll over" and "switch plans" answers.
    q: "Is there a monthly plan or a free trial?",
    a: `No. There is one way to pay: as you go. Every new account starts with ${STARTING_BALANCE_LABEL} of balance, and you add ${TOPUP_AMOUNTS_LABEL} when you need more. Nothing renews and nothing expires.`,
  },
  {
    q: "Is there a cheaper, smaller version?",
    a: "No. Every account gets the complete product — same tools, same research help, same everything. You only pay for the research you run.",
  },
  {
    // Matches Privacy §5 (apps/web/lib/legal/privacy.ts): deleted data can stay in backups for up to 30 more days.
    q: "What happens to my files if I close my account?",
    a: "They're yours. Download anything before you close the account. Once it's closed, your account and files are deleted; backup copies are cleared within 30 days.",
  },
];

/** The apex home's hidden pricing text (search engines, screen readers). */
export const PRICING_SEO_TEXT = `Pricing. Honest pricing, quoted before it runs. Pay as you go, in US dollars: every new account starts with ${STARTING_BALANCE_LABEL}, and top-ups of ${TOPUP_AMOUNTS_LABEL} never expire. No plans, no subscription.`;
