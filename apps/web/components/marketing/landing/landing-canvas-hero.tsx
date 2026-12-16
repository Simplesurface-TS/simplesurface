"use client";

import { AuthSlot, OPEN_APP_LABEL } from "@/components/marketing/account-links";
import { marketingStartCta } from "@/components/marketing/pricing-copy";
import { CanvasArtifacts } from "./canvas-artifacts";
import { LandingCanvasContentPage, type LandingCanvasPageId } from "./landing-content-pages";
import { MoeIcon } from "@/components/icons/moe-icon";
import { OfficeIcon } from "@/components/icons/office-icon";
import { SimplesurfaceLockup } from "@/components/icons/SimplesurfaceLockup";
import { cn } from "@simplesurface/ui";
import { useClerk } from "@clerk/nextjs";
import type { ReactNode } from "react";
import { openClerkAuth } from "@/lib/open-clerk-auth";

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");
function appHref(path: string): string {
  return APP_URL ? `${APP_URL}${path}` : path;
}

const DASHBOARD_HREF = appHref("/dashboard");

const deliverables = [
  {
    title: "Market Sizing & Forecast",
    line: "Build a defensible market number from bottom-up drivers, triangulated sources, and explicit assumptions instead of copying a mystery CAGR.",
    outputs: ["word", "excel", "ppt"],
  },
  {
    title: "Country Market Profile",
    line: "Turn macro context, demand, regulation, customers, and competitors into a practical view of one geography.",
    outputs: ["word", "excel"],
  },
  {
    title: "Industry Outlook",
    line: "Track demand drivers, disruption, regulation, and scenarios so leadership has a view on where the sector is heading.",
    outputs: ["word", "ppt"],
  },
  {
    title: "Market Entry & Expansion",
    line: "Assess market attractiveness, routes to market, operating constraints, and first moves before committing sales effort or capex.",
    outputs: ["word", "ppt", "excel"],
  },
  {
    title: "Competitive Landscape",
    line: "Compare players, positioning, pricing, capabilities, and whitespace so you can see where to compete and why.",
    outputs: ["word", "ppt", "excel"],
  },
  {
    title: "Procurement & Sourcing",
    line: "Compare suppliers, cost structures, switching risks, and negotiation levers when the answer needs to survive procurement scrutiny.",
    outputs: ["word", "excel"],
  },
  {
    title: "ESG Landscape",
    line: "Separate real exposure from reporting noise by mapping standards, stakeholders, controversies, and investable themes.",
    outputs: ["word", "ppt"],
  },
  {
    title: "Regulatory Brief",
    line: "Summarize policy changes, compliance risk, agency positions, and commercial implications without losing the citations.",
    outputs: ["word"],
  },
  {
    title: "Technology Landscape",
    line: "Map vendors, architectures, adoption curves, and build-buy choices to spot partners, threats, and white space.",
    outputs: ["word", "ppt", "excel"],
  },
] as const;

const platformSurfaces = [
  {
    title: "Research assistant",
    text: "Your friendly research assistant for sizing markets, mapping competitors, finding sources, and shaping analyst-ready outputs.",
  },
  {
    title: "Canvas",
    text: "Every AI output lands in one visual workspace, so tables, notes, images, sources, and working blocks stay together.",
  },
  {
    title: "Native DOCX, PPTX and XLSX documents",
    text: "Create and edit real DOCX, PPTX, and XLSX files in the browser without losing the native file format.",
  },
  {
    title: "AI composer",
    text: "Choose models and keep the AI layer connected to the work instead of trapped in a separate chat tab.",
  },
  {
    title: "Sources viewer and organizer",
    text: "Save, inspect, search, and reuse the evidence behind your work so every claim can be audited later.",
  },
  {
    title: "PDF viewer and extractor",
    text: "Read PDFs, select regions, extract tables, summarize passages, and send evidence back into chat or the canvas.",
  },
] as const;

const workflow = [
  {
    label: "Ask a question",
    text: "Ask your friendly research assistant a question.",
    image: null,
  },
  {
    label: "Create artifacts",
    text: "You get a response and a research artifact on the Simplesurface canvas.",
    image: "/workflow/step2_4.png",
  },
  {
    label: "Audit sources",
    text: "Review sources and audit the reasoning. Ask for changes.",
    image: "/workflow/step3_1.png",
  },
  {
    label: "Move into files",
    text: "Move approved artifacts into DOCX, PPTX or XLSX files right inside the app.",
    image: "/workflow/step4.png",
  },
  {
    label: "Return anytime",
    text: "Find all your workings, sources, history, and documents in one place.",
    image: "/workflow/step5.png",
  },
] as const;

const stepOnePrompts = [
  "Size the market for plastics that go into auto components globally. Avoid lifting numbers from market research companies. You must use your own reasoning and explain your steps.",
  "top car models in India by cumulative sales over the past 5 years. Answer in the chat only. If there is no direct data, then try and estimate it from annual sales over the last five years, or just provide the sales numbers in the chat. Again, estimates are fine",
  "Give me a market forecast for the market for GCCs in India, separated out by the following segments: 1. Cities/GCC clusters 2. Industry focus 3. Function focus Let's do 5 years historic (Jan 2020 - 2025) and Forecasted (Jan 2026 - 2030)",
  "What are the main points agreed to in the latest round of the Iran-US talks? What does it mean for global oil prices?",
  "Market Sizing: premium coffee retail market including specialty coffee shops, premium packaged coffee, and branded coffee chains in India, FY2025 (INR)",
] as const;

export function LandingCanvasHero({
  artifact = false,
  page = "home",
}: {
  artifact?: boolean;
  page?: LandingCanvasPageId;
}) {
  return <LandingCanvasPage artifact={artifact} page={page} />;
}

export function LandingCanvasPage({
  artifact = false,
  page = "home",
}: {
  artifact?: boolean;
  page?: LandingCanvasPageId;
}) {
  if (page !== "home") {
    return <LandingCanvasContentPage page={page} />;
  }

  return (
    <article
      aria-labelledby="landing-canvas-hero-title"
      className={cn(
        "relative isolate min-h-full w-full overflow-hidden bg-paper-cream text-ink-dark",
        artifact ? "h-full" : "pointer-events-none absolute inset-0 z-[1]"
      )}
    >
      <HeroSection />
      <WorkflowSection />
      <WorkSection />
      <PlatformSection />
      <ContrastSection />
      <ClosingSection />
    </article>
  );
}

function HeroSection() {
  return (
    <section className="relative h-[760px] overflow-hidden px-16">
      <CanvasArtifacts />
      {/* Mobile decouples the hero's sizing from the desktop artboard: a
          narrower block, and title vs subtext sized on independent tracks so
          the heading nearly fits a phone while the subtext flows below. All
          `md:`-gated — desktop is unchanged. */}
      <div className="absolute left-1/2 top-[119px] z-10 flex w-[344px] -translate-x-1/2 flex-col items-center text-center md:w-[820px]">
        {/* markSize is a numeric prop (can't take a breakpoint), so we render
            two lockups and gate VISIBILITY on plain wrapper divs. Gating the
            lockup itself is unreliable: the component bakes `inline-flex` into
            its base class, which can beat a bare `hidden` on CSS source order
            (that's what rendered BOTH logos on mobile). A wrapper div has no
            competing display utility, so `hidden` / `md:hidden` win cleanly. */}
        <div className="mb-5 md:hidden">
          <SimplesurfaceLockup
            markSize={26}
            className="justify-center gap-2"
            wordmarkClassName="text-[24px] tracking-[-0.02em]"
          />
        </div>
        <div className="mb-10 hidden md:block">
          <SimplesurfaceLockup
            markSize={46}
            className="justify-center gap-3"
            wordmarkClassName="text-[42px] tracking-[-0.025em]"
          />
        </div>
        <h1
          id="landing-canvas-hero-title"
          className="mb-4 max-w-[840px] text-[34px] font-[900] leading-[1.08] tracking-[-0.03em] text-ink-black md:mb-6 md:text-[52px] md:font-[800] md:leading-[1.04] md:tracking-[-0.05em]"
          style={{
            fontFamily:
              '"Aptos Display", "Segoe UI Variable Display", "Helvetica Neue", var(--ff-display), system-ui, sans-serif',
          }}
        >
          The world's first
          <br />
          report creation tool
          <br />
          <span className="text-accent-amber">purpose-built for analysts.</span>
        </h1>

        <div className="flex max-w-[680px] flex-col gap-2.5 font-display text-[17px] leading-[1.5] tracking-[-0.005em] text-ink-medium md:gap-5 md:text-[21px]">
          <p>
            Traditional AI market research tools{" "}
            <span className="font-semibold text-ink-black">
              dilute analyst authorship and judgement
            </span>
            .
          </p>
          <p className="md:text-[19px]">
            Simplesurface <span className="italic">augments</span> rather than automates the work of
            analysts,{" "}
            <span className="font-semibold text-ink-black">so every document is YOURS</span>, and
            every AI output is auditable and traceable.
          </p>
          <p className="md:text-[17px]">
            Simplesurface puts <span className="line-through">humans-in-the-loop</span>{" "}
            <span className="italic">llms-in-the-loop</span>. Because analysts should never play
            second fiddle to AI.
          </p>
        </div>
      </div>
    </section>
  );
}

function WorkflowSection() {
  return (
    <section className="px-16 pb-24">
      {/* Mobile narrows the section to a phone-width column (centered in the
          artboard, so it sits directly under the hero) and stacks each step's
          text -> visual; desktop keeps the 1040px 3-column layout unchanged. */}
      <div className="mx-auto max-w-[344px] md:max-w-[1040px]">
        <Kicker>The workflow</Kicker>
        <h2 className="mb-10 max-w-[680px] font-display text-[28px] leading-[1.12] tracking-[-0.015em] text-ink-black md:mb-14 md:text-[40px] md:leading-[1.1]">
          From research brief to a{" "}
          <span className="font-normal italic text-ink-medium">finished report</span>
        </h2>

        <ol className="relative space-y-12 before:absolute before:left-7 before:top-7 before:bottom-7 before:w-px before:bg-paper-parchment md:space-y-24">
          {workflow.map((step, index) => (
            <li
              key={step.label}
              className="grid grid-cols-[56px_1fr] gap-4 md:grid-cols-[96px_300px_1fr] md:gap-8"
            >
              <span className="relative z-10 flex h-14 w-14 items-center justify-center rounded-full border border-accent-amber/50 bg-paper-white font-mono text-[14px] text-accent-amber-dark">
                {String(index + 1).padStart(2, "0")}
              </span>
              {/* `md:contents` flattens this wrapper on desktop so text + visual
                  become grid cells again (cols 2 and 3). On mobile the wrapper
                  is a block, stacking text then visual in the content column.
                  `min-w-0` lets the 1fr column shrink below the visual's
                  intrinsic width (else the wide image / 680px cluster blow the
                  column out and overflow the screen). */}
              <div className="min-w-0 md:contents">
                <div>
                  <h3 className="mb-3 font-display text-[22px] leading-tight text-ink-black">
                    {step.label}
                  </h3>
                  <p className="font-display text-[20px] leading-[1.4] tracking-[-0.01em] text-ink-dark">
                    {step.text}
                  </p>
                </div>
                {step.image ? (
                  <figure className="mt-4 overflow-hidden rounded-md border border-paper-parchment bg-paper-white shadow-[0_1px_2px_rgba(26,26,26,0.06)] md:mt-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={step.image} alt="" className="block h-auto w-full" />
                  </figure>
                ) : (
                  <div className="mt-4 h-[118px] w-full overflow-hidden md:mt-0 md:h-auto md:w-auto md:overflow-visible">
                    {/* Retain the real prompt cluster; on mobile scale it to fit
                        the narrow column (pinch-zoomable on the canvas). Desktop
                        renders it at natural size. */}
                    <div className="origin-top-left scale-[0.4] md:scale-100">
                      <StepOnePromptCluster />
                    </div>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function StepOnePromptCluster() {
  return (
    <div className="w-[680px] max-w-[680px]">
      <div className="relative h-[282px]">
        <PromptCard
          prompt={stepOnePrompts[1]}
          className="absolute left-0 top-2 z-10 w-[326px] -rotate-[0.7deg]"
        />
        <PromptCard
          prompt={stepOnePrompts[2]}
          className="absolute left-[292px] top-0 z-20 w-[356px] rotate-[0.55deg]"
        />
        <PromptCard
          prompt={stepOnePrompts[0]}
          primary
          className="absolute left-[152px] top-[98px] z-40 w-[390px]"
        />
        <PromptCard
          prompt={stepOnePrompts[3]}
          className="absolute left-4 top-[196px] z-30 w-[310px] rotate-[0.45deg]"
        />
        <PromptCard
          prompt={stepOnePrompts[4]}
          className="absolute left-[350px] top-[190px] z-30 w-[318px] -rotate-[0.45deg]"
        />
      </div>
    </div>
  );
}

function PromptCard({
  prompt,
  primary = false,
  className,
}: {
  prompt: string;
  primary?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative rounded-md border border-paper-parchment bg-paper-white shadow-[0_1px_2px_rgba(26,26,26,0.06)]",
        primary ? "min-h-[108px] p-4 pb-10 pt-8" : "min-h-[92px] p-3 pb-10 pt-7",
        className
      )}
    >
      <span
        className={cn(
          "absolute left-3 top-2 inline-flex items-center gap-1.5 font-display font-medium text-accent-amber",
          primary ? "text-[12px]" : "text-[10.5px]"
        )}
      >
        <MoeIcon size={primary ? 12 : 10} />
        Ask
      </span>
      <p
        className={cn(
          "text-ink-black",
          primary ? "text-[12px] leading-[1.32]" : "text-[10.5px] leading-[1.28]"
        )}
      >
        {prompt}
      </p>
      <span
        className={cn(
          "absolute flex items-center justify-center rounded bg-accent-amber text-on-accent",
          primary ? "bottom-3 right-3 h-7 w-7 text-[14px]" : "bottom-2 right-2 h-6 w-6 text-[12px]"
        )}
      >
        ^
      </span>
    </div>
  );
}

function WorkSection() {
  return (
    <section className="px-16 py-20">
      {/* Mobile narrows the heading to the phone-width column (same anchor
          as the hero/workflow sections above it), but the card grid keeps
          desktop's real 3-column grid — just at a fixed, smaller card size
          (248px, matching the earlier-approved mockup) instead of desktop's
          fluid 1fr columns. Left-aligned to the same 16px inset the rest of
          the mobile page uses; the grid is wider than the visible slice by
          design, so cards 2 and 3 run off-screen to be panned into view,
          same as everywhere else on this canvas. Desktop (md:) restores the
          original equal-fr 3-col grid untouched. */}
      <div className="mx-auto max-w-[344px] md:max-w-[1180px]">
        <Kicker>The work</Kicker>
        <h2 className="mb-10 max-w-[900px] font-display text-[28px] leading-[1.12] tracking-[-0.015em] text-ink-black md:mb-12 md:text-[40px] md:leading-[1.1]">
          Research any topic and create any report
          <br />
          <span className="font-normal italic text-ink-medium">in DOCX, PPTX and XLSX.</span>
        </h2>
        <div className="grid grid-cols-[248px_248px_248px] gap-3 md:grid-cols-3 md:gap-5">
          {deliverables.map((deliverable, index) => (
            <article
              key={deliverable.title}
              className="flex min-h-[158px] flex-col rounded-[4px] border border-paper-parchment bg-paper-white p-3.5 shadow-[0_1px_2px_rgba(26,26,26,0.04)] md:min-h-[188px] md:p-5"
            >
              <div className="mb-2.5 flex items-center justify-between gap-3 md:mb-4">
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-light md:text-[11px] md:tracking-[0.16em]">
                  No. {String(index + 1).padStart(2, "0")}
                </span>
                <div className="flex items-center gap-1.5" aria-label="Typical document outputs">
                  {deliverable.outputs.map((kind) => (
                    <OfficeIcon key={kind} kind={kind} size={18} />
                  ))}
                </div>
              </div>
              <h3 className="mb-1.5 font-display text-[16px] leading-[1.15] tracking-[-0.01em] text-ink-black md:mb-3 md:text-[21px] md:leading-[1.12] md:tracking-[-0.015em]">
                {deliverable.title}
              </h3>
              <p className="text-[12.5px] leading-[1.42] text-ink-medium md:text-[15px] md:leading-[1.48]">
                {deliverable.line}
              </p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

function PlatformSection() {
  return (
    <section className="px-16 py-20">
      {/* Same mobile approach as WorkSection above: narrow heading column,
          real grid-cols-3 kept for the cards but at a fixed 212px card size
          (matching the approved mockup), left-aligned, overflowing off the
          right edge by design. Desktop unchanged. */}
      <div className="mx-auto max-w-[344px] md:max-w-[1180px]">
        <div>
          <Kicker>The platform</Kicker>
          <h2 className="mb-8 max-w-[760px] font-display text-[28px] leading-[1.12] tracking-[-0.015em] text-ink-black md:text-[44px] md:leading-[1.1]">
            AI-native work OS.{" "}
            <span className="font-normal italic text-ink-medium">
              Preserve context, never switch apps.
            </span>
          </h2>
          <div className="grid grid-cols-[212px_212px_212px] gap-3 md:grid-cols-3 md:gap-5">
            {platformSurfaces.map((surface, index) => (
              <div
                key={surface.title}
                className="rounded-lg border border-paper-parchment bg-paper-white/70 p-4 md:p-7"
              >
                <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-medium md:mb-4 md:text-[11px] md:tracking-[0.18em]">
                  <span className="text-accent-cobalt">
                    No. {String(index + 1).padStart(2, "0")}
                  </span>
                </div>
                <h3 className="mb-1.5 font-display text-[16.5px] leading-[1.18] text-ink-black md:mb-3 md:text-[24px] md:leading-[1.15]">
                  {surface.title}
                </h3>
                <p className="text-[12.5px] leading-[1.48] text-ink-medium md:text-[15px] md:leading-[1.55]">
                  {surface.text}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function ContrastSection() {
  return (
    <section className="px-16 py-20">
      {/* Mobile collapses the 2-col comparison to a vertical stack (grid-
          cols-1) instead of overflowing sideways like Work/Platform — this
          is a direct A-vs-B comparison, better read top-to-bottom on a
          narrow screen than requiring the user to pan between the two
          cards. Desktop's 2-col grid is untouched. */}
      <div className="mx-auto max-w-[344px] md:max-w-[1180px]">
        <Kicker>Automation to augmentation</Kicker>
        <h2 className="mb-10 max-w-[680px] font-display text-[28px] leading-[1.12] tracking-[-0.015em] text-ink-black md:mb-12 md:text-[44px] md:leading-[1.08]">
          Secure research authorship and integrity.{" "}
          <span className="font-normal italic text-ink-medium">With llm-in-the-loop.</span>
        </h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 md:gap-6">
          <ContrastCard
            tone="muted"
            title="Human-in-the-loop AI"
            lines={[
              "The model produces the answer; the analyst is left to inspect and defend it after the fact.",
              "Reasoning, assumptions, and sources collapse into output that is difficult to audit.",
              "Judgment becomes a review step, separated from the working files where decisions are made.",
            ]}
          />
          <ContrastCard
            tone="primary"
            title="Simplesurface: llm-in-the-loop"
            lines={[
              "Research stays inside the analyst's workflow, gathering evidence and structuring work on request.",
              "Claims stay connected to sources, canvas artifacts, and the documents they support.",
              "Authorship stays with the analyst in native DOCX, PPTX, and XLSX outputs.",
            ]}
          />
        </div>
      </div>
    </section>
  );
}

function ContrastCard({
  tone,
  title,
  lines,
}: {
  tone: "muted" | "primary";
  title: string;
  lines: string[];
}) {
  const primary = tone === "primary";
  return (
    <div
      className={cn(
        "rounded-lg border p-4 md:p-8",
        primary
          ? "border-accent-amber/45 bg-paper-white"
          : "border-paper-parchment bg-paper-cream/40"
      )}
    >
      <h3
        className={cn(
          "mb-3 font-display text-[15.5px] md:mb-5 md:text-[22px]",
          primary ? "text-ink-black" : "text-ink-medium"
        )}
      >
        {title}
      </h3>
      <ul className="flex flex-col gap-2 md:gap-3">
        {lines.map((line) => (
          <li
            key={line}
            className="grid grid-cols-[14px_1fr] items-baseline gap-1.5 text-[12.5px] leading-[1.42] md:grid-cols-[18px_1fr] md:gap-2 md:text-[14.5px] md:leading-[1.5]"
          >
            <span className={primary ? "text-accent-cobalt" : "text-ink-light"}>
              {primary ? "+" : "-"}
            </span>
            <span className={primary ? "text-ink-dark" : "text-ink-medium"}>{line}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ClosingSection() {
  const clerk = useClerk();

  return (
    <section className="px-16 pb-24 pt-10 text-center">
      {/* This section's content (tagline + CTAs) is centered like the hero,
          so it needs the same phone-width narrowing — otherwise, centered
          on the artboard's shared anchor at its full 760px desktop width,
          only the middle sliver would be visible without panning. */}
      <div className="mx-auto max-w-[344px] md:max-w-[760px]">
        {/* markSize is a numeric prop (can't take a breakpoint) — same dual-
            lockup, wrapper-gated-visibility fix as the hero logo. */}
        <div className="mb-6 md:hidden">
          <SimplesurfaceLockup
            markSize={26}
            className="justify-center gap-2"
            wordmarkClassName="text-[22px] tracking-[-0.015em]"
          />
        </div>
        <div className="mb-10 hidden md:block">
          <SimplesurfaceLockup
            markSize={34}
            className="justify-center"
            wordmarkClassName="text-[31px] tracking-[-0.01em]"
          />
        </div>
        <p className="font-display text-[19px] leading-snug text-ink-black md:text-[28px] md:leading-tight">
          Software that speaks human.
        </p>
        <div
          data-canvas-interactive="true"
          className="nodrag nopan pointer-events-auto mt-6 flex items-center justify-center gap-2 md:mt-8 md:gap-3"
          onPointerDownCapture={(event) => event.stopPropagation()}
          onMouseDownCapture={(event) => event.stopPropagation()}
        >
          <AuthSlot
            signedIn={
              <a
                href={DASHBOARD_HREF}
                className="rounded-md bg-accent-amber px-5 py-2.5 text-[14px] font-medium text-on-accent shadow-[0_1px_2px_rgba(26,26,26,0.06)] transition-colors hover:bg-accent-amber-light md:px-6 md:py-3 md:text-[15px]"
              >
                {OPEN_APP_LABEL}
              </a>
            }
            signedOut={
              <>
                <button
                  type="button"
                  onClick={() => openClerkAuth(clerk, "signIn", { authBaseUrl: APP_URL })}
                  data-canvas-interactive="true"
                  className="rounded-md border border-paper-parchment bg-paper-white px-5 py-2.5 text-[14px] font-medium text-ink-dark shadow-[0_1px_2px_rgba(26,26,26,0.04)] transition-colors hover:border-ink-light md:px-6 md:py-3 md:text-[15px]"
                >
                  Sign in
                </button>
                <button
                  type="button"
                  onClick={() => openClerkAuth(clerk, "signUp", { authBaseUrl: APP_URL })}
                  data-canvas-interactive="true"
                  className="rounded-md bg-accent-amber px-5 py-2.5 text-[14px] font-medium text-on-accent shadow-[0_1px_2px_rgba(26,26,26,0.06)] transition-colors hover:bg-accent-amber-light md:px-6 md:py-3 md:text-[15px]"
                >
                  {marketingStartCta()}
                </button>
              </>
            }
          />
        </div>
      </div>
    </section>
  );
}

function Kicker({ children }: { children: ReactNode }) {
  return (
    <div className="mb-4 font-mono text-[11px] font-medium uppercase tracking-[0.18em] text-accent-amber-dark">
      {children}
    </div>
  );
}
