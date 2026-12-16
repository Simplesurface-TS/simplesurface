"use client";

/**
 * The v9 storyboard: eight looping steps of the real app, with a narrative column that names what is happening
 * and a dashed pointer to it. Ported from docs/design/landing-v9.html (its first script) with the same timings.
 *
 * The markup renders once on the server and never re-renders; the engine in the effect below changes classes
 * and attributes directly, as the design's script did. The app frame is decorative (aria-hidden, inert): the
 * step buttons carry the words for screen readers, and a polite live region announces each step.
 *
 * Plays on its own; pauses while a mouse is over it, while it is off-screen, and when the visitor presses Pause.
 * Under prefers-reduced-motion it starts paused on each step's finished state. Arrow keys move between steps.
 */

import { useEffect, useRef } from "react";
import {
  PHONE_NOTE,
  STORYBOARD_LABEL,
  STORY_BEATS,
  STORY_CONTROLS,
  STORY_TYPING,
  type StoryBeat,
} from "./landing-v9-copy";

function Ico({ id, style }: { id: string; style?: React.CSSProperties }) {
  return (
    <svg className="ico" style={style} aria-hidden="true">
      <use href={`#i-${id}`} />
    </svg>
  );
}

function Mark() {
  return (
    <svg className="sb-mark" aria-hidden="true">
      <use href="#i-mark" />
    </svg>
  );
}

function MoeBy() {
  return (
    <div className="by">
      <Mark />
      Moe
    </div>
  );
}

function Dot() {
  return <span className="sb-d">·</span>;
}

const MONO: React.CSSProperties = { fontFamily: "var(--font-mono)" };
const DISPLAY: React.CSSProperties = { fontFamily: "var(--ff-landing), var(--font-display)" };

function Sprite() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
      <symbol id="i-mark" viewBox="0 0 32 32">
        <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="16" cy="16" r="10" />
          <line x1="24" y1="4" x2="8" y2="28" />
        </g>
        <circle cx="21" cy="14" r="1.4" fill="currentColor" />
      </symbol>
      <symbol id="i-chat" viewBox="0 0 24 24">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </symbol>
      <symbol id="i-file" viewBox="0 0 24 24">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6M16 13H8M16 17H8" />
      </symbol>
      <symbol id="i-grid" viewBox="0 0 24 24">
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </symbol>
      <symbol id="i-chart" viewBox="0 0 24 24">
        <path d="M3 3v18h18" />
        <path d="M7 16l4-5 4 3 5-7" />
      </symbol>
      <symbol id="i-book" viewBox="0 0 24 24">
        <path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
      </symbol>
      <symbol id="i-search" viewBox="0 0 24 24">
        <circle cx="11" cy="11" r="7" />
        <path d="M21 21l-4.3-4.3" />
      </symbol>
      <symbol id="i-share" viewBox="0 0 24 24">
        <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M16 6l-4-4-4 4M12 2v13" />
      </symbol>
      <symbol id="i-clip" viewBox="0 0 24 24">
        <path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />
      </symbol>
      <symbol id="i-send" viewBox="0 0 24 24">
        <path d="M12 19V5M5 12l7-7 7 7" />
      </symbol>
      <symbol id="i-chev" viewBox="0 0 24 24">
        <path d="M9 18l6-6-6-6" />
      </symbol>
      <symbol id="i-down" viewBox="0 0 24 24">
        <path d="M6 9l6 6 6-6" />
      </symbol>
      <symbol id="i-play" viewBox="0 0 24 24">
        <path d="M7 4l13 8-13 8z" />
      </symbol>
      <symbol id="i-pause" viewBox="0 0 24 24">
        <path d="M8 4v16M16 4v16" />
      </symbol>
      <symbol id="i-replay" viewBox="0 0 24 24">
        <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
        <path d="M3 3v5h5" />
      </symbol>
      <symbol id="i-dl" viewBox="0 0 24 24">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
      </symbol>
      <symbol id="i-hist" viewBox="0 0 24 24">
        <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2" />
      </symbol>
      <symbol id="i-check" viewBox="0 0 24 24">
        <path d="M20 6L9 17l-5-5" />
      </symbol>
      <symbol id="i-lock" viewBox="0 0 24 24">
        <rect x="4" y="11" width="16" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </symbol>
      <symbol id="i-plus" viewBox="0 0 24 24">
        <path d="M12 5v14M5 12h14" />
      </symbol>
      <symbol id="i-minus" viewBox="0 0 24 24">
        <path d="M5 12h14" />
      </symbol>
      <symbol id="i-fit" viewBox="0 0 24 24">
        <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
      </symbol>
      <symbol id="i-undo" viewBox="0 0 24 24">
        <path d="M3 7v6h6" />
        <path d="M21 17a9 9 0 0 0-15-6.7L3 13" />
      </symbol>
      <symbol id="i-redo" viewBox="0 0 24 24">
        <path d="M21 7v6h-6" />
        <path d="M3 17a9 9 0 0 1 15-6.7L21 13" />
      </symbol>
      <symbol id="i-list" viewBox="0 0 24 24">
        <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
      </symbol>
      <symbol id="i-link" viewBox="0 0 24 24">
        <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
        <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
      </symbol>
      <symbol id="i-table" viewBox="0 0 24 24">
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <path d="M3 9h18M3 15h18M9 3v18" />
      </symbol>
    </svg>
  );
}

function stepLabel(b: StoryBeat, i: number): string {
  return `Step ${i + 1}: ${b.label}. ${b.line} ${b.value}`;
}

/** The app frame: header, Moe panel, documents panel (simpledoc, deck, DOCX, canvas), Team and People. */
function AppFrame() {
  return (
    <div
      className="frame"
      id="frame"
      aria-hidden="true"
      inert
      data-doc="doc"
      data-focus="moe"
      data-testid="landing-storyboard-frame"
    >
      <header className="hdr">
        <div className="hz-l">
          <Mark />
          <span className="slash">/</span>
          <span className="ws">
            <span>EV charging in Europe</span>
            <Ico id="down" />
          </span>
        </div>
        <div className="hz-c">
          <div className="seg">
            <span className="tg on">
              <Ico id="chat" />
              <span className="sb-w">Moe</span>
            </span>
            <span className="tg on" id="tg-doc">
              <Ico id="file" />
              <span className="sb-w">Documents</span>
            </span>
            <span className="div" />
            <span className="tg on" id="tg-cv">
              <Ico id="grid" />
              <span className="sb-w">Canvas</span>
            </span>
            <span className="tg">
              <Ico id="chart" />
              <span className="sb-w">simple.data</span>
            </span>
            <span className="tg">
              <Ico id="book" />
              <span className="sb-w">Sources</span>
            </span>
          </div>
        </div>
        <div className="hz-r">
          <span className="faces" id="faces">
            <span className="sb-av ml">
              ML
              <span className="sb-dot" data-from="70" />
            </span>
            <span className="sb-av ta dim">TA</span>
            <span className="sb-badge" data-from="71">
              1
            </span>
          </span>
          <span className="chip">
            <Ico id="share" />
            <span className="sb-w">Share</span>
          </span>
          <span className="ib search">
            <Ico id="search" />
          </span>
          <span className="sb-av me me-btn">DV</span>
        </div>
      </header>

      <div className="bod">
        <section className="moe">
          <div className="msgs" id="msgs">
            <div className="col">
              {/* 1 Ask, 2 Check, 3 Keep */}
              <div className="um" data-from="11">
                Where will Europe&apos;s public EV charging fall short by 2030? It&apos;s for a
                board paper.
              </div>
              <div data-from="11">
                <MoeBy />
                <div className="ws-strip" id="work">
                  <svg className="ico chev" aria-hidden="true">
                    <use href="#i-chev" />
                  </svg>
                  <div>
                    <span className="live" data-from="11" data-to="11">
                      Searching the web for charge point counts
                      <span className="cnt">4 sources</span>
                    </span>
                    <span className="live" data-from="12" data-to="12">
                      Reading the EU&apos;s 2025 figures
                      <span className="cnt">9 sources · 3 pages read · about a minute left</span>
                    </span>
                    <span className="live" data-from="13" data-to="13">
                      Checking the 2030 need against today&apos;s pace
                      <span className="cnt">12 sources · 6 pages read · under a minute left</span>
                    </span>
                    <span className="doneline" data-from="20">
                      Worked 48s · 12 searches, 6 pages · 18¢
                    </span>
                  </div>
                </div>
                <div id="answer" data-from="20">
                  <p className="sb-ans">
                    Europe had about <b>1.0 million</b> public charge points at the end of 2025.
                    <span className="cm">[1]</span> The EU puts the need at <b>3.5 million</b> by
                    2030.
                    <span className="cm" data-from="21" data-to="21" data-keep="">
                      [2]
                    </span>{" "}
                    So installs must rise from about <b>150,000</b> a year to nearly <b>500,000</b>.
                    <span className="cm">[3 +1]</span>
                  </p>
                  <div className="ccard" id="cite-card" data-from="21" data-to="21">
                    <div className="cl">“The EU puts the need at 3.5 million by 2030”</div>
                    <div className="ck">Supported by this source</div>
                    <div className="bl">[2] transport.ec.europa.eu · 2025</div>
                    <div className="sb-tt">Alternative fuels infrastructure: progress report</div>
                    <blockquote>
                      …around 3.5 million public charging points will be needed across the EU by
                      2030.
                    </blockquote>
                    <div style={{ marginTop: 4 }}>
                      <span className="lk">Open</span>
                    </div>
                  </div>
                  <div className="sb-acts" data-from="30" data-to="30">
                    Copy
                    <Dot />
                    Put on canvas
                    <Dot />
                    <span className="on" id="add-link">
                      Add to simpledoc
                    </span>
                  </div>
                  <div className="lead" data-from="32">
                    <b>Added to 2 · The charging gap</b>
                    <br />
                    <span className="lk">Show</span>
                    <Dot />
                    <span className="lk">Undo</span>
                  </div>
                </div>
              </div>
              {/* 4 Canvas */}
              <div className="um" data-from="41">
                Chart the five biggest markets on the canvas.
              </div>
              <div data-from="41">
                <MoeBy />
                <div className="doneline">Worked 21s · 3 searches, 2 pages · 9¢</div>
                <p className="sb-ans">
                  Here they are as a table and a chart, with a picture I drew for the cover.
                </p>
                <div className="lead" id="cv-line" data-from="42">
                  Placed on the canvas: a table, a chart and a picture
                </div>
              </div>
              {/* 5 Agree */}
              <div className="um" data-from="51">
                Make slides from the simpledoc for Thursday&apos;s board.
              </div>
              <div data-from="51">
                <MoeBy />
                <p className="sb-ans" style={{ marginBottom: 8 }}>
                  Here is the storyline for 8 slides. Check it, then I&apos;ll research each one.
                </p>
                <div className="oc" id="outline">
                  <h4>
                    Slides <span className="sb-q">?</span>
                  </h4>
                  <div>
                    <div className="th-l">The one sentence · the cover&apos;s subtitle</div>
                    <div className="th">
                      Europe must more than triple its public charging by 2030.
                    </div>
                  </div>
                  <ol className="sb-rows" id="rows">
                    {[
                      "About 1.0 million public points today",
                      "2030 needs 3.5 million",
                      "Installs must rise to 500k a year",
                      "Grid connection is the bottleneck",
                      "Five markets hold most points",
                      "Who pays",
                      "What the board should decide",
                    ].map((row, i) => (
                      <li key={row}>
                        <span className="gr">⋮⋮</span>
                        <span className="sb-n">{i + 2}</span>
                        {row}
                      </li>
                    ))}
                  </ol>
                  <div className="nl">
                    Next, Moe researches each slide and brings this card back with its figures and
                    Make slides.
                  </div>
                  <div id="signoff">
                    {/* Design: "Up to $1.20 for 8 slides." The real cap rounds up to 50¢ and names the cover and Sources page. */}
                    <div className="nl" style={{ marginBottom: 4 }}>
                      Up to $1.50 for 8 slides, the cover included, plus a Sources page. You&apos;re
                      charged what it costs, never more than this.
                    </div>
                    <span data-from="51" data-to="51">
                      <span className="lk">Looks right, research it</span>
                      <Dot />
                      <span className="lk">Not now</span>
                    </span>
                    <span className="picked" data-from="52">
                      ✓ Looks right, research it
                    </span>
                  </div>
                </div>
              </div>
              {/* 6 Build */}
              <div className="run" id="running" data-from="60" data-to="60">
                Building the slides · 5 of 8 · under a minute left
                <Dot />
                <span className="lk">Stop</span>
              </div>
              <div className="fcard" id="deckcard" data-from="61">
                <span className="ssi" />
                <span className="nm">EV charging in Europe</span>
                <span className="mt">96¢</span>
              </div>
              {/* 8 Files */}
              <div className="um" data-from="81">
                Save the simpledoc as a DOCX for the board pack.
              </div>
              <div data-from="81">
                <MoeBy />
                <div className="oc" id="docx-offer">
                  <h4>
                    <span className="wdi">W</span>
                    <span>DOCX file of the simpledoc (EV charging in Europe, 2026–2030)</span>
                    <span className="sb-q">?</span>
                  </h4>
                  <span data-from="81" data-to="81">
                    <span className="lk">Make the DOCX file</span>
                    <Dot />
                    <span className="lk">Not now</span>
                  </span>
                  <span className="picked" data-from="82">
                    ✓ Make the DOCX file
                  </span>
                </div>
              </div>
              <div className="run" id="docx-run" data-from="82" data-to="82">
                Building the DOCX file · under a minute left
                <Dot />
                <span className="lk">Stop</span>
              </div>
              <div className="fcard" id="docx-card" data-from="83">
                <span className="wdi">W</span>
                <span className="nm">EV charging in Europe, 2026–2030.docx</span>
                <span className="mt">22¢</span>
                <span className="lk">Download</span>
              </div>
            </div>
          </div>
          <div className="comp" id="composer">
            <div className="tx" id="tx" />
            <div className="strip">
              <div className="l">
                <span className="ib" style={{ width: 26, height: 26 }}>
                  <Ico id="clip" style={{ width: 14, height: 14 }} />
                </span>
                <span className="tier">
                  <span className="on">$</span>
                  <span>$$</span>
                </span>
              </div>
              <div className="sb-r">
                <span className="key">Ctrl↵</span>
                <span className="send" id="send">
                  <Ico id="send" style={{ width: 14, height: 14 }} />
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Documents panel (or the Canvas, beat 4) */}
        <section className="docp">
          <div className="tabs">
            <span className="tab on" id="tab-doc">
              <span className="sdi" />
              <span>EV charging in Europe, 2026–2030</span>
            </span>
            <span className="tab" id="tab-deck" data-from="61" data-keep="">
              <span className="ssi" />
              <span>EV charging in Europe</span>
            </span>
            <span className="tab" id="tab-word" data-from="83" data-keep="">
              <span className="wdi">W</span>
              <span>EV charging in Europe, 2026–2030.docx</span>
            </span>
          </div>

          {/* simpledoc */}
          <div className="view" id="v-doc">
            <div className="tb">
              <span className="sb-t">
                <Ico id="undo" />
              </span>
              <span className="sb-t">
                <Ico id="redo" />
              </span>
              <span className="sel">
                Paragraph
                <Ico id="down" style={{ width: 11, height: 11 }} />
              </span>
              <span className="sb-t" style={{ fontWeight: 700 }}>
                B
              </span>
              <span
                className="sb-t"
                style={{ fontStyle: "italic", fontFamily: "var(--f-it)", fontSize: 14 }}
              >
                I
              </span>
              <span className="sb-t sb-opt">
                <Ico id="list" />
              </span>
              <span className="sb-t sb-opt">
                <Ico id="link" />
              </span>
              <span className="sb-t sb-opt">
                <Ico id="table" />
              </span>
              <span className="sp" />
              <span className="dl">
                <Ico id="dl" style={{ width: 12, height: 12 }} />
                Download
              </span>
            </div>
            <div className="sd">
              <div className="sd-h">EV charging in Europe, 2026–2030</div>
              <h2>1. Where Europe stands</h2>
              <p>
                Five markets hold most of Europe&apos;s public charge points, led by the Netherlands
                and Germany.<span className="cm">[1]</span>
              </p>
              <div className="part sb-new" id="part2" data-from="31" data-keep="">
                {/* Design: "New from Moe". The product marks new material with its Keep / Remove / Sources bar. */}
                <span className="newtag">Keep · Remove · Sources</span>
                <h2>2. The charging gap</h2>
                <p className="tc" data-from="10" data-to="30">
                  To come
                </p>
                <p data-from="31">
                  The EU needs about 3.5 million public charge points by 2030
                  <span className="cm">[2]</span>, against about 1.0 million at the end of 2025.
                  <span className="cm">[1]</span> Installs must rise from about 150,000 a year to
                  nearly 500,000.<span className="cm">[3]</span>
                  <span className="cm">[4]</span>
                </p>
              </div>
              <h2>3. Who pays</h2>
              <p className="tc">To come</p>
              <h2>Sources</h2>
              <ol className="srcs">
                <li>European Alternative Fuels Observatory, 2025</li>
                <li data-from="31">European Commission, 2025</li>
                <li data-from="31">ACEA, 2025</li>
              </ol>
            </div>
            <div className="sbar">
              <span>
                <Ico id="check" /> Saved
              </span>
              <span>186 words</span>
              <span>Versions</span>
              <span className="am" data-from="10" data-to="30">
                1 of 3 parts have material
              </span>
              <span className="am" data-from="31">
                2 of 3 parts have material
              </span>
            </div>
          </div>

          {/* deck */}
          <div className="view" id="v-deck">
            <div className="dk-act">
              <span className="sb-btn">
                <Ico id="play" />
                Present
              </span>
              <span className="sb-btn">
                <Ico id="dl" />
                Download
              </span>
              {/* Design also had "Open as PPTX"; the deck viewer has no such button. */}
              <span className="sb-btn sb-opt">
                <Ico id="hist" />
                Versions
              </span>
            </div>
            <div className="dk">
              <ol className="thumbs">
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <li key={n}>
                    <span className="tn">{n}</span>
                    {n === 1 ? (
                      <span className="th-s cv">
                        <i />
                        <i />
                      </span>
                    ) : (
                      <span className={n === 3 ? "th-s cur" : "th-s"}>
                        <i />
                        <i />
                        <i />
                        <i />
                      </span>
                    )}
                  </li>
                ))}
              </ol>
              <div className="stage" id="stage">
                <div className="slidebox" id="slidebox">
                  <div className="ss">
                    <div className="ss-labelrow">
                      <span>
                        <span className="ss-n">03</span>
                        <span className="ss-lab">The gap</span>
                      </span>
                      <span className="ss-marker">EV charging in Europe</span>
                    </div>
                    <h3 className="ss-title" id="slide-title">
                      Europe needs{" "}
                      <em className="fig" id="fig" data-from="62" data-to="69" data-keep="">
                        3.5 million
                      </em>{" "}
                      public charge points by 2030, over three times today&apos;s
                    </h3>
                    <div className="ss-body">
                      <div className="ss-chart">
                        <svg viewBox="0 0 640 400" width="100%" height="100%" style={MONO}>
                          <line
                            x1="0"
                            y1="340"
                            x2="640"
                            y2="340"
                            stroke="#e3dccf"
                            strokeWidth="2"
                          />
                          <rect x="60" y="243" width="170" height="97" fill="#c9c1b3" />
                          <rect x="360" y="0" width="170" height="340" fill="#1f6e6b" />
                          <text
                            x="145"
                            y="228"
                            textAnchor="middle"
                            fontSize="30"
                            fontWeight="600"
                            fill="#1c2b44"
                            style={DISPLAY}
                          >
                            1.0m
                          </text>
                          <text
                            x="445"
                            y="44"
                            textAnchor="middle"
                            fontSize="30"
                            fontWeight="600"
                            fill="#fbf7f0"
                            style={DISPLAY}
                          >
                            3.5m
                          </text>
                          <text
                            x="145"
                            y="375"
                            textAnchor="middle"
                            fontSize="16"
                            fill="#9b9b9b"
                            letterSpacing="2"
                          >
                            END-2025
                          </text>
                          <text
                            x="445"
                            y="375"
                            textAnchor="middle"
                            fontSize="16"
                            fill="#9b9b9b"
                            letterSpacing="2"
                          >
                            2030 NEED
                          </text>
                        </svg>
                      </div>
                      <div className="ss-tiles">
                        <div className="ss-tile">
                          <div className="ss-tv">
                            150k<span className="sb-u">a year</span>
                          </div>
                          <div className="ss-tl">public points installed now</div>
                        </div>
                        <div className="ss-tile ac">
                          <div className="ss-tv">
                            500k<span className="sb-u">a year</span>
                          </div>
                          <div className="ss-tl">needed every year to 2030</div>
                        </div>
                      </div>
                    </div>
                    <div className="ss-foot">
                      <span className="src" data-from="62" data-to="69" data-keep="">
                        Sources: European Commission (2025); EAFO (2025) +2 more.
                      </span>
                      <span>3</span>
                    </div>
                  </div>
                </div>
                {/* Design: the card quoted the source line. In the product a slide figure shows its lock and the
                    Sources page lists where it came from; the quote lives on the answer's citation card. */}
                <div className="trace" id="trace" data-from="62" data-to="69">
                  <div className="sb-f">
                    3.5 million<span>locked</span>
                  </div>
                  <div className="s">[2] European Commission · 2025, on the Sources page</div>
                  <div className="sb-k">
                    Figures come from their sources and are locked. Ask Moe to change one.
                  </div>
                </div>
              </div>
            </div>
            <div className="co" id="checkout" data-from="70" data-to="79">
              <Ico id="lock" />
              <span>
                <b>Mira Lindqvist is editing this, since 10:42.</b> You can read it, or ask Mira in{" "}
                <span className="lk">Team</span>.
              </span>
            </div>
          </div>

          {/* DOCX file, open in the in-browser editor */}
          <div className="view" id="v-word">
            <div className="oo">
              <div className="oo-tabs">
                <span>File</span>
                <span className="on">Home</span>
                <span>Insert</span>
                <span>Layout</span>
                <span>References</span>
                <span>Review</span>
                <span>View</span>
              </div>
              <div className="oo-bar">
                <i className="sb-w" />
                <i />
                <i />
                <b />
                <i />
                <i />
                <i />
                <b />
                <i className="sb-w" />
                <i />
                <i />
              </div>
              <div className="oo-doc">
                <div className="oo-pg" id="word-page">
                  <h5>EV charging in Europe, 2026–2030</h5>
                  <h6>1. Where Europe stands</h6>
                  <p>
                    Five markets hold most of Europe&apos;s public charge points, led by the
                    Netherlands and Germany.<sup>[1]</sup>
                  </p>
                  <h6>2. The charging gap</h6>
                  <p>
                    The EU needs about 3.5 million public charge points by 2030<sup>[2]</sup>,
                    against about 1.0 million at the end of 2025.<sup>[1]</sup> Installs must rise
                    from about 150,000 a year to nearly 500,000.<sup>[3][4]</sup>
                  </p>
                  <h6>Sources</h6>
                  <p>
                    1. European Alternative Fuels Observatory, 2025
                    <br />
                    2. European Commission, 2025
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Canvas */}
          <div className="view" id="v-canvas">
            <div className="cv">
              <span className="cv-add">
                <Ico id="plus" />
                Add
              </span>
              <div className="blk" id="b-chart" data-from="41">
                <div className="blk-h">
                  <span className="eb">Moe</span>
                  <span className="bt">Public charge points, 2025</span>
                  <span className="fic">Find in chat</span>
                </div>
                <div className="blk-b">
                  <div className="bars">
                    {(
                      [
                        ["NL", "100%"],
                        ["DE", "84%"],
                        ["FR", "79%"],
                        ["BE", "39%"],
                        ["IT", "32%"],
                      ] as const
                    ).map(([k, w]) => (
                      <BarRow key={k} label={k} width={w} />
                    ))}
                  </div>
                </div>
              </div>
              <div className="blk" id="b-table" data-from="41">
                <div className="blk-h">
                  <span className="eb">Moe</span>
                  <span className="bt">Top five markets</span>
                </div>
                <div className="blk-b">
                  <table className="tbl">
                    <tbody>
                      <tr>
                        <th>Market</th>
                        <th className="sb-r">Points</th>
                      </tr>
                      {(
                        [
                          ["Netherlands", "190k"],
                          ["Germany", "160k"],
                          ["France", "150k"],
                          ["Belgium", "75k"],
                        ] as const
                      ).map(([m, p]) => (
                        <tr key={m}>
                          <td>{m}</td>
                          <td className="sb-r">{p}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="blk" id="b-pic" data-from="42">
                <div className="blk-h">
                  <span className="eb">Moe</span>
                  <span className="bt">Cover picture</span>
                </div>
                <div className="blk-b" style={{ padding: "0 8px 8px" }}>
                  <svg
                    viewBox="0 0 200 100"
                    width="100%"
                    height="100%"
                    preserveAspectRatio="xMidYMid slice"
                  >
                    <rect width="200" height="100" fill="#1c2b44" />
                    <circle cx="160" cy="24" r="10" fill="#d4a843" />
                    <path d="M0 78 L200 70 L200 100 L0 100Z" fill="#14202f" />
                    <rect x="40" y="38" width="22" height="40" rx="3" fill="#fbf7f0" />
                    <rect x="45" y="44" width="12" height="8" fill="#1f6e6b" />
                    <rect x="92" y="38" width="22" height="40" rx="3" fill="#fbf7f0" />
                    <rect x="97" y="44" width="12" height="8" fill="#1f6e6b" />
                    <path d="M62 60 q10 0 10 12" stroke="#d4a843" strokeWidth="2" fill="none" />
                    <path d="M114 60 q10 0 10 12" stroke="#d4a843" strokeWidth="2" fill="none" />
                  </svg>
                </div>
              </div>
              <div className="cv-zoom">
                <span>
                  <Ico id="minus" />
                </span>
                <span>
                  <Ico id="plus" />
                </span>
                <span>
                  <Ico id="fit" />
                </span>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Team */}
      <div className="team" data-from="71" data-to="71">
        <div className="sb-h">Team</div>
        <div className="sub">Everyone in this workspace · now</div>
        <div className="sb-tl" id="team-line">
          <span className="sb-av ml">ML</span>
          <div>
            <span className="nmx">Mira Lindqvist</span>
            <p>Tightening slide 3 for Thursday. Back in ten.</p>
          </div>
        </div>
        <div className="sb-in">Write to the team</div>
        <div className="free">Lines to people cost nothing.</div>
      </div>
      {/* People in this workspace */}
      <div className="scrim" data-from="72" data-to="72">
        <div className="dlg">
          <div className="hd">
            <span className="ttl">People in this workspace</span>
            <span className="cnt2">3 of 5 people</span>
          </div>
          <ul className="pp">
            <li>
              <span className="sb-av me">DV</span>
              <span className="nmx">Dana Vos (you)</span>
              <span className="sb-role">Owner</span>
            </li>
            <li>
              <span className="sb-av ml">
                ML
                <span className="sb-dot" />
              </span>
              <span className="nmx">Mira Lindqvist</span>
              <span className="sb-role">Can edit</span>
            </li>
            <li>
              <span className="sb-av ta">TA</span>
              <span className="nmx">Tomás Aguilar</span>
              <span className="sb-role">Can view</span>
            </li>
          </ul>
          <div className="lbl">Invite link</div>
          <div className="inrow" id="invite">
            <span className="selx">
              Can edit
              <Ico id="down" />
            </span>
            <span className="pbtn on">Copy invite link</span>
          </div>
          <p className="help">Copied. Anyone with the link can join as Can edit.</p>
        </div>
      </div>
    </div>
  );
}

function BarRow({ label, width }: { label: string; width: string }) {
  return (
    <>
      <span>{label}</span>
      <i style={{ width }} />
    </>
  );
}

const pick = <T,>(v: T | readonly T[], s: number): T =>
  Array.isArray(v) ? (v as readonly T[])[s]! : (v as T);

const stageOf = (b: StoryBeat, ms: number) => {
  let s = 0;
  b.stages.forEach((st, i) => {
    if (ms >= st) s = i;
  });
  return s;
};

export function Storyboard() {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const $ = <E extends Element = HTMLElement>(s: string) => root.querySelector(s) as E;
    const sb = $("#sb"),
      frame = $("#frame"),
      msgs = $("#msgs"),
      tx = $("#tx"),
      send = $("#send");
    const mcap = $("#mcap"),
      live = $("#live");
    const ring = $("#ring"),
      wpath = $<SVGPathElement>("#wpath"),
      whalo = $<SVGPathElement>("#whalo"),
      wa = $<SVGCircleElement>("#wa");
    const playBtn = $<HTMLButtonElement>("#play"),
      hint = $("#hint"),
      replayBtn = $<HTMLButtonElement>("#replay");
    const playUse = playBtn.querySelector("use")!,
      playText = playBtn.querySelector("span")!;
    const stepsEl = $("#steps");
    const stepBtns = [...stepsEl.querySelectorAll<HTMLButtonElement>(".step")];
    const staged = [...frame.querySelectorAll<HTMLElement>("[data-from]")];
    const stage = $("#stage"),
      slidebox = $("#slidebox"),
      trace = $("#trace"),
      fig = $("#fig");
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? {
      matches: false,
    };

    const BEATS = STORY_BEATS;
    let beat = 0,
      t = 0,
      pos = -1,
      userPaused = reduce.matches,
      hoverPaused = false,
      inView = true,
      lastTs: number | null = null,
      raf = 0;
    const playing = () => !userPaused && !hoverPaused && inView;

    function setBeat(i: number, ms = 0) {
      beat = (i + BEATS.length) % BEATS.length;
      t = reduce.matches && userPaused ? BEATS[beat]!.dur - 1 : ms; // reduced motion: the beat's finished state
      pos = -1;
      render(true);
    }

    function render(force: boolean) {
      const b = BEATS[beat]!,
        s = stageOf(b, t),
        p = (beat + 1) * 10 + s;
      if (p !== pos || force) {
        const newBeat = force || Math.floor(p / 10) !== Math.floor(pos / 10);
        pos = p;
        for (const el of staged) {
          const from = +el.dataset.from!,
            to = el.dataset.to ? +el.dataset.to : 99;
          el.classList.toggle("on", p >= from && p <= to);
        }
        frame.dataset.doc = pick(b.doc, s);
        frame.dataset.focus = pick(b.focus, s);
        if (newBeat) {
          stepBtns.forEach((el, i) => {
            if (i === beat) el.setAttribute("aria-current", "step");
            else el.removeAttribute("aria-current");
            el.classList.toggle("done", i < beat);
          });
          mcap.querySelector(".cap-line")!.textContent = b.line;
          mcap.querySelector(".cap-val")!.textContent = b.value;
          live.textContent = `Step ${beat + 1} of ${BEATS.length}, ${b.label}. ${b.line} ${b.value}`;
        }
      }
      // Typing into the composer
      const ty = STORY_TYPING[p];
      if (ty && !(reduce.matches && userPaused)) {
        const k = Math.min(1, (t - b.stages[s]!) / ty[1]);
        tx.textContent = ty[0].slice(0, Math.round(ty[0].length * k));
        tx.classList.toggle("typing", k < 1);
        send.classList.toggle("go", k >= 1);
      } else {
        tx.textContent = ty ? ty[0] : "";
        tx.classList.remove("typing");
        send.classList.remove("go");
      }
      const frac = Math.min(1, t / b.dur) * 100 + "%";
      stepBtns[beat]!.querySelector<HTMLElement>(".bar i")!.style.width = frac;
      mcap.querySelector<HTMLElement>(".bar i")!.style.width = frac;
      // Keep the chat at its latest line, easing there (the panel can still be changing size).
      const max = msgs.scrollHeight - msgs.clientHeight,
        gap = max - msgs.scrollTop;
      if (Math.abs(gap) > 1)
        msgs.scrollTop = reduce.matches
          ? max
          : msgs.scrollTop + Math.max(1, Math.abs(gap) * 0.18) * Math.sign(gap);
      layoutSlide();
      point(pick(b.target, s));
    }

    // The slide is drawn at 1280×720 and scaled into its stage; the trace card sits under the figure.
    function layoutSlide() {
      if (frame.dataset.doc !== "deck") return;
      const w = stage.clientWidth,
        h = stage.clientHeight;
      if (!w || !h) return;
      const k = Math.min((w - 24) / 1280, (h - 24) / 720);
      slidebox.style.transform = `translate(${-640 * k}px, ${-360 * k}px) scale(${k})`;
      if (trace.classList.contains("on")) {
        const sr = stage.getBoundingClientRect(),
          fr = fig.getBoundingClientRect(),
          cw = trace.offsetWidth;
        trace.style.left = Math.max(6, Math.min(fr.left - sr.left, w - cw - 6)) + "px";
        trace.style.top =
          Math.max(6, Math.min(fr.bottom - sr.top + 10, h - trace.offsetHeight - 6)) + "px";
      }
    }

    // The pointer: a ring around the element the narrative names, and a dashed line from the narrative to it.
    function clear() {
      ring.classList.remove("on");
      wpath.setAttribute("d", "");
      whalo.setAttribute("d", "");
      wa.setAttribute("cx", "-10");
    }
    function point(sel: string) {
      const el = sel ? frame.querySelector(sel) : null;
      const r = el?.getBoundingClientRect();
      if (!r || !r.width || !r.height) return clear();
      const box = sb.getBoundingClientRect(),
        fr = frame.getBoundingClientRect(),
        pad = 4;
      const L = Math.max(r.left - pad, fr.left + 2),
        T = Math.max(r.top - pad, fr.top + 50);
      const R = Math.min(r.right + pad, fr.right - 2),
        B = Math.min(r.bottom + pad, fr.bottom - 2);
      if (R - L < 4 || B - T < 4) return clear();
      Object.assign(ring.style, {
        transform: `translate(${L - box.left}px, ${T - box.top}px)`,
        width: R - L + "px",
        height: B - T + "px",
      });
      ring.classList.add("on");
      const stacked = getComputedStyle(mcap).display !== "none";
      let d: string, ax: number, ay: number;
      if (!stacked) {
        const st = stepBtns[beat]!.getBoundingClientRect(),
          cap = stepBtns[beat]!.querySelector(".cap-line")!.getBoundingClientRect();
        ax = st.right - box.left;
        ay = cap.top + Math.min(cap.height, 20) / 2 - box.top;
        const mx = fr.left - box.left - 12;
        d = `M${ax},${ay} H${mx} V${(T + B) / 2 - box.top} H${L - box.left}`;
      } else {
        const cap = mcap.getBoundingClientRect(),
          cx = (L + R) / 2;
        ax = Math.max(cap.left + 12, Math.min(cx, cap.right - 12)) - box.left;
        ay = cap.top - box.top;
        d = `M${ax},${ay} V${fr.bottom - box.top + 6} H${cx - box.left} V${B - box.top}`;
      }
      wpath.setAttribute("d", d);
      whalo.setAttribute("d", d);
      wa.setAttribute("cx", String(ax));
      wa.setAttribute("cy", String(ay));
    }

    // The frame loop runs only while the storyboard is on screen; off-screen it stops entirely.
    function loop(ts: number) {
      raf = 0;
      const dt = lastTs == null ? 0 : Math.min(100, ts - lastTs);
      lastTs = ts;
      if (playing()) {
        t += dt;
        if (t >= BEATS[beat]!.dur) {
          beat = (beat + 1) % BEATS.length;
          t = 0;
          pos = -1;
          render(true);
        }
      }
      render(false);
      if (inView) raf = requestAnimationFrame(loop);
    }
    function start() {
      if (!raf) {
        lastTs = null;
        raf = requestAnimationFrame(loop);
      }
    }
    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }

    function syncPlay() {
      playUse.setAttribute("href", userPaused ? "#i-play" : "#i-pause");
      playText.textContent = userPaused ? STORY_CONTROLS.play : STORY_CONTROLS.pause;
      playBtn.setAttribute(
        "aria-label",
        userPaused ? STORY_CONTROLS.playLabel : STORY_CONTROLS.pauseLabel
      );
      hint.textContent = !userPaused && hoverPaused ? STORY_CONTROLS.hoverHint : "";
    }

    const onStepClick = (e: Event) => setBeat(+(e.currentTarget as HTMLElement).dataset.i!);
    stepBtns.forEach((el) => el.addEventListener("click", onStepClick));
    const onKey = (e: KeyboardEvent) => {
      const k = (
        { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>
      )[e.key];
      if (!k) return;
      e.preventDefault();
      setBeat(beat + k);
      stepBtns[beat]!.focus();
    };
    stepsEl.addEventListener("keydown", onKey);
    const onPlay = () => {
      userPaused = !userPaused;
      if (!userPaused && t >= BEATS[beat]!.dur - 1) setBeat(beat + 1);
      syncPlay();
    };
    playBtn.addEventListener("click", onPlay);
    const onReplay = () => {
      userPaused = false;
      setBeat(0);
      syncPlay();
    };
    replayBtn.addEventListener("click", onReplay);
    const onEnter = (e: PointerEvent) => {
      if (e.pointerType === "mouse") {
        hoverPaused = true;
        syncPlay();
      }
    };
    const onLeave = () => {
      hoverPaused = false;
      syncPlay();
    };
    sb.addEventListener("pointerenter", onEnter);
    sb.addEventListener("pointerleave", onLeave);
    let io: IntersectionObserver | null = null;
    if ("IntersectionObserver" in window) {
      io = new IntersectionObserver(
        (es) => {
          inView = !!es[0]?.isIntersecting;
          if (inView) start();
          else stop();
        },
        { threshold: 0.25 }
      );
      io.observe(sb);
    }
    const onReduce = () => {
      if (reduce.matches) {
        userPaused = true;
        syncPlay();
      }
    };
    if ("addEventListener" in reduce) reduce.addEventListener("change", onReduce);

    setBeat(0);
    syncPlay();
    start();

    return () => {
      stop();
      io?.disconnect();
      stepBtns.forEach((el) => el.removeEventListener("click", onStepClick));
      stepsEl.removeEventListener("keydown", onKey);
      playBtn.removeEventListener("click", onPlay);
      replayBtn.removeEventListener("click", onReplay);
      sb.removeEventListener("pointerenter", onEnter);
      sb.removeEventListener("pointerleave", onLeave);
      if ("removeEventListener" in reduce) reduce.removeEventListener("change", onReduce);
    };
  }, []);

  return (
    <div ref={rootRef}>
      <Sprite />
      <div className="sbw">
        <section
          className="sb-sb"
          id="sb"
          aria-label={STORYBOARD_LABEL}
          aria-roledescription="storyboard"
          data-testid="landing-storyboard"
        >
          {/* Narrative layer: separate from the app frame */}
          <div className="narr" id="narr">
            <ol className="steps" id="steps">
              {STORY_BEATS.map((b, i) => (
                <li key={b.label}>
                  <button
                    type="button"
                    className="step"
                    data-i={i}
                    aria-label={stepLabel(b, i)}
                    aria-current={i === 0 ? "step" : undefined}
                  >
                    <span className="sn">{i + 1}</span>
                    <span className="sb-sl">{b.label}</span>
                    <span className="cap">
                      <span className="cap-line">{b.line}</span>
                      <span className="cap-val">{b.value}</span>
                    </span>
                    <span className="bar">
                      <i />
                    </span>
                  </button>
                </li>
              ))}
            </ol>
            <div className="mcap" id="mcap" aria-hidden="true">
              <div className="bar">
                <i />
              </div>
              <span className="cap-line">{STORY_BEATS[0]!.line}</span>
              <span className="cap-val">{STORY_BEATS[0]!.value}</span>
            </div>
            <div className="ctl">
              <button type="button" id="play" aria-label={STORY_CONTROLS.pauseLabel}>
                <svg className="ico" aria-hidden="true">
                  <use href="#i-pause" />
                </svg>
                <span>{STORY_CONTROLS.pause}</span>
              </button>
              <button type="button" id="replay" aria-label={STORY_CONTROLS.replayLabel}>
                <Ico id="replay" />
                <span>{STORY_CONTROLS.replay}</span>
              </button>
              <span className="hint" id="hint" aria-hidden="true" />
            </div>
            <p className="sr" id="live" aria-live="polite" />
          </div>

          <AppFrame />

          <svg className="wire" id="wire" aria-hidden="true">
            <path className="halo" id="whalo" d="" />
            <path id="wpath" d="" />
            <circle id="wa" r="2.5" cx="-10" cy="-10" />
          </svg>
          <div className="ring" id="ring" aria-hidden="true" />
        </section>
      </div>
      <p className="sbnote">{PHONE_NOTE}</p>
    </div>
  );
}
