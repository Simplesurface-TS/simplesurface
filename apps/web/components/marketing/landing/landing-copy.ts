/**
 * Signed-out landing: the words shared by the page, its sign-up sheet and the open-source block.
 * The v9 page's own words (hero, storyboard, slide wall, board, price) are in landing-v9-copy.ts.
 * Dollar amounts come from pricing-copy.ts so this page and /pricing cannot drift.
 */

import { STARTING_BALANCE_LABEL } from "@/components/marketing/pricing-copy";

export const LANDING_TAGLINE = "Built by analysts, for analysts";

/** The standing line of the hero (positioning decision, 3 Nov 2026). The page title carries the same words. */
export const LANDING_POSITIONING = {
  title: "AI Workspace for Forward Deployed Analysts",
  line: "Market Researchers and Consultants use Simplesurface to collaborate and create information-dense reports, spreadsheets, presentations, whitepapers, advisories and more.",
} as const;

export const LANDING_SIGNUP_SHEET = {
  saved: "Your question is saved",
  body: `Create your account and we start on it straight away. Your first ${STARTING_BALANCE_LABEL} is on us.`,
  paneHeader: "Chat",
  paneHint: "We start on this when you are in.",
  google: "Continue with Google",
  emailContinue: "Continue",
  emailLabel: "Email",
  emailPlaceholder: "you@company.com",
  footing: "No subscription. Pay only for what you use.",
  closeLabel: "Close sign-up",
} as const;

/** Max characters carried through sign-up (brief addendum 1). */
export const LANDING_PROMPT_MAX_CHARS = 2000;

/**
 * Open-source signal (brief J + AGPL addendum). Set REPO_PUBLIC to true
 * once the hosted site should link to the public repository.
 * While false, SourceAvailable* components render nothing (no badge, no links).
 */
export const REPO_PUBLIC = false;

export const SOURCE_AVAILABLE = {
  footer: "Open source under AGPL-3.0",
  heading: "Built in the open",
  facts: [
    "You can read all the code.",
    "You can run it yourself.",
    "Changes to the hosted code stay open (AGPL).",
  ] as const,
  /** Live only when REPO_PUBLIC is true. No star counts; calm factual links only. */
  repoUrl: "https://github.com/Simplesurface-TS/simplesurface",
  repoLabel: "Read the code",
  licenseLabel: "LICENSE",
  trademarksLabel: "TRADEMARKS",
  licenseHref: "https://github.com/Simplesurface-TS/simplesurface/blob/main/LICENSE",
  trademarksHref: "https://github.com/Simplesurface-TS/simplesurface/blob/main/TRADEMARKS.md",
} as const;
