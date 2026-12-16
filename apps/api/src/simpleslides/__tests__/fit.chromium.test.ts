/**
 * The fit measure against a real browser: the fixture's pages, framed under the real CSP document, laid out by headless
 * Chromium, and every body's content height compared with what fit.ts says. A local check, run on demand
 * (SIMPLESLIDES_CHROMIUM=1, with Playwright's Chromium installed): CI has no browser for the API tests, and production
 * never runs one. The claim it holds: the measure is within 1px of Chromium on these pages.
 */
import { describe, expect, it } from "vitest";
import { simpleSlideDoc } from "@simplesurface/shared";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, footOf, sourceName, sourcesPages, type Envelope } from "../assemble.js";
import { parseDocument } from "htmlparser2";
import { DEFAULT_KIT, type SlidesKit } from "../bench/catalogue.js";
import { Measurer } from "../fit.js";
import { FOOT_LINES, framePage, houseCss } from "../frame.js";
import { PAGES, SOURCES, TITLE } from "./fixtures/battery-2026-11-15.js";
import {
  A_CITATIONS,
  A_PAGES,
  A_SOURCES,
  B_CITATIONS,
  B_PAGES,
  B_SOURCES,
} from "./fixtures/decks-2026-11-16.js";

const ON = process.env.SIMPLESLIDES_CHROMIUM === "1";
/** A local Chrome or Edge instead of Playwright's own build (SIMPLESLIDES_CHROME=<path to the browser>). */
const LAUNCH = process.env.SIMPLESLIDES_CHROME
  ? { executablePath: process.env.SIMPLESLIDES_CHROME }
  : {};

function envOf(f: Facts, p: { sources: readonly string[]; env: unknown }): Envelope {
  const ref = (w: string) =>
    [...f.figures.values()].find((x) => p.sources.includes(x.sourceId) && x.written === w)!.key;
  let json = JSON.stringify(p.env);
  json = json.replace(/"\{([^{}"]+)\}"/g, (_, w: string) => `"${ref(w)}"`);
  json = json.replace(/\{([^{}"]+)\}/g, (_, w: string) => `{${ref(w)}}`);
  return JSON.parse(json) as Envelope;
}

describe.runIf(ON)("fit.ts against headless Chromium (local, SIMPLESLIDES_CHROMIUM=1)", () => {
  it("a body with icons (W2-B: on a line of their own, beside words, in steps) is measured within 1px", async () => {
    const { chromium } = await import("@playwright/test");
    const f = readFacts({ title: TITLE, sources: SOURCES });
    const palette = paletteOf("classic");
    const css = houseCss(palette);
    const icon = (n: string) => `<span class="ss-icon ss-icon-${n}"></span>`;
    const bodies = [
      `<div class="ss-grid-3">${["truck", "ship", "plane"].map((n) => `<div class="ss-card">${icon(n)}<p class="ss-kicker">Mode</p><p><b>One clause that runs on to a second line in its card.</b></p></div>`).join("")}</div>`,
      `<div class="ss-row">${["zap", "sun"].map((n) => `<div class="ss-card"><p class="ss-kicker">${icon(n)} Power</p><p>Words after it.</p></div>`).join("")}</div>`,
      `<ol class="ss-points">${["search", "rocket", "target"].map((n) => `<li>${icon(n)}<h3>A step</h3><p>What happens in it.</p></li>`).join("")}</ol>`,
    ];
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      for (const [i, html] of bodies.entries()) {
        const a = assemblePage(
          { title: "Icons", label: "Icons", html },
          { facts: f, palette, rowTitle: "Icons", sources: ["S1"] }
        );
        await page.setContent(
          simpleSlideDoc(
            { css: `${css}\n.ss-body{max-height:none!important}.ss-body>*{flex-grow:0!important}` },
            { html: framePage({ ...a, page: 2, ground: a.ground.got }) }
          )
        );
        await page.evaluate("document.fonts.ready.then(() => true)");
        const real = (await page.evaluate(`(() => {
          const body = document.querySelector(".ss-body");
          const top = body.getBoundingClientRect().top;
          let bottom = top;
          for (const c of body.querySelectorAll("*")) {
            const r = c.getBoundingClientRect();
            if (r.height > 0) bottom = Math.max(bottom, r.bottom);
          }
          return bottom - top;
        })()`)) as number;
        expect(
          Math.abs(a.fit.height - real),
          `body ${i}: measured ${a.fit.height}, drawn ${real}`
        ).toBeLessThanOrEqual(1);
      }
    } finally {
      await browser.close();
    }
  });

  it("fix-walk-1207 B: a row of content-sized cards (Atlas s10) is measured as the browser lays it out", async () => {
    const { chromium } = await import("@playwright/test");
    const { lookRecord, withLook } = await import("../bench/looks.js");
    const { atlasPipelineHtml, ATLAS_PIPELINE_TITLE, WALK_CARD3 } =
      await import("./fixtures/atlas-pipeline.js");
    const atlas = lookRecord("atlas")!;
    const f = readFacts({ title: TITLE, sources: SOURCES });
    const card3s = [
      WALK_CARD3,
      "Most battery power capacity was already under construction in Germany.",
      "1.56 GW of battery power capacity was already under construction in Germany, the largest single build.",
    ];
    // A card that holds a row of its own (two short notes side by side): its start is the notes' widths together.
    const nested = (h: string) =>
      h.replace(
        "<p>Included in Ember’s pipeline</p>",
        '<div class="ss-row"><p>Announced only</p><p>Not yet permitted</p></div>'
      );
    const pages = [
      ...card3s.map((c) => atlasPipelineHtml(c)),
      nested(atlasPipelineHtml(card3s[1]!)),
    ];
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      for (const body of pages) {
        const { a, css, html } = withLook(
          atlas,
          () => {
            const a = assemblePage(
              {
                title: ATLAS_PIPELINE_TITLE,
                label: "Pipeline delivery",
                html: body,
              },
              {
                facts: f,
                palette: paletteOf("atlas"),
                rowTitle: ATLAS_PIPELINE_TITLE,
                sources: ["S1"],
              }
            );
            return {
              a,
              css: houseCss(paletteOf("atlas")),
              html: framePage({ ...a, page: 10, ground: a.ground.got }),
            };
          },
          "atlas"
        );
        await page.setContent(
          simpleSlideDoc(
            {
              css: `${css}\n.ss-body{max-height:none!important}.ss-body>*{flex-grow:0!important}.ss-strip{margin-top:0!important}`,
            },
            { html }
          )
        );
        await page.evaluate("document.fonts.ready.then(() => true)");
        const real = (await page.evaluate(`(() => {
          const body = document.querySelector(".ss-body");
          const top = body.getBoundingClientRect().top;
          let bottom = top;
          for (const c of body.querySelectorAll("*")) {
            const r = c.getBoundingClientRect();
            if (r.height > 0) bottom = Math.max(bottom, r.bottom);
          }
          return bottom - top;
        })()`)) as number;
        expect(
          Math.abs(a.fit.height - real),
          `measured ${a.fit.height}, drawn ${real}`
        ).toBeLessThanOrEqual(1.5);
      }
    } finally {
      await browser.close();
    }
  });

  it("fix-1412 N1: Charter's three content-sized tiles in an overfull row shrink as the browser shrinks them", async () => {
    // outbox/review-1412/charter-tiles-probe.ts: shrunk from a basis with +1 slack, the first tile came out 0.3 px wider
    // than Chromium's, its label took 2 lines where Chromium takes 3, and the body measured 18.7 px short.
    const { chromium } = await import("@playwright/test");
    const { lookRecord, withLook } = await import("../bench/looks.js");
    const W = (n: number) =>
      "Capacity grew where the grid had room and stalled where connection queues ran for years before any build began on site and the money"
        .split(" ")
        .slice(0, n)
        .join(" ");
    const body = `<div class="ss-row">${["12%", "4.2 GW", "£3.1bn"]
      .map(
        (v, i) =>
          `<div class="ss-tile"><div class="ss-tile-value">${v}</div><p class="ss-tile-label">${W(4 + i * 6)}</p></div>`
      )
      .join("")}</div>`;
    const charter = lookRecord("charter")!;
    const f = readFacts({
      title: "T",
      sources: [{ id: "A1", title: "x", text: "Nothing here." }],
    } as never);
    const { a, css, html } = withLook(
      charter,
      () => {
        const a = assemblePage(
          { title: "A title that says what the page shows", label: "Label", html: body },
          { facts: f, palette: paletteOf("charter"), rowTitle: "T", sources: ["A1"] }
        );
        return {
          a,
          css: houseCss(paletteOf("charter")),
          html: framePage({ ...a, page: 4, ground: a.ground.got }),
        };
      },
      "charter"
    );
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.setContent(
        simpleSlideDoc(
          { css: `${css}\n.ss-body{max-height:none!important}.ss-body>*{flex-grow:0!important}` },
          { html }
        )
      );
      await page.evaluate("document.fonts.ready.then(() => true)");
      const real = (await page.evaluate(`(() => {
        const body = document.querySelector(".ss-body");
        const top = body.getBoundingClientRect().top;
        let bottom = top;
        for (const c of body.querySelectorAll("*")) {
          const r = c.getBoundingClientRect();
          if (r.height > 0) bottom = Math.max(bottom, r.bottom);
        }
        return bottom - top;
      })()`)) as number;
      expect(
        Math.abs(a.fit.height - real),
        `measured ${a.fit.height}, drawn ${real}`
      ).toBeLessThanOrEqual(1.5);
    } finally {
      await browser.close();
    }
  });

  it("every fixture page's body is measured within 1px of the browser's layout", async () => {
    const { chromium } = await import("@playwright/test");
    const f = readFacts({ title: TITLE, sources: SOURCES });
    const palette = paletteOf("classic");
    const css = houseCss(palette);
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      for (const [id, p] of Object.entries(PAGES)) {
        const env = envOf(f, p);
        const a = assemblePage(env, { facts: f, palette, rowTitle: env.title, sources: p.sources });
        // Unscaled, and the box let out with nothing grown into it (pass 2's exhibit rows grow), so the browser lays
        // the body out as written.
        const html = framePage({ ...a, page: 2, ground: a.ground.got });
        await page.setContent(
          simpleSlideDoc(
            { css: `${css}\n.ss-body{max-height:none!important}.ss-body>*{flex-grow:0!important}` },
            { html }
          )
        );
        // Run in the page (strings: the API's types have no DOM): fonts loaded, then the body's content height.
        await page.evaluate("document.fonts.ready.then(() => true)");
        const real = (await page.evaluate(`(() => {
          const body = document.querySelector(".ss-body");
          const top = body.getBoundingClientRect().top;
          let bottom = top;
          for (const c of body.querySelectorAll("*")) {
            const r = c.getBoundingClientRect();
            if (r.height > 0) bottom = Math.max(bottom, r.bottom);
          }
          return bottom - top;
        })()`)) as number;
        expect(
          Math.abs(a.fit.height - real),
          `${id}: measured ${a.fit.height}, drawn ${real}`
        ).toBeLessThanOrEqual(1);
      }
    } finally {
      await browser.close();
    }
  }, 120_000);

  it("17 Nov B8: a hero whose unit wraps below its figure is measured as the browser lays it out (the line keeps the value's height)", async () => {
    const { chromium } = await import("@playwright/test");
    const palette = paletteOf("classic");
    const css = houseCss(palette);
    const f = readFacts({
      title: "T",
      sources: [
        {
          id: "A1",
          title: "Workforce",
          text: "Europe needs an additional 500,000 to 750,000 skilled workers by 2030. About 80,000 installers work on heat pumps today.",
          publisher: "EHPA",
        },
      ],
    });
    const ref = (w: string) => [...f.figures.values()].find((x) => x.written === w)!.key;
    const html = [
      `<div class="ss-hero"><div class="ss-hero-value">{${ref("500,000 to 750,000")}}<span class="ss-unit">skilled workers in Europe</span></div>`,
      `<p class="ss-hero-label"><b>Additional workforce required across Europe by 2030.</b> Gate expansion on installer readiness.</p></div>`,
      `<div class="ss-row"><div class="ss-hero-value">{${ref("80,000")}}<span class="ss-unit">installers</span></div><p>Work on heat pump installations today.</p></div>`,
    ].join("");
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      const a = assemblePage(
        { label: "Installer capacity", title: "Installer shortages bind expansion.", html },
        { facts: f, palette, rowTitle: "T", sources: ["A1"] }
      );
      await page.setContent(
        simpleSlideDoc(
          {
            css: `${css}
.ss-body{max-height:none!important}.ss-body>*{flex-grow:0!important}`,
          },
          { html: framePage({ ...a, page: 8, ground: a.ground.got }) }
        )
      );
      await page.evaluate("document.fonts.ready.then(() => true)");
      const real = (await page.evaluate(`(() => {
        const body = document.querySelector(".ss-body");
        const top = body.getBoundingClientRect().top;
        let bottom = top;
        // Blocks only: a 104px figure's inline box overhangs its line, its digits do not.
        for (const c of body.querySelectorAll("*:not(.fig):not(.fig-u):not(.ss-unit)")) {
          const r = c.getBoundingClientRect();
          if (r.height > 0) bottom = Math.max(bottom, r.bottom);
        }
        return bottom - top;
      })()`)) as number;
      expect(
        Math.abs(a.fit.height - real),
        `measured ${a.fit.height}, drawn ${real}`
      ).toBeLessThanOrEqual(1);
    } finally {
      await browser.close();
    }
  }, 120_000);

  it("pass 2: the empty band fit.ts measures is the browser's, within 3px, on the 16 Nov pages", async () => {
    const { chromium } = await import("@playwright/test");
    const palette = paletteOf("classic");
    const css = houseCss(palette);
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      const decks = [
        [B_SOURCES, B_CITATIONS, B_PAGES],
        [A_SOURCES, A_CITATIONS, A_PAGES],
      ] as const;
      for (const [sources, citations, pages] of decks) {
        const f = readFacts({ title: "T", sources, citations });
        for (const [id, p] of Object.entries(pages)) {
          const env = envOf(f, p);
          const a = assemblePage(env, {
            facts: f,
            palette,
            rowTitle: env.title,
            sources: p.sources,
          });
          const html = framePage({ ...a, page: 2, ground: a.ground.got, scale: a.fit.scale });
          await page.setContent(simpleSlideDoc({ css }, { html }));
          await page.evaluate("document.fonts.ready.then(() => true)");
          // The tallest band of the body with no words, chart or table in it (a fill is not content).
          const real = (await page.evaluate(`(() => {
            const body = document.querySelector(".ss-body");
            const b = body.getBoundingClientRect();
            const spans = [];
            for (const el of body.querySelectorAll("*")) {
              const r = el.getBoundingClientRect();
              if (!r.height) continue;
              const words = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
              if (el.tagName === "svg" || el.tagName === "TABLE" || words)
                spans.push([Math.max(b.top, r.top), Math.min(b.bottom, r.bottom)]);
            }
            spans.sort((x, y) => x[0] - y[0]);
            let at = b.top, best = 0;
            for (const [t, e] of spans) { best = Math.max(best, t - at); at = Math.max(at, e); }
            return Math.max(best, b.bottom - at);
          })()`)) as number;
          // A band no taller than the body's 16px gap is that gap, which the measure counts as none.
          const drawn = real <= 16.5 ? 0 : real;
          expect(
            Math.abs(a.fit.band - drawn),
            `${id}: measured ${a.fit.band}, drawn ${real}`
          ).toBeLessThanOrEqual(3);
        }
      }
    } finally {
      await browser.close();
    }
  }, 120_000);

  it("G1: the foot's source line takes the lines fit.ts measures, and the foot never runs over the body", async () => {
    const { chromium } = await import("@playwright/test");
    const palette = paletteOf("classic");
    const css = houseCss(palette);
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      const names = Array.from(
        { length: 6 },
        (_, i) =>
          `Heat pump market report number ${i + 1}: installation scenarios and outlook to 2030`
      );
      for (const k of [1, 3, 6]) {
        const foot = footOf(names.slice(0, k), true);
        const html = framePage({
          label: "L",
          titleHtml: "A title",
          body: "<p>Body.</p>",
          source: foot.line,
          page: 2,
          total: 12,
        });
        await page.setContent(simpleSlideDoc({ css }, { html }));
        await page.evaluate("document.fonts.ready.then(() => true)");
        const got = (await page.evaluate(`(() => {
          const s = document.querySelector(".ss-source");
          const lh = parseFloat(getComputedStyle(s).lineHeight);
          const foot = document.querySelector(".ss-foot").getBoundingClientRect();
          const body = document.querySelector(".ss-body").getBoundingClientRect();
          return { lines: Math.round(s.scrollHeight / lh), footTop: foot.top, bodyBottom: body.bottom };
        })()`)) as { lines: number; footTop: number; bodyBottom: number };
        expect(got.lines, `${k} names: ${foot.line}`).toBe(foot.lines);
        expect(got.lines).toBeLessThanOrEqual(FOOT_LINES);
        expect(got.footTop).toBeGreaterThanOrEqual(got.bodyBottom);
      }
    } finally {
      await browser.close();
    }
  }, 120_000);
  it("18 Nov: the Sources pages, 15 long names and a list over several pages, measured as drawn and inside the body", async () => {
    const { chromium } = await import("@playwright/test");
    const palette = paletteOf("classic");
    const css = houseCss(palette);
    const name = (i: number) =>
      `Heat pump market report number ${i + 1}: installation scenarios, subsidy design and installer capacity across the European Union to 2030 – European Heat Pump Association`;
    const refs = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        key: `u:${i}`,
        name: sourceName(name(i)),
        full: sourceName(name(i), null, false, true),
      }));
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      for (const n of [15, 70]) {
        const pages = sourcesPages([refs(n)], palette);
        for (const [k, a] of pages.entries()) {
          const where = `${n} sources, page ${k + 1}`;
          // Unscaled and let out: the measure is the browser's.
          await page.setContent(
            simpleSlideDoc(
              {
                css: `${css}
.ss-body{max-height:none!important}.ss-body>*{flex-grow:0!important}`,
              },
              { html: framePage({ ...a, ground: a.ground.got, page: 11 }) }
            )
          );
          await page.evaluate("document.fonts.ready.then(() => true)");
          const real = (await page.evaluate(`(() => {
            const body = document.querySelector(".ss-body");
            const top = body.getBoundingClientRect().top;
            let bottom = top;
            for (const c of body.querySelectorAll("*")) {
              const r = c.getBoundingClientRect();
              if (r.height > 0) bottom = Math.max(bottom, r.bottom);
            }
            return bottom - top;
          })()`)) as number;
          expect(
            Math.abs(a.fit.height - real),
            `${where}: measured ${a.fit.height}, drawn ${real}`
          ).toBeLessThanOrEqual(2);
          // As drawn (at its fit scale), every entry sits inside the body's box.
          await page.setContent(
            simpleSlideDoc(
              { css },
              {
                html: framePage({
                  ...a,
                  ground: a.ground.got,
                  page: 11,
                  scale: a.fit.scale,
                }),
              }
            )
          );
          await page.evaluate("document.fonts.ready.then(() => true)");
          const over = (await page.evaluate(`(() => {
            const body = document.querySelector(".ss-body").getBoundingClientRect();
            let bottom = body.top;
            for (const li of document.querySelectorAll(".ss-refs li")) bottom = Math.max(bottom, li.getBoundingClientRect().bottom);
            return bottom - body.bottom;
          })()`)) as number;
          expect(over, where).toBeLessThanOrEqual(1);
        }
      }
    } finally {
      await browser.close();
    }
  }, 120_000);

  it("the registry: a title in a title face of its own is measured as the browser draws it", async () => {
    const { chromium } = await import("@playwright/test");
    const palette = paletteOf("classic");
    const titles = [
      "Revenue grew <em>14%</em> as the Nordics took share",
      "Three regions now hold <em>two thirds</em> of installed capacity, and the gap to the rest is widening each quarter",
      "Lithium-ion cell prices fell for a <em>fourth year</em>, but the fall is slowing as raw material costs recover from their lows",
      "A short title",
    ];
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      for (const title_font of [
        "Newsreader",
        "Playfair Display",
        "Libre Caslon Text",
        "Fraunces",
        "Merriweather",
        "Space Grotesk",
      ] as const) {
        for (const weight of [300, 600] as const) {
          const kit = {
            ...DEFAULT_KIT,
            font: "Inter" as const,
            title_font,
            title: { size: 38, weight },
          };
          const css = houseCss(palette, kit);
          const mm = new Measurer(css, palette.font);
          for (const t of titles) {
            await page.setContent(
              simpleSlideDoc(
                { css },
                { html: framePage({ label: "x", titleHtml: t, body: "", source: "", page: 2 }) }
              )
            );
            await page.evaluate("document.fonts.ready.then(() => true)");
            const real = (await page.evaluate(
              `document.querySelector(".ss-title").getBoundingClientRect().height`
            )) as number;
            const measured = mm.titleHeight(parseDocument(t, { decodeEntities: true }), 1152);
            expect(
              Math.abs(measured - real),
              `${title_font} ${weight}: "${t.slice(0, 30)}" measured ${measured}, drawn ${real}`
            ).toBeLessThanOrEqual(1);
          }
        }
      }
    } finally {
      await browser.close();
    }
  }, 120_000);

  it("a 500 title on a text face with no 500 (Manrope, Lora) is measured as the browser draws it, at 400", async () => {
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch(LAUNCH);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      for (const font of ["Manrope", "Lora"] as const) {
        const kit: SlidesKit = { ...DEFAULT_KIT, font, title: { size: 48, weight: 500 } };
        const css = houseCss(paletteOf("classic"), kit);
        const mm = new Measurer(css, font);
        // Lengths where a 600 measure wraps a line sooner than the 400 drawn (fit.ts before CSS matching).
        for (const n of [8, 15, 16, 22]) {
          const words = Array<string>(n).fill("Prices").join(" ");
          await page.setContent(
            simpleSlideDoc(
              { css: `${css}\n.ss-title{max-width:none!important;margin:0!important}` },
              {
                html: `<div style="width:1152px;flex:none"><header class="ss-head"><h1 class="ss-title">${words}</h1></header></div>`,
              }
            )
          );
          await page.evaluate("document.fonts.ready.then(() => true)");
          const real = (await page.evaluate(
            `document.querySelector(".ss-title").getBoundingClientRect().height`
          )) as number;
          const fit = mm.titleHeight(parseDocument(words, { decodeEntities: true }), 1152);
          expect(
            Math.abs(fit - real),
            `${font} × ${n}: measured ${fit}, drawn ${real}`
          ).toBeLessThanOrEqual(1);
        }
      }
    } finally {
      await browser.close();
    }
  }, 120_000);
});
