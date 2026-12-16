/**
 * Suggestion chips: a set of two good chips is shown instead of being thrown away (MIN_USABLE_CHIPS), and a reply cut
 * off mid-chip (its output allowance spent) keeps the chips that are whole. Before 24 Nov both threw the whole set away
 * (31% of generations, study of 23 Nov). A broken chip is never shown. The model call is scripted; no paid call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";
import { CHIP_COUNT, MIN_USABLE_CHIPS, parseChips, repairChips } from "../suggestions.js";
import { voiceChips } from "../voice.js";

const reply = (content: string, model: CallResult["model"] = "deepseek-v4-flash"): CallResult => ({
  message: { role: "assistant", content },
  finish: "stop",
  host: "openrouter",
  model,
  ms: 300,
  inTok: 500,
  cachedTok: 0,
  outTok: 120,
  thinkTok: 0,
  usd: 0.0002,
});

function scripted(content: string) {
  const calls: CallOpts[] = [];
  const call = async (o: CallOpts) => {
    calls.push(o);
    return reply(content, o.model);
  };
  return { calls, call };
}

const A = {
  kind: "compare",
  text: "Nespresso against Tchibo",
  fill: "Compare Nespresso and Tchibo pod prices in Germany in 2025.",
};
const B = {
  kind: "slides",
  text: "A PPTX on the German pod market",
  fill: "Make a short PPTX on the German coffee pod market from what this workspace found.",
};
const C = {
  kind: "sources",
  text: "Check the Euromonitor figures",
  fill: "Find the sources behind the Euromonitor market share figures for coffee pods.",
};

afterEach(() => vi.unstubAllEnvs());

describe("parseChips: a reply cut off mid-chip", () => {
  const full = JSON.stringify({ chips: [A, B, C] });

  it("keeps the whole chips before the cut, never the cut one", () => {
    const cut = full.slice(0, full.indexOf(C.fill) + 12);
    const got = parseChips(cut);
    expect(got).toEqual([A, B]);
  });

  it("a brace or a bracket inside a label does not end a chip", () => {
    const odd = { ...A, text: "Prices {2025} [EUR]", fill: 'Say "why" \\ and {how}.' };
    const cut = JSON.stringify({ chips: [odd, B, C] }).slice(0, -30);
    expect(parseChips(cut)).toEqual([odd, B]);
  });

  it("one stray character after the list still gives its chips", () => {
    expect(parseChips(`${full.slice(0, -1)},}`)).toEqual([A, B, C]);
  });

  it("cut before the first chip closed: nothing", () => {
    expect(parseChips(full.slice(0, 40))).toEqual([]);
    expect(parseChips('{"chips":')).toEqual([]);
  });

  it("whole replies parse as before", () => {
    expect(parseChips(full)).toEqual([A, B, C]);
  });
});

describe("voiceChips: two good chips are a set", () => {
  it("the defaults: three asked, two shown at the least", () => {
    expect(CHIP_COUNT).toBe(3);
    expect(MIN_USABLE_CHIPS).toBe(2);
  });

  it("two usable of three written: the two are shown, and no drop is reported", async () => {
    // The third repeats the first: repairChips leaves it out.
    const s = scripted(JSON.stringify({ chips: [A, B, { ...A }] }));
    const out = await voiceChips({
      where: "workspace",
      context: "THE WORKSPACE",
      shown: [],
      call: s.call,
    });
    expect(out.chips.map((c) => c.text)).toEqual([A.text, B.text]);
    expect(out.dropped).toBeUndefined();
    expect(out.calls).toHaveLength(1);
  });

  it("a reply cut off in its third chip: the two whole ones are shown", async () => {
    const full = JSON.stringify({ chips: [A, B, C] });
    const s = scripted(full.slice(0, full.length - 25));
    const out = await voiceChips({
      where: "workspace",
      context: "THE WORKSPACE",
      shown: [],
      call: s.call,
    });
    expect(out.chips.map((c) => c.text)).toEqual([A.text, B.text]);
  });

  it("one usable chip is still no set: the fixed sets show", async () => {
    const s = scripted(JSON.stringify({ chips: [A, { kind: "explore", text: "", fill: "" }] }));
    const out = await voiceChips({
      where: "home",
      context: "RECENT WORK",
      shown: [],
      call: s.call,
    });
    expect(out.chips).toEqual([]);
    expect(out.dropped?.reason).toBe("1 usable chips of 2 written");
  });

  it("never shows a broken chip: an empty label, a missing message or a workspace not listed is left out", async () => {
    const s = scripted(
      JSON.stringify({
        chips: [
          A,
          { kind: "explore", text: "   ", fill: "   " },
          { kind: "explore", text: 42, fill: null },
          { ...C, workspace: "W9" },
          B,
        ],
      })
    );
    const out = await voiceChips({
      where: "home",
      context: "RECENT WORK",
      shown: [],
      call: s.call,
      workspaces: [{ label: "W1", id: "00000000-0000-4000-8000-000000000001" }],
    });
    expect(out.chips.map((c) => c.text)).toEqual([A.text, B.text]);
    for (const c of out.chips) {
      expect(c.text.trim()).not.toBe("");
      expect(c.fill.trim()).not.toBe("");
    }
  });

  it("three good chips: three, as before", async () => {
    const s = scripted(JSON.stringify({ chips: [A, B, C] }));
    const out = await voiceChips({
      where: "workspace",
      context: "THE WORKSPACE",
      shown: [],
      call: s.call,
    });
    expect(out.chips).toHaveLength(3);
  });

  it("a chip count of one on the bench is still met by one chip", () => {
    expect(repairChips([A], [], undefined, 1)).toHaveLength(1);
  });
});
