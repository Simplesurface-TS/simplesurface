/**
 * A fake model for the slide maker: it reads the prompts the maker sends and answers the way a well-behaved planner
 * and filler would, from the refs the prompts show. No network, no cost. Faults can be switched on per slide.
 */
import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import type { FactsInput } from "../facts.js";
import { makeSlides, type MakeOptions } from "../make.js";
import type { MakerDeps } from "../types.js";

export type FakeOptions = {
  /** Slides (0-based fill index) whose first fill types a figure in a takeaway. */
  typeFigureOn?: number[];
  /** Global slide indexes (0-based, in plan order) planned as a bar chart from the first table in the facts. */
  chartTableOn?: number[];
  /** Keep typing it in every repair too (the slide is then left out). */
  persistent?: boolean;
  /** Slides whose first fill places a figure from outside the slide's own facts. */
  foreignRefOn?: number[];
  /** Declare no facts (a filler that forgets them). */
  noFacts?: boolean;
  /** The source sentence of a ref the prompt does not show (an override that reaches beyond its facts). */
  quoteOf?: (ref: string) => string | undefined;
  /** Simulated latency per call (ms). */
  latencyMs?: number;
  /** Runs of outline rows (0-based) whose planning call fails: the first `times` calls for the run throw. */
  failSection?: { index: number[]; times: number };
  /** Runs whose planning call answers with no usable slide. */
  emptySection?: { index: number[]; times: number };
  /** Every planned slide comes back with no block names (a plan the old code discarded). */
  blocklessPlan?: boolean;
  /** Fields added to slide `at`'s plan entry (0-based), given the planning call's text (lab: tpl / why). */
  planExtra?: (at: number, text: string) => Record<string, unknown>;
  /** The one targeted headline rewrite (repair.ts): "fix" answers with a headline typing no figure, "keep" keeps the
   *  typed figure, "fail" gives no usable reply. Default "fix". */
  rewrite?: "fix" | "keep" | "fail";
  /** What "fix" answers with, from the rejected line (default: the line without ", now USD 9.9 billion"). */
  rewriteWith?: (line: string) => string;
  /** Replaces a fill (or repair) for one slide; undefined keeps the fake's own. */
  override?: (c: {
    index: number;
    planned: { skeleton: string; blocks: string[]; headline: string; from: string[] };
    refs: string[];
    repair: boolean;
    edit: boolean;
  }) => unknown;
};

/** One entry per call; a planning call also names its run of rows (0-based). */
export type FakeLog = { purpose: string; ms: number; run?: number }[];

/** The first row of an outline that opens with the executive summary (the fake planner plans it as the summary). */
export const SUMMARY_TITLE = "The core order now pays for itself";

/** The headline the fake's own plan gives slide `g` (0-based), and so the title of its outline row. */
const rowTitle = (g: number, summary: boolean) =>
  summary && g === 0
    ? SUMMARY_TITLE
    : g % 2 === 1
      ? `Point ${enc(String(g))} shows where the money moved`
      : `Point ${enc(String(g))} explains what drove the change`;

/**
 * An outline for `pages` pages (the cover and `pages - 1` rows), every row drawing on every source of the facts. With 6
 * or more rows the first is the executive summary, as the storyline used to plan it. The titles are the fake planner's
 * own headlines, so a test reads the same headlines it always did.
 */
export function outlineFor(
  input: FactsInput,
  pages: number,
  o: { summary?: boolean } = {}
): { title: string; sources: string[] }[] {
  const rows = Math.max(1, pages - 1);
  const summary = o.summary ?? rows >= 6;
  const sources = input.sources.map((s) => s.id);
  return Array.from({ length: rows }, (_, g) => ({ title: rowTitle(g, summary), sources }));
}

const enc = (s: string) =>
  s.replace(/\d/g, (d) => "abcdefghij"[Number(d)]!).replace(/[^a-z ]/gi, " ");

function userText(o: CallOpts): string {
  const users = o.messages.filter((m) => m.role === "user");
  const first = users[0]?.content;
  return typeof first === "string" ? first : "";
}
function lastUser(o: CallOpts): string {
  const users = o.messages.filter((m) => m.role === "user");
  const last = users.at(-1)?.content;
  return typeof last === "string" ? last : "";
}

/** Fact items in a prompt that carry at least `min` refs, in order, with their refs. */
function itemsIn(text: string, min = 1): { id: string; refs: string[] }[] {
  const out: { id: string; refs: string[] }[] = [];
  const re =
    /^([A-Z]\d+\.[pt]\d+): ([\s\S]*?)(?=^[A-Z]\d+\.[pt]\d+: |^#|^Return|\n\n|$(?![\s\S]))/gm;
  for (const m of text.matchAll(re)) {
    const refs = [...new Set([...m[2]!.matchAll(/\[([A-Z]\d+:n\d+)\]/g)].map((x) => x[1]!))];
    if (refs.length >= min) out.push({ id: m[1]!, refs });
  }
  return out;
}

function planFor(
  g: number,
  summary: boolean,
  items: { id: string }[],
  figured = true,
  chartTable = false
) {
  if (chartTable) {
    const table = items.find((i) => /\.t\d+$/.test(i.id));
    if (table)
      return {
        skeleton: "panel",
        blocks: ["bar_ranked"],
        headline: `Point ${enc(String(g))} charts the table`,
        from: [table.id],
      };
  }
  const it = (k: number) => items[k % items.length]!.id;
  if (!figured)
    return {
      skeleton: "full",
      blocks: ["points"],
      headline: `Point ${enc(String(g))} explains what drove the change`,
      from: [it(g)],
    };
  if (summary && g === 0)
    return {
      skeleton: "summary",
      blocks: ["kpi_tiles"],
      headline: "The core order now pays for itself",
      from: [it(1), it(3), it(5)],
    };
  return g % 2 === 1
    ? {
        skeleton: "panel",
        blocks: ["kpi_tiles"],
        headline: `Point ${enc(String(g))} shows where the money moved`,
        from: [it(g)],
      }
    : {
        skeleton: "full",
        blocks: ["points"],
        headline: `Point ${enc(String(g))} explains what drove the change`,
        from: [it(g)],
      };
}

function fill(text: string, index: number, opts: FakeOptions, repair: boolean, edit: boolean) {
  const planned = JSON.parse(
    /as planned\. Keep its skeleton, blocks and from:\n(\{.*\})/.exec(text)![1]!
  );
  const facts = text.slice(text.indexOf("FACTS for this slide"));
  const items = itemsIn(facts);
  const firstRefs = items.flatMap((i) => i.refs);
  const tile = (ref: string) => ({ value: { ref }, label: `Measure ${enc(ref).toLowerCase()}` });
  const headline = edit ? "The analyst asked for this headline instead" : planned.headline;
  const own = opts.override?.({ index, planned, refs: firstRefs, repair, edit });
  if (own !== undefined) return own;
  const typed = opts.typeFigureOn?.includes(index) && (!repair || opts.persistent);
  const foreign = opts.foreignRefOn?.includes(index) && !repair;
  if (planned.skeleton === "summary")
    return {
      skeleton: "summary",
      headline,
      findings: [1, 2, 3, 4].map((k) => ({
        lead: `Finding ${enc(String(k))}`,
        text: "Denser stores cut the cost of each delivery run.",
      })),
      blocks: [{ type: "kpi_tiles", tiles: items.slice(0, 3).map((i) => tile(i.refs[0]!)) }],
      from: planned.from,
    };
  if (planned.blocks[0] === "bar_ranked") {
    const refs = firstRefs.slice(0, 3);
    return {
      skeleton: "panel",
      headline,
      takeaways: [
        { lead: "Largest", text: "The leading type is well ahead of the rest." },
        { lead: "Smallest", text: "The smallest type is still a real share." },
      ],
      blocks: [
        {
          type: "bar_ranked",
          title: "Share by type",
          items: refs.map((ref, i) => ({ label: `Type ${i + 1}`, value: { ref } })),
        },
      ],
      from: planned.from,
    };
  }
  if (planned.blocks[0] === "kpi_tiles") {
    const refs = firstRefs.slice(0, 3);
    if (foreign) refs[0] = "S1:n999";
    return {
      skeleton: "panel",
      headline,
      takeaways: [
        { lead: "Denser stores", text: "Shorter rider trips cut the cost of each order." },
        {
          lead: "Bigger baskets",
          text: typed
            ? "Orders grew to USD 9.9 billion last year."
            : "Shoppers now plan top-up trips.",
        },
      ],
      blocks: [{ type: "kpi_tiles", title: "Order economics", tiles: refs.map(tile) }],
      from: planned.from,
    };
  }
  return {
    skeleton: "full",
    headline,
    blocks: [
      {
        type: "points",
        title: "What moved",
        items: [
          {
            icon: "target",
            heading: "Density",
            text: "More stores per area shortened every trip.",
          },
          { icon: "truck", heading: "Delivery", text: "Riders finished more runs each hour." },
          {
            icon: "store",
            heading: "Baskets",
            text: "Shoppers added items to unlock free delivery.",
          },
        ],
      },
    ],
    from: planned.from,
  };
}

export function fakeModel(opts: FakeOptions = {}) {
  const log: FakeLog = [];
  const sectionCalls = new Map<number, number>();
  const chatJSON = async (o: CallOpts) => {
    const t0 = Date.now();
    if (opts.latencyMs) await new Promise((r) => setTimeout(r, opts.latencyMs));
    const text = userText(o);
    const last = lastUser(o);
    let data: unknown;
    let purpose: string;
    let run: number | undefined;
    if (text.includes("THE SLIDE'S HEADLINE:") || text.includes("THE SLIDE'S SO-WHAT:")) {
      purpose = "rewrite";
      const which = text.includes("THE SLIDE'S HEADLINE:") ? "headline" : "sowhat";
      const line = /THE SLIDE'S (?:HEADLINE|SO-WHAT): (.*)/.exec(text)![1]!;
      const mode = opts.rewrite ?? "fix";
      data =
        mode === "fail"
          ? {}
          : {
              [which]:
                mode === "keep"
                  ? line
                  : opts.rewriteWith
                    ? opts.rewriteWith(line)
                    : line.replace(/,? now USD 9\.9 billion/, ""),
            };
    } else if (text.includes("YOUR SLIDE,")) {
      const index = Number(/YOUR SLIDE, (\d+) of/.exec(text)![1]) - 1;
      const repair = last.startsWith("Code checked this slide");
      purpose = repair ? "repair" : "fill";
      data = withFacts(
        fill(text, index, opts, repair, text.includes("THE ANALYST ASKED FOR THIS CHANGE")),
        text,
        opts
      );
    } else if (text.includes("THE OUTLINE the analyst agreed")) {
      purpose = "plan";
      const [, a, z] = /YOUR ROWS: slides (\d+) to (\d+)/.exec(text)!;
      const first = Number(a) - 1;
      const n = Number(z) - first;
      // The run's index: runs are equal in size, so the first row's place over the run's size.
      const index = Math.round(first / n);
      const seen = (sectionCalls.get(index) ?? 0) + 1;
      sectionCalls.set(index, seen);
      run = index;
      if (opts.failSection?.index.includes(index) && seen <= opts.failSection.times) {
        // A failed call is on the log too (it costs nothing): a test counts the tries.
        log.push({ purpose, ms: 0, run });
        throw new Error("the host did not answer");
      }
      const rich = itemsIn(text, 3);
      const items = rich.length ? rich : itemsIn(text, 0);
      const titles = [...text.matchAll(/^(\d+)\. (.*) \(draws on: .*\)$/gm)].map((m) => m[2]!);
      const summary = titles[0] === SUMMARY_TITLE && rich.length > 0;
      data = {
        plan:
          opts.emptySection?.index.includes(index) && seen <= opts.emptySection.times
            ? []
            : Array.from({ length: n }, (_, k) => {
                const at = first + k;
                const p = planFor(
                  at,
                  summary,
                  items,
                  rich.length > 0,
                  !!opts.chartTableOn?.includes(at)
                );
                const q = opts.planExtra ? { ...p, ...opts.planExtra(at, text) } : p;
                return opts.blocklessPlan ? { ...q, blocks: [] } : q;
              }),
      };
    } else {
      throw new Error("the fake model has no answer for this call");
    }
    log.push({ purpose, ms: Date.now() - t0, ...(run === undefined ? {} : { run }) });
    const content = JSON.stringify(data);
    const call = {
      message: { role: "assistant", content },
      finish: "stop",
      host: "together",
      model: "deepseek-v4-pro",
      ms: Date.now() - t0,
      inTok: 1000,
      cachedTok: 0,
      outTok: 500,
      thinkTok: 0,
      usd: 0.001,
    } as CallResult;
    return { data: data as Record<string, unknown>, calls: [call] };
  };
  return { model: { chatJSON: chatJSON as never }, log };
}

/** The sample report (decks' lab fixture) as three cited sources and a chat answer. */
export function sampleFacts(): FactsInput {
  const doc = readFileSync(new URL("./fixtures/sample-doc.md", import.meta.url), "utf8");
  const parts = doc.split(/\n(?=## )/);
  const sources = [parts.slice(0, 2), parts.slice(2, 4), parts.slice(4)].map((p, i) => ({
    id: `S${i + 1}`,
    title: `Quick commerce source ${i + 1}`,
    url: `https://example.com/qc-${i + 1}`,
    text: p.join("\n"),
  }));
  return {
    title: "India quick commerce",
    question: "Is India's quick commerce turning profitable?",
    answer:
      "Yes: contribution margin per order turns positive in FY26E (+₹6.0) after -₹54.8 in FY24 [1]. Industry GMV reaches ₹67,500 Cr [2]. A made-up figure: 777.7 million users.",
    sources,
  };
}

/** Slides in a .pptx, each slide's XML by number. */
export function slidesXml(pptx: Buffer): Map<number, string> {
  const out = new Map<number, string>();
  for (const [name, bytes] of Object.entries(unzipSync(new Uint8Array(pptx)))) {
    const m = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
    if (m) out.set(Number(m[1]), Buffer.from(bytes).toString("utf8"));
  }
  return out;
}

/**
 * The facts a well-behaved filler declares: for every figure the slide shows, its label (the one the slide shows
 * beside it), and the source's exact sentence or table row that holds it, as the prompt's facts show it.
 */
function withFacts(data: unknown, prompt: string, opts: FakeOptions): unknown {
  if (opts.noFacts || !data || typeof data !== "object" || Array.isArray(data)) return data;
  const slide = data as Record<string, unknown>;
  if (!Array.isArray(slide.blocks) || "decline" in slide) return data;
  // "facts": null — a filler that declares none (code then makes them).
  if (slide.facts === null) {
    const { facts: _none, ...rest } = slide;
    return rest;
  }
  const given = (Array.isArray(slide.facts) ? slide.facts : []) as { ref: string }[];
  const { from: _from, facts: _facts, ...shown } = slide;
  const refs = [...new Set(JSON.stringify(shown).match(/[A-Z]\d+:n\d+/g) ?? [])];
  const labels = new Map<string, string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const value = o.value as { ref?: string } | undefined;
    if (typeof o.label === "string" && value?.ref && !labels.has(value.ref))
      labels.set(value.ref, o.label);
    Object.values(o).forEach(walk);
  };
  walk(slide.blocks);
  const facts = refs.flatMap((ref) => {
    // The facts themselves start after the key (which shows an example mark): at the first "# S1: …" line.
    const body = prompt.indexOf("\n# ", Math.max(0, prompt.indexOf("FACTS for this slide")));
    const at = prompt.indexOf(`[${ref}]`, Math.max(0, body));
    if (at < 0) {
      const quote = opts.quoteOf?.(ref);
      return quote ? [{ ref, label: labels.get(ref) ?? "Figure", quote }] : [];
    }
    // The sentence (or table row) around the mark, as the source wrote it.
    const lineStart = prompt.lastIndexOf("\n", at) + 1;
    const lineEnd = prompt.indexOf("\n", at);
    let span = prompt.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
    if (!span.trimStart().startsWith("|")) {
      // Without the item's id ("S1.p2: "), the sentence the mark is in.
      const prefix = /^[A-Z]\d+\.[pt]\d+: /.exec(span)?.[0].length ?? 0;
      const rel = at - lineStart;
      const dot = span.lastIndexOf(". ", rel);
      const from = Math.max(prefix, dot < 0 ? 0 : dot + 2);
      const end = span.indexOf(". ", rel);
      span = span.slice(from, end < 0 ? undefined : end);
    }
    const quote = span.replace(/\s?\[[A-Z]\d+:n\d+\]/g, "").trim();
    const label = labels.get(ref) ?? "Figure";
    // The period its label shows, when the quote gives it; else the quote's one year, when it gives just one.
    const YEAR = /\b(?:FY|CY)\d{2,4}\b|\b(?:19|20)\d{2}\b/g;
    const years = [...new Set(quote.match(YEAR) ?? [])];
    const labelled = label.match(YEAR)?.[0];
    const period = labelled ?? (years.length === 1 ? years[0] : undefined);
    return [{ ref, label, ...(period && quote.includes(period) ? { period } : {}), quote }];
  });
  return {
    ...slide,
    facts: [...given, ...facts.filter((f) => !given.some((g) => g.ref === f.ref))],
  };
}

/**
 * makeSlides with a count, as the tests from before the outline asked for one: `pages` becomes outlineFor's outline (the
 * cover plus `pages - 1` rows). A test about the outline itself calls makeSlides with its own rows.
 */
export function makeDeck(
  input: FactsInput,
  o: Omit<MakeOptions, "outline"> & { pages: number; summary?: boolean },
  deps: MakerDeps
) {
  const { pages, summary, ...rest } = o;
  return makeSlides(
    input,
    { ...rest, outline: outlineFor(input, pages, summary === undefined ? {} : { summary }) },
    deps
  );
}
