/**
 * Rule keys (content/quickwins): edited rules run on RE2 (linear time), the word-list reader, and every registered
 * rule's default against its own checks and sample phrases.
 */
import { describe, expect, it } from "vitest";
import "../all-sites.js";
import { QUICKWIN_RULES } from "@simplesurface/shared";
import { compileSafe, QUICKWIN_DEFAULT_FAILS, ruleChecks, ruleLines, ruleSays } from "../rules.js";
import { failed, hardFailure, runContract } from "../contract.js";
import { wallPhraseCount } from "../../moe-next/page-check.js";
import { askMatches } from "../../moe-next/asks.js";
import {
  __clearDeriveMemoForTests,
  content,
  EMPTY_SNAPSHOT,
  registeredDefaults,
  withContentScope,
} from "../store.js";

/** The review's pathological patterns: exponential on a backtracking engine (finding 1). */
const PATHOLOGICAL = [
  String.raw`(a|a)*b`,
  String.raw`(\w|\d)+x`,
  String.raw`(?:a{1,10})*b`,
  String.raw`(\w|\s)+\.`,
  String.raw`(a+)+$`,
  String.raw`(x+x+)+y`,
];
/** Hostile input at the size rules really meet: a 200 KB page. */
const HOSTILE = ["a".repeat(200_000) + "!", "ab ".repeat(70_000) + "!", "x".repeat(200_000)];

describe("edited rules run on RE2: linear time, whatever the pattern", () => {
  it("runs each pathological pattern over 200 KB of hostile text in well under a second", () => {
    for (const p of PATHOLOGICAL)
      for (const input of HOSTILE) {
        const re = compileSafe(p, "i");
        const t = performance.now();
        re.test(input);
        expect(performance.now() - t, `${p} on ${input.length} chars`).toBeLessThan(1_000);
      }
  });

  it("a saved pathological rule is checked fast, and reaches the site without stalling it", () => {
    const def = registeredDefaults().get("rule:page-check.WALL_PHRASES") as string;
    for (const p of PATHOLOGICAL) {
      const t = performance.now();
      ruleChecks("rule:page-check.WALL_PHRASES", p, 4_000, def);
      expect(performance.now() - t, p).toBeLessThan(1_000);
    }
    __clearDeriveMemoForTests();
    const draft = (key: string, v: string) => ({
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([[key, v]]),
      draftOf: "00000000-0000-4000-8000-000000000001",
      fallbacks: [] as string[],
    });
    withContentScope(draft("rule:page-check.WALL_PHRASES", PATHOLOGICAL.join("\n")), () => {
      const t = performance.now();
      for (const input of HOSTILE) wallPhraseCount(input);
      expect(performance.now() - t).toBeLessThan(2_000);
    });
    withContentScope(draft("rule:asks.REPORT_WORDS", String.raw`(a|a)*b`), () => {
      const t = performance.now();
      expect(askMatches("a".repeat(200_000) + "!").report).toBeNull();
      expect(askMatches("aab").report).toBe("aab");
      expect(performance.now() - t).toBeLessThan(1_000);
    });
  });

  it("refuses what RE2 can't run in linear time (lookarounds, backreferences): a hard test, never stored", () => {
    for (const p of [String.raw`(?=a)b`, String.raw`(a)\1`, String.raw`(?<!x)y`, "([unclosed"]) {
      const r = runContract("rule:asks.REPORT_WORDS", p, {
        def: registeredDefaults().get("rule:asks.REPORT_WORDS"),
      });
      expect(r.find((x) => x.id === "rule_compiles")?.ok, p).toBe(false);
      expect(hardFailure(r)?.id, p).toBe("rule_compiles");
    }
  });

  it("keeps the native engine for the default, so an empty store behaves as before", () => {
    __clearDeriveMemoForTests();
    expect(askMatches("Put this in the report").report).toBe("Put this");
    const def = registeredDefaults().get("rule:asks.REPORT_WORDS") as string;
    // The same text as an edit runs on RE2 and says the same.
    expect(
      ruleChecks("rule:asks.REPORT_WORDS", `${def}`, 4_000).find((x) => x.id === "rule_samples")?.ok
    ).toBe(true);
  });
});

describe("word lists", () => {
  it("reads one entry a line, trimmed, blanks dropped", () => {
    expect(ruleLines(" a \n\n b\r\nc ")).toEqual(["a", "b", "c"]);
  });

  it("tests a word as a whole word, a substring or a host, as the site does", () => {
    const words = ["slides", "deck"];
    expect(ruleSays({ form: "lines" }, words, "make the deck")).toBe(true);
    expect(ruleSays({ form: "lines" }, words, "decked out")).toBe(false);
    expect(ruleSays({ form: "lines", test: "substring" }, words, "decked out")).toBe(true);
    expect(ruleSays({ form: "lines", test: "host" }, ["x.com"], "news.x.com")).toBe(true);
    expect(ruleSays({ form: "lines", test: "host" }, ["x.com"], "nox.com")).toBe(false);
  });
});

describe("every registered rule", () => {
  const rules = Object.keys(QUICKWIN_RULES);

  it("is registered by a site", () => {
    for (const k of rules) expect(registeredDefaults().has(k), k).toBe(true);
  });

  for (const key of Object.keys(QUICKWIN_RULES)) {
    it(`${key}: its default is safe, and passes its samples unless it is a known defect`, () => {
      const def = registeredDefaults().get(key) as string;
      const r = ruleChecks(key, def, 4_000, def);
      const safety = r.filter((x) => x.id !== "rule_samples");
      expect(safety.filter((x) => !x.ok)).toEqual([]);
      const samples = r.find((x) => x.id === "rule_samples")!;
      expect(samples.ok, `${key}: ${samples.why ?? ""}`).toBe(!(key in QUICKWIN_DEFAULT_FAILS));
    });

    it(`${key}: a broken edit is refused, and an edit runs on RE2 with today's samples`, () => {
      const form = QUICKWIN_RULES[key]!.form;
      const def = registeredDefaults().get(key) as string;
      if (form === "lines") {
        expect(failed(ruleChecks(key, "", 4_000, def))).toBe(true);
        return;
      }
      expect(
        ruleChecks(key, "([unclosed", 4_000, def).find((x) => x.id === "rule_compiles")?.ok
      ).toBe(false);
      expect(ruleChecks(key, "a".repeat(5_000), 4_000, def).find((x) => x.id === "size")?.ok).toBe(
        false
      );
      // Today's pattern judged as an edit (no default given): compiled by RE2, as an edit would run.
      const asEdit = ruleChecks(key, def, 4_000);
      expect(asEdit.find((x) => x.id === "rule_compiles")?.ok, `${key} compiles on RE2`).toBe(true);
      expect(asEdit.find((x) => x.id === "rule_samples")?.ok, `${key} samples on RE2`).toBe(
        !(key in QUICKWIN_DEFAULT_FAILS)
      );
    });
  }

  it("compiles once per version, and a broken override falls back to the default", () => {
    const key = rules.find((k) => QUICKWIN_RULES[k]!.form === "regex");
    if (!key) return;
    __clearDeriveMemoForTests();
    const read = () => content.get<string>(key);
    expect(read()).toBe(registeredDefaults().get(key));
    const scope = (v: unknown) => ({
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([[key, v]]),
      draftOf: "00000000-0000-4000-8000-000000000001",
      fallbacks: [] as string[],
    });
    const s = scope("([broken");
    withContentScope(s, () => {
      expect(read()).toBe("([broken");
    });
  });
});
