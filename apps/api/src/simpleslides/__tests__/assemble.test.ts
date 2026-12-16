/**
 * simpleslides (slice 1): a page assembled by code from the model's envelope. Figures written from their tokens, the
 * stray-figure scan, trace, the sanitiser's allowlist, and a chart slot drawn by code. No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, dropSetOf, envelopeOf, type Envelope } from "../assemble.js";
import { settledTitle } from "../make.js";
import { houseCss } from "../frame.js";

const MARKET =
  "The German pod market reached €1.9 billion in 2025, up from €1.5 billion in 2020. Private label held 21% of sales in 2025.";
const OTHER = "Discounters sold 340 million pods in 2025.";

function facts(): Facts {
  return readFacts({
    title: "Coffee pods, Germany",
    sources: [
      { id: "A1", title: "The market", text: MARKET, publisher: "Euromonitor" },
      { id: "A2", title: "Discounters", text: OTHER, publisher: "Lidl annual report" },
    ],
  });
}

/** The ref of the figure written `written` (the facts give every figure one). */
function refOf(f: Facts, written: string): string {
  const hit = [...f.figures.values()].find((x) => x.written.includes(written));
  if (!hit)
    throw new Error(
      `no figure ${written}: ${[...f.figures.values()].map((x) => x.written).join(" | ")}`
    );
  return hit.key;
}

/** The failures that are not soft: a unit left off, a body too tall or too empty (fit.ts) is the fix round's, not these tests'. */
const hardOf = <T extends { soft?: string }>(a: { failures: T[] }) =>
  a.failures.filter((f) => !f.soft);

const page = (f: Facts, env: Partial<Envelope>, drop?: ReturnType<typeof dropSetOf>) =>
  assemblePage(
    { title: "Pods are a growing market", label: "Market size", html: "", ...env },
    { facts: f, palette: paletteOf("classic"), rowTitle: "The market", sources: ["A1"] },
    drop ? { drop } : {}
  );

describe("simpleslides page assembly", () => {
  it("writes every figure from its token, with its ref and source, and names the source", () => {
    const f = facts();
    const n = refOf(f, "1.9");
    const out = page(f, {
      title: `The market reached {${n}} in 2025`,
      html: `<div class="ss-tile ss-accent"><div class="ss-tile-value">{${n}}</div><div class="ss-tile-label">Market in 2025</div></div>`,
    });
    expect(hardOf(out)).toEqual([]);
    expect(out.body).toContain(`data-fig="${n}"`);
    expect(out.body).toContain('data-src="A1"');
    // In a tile (display size) the figure's own unit is set small: "€1.9" then " billion". The euro is drawn with the
    // symbol its source wrote (20 Nov: slides read "GBP 7,500" for "£7,500").
    expect(out.body).toMatch(
      /<span class="fig"[^>]*>€1\.9<span class="fig-u"> billion<\/span><\/span>/
    );
    expect(out.titleHtml).toMatch(
      /The market reached <span class="fig"[^>]*>€1\.9 billion<\/span> in 2025/
    );
    expect(out.refs).toEqual([n]);
    expect(out.source).toBe("Source: Euromonitor.");
    expect(out.body).not.toContain("{");
  });

  it("a figure typed outside a token fails; years are words; the last resort takes only that sentence out, its block stays", () => {
    const f = facts();
    const n = refOf(f, "21%");
    const env = {
      html: `<p>Private label held {${n}} of sales in 2025.</p><div class="ss-tile"><div class="ss-tile-value">42%</div></div>`,
    };
    const out = page(f, env);
    expect(hardOf(out)).toHaveLength(1);
    expect(hardOf(out)[0]!.text).toMatch(/types "42%"/);
    const trimmed = page(f, env, dropSetOf(out.failures));
    expect(hardOf(trimmed)).toEqual([]);
    expect(trimmed.body).not.toContain("42");
    // Nothing else goes (record, 19 Oct): the tile the sentence was in stays as written.
    expect(trimmed.body).toContain('<div class="ss-tile"><div class="ss-tile-value"></div></div>');
    expect(trimmed.body).toContain(`data-fig="${n}"`);
  });

  it("trace: a figure from a source the row does not draw on fails, and drop mode removes its sentence", () => {
    const f = facts();
    const foreign = refOf(f, "340");
    const own = refOf(f, "1.9");
    const env = { html: `<p>Discounters sold {${foreign}} pods. The market reached {${own}}.</p>` };
    const out = page(f, env);
    expect(out.failures.map((x) => x.text).join(" ")).toMatch(
      /from A2, which this slide does not draw on/
    );
    const trimmed = page(f, env, dropSetOf(out.failures));
    expect(trimmed.body).not.toContain(foreign);
    expect(trimmed.body).toContain(`data-fig="${own}"`);
  });

  it("a slide in words (its row draws on no source) can place no figure: a ref, a typed figure or a typed title all fail, and drop mode keeps only its words", () => {
    const f = facts();
    const market = refOf(f, "1.9");
    const words = (env: Partial<Envelope>, drop?: ReturnType<typeof dropSetOf>) =>
      assemblePage(
        { title: "What we'd do next", label: "Next steps", html: "", ...env },
        { facts: f, palette: paletteOf("classic"), rowTitle: "What we'd do next", sources: [] },
        drop ? { drop } : {}
      );
    const env = {
      title: "Cut costs 40% next year",
      html: `<p>The market reached {${market}}.</p><p>Margins rise 12%.</p><p>Start with one discounter.</p>`,
    };
    const out = words(env);
    const said = hardOf(out)
      .map((x) => x.text)
      .join(" ");
    expect(said).toMatch(/which this slide does not draw on/);
    expect(said).toMatch(/types "12%"/);
    expect(said).toMatch(/types "40%"/);
    const trimmed = words(env, dropSetOf(out.failures));
    expect(hardOf(trimmed)).toEqual([]);
    expect(trimmed.refs).toEqual([]);
    expect(trimmed.body).not.toMatch(/data-fig|1\.9|12%/);
    expect(trimmed.body).toContain("Start with one discounter.");
    expect(trimmed.titleHtml).toBe("What we'd do next");
    // A row title typing a figure is settled without it before any page is written.
    expect(settledTitle("Cut costs 40% next year", f, [])).not.toMatch(/\d/);
  });

  it("an unknown token fails; a failing title becomes the row's own title in drop mode", () => {
    const f = facts();
    const env = { title: "Sales rose 12% in a year", html: "<p>{nonsense}</p>" };
    const out = page(f, env);
    expect(out.failures.length).toBeGreaterThanOrEqual(2);
    const trimmed = page(f, env, dropSetOf(out.failures));
    expect(trimmed.titleHtml).toBe("The market");
    // The paragraph the failing sentence was in stays (code no longer prunes the blocks around it).
    expect(trimmed.body).toBe("<p></p>");
  });

  it("the sanitiser keeps only the allowlist: no script, handler, frame, image, style sheet, url() or model-written figure span", () => {
    const f = facts();
    const out = page(f, {
      html:
        `<script>alert(1)</script><style>body{display:none}</style>` +
        `<div class="ss-panel" onclick="steal()" style="background:url(https://evil.test/x.png)">Pods sell well</div>` +
        `<p style="height:auto;padding:4px" id="x">Prices hold</p>` +
        `<iframe src="https://evil.test"></iframe><img src=x onerror="alert(1)"><svg><script>1</script></svg>` +
        `<a href="javascript:alert(1)">a link</a><form action="https://evil.test"><input name="p"></form>` +
        `<span data-fig="A1:n1" data-src="A1">Brand share</span><!-- note --><h1>Big</h1>`,
    });
    const b = out.body;
    for (const bad of [
      "<script",
      "<style",
      "onclick",
      "url(",
      "<iframe",
      "<img",
      "<svg",
      "<form",
      "<input",
      "href",
      "javascript:",
      "data-fig",
      "<!--",
      "<h1",
      'id="x"',
    ])
      expect(b).not.toContain(bad);
    expect(b).toContain('<div class="ss-panel">Pods sell well</div>');
    // No width or padding across (review of #1138/#1139: no box drawn as long as a figure says); an allowed height stays.
    expect(b).toContain('<p style="height:auto">Prices hold</p>');
    expect(b).toContain("a link");
    // A body h1 (or h2, h4) is the one kit heading, h3: the frame's title is the page's only h1.
    expect(b).toContain("<h3>Big</h3>");
    expect(hardOf(out)).toEqual([]);
  });

  it("escapes text the model wrote, so words never become markup", () => {
    const f = facts();
    const out = page(f, { html: "<p>Brands &lt;script&gt; and pods</p>" });
    expect(out.body).toBe("<p>Brands &lt;script&gt; and pods</p>");
  });

  it("draws a chart slot from its spec with code's own values, as SVG", () => {
    const f = facts();
    const a = refOf(f, "1.5");
    const z = refOf(f, "1.9");
    const out = page(f, {
      html: `<div class="ss-row"><div data-chart="c1" style="height:320px"></div><p>The market grew.</p></div>`,
      charts: [
        {
          id: "c1",
          w: 640,
          h: 320,
          type: "column",
          title: "German pod market, EUR billion",
          series: [
            {
              points: [
                { label: "2020", value: `{${a}}` },
                { label: "2025", value: { ref: z } },
              ],
            },
          ],
          focus: "2025",
        },
      ],
    });
    expect(hardOf(out)).toEqual([]);
    expect(out.charts).toEqual(["c1"]);
    expect(out.body).toMatch(
      /data-chart="c1"[^>]*class="ss-chart"><svg [^>]*viewBox="0 0 480 240"/
    );
    expect(out.body).toContain("<rect");
    expect(out.body).toContain("1.9");
    expect(out.refs.sort()).toEqual([a, z].sort());
  });

  it("a chart with a typed figure in its words, or a slot with no chart, fails; drop mode removes it", () => {
    const f = facts();
    const z = refOf(f, "1.9");
    const env = {
      html: `<div data-chart="c1"></div><div data-chart="c9"></div><p>Pods.</p>`,
      charts: [
        {
          id: "c1",
          type: "bar_ranked",
          title: "Makers by 40% share",
          items: [{ label: "Market", value: { ref: z } }],
        },
      ],
    };
    const out = page(f, env);
    const said = out.failures.map((x) => x.text).join(" ");
    expect(said).toMatch(/chart c1: its words type "40%"/);
    expect(said).toMatch(/data-chart="c9" has no chart/);
    const trimmed = page(f, env, dropSetOf(out.failures));
    expect(trimmed.body).toBe("<p>Pods.</p>");
  });

  it("reads the envelope, and says plainly when a reply is not one", () => {
    expect("env" in envelopeOf({ title: "T", html: "<p>x</p>" })).toBe(true);
    const bad = envelopeOf({ html: 3 });
    expect("error" in bad && bad.error).toMatch(/^The reply is not the page's JSON/);
  });

  it("a row title's figures are settled before it can show: a stated one becomes its token, another is taken out", () => {
    const f = facts();
    const stated = settledTitle("The market reached €1.9 billion in 2025", f, ["A1"]);
    expect(stated).toMatch(/\{A1:n\d+\}/);
    const unstated = settledTitle("Sales jumped 42% as pods took over", f, ["A1"]);
    expect(unstated).not.toMatch(/42/);
    expect(unstated).toMatch(/pods/);
    // Drop mode falls back to the row's title: even an unsettled one never shows a typed figure.
    const out = page(f, { title: "Up 99% in a year", html: "<p>x</p>" }, new Set());
    const raw = assemblePage(
      { title: "Up 99% in a year", label: "", html: "" },
      {
        facts: f,
        palette: paletteOf("classic"),
        rowTitle: "Sales jumped 42% as pods took over",
        sources: ["A1"],
      },
      { drop: new Set() }
    );
    expect(out.titleHtml).toBe("The market");
    expect(raw.titleHtml).not.toMatch(/42/);
  });

  it("a failing fact takes out only the chart cell that holds it; a chart left with no cells goes", () => {
    const f = facts();
    const z = refOf(f, "1.9");
    const env = {
      html: `<div data-chart="c1" style="height:300px"></div><p>Pods grew.</p>`,
      charts: [
        {
          id: "c1",
          type: "bar_ranked",
          title: "Market",
          items: [{ label: "Germany", value: { ref: z } }],
        },
      ],
    };
    expect(page(f, env).charts).toEqual(["c1"]);
    const dropped = page(f, env, new Set([z]));
    expect(dropped.body).not.toContain("<svg");
    expect(dropped.body).toBe("<p>Pods grew.</p>");
    // Two bars, one failing: the other bar is drawn, and the chart stays.
    const a = refOf(f, "1.5");
    const two = {
      ...env,
      charts: [
        {
          id: "c1",
          type: "bar_ranked",
          title: "Market",
          items: [
            { label: "2020", value: { ref: a } },
            { label: "2025", value: { ref: z } },
          ],
        },
      ],
    };
    const kept = page(f, two, new Set([z]));
    expect(kept.charts).toEqual(["c1"]);
    expect(kept.refs).toEqual([a]);
    expect(kept.body).toContain(">2020<");
    expect(kept.body).not.toContain(">2025<");
  });

  it("inline style is an allowlist: no text-writing, positioning or off-theme colour; no frame classes in the body", () => {
    const f = facts();
    const out = page(f, {
      html:
        `<ul style='list-style-type:"42% ";counter-reset:x 42;gap:8px'><li>Pods</li></ul>` +
        `<div class="ss-title ss-panel ss-foot" style="position:absolute;top:0;z-index:9;color:var(--accent);background:#ff0000;border-top:3px solid var(--accent);transform:scale(2)">Note</div>`,
    });
    expect(out.body).toContain('<ul style="gap:8px"><li>Pods</li></ul>');
    expect(out.body).toContain(
      '<div class="ss-panel" style="color:var(--accent);border-top:3px solid var(--accent)">Note</div>'
    );
    for (const bad of [
      "list-style",
      "counter",
      "42%",
      "position",
      "z-index",
      "#ff0000",
      "transform",
      "ss-title",
      "ss-foot",
    ])
      expect(out.body).not.toContain(bad);
    expect(houseCss(paletteOf("classic"))).toMatch(/\.ss-body\{position:relative;contain:paint;/);
  });
});
