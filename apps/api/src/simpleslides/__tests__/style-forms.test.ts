/**
 * W2-A: a Style may own a slide's layout (`forms`: rail, band, side panel per slide type). Proved on Classic with a test
 * Style that uses all three (fixtures/forms-look.ts). A Style with no forms draws exactly as before: no class, no rule,
 * no line, no master is added.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { parseDocument } from "htmlparser2";
import {
  SlideLookSchema,
  simpleslidesColumnOf,
  slidesKey,
  type DrawnPage,
  type LayoutFont,
  type SimpleDeck,
  type SlideType,
} from "@simplesurface/shared";
import { assemblePage, fitOf, sourcesPages } from "../assemble.js";
import { readFacts } from "../../slide-maker/facts.js";
import { framedPage, partSig, rebuildDeck, type SlideKit } from "../deck.js";
import { deckPptx } from "../export-pptx.js";
import {
  BAND,
  BODY_H,
  BODY_W,
  PANEL,
  RAIL,
  RAIL_LIFT,
  bodyBoxFor,
  cutToWidth,
  labelRowWidth,
  bodyWidthOf,
  firstTopElement,
  formClasses,
  formOf,
  framePage,
  houseCss,
  writerBoxOf,
  type PageForm,
} from "../frame.js";
import { pageMessages, writerExamples } from "../make.js";
import { parseCompound, parseCss, Measurer } from "../fit.js";
import { lookRecord, offeredLooks, withLook } from "../bench/looks.js";
import { exampleGuardProblems, lookFormProblems } from "../bench/checks.js";
import { exampleNamed, slideExamples } from "../examples.js";
import { allSections, slidesKit } from "../bench/catalogue.js";
import { deckContents } from "../deck-contents.js";
import { EMPTY_SNAPSHOT, withContentScope } from "../../moe-content/store.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";
import { FORMS_LOOK_ID, formsLook, heroFirst, rowOf, typedDeck } from "./fixtures/forms-look.js";

const inForms = <T>(fn: () => T): T => withLook(formsLook(), fn, FORMS_LOOK_ID);
const KIT_TITLE_SIZE = () => inForms(() => slidesKit().title.size);
const FORMS_KIT: SlideKit = { ...KIT, look: FORMS_LOOK_ID, lookRecord: formsLook() };

const page = (form?: PageForm, body = "<p>Words.</p>") =>
  framePage({
    label: "Demand",
    titleHtml: "Pilot drops grew fourfold",
    body,
    source: "Source: telemetry",
    page: 3,
    total: 9,
    marker: "Halden",
    ...(form ? { form } : {}),
    nav: { labels: ["Summary", "Demand", "Cost"], at: 1 },
  });

/**
 * The battery deck, its pages typed: one of each form, and each panel page leading with a hero (the test's own, per
 * page: heroFirst). `bare` leaves the chart page's panel with no hero.
 */
function provenDeck(opts: { bare?: boolean } = {}): SimpleDeck {
  const written = batteryWritten({ pages: 4 });
  const heroes: Record<string, string> = {
    [written.slides[1]!.id]: "the key figures' lead",
    ...(opts.bare ? {} : { [written.slides[4]!.id]: "the chart's lead" }),
  };
  const deck = {
    ...written,
    slides: written.slides.map((s) =>
      heroes[s.id] ? { ...s, env: { ...s.env!, html: heroFirst(s.env!.html, heroes[s.id]!) } } : s
    ),
  };
  return typedDeck(deck, {
    [written.slides[1]!.id]: "key_figures",
    [written.slides[2]!.id]: "summary",
    [written.slides[3]!.id]: "two_column",
    [written.slides[4]!.id]: "chart",
  });
}

describe("a Style with no forms draws as before", () => {
  it("frames, styles and fits a page exactly as the house frame", () => {
    const html = page();
    expect(html).not.toMatch(/ss-form-|ss-type-|ss-rail|ss-band|ss-side|ss-nav/);
    expect(html.startsWith('<section class="ss-slide"><header class="ss-head">')).toBe(true);
    const css = withLook(lookRecord("editorial")!, () => houseCss(paletteOf("editorial")));
    expect(css).not.toContain(".ss-rail");
    expect(houseCss(paletteOf("classic"))).not.toContain(".ss-rail");
    expect(formOf("chart")).toBeUndefined();
    expect(withLook(lookRecord("editorial")!, () => formOf("chart"))).toBeUndefined();
    expect(bodyBoxFor(80)).toBe(bodyBoxFor(80, undefined));
  });

  it("rebuilds a Classic deck with no form class anywhere, and the PPTX defines the house masters only", async () => {
    const deck = rebuildDeck(typedDeck(batteryWritten({ pages: 2 }), {}), KIT).deck;
    for (const s of deck.slides) expect(s.html).not.toMatch(/ss-form-|ss-rail|ss-band|ss-side/);
    const bytes = await deckPptx(deck, { layout: async () => null, kit: KIT });
    const files = unzipSync(new Uint8Array(bytes));
    const masters = Object.keys(files).filter((k) => /slideMasters\/slideMaster\d+\.xml$/.test(k));
    expect(masters.length).toBeLessThanOrEqual(4);
  });
});

describe("the forms field", () => {
  it("is a Style's optional field, keyed by slide type and `all`", () => {
    const ok = SlideLookSchema.safeParse(formsLook());
    expect(ok.success).toBe(true);
    const bad = SlideLookSchema.safeParse({ ...formsLook(), forms: { nope: { frame: "rail" } } });
    expect(bad.success).toBe(false);
    const frame = SlideLookSchema.safeParse({ ...formsLook(), forms: { all: { frame: "grid" } } });
    expect(frame.success).toBe(false);
  });

  it("a type's own entry over `all`; none for the cover", () => {
    inForms(() => {
      expect(formOf("chart")).toEqual({ type: "chart", frame: "panel", side: "right" });
      expect(formOf("key_figures")).toEqual({ type: "key_figures", frame: "panel", side: "left" });
      expect(formOf("summary")).toEqual({ type: "summary", frame: "rail", side: "left" });
      expect(formOf("process")).toEqual({ type: "process", frame: "band", side: "left" });
      expect(formOf(undefined)).toEqual({ frame: "band", side: "left" });
      expect(formOf("cover")).toBeUndefined();
    });
  });
});

describe("the frame in each form", () => {
  const form = (
    frame: PageForm["frame"],
    type: SlideType = "chart",
    side: "left" | "right" = "left"
  ) => ({ type, frame, side }) as PageForm;

  it("writes the type and form classes, and keeps h1.ss-title and main.ss-body", () => {
    for (const f of [form("rail"), form("band"), form("panel"), form("default")]) {
      const html = page(f);
      expect(html).toContain(`<section class="ss-slide ${formClasses(f).join(" ")}">`);
      const doc = parseDocument(html);
      const all = (pred: (c: string, name: string) => boolean) => {
        const out: string[] = [];
        const walk = (n: { children?: unknown[] }) =>
          (n.children ?? []).forEach((c) => {
            const e = c as { name?: string; attribs?: { class?: string } };
            if (e.name && pred(e.attribs?.class ?? "", e.name)) out.push(e.name);
            walk(c as { children?: unknown[] });
          });
        walk(doc);
        return out;
      };
      expect(all((c, n) => n === "h1" && c === "ss-title")).toHaveLength(1);
      expect(all((c, n) => n === "main" && c === "ss-body")).toHaveLength(1);
    }
  });

  it("the rail holds the label row, the section and the nav, the title in the column; the band the label row, the nav and the title", () => {
    const rail = framePage({
      label: "Demand",
      titleHtml: "Pilot drops grew fourfold",
      body: '<div class="ss-hero">41%</div><p class="ss-takeaway">Grew fast.</p><p class="ss-takeaway">Not lifted.</p>',
      source: "",
      page: 3,
      form: form("rail", "summary"),
      nav: { labels: ["Summary", "Demand", "Cost"], at: 1 },
      section: { n: 2, name: "Demand" },
    });
    expect(rail).toContain(
      '<aside class="ss-rail"><div class="ss-labelrow"><span class="ss-lab"><span class="ss-n">03</span>Demand</span></div>' +
        '<div class="ss-rail-mark"><span class="ss-rail-n">02</span><p class="ss-rail-q">Demand</p></div>' +
        '<nav class="ss-nav"><span class="ss-nav-i">Summary</span><span class="ss-nav-i ss-nav-on">Demand</span><span class="ss-nav-i">Cost</span></nav></aside>' +
        '<header class="ss-head"><h1 class="ss-title">'
    );
    // The hero and one takeaway line stand in the rail; a second takeaway stays in the body.
    expect(rail).toContain(
      '<main class="ss-body"><div class="ss-lift"><div class="ss-hero">41%</div><p class="ss-takeaway">Grew fast.</p></div><p class="ss-takeaway">Not lifted.</p></main>'
    );
    // A takeaway alone is lifted too; a panel lifts the hero only.
    expect(page(form("rail"), '<p class="ss-takeaway">T</p><p>x</p>')).toContain(
      '<div class="ss-lift"><p class="ss-takeaway">T</p></div>'
    );
    expect(page(form("panel"), '<p class="ss-takeaway">T</p>')).not.toContain("ss-lift");
    // A first element closed by what follows it is not cut there; a comment before the hero is read past.
    expect(page(form("rail"), '<p class="ss-takeaway">T<div>x</div>')).not.toContain("ss-lift");
    expect(page(form("panel"), '<!-- c --><div class="ss-hero">h</div><p>x</p>')).toContain(
      '<div class="ss-lift"><!-- c --><div class="ss-hero">h</div></div><p>x</p>'
    );
    // The band's sections stand on a line of their own, under the label row, over the title.
    const band = page(form("band"));
    expect(band).toMatch(
      /<header class="ss-head ss-band"><div class="ss-labelrow"><span class="ss-lab">.*?<\/span><span class="ss-marker">Halden<\/span><\/div><nav class="ss-nav">.*?<\/nav><h1 class="ss-title">/
    );
    // The house frame lists no sections.
    expect(page(form("default"))).not.toContain("ss-nav");
  });

  it("the panel holds the body's leading hero, in place in the body, and draws the rest beside it", () => {
    const body =
      '<div class="ss-hero"><div class="ss-hero-value">41%</div><p class="ss-hero-label">of drops</p></div><div class="ss-row"><p>Rest.</p></div>';
    const html = page(form("panel", "key_figures", "left"), body);
    expect(html).toContain(
      '<aside class="ss-side"><nav class="ss-nav">' // the panel and its nav, outside the body
    );
    expect(html).toContain('<main class="ss-body"><div class="ss-lift"><div class="ss-hero">');
    expect(html).toContain('</div></div><div class="ss-row"><p>Rest.</p></div></main>');
    // A body that does not lead with a hero is drawn as written (assemblePage draws such a page in its fallback form).
    const plain = page(
      form("panel"),
      '<div class="ss-row"><p>x</p></div><div class="ss-hero">y</div>'
    );
    expect(plain).not.toContain("ss-lift");
    expect(firstTopElement('  <div class="a"><b>x</b></div><p>y</p>')).toMatchObject({ cls: "a" });
    expect(firstTopElement("words <div>x</div>")).toBeNull();
  });

  it("a body drawn smaller is scaled at its form's width, the panel's hero at full size", () => {
    const html = framePage({
      label: "L",
      titleHtml: "T",
      body: '<div class="ss-hero">h</div><p>rest</p>',
      source: "",
      page: 2,
      scale: 0.8,
      form: form("panel"),
    });
    expect(html).toContain(
      `<div class="ss-lift"><div class="ss-hero">h</div></div><div class="ss-fit" style="width:${Math.round(PANEL.mainW / 0.8)}px;transform:scale(0.8)"><p>rest</p></div>`
    );
  });

  it("the forms' CSS is in a formed Style's stylesheet only, and the editor's columns are the frame's", () => {
    const css = inForms(() => houseCss(paletteOf("classic")));
    // The rail page's title stands at the column's top and its body may run the column's height, as fit reckons them;
    // the panel's hero stands under the sections' list, never over it.
    expect(css).toContain(`.ss-form-rail .ss-title{margin-top:0;`);
    expect(css).toContain(
      `.ss-form-rail .ss-body{width:${RAIL.bodyW}px;max-height:${RAIL.bodyH}px;`
    );
    expect(css).toContain(`.ss-lift{`);
    expect(css).toMatch(
      new RegExp(`\\.ss-lift\\{[^}]*top:${PANEL.heroY}px;[^}]*height:${PANEL.heroH}px`)
    );
    expect(PANEL.heroY + PANEL.heroH).toBe(720 - PANEL.padY);
    for (const sel of [
      ".ss-rail{",
      ".ss-band{",
      ".ss-side{",
      ".ss-lift{",
      ".ss-form-rail .ss-body{",
    ])
      expect(css).toContain(sel);
    expect(simpleslidesColumnOf("ss-slide ss-form-rail")).toEqual({ x: RAIL.bodyX, w: RAIL.bodyW });
    expect(simpleslidesColumnOf("ss-slide ss-form-panel ss-side-left")).toEqual({
      x: PANEL.mainX,
      w: PANEL.mainW,
    });
    expect(simpleslidesColumnOf("ss-slide ss-form-panel ss-side-right")).toEqual({
      x: 64,
      w: PANEL.mainW,
    });
    expect(simpleslidesColumnOf("ss-slide ss-form-band")).toEqual({ x: 64, w: BODY_W });
    expect(bodyWidthOf(form("band"))).toBe(BODY_W);
  });
});

describe("fit and the writer's box in a form", () => {
  const tall = `<div class="ss-row">${"<p>One line of words that runs on a little.</p>".repeat(14)}</div>`;

  it("the rail's body is the column under its title, taller than the house frame's; the band's is shorter", () => {
    inForms(() => {
      const rail = formOf("summary")!;
      expect(bodyBoxFor(84, rail)).toBe(720 - 60 - 36 - 84 - 22);
      expect(bodyBoxFor(84, rail)).toBeGreaterThan(bodyBoxFor(84));
      expect(bodyBoxFor(0, rail)).toBe(RAIL.bodyH - 22);
      const band = formOf("process")!;
      expect(bodyBoxFor(84, band)).toBeLessThan(bodyBoxFor(84));
      expect(writerBoxOf(rail).w).toBe(RAIL.bodyW);
      expect(writerBoxOf(formOf("chart")!).w).toBe(PANEL.mainW);
    });
    expect(BODY_H).toBe(468);
  });

  it("measures the body at its form's width: the narrow panel column needs more height", () => {
    const doc = () => parseDocument(tall, { decodeEntities: true });
    const house = fitOf(doc(), paletteOf("classic"));
    const panel = inForms(() => fitOf(doc(), paletteOf("classic"), new Map(), "", formOf("chart")));
    expect(panel.height).toBeGreaterThan(house.height);
    const rail = inForms(() =>
      fitOf(doc(), paletteOf("classic"), new Map(), "A title", formOf("summary"))
    );
    expect(rail.box).toBeGreaterThan(house.box);
  });

  it("a panel page's hero is measured in the panel; a page with none hears of it (a hint)", () => {
    const hero =
      '<div class="ss-hero"><div class="ss-hero-value">41%</div><p class="ss-hero-label">of drops</p></div><p>Rest.</p>';
    const fit = inForms(() =>
      fitOf(parseDocument(hero), paletteOf("classic"), new Map(), "", formOf("hero"))
    );
    expect(fit.side).toBeGreaterThan(0);
    expect(fit.side).toBeLessThan(PANEL.heroH);
    const none = inForms(() =>
      fitOf(parseDocument("<p>Rest.</p>"), paletteOf("classic"), new Map(), "", formOf("hero"))
    );
    expect(none.side).toBeUndefined();
  });

  it("a rail page's hero and takeaway line are measured in the rail; a rail page with neither has no finding", () => {
    const head =
      '<div class="ss-hero"><div class="ss-hero-value">41%</div></div><p class="ss-takeaway">Drops grew.</p>';
    const fit = inForms(() =>
      fitOf(
        parseDocument(head + "<p>Rest.</p>"),
        paletteOf("classic"),
        new Map(),
        "T",
        formOf("summary")
      )
    );
    expect(fit.side).toBeGreaterThan(0);
    expect(fit.side).toBeLessThan(RAIL_LIFT.h);
    const none = inForms(() =>
      fitOf(parseDocument("<p>Rest.</p>"), paletteOf("classic"), new Map(), "T", formOf("summary"))
    );
    expect(none.side).toBeUndefined();
  });

  it("a formed page's writer hears its box (and the panel's hero); a house page hears nothing new", () => {
    const msgs = (type: SlideType) =>
      pageMessages(
        { items: [] } as never,
        null,
        [{ title: "T", settled: "T", sources: [] }],
        0,
        { v: 1, rows: [rowOf(type)] },
        []
      )[1]!.content as string;
    const chart = inForms(() => msgs("chart"));
    expect(chart).toContain(`its body's box is ${PANEL.mainW} × `);
    expect(chart).toContain("ITS PANEL:");
    const rail = inForms(() => msgs("summary"));
    expect(rail).toContain(`its body's box is ${RAIL.bodyW} × `);
    expect(rail).toContain(`ITS RAIL:`);
    expect(rail).toContain(`in a box ${RAIL_LIFT.w} × ${RAIL_LIFT.h} px`);
    expect(rail).toContain('<p class="ss-takeaway">');
    expect(rail).not.toContain("ITS PANEL:");
    expect(chart).not.toContain("ITS RAIL:");
    expect(msgs("chart")).not.toContain("ITS BOX:");
  });
});

describe("the Style's example for a type", () => {
  const ofType = (t: SlideType) => slideExamples().find((e) => e.type === t && !e.cover)!;

  it("is read in place of the row's, when it is an example of the row's type", () => {
    const own = ofType("hero");
    const other = ofType("chart");
    const rec = { ...formsLook(), forms: { hero: { example: own.name } } };
    const row = { ...rowOf("hero"), example: other.name };
    expect(withLook(rec, () => writerExamples(row)).examples.map((e) => e.name)).toEqual([
      own.name,
    ]);
    // An example of another type is not taken: the row's own stands.
    const wrong = { ...formsLook(), forms: { hero: { example: other.name } } };
    expect(withLook(wrong, () => writerExamples(row)).examples.map((e) => e.name)).toEqual([
      other.name,
    ]);
    expect(writerExamples(row).examples.map((e) => e.name)).toEqual([other.name]);
  });

  it("the per-Style guard: the example exists, is of the type, and passes in the Style's form", () => {
    const hero = ofType("hero");
    const ok = {
      ...formsLook(),
      forms: { ...formsLook().forms, hero: { frame: "panel" as const, example: hero.name } },
    };
    // No seeded hero example leads with a top-level hero, so a panel cannot hold one: refused (round 2, S4).
    const found = lookFormProblems(FORMS_LOOK_ID, ok);
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((x) => x.includes(hero.name))).toBe(true);
    expect(found.some((x) => x.includes("side panel"))).toBe(true);
    const gone = { ...formsLook(), forms: { hero: { example: "example-no-such" } } };
    expect(lookFormProblems(FORMS_LOOK_ID, gone)).toEqual([
      "its hero form names example-no-such, which is not a published example",
    ]);
    const wrong = { ...formsLook(), forms: { hero: { example: ofType("chart").name } } };
    expect(lookFormProblems(FORMS_LOOK_ID, wrong)[0]).toMatch(/an example of type chart/);
  });
});

describe("a part placed by hand on a formed page", () => {
  it("is drawn at full size when the form stands it in its frame, at the body's scale otherwise", () => {
    const body = '<div class="ss-hero">h</div><p>rest</p>';
    const s = {
      label: "L",
      titleHtml: "T",
      body,
      source: "",
      ground: { got: "light" },
      fit: { scale: 0.8 },
      form: { type: "hero", frame: "panel", side: "left" },
      refs: [],
      charts: [],
    };
    const place = { sig: partSig(body), parts: { b1: { dx: 10, dy: 20 }, b2: { dx: 10, dy: 20 } } };
    const { html } = framedPage(s as never, { id: "s1", page: 2, marker: "" }, place);
    expect(html).toContain('<div class="ss-lift"><div data-part="b1" style="translate:10px 20px"');
    expect(html).toContain('<p data-part="b2" style="translate:12.5px 25px"');
  });
});

describe("a deck in the test Style", () => {
  it("draws each typed page in its form, and its Sources pages in the band", () => {
    const { deck } = rebuildDeck(provenDeck(), FORMS_KIT);
    const cls = (i: number) => /<section class="([^"]+)"/.exec(deck.slides[i]!.html)![1];
    expect(cls(0)).not.toContain("ss-form");
    expect(cls(1)).toBe("ss-slide ss-form-panel ss-type-key_figures ss-side-left");
    expect(deck.slides[1]!.html).toContain('<div class="ss-lift">');
    expect(cls(2)).toBe("ss-slide ss-form-rail ss-type-summary");
    expect(cls(3)).toBe("ss-slide ss-form-band ss-type-two_column");
    expect(cls(4)).toContain("ss-form-panel ss-type-chart ss-side-right");
    // The Sources pages take the `sources` type's form (here the band, from `all`).
    const ref = { key: "k", title: "A source", publisher: "", n: 1 } as never;
    const [sources] = inForms(() => sourcesPages([[ref]], paletteOf("classic")));
    expect(sources!.form).toEqual({ type: "sources", frame: "band", side: "left" });
    // With no sections in its plan, the deck's sections are its pages' labels; this page's marked, and no section heads
    // its rail (fix-charter-r5: never a study question; the label row names the page).
    expect(deck.slides[2]!.html).toMatch(
      /<nav class="ss-nav">(<span class="ss-nav-i( ss-nav-on)?">[^<]+<\/span>)+<\/nav>/
    );
    expect(deck.slides[2]!.html).not.toContain("ss-rail-mark");
    expect(deck.css).toContain(".ss-rail{background:#7A1F33}");
  });

  it("lists no section the planner did not name: the rows' sections are the examples', the deck's are its labels", () => {
    // fix-charter-r5: the default deck type does not have the planner name sections (plan_sections false): a row's
    // section is the one of the example it adapts, which names what the example was written for, not the page.
    const [a, b] = allSections();
    const plain = provenDeck();
    if (plain.plan?.v !== 2) throw new Error("not a plan v2");
    const ids = plain.slides.slice(1).map((s) => s.id);
    const rows = { ...plain.plan.rows };
    ids.forEach((id, i) => (rows[id] = { ...rows[id]!, section: i < 2 ? a!.id : b!.id }));
    const { deck } = rebuildDeck({ ...plain, plan: { ...plain.plan, rows } }, FORMS_KIT);
    const rail = deck.slides[2]!.html;
    const label = /<span class="ss-lab"><span class="ss-n">\d+<\/span>([^<]*)</.exec(rail)![1]!;
    const nav = [...rail.matchAll(/<span class="ss-nav-i[^"]*">([^<]+)</g)].map((m) => m[1]);
    const labels = deck.slides
      .slice(1, 1 + ids.length)
      .map((s) => /<span class="ss-lab"><span class="ss-n">\d+<\/span>([^<]*)</.exec(s.html)![1]);
    expect(nav).toEqual(
      deckContents(
        labels.map((l) => ({ label: l! })),
        false
      )
    );
    expect(nav).not.toContain(a!.name);
    expect(rail).toContain(`<span class="ss-nav-i ss-nav-on">${label}</span>`);
    expect(rail).not.toContain("ss-rail-mark");
    for (const s of deck.slides) {
      expect(s.html).not.toContain(a!.question);
      expect(s.html).not.toContain(b!.question);
    }
  });

  it("its PPTX draws the rail, band and panel as shapes (laid out from the HTML)", async () => {
    const { deck } = rebuildDeck(provenDeck(), FORMS_KIT);
    const bytes = await deckPptx(deck, { layout: async () => null, kit: FORMS_KIT });
    const files = unzipSync(new Uint8Array(bytes));
    const slide = (n: number) => strFromU8(files[`ppt/slides/slide${n}.xml`]!);
    const rects = (xml: string) =>
      [...xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)]
        .map((m) => m[0])
        .filter((x) => x.includes('prst="rect"'));
    const filled = (xml: string, hex: string) =>
      rects(xml).some((x) => x.includes(`<a:srgbClr val="${hex}"`));
    expect(filled(slide(2), "1F3BFF")).toBe(true); // the key figures' panel
    expect(filled(slide(3), "7A1F33")).toBe(true); // the summary's rail
    expect(filled(slide(4), "14264A")).toBe(true); // the band
    expect(filled(slide(5), "1F3BFF")).toBe(true); // the chart's panel
    // No picture stands in for a frame part.
    for (const n of [2, 3, 4]) expect(slide(n)).not.toContain("<p:pic>");
  });

  it("its PPTX from the renderer's layout has a master per form, its title where the form sets it", async () => {
    const { deck } = rebuildDeck(provenDeck(), FORMS_KIT);
    const font: LayoutFont = {
      family: "Geist",
      size: 34,
      weight: 400,
      italic: false,
      color: "rgb(20, 38, 74)",
      letterSpacing: 0,
      transform: "none",
      underline: false,
      shift: "none",
    };
    const at = (x: number, y: number, w: number): DrawnPage["items"][number] => ({
      k: "text",
      box: { x, y, w, h: 40 },
      lines: [{ x, y, w, h: 40 }],
      align: "left",
      lineHeight: 38,
      nowrap: false,
      balanced: true,
      clipped: false,
      runs: [{ text: "Title", font }],
      role: "title",
      cls: "ss-title",
    });
    const layouts: DrawnPage[] = deck.slides.map((s, i) => {
      const c = /<section class="([^"]+)"/.exec(s.html)![1]!;
      const col = simpleslidesColumnOf(c);
      return {
        ground: "rgb(255, 255, 255)",
        groundGradient: null,
        cover: i === 0,
        dark: false,
        items: [c.includes("ss-form-rail") ? at(col.x, 36, col.w) : at(col.x, 85, col.w)],
      };
    });
    const bytes = await deckPptx(deck, {
      layout: async () => layouts,
      render: async () => null,
      kit: FORMS_KIT,
    });
    const files = unzipSync(new Uint8Array(bytes));
    const masters = Object.keys(files)
      .filter((k) => /slideLayouts\/slideLayout\d+\.xml$/.test(k))
      .map((k) => /<p:cSld name="([^"]+)"/.exec(strFromU8(files[k]!))?.[1]);
    expect(masters).toEqual(
      expect.arrayContaining([
        "Simpleslides page (rail)",
        "Simpleslides page (band)",
        "Simpleslides page (panel left)",
        "Simpleslides page (panel right)",
      ])
    );
  });
});

describe("fit.ts reads :first-child and :last-child", () => {
  it("parses the pseudo-classes and matches an element by its place among its element siblings", () => {
    expect(parseCompound(".fig:last-child")).toMatchObject({ classes: ["fig"], last: true });
    expect(parseCompound("li:first-child")).toMatchObject({ tag: "li", first: true });
    expect(parseCompound(".a:hover")).toBeNull();
    const rules = parseCss(".ss-hero-value .fig:last-child>.ss-cite{display:inline-block;width:0}");
    expect(rules).toHaveLength(1);
  });

  it("the zero-width source mark after a display figure takes no width, as the browser draws it", () => {
    const css = houseCss(paletteOf("classic"));
    const mm = new Measurer(css);
    const with1 = parseDocument(
      '<div class="ss-hero"><div class="ss-hero-value"><span class="fig">41%<sup class="ss-cite">12</sup></span></div></div>',
      { decodeEntities: true }
    );
    const h = mm.bodyHeight(with1, 300);
    expect(h).toBeGreaterThan(0);
    expect(mm.wide).toBe(0);
  });
});

describe("a page assembled in a form", () => {
  it("records its form, and a panel page with no hero hears of it", () => {
    const facts = readFacts({
      title: "t",
      sources: [{ id: "P1", title: "x", publisher: "", text: "Sales fell 21% [1] in 2024." }],
      citations: [{ n: 1, title: "Sales", url: "https://example.org/a" }],
    });
    const a = inForms(() =>
      assemblePage(
        { label: "L", title: "A plain page", html: "<p>Only words here.</p>" },
        {
          facts,
          palette: paletteOf("classic"),
          rowTitle: "A plain page",
          sources: ["P1"],
          type: "hero",
        }
      )
    );
    // No hero to stand in the panel: the page is drawn in the Style's fallback form (its `all` band), with the hint.
    expect(a.form).toEqual({ type: "hero", frame: "band", side: "left" });
    expect(a.failures.some((f) => f.soft === "hint" && /panel/.test(f.text))).toBe(true);
    const house = assemblePage(
      { label: "L", title: "A plain page", html: "<p>Only words here.</p>" },
      {
        facts,
        palette: paletteOf("classic"),
        rowTitle: "A plain page",
        sources: ["P1"],
        type: "hero",
      }
    );
    expect(house.form).toBeUndefined();
  });
});

/* ── Round 2 (review-1387): empty frames, the rail's marker, the band's sections, the guard, the rail's hero ── */

/** The test Style with no `all` entry: a page its forms leave out, or one that falls back, is in the house frame. */
const noAll = () => {
  const { all: _all, ...forms } = formsLook().forms!;
  return { ...formsLook(), forms };
};

/** Every page laid out as the renderer would put its title (the placed path), for the masters. */
function placedLayouts(deck: SimpleDeck): DrawnPage[] {
  const font: LayoutFont = {
    family: "Geist",
    size: 34,
    weight: 400,
    italic: false,
    color: "rgb(20, 38, 74)",
    letterSpacing: 0,
    transform: "none",
    underline: false,
    shift: "none",
  };
  return deck.slides.map((s, i) => {
    const c = /<section class="([^"]+)"/.exec(s.html)![1]!;
    const col = simpleslidesColumnOf(c);
    const y = c.includes("ss-form-rail") ? 36 : 85;
    return {
      ground: "rgb(255, 255, 255)",
      groundGradient: null,
      cover: i === 0,
      dark: false,
      items: [
        {
          k: "text",
          box: { x: col.x, y, w: col.w, h: 40 },
          lines: [{ x: col.x, y, w: col.w, h: 40 }],
          align: "left",
          lineHeight: 38,
          nowrap: false,
          balanced: true,
          clipped: false,
          runs: [{ text: "Title", font }],
          role: "title",
          cls: "ss-title",
        },
      ],
    };
  });
}

/** The text boxes on a PPTX slide: their words and their rectangle (EMU). */
function textBoxes(xml: string): { text: string; x: number; y: number; w: number; h: number }[] {
  return [...xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)].flatMap((m) => {
    const sp = m[0];
    const text = [...sp.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => t[1]).join("");
    const off = /<a:off x="(\d+)" y="(\d+)"\/>/.exec(sp);
    const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(sp);
    return text && off && ext ? [{ text, x: +off[1]!, y: +off[2]!, w: +ext[1]!, h: +ext[2]! }] : [];
  });
}

const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe("round 2: a panel or rail with nothing to hold is not drawn", () => {
  const facts = () =>
    readFacts({
      title: "t",
      sources: [{ id: "P1", title: "x", publisher: "", text: "Sales fell 21% [1] in 2024." }],
      citations: [{ n: 1, title: "Sales", url: "https://example.org/a" }],
    });

  it("a panel page with no hero is drawn, fitted and exported in the house frame", async () => {
    const a = withLook(noAll(), () =>
      assemblePage(
        { label: "L", title: "A plain page", html: "<p>Only words here.</p>" },
        {
          facts: facts(),
          palette: paletteOf("classic"),
          rowTitle: "A plain page",
          sources: ["P1"],
          type: "chart",
        }
      )
    );
    expect(a.form).toEqual({ type: "chart", frame: "default", side: "right" });
    // Fitted in the house frame's 1152 px box, as a Classic page.
    const house = fitOf(parseDocument(a.body), paletteOf("classic"), new Map(), a.titleHtml);
    expect(a.fit.box).toBe(house.box);
    expect(a.fit.height).toBe(house.height);
    expect(a.failures.some((f) => f.soft === "hint" && /side panel/.test(f.text))).toBe(true);

    const kit: SlideKit = { ...KIT, look: FORMS_LOOK_ID, lookRecord: noAll() };
    const { deck } = rebuildDeck(provenDeck({ bare: true }), kit);
    const chart = deck.slides[4]!.html;
    expect(chart).toMatch(/^<section class="ss-slide ss-form-default ss-type-chart">/);
    expect(chart).not.toMatch(/ss-side|ss-lift|ss-nav/);
    // The placed PPTX gives the page the house master; no panel master is defined for it.
    const bytes = await deckPptx(deck, {
      layout: async () => placedLayouts(deck),
      render: async () => null,
      kit,
    });
    const files = unzipSync(new Uint8Array(bytes));
    const layoutName = (n: number) => {
      const rel = strFromU8(files[`ppt/slides/_rels/slide${n}.xml.rels`]!);
      const target = /slideLayouts\/(slideLayout\d+\.xml)/.exec(rel)![1]!;
      return /<p:cSld name="([^"]+)"/.exec(strFromU8(files[`ppt/slideLayouts/${target}`]!))![1];
    };
    expect(layoutName(5)).toBe("Simpleslides page");
    expect(layoutName(2)).toBe("Simpleslides page (panel left)");
  });

  it("in a Style whose `all` is a band, the panel page with no hero is drawn in the band", () => {
    const { deck } = rebuildDeck(provenDeck({ bare: true }), FORMS_KIT);
    expect(deck.slides[4]!.html).toMatch(/^<section class="ss-slide ss-form-band ss-type-chart">/);
    expect(deck.slides[4]!.html).toContain('<header class="ss-head ss-band">');
  });

  it("a rail stands with its sections' list alone; with no list and no section, it falls back", () => {
    // provenDeck's summary page lifts nothing: its rail stands, listing the deck's sections (the pages' labels).
    const listed = rebuildDeck(provenDeck(), FORMS_KIT).deck.slides[2]!.html;
    expect(listed).toMatch(/^<section class="ss-slide ss-form-rail ss-type-summary">/);
    expect(listed).toContain('<nav class="ss-nav">');
    // One label for every page: no list, no section, nothing lifted, but the label row stands the rail (fix-charter-r5:
    // a deck of more than six labels keeps its rail).
    const plain = provenDeck();
    const labelled = (label: string) => ({
      ...plain,
      slides: plain.slides.map((s) => (s.env ? { ...s, env: { ...s.env, label } } : s)),
    });
    const one = rebuildDeck(labelled("Same"), FORMS_KIT).deck.slides[2]!.html;
    expect(one).toMatch(/^<section class="ss-slide ss-form-rail ss-type-summary">/);
    expect(one).not.toMatch(/ss-nav|ss-rail-mark/);
    // No label either: the rail would be empty, so the band draws it.
    const same = labelled("");
    const { deck } = rebuildDeck(same, FORMS_KIT);
    expect(deck.slides[2]!.html).toMatch(
      /^<section class="ss-slide ss-form-band ss-type-summary">/
    );
    expect(deck.slides[2]!.html).not.toContain("ss-rail");
    // The Sources pages fall back the same way when their type is framed in a rail.
    const railed = {
      ...formsLook(),
      forms: { ...formsLook().forms, sources: { frame: "rail" as const } },
    };
    const ref = { key: "k", title: "A source", publisher: "", n: 1 } as never;
    const [kept] = withLook(railed, () => sourcesPages([[ref]], paletteOf("classic")));
    expect(kept!.form?.frame).toBe("rail");
    const [bare] = withLook(railed, () =>
      sourcesPages([[ref]], paletteOf("classic"), undefined, true)
    );
    expect(bare!.form?.frame).toBe("band");
  });
});

describe("round 2: the rail cuts the deck's marker at a word", () => {
  const long = "Global grid-scale battery storage outlook and its grid";

  it("on screen: whole words and an ellipsis, within the rail's width", () => {
    const html = framePage({
      label: "Demand",
      titleHtml: "T",
      body: "<p>x</p>",
      source: "",
      page: 3,
      marker: long,
      form: { type: "summary", frame: "rail", side: "left" },
    });
    const shown = /<span class="ss-marker">([^<]+)<\/span>/.exec(html)![1]!;
    expect(shown.endsWith("…")).toBe(true);
    const words = shown.slice(0, -1);
    expect(long.startsWith(words)).toBe(true);
    expect([" ", undefined]).toContain(long[words.length]);
    expect(labelRowWidth(shown)).toBeLessThanOrEqual(RAIL.innerW);
    // The house frame's marker is never cut here (make.ts deckMarker sizes it to the row).
    expect(page(undefined)).toContain('<span class="ss-marker">Halden</span>');
    // One word too long alone is cut inside it, never without the "…".
    const one = cutToWidth("Supercalifragilisticexpialidociousnesses", 120);
    expect(one.endsWith("…")).toBe(true);
    expect(labelRowWidth(one)).toBeLessThanOrEqual(120);
    expect(cutToWidth("Halden", 120)).toBe("Halden");
  });

  it("in the PPTX laid out from the HTML, the rail's marker is the cut one", async () => {
    const deck0 = provenDeck();
    const { deck } = rebuildDeck({ ...deck0, title: `${long} for the board` }, FORMS_KIT);
    const shown = /<span class="ss-marker">([^<]+)<\/span>/.exec(deck.slides[2]!.html)![1]!;
    expect(shown.endsWith("…")).toBe(true);
    const bytes = await deckPptx(deck, { layout: async () => null, kit: FORMS_KIT });
    const xml = strFromU8(unzipSync(new Uint8Array(bytes))["ppt/slides/slide3.xml"]!);
    const marker = textBoxes(xml).find((b) => b.text.toLowerCase().startsWith("global"));
    expect(marker?.text.toLowerCase()).toBe(shown.toLowerCase());
  });
});

describe("round 2: the band's sections stand on their own line", () => {
  const label40 = "Deployment bottleneck at the grid queues";

  it("geometry: the band keeps the line with or without sections, and fit and the writer count it", () => {
    const css = inForms(() => houseCss(paletteOf("classic")));
    expect(css).toContain(`.ss-band .ss-nav{display:flex;gap:20px;margin-top:${BAND.navGap}px;`);
    expect(css).toContain(
      `.ss-band .ss-labelrow+.ss-title{margin-top:${BAND.navGap + BAND.navH + BAND.gap}px}`
    );
    const band = { type: "two_column", frame: "band", side: "left" } as PageForm;
    const head =
      BAND.padTop + 27 + BAND.navGap + BAND.navH + BAND.gap + BAND.padBottom + BAND.below;
    expect(bodyBoxFor(90, band)).toBe(Math.min(BODY_H, 720 - 60 - head - 90));
    expect(inForms(() => writerBoxOf(band)).h).toBe(
      bodyBoxFor(Math.ceil(2 * 1.12 * KIT_TITLE_SIZE()), band)
    );
  });

  it("a 40-character label: no text box overlaps another in the band of the PPTX from the HTML", async () => {
    expect(label40).toHaveLength(40);
    const plain = provenDeck();
    const id = plain.slides[3]!.id;
    const deck0 = {
      ...plain,
      slides: plain.slides.map((s) =>
        s.id === id ? { ...s, env: { ...s.env!, label: label40 } } : s
      ),
    };
    const { deck } = rebuildDeck(deck0, FORMS_KIT);
    const html = deck.slides[3]!.html;
    expect(html).toContain(`${label40}</span>`);
    const nav = /<nav class="ss-nav"><span class="ss-nav-i[^"]*">([^<]+)</.exec(html)![1]!;
    const marker = /<span class="ss-marker">([^<]+)</.exec(html)![1]!;
    const bytes = await deckPptx(deck, { layout: async () => null, kit: FORMS_KIT });
    const xml = strFromU8(unzipSync(new Uint8Array(bytes))["ppt/slides/slide4.xml"]!);
    const boxes = textBoxes(xml);
    const find = (s: string) => boxes.find((b) => b.text.toLowerCase().includes(s.toLowerCase()));
    const lab = find(label40);
    const mark = find(marker);
    const navBox = find(nav);
    const title = boxes.find((b) => b !== lab && b !== mark && b !== navBox && b.y > navBox!.y);
    expect(lab && mark && navBox && title).toBeTruthy();
    // The page's numeral, then a gap, then the label (addPage's label row).
    expect(lab!.text).toMatch(/^04 {3}/);
    const head = [lab!, mark!, navBox!, title!];
    for (const a of head) for (const b of head) if (a !== b) expect(overlap(a, b)).toBe(false);
  });
});

describe("round 2: the rail's hero", () => {
  const hero = (value: string) =>
    `<div class="ss-hero"><div class="ss-hero-value">${value}</div><p class="ss-hero-label">installed</p></div><p>Rest.</p>`;

  it("is set at the rail's own size, and a value that would wrap there counts as wide", () => {
    const css = inForms(() => houseCss(paletteOf("classic")));
    expect(css).toContain(`.ss-form-rail .ss-lift .ss-hero-value{font-size:${RAIL.heroSize}px}`);
    const fit = (value: string) =>
      inForms(() =>
        fitOf(parseDocument(hero(value)), paletteOf("classic"), new Map(), "T", formOf("summary"))
      );
    expect(
      fit('<span class="fig">126.1</span> <span class="ss-unit">GW</span>').wide
    ).toBeUndefined();
    // The figure fits the rail; its unit does not, beside it: the value would wrap.
    expect(
      fit('<span class="fig">126.1</span> <span class="ss-unit">GW of storage a year</span>').wide
    ).toBeGreaterThan(0);
    // The panel keeps the kit's hero size, and its unit may stand under the figure there: not counted.
    const panel = inForms(() =>
      fitOf(
        parseDocument(hero('<span class="fig">1,250</span> <span class="ss-unit">MW</span>')),
        paletteOf("classic"),
        new Map(),
        "T",
        formOf("hero")
      )
    );
    expect(panel.side).toBeGreaterThan(0);
    expect(panel.wide).toBeUndefined();
  });

  it("in the PPTX from the HTML, the lifted value is set at the rail's size or smaller", async () => {
    const plain = provenDeck();
    const p = plain.slides[2]!;
    const deck0 = {
      ...plain,
      slides: plain.slides.map((s) =>
        s.id === p.id
          ? { ...s, env: { ...s.env!, html: heroFirst(s.env!.html, "the summary's lead") } }
          : s
      ),
    };
    const { deck } = rebuildDeck(deck0, FORMS_KIT);
    expect(deck.slides[2]!.html).toContain(
      '<div class="ss-lift"><div data-part="b1" class="ss-hero">'
    );
    const bytes = await deckPptx(deck, { layout: async () => null, kit: FORMS_KIT });
    const xml = strFromU8(unzipSync(new Uint8Array(bytes))["ppt/slides/slide3.xml"]!);
    const sizes = [...xml.matchAll(/ sz="(\d+)"/g)].map((m) => Number(m[1]));
    // 64 px is 48 pt (sz 4800); the body's hero would be 104 px (7800).
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4800);
    const lifted = textBoxes(xml).find((b) => b.text.includes("(test hero)"));
    expect(lifted).toBeTruthy();
  });
});

describe("round 2: the example guard and the forms field", () => {
  it("an offered Style with a panel hero form still lets example-hero-exhibit save", () => {
    const offered = {
      ...formsLook(),
      draft: false,
      forms: { ...formsLook().forms, hero: { frame: "panel" as const } },
    };
    withContentScope(
      {
        snap: EMPTY_SNAPSHOT,
        drafts: new Map([[slidesKey("look", FORMS_LOOK_ID), offered]]),
        draftOf: "test",
      },
      () => {
        expect(offeredLooks().map((l) => l.id)).toContain(FORMS_LOOK_ID);
        expect(exampleGuardProblems(exampleNamed("example-hero-exhibit")!)).toEqual([]);
      }
    );
  });

  it("a Style's own example passes in its form when it fits; hints are not refusals", () => {
    const rail = {
      ...formsLook(),
      forms: { summary: { frame: "rail" as const, example: "example-bluf" } },
    };
    expect(lookFormProblems(FORMS_LOOK_ID, rail)).toEqual([]);
    // A rail example that does not fit is refused.
    const wide = {
      ...formsLook(),
      forms: { hero: { frame: "rail" as const, example: "example-hero-exhibit" } },
    };
    expect(lookFormProblems(FORMS_LOOK_ID, wide)[0]).toMatch(/run wider than their box/);
  });

  it("an empty `forms` is refused", () => {
    expect(SlideLookSchema.safeParse({ ...formsLook(), forms: {} }).success).toBe(false);
  });
});

describe("resync: icons (W2-B), shapes and a cover variant (W2-C) in a formed Style", () => {
  const card = (icon: string, kicker: string) =>
    `<div class="ss-card"><span class="ss-icon ss-icon-${icon}"></span><p class="ss-kicker">${kicker}</p><p><b>One clause.</b></p></div>`;
  const BODY =
    `<div class="ss-grid-2">${card("truck", "Road")}${card("ship", "Sea")}</div>` +
    `<ol class="ss-chevs"><li class="ss-chev">Summary</li><li class="ss-chev ss-on">Demand</li></ol>` +
    `<p><span class="ss-ball ss-ball-3"></span> Good</p>`;
  const KIT_ARCS: SlideKit = {
    ...FORMS_KIT,
    lookRecord: { ...formsLook(), forms: { ...formsLook().forms, cover: { variant: "arcs" } } },
  };
  /** The battery deck: a panel page (its hero lifted), a rail page and a band page, each with icons and shapes. */
  const deckOf = (): SimpleDeck => {
    const w = batteryWritten({ pages: 4 });
    const ids = w.slides.map((s) => s.id);
    const html = (i: number) =>
      i === 1 ? heroFirst(`${BODY}<p>{A1:n1}</p>`, "the panel's lead") : BODY;
    return rebuildDeck(
      typedDeck(
        {
          ...w,
          slides: w.slides.map((s, i) =>
            i >= 1 && i <= 3 ? { ...s, env: { ...s.env!, html: html(i) } } : s
          ),
        },
        { [ids[1]!]: "key_figures", [ids[2]!]: "summary", [ids[3]!]: "two_column" }
      ),
      KIT_ARCS
    ).deck;
  };
  const geometry = (pptx: Buffer, n: number) => {
    const xml = strFromU8(unzipSync(new Uint8Array(pptx))[`ppt/slides/slide${n}.xml`]!);
    return {
      prst: [...xml.matchAll(/<a:prstGeom prst="([A-Za-z]+)"/g)].map((m) => m[1]!),
      pictures: (xml.match(/<p:pic>/g) ?? []).length,
    };
  };

  it("on screen: each form's page draws its icons and shapes; the cover is the variant's, unframed", () => {
    const deck = deckOf();
    expect(deck.css).toContain("--ss-shape");
    expect(deck.css).toContain(".ss-rail");
    const [cover, panel, rail, band] = deck.slides;
    expect(cover!.html).toContain("ss-cover-v-arcs");
    expect(cover!.html).not.toMatch(/ss-form-|ss-rail|ss-band|ss-side|ss-nav/);
    for (const [s, form] of [
      [panel!, "panel"],
      [rail!, "rail"],
      [band!, "band"],
    ] as const) {
      expect(s.html, form).toContain(`ss-form-${form}`);
      expect((s.html.match(/class="ss-icon-svg"/g) ?? []).length, form).toBe(2);
      expect(s.html, form).toContain('<li class="ss-chev ss-on">Demand</li>');
      expect(s.html, form).toContain("ss-ball ss-ball-3");
    }
  });

  it("in the .pptx laid out from the HTML: every icon a picture, every shape a native shape, on each form", async () => {
    const deck = deckOf();
    const pptx = await deckPptx(deck, {
      kit: KIT_ARCS,
      layout: async () => null,
      render: async () => null,
      measure: async () => null,
    });
    for (const n of [2, 3, 4]) {
      const g = geometry(pptx, n);
      expect(g.pictures, `slide ${n}`).toBe(2);
      for (const p of ["homePlate", "chevron", "pie"]) expect(g.prst, `slide ${n}`).toContain(p);
    }
    // The arcs cover's own circles are drawn as on any cover in the variant.
    expect(geometry(pptx, 1).prst.filter((p) => p === "ellipse").length).toBeGreaterThanOrEqual(4);
  });

  it("in the .pptx placed from the renderer's layout: the reported icon and shapes on each form's page", async () => {
    const deck = deckOf();
    const items: DrawnPage["items"] = [
      {
        k: "icon",
        name: "truck",
        box: { x: 420, y: 300, w: 28, h: 28 },
        color: "rgb(17, 17, 17)",
        stroke: 1.75,
      },
      {
        k: "shape",
        form: "chevron",
        box: { x: 460, y: 300, w: 40, h: 40 },
        fill: "rgb(31, 154, 144)",
        line: null,
        n: 18,
        cls: "",
      },
      {
        k: "shape",
        form: "ball",
        box: { x: 520, y: 300, w: 40, h: 40 },
        fill: "rgb(31, 154, 144)",
        line: { w: 1.5, color: "rgb(31, 154, 144)" },
        n: 2,
        cls: "",
      },
    ];
    const layouts: DrawnPage[] = deck.slides.map((_, i) => ({
      ground: "rgb(255, 255, 255)",
      groundGradient: null,
      cover: i === 0,
      dark: false,
      items: i >= 1 && i <= 3 ? items : [],
    }));
    const pptx = await deckPptx(deck, {
      kit: KIT_ARCS,
      layout: async () => layouts,
      render: async () => null,
      measure: async () => null,
    });
    for (const n of [2, 3, 4]) {
      const g = geometry(pptx, n);
      expect(g.pictures, `slide ${n}`).toBe(1);
      expect(g.prst, `slide ${n}`).toContain("chevron");
      expect(g.prst, `slide ${n}`).toContain("pie");
    }
  });
});
