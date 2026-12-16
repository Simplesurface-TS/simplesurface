/**
 * The fixture set (G1, 18 Nov), in place of tests named after our three test decks: a deck on Spanish-language sources,
 * a deck on something other than energy, a deck in words only, and the energy and housing decks of 15–17 Nov. Each runs
 * through the free replay (fixtures/replay.ts) and holds what code can prove on every deck, whatever its language,
 * subject or form. No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { readFacts } from "../../slide-maker/facts.js";
import { ENERGY_17NOV, GROCERY, SPANISH, WORDS } from "./fixtures/spread-decks.js";
import { REPLAY_DECKS, replayDeck, type SlideLog } from "./fixtures/replay.js";

const logOf = (name: string): SlideLog[] => replayDeck(REPLAY_DECKS.find((d) => d.name === name)!);
const slide = (logs: SlideLog[], key: string) => logs.find((s) => s.page === key)!;
const texts = (s: SlideLog, kind?: string) =>
  s.failures.filter((x) => kind === undefined || x.soft === kind).map((x) => x.text);

describe("every fixture deck", () => {
  it("assembles every page, and a hint or a type finding alone never sends a page to the paid fix round", () => {
    for (const d of REPLAY_DECKS)
      for (const s of replayDeck(d)) {
        const writer = s.failures.filter(
          (x) => x.soft !== "hint" && x.soft !== "code" && x.soft !== "type"
        );
        expect(s.fixRound, `${s.deck} ${s.page}`).toBe(writer.length > 0);
      }
  });
});

describe("a deck on Spanish-language sources", () => {
  it("reads Spanish number styles as the source means them (F2, #1163), each table cell with its row's source", () => {
    const f = readFacts(SPANISH.input);
    const read = [...f.figures.values()].map((x) => [x.written, x.value, x.cites]);
    expect(read).toEqual([
      ["93,8 millones", 93_800_000, [1]],
      ["10,1%", 10.1, [1]],
      ["126.282 millones", 126_282_000_000, [2]],
      ["19,9", 19.9, [1]],
      ["15,3", 15.3, [1]],
      ["15,1", 15.1, [3]],
      ["13,5", 13.5, [3]],
      ["2,9 millones", 2_900_000, [4]],
      ["13,6%", 13.6, [4]],
    ]);
  });

  it("its pages show those figures, each traced to its source, and the regions' chart names its rows' sources", () => {
    const logs = logOf(SPANISH.name);
    expect(slide(logs, "es-2").refs).toHaveLength(3);
    expect(slide(logs, "es-3").refs).toHaveLength(4);
    expect(slide(logs, "es-4").refs).toHaveLength(2);
    for (const s of logs) {
      expect(
        s.failures.filter((x) => x.soft === null),
        s.page
      ).toEqual([]);
      for (const r of s.refs) expect(s.refSources[r]!.length, `${s.page} ${r}`).toBe(1);
    }
    expect(slide(logs, "es-3").sourceKeys).toHaveLength(2);
  });

  it("its source names are cleaned as any page title's: the site suffix goes, the Spanish title stays", () => {
    const logs = logOf(SPANISH.name);
    expect(slide(logs, "es-2").source).toBe(
      "Sources: Movimientos turísticos en fronteras (FRONTUR). Diciembre 2024; Encuesta de gasto turístico (EGATUR). Diciembre 2024."
    );
    expect(slide(logs, "es-4").source).toBe(
      "Source: Afiliación a la Seguridad Social en actividades turísticas, 2024."
    );
  });
});

describe("a deck on something other than energy (grocery retail)", () => {
  const logs = logOf(GROCERY.name);

  it("an 'Other' slice is a hint for the reviewer, never a rewrite", () => {
    const s = slide(logs, "gr-2");
    expect(texts(s, "hint").some((t) => /"Other" names no period/.test(t))).toBe(true);
  });

  it("a ratio unit (kg/kg) is no doubled unit; a Scope 1 deck's '(S1)' is no id", () => {
    const s = slide(logs, "gr-4");
    expect(s.failures.some((x) => /says a unit twice/.test(x.text))).toBe(false);
    expect(s.failures.some((x) => /the facts' own ids/.test(x.text))).toBe(false);
  });

  it("talk about the deck in a grocery slide ('This slide in inflation') is a hint, not a finding the writer must act on", () => {
    const s = slide(logs, "gr-3");
    expect(texts(s, "hint").some((t) => /talks about the deck/.test(t))).toBe(true);
    expect(s.fixRound).toBe(false);
  });
});

describe("a deck in words only", () => {
  const logs = logOf(WORDS.name);

  it("each page's foot names the sources its row's sentences cite", () => {
    expect(slide(logs, "wo-2").source).toMatch(/^Sources: Planning capacity survey/);
    expect(slide(logs, "wo-3").sourceKeys).toHaveLength(2);
  });

  it("a note that starts lower case is a hint; a typed source line stays on the page and the writer hears of it", () => {
    expect(texts(slide(logs, "wo-2"), "hint").some((t) => /mid-sentence/.test(t))).toBe(true);
    const s = slide(logs, "wo-3");
    expect(texts(s, "words").some((t) => /writes a source line/.test(t))).toBe(true);
    expect(s.fixRound).toBe(true);
  });
});

describe("the energy and housing decks (15–17 Nov)", () => {
  it("a rate's base charted as an amount stays a check the fix rounds hear (provable)", () => {
    const s = slide(logOf(ENERGY_17NOV.name), "C7");
    expect(texts(s, "check").filter((t) => /base of a rate/.test(t))).toHaveLength(2);
    expect(s.lookSends).toBe(true);
  });

  it("a table slide names the sources of its own rows", () => {
    const s = slide(logOf(ENERGY_17NOV.name), "B2");
    expect(s.refSources[s.refs.find((r) => r === "P3:n4")!]).toEqual([
      "t:Pump it down: why heat pump sales dropped in 2024 (EHPA 2025)",
    ]);
  });

  it("the older decks keep every figure and its source", () => {
    for (const name of ["battery-15nov", "battery-16nov-A", "heatpump-16nov-B"])
      for (const s of logOf(name)) {
        expect(
          texts(s, undefined).filter((t) => !t),
          name
        ).toEqual([]);
        expect(
          s.failures.filter((x) => x.soft === null),
          `${name} ${s.page}`
        ).toEqual([]);
        for (const r of s.refs)
          expect(s.refSources[r]!.length, `${name} ${s.page} ${r}`).toBeGreaterThan(0);
      }
  });
});
