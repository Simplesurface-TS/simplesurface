/**
 * The dividing line (G1, 18 Nov): what code cannot prove is a hint for the reviewer. A qualifier left on a label or a
 * kicker, a block that starts mid-sentence, a chart label that names nothing, a chart of counts whose title does not say
 * what they count, a plain count alone at display size, talk about the deck, a long title, an empty band and a hollow
 * card are hints: never a paid rewrite on their own, never a vote on which version is kept, never a reason to turn an
 * edit back. Their trigger lists and thresholds moved to the Bench word for word (hints.ts); this file proves the
 * defaults match the patterns code held before. No model, no spend.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { assemblePage, isInfo, qualifierTail, type Envelope } from "../assemble.js";
import {
  JOINING,
  META,
  NOT_COUNTED,
  QUALIFIER_ONLY,
  QUALIFIER_TAIL,
  VAGUE_LABEL,
  lookHints,
  maxBand,
  minCardInk,
  titleCounts,
  titleWords,
} from "../hints.js";
import { keepWhy, signatureOf } from "../look.js";
import { coverHeroOf } from "../make.js";
import { pageProblem } from "../edit.js";
import { ENERGY_17NOV, GROCERY, WORDS } from "./fixtures/spread-decks.js";
import { REPLAY_DECKS, envOf } from "./fixtures/replay.js";

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

const page = (f: Facts, env: Partial<Envelope>, sources: string[]) =>
  assemblePage(
    { title: "A title", label: "Label", html: "", ...env },
    { facts: f, palette: paletteOf("classic"), rowTitle: "A title", sources }
  );
const refOf = (f: Facts, written: string, source?: string): string =>
  [...f.figures.values()].find((x) => x.written === written && (!source || x.sourceId === source))!
    .key;
const hintsOf = (
  failures: readonly { text: string; soft?: string; refs?: string[] }[],
  re: RegExp
) => failures.filter((x) => re.test(x.text));

/** A store with these values set, for one test. */
function bench(values: [string, unknown][]): void {
  const snap: Snapshot = {
    version: 11,
    values: new Map(values),
    hashes: new Map(values.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
}

describe("what code cannot prove is a hint, never a writer's finding", () => {
  const LABEL = "EHPA estimate of total EU installed heat-pump stock, nearly";

  it("a label or a declared label left on a qualifier is a hint; the cover skips it and adds nothing to a label", () => {
    const f = readFacts(ENERGY_17NOV.input);
    const a = refOf(f, "150 GW");
    const b = refOf(f, "1,000", "P1");
    const p = page(
      f,
      {
        html: `<div class="ss-hero"><div class="ss-hero-value">{${a}}</div><p class="ss-hero-label">${LABEL}</p></div>`,
        facts: [{ ref: a, label: LABEL, quote: "150 GW" }],
      },
      ["P1"]
    );
    const hits = hintsOf(p.failures, /"nearly", a qualifier/);
    expect(hits.length).toBe(2);
    expect(hits.every((x) => x.soft === "hint" && !x.refs?.length)).toBe(true);
    expect(qualifierTail(LABEL)).toBe("nearly");
    // The cover is code's drawing: it takes the next figure; the label it shows is the page's, with nothing appended.
    f.declared.set(a, { ref: a, label: LABEL, quote: "150 GW", period: "2030" });
    f.declared.set(b, {
      ref: b,
      label: "Grid-scale storage, net-zero path",
      quote: "",
      period: "2030",
    });
    expect(coverHeroOf([a, b], f)?.label).toBe("Grid-scale storage, net-zero path");
    f.declared.delete(b);
    expect(coverHeroOf([a], f)).toBeNull();
  });

  it("a block that starts mid-sentence is a hint; a kicker or a label that reads on from its value is not one", () => {
    const f = readFacts(ENERGY_17NOV.input);
    const a = refOf(f, "150 GW");
    const p = page(
      f,
      {
        html:
          `<div class="ss-row"><div class="ss-hero-value">{${a}}</div><p class="ss-lede"><b>of NMC cathodes contain minerals passing through China.</b></p></div>` +
          `<div class="ss-tile"><div class="ss-tile-value">{${a}}</div><p class="ss-tile-label">of global capacity</p></div>` +
          '<div class="ss-card"><p class="ss-kicker">vs 2023</p><p>Text.</p></div>',
      },
      ["P1"]
    );
    const mid = hintsOf(p.failures, /starts mid-sentence/);
    expect(mid.length).toBe(1);
    expect(mid[0]!.text).toContain("of NMC cathodes");
    expect(mid[0]!.soft).toBe("hint");
  });

  it("talk about the deck, a long title, an empty band and a chart label that names nothing are hints", () => {
    const f = readFacts(GROCERY.input);
    const share = ["28.0%", "15.2%", "12.6%", "10.2%", "34.0%"].map((w) => refOf(f, w));
    const p = page(
      f,
      {
        title:
          "Tesco holds more than a quarter of the grocery market while the discounters keep gaining share this year",
        html: '<div data-chart="c1" style="height:200px"></div><p>This slide in inflation reflects cheaper commodities.</p>',
        charts: [
          {
            id: "c1",
            type: "donut",
            title: "Grocery market share",
            parts: ["Tesco", "Sainsbury's", "Asda", "Aldi", "Other"].map((label, i) => ({
              label,
              value: { ref: share[i] },
            })),
          },
        ],
      },
      ["S1"]
    );
    for (const re of [/talks about the deck/, /The title has \d+ words/, /names no period/])
      expect(
        hintsOf(p.failures, re).map((x) => x.soft),
        String(re)
      ).toEqual(["hint"]);
    // Nothing on this page is the writer's to act on: it would not go to the paid fix round.
    expect(p.failures.filter((x) => !isInfo(x))).toEqual([]);
  });

  it("the thresholds are the Bench's: a title past setting:slides.title_words, a band past empty_band_pct", () => {
    expect([titleWords(), maxBand(), minCardInk()]).toEqual([15, 0.2, 0.5]);
    const f = readFacts(WORDS.input);
    const title = "Two options address the specialist staff gap in planning departments this year";
    const longTitle = (failures: readonly { text: string }[]) =>
      failures.some((x) => /The title has/.test(x.text));
    expect(longTitle(page(f, { title, html: "<p>Pool specialists.</p>" }, ["P1"]).failures)).toBe(
      false
    );
    bench([
      ["setting:slides.title_words", 8],
      ["setting:slides.empty_band_pct", 80],
    ]);
    const p = page(f, { title, html: "<p>Pool specialists.</p>" }, ["P1"]);
    expect(longTitle(p.failures)).toBe(true);
    expect(p.failures.filter((x) => /band about/.test(x.text)).map((x) => x.text)).toEqual([
      expect.stringMatching(/reads unfinished past 80%/),
    ]);
  });
});

describe("a hint never votes", () => {
  const hint = { text: 'chart c1: the label "Other" names no period', soft: "hint" as const };
  const fit = { height: 300, box: 400, fill: 0.75, band: 0, scale: 1 };

  it("a page with only hints is not failing in the look's rounds", () => {
    expect(signatureOf([{ page: 4, built: { failures: [hint] } as never, issues: [] }])).toBe("");
  });

  it("hints never decide which version is kept: a tie keeps the current one", () => {
    const current = { built: { failures: [hint, hint], refs: ["S1:n1"] }, issues: [] };
    const candidate = { built: { failures: [], refs: ["S1:n1"] }, issues: [] };
    expect(keepWhy(current, candidate, new Set())).toEqual({ keep: "current", why: "tie" });
    expect(keepWhy(candidate, current, new Set())).toEqual({ keep: "current", why: "tie" });
  });

  it("a hint, or a fault in code's own drawing, never turns an Editor's edit back", () => {
    const was = { failures: [], fit } as never;
    expect(pageProblem(was, { failures: [hint], fit } as never)).toBeNull();
    expect(
      pageProblem(was, { failures: [{ text: "GW GW", soft: "code" }], fit } as never)
    ).toBeNull();
    expect(
      pageProblem(was, { failures: [{ text: "a source line", soft: "words" }], fit } as never)
    ).toBe("code's findings");
  });

  it("the reviewer reads the hints through prompt:slides.LOOK_HINTS", () => {
    expect(lookHints().hints).toContain("{{list}}");
  });
});

/* ── The defaults are today's patterns, word for word ───────────── */

/** The patterns assemble.ts held on 17 Nov (origin/staging 28d5cb326), as written there. */
const OLD = {
  qualifier: String.raw`(?:nearly|almost|about|around|approximately|roughly|circa|c\.|some|over|under|just over|just under|well over|more than|less than|fewer than|up to|at least|at most|as much as|as many as|~)`,
  joining:
    /^(?:of|and|or|but|to|in|on|at|for|with|from|than|that|which|who|whose|by|as|while|versus|vs\.?)\s/,
  vague:
    /^(?:comparison|baseline|comparison baseline|base|previous|prior|reference|value|figure|other|then|now)$/i,
  notCounted:
    /^(?:sales|revenues|prices|costs|shares|levels|exports|imports|emissions|savings|earnings|profits|margins|rates|values|figures|numbers|totals|trends|volumes|amounts|flows|returns|yields|gains|losses|outcomes|results|estimates|forecasts|projections|years|months|days|terms|others|data)$/i,
  titleCounts: (title: string) =>
    /,|\(|\bunits?\b|\bnumber of\b|\bcount\b/i.test(title) ||
    (title.match(/\p{L}{4,}s\b/gu) ?? []).some((w) => !OLD.notCounted.test(w)),
  meta: /\b(?:(?:next|previous|prior|preceding|following|earlier|later|last|other|this)\s+slide(?:'s|s)?|cross-slide|slides?\s+\d+\b|the (?:source|sources|data) (?:does|do) not\b|should not be read as\b|do not (?:infer|assume|read)\b)/i,
};

/** Every text a fixture deck's pages hold (titles, labels, body text, chart labels and titles), and some edge phrases. */
function corpus(): string[] {
  const out = new Set<string>([
    "vs. 2023",
    "vs 2023",
    "versus last year",
    "Of the total",
    "of the total",
    "c. 40",
    "~",
    "Nearly",
    "nearly.",
    "H1 2025 · up to",
    "…stock, just over",
    "Other",
    "Comparison baseline",
    "Heat pump sales",
    "Heat pump sales, units sold",
    "EV registrations by state",
    "the prior slide's baseline",
    "slides 3 and 4",
  ]);
  for (const d of REPLAY_DECKS) {
    const f = readFacts(d.input, "classic");
    for (const p of d.pages) {
      const env = envOf(f, p);
      out.add(env.title);
      if (env.label) out.add(env.label);
      for (const t of env.html.replace(/<[^>]+>/g, "\n").split("\n"))
        if (t.trim()) out.add(t.trim());
      for (const m of JSON.stringify(env.charts ?? []).matchAll(/"(?:label|title)":"([^"]*)"/g))
        out.add(m[1]!);
    }
  }
  return [...out];
}

describe("the moved trigger lists keep today's values", () => {
  const texts = corpus();

  it("the qualifier, label and count lists compile to the very patterns code held", () => {
    expect(QUALIFIER_ONLY().source).toBe(
      new RegExp(String.raw`^${OLD.qualifier}[.:…]?$`, "i").source
    );
    expect(QUALIFIER_TAIL().source).toBe(
      new RegExp(String.raw`(?:^|[\s·,:–—-])(${OLD.qualifier})[.:…]?$`, "i").source
    );
    expect(QUALIFIER_TAIL().flags).toBe("i");
    expect(VAGUE_LABEL().source).toBe(OLD.vague.source);
    expect(NOT_COUNTED().source).toBe(OLD.notCounted.source);
    expect(META().source).toBe(OLD.meta.source);
    expect(META().flags).toBe(OLD.meta.flags);
  });

  it("and decide exactly as before on every text of the fixture decks", () => {
    expect(texts.length).toBeGreaterThan(100);
    for (const t of texts) {
      expect(JOINING().test(t), t).toBe(OLD.joining.test(t));
      expect(titleCounts(t), t).toBe(OLD.titleCounts(t));
      expect(META().test(t), t).toBe(OLD.meta.test(t));
    }
  });
});
