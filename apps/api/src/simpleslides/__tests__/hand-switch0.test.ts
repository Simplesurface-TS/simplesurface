/**
 * Switch 0 (setting:slides.early_open at 0): a hand edit saves exactly as on staging before PR #1379. Staging's
 * matcher (fixtures/hand-staging.ts, frozen) and this one get the same saves: every run of every page of the 8 fixture
 * decks (the battery deck and the replay decks), each typed four ways. The only difference allowed is refused → saved
 * (a line staging could not place, now placed in its own piece); never saved → refused, and never saved elsewhere.
 *
 * Run twice: the decks as they are, and with every tile and hero label written with a unit at its head, which code
 * takes out when it draws the page (assemble.ts consumeAfter). Staging saved those labels through "inside";
 * review-1379-r3 B1 found the round-3 matcher refused 88 of them.
 *
 * Then every page again with a line the guard drops at the head of its body, which shifts every drawn place after
 * the title by one: each run is placed by the drawn page (early-open-s2) and saves into the piece it was drawn from.
 *
 * Placing by the drawn page (early-open-s2) is not behind the switch, and it changes two kinds of page none of these
 * decks has, on purpose (hand.test.ts "placed by the drawn page"): a line that is the whole first sentences of the line
 * above, on a page whose places shift, saves in its own line where staging typed it into the line above (saved
 * elsewhere, staging wrong); and a stored page that can be read two ways at a run (built by hand there) refuses that
 * run where staging guessed.
 */
import { describe, expect, it } from "vitest";
import { parseDocument } from "htmlparser2";
import type { SimpleDeck } from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import type { Envelope } from "../assemble.js";
import { kitBytes, rebuildDeck, writtenDeck, type SlideKit } from "../deck.js";
import { applyWords, writtenRuns } from "../hand.js";
import { applyWords as stagingWords } from "./fixtures/hand-staging.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";
import { REPLAY_DECKS, envOf } from "./fixtures/replay.js";
import { runsOf } from "./fixtures/runs.js";

type Written = { deck: SimpleDeck; kit: SlideKit; name: string };

function replayWritten(d: (typeof REPLAY_DECKS)[number]): Written {
  const kit: SlideKit = { v: 1, input: d.input, look: "classic", reader: "the board" };
  const facts = readFacts(kit.input, kit.look);
  const deck = writtenDeck({
    title: d.input.title,
    theme: "classic",
    kitSha: kitBytes(kit).sha,
    cover: { id: "s_cover000", form: { sentence: null, date: "23 November 2026" } },
    pages: d.pages.map((p, i) => {
      const env = envOf(facts, p);
      return {
        id: `s_${String(i + 10).padStart(8, "0")}`,
        env,
        row: { title: env.title, settled: env.title, sources: p.sources },
      };
    }),
    sourcesId: "s_sources0",
  });
  return { deck, kit, name: d.name };
}

const decks = (): Written[] => [
  { deck: batteryWritten(), kit: KIT, name: "battery" },
  ...REPLAY_DECKS.map(replayWritten),
];

/** Four ways to type on a run: words at its end, a word at its head, a word swapped, its stop changed. */
function edits(was: readonly string[]): string[][] {
  const out: string[][] = [];
  const last = was.length - 1;
  const at = (f: (s: string) => string, j = last) => {
    const n = [...was];
    n[j] = f(n[j]!);
    out.push(n);
  };
  at((s) => `${s} ok`);
  at((s) => `New ${s}`, 0);
  at((s) => {
    const w = s.split(" ");
    if (w.length > 2) w.splice(1, 1, "zz");
    return w.join(" ");
  });
  at((s) => s.replace(/[.!?]?\s*$/, (m) => `!${m.slice(1)}`));
  return out.filter((n) => n.some((x, i) => x !== was[i]));
}

type Out = ReturnType<typeof applyWords>;
const outcome = (o: Out) =>
  "deck" in o
    ? JSON.stringify(o.deck.slides.map((s) => s.env)) + JSON.stringify(o.typed)
    : `refused:${o.refused}`;

/** Every save, by how this matcher's outcome compares with staging's. */
function compare(written: Written[]) {
  const n = {
    saves: 0,
    same: 0,
    refusedToSaved: 0,
    savedToRefused: 0,
    savedElsewhere: 0,
    refusedOtherwise: 0,
  };
  const bad: string[] = [];
  for (const w of written) {
    const deck = rebuildDeck(w.deck, w.kit).deck;
    for (const s of deck.slides.slice(1)) {
      if (s.end || !s.env) continue;
      for (const r of runsOf(s.html))
        for (const now of edits(r.was)) {
          n.saves++;
          const a = stagingWords(deck, s.id, [{ ...r, now }]);
          const b = applyWords(deck, s.id, [{ ...r, now }]);
          if (outcome(a) === outcome(b)) {
            n.same++;
            continue;
          }
          const kind =
            "deck" in a
              ? "deck" in b
                ? "savedElsewhere"
                : "savedToRefused"
              : "deck" in b
                ? "refusedToSaved"
                : "refusedOtherwise";
          n[kind]++;
          if (kind !== "refusedToSaved")
            bad.push(
              `${kind} ${w.name} ${s.id} k${r.k} ${JSON.stringify(r.was)} → ${JSON.stringify(now)}`
            );
        }
    }
  }
  return { n, bad };
}

/** Each deck again, once for each unit, with the unit written at the head of every tile and hero label. */
function unitHeaded(): Written[] {
  const units = [
    "GW ",
    "GWh ",
    "% ",
    "per cent ",
    "billion ",
    "million ",
    "USD ",
    "tonnes ",
    "MWh ",
    "kg ",
  ];
  const out: Written[] = [];
  for (const base of decks())
    for (const u of units) {
      const deck: SimpleDeck = JSON.parse(JSON.stringify(base.deck));
      let hit = false;
      for (const s of deck.slides) {
        const env = s.env as { html?: string } | undefined;
        if (!env?.html) continue;
        env.html = env.html.replace(/(class="ss-(?:tile|hero)-label">)/g, (m) => {
          hit = true;
          return m + u;
        });
      }
      if (hit) out.push({ ...base, deck, name: `${base.name}+${u.trim()}` });
    }
  return out;
}

describe("hand edits at switch 0: as staging, but for refused → saved", () => {
  it("the fixture decks as they are", () => {
    const { n, bad } = compare(decks());
    expect(bad).toEqual([]);
    expect(n).toEqual({
      saves: 759,
      same: 755,
      refusedToSaved: 4,
      savedToRefused: 0,
      savedElsewhere: 0,
      refusedOtherwise: 0,
    });
  }, 60_000);

  it("every tile and hero label written with a unit at its head (review-1379-r3 B1)", () => {
    const { n, bad } = compare(unitHeaded());
    expect(bad).toEqual([]);
    expect(n).toEqual({
      saves: 6890,
      same: 6850,
      refusedToSaved: 40,
      savedToRefused: 0,
      savedElsewhere: 0,
      refusedOtherwise: 0,
    });
  }, 120_000);
});

describe("hand edits on a page whose places shift: placed by the drawn page (review-1379-r3 S2)", () => {
  const STRAY = "<p>Margins hit 47.3% in Q9.</p>";
  const pieces = (env: Envelope) =>
    writtenRuns(
      parseDocument(env.title, { decodeEntities: true }),
      parseDocument(env.html, { decodeEntities: true })
    ).map((r) => r.text);
  const titleRuns = (env: Envelope) =>
    writtenRuns(parseDocument(env.title, { decodeEntities: true }), parseDocument("")).length;
  /** The pieces a save changed. */
  const changed = (out: ReturnType<typeof applyWords>, id: string, was: readonly string[]) => {
    if (!("deck" in out)) return out.refused;
    const after = pieces(out.deck.slides.find((x) => x.id === id)!.env as Envelope);
    return after.flatMap((p, j) => (p === was[j] ? [] : [j]));
  };

  it("a line dropped at the head of every body: each run saves into the piece it was drawn from", () => {
    let runs = 0;
    for (const w of decks()) {
      const deck = rebuildDeck(w.deck, w.kit).deck;
      for (const s of deck.slides.slice(1)) {
        if (s.end || !s.env) continue;
        const shifted: SimpleDeck = JSON.parse(JSON.stringify(w.deck));
        const env = shifted.slides.find((x) => x.id === s.id)!.env as Envelope;
        env.html = `${STRAY}${env.html}`;
        const moved = rebuildDeck(shifted, w.kit).deck;
        const m = moved.slides.find((x) => x.id === s.id)!;
        // The stray line is not drawn: the page reads as before, its body's pieces one place further on.
        expect(runsOf(m.html).map((r) => r.was)).toEqual(runsOf(s.html).map((r) => r.was));
        const head = titleRuns(s.env as Envelope);
        for (const r of runsOf(m.html)) {
          runs++;
          const now = [...r.was];
          now[now.length - 1] = `${now[now.length - 1]} ok`;
          // The piece it saves into on the page as drawn before (not always its place: a page with a sentence taken
          // out), then that piece on the shifted page.
          const own = changed(
            applyWords(deck, s.id, [{ ...r, now }]),
            s.id,
            pieces(s.env as Envelope)
          );
          expect(own, `${w.name} ${s.id} k${r.k}`).toEqual([expect.any(Number)]);
          const j = (own as number[])[0]!;
          expect(
            changed(applyWords(moved, s.id, [{ ...r, now }]), s.id, pieces(m.env as Envelope)),
            `${w.name} ${s.id} k${r.k}`
          ).toEqual([j < head ? j : j + 1]);
        }
      }
    }
    expect(runs).toBeGreaterThan(150);
  }, 120_000);
});
