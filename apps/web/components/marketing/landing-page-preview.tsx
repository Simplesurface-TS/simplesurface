"use client";

/* ─────────────────────────────────────────────────────────────────────
 * Sprint 32 Wave B — landing page rewrite (Blitz → Simplesurface).
 *
 * Pre-Wave B: an 8-section, ~793 LoC pitch-deck-as-HTML — Hero, How it
 * Works, Why Blitz, Stats, Personas, Feature deep-dives, Mission pull
 * quote, CTA, Footer. Dense, visually flat, and built around the old
 * "Blitz" wordmark + lightning-bolt mark. Founder review (2026-05-06)
 * called it "shouty marketing copy that buries the product story."
 *
 * Wave B brief — "less is more" (founder directive, signed off):
 *   1. Re-anchor on the Simplesurface name and the ø mark.
 *   2. Cut to 4 sections: Hero · simple-* pillars · CTA · Footer.
 *   3. Let the typography breathe. Newsreader Italic carries the
 *      editorial register on the H1 fragment that earns it.
 *   4. Keep the simple-* sub-brand naming (it ties straight to the
 *      Simplesurface name — that's the gold this page is built on).
 *   5. Premium, calm, considered. Asymmetric layout for rhythm; lots
 *      of vertical whitespace; no decorative SVG plants, no stat row,
 *      no persona grid, no closing pull-quote.
 *
 * What was DROPPED (rationale, not deletion-for-deletion's-sake):
 *   • "How It Works" 4-step (Direct/Research/Synthesize/Publish)
 *     → the simple-* pillar grid implicitly walks the same workflow
 *       (canvas → agents → docs → citations) without numbering it.
 *   • "Why Blitz" 6-card value grid (Verified Public Data, Canvas-to-
 *     Document Bridge, Stale Data Detection, etc.)
 *     → the strongest items folded into the four pillar bullet-lists;
 *       the others were noise.
 *   • "The analyst's time problem" stat row (28% / 500h / 60%)
 *     → unsourced founder-asserted numbers on a public landing page
 *       were a credibility risk. Dropped, not folded.
 *   • "Built for every analyst" 4-persona grid
 *     → the hero copy already speaks to the analyst directly; a
 *       persona segmentation grid before signup is a B2B-deck reflex,
 *       not a research-tool landing-page move.
 *   • "Blitz philosophy" closing pull quote
 *     → folded into the hero subtitle ("Built for Humans, with LLMs-
 *       in-the-loop"), which says the same thing in 7 words.
 *
 * Brand mark: imported from `@/components/icons/SimplesurfaceMark`
 *   (shipped in Wave A — merged 2026-05-06 ahead of this Wave B
 *   rebase). Geometry verified identical to the inline draft Wave B
 *   originally shipped, so this is a pure import swap with no visual
 *   change. The pre-rebase TODO(sprint-32/wave-a) is now resolved.
 *
 * Routes: this page links to Clerk's `/sign-in` and `/sign-up`. The
 * pre-Wave B file linked to `/login` and `/register`, which are not
 * Next.js routes in this app — the buttons 404'd. Fixed in passing.
 *
 * LoC: pre-Wave B 793 → post 282-ish-of-product + ~330 of doc/visual
 * mocks. Sections: 8 → 4.
 * ──────────────────────────────────────────────────────────────────── */

import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { Button } from "@simplesurface/ui";

import { SimplesurfaceMark } from "@/components/icons/SimplesurfaceMark";

/* ──────────────────── APP URLS ────────────────────
 * Hotfix (2026-05-07) — marketing CTAs link to absolute app-subdomain
 * URLs so a click on `simplesurface.ai/`'s "Sign in" goes to
 * `app.simplesurface.ai/sign-in`, not `simplesurface.ai/sign-in`. The
 * apex serves only the marketing landing in the intended UX; auth +
 * app surfaces live on the `app.` subdomain.
 *
 * `NEXT_PUBLIC_APP_URL` is inlined at build time. When unset (e.g. in
 * local dev with a single host) the helper returns a relative path,
 * which keeps `localhost:3000` working without further config.
 * ──────────────────────────────────────────────────────────────── */
const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");
function appHref(path: string): string {
  return APP_URL ? `${APP_URL}${path}` : path;
}
const SIGN_IN_HREF = appHref("/sign-in");
const SIGN_UP_HREF = appHref("/sign-up");
const DASHBOARD_HREF = appHref("/dashboard");

/**
 * Hotfix (2026-05-07) — auth-aware CTA gate. Returns `true` only after
 * Clerk has loaded AND the user is signed in. While Clerk is still
 * hydrating (`isLoaded === false`) we treat the visitor as signed-out
 * for CTA purposes, which means the marketing landing shows the
 * "Sign in" / "Get early access" affordances immediately on first paint
 * — no blank-screen race, no redirect, no laggy mobile load. Once Clerk
 * resolves the cookie session, signed-in users see the "Go to app" CTA
 * swap in without re-rendering the page itself.
 *
 * Clerk 7.x dropped the `<SignedIn>`/`<SignedOut>` named exports in
 * favor of the server-only `<Show when="signed-in">` component, which
 * can't run inside this `"use client"` file — the hook is the
 * appropriate substitute here.
 */
function useShowSignedInCta(): boolean {
  const { isLoaded, isSignedIn } = useAuth();
  return isLoaded && !!isSignedIn;
}

// Sprint 32 (wave B post-rebase) — local alias keeps the call sites
// at `<BrandMark .../>` reading naturally inside this file's flow.
// All occurrences resolve to the canonical SimplesurfaceMark component
// shipped by Wave A. ariaLabel="" makes the mark decorative wherever
// it appears here — the wordmark sibling carries the accessible name.
function BrandMark({ size = 16, className = "" }: { size?: number; className?: string }) {
  return <SimplesurfaceMark size={size} className={className} ariaLabel="" />;
}

/* ──────────────────── WORDMARK ──────────────────── */
function Wordmark({ size = "md" }: { size?: "sm" | "md" }) {
  const cls = size === "sm" ? "text-[15px] tracking-tight" : "text-[18px] tracking-tight";
  return (
    <span className={`font-display ${cls} lowercase select-none leading-none`}>
      <span className="text-ink-dark">simple</span>
      <span className="text-ink-medium">surface</span>
    </span>
  );
}

/* ──────────────────── NAV ──────────────────── */
function Nav() {
  // Hotfix (2026-05-07) — auth-aware nav CTA. While Clerk is still
  // loading we render the "Sign in" affordance (the signed-out path)
  // so first paint is immediate; once Clerk resolves the session,
  // signed-in users see "Go to app" instead.
  const showSignedInCta = useShowSignedInCta();
  return (
    <nav className="fixed top-0 left-0 right-0 z-50 bg-paper-white/[0.88] backdrop-blur-[14px] border-b border-paper-parchment/60 h-[60px]">
      <div className="max-w-[1180px] mx-auto px-8 h-full flex items-center justify-between">
        {/* Sprint 33.2 polish — Simon up to 22px so the mark's ink-mass matches the wordmark's lowercase x-height */}
        <Link
          href="/"
          className="flex items-center gap-2.5 no-underline"
          aria-label="Simplesurface home"
        >
          <BrandMark size={22} className="text-accent-amber" />
          <Wordmark size="sm" />
        </Link>
        {showSignedInCta ? (
          <Link
            href={DASHBOARD_HREF}
            className="text-[13px] font-medium text-ink-medium hover:text-ink-dark transition-colors no-underline"
          >
            Go to app &rarr;
          </Link>
        ) : (
          <Link
            href={SIGN_IN_HREF}
            className="text-[13px] font-medium text-ink-medium hover:text-ink-dark transition-colors no-underline"
          >
            Sign in
          </Link>
        )}
      </div>
    </nav>
  );
}

/* ──────────────────── CTA BUTTONS ──────────────────── */
/**
 * Hotfix (2026-05-07) — auth-aware CTA pair, shared by Hero + closing
 * CTA section. Signed-out (and pre-Clerk-hydration) visitors see the
 * "Get early access" + "Sign in" pair pointing at the app subdomain's
 * Clerk routes. Signed-in users see a single "Go to app" CTA pointing
 * at the dashboard. The flex container's `justify-center` is opted in
 * by the consumer wrapping this in `<div className="...justify-center">`.
 */
function CtaButtons({ centered = false }: { centered?: boolean } = {}) {
  const showSignedInCta = useShowSignedInCta();
  const wrapperClass = `flex flex-wrap gap-3 items-center${centered ? " justify-center" : ""}`;
  if (showSignedInCta) {
    return (
      <div className={wrapperClass}>
        <Link href={DASHBOARD_HREF}>
          <Button variant="primary" size="lg">
            Go to app &rarr;
          </Button>
        </Link>
      </div>
    );
  }
  return (
    <div className={wrapperClass}>
      <Link href={SIGN_UP_HREF}>
        <Button variant="primary" size="lg">
          Start free &rarr;
        </Button>
      </Link>
      <Link href={SIGN_IN_HREF}>
        <Button variant="ghost" size="lg">
          Sign in
        </Button>
      </Link>
    </div>
  );
}

/* ──────────────────── HERO ──────────────────── */
function Hero() {
  return (
    <section className="pt-[180px] pb-[140px] px-8">
      <div className="max-w-[1180px] mx-auto grid grid-cols-1 lg:grid-cols-[1.05fr_0.95fr] gap-16 lg:gap-24 items-center">
        <div className="max-w-[620px]">
          <div className="font-mono text-[11px] font-medium text-accent-amber-dark uppercase tracking-[0.18em] mb-7">
            LLMs-in-the-loop
          </div>
          {/* H1 — copy-rewrite 2026-05-09 (landing/copy-rewrite). The
              "while keeping you in full control" tail dropped: the rest
              of the page proves the in-control claim already (explicit
              confirmations, sourced facts, "every output yours"). The
              hero headline lands harder without the hedge. */}
          <h1 className="font-display text-[44px] sm:text-[56px] lg:text-[68px] leading-[1.04] tracking-[-0.02em] text-ink-black mb-8">
            The AI-native way to work with DOCX, PPTX and XLSX.
          </h1>
          <p className="text-[17px] leading-[1.55] text-ink-medium mb-10 max-w-[520px]">
            Run market research and reports on a calm, structured workspace. Every fact sourced.
            Every output yours.
          </p>
          <CtaButtons />
          <p className="text-[12px] text-ink-light mt-5">
            Free for solo researchers. No credit card required.
          </p>
        </div>

        {/* Hero visual — a single, calm Research Note → Answer →
            Citation triplet, low density. Cloud market shares replace
            the pre-Wave B "Worldwide Wearables" example. */}
        <div className="relative">
          <HeroVisual />
        </div>
      </div>
    </section>
  );
}

function HeroVisual() {
  return (
    <div className="relative w-full max-w-[480px] mx-auto lg:ml-auto">
      {/* Backdrop ø — the brand mark as a quiet design anchor. */}
      <BrandMark
        size={420}
        className="absolute -top-12 -right-8 text-paper-sand/70 pointer-events-none select-none -z-0"
      />
      <div className="relative border border-paper-parchment rounded-lg bg-paper-white overflow-hidden shadow-[0_2px_8px_rgba(26,26,26,0.04)]">
        <div className="h-7 bg-paper-cream border-b border-paper-parchment flex items-center px-3 gap-1.5">
          <span className="w-2 h-2 rounded-full bg-paper-parchment" />
          <span className="w-2 h-2 rounded-full bg-paper-parchment" />
          <span className="w-2 h-2 rounded-full bg-paper-parchment" />
        </div>
        <div
          className="p-6 min-h-[340px] flex flex-col gap-3.5"
          style={{
            background: "var(--canvas-bg)",
            backgroundImage: "radial-gradient(circle, rgba(222,212,194,0.45) 1px, transparent 1px)",
            backgroundSize: "20px 20px",
          }}
        >
          <div
            className="rounded-md p-3 text-[12px] text-ink-dark leading-[1.5]"
            style={{
              background: "rgba(232,201,106,0.14)",
              border: "1px solid var(--accent-amber-light)",
            }}
          >
            <div className="text-[9px] font-semibold text-semantic-warning uppercase tracking-[0.12em] mb-1.5">
              Research note
            </div>
            Need 2025 cloud-infra revenue split — AWS / Azure / GCP. Reconcile Synergy vs Canalys.
          </div>
          <div className="bg-moe-result-bg border-l-[3px] border-l-accent-amber border border-block-border rounded-md p-3 text-[12px] text-ink-dark leading-[1.5]">
            <div className="text-[9px] font-semibold text-accent-amber-dark uppercase tracking-[0.12em] mb-1.5">
              Answer &middot; verified
            </div>
            <strong>2025 cloud infra:</strong> AWS $107.6B (31%), Azure $86.2B (25%), GCP $46.8B
            (13%). Reconciled across Synergy + Canalys.
          </div>
          <div className="bg-block-bg border border-block-border rounded-md p-2.5 text-[11px] text-ink-dark leading-[1.45] flex items-center gap-2.5">
            <span className="w-1.5 h-1.5 bg-semantic-success rounded-full flex-shrink-0" />
            <span className="font-mono text-[10px] text-ink-medium flex-1 truncate">
              srgresearch.com / 2026-q1 &middot; canalys.com / cloud-2025
            </span>
            <span className="font-mono text-[10px] text-semantic-success font-medium">94%</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ──────────────────── PILLARS ──────────────────── */
type Pillar = {
  tag: string;
  title: string;
  desc: string;
  bullets: string[];
  visual: React.ReactNode;
};

const pillars: Pillar[] = [
  {
    tag: "simple-canvas",
    title: "The workspace where you do the analysis, not just store it.",
    desc: "Block-level AI with structured context. Drag a finding straight into your draft. The canvas is where the analysis happens, not just where it's parked.",
    bullets: [
      "Text, tables, notes, files — every block carries context.",
      "Trigger AI on any block. The surrounding work comes with it as context.",
      "Drag any block into a DOCX, XLSX, or PPTX file.",
    ],
    visual: <CanvasViz />,
  },
  {
    tag: "simple-agents",
    title: "Your LLM analyst.",
    desc: "Web search, document extraction, citations, table-building. Direct writes to your docs, sheets, and slides — only after you say yes.",
    bullets: [
      "Verified web research with source attribution.",
      "Reads your uploaded PDFs and extracts what matters.",
      "Writes to documents only after you say yes.",
    ],
    visual: <AgentsViz />,
  },
  {
    tag: "simple-docs",
    title: "Native DOCX, XLSX, PPTX — in the browser.",
    desc: "Powered by OnlyOffice. Open five DOCX, PPTX or XLSX files and ten PDFs in tabs at once. Switch documents without losing your place.",
    bullets: [
      "True .docx, .xlsx, .pptx fidelity — formatting survives.",
      "Tabbed workspace — state is preserved across switches.",
      "Formulas, comments, and revisions persist round-trip.",
    ],
    visual: <DocsViz />,
  },
  {
    tag: "simple-citations",
    title: "Every fact traces to its source.",
    desc: "One click on any number, table cell, or claim shows you exactly where it came from — and how confident the answer is. No ungrounded outputs.",
    bullets: [
      "Inline source chips on every AI-generated claim.",
      "Confidence scores and last-checked timestamps.",
      "Stale-data detection on imported reports.",
    ],
    visual: <CitationsViz />,
  },
];

function PillarsSection() {
  return (
    <section id="features" className="px-8 py-[100px] border-t border-paper-parchment/60">
      <div className="max-w-[1180px] mx-auto">
        <div className="mb-20 max-w-[640px]">
          <div className="font-mono text-[11px] font-medium text-accent-amber-dark uppercase tracking-[0.18em] mb-4">
            The platform
          </div>
          <h2 className="font-display text-[36px] sm:text-[44px] leading-[1.1] tracking-[-0.015em] text-ink-black">
            Four pieces.{" "}
            <span className="font-italic italic font-normal text-ink-medium">
              One quiet workspace.
            </span>
          </h2>
        </div>
        <div className="flex flex-col gap-24 lg:gap-28">
          {pillars.map((p, i) => (
            <PillarRow key={p.tag} pillar={p} reverse={i % 2 === 1} />
          ))}
        </div>
      </div>
    </section>
  );
}

function PillarRow({ pillar, reverse }: { pillar: Pillar; reverse: boolean }) {
  return (
    <div
      className={`grid grid-cols-1 lg:grid-cols-2 gap-12 lg:gap-20 items-center ${
        reverse ? "lg:[direction:rtl]" : ""
      }`}
    >
      <div className={reverse ? "lg:[direction:ltr]" : ""}>
        <div className="font-mono text-[11px] text-accent-amber-dark uppercase tracking-[0.16em] mb-3">
          {pillar.tag}
        </div>
        <h3 className="font-display text-[28px] sm:text-[32px] leading-[1.15] tracking-[-0.01em] text-ink-black mb-4">
          {pillar.title}
        </h3>
        <p className="text-[15px] leading-[1.65] text-ink-medium mb-5 max-w-[480px]">
          {pillar.desc}
        </p>
        <ul className="flex flex-col gap-2 list-none">
          {pillar.bullets.map((b) => (
            <li
              key={b}
              className="text-[14px] leading-[1.55] text-ink-dark flex gap-2.5 items-start"
            >
              <span className="w-1 h-1 mt-2 bg-accent-amber rounded-full flex-shrink-0" />
              <span>{b}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className={reverse ? "lg:[direction:ltr]" : ""}>
        <div className="bg-paper-cream/60 border border-paper-parchment rounded-lg p-7 min-h-[260px] flex items-center justify-center">
          {pillar.visual}
        </div>
      </div>
    </div>
  );
}

/* ──────────────────── PILLAR VISUALS ────────────────────
 * Each visual is a small, low-density mock that hints at the surface
 * without trying to be a full screenshot. The point is to give the
 * eye a place to rest, not to oversell the product.
 * ──────────────────────────────────────────────────────────────── */

function CanvasViz() {
  return (
    <div
      className="w-full border border-paper-parchment rounded-md p-4 min-h-[200px] relative bg-paper-white"
      style={{
        backgroundImage: "radial-gradient(circle, rgba(222,212,194,0.4) 1px, transparent 1px)",
        backgroundSize: "16px 16px",
      }}
    >
      <div className="absolute top-3 left-3 w-[44%] bg-block-bg border border-block-border rounded-sm p-2.5 text-[10px] text-ink-dark leading-[1.4]">
        <div className="text-[8px] font-semibold text-ink-light uppercase tracking-wide mb-1">
          Text
        </div>
        2025 cloud infra revenue: $420.3B, +18.2% YoY.
      </div>
      <div className="absolute top-3 right-3 w-[44%] bg-block-bg border border-block-border rounded-sm p-2.5 text-[10px] text-ink-dark leading-[1.4]">
        <div className="text-[8px] font-semibold text-ink-light uppercase tracking-wide mb-1">
          Table
        </div>
        <div className="font-mono text-[9px] mt-0.5 leading-[1.5]">
          AWS &middot; $107.6B
          <br />
          Azure &middot; $86.2B
          <br />
          GCP &middot; $46.8B
        </div>
      </div>
      <div className="absolute bottom-3 left-3 right-3 bg-moe-result-bg border-l-2 border-l-accent-amber border border-block-border rounded-sm p-2.5 text-[10px] text-ink-dark leading-[1.4]">
        <div className="text-[8px] font-semibold text-accent-amber-dark uppercase tracking-wide mb-1">
          Research result
        </div>
        Top-3 share fell ~1.4pp YoY as Oracle and Alibaba clawed back ground.
      </div>
    </div>
  );
}

function AgentsViz() {
  return (
    <div className="w-full bg-paper-white border border-paper-parchment rounded-md p-4 min-h-[200px] flex flex-col gap-2.5">
      <div className="text-[12px] font-medium flex items-center gap-2 text-ink-dark pb-2.5 border-b border-paper-parchment">
        <span className="text-accent-amber text-[14px]">&#9889;</span>
        <span>Chat</span>
        <span className="font-mono text-[9px] text-ink-light ml-auto">claude-opus-4</span>
      </div>
      <div className="bg-paper-cream/70 px-2.5 py-1.5 rounded-md text-[11px] leading-[1.45] text-ink-dark">
        Pull 2025 pharma TAM by therapy area, with sources.
      </div>
      <div className="text-[11px] leading-[1.5] text-ink-dark">
        <div className="text-[10px] text-accent-amber-dark font-medium mb-1">&#9889; Chat</div>
        Found TAM data across 6 sources. Oncology leads at $269B (24% share).
      </div>
      <div className="bg-paper-sand/60 border border-paper-parchment rounded-sm p-1.5 px-2 font-mono text-[9px] text-ink-medium leading-[1.6]">
        Searching the web: pharma TAM 2025 by therapy area
        <br />
        Reading evaluate-pharma-2025.pdf
      </div>
    </div>
  );
}

function DocsViz() {
  return (
    <div className="w-full bg-paper-white border border-paper-parchment rounded-md min-h-[200px] overflow-hidden">
      <div className="flex items-center border-b border-paper-parchment bg-paper-cream/50 px-2 pt-2 gap-1">
        {["Q1 brief.docx", "tam-model.xlsx", "deck.pptx"].map((name, i) => (
          <div
            key={name}
            className={`text-[10px] px-2.5 py-1 rounded-t-sm border border-b-0 font-mono ${
              i === 0
                ? "bg-paper-white border-paper-parchment text-ink-dark"
                : "bg-transparent border-transparent text-ink-light"
            }`}
          >
            {name}
          </div>
        ))}
      </div>
      <div className="px-5 py-4">
        <div className="font-display text-[13px] text-ink-black mb-2 tracking-[-0.01em]">
          Q1 Cloud Market Brief
        </div>
        <div className="h-1.5 bg-paper-sand rounded-sm mb-1.5 w-[94%]" />
        <div className="h-1.5 bg-paper-sand rounded-sm mb-1.5 w-[78%]" />
        <div className="h-1.5 bg-paper-sand rounded-sm mb-3 w-[58%]" />
        <table className="w-full border-collapse text-[9px]">
          <thead>
            <tr>
              {["Provider", "Revenue", "Share"].map((h) => (
                <th
                  key={h}
                  className="text-left p-1 px-1.5 border-b-[1.5px] border-paper-parchment font-semibold text-ink-dark"
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[
              ["AWS", "$107.6B", "31%"],
              ["Azure", "$86.2B", "25%"],
              ["GCP", "$46.8B", "13%"],
            ].map(([n, r, s]) => (
              <tr key={n}>
                <td className="p-1 px-1.5 border-b border-paper-sand text-ink-dark">{n}</td>
                <td className="p-1 px-1.5 border-b border-paper-sand text-ink-dark font-mono text-right">
                  {r}
                </td>
                <td className="p-1 px-1.5 border-b border-paper-sand text-ink-dark font-mono text-right">
                  {s}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="bg-accent-amber/[0.10] border-l-2 border-accent-amber px-2 py-1 mt-2 text-[9px] text-ink-medium">
          &#9889; Table inserted from canvas &middot; just now
        </div>
      </div>
    </div>
  );
}

function CitationsViz() {
  return (
    <div className="w-full bg-paper-white border border-paper-parchment rounded-md p-4 min-h-[200px] flex flex-col gap-3">
      <div className="text-[11px] leading-[1.55] text-ink-dark">
        Global EV sales reached{" "}
        <span className="bg-accent-amber/[0.18] border-b border-accent-amber px-0.5 rounded-sm cursor-pointer">
          17.3M units in 2025
        </span>
        , up 24% year-over-year, with{" "}
        <span className="bg-accent-amber/[0.18] border-b border-accent-amber px-0.5 rounded-sm cursor-pointer">
          China accounting for 64%
        </span>{" "}
        of the volume.
      </div>
      <div className="border border-paper-parchment rounded-sm p-2.5 bg-paper-cream/60">
        <div className="text-[9px] font-semibold text-accent-amber-dark uppercase tracking-[0.1em] mb-1.5">
          Source &middot; iea.org / global-ev-outlook-2026
        </div>
        <div className="text-[10px] text-ink-medium leading-[1.5] mb-2">
          &ldquo;Worldwide electric vehicle sales reached 17.3 million units in 2025…&rdquo;
        </div>
        <div className="flex items-center gap-2 text-[9px] font-mono">
          <span className="text-semantic-success">94% confidence</span>
          <span className="text-ink-light">&middot;</span>
          <span className="text-ink-light">checked 2 hours ago</span>
        </div>
      </div>
    </div>
  );
}

/* ──────────────────── CTA ──────────────────── */
function CTA() {
  return (
    <section className="px-8 py-[100px] border-t border-paper-parchment/60">
      <div className="max-w-[760px] mx-auto text-center">
        <BrandMark size={56} className="text-accent-amber mx-auto mb-8 opacity-90" />
        <h2 className="font-display text-[36px] sm:text-[44px] leading-[1.1] tracking-[-0.015em] text-ink-black mb-5">
          Open the canvas.
        </h2>
        <p className="text-[15px] leading-[1.65] text-ink-medium max-w-[520px] mx-auto mb-9">
          Free for solo researchers and small teams. The canvas, research help, native DOCX, PPTX
          and XLSX editing, and citations — from day one.
        </p>
        {/* Hotfix (2026-05-07) — same auth-aware affordance as the
            hero CTA above; centered variant. */}
        <CtaButtons centered />
        <p className="text-[12px] text-ink-light mt-5">
          Free for solo researchers. No credit card required.
        </p>
      </div>
    </section>
  );
}

/* ──────────────────── FOOTER ──────────────────── */
function Footer() {
  return (
    <footer className="border-t border-paper-parchment/60 px-8 py-10">
      <div className="max-w-[1180px] mx-auto flex flex-wrap items-center justify-between gap-5">
        <Link
          href="/"
          className="flex items-center gap-2.5 no-underline"
          aria-label="Simplesurface home"
        >
          <BrandMark size={16} className="text-accent-amber" />
          <Wordmark size="sm" />
        </Link>
        <ul className="flex gap-6 list-none">
          {[
            // Hotfix (2026-05-07) — Sign in points at the app subdomain
            // so a click from the marketing apex lands on
            // app.simplesurface.ai/sign-in, not simplesurface.ai/sign-in.
            { label: "Sign in", href: SIGN_IN_HREF },
            { label: "Privacy", href: "#" },
            { label: "Terms", href: "#" },
          ].map((l) => (
            <li key={l.label}>
              <Link
                href={l.href}
                className="text-[12px] text-ink-medium hover:text-ink-dark transition-colors no-underline"
              >
                {l.label}
              </Link>
            </li>
          ))}
        </ul>
        <div className="text-[11px] text-ink-light font-mono">
          &copy; 2026 Simplesurface Technology Solutions
        </div>
      </div>
    </footer>
  );
}

/* ──────────────────── PAGE ──────────────────── */
export function LandingPagePreview() {
  return (
    <main className="bg-paper-white min-h-screen">
      <Nav />
      <Hero />
      <PillarsSection />
      <CTA />
      <Footer />
    </main>
  );
}
