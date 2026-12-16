/**
 * Form problems are fixed in code, not dropped (proof run 13 Oct: 7 of 15 and 22 of 40 slides came back, most of the
 * rest left out for a 19-word headline, a two-line block title or a KPI block with one tile).
 *
 * Code mends what it can without changing what the slide says:
 *   - a headline, takeaway or other sentence over its words or lines: cut at a clause boundary;
 *   - a title or label over its words or lines: the aside, then the trailing words taken off;
 *   - a KPI block with one tile (or none): the tile and the takeaways become a points block, drawn full width;
 *   - too many tiles, takeaways, findings or points: the extras taken off.
 * Every candidate is checked again; it stands only when the failure it targets is gone and no new one appears. A
 * failure code can't mend (a typed figure, a ref the facts don't hold) goes to the model's fix round.
 */
import { WORDS, cleanWords } from "@simplesurface/shared/design";
import { checkSlide, type SlidePlace } from "./checks.js";
import type { Facts } from "./facts.js";
import { defineNumber } from "../moe-content/store.js";

/** Times code shortens an over-long text (shortest change first) before the slide goes back to the model. */
const mendPasses = defineNumber("setting:slides.mend_passes", 12);

type Obj = Record<string, unknown>;
type Field = { get: () => string; set: (v: string) => void; kind: "sentence" | "label" };

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);

function field(o: Obj | undefined, key: string, kind: Field["kind"]): Field[] {
  if (!o || typeof o[key] !== "string") return [];
  return [{ get: () => o[key] as string, set: (v) => (o[key] = v), kind }];
}

/** The text fields a check names ("Headline", "Takeaway 2", "Tile 1 label", "Block title", …). */
function fieldsFor(what: string, s: Obj): Field[] {
  const blocks = arr(s.blocks);
  const n = Number(/(\d+)/.exec(what)?.[1] ?? 0) - 1;
  const inBlocks = (list: string, i: number, key: string, kind: Field["kind"]) =>
    blocks.flatMap((b) => field(arr(b[list])[i], key, kind));
  if (what === "Headline") return field(s, "headline", "sentence");
  if (what === "So-what") return field(s, "sowhat", "sentence");
  if (what === "Block title") return blocks.flatMap((b) => field(b, "title", "label"));
  let m: RegExpExecArray | null;
  if ((m = /^Takeaway (\d+)( lead)?$/.exec(what)))
    return field(arr(s.takeaways)[n], m[2] ? "lead" : "text", m[2] ? "label" : "sentence");
  if ((m = /^Finding (\d+)( lead)?$/.exec(what)))
    return field(arr(s.findings)[n], m[2] ? "lead" : "text", m[2] ? "label" : "sentence");
  if (/^Tile \d+ label$/.test(what)) return inBlocks("tiles", n, "label", "label");
  if (/^Point \d+ heading$/.test(what)) return inBlocks("items", n, "heading", "label");
  if (/^Point \d+$/.test(what)) return inBlocks("items", n, "text", "sentence");
  if (/^Event \d+$/.test(what)) return inBlocks("events", n, "text", "sentence");
  if (/^Stage \d+ name$/.test(what)) return inBlocks("stages", n, "name", "label");
  if (/^Stage \d+$/.test(what)) return inBlocks("stages", n, "text", "sentence");
  if (/^Fact \d+$/.test(what)) return inBlocks("facts", n, "text", "sentence");
  if (/^Figure \d+ label$/.test(what)) return inBlocks("figures", n, "label", "label");
  if (/^Quadrant \d+ title$/.test(what)) return inBlocks("quadrants", n, "title", "label");
  if ((m = /^(Left|Right) (side title|item (\d+))$/.exec(what))) {
    const side = blocks.map((b) =>
      isObj(b[m![1]!.toLowerCase()]) ? (b[m![1]!.toLowerCase()] as Obj) : undefined
    );
    return side.flatMap((sd) =>
      m![3]
        ? field(arr(sd?.items)[Number(m![3]) - 1], "text", "sentence")
        : field(sd, "title", "label")
    );
  }
  return [];
}

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean);
/** Clause boundaries a sentence can end at without losing its claim. */
const CLAUSE =
  /\s*(?:[,;:]\s+|\s[–—-]\s|\s(?:while|whereas|as|but|and|with|after|before|although|despite)\s)/gi;

/** Shorter versions of a text, longest first. A sentence ends at a clause boundary; a label also loses words. */
export function shorter(text: string, kind: Field["kind"]): string[] {
  const out: string[] = [];
  const t = text.trim().replace(/[.]$/, "");
  const noAside = t.replace(/\s*\([^)]*\)/g, "").trim();
  if (noAside !== t) out.push(noAside);
  for (const m of [...noAside.matchAll(CLAUSE)].reverse()) {
    const head = noAside.slice(0, m.index).trim();
    if (words(head).length >= (kind === "sentence" ? 5 : 1)) out.push(head);
  }
  if (kind === "label") {
    const w = words(noAside);
    for (let k = w.length - 1; k >= 1; k--) {
      const cut = w.slice(0, k).join(" ");
      // Never leave half a ref.
      if ((cut.match(/\{/g) ?? []).length === (cut.match(/\}/g) ?? []).length) out.push(cut);
    }
  }
  return [...new Set(out)].filter((x) => x && x !== text);
}

const OVER =
  /^(.+?) (?:has \d+ words \(at most \d+\)|runs to \d+ lines \(at most \d+\)|does not fit its space.*)$/;

/** A KPI block with fewer than two tiles: its tile and the takeaways as points, drawn full width. */
function kpiToPoints(s: Obj): boolean {
  const blocks = arr(s.blocks);
  const k = blocks.findIndex((b) => b.type === "kpi_tiles" && arr(b.tiles).length < 2);
  if (k < 0) return false;
  const b = blocks[k]!;
  const items = [
    ...arr(b.tiles).flatMap((t) => {
      const v = t.value as { ref?: string; calc?: string; of?: string[] } | undefined;
      const token = v?.ref
        ? `{${v.ref}}`
        : v?.calc
          ? `{${v.calc} ${(v.of ?? []).join(" ")}}`
          : null;
      return token && typeof t.label === "string"
        ? [{ icon: "target", heading: t.label, text: token }]
        : [];
    }),
    ...arr(s.takeaways).map((t) => ({
      icon: "lightbulb",
      heading: String(t.lead ?? ""),
      text: String(t.text ?? ""),
    })),
  ].slice(0, 6);
  if (items.length < 2) return false;
  blocks[k] = { type: "points", ...(typeof b.title === "string" ? { title: b.title } : {}), items };
  s.blocks = blocks;
  if (s.skeleton === "panel") {
    s.skeleton = "full";
    delete s.takeaways;
  }
  return true;
}

/** Lists over their most: the extras taken off. */
function trimLists(s: Obj, failures: readonly string[]): boolean {
  let did = false;
  const cut = (o: Obj, key: string, max: number) => {
    const a = o[key];
    if (Array.isArray(a) && a.length > max) {
      o[key] = a.slice(0, max);
      did = true;
    }
  };
  for (const f of failures) {
    if (/KPI tiles take 2 to 6 tiles/.test(f)) arr(s.blocks).forEach((b) => cut(b, "tiles", 6));
    if (/summary takes 3 or 4 tiles/.test(f)) arr(s.blocks).forEach((b) => cut(b, "tiles", 4));
    if (/takes 2 to 4 takeaways/.test(f)) cut(s, "takeaways", 4);
    if (/summary takes 4 or 5 findings/.test(f)) cut(s, "findings", 5);
    if (/Points take 2 to 6 items/.test(f)) arr(s.blocks).forEach((b) => cut(b, "items", 6));
    // The panel over its words: the so-what is the slide's point (the line a busy reader keeps), so the last takeaway
    // goes first, whole, while two remain; the so-what goes only when two takeaways still run over (tester trace
    // 10 Nov, job 1cd99503 slide 6: deleted at 71 words against 70).
    if (/Takeaways and so-what have \d+ words/.test(f)) {
      const count = (t: unknown) => (typeof t === "string" ? words(t).length : 0);
      const total = () =>
        arr(s.takeaways).reduce((n, t) => n + count(t.lead) + count(t.text), 0) + count(s.sowhat);
      while (total() > WORDS.takeawaysTotal && arr(s.takeaways).length > 2)
        cut(s, "takeaways", arr(s.takeaways).length - 1);
      if (total() > WORDS.takeawaysTotal && typeof s.sowhat === "string") {
        delete s.sowhat;
        did = true;
      }
    }
  }
  return did;
}

export type Mended = { slide: unknown; did: string[] };

/**
 * The slide with its form problems fixed in code, when that is all that is wrong with it (or with what is left after
 * code's part); null when nothing could be mended. The caller keeps the mended slide when it passes, or hands what
 * still fails to the model with fewer failures than before.
 */
export function mendSlide(raw: unknown, facts: Facts, place: SlidePlace): Mended | null {
  if (!isObj(raw)) return null;
  let s = clone(raw);
  const did: string[] = [];
  let failures = checkSlide(s, facts, place).failures;
  const start = failures.length;
  if (!start) return null;
  // Bookkeeping: a figure from a fact item the slide did not list in "from" (it is in the facts all the same).
  {
    const missing = failures
      .map((f) => /is in ([A-Z]\d+\.[pt]\d+), which is not in this slide's "from"/.exec(f)?.[1])
      .filter((x): x is string => !!x);
    if (missing.length) {
      const t = clone(s);
      t.from = [...new Set([...(Array.isArray(t.from) ? (t.from as string[]) : []), ...missing])];
      const again = checkSlide(t, facts, place).failures;
      if (again.length < failures.length) {
        s = t;
        failures = again;
        did.push(`${missing.join(", ")} added to "from"`);
      }
    }
  }
  // A title naming a period its figures are not for: the period comes off the title.
  {
    const wrong = failures
      .map((f) => /^"(.+)" is titled (\S+), but it shows/.exec(f))
      .filter((m): m is RegExpExecArray => !!m);
    if (wrong.length) {
      const t = clone(s);
      for (const m of wrong)
        for (const b of arr(t.blocks))
          if (b.title === m[1])
            b.title = String(b.title)
              .replace(m[2]!, "")
              .replace(/\s*[,(–-]\s*\)?\s*$/, "")
              .replace(/\(\s*\)/, "")
              .replace(/\s{2,}/g, " ")
              .trim();
      const again = checkSlide(t, facts, place).failures;
      if (again.length < failures.length) {
        s = t;
        failures = again;
        did.push("a period its figures are not for taken off a title");
      }
    }
  }
  // Ranked bars with fewer than two items: drawn as tiles.
  if (failures.some((f) => /Ranked bars take 2 to 12 items, not [01]\b/.test(f))) {
    const t = clone(s);
    for (const b of arr(t.blocks))
      if (b.type === "bar_ranked" && arr(b.items).length < 2) {
        b.type = "kpi_tiles";
        b.tiles = arr(b.items).map((i) => ({ value: i.value, label: i.label }));
        delete b.items;
        delete b.focus;
      }
    const again = checkSlide(t, facts, place).failures;
    if (again.length <= failures.length) {
      s = t;
      failures = again;
      did.push("a short ranking drawn as tiles");
    }
  }
  // A panel left with fewer than two takeaways (code took one off with its unsupported figure): drawn full width, as a
  // one-tile KPI block is. The block is the slide's point; the takeaways were only its commentary.
  if (failures.some((f) => /^A panel slide takes 2 to 4 takeaways, not [01]$/.test(f))) {
    const t = clone(s);
    if (t.skeleton === "panel" && arr(t.blocks).length === 1) {
      t.skeleton = "full";
      delete t.takeaways;
      const again = checkSlide(t, facts, place).failures;
      if (again.length < failures.length) {
        s = t;
        failures = again;
        did.push("a panel left with one takeaway drawn full width");
      }
    }
  }
  // A point with no heading (the schema's "items.N.heading: Required"): that item goes when two or more remain.
  if (failures.some((f) => /\bitems\.\d+\.heading: Required/.test(f))) {
    const t = clone(s);
    let cut = false;
    for (const b of arr(t.blocks)) {
      if (b.type !== "points") continue;
      const items = arr(b.items);
      const kept = items.filter((i) => typeof i.heading === "string" && i.heading.trim());
      if (kept.length !== items.length && kept.length >= 2) {
        b.items = kept;
        cut = true;
      }
    }
    if (cut) {
      const again = checkSlide(t, facts, place).failures;
      if (again.length < failures.length) {
        s = t;
        failures = again;
        did.push("a point with no heading taken off");
      }
    }
  }
  // Structure first: a one-tile KPI block, lists too long.
  if (
    failures.some((f) =>
      /KPI tiles take 2 to 6 tiles, not [01]\b|blocks\.\d+\.tiles: Required/.test(f)
    )
  ) {
    const t = clone(s);
    if (kpiToPoints(t)) {
      const again = checkSlide(t, facts, place).failures;
      if (again.length < failures.length) {
        s = t;
        failures = again;
        did.push("a one-tile KPI block drawn as points");
      }
    }
  }
  {
    const t = clone(s);
    if (trimLists(t, failures)) {
      const again = checkSlide(t, facts, place).failures;
      if (again.length < failures.length) {
        s = t;
        failures = again;
        did.push("extras taken off");
      }
    }
  }
  // Then each text over its words or lines, shortest change first.
  const passes = mendPasses();
  for (let pass = 0; pass < passes; pass++) {
    const f = failures.find((x) => OVER.test(x));
    if (!f) break;
    const what = OVER.exec(f)![1]!;
    let fixed = false;
    for (const fld of fieldsFor(what, s)) {
      const before = fld.get();
      for (const cand of shorter(before, fld.kind)) {
        fld.set(cand);
        const again = checkSlide(s, facts, place).failures;
        if (!again.includes(f) && again.length < failures.length) {
          failures = again;
          did.push(`${what} shortened`);
          fixed = true;
          break;
        }
        fld.set(before);
      }
      if (fixed) break;
    }
    if (!fixed) break;
  }
  return did.length && failures.length < start ? { slide: s, did } : null;
}

const REF = /[A-Z]\d+:n\d+/g;
const LISTS = ["tiles", "items", "parts", "rows", "events", "stages", "figures", "facts", "points"];

/** Takes out of `o` (in place) every list element that names a ref in `bad`; true when anything went. */
function dropRefs(o: unknown, bad: ReadonlySet<string>): boolean {
  let did = false;
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isObj(v)) return;
    for (const [k, x] of Object.entries(v)) {
      if (Array.isArray(x) && (LISTS.includes(k) || k === "series")) {
        const kept = x.filter(
          (el) => !(JSON.stringify(el).match(REF) ?? []).some((r) => bad.has(r)) || k === "series"
        );
        if (kept.length !== x.length) {
          v[k] = kept;
          did = true;
        }
      }
      walk(v[k]);
    }
  };
  walk(o);
  return did;
}

/**
 * The last step before a slide would be left out (re-proof 14 Oct: 12 of 15 and 29 of 40 slides dropped): code takes
 * out what its facts don't support (a figure whose fact was rejected, a takeaway that types a figure or works one out
 * that doesn't compute, the bars of another measure, a point with no value) and keeps the slide when what is left
 * still passes. The headline is the slide's point: a slide whose headline names an unsupported figure is not saved.
 */
/** Chart blocks that draw each value as one mark (a bar, a point, a slice). */
const CHARTS = new Set(["column", "bar_ranked", "stacked", "line", "donut"]);

/** A chart block one of whose values is a range ("80–85%"). */
function holdsRange(b: Obj, facts: Facts): boolean {
  if (!CHARTS.has(String(b.type))) return false;
  return (JSON.stringify(b).match(REF) ?? []).some((r) => facts.book.get(r)?.range);
}

/**
 * A chart's own points as a table: a row per category or item, a column per series. The values stay their refs, so
 * every figure prints as its source writes it ("80–85%"); nothing is added or left out.
 */
function chartAsTable(b: Obj): Obj | null {
  const title = typeof b.title === "string" ? b.title : "";
  if (typeof b.from_table === "string") return { type: "table", title, from_table: b.from_table };
  const point = (p: Obj) => ({ label: String(p.label ?? ""), value: p.value });
  if (b.type === "bar_ranked" || b.type === "donut") {
    const list = arr(b.type === "donut" ? b.parts : b.items).map(point);
    return list.length
      ? {
          type: "table",
          title,
          columns: ["Value"],
          rows: list.map((p) => ({ label: p.label, cells: [p.value] })),
        }
      : null;
  }
  if (b.type === "stacked") {
    const labels = Array.isArray(b.labels) ? b.labels.map(String) : [];
    const series = arr(b.series);
    if (!labels.length || !series.length) return null;
    return {
      type: "table",
      title,
      columns: series.map((x) => String(x.name ?? "")),
      rows: labels.map((label, i) => ({
        label,
        cells: series.map(
          (x) => (Array.isArray(x.values) ? x.values[i] : undefined) ?? { text: "" }
        ),
      })),
    };
  }
  // column and line: series of {label, value} points.
  const series = arr(b.series).map((x) => ({
    name: String(x.name ?? title),
    points: arr(x.points).map(point),
  }));
  const labels = [...new Set(series.flatMap((x) => x.points.map((p) => p.label)))];
  if (!labels.length) return null;
  return {
    type: "table",
    title,
    columns: series.map((x) => x.name),
    rows: labels.map((label) => ({
      label,
      cells: series.map((x) => x.points.find((p) => p.label === label)?.value ?? { text: "" }),
    })),
  };
}

export function dropUnsupported(raw: unknown, facts: Facts, place: SlidePlace): Mended | null {
  if (!isObj(raw)) return null;
  const s = clone(raw);
  const did: string[] = [];
  const failures = checkSlide(s, facts, place).failures;
  if (!failures.length) return null;
  // A fact whose only fault is its period ("the sources give 1,100 next to no 2025"): the figure is the source's, so it
  // stays and its fact loses the period. A period printed beside it is still caught by the label checks.
  const periodOnly = new Set<string>();
  for (const f of failures) {
    const ref =
      /^The fact for (\S+) \([^)]*\) is rejected: the sources give it next to no [^;]+$/.exec(
        f
      )?.[1];
    if (ref) periodOnly.add(ref);
  }
  const withoutPeriod = (o: Obj, refs: ReadonlySet<string>) => {
    for (const d of Array.isArray(o.facts) ? o.facts : [])
      if (isObj(d) && typeof d.ref === "string" && refs.has(d.ref.replace(/^\{|\}$/g, "").trim()))
        delete d.period;
  };
  if (periodOnly.size) {
    // A period the slide prints beside the figure is the label check's to fail: that figure is taken off as before.
    const trial = clone(s);
    withoutPeriod(trial, periodOnly);
    const after = checkSlide(trial, facts, place).failures;
    for (const r of [...periodOnly]) {
      const written = facts.figures.get(r)?.written;
      if (written && after.some((f) => f.includes(`shows ${written} for `))) periodOnly.delete(r);
    }
    if (periodOnly.size) {
      withoutPeriod(s, periodOnly);
      did.push("a period the sources do not state taken off its fact");
    }
  }
  const bad = new Set<string>();
  for (const f of failures)
    if (/^The fact for |is not a figure in the facts|has no fact/.test(f))
      for (const r of f.match(REF) ?? []) if (!periodOnly.has(r)) bad.add(r);
  if (bad.size) {
    if ((String(s.headline ?? "").match(REF) ?? []).some((r) => bad.has(r))) return null;
    if (dropRefs(s.blocks, bad)) did.push("figures without a supported fact taken off");
    for (const key of ["takeaways", "findings", "notes"]) {
      const list = s[key];
      if (Array.isArray(list)) {
        const kept = list.filter(
          (t) => !(JSON.stringify(t).match(REF) ?? []).some((r) => bad.has(r))
        );
        if (kept.length !== list.length) {
          s[key] = kept;
          did.push(`${key} naming them taken off`);
        }
      }
    }
    if (typeof s.sowhat === "string" && (s.sowhat.match(REF) ?? []).some((r) => bad.has(r)))
      delete s.sowhat;
  }
  // A takeaway or finding that types a figure or works out one that doesn't compute.
  for (const f of failures) {
    const m = /^(Takeaway|Finding) (\d+)\b/.exec(f);
    if (!m) continue;
    const key = m[1] === "Takeaway" ? "takeaways" : "findings";
    const list = s[key];
    if (Array.isArray(list) && list[Number(m[2]) - 1] !== undefined) {
      list[Number(m[2]) - 1] = null;
      did.push(`${m[1]} ${m[2]} taken off`);
    }
  }
  for (const key of ["takeaways", "findings"])
    if (Array.isArray(s[key])) s[key] = (s[key] as unknown[]).filter((x) => x !== null);
  // A block that types a figure in one of its items, or a point with no value: that item goes.
  for (const f of failures) {
    const typed = /^Block \d+ \(\w+\) types a figure: (.*)$/.exec(f)?.[1];
    if (typed) {
      const figs = typed.split(", ").map((x) => x.replace(/^"|"$/g, ""));
      const strip = (v: unknown): unknown =>
        Array.isArray(v)
          ? v
              .filter((el) => !(isObj(el) && figs.some((g) => JSON.stringify(el).includes(g))))
              .map(strip)
          : isObj(v)
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)]))
            : v;
      s.blocks = strip(s.blocks);
      did.push("block items that typed a figure taken off");
    }
  }
  if (failures.some((f) => /is a range, and a chart draws one value/.test(f))) {
    // A chart holding a range ("80–85%", job 4a00d1b5 slide 4) would draw its low end as the figure: the same points
    // become a table, which prints every value as written. No point is dropped; tiles already show a range as written.
    const blocks = arr(s.blocks);
    const tables = blocks.map((b) => (holdsRange(b, facts) ? chartAsTable(b) : null));
    if (tables.some(Boolean)) {
      s.blocks = blocks.map((b, i) => tables[i] ?? b);
      did.push("a chart holding a range drawn as a table");
    }
  }
  if (failures.some((f) => /has no value for every point|mixes measures/.test(f))) {
    // Keep the points of the measure most of them share.
    for (const b of arr(s.blocks)) {
      const lists = [b.items, ...arr(b.series).map((x) => x.points), b.parts].filter(
        Array.isArray
      ) as unknown[][];
      for (const list of lists) {
        const kinds = list.map((el) => {
          const r = (JSON.stringify(el).match(REF) ?? [])[0];
          const n = r ? facts.book.get(r) : undefined;
          return n
            ? n.measure.percent
              ? "%"
              : `${n.measure.currency ?? ""}${n.measure.scale ?? ""}`
            : null;
        });
        const counts = new Map<string, number>();
        for (const k of kinds) if (k !== null) counts.set(k, (counts.get(k) ?? 0) + 1);
        const major = [...counts].sort((a, z) => z[1] - a[1])[0]?.[0];
        const kept = list.filter((_, i) => kinds[i] !== null && kinds[i] === major);
        if (kept.length !== list.length) {
          list.splice(0, list.length, ...kept);
          did.push("points of another measure, or with no value, taken off");
        }
      }
    }
  }
  if (!did.length) return null;
  const again = checkSlide(s, facts, place);
  if (again.ok) return { slide: s, did };
  const mended = mendSlide(s, facts, place);
  return mended && checkSlide(mended.slide, facts, place).ok
    ? { slide: mended.slide, did: [...did, ...mended.did] }
    : null;
}

/** The slide's own words: every string a reader sees (not its refs, facts or "from"). */
const TEXT_SKIP = new Set([
  "from",
  "facts",
  "value",
  "x",
  "y",
  "size",
  "delta",
  "ref",
  "of",
  "type",
  "icon",
  "skeleton",
]);

/**
 * Internal ids never reach a slide (re-proof s8: "per R3.p3."): an item id is taken out with the word that cites it;
 * a figure ref typed as bare text becomes the figure itself ({R3:n1}). Nor do the material's links and citation marks
 * ("[[10]](https://www.", live 5 Nov) or a word doubled after a figure (the design library's cleanWords, which the
 * drawing runs again): cleaned here first, so the checks and the salvage never read a citation's number as a typed
 * figure and take its sentence away.
 */
export function stripInternalRefs(raw: unknown): { slide: unknown; did: boolean } {
  let did = false;
  const clean = (t: string) => {
    const words = cleanWords(t);
    if (words !== t) did = true;
    const out = words
      .replace(/\s*\(?\b(?:per|see|in|from|sources?:?)?\s*\b[A-Z]\d+\.[pt]\d+\b\)?/gi, () => {
        did = true;
        return "";
      })
      // A bare ref becomes the figure, but never inside a token already in braces: {growth R1:n14 R1:n1} is one
      // calculation, and wrapping its refs would leave an id on the slide.
      .split(/(\{[^{}]*\})/)
      .map((part) =>
        part.startsWith("{") && part.endsWith("}")
          ? part
          : part.replace(/(?<![{\w])([A-Z]\d+:n\d+)(?![}\w])/g, (_m, r: string) => {
              did = true;
              return `{${r}}`;
            })
      )
      .join("")
      .replace(/\s+([.,;:])/g, "$1")
      .replace(/[,;:]+(?=[.!?]|$)/g, "");
    return out;
  };
  const walk = (v: unknown, key = ""): unknown => {
    if (typeof v === "string") return TEXT_SKIP.has(key) ? v : clean(v);
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (isObj(v))
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, TEXT_SKIP.has(k) ? x : walk(x, k)])
      );
    return v;
  };
  const slide = walk(raw);
  return { slide, did };
}
