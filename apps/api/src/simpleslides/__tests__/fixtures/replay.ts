/**
 * The free replay (G1, 18 Nov): every fixture deck's pages, as a model returned them, run through today's code with no
 * model call, and what code found on each slide logged. The same log before and after a change shows which findings
 * fire, which go, and whether any figure lost its source. The stored 16–17 Nov staging replies could not be read (the
 * decks folder holds screenshots only, and the staging database needs a sign-in this machine does not have), so the
 * corpus is the decks rebuilt from those screenshots and job records (battery-2026-11-15.ts, decks-2026-11-16.ts, the
 * 17 Nov material in spread-decks.ts) and the new spread of decks (spread-decks.ts).
 */
import { readFacts, type Facts } from "../../../slide-maker/facts.js";
import { paletteOf } from "../../../slide-maker/theme.js";
import {
  assemblePage,
  sendsRound,
  sourceKeysOf,
  type Assembled,
  type Envelope,
} from "../../assemble.js";
import { PAGES, SOURCES, TITLE } from "./battery-2026-11-15.js";
import {
  A_CITATIONS,
  A_PAGES,
  A_SOURCES,
  A_TITLE,
  B_CITATIONS,
  B_PAGES,
  B_SOURCES,
  B_TITLE,
} from "./decks-2026-11-16.js";
import { SPREAD_DECKS, type FixtureDeck } from "./spread-decks.js";
import { envOf } from "../../bench/sample-decks.js";

const asDeck = (
  name: string,
  input: FixtureDeck["input"],
  pages: Record<string, { sources: readonly string[]; env: unknown }>
): FixtureDeck => ({
  name,
  input,
  pages: Object.entries(pages).map(([key, p]) => ({
    key,
    sources: [...p.sources],
    env: p.env as Record<string, unknown>,
  })),
});

/** Every deck the replay runs, in order. */
export const REPLAY_DECKS: readonly FixtureDeck[] = [
  asDeck("battery-15nov", { title: TITLE, sources: SOURCES }, PAGES),
  asDeck(
    "battery-16nov-A",
    { title: A_TITLE, sources: A_SOURCES, citations: A_CITATIONS },
    A_PAGES
  ),
  asDeck(
    "heatpump-16nov-B",
    { title: B_TITLE, sources: B_SOURCES, citations: B_CITATIONS },
    B_PAGES
  ),
  ...SPREAD_DECKS,
];

/** A fixture page's reply with its `{written}` placeholders as the refs the facts give them (moved for the Looks studio). */
export { envOf };

/** One slide as the replay logs it. */
export type SlideLog = {
  deck: string;
  page: string;
  /** Every finding, its words and its kind (null: a hard figure failure). */
  failures: { text: string; soft: string | null }[];
  /** The figures it shows, and the sources each names (by key: a URL, else the title). */
  refs: string[];
  refSources: Record<string, string[]>;
  /** The foot as code writes it, and every source it stands for. */
  source: string;
  sourceKeys: string[];
  /** The scale the body is drawn at. */
  scale: number;
  /** Its first reply would go to the paid fix round (any finding a writer must act on). */
  fixRound: boolean;
  /** Step D would send it back on code's word alone (a hard failure or a "check"). */
  lookSends: boolean;
};

export function slideLog(deck: string, page: string, a: Assembled, f: Facts): SlideLog {
  return {
    deck,
    page,
    failures: a.failures.map((x) => ({ text: x.text, soft: x.soft ?? null })),
    refs: [...a.refs],
    refSources: Object.fromEntries(a.refs.map((r) => [r, sourceKeysOf([r], f)])),
    source: a.source,
    sourceKeys: [...a.sourceKeys],
    scale: a.fit.scale,
    // Information only (a hint, code's own fault) or a type finding alone: never a reason for a fix round (sendsRound).
    fixRound: a.failures.some(sendsRound),
    lookSends: a.failures.some((x) => !x.soft || x.soft === "check"),
  };
}

/**
 * One deck replayed as the rebuild draws it: every page read once so its declared facts hold for the deck, then each
 * page assembled and logged.
 */
export function replayDeck(d: FixtureDeck): SlideLog[] {
  const facts = readFacts(d.input, "classic");
  const palette = paletteOf("classic");
  const pages = d.pages.map((p) => ({ p, env: envOf(facts, p) }));
  const m = (p: FixtureDeck["pages"][number], env: Envelope) => ({
    facts,
    palette,
    rowTitle: env.title,
    sources: p.sources,
  });
  for (const { p, env } of pages) assemblePage(env, m(p, env));
  return pages.map(({ p, env }) => slideLog(d.name, p.key, assemblePage(env, m(p, env)), facts));
}
