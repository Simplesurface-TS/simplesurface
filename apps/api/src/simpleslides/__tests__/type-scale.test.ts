/**
 * One type family set and one size scale per deck, as a code check (19 Nov: live decks mixed faces and sizes). The kit
 * declares its faces and its size steps in its stylesheet (`--ss-font-*`, `--ss-size-*`); code reads them back and
 * compares every run of text a written body sets. A face that is not the kit's, or a size off its scale, is a finding
 * the fix round hears of when one runs ("type"), never on its own a reason for one, never a rewrite by code and never a
 * hint. Code picks no face and no size: the scale is the published kit's six tokens (`--ss-size-xs … -xxl`) and the px
 * sizes the kit stylesheet's own class rules set. No spend: the fix-round test's model is a fake.
 */
import { describe, expect, it } from "vitest";
import { parseDocument } from "htmlparser2";
import { SLIDES_KIT_KEY } from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { EMPTY_SNAPSHOT, withContentScope } from "../../moe-content/store.js";
import { assemblePage, isInfo, sendsRound, typeFindings } from "../assemble.js";
import { Tally } from "../../slide-maker/make.js";
import { writePage, type DeckContext } from "../make.js";
import { slideExamples } from "../examples.js";
import { houseCss, typeOf } from "../frame.js";
import { kitTypeProblem } from "../bench/checks.js";

const palette = paletteOf("classic");
const scope = (kit: unknown) => ({
  snap: EMPTY_SNAPSHOT,
  drafts: new Map([[SLIDES_KIT_KEY, kit]]),
  draftOf: "test",
});
const found = (html: string) => typeFindings(parseDocument(html), palette).map((f) => f.text);
/** The stylesheet's rules without its embedded faces and its :root block. */
const rulesOf = (css: string) =>
  css.replace(/@font-face\{[^}]*\}/g, "").replace(/:root\{[^}]*\}/g, "");

describe("the kit declares its type", () => {
  it("its two faces and the published kit's six size tokens are custom properties on :root, and no other names", () => {
    const css = houseCss(palette);
    const t = typeOf(css);
    expect(t.families).toEqual(["Geist", "IBM Plex Mono"]);
    const root = /:root\{[^}]*\}/.exec(css.replace(/@font-face\{[^}]*\}/g, ""))![0];
    const tokens = [...root.matchAll(/--ss-size-([a-z0-9-]+):(\d+)px/g)].map((m) => [
      m[1],
      Number(m[2]),
    ]);
    expect(tokens).toEqual([
      ["xs", 12],
      ["s", 14],
      ["m", 16],
      ["l", 20],
      ["xl", 36],
      ["xxl", 56],
    ]);
  });

  it("the allowed sizes are the declared tokens plus the px sizes the stylesheet's own class rules set (no name table)", () => {
    const css = houseCss(palette);
    const t = typeOf(css);
    const rules = rulesOf(css);
    const sizes = [...rules.matchAll(/font-size:(\d*\.?\d+)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(20);
    expect(t.sizes).toEqual([...new Set([12, 14, 16, 20, 36, 56, ...sizes])].sort((a, z) => a - z));
    // The kit's xl and xxl are on the scale (19 Nov review: an inline 36px was a finding).
    expect(found('<p style="font-size:36px">Display.</p>')).toEqual([]);
    expect(found('<p style="font-size:56px">Display.</p>')).toEqual([]);
    const faces = [...rules.matchAll(/font-family:\s*"([^"]+)"/g)].map((m) => m[1]!);
    expect(faces.filter((f) => !t.families.includes(f))).toEqual([]);
  });

  it("follows the Bench's kit: its faces, its three sizes, and steps its CSS declares", () => {
    withContentScope(
      scope({
        font: "Inter",
        mono: "JetBrains Mono",
        title: { size: 34 },
        css: ":root{--ss-size-quote:28px}.ss-quote{font-size:28px}",
      }),
      () => {
        const t = typeOf(houseCss(palette));
        expect(t.families).toEqual(["Inter", "JetBrains Mono"]);
        expect(t.sizes).toContain(28);
        // The title's step is the kit's 34 (which the list class shares), no longer 38.
        expect(t.sizes).not.toContain(38);
        expect(found('<p class="ss-quote">A quote at the Bench\'s own step.</p>')).toEqual([]);
      }
    );
  });
});

describe("the Bench's kit CSS is held to the kit's type at save", () => {
  it("a class at an undeclared size or in another face is refused; a declared step or the kit's own face passes", () => {
    expect(kitTypeProblem({ css: ".ss-quote{font-size:28px}" })).toContain("28px");
    expect(
      kitTypeProblem({ css: ":root{--ss-size-quote:28px}.ss-quote{font-size:28px}" })
    ).toBeNull();
    expect(kitTypeProblem({ css: ".ss-quote{font-size:22px;font-size:1.2em}" })).toBeNull();
    expect(kitTypeProblem({ css: ".ss-serif{font-family:Georgia,serif}" })).toContain("Georgia");
    expect(
      kitTypeProblem({ font: "Inter", css: '.ss-x{font-family:"Inter",Arial,sans-serif}' })
    ).toBeNull();
    expect(kitTypeProblem({ css: ".ss-funnel{display:flex}" })).toBeNull();
  });
});

describe("a written body is checked against the kit's type", () => {
  it("kit classes pass, a hero's unit included (its .34em is the kit's ratio of the hero step)", () => {
    expect(
      found(
        '<div class="ss-hero"><div class="ss-hero-value">42<span class="ss-unit">GW</span></div>' +
          '<p class="ss-hero-label">Installed</p></div><p class="ss-note">A note</p>' +
          '<p class="ss-kicker">Kicker</p><ul class="ss-points ss-points-lg"><li>One</li></ul>' +
          '<table class="ss-table"><thead><tr><th>A</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>'
      )
    ).toEqual([]);
  });

  it("an inline size on the scale passes; one off it is a finding that names the words, the size and the scale", () => {
    expect(found('<p style="font-size:14px">On the scale.</p>')).toEqual([]);
    const [f, ...rest] = found('<p style="font-size:17px">Off the scale <b>here</b>.</p>');
    expect(rest).toEqual([]);
    expect(f).toContain('"Off the scale"');
    expect(f).toContain("17px");
    expect(f).toContain(typeOf(houseCss(palette)).sizes.join(", "));
  });

  it("an inline relative size is the slide's own: it stands as what it works out to", () => {
    expect(found('<p style="font-size:1.25em">Twenty px.</p>')).toEqual([]);
    expect(found('<p style="font-size:1.1em">Seventeen point six.</p>')[0]).toContain("17.6px");
  });

  it("an invented class sets nothing, so it finds nothing; each off-scale size is said once", () => {
    expect(found('<p class="my-big-text">Plain body text.</p>')).toEqual([]);
    expect(
      found(
        '<p style="font-size:19px">a</p><p style="font-size:19px">b</p><p style="font-size:21px">c</p>'
      )
    ).toHaveLength(2);
  });

  it("a face outside the kit's two is a finding: a Bench class that names another face", () => {
    withContentScope(scope({ css: ".ss-serif{font-family:Georgia,serif}" }), () => {
      const [f] = found(
        '<p class="ss-serif">Set in a serif.</p><p class="ss-mono">Mono is the kit\'s.</p>'
      );
      expect(f).toContain("Georgia");
      expect(f).toContain("Geist, IBM Plex Mono");
      expect(found('<p class="ss-serif">x</p>')).toHaveLength(1);
    });
  });

  it("on a page it is a type finding: the fix round's message hears of it, it is not a hint, and code rewrites nothing", () => {
    const facts = readFacts({ title: "T", sources: [] });
    const html = '<p style="font-size:18px">Set at a size the kit does not have.</p>';
    const a = assemblePage(
      { title: "A title", label: "Label", html },
      { facts, palette, rowTitle: "A title", sources: [] }
    );
    const type = a.failures.filter((f) => /18px/.test(f.text));
    expect(type).toHaveLength(1);
    expect(type[0]!.soft).toBe("type");
    expect(isInfo(type[0]!)).toBe(false);
    // It never on its own sends a page to the paid fix round.
    expect(sendsRound(type[0]!)).toBe(false);
    // The body is drawn as written: the size stays until the writer changes it.
    expect(a.body).toContain("font-size:18px");
  });
});

describe("a type finding alone never causes a paid fix round", () => {
  /** One page written through writePage with a fake writer that replies `html`; the calls it was asked for. */
  async function written(html: string) {
    const facts = readFacts({ title: "T", sources: [] });
    const calls: unknown[] = [];
    const tally = new Tally({
      model: {
        chatJSON: async (x: { messages: unknown[] }) => {
          calls.push(x.messages);
          const data = { label: "Label", title: "A title", html, charts: [], facts: [] };
          return {
            data,
            calls: [
              {
                message: { role: "assistant", content: JSON.stringify(data) },
                finish: "stop",
                host: "openrouter",
                model: "claude-sonnet-5.5",
                ms: 1,
                inTok: 1,
                cachedTok: 0,
                outTok: 1,
                thinkTok: 0,
                usd: 0,
              },
            ],
          };
        },
      },
      signal: new AbortController().signal,
      onSpend: () => undefined,
    } as never);
    const ctx: DeckContext = {
      tally,
      facts,
      reader: null,
      rows: [{ title: "A title", settled: "A title", sources: [] }],
      plan: { v: 1, rows: [{ job: "j", claim: "A title", refs: [], example: "", exhibit: "" }] },
      palette,
      signal: new AbortController().signal,
      write: {},
      fix: {},
    };
    const made = await writePage(ctx, 0, [null]);
    return { made, calls };
  }

  it("a page whose only finding is a type finding is ok with one call; the finding stays on the page", async () => {
    const { made, calls } = await written(
      '<p style="font-size:18px">Set at a size the kit does not have.</p>'
    );
    // Its one finding the writer would act on is the type finding (a hint, for the reviewer, may stand beside it).
    expect(made.slide.failures.filter((f) => !isInfo(f)).map((f) => f.soft)).toEqual(["type"]);
    expect(made.outcome.how).toBe("ok");
    expect(calls.length).toBe(1);
  });

  it("when a round runs anyway, its message carries the type finding beside the finding that caused it", async () => {
    // A body far too tall for its box: a fit finding, which does send the page to the round.
    const tall = Array.from(
      { length: 30 },
      () => "<p>A line of words that runs on to fill the page.</p>"
    ).join("");
    const { made, calls } = await written(
      `<p style="font-size:18px">Set at a size the kit does not have.</p>${tall}`
    );
    expect(calls.length).toBe(2);
    // The fix message (the second call's last turn) names both: the cause and the type finding.
    const fix = JSON.stringify((calls[1] as { content: string }[]).at(-1)!.content);
    expect(fix).toContain("tall");
    expect(fix).toContain("18px");
    expect(made.outcome.how).toBe("fixed");
  });
});

describe("the bundled examples keep to the kit's type", () => {
  it("no example's markup sets a face, and none sets a size off the scale (before the fix: 2 of 21 did)", () => {
    const off: string[] = [];
    for (const ex of slideExamples()) {
      expect(ex.html, ex.name).not.toMatch(/font-family/i);
      // The markup as written (not sanitised), so an inline override cannot hide.
      if (found(ex.html).length) off.push(ex.name);
    }
    expect(off).toEqual([]);
  });
});
