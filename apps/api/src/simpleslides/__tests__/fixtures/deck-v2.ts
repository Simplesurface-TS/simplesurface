/**
 * The first real deck's pages (15 Nov, battery storage; battery-2026-11-15.ts) as a deck v2 keeps them: each page's
 * reply with its written figures as the refs the facts give them, its row, the cover's sentence, and the kit. For the
 * deck v2 tests (no model call).
 */
import type { SimpleEnvelope } from "@simplesurface/shared";
import { readFacts } from "../../../slide-maker/facts.js";
import { kitBytes, writtenDeck, type SlideKit } from "../../deck.js";
import { PAGES, SOURCES, THESIS, TITLE } from "./battery-2026-11-15.js";

export const KIT: SlideKit = {
  v: 1,
  input: { title: TITLE, sources: SOURCES },
  look: "classic",
  reader: "the investment committee",
};

/** A fixture page's reply with its written figures ("{790}") as the refs the facts give them ("{S2:n3}"). */
export function envOf(p: { sources: readonly string[]; env: unknown }): SimpleEnvelope {
  const f = readFacts(KIT.input, KIT.look);
  const ref = (w: string) => {
    const hit = [...f.figures.values()].find(
      (x) => p.sources.includes(x.sourceId) && x.written === w
    );
    if (!hit) throw new Error(`no figure ${w}`);
    return hit.key;
  };
  let json = JSON.stringify(p.env);
  json = json.replace(/"\{([^{}"]+)\}"/g, (_, w: string) => `"${ref(w)}"`);
  json = json.replace(/\{([^{}"]+)\}/g, (m, w: string) => {
    if (/^[A-Za-z]\d+:n\d+$/.test(w)) return m;
    const [op, ...rest] = w.split(" ");
    // A worked-out figure ("{sum 60% 20.4%}"): its operands become refs.
    return /^(growth|cagr|pp|share|sum)$/.test(op!)
      ? `{${op} ${rest.map(ref).join(" ")}}`
      : `{${ref(w)}}`;
  });
  return JSON.parse(json) as SimpleEnvelope;
}

const pageKeys = Object.keys(PAGES) as (keyof typeof PAGES)[];

/**
 * The battery deck as the maker keeps it (not drawn): the cover's sentence, each page's reply and row with ids fixed
 * for the test ("s_00000010" …), then any extra pages. `pages` keeps only the first n fixture pages.
 */
export function batteryWritten(
  opts: { pages?: number; extra?: { id: string; env: SimpleEnvelope; sources: string[] }[] } = {}
) {
  const pages = [
    ...pageKeys.slice(0, opts.pages ?? pageKeys.length).map((k, i) => ({
      id: `s_${String(i + 10).padStart(8, "0")}`,
      env: envOf(PAGES[k]),
      sources: [...PAGES[k].sources],
    })),
    ...(opts.extra ?? []),
  ];
  return writtenDeck({
    title: TITLE,
    theme: "classic",
    kitSha: kitBytes(KIT).sha,
    cover: { id: "s_cover000", form: { sentence: THESIS, date: "15 November 2026" } },
    pages: pages.map((p) => ({
      id: p.id,
      env: p.env,
      row: { title: p.env.title, settled: p.env.title, sources: p.sources },
    })),
  });
}
