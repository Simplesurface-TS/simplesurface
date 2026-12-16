/**
 * Signed-out landing v9 (founder-approved 24 Nov 2026). Source: docs/design/landing-v9.html on branch
 * design/landing-v9. Server-rendered; the interactive parts are small client islands:
 *   - HeroAsk: the question box (sign-up sheet carrying the question)
 *   - Storyboard: the eight-step loop of the app
 *   - BoardReveal: the board's one-time rise-in
 *   - AuthSlot: Sign in / Start with $2, or "Open the app" when signed in
 *   - LibraryPreview: the Library's featured publication, loaded only as it nears the screen
 * Styles: landing-v9.module.css, every rule scoped under the page root.
 */

import Link from "next/link";
import { AuthSlot } from "@/components/marketing/account-links";
import { appHref } from "@/components/marketing/app-href";
import { LANDING_FOOTER_NOTICE, OPEN_APP_LABEL } from "@/components/marketing/marketing-labels";
import { BoardReveal } from "./BoardReveal";
import { HeroAsk } from "./HeroAsk";
import { LibraryPreview } from "./LibraryPreview";
import { SourceAvailableBlock, SourceAvailableFooterLine } from "./SourceAvailable";
import { Storyboard } from "./Storyboard";
import { LANDING_POSITIONING } from "./landing-copy";
import { landingGeist } from "./landing-font";
import styles from "./landing-v9.module.css";
import { BOARD, EXAMPLE_LABEL, HERO, NAV, PRICE, WALL, landingStartCta } from "./landing-v9-copy";

const SIGN_IN = appHref("/sign-in");
const SIGN_UP = appHref("/sign-up");
const APP_HOME = appHref("/dashboard");

const FOOTER_LINKS = [
  { label: "Pricing", href: "/pricing" },
  { label: "Docs", href: "/docs" },
  { label: "Privacy", href: "/legal/privacy" },
  { label: "Terms", href: "/legal/terms" },
] as const;

const MONO: React.CSSProperties = { fontFamily: "var(--font-mono)" };

function Nav() {
  const start = landingStartCta();
  return (
    <nav aria-label="Main">
      <Link className="mark" href="/" aria-label="Simplesurface home">
        <svg
          width="26"
          height="26"
          viewBox="0 0 32 32"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="16" cy="16" r="10" />
          <line x1="24" y1="4" x2="8" y2="28" />
          <circle cx="21" cy="14" r="1.1" fill="currentColor" stroke="none" />
        </svg>
        simplesurface
      </Link>
      <div className="navr">
        <a className="hide" href="#pricing" data-testid="nav-pricing">
          {NAV.pricing}
        </a>
        <Link className="hide" href="/docs" data-testid="nav-docs">
          {NAV.docs}
        </Link>
        <AuthSlot
          signedIn={
            <Link className="btn" href={APP_HOME} data-testid="nav-open-app">
              {OPEN_APP_LABEL}
            </Link>
          }
          signedOut={
            <>
              <Link href={SIGN_IN} data-testid="nav-sign-in">
                {NAV.signIn}
              </Link>
              <Link className="btn" href={SIGN_UP} data-testid="nav-start-cta">
                {start}
              </Link>
            </>
          }
        />
      </div>
    </nav>
  );
}

function Hero() {
  return (
    <section className="hero" id="top" data-testid="landing-hero">
      <h1>
        {HERO.titleLead} <b>{HERO.titleBold}</b>
      </h1>
      <p className="lede" data-testid="landing-positioning-line">
        {LANDING_POSITIONING.line}
      </p>
      <HeroAsk />
    </section>
  );
}

/** A slide in the wall, drawn in container units so one markup serves every size. */
function Slide({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return (
    <div className={`sl ${className}`.trim()}>
      <div className="in">{children}</div>
    </div>
  );
}

function PaceKpis({ withSources, traced }: { withSources: boolean; traced: boolean }) {
  const kpis = [
    ["1.0", "m", "Public points, end-2025", "Source 1", ""],
    ["3.5", "m", "Needed by 2030", "Source 2", traced ? "tr" : ""],
    ["150", "k/yr", "Installed a year now", "Source 3", ""],
    ["500", "k/yr", "Needed a year to 2030", "Sources 3, 4", "k"],
  ] as const;
  return (
    <div className="bd">
      <div className="kpis">
        {kpis.map(([v, u, d, c, k]) => (
          <div key={d} className={`kpi ${k}`.trim()}>
            <div className="v n">
              {v}
              <small>{u}</small>
            </div>
            <div className="d">{d}</div>
            {withSources ? <div className="c">{c}</div> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function Wall() {
  const share = [
    ["Netherlands", "190k", "19.0%", "3.8cqw", true],
    ["Germany", "160k", "16.0%", "3.2cqw", false],
    ["France", "150k", "15.0%", "3cqw", false],
    ["Belgium", "75k", "7.5%", "1.5cqw", false],
    ["Italy", "60k", "6.0%", "1.2cqw", false],
    ["Rest of Europe", "365k", "36.5%", "7.3cqw", false],
  ] as const;
  return (
    <section className="show" data-testid="landing-wall">
      <div className="sh2">
        <h2>{WALL.heading}</h2>
        <p>{WALL.body}</p>
      </div>
      <p className="example wall-example">{EXAMPLE_LABEL}</p>
      <div className="wall" role="group" aria-label={WALL.label}>
        <Slide className="cover w3">
          <div className="lab">
            <span>For the board · November 2026</span>
            <span>8 slides</span>
          </div>
          <div className="big">
            Europe must <b>more than triple</b> its public charging by 2030
          </div>
          <div className="meta">
            <span>4 sources</span>
            <span>3 options</span>
            <span>1 recommendation</span>
          </div>
          <div className="ft">
            <span>simplesurface</span>
            <span>01 / 08</span>
          </div>
        </Slide>

        <Slide className="w3">
          <div className="lab">
            <span>04 · The pace</span>
            <span>EV charging in Europe</span>
          </div>
          <div className="tt">
            Installs must rise to <b>500k a year</b>
          </div>
          <PaceKpis withSources traced={false} />
          <div className="ft">
            <span>Sources: 1, 2, 3, 4</span>
            <span>04 / 08</span>
          </div>
        </Slide>

        <Slide className="w2">
          <div className="lab">
            <span>02 · Today</span>
            <span>EV charging in Europe</span>
          </div>
          <div className="tt" style={{ fontSize: "4.4cqw" }}>
            About <b>1.0 million</b> public points
          </div>
          <div className="bd">
            <table className="t">
              <thead>
                <tr>
                  <th>Market</th>
                  <th className="r">Points</th>
                  <th className="r">Share</th>
                </tr>
              </thead>
              <tbody>
                {share.map(([m, p, s, w, f]) => (
                  <tr key={m} className={f ? "f" : undefined}>
                    <td>{m}</td>
                    <td className="r">{p}</td>
                    <td className="r">
                      {s}
                      <span className="mini" style={{ width: w }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ft">
            <span>End-2025 · Source: 1</span>
            <span>02 / 08</span>
          </div>
        </Slide>

        <Slide className="w2">
          <div className="lab">
            <span>06 · Where they are</span>
            <span>EV charging in Europe</span>
          </div>
          <div className="tt" style={{ fontSize: "4.4cqw" }}>
            Five markets hold <b>most points</b>
          </div>
          <div className="bd">
            <svg
              viewBox="0 0 500 200"
              role="img"
              aria-label="The five largest markets by size and growth"
            >
              <g style={MONO} fontSize="11" fill="#5f5a52">
                <line x1="40" y1="10" x2="40" y2="180" stroke="#1a1a1a" />
                <line x1="40" y1="180" x2="490" y2="180" stroke="#1a1a1a" />
                <line x1="265" y1="10" x2="265" y2="180" stroke="#e4ddd0" strokeDasharray="4 4" />
                <line x1="40" y1="95" x2="490" y2="95" stroke="#e4ddd0" strokeDasharray="4 4" />
                <circle cx="421" cy="130" r="33" fill="#1f6e6b" opacity=".9" />
                <text x="421" y="134" textAnchor="middle" fill="#fff" fontSize="12">
                  NL
                </text>
                <circle cx="364" cy="52" r="30" fill="#cbc3b5" />
                <text x="364" y="56" textAnchor="middle" fill="#1a1a1a" fontSize="12">
                  DE
                </text>
                <circle cx="320" cy="140" r="29" fill="#cbc3b5" />
                <text x="320" y="144" textAnchor="middle" fill="#1a1a1a" fontSize="12">
                  FR
                </text>
                <circle cx="202" cy="120" r="21" fill="#cbc3b5" />
                <text x="202" y="124" textAnchor="middle" fill="#1a1a1a" fontSize="12">
                  BE
                </text>
                <circle cx="160" cy="48" r="19" fill="#cbc3b5" />
                <text x="160" y="52" textAnchor="middle" fill="#1a1a1a" fontSize="12">
                  IT
                </text>
                <text x="490" y="196" textAnchor="end">
                  Public points →
                </text>
                <text x="46" y="20">
                  Growth ↑
                </text>
              </g>
            </svg>
          </div>
          <div className="ft">
            <span>Circle size: points · Sources: 1, 3</span>
            <span>06 / 08</span>
          </div>
        </Slide>

        <Slide className="w2">
          <div className="lab">
            <span>07 · Who pays</span>
            <span>EV charging in Europe</span>
          </div>
          <div className="tt" style={{ fontSize: "4.4cqw" }}>
            Operators fund <b>most new points</b>
          </div>
          <div className="bd">
            <svg
              viewBox="0 0 500 190"
              style={{ flex: "1 1 0", minHeight: 0 }}
              role="img"
              aria-label="Bridge from 1.0 to 3.5 million public charge points, by who pays"
            >
              <g style={MONO} fontSize="11" fill="#5f5a52">
                <rect x="15" y="135" width="70" height="45" fill="#cbc3b5" />
                <text x="50" y="127" textAnchor="middle" fill="#1a1a1a" fontSize="13">
                  1.0
                </text>
                <rect x="115" y="72" width="70" height="63" fill="#1f6e6b" />
                <text x="150" y="65" textAnchor="middle" fill="#1a1a1a" fontSize="13">
                  +1.4
                </text>
                <rect x="215" y="40.5" width="70" height="31.5" fill="#1f6e6b" />
                <text x="250" y="33.5" textAnchor="middle" fill="#1a1a1a" fontSize="13">
                  +0.7
                </text>
                <rect x="315" y="22.5" width="70" height="18" fill="#1f6e6b" />
                <text x="350" y="15.5" textAnchor="middle" fill="#1a1a1a" fontSize="13">
                  +0.4
                </text>
                <rect x="415" y="22.5" width="70" height="157.5" fill="#1a1a1a" />
                <text x="450" y="15.5" textAnchor="middle" fill="#1a1a1a" fontSize="13">
                  3.5
                </text>
                <line x1="0" y1="180" x2="500" y2="180" stroke="#1a1a1a" strokeWidth="1" />
              </g>
            </svg>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(5,1fr)",
                font: "400 1.1cqw var(--mono)",
                color: "var(--s-2)",
                textAlign: "center",
                marginTop: ".8cqw",
              }}
            >
              <span>End-2025</span>
              <span>Operators</span>
              <span>Utilities</span>
              <span>Governments</span>
              <span>2030</span>
            </div>
          </div>
          <div className="ft">
            <span>Million points · Sources: 1, 2, 4</span>
            <span>07 / 08</span>
          </div>
        </Slide>

        <Slide className="w3">
          <div className="lab">
            <span>05 · The bottleneck</span>
            <span>EV charging in Europe</span>
          </div>
          <div className="tt">
            Grid connection <b>sets the pace</b> to 2030
          </div>
          <div className="bd">
            <div className="tl">
              {(
                [
                  ["2026", "Faster grid connection rules", false],
                  ["2027", "Grid upgrades funded in five markets", true],
                  ["2028", "Motorway charging targets checked", false],
                  ["2029", "Connection waits cut to months", false],
                  ["2030", "3.5 million public points needed", false],
                ] as const
              ).map(([y, x, k]) => (
                <div key={y} className={k ? "ev k" : "ev"}>
                  <div className="y">{y}</div>
                  <div className="x">{x}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="ft">
            <span>Sources: 2, 4</span>
            <span>05 / 08</span>
          </div>
        </Slide>

        <Slide className="w3">
          <div className="lab">
            <span>08 · The decision</span>
            <span>EV charging in Europe</span>
          </div>
          <div className="tt">
            Fund <b>grid connections</b> first, then sites
          </div>
          <div className="bd">
            <div className="opts">
              {(
                [
                  [
                    "Option 1",
                    "Fund sites only",
                    "Quick to announce; many sites wait for the grid.",
                    "2.4m",
                    false,
                  ],
                  [
                    "Option 2 · Recommended",
                    "Grid connections first",
                    "Unblocks the 500k-a-year pace.",
                    "3.5m",
                    true,
                  ],
                  [
                    "Option 3",
                    "Wait for 2027",
                    "No cost now; the gap widens each year.",
                    "1.9m",
                    false,
                  ],
                ] as const
              ).map(([h, w, p, m, k]) => (
                <div key={h} className={k ? "opt k" : "opt"}>
                  <div className="h">{h}</div>
                  <div className="w">{w}</div>
                  <div className="p">{p}</div>
                  <div className="m n">{m}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="ft">
            <span>Public points by 2030, estimate · Sources: 2, 4</span>
            <span>08 / 08</span>
          </div>
        </Slide>
      </div>
      <div className="acts">
        {WALL.actions.map((a) => (
          <span key={a} className="pill">
            {a}
          </span>
        ))}
      </div>
    </section>
  );
}

function CoverBig() {
  return (
    <div className="big">
      Europe must <b>more than triple</b> its public charging by 2030
    </div>
  );
}

function Board() {
  return (
    <section className="story" id="story" data-testid="landing-board">
      <div className="sh2">
        <h2>{BOARD.heading}</h2>
        <p>{BOARD.body}</p>
      </div>
      <p className="example board-example">{EXAMPLE_LABEL}</p>
      <p className="swipe" aria-hidden="true">
        {BOARD.swipe}
      </p>
      {/* The board scrolls sideways on narrow screens; a scrollable region must take focus so a keyboard can
          scroll it (WCAG 2.1.1, axe scrollable-region-focusable). */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <div className="bscroll" tabIndex={0} role="region" aria-label={BOARD.label}>
        <BoardReveal>
          <svg className="wires" viewBox="0 0 1120 780" aria-hidden="true">
            <path d="M314 196 C 340 196, 340 150, 366 150" />
            <path d="M786 120 C 806 120, 806 150, 826 150" />
            <path d="M572 290 C 572 320, 556 330, 556 366" />
            <path d="M310 560 C 344 560, 350 520, 384 520" />
            <path d="M724 560 C 756 560, 762 590, 796 590" />
          </svg>

          <p className="note2" style={{ left: 28, top: 44 }}>
            <i>1</i>
            {BOARD.notes[0]}
          </p>
          <div className="bc" style={{ left: 24, top: 84, width: 290 }}>
            <div className="ct">Source [2]</div>
            <blockquote className="q">
              “…around 3.5 million public charging points will be needed across the EU by 2030.”
            </blockquote>
            <div className="sm">European Commission · 2025</div>
            <div className="okl">✓ Supported by this source</div>
          </div>

          <div className="bc slc" style={{ left: 366, top: 52, width: 420 }}>
            <Slide>
              <div className="lab">
                <span>04 · The pace</span>
                <span>EV charging in Europe</span>
              </div>
              <div className="tt">
                Installs must rise to <b>500k a year</b>
              </div>
              <PaceKpis withSources={false} traced />
              <div className="ft">
                <span>Sources: 1, 2, 3, 4</span>
                <span>04 / 08</span>
              </div>
            </Slide>
          </div>

          <p className="note2" style={{ left: 830, top: 22 }}>
            <i>2</i>
            {BOARD.notes[1]}
          </p>
          <div className="bc" style={{ left: 826, top: 62, width: 270 }}>
            <div className="ct">Team</div>
            <div className="m2">
              <span className="av2" style={{ background: "#1c2b44" }}>
                TM
              </span>
              <div>
                <b>Tom</b> <span className="tm">10:42</span>
                <br />
                Slide 5 now cites the Commission report.
              </div>
            </div>
            <div className="m2">
              <span className="av2" style={{ background: "#1f6e6b" }}>
                AK
              </span>
              <div>
                <b>Anna</b> <span className="tm">10:45</span>
                <br />
                Good. I&apos;ll present it on Thursday.
              </div>
            </div>
            <div className="lockl">
              <span className="dot" />
              Tom is editing, since 10:42
            </div>
          </div>

          <div className="bc" style={{ left: 40, top: 470, width: 270 }}>
            <div className="ct">People · 3 of 5</div>
            {(
              [
                ["AK", "#1f6e6b", "Anna", "Owner"],
                ["TM", "#1c2b44", "Tom", "Can edit"],
                ["RS", "#b3532c", "Rosa", "Can view"],
              ] as const
            ).map(([i, c, n, r]) => (
              <div key={n} className="pr">
                <span className="av2" style={{ background: c }}>
                  {i}
                </span>
                {n}
                <span className="rl">{r}</span>
              </div>
            ))}
            <span className="pill2">Copy invite link</span>
          </div>

          <p className="note2" style={{ left: 388, top: 330 }}>
            <i>3</i>
            {BOARD.notes[2]}
          </p>
          <div className="bc" style={{ left: 384, top: 366, width: 340 }}>
            <div className="who2">
              <span className="av2" style={{ background: "#1f6e6b" }}>
                AK
              </span>
              <div>
                Anna<small>shared a deck</small>
              </div>
            </div>
            <p className="pt">
              Europe must more than triple its public EV charging by 2030. Here is what we think the
              board should do.
            </p>
            <div className="prev2">
              <Slide className="cover">
                <div className="lab">
                  <span>For the board</span>
                  <span>8 slides</span>
                </div>
                <CoverBig />
              </Slide>
              <div className="u2">
                EV charging in Europe<small>simplesurface.ai</small>
              </div>
            </div>
          </div>

          <p className="note2" style={{ left: 800, top: 418 }}>
            <i>4</i>
            {BOARD.notes[3]}
          </p>
          <div className="bc" style={{ left: 796, top: 458, width: 300 }}>
            <div className="url">simplesurface.ai/r/ev-charging</div>
            <Slide className="cover">
              <CoverBig />
            </Slide>
            <p className="pt" style={{ margin: "12px 0" }}>
              {BOARD.readerLine}
            </p>
            <span className="go2">Open in Simplesurface →</span>
          </div>
        </BoardReveal>
      </div>
    </section>
  );
}

function Price() {
  const start = landingStartCta();
  const cta = { fontSize: 16, padding: "14px 26px" } as const;
  return (
    <section className="price" id="pricing" data-testid="landing-price">
      <h2>{PRICE.heading}</h2>
      <p>{PRICE.body}</p>
      <AuthSlot
        signedIn={
          <Link className="btn" href={APP_HOME} style={cta}>
            {OPEN_APP_LABEL}
          </Link>
        }
        signedOut={
          <Link className="btn" href={SIGN_UP} style={cta} data-testid="pricing-start-cta">
            {start}
          </Link>
        }
      />
      <p className="lapnote">
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <rect x="4" y="5" width="16" height="11" rx="1.5" />
          <path d="M2 19h20" />
        </svg>
        <span>
          <b>{PRICE.laptopLead}</b> {PRICE.laptopBody}
        </span>
      </p>
    </section>
  );
}

function Footer() {
  return (
    <footer>
      <div>
        {FOOTER_LINKS.map((l) => (
          <Link key={l.label} href={l.href}>
            {l.label}
          </Link>
        ))}
        <SourceAvailableFooterLine />
      </div>
      <div data-testid="trademark-notice">{LANDING_FOOTER_NOTICE}</div>
    </footer>
  );
}

export function LandingV9() {
  return (
    <div className={`${styles.page} ${landingGeist.variable}`} data-testid="landing-v9">
      <div className="wrap">
        <Nav />
        <main>
          <Hero />
          <Storyboard />
          <Wall />
          <Board />
          <LibraryPreview />
          <Price />
          <SourceAvailableBlock />
        </main>
        <Footer />
      </div>
    </div>
  );
}
