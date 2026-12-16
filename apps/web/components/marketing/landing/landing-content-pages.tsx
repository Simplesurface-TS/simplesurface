"use client";

import type { ReactNode } from "react";
import { useClerk } from "@clerk/nextjs";
import { Button } from "./Button";
import { openClerkAuth } from "@/lib/open-clerk-auth";
import {
  ABOUT_PRICE_KICKER,
  ABOUT_PRICE_TEXT,
  EVERY_ACCOUNT_FEATURES,
  EVERY_ACCOUNT_KICKER,
  PAYG_CARD,
  PRICING_FAQ,
  PRICING_FAQ_KICKER,
  PRICING_KICKER,
  PRICING_STANDFIRST,
} from "@/components/marketing/pricing-copy";
import { LegalDocumentBody } from "@/components/marketing/legal-document";
import { PRIVACY, TERMS } from "@/lib/legal";

export type LandingCanvasPageId = "home" | "pricing" | "docs" | "privacy" | "terms";

// Pricing panel: pay as you go, in US dollars (launch blocker 1). Every
// word comes from components/marketing/pricing-copy.ts, shared with the
// /pricing route, so the two can never disagree.

export { landingFooterContentText } from "./landing-content-copy";

export function LandingCanvasContentPage({ page }: { page: Exclude<LandingCanvasPageId, "home"> }) {
  const content = contentByPage[page];
  return (
    <article
      aria-labelledby={`landing-canvas-${page}-title`}
      className="relative isolate min-h-full w-full overflow-hidden bg-paper-cream px-16 py-24 text-ink-dark"
    >
      <div className="mx-auto max-w-[1000px]">
        <Kicker>{content.kicker}</Kicker>
        <h1
          id={`landing-canvas-${page}-title`}
          className="max-w-[820px] font-display text-[50px] font-semibold leading-[1.06] tracking-[-0.025em] text-ink-black"
        >
          {content.title}
        </h1>
        {content.standfirst ? (
          <p className="mt-5 max-w-[660px] font-display text-[21px] leading-[1.5] tracking-[-0.005em] text-ink-medium">
            {content.standfirst}
          </p>
        ) : null}
        <div className="mt-14">{content.body}</div>
      </div>
    </article>
  );
}

const contentByPage: Record<
  Exclude<LandingCanvasPageId, "home">,
  {
    kicker: string;
    title: ReactNode;
    standfirst?: ReactNode;
    body: ReactNode;
  }
> = {
  pricing: {
    kicker: PRICING_KICKER,
    title: (
      <>
        Honest pricing.{" "}
        <span className="font-normal italic text-ink-medium">Quoted before it runs.</span>
      </>
    ),
    standfirst: PRICING_STANDFIRST,
    body: <PricingBody />,
  },
  docs: {
    kicker: "Docs",
    title: "Getting started",
    standfirst:
      "Simplesurface is an AI-native workspace for analyst work in real DOCX, XLSX, and PPTX files, in your browser. Nothing is converted, and the formatting survives.",
    body: <DocsBody />,
  },
  // Terms and Privacy render from their single source files (lib/legal),
  // the same ones /legal/terms and /legal/privacy use (launch blocker 3).
  privacy: {
    kicker: "Legal",
    title: PRIVACY.title,
    standfirst: PRIVACY.standfirst,
    body: <LegalDocumentBody doc={PRIVACY} />,
  },
  terms: {
    kicker: "Legal",
    title: TERMS.title,
    standfirst: TERMS.standfirst,
    body: <LegalDocumentBody doc={TERMS} />,
  },
};

function PricingBody() {
  const clerk = useClerk();

  return (
    <div className="space-y-16">
      <PaygPanelCard onStartFree={() => openClerkAuth(clerk, "signUp")} />

      <section className="max-w-[720px]">
        <Kicker>{EVERY_ACCOUNT_KICKER}</Kicker>
        <ul className="mt-4 flex flex-col gap-2.5">
          {EVERY_ACCOUNT_FEATURES.map((feature) => (
            <li
              key={feature}
              className="grid grid-cols-[16px_1fr] items-start gap-2.5 text-[15px] leading-[1.5] text-ink-dark"
            >
              <Check />
              <span>{feature}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="max-w-[700px]">
        <Kicker>{ABOUT_PRICE_KICKER}</Kicker>
        <p className="text-[16px] leading-[1.65] text-ink-dark">{ABOUT_PRICE_TEXT}</p>
      </section>

      <section className="max-w-[720px]">
        <Kicker>{PRICING_FAQ_KICKER}</Kicker>
        <div className="flex flex-col gap-5 border-t border-paper-parchment/70 pt-6">
          {PRICING_FAQ.map((item) => (
            <div key={item.q} className="border-b border-paper-parchment/70 pb-5">
              <h2 className="font-display text-[20px] font-semibold text-ink-black">{item.q}</h2>
              <p className="mt-2 text-[15px] leading-[1.6] text-ink-medium">{item.a}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function PaygPanelCard({ onStartFree }: { onStartFree: () => void }) {
  return (
    <div
      data-testid="landing-payg-card"
      className="relative flex max-w-[420px] flex-col rounded-xl border border-accent-amber/50 bg-paper-white p-6"
    >
      <div className="mb-4 font-mono text-[11px] uppercase tracking-[0.18em] text-ink-medium">
        {PAYG_CARD.name}
      </div>
      <div className="mb-1 flex items-baseline gap-2">
        <span className="font-display text-[34px] font-bold tracking-[-0.02em] text-ink-black">
          {PAYG_CARD.price}
        </span>
        <span className="text-[13px] text-ink-medium">{PAYG_CARD.priceNote}</span>
      </div>
      <div className="mb-2 text-[14px] font-medium text-ink-dark">{PAYG_CARD.budget}</div>
      <p className="mb-6 text-[13.5px] leading-[1.5] text-ink-medium">{PAYG_CARD.blurb}</p>
      <div className="mt-auto">
        <button
          type="button"
          onClick={onStartFree}
          data-canvas-interactive="true"
          className="nodrag nopan pointer-events-auto"
        >
          <Button variant="primary" size="lg">
            {PAYG_CARD.cta}&nbsp;-&gt;
          </Button>
        </button>
      </div>
    </div>
  );
}

function DocsBody() {
  return (
    <Prose>
      <h2>Creating your workspace</h2>
      <p>
        Choose New workspace, give it a name, and you land on the canvas. A workspace holds your
        research, files, canvas blocks, chats, and skill results, all for one project in one place.
      </p>
      <h2>The canvas</h2>
      <p>
        Add a block with the + button or by typing a slash. Blocks can be text, tables, notes, or
        files, and you drag them around to arrange them. To bring AI into any block, click the icon.
        Your question is read against that block and its neighbours, and the result returns as a new
        block, which you can keep, edit, or drop straight into a document.
      </p>
      <h2>Asking a question</h2>
      <p>
        Ask for research on a topic, a document read, a table pulled, or a section drafted. Edits
        are proposed and wait for your approval before anything lands. Every claim is cited, so you
        can click through to the source and check it.
      </p>
      <h2>Opening and editing DOCX, PPTX and XLSX files</h2>
      <p>
        Choose Open file and upload a .docx, .xlsx, or .pptx. It opens in a native editor tab with
        formatting, formulas, comments, and revision history intact. Edit it as usual, then download
        it back in its original format. You can keep several tabs open at once and switch between
        them without losing your place.
      </p>
      <h2>Running a skill</h2>
      <p>
        Open the Library and browse or search for a skill, like Market Sizing or SWOT. You see the
        estimated cost and the model before you run. Confirm, and the output arrives as a canvas
        block or a document draft.
      </p>
      <h2>Next steps</h2>
      <p>
        Upload a PDF and ask for a table pulled out of it. If you get stuck, write to
        joshua@simplesurface.ai.
      </p>
    </Prose>
  );
}

function Prose({ children }: { children: ReactNode }) {
  return (
    <div className="max-w-[760px] text-[16px] leading-[1.75] text-ink-dark [&_h2]:mb-3 [&_h2]:mt-10 [&_h2]:font-display [&_h2]:text-[26px] [&_h2]:font-semibold [&_h2]:tracking-[-0.01em] [&_h2]:text-ink-black [&_p]:mb-4 [&_strong]:font-semibold">
      {children}
    </div>
  );
}

function Kicker({ children }: { children: ReactNode }) {
  return (
    <div className="mb-4 font-mono text-[11px] font-medium uppercase tracking-[0.18em] text-accent-amber-dark">
      {children}
    </div>
  );
}

function Check() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="mt-1 shrink-0 text-accent-amber-dark"
      aria-hidden
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
