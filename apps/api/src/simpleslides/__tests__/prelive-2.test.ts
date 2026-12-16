/**
 * prelive-2: the 8 Dec regression walk's defects new on staging, held. No database, no browser, no model.
 *
 * B(2) The writer's "Fill the box … a hero or a chart beside the cards" (prompt:slides.WRITE) and the empty-band line a
 *      fix round hears (prompt:slides.WRITE_CHECKS too_empty) beat the pair rule: fix round 2 added a two-bar chart.
 *      Both now say a chart only of three or more comparable values of one measure; else a hero or tiles.
 * C    Slide 3's raw "{growth P2:n2 P2:n3}": a worked token code refuses (a growth is worked out only between a year and
 *      the year before) fails its sentence's check. The page before the one deletion keeps the sentence as written, its
 *      token raw, and step D's look is drawn from that page, so every look saw the token; the page settled takes the
 *      sentence out (that part is live behaviour, pinned here as the diagnosis, not changed). The pair rule and code's
 *      own gap line asked for {growth} between any two periods: now {growth} for a year apart, {cagr} further apart.
 */
import { describe, expect, it } from "vitest";
import "../../moe-content/all-sites.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, dropSetOf, type Envelope } from "../assemble.js";
import { checkLines, writePrompt } from "../words.js";

const FACTS: Facts = readFacts({
  title: "UK heat pump retrofits",
  sources: [
    {
      id: "P2",
      title: "Retrofit survey",
      text: "Retrofits numbered 42,000 in 2021 and 61,000 in 2024. Retrofits numbered 55,000 in 2023.",
    },
  ],
  citations: [],
} as never);
const ref = (written: string) =>
  [...FACTS.figures.values()].find((f) => f.written === written && f.sourceId === "P2")!.key;
const palette = paletteOf("classic");
const assemble = (env: Envelope, drop?: ReadonlySet<string>) =>
  assemblePage(
    env,
    { facts: FACTS, palette, rowTitle: env.title, sources: ["P2"] },
    drop ? { drop } : {}
  );
const page = (body: string, charts: unknown[] = []): Envelope =>
  ({
    label: "Retrofits",
    title: "Retrofits grew from 2021 to 2024",
    html: body,
    charts,
    facts: [],
  }) as unknown as Envelope;

describe("prelive-2 B(2): the writer is told a chart only of three or more values, else a hero or tiles", () => {
  it("prompt:slides.WRITE's fill-the-box line agrees with the pair rule", () => {
    const w = writePrompt();
    expect(w).not.toContain("a hero or a chart beside the cards");
    expect(w).toContain(
      "a hero or tiles beside the cards (a chart only when the facts hold three or more comparable values of one measure)"
    );
    expect(w).toContain("Two figures are a pair, not a chart");
  });

  it("the empty-band line a fix round hears (prompt:slides.WRITE_CHECKS too_empty) says the same", () => {
    const t = checkLines().too_empty;
    expect(t).not.toMatch(/hero or chart beside the cards/);
    expect(t).not.toMatch(/\(a chart, /);
    expect(t).toContain(
      "a chart only when the facts hold three or more comparable values of one measure"
    );
    expect(t).toContain("a hero or tiles beside the cards");
  });
});

describe("prelive-2 C: a worked token code refuses", () => {
  const [y21, y23, y24] = [ref("42,000"), ref("55,000"), ref("61,000")];

  it("a growth is worked out between a year and the year before, a CAGR further apart; the pair rule says so", () => {
    const hard = (body: string) => assemble(page(body)).failures.filter((f) => !f.soft);
    expect(hard(`<p>Retrofits grew {growth ${y23} ${y24}} in 2024.</p>`)).toEqual([]);
    expect(hard(`<p>Retrofits grew {cagr ${y21} ${y24}} a year to 2024.</p>`)).toEqual([]);
    const refused = assemble(page(`<p>Retrofits grew {growth ${y21} ${y24}} to 2024.</p>`));
    expect(refused.failures.some((f) => !f.soft && /not one year apart/.test(f.text))).toBe(true);
    const w = writePrompt();
    expect(w).toContain("{growth A1:n3 A1:n9} between a year and the year before");
    expect(w).toContain("{cagr A1:n3 A1:n9} for the growth a year between two years further apart");
  });

  it("the walk's slide 3: printed raw on the page step D's look is drawn from, taken out of the page settled", () => {
    const env = page(
      `<p>Retrofits rose to {${y24}} in 2024.</p><p>That is {growth ${y21} ${y24}} more than in 2021.</p>`
    );
    const raw = assemble(env);
    expect(raw.body).toContain(`{growth ${y21} ${y24}}`);
    const settled = assemble(env, dropSetOf(raw.failures));
    expect(settled.body).not.toMatch(/\{growth/);
    expect(settled.body).toContain("61,000");
  });

  it("code's own gap line asks for the token it works out: {cagr} for two years three apart, {growth} for one", () => {
    const columns = (a: string, b: string, la: string, lb: string) =>
      page(`<div data-chart="c1" style="height:340px"></div><p>Retrofits grew.</p>`, [
        {
          id: "c1",
          w: 700,
          h: 340,
          type: "column",
          title: "Heat pump retrofits",
          series: [
            {
              points: [
                { label: la, value: { ref: a } },
                { label: lb, value: { ref: b } },
              ],
            },
          ],
        },
      ]);
    const gapOf = (env: Envelope) =>
      assemble(env).failures.filter((f) => /names the gap/.test(f.text));
    const apart = gapOf(columns(y21, y24, "2021", "2024"));
    expect(apart).toHaveLength(1);
    expect(apart[0]!.text).toContain(`{cagr ${y21} ${y24}}`);
    const next = gapOf(columns(y23, y24, "2023", "2024"));
    expect(next[0]!.text).toContain(`{growth ${y23} ${y24}}`);
    // The token asked for is one code works out: written beside the chart, the gap check is met and nothing fails.
    const named = assemble(
      page(
        `<div data-chart="c1" style="height:340px"></div><p>Retrofits grew {cagr ${y21} ${y24}} a year.</p>`,
        columns(y21, y24, "2021", "2024").charts as unknown[]
      )
    );
    expect(named.failures.filter((f) => !f.soft)).toEqual([]);
    expect(named.failures.some((f) => /names the gap/.test(f.text))).toBe(false);
  });
});
