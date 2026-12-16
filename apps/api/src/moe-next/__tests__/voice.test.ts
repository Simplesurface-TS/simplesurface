import { EMPTY_SNAPSHOT, withContentScope, type ContentScope } from "../../moe-content/store.js";
/**
 * The chat voice (moe-next/voice.ts): every moment honours its time limit and its code fallback, and code checks
 * what the voice writes. The model call is scripted; no paid call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";
import { CHAT_KIT, characterBrief } from "../chat-kit.js";
import {
  callIds,
  cleanAck,
  logVoiceDrop,
  cleanRoundLine,
  cleanSofar,
  stripRefIds,
  strayName,
  needsReflow,
  sameFacts,
  voiceBrief,
  VOICE_MODEL,
  VOICE_TIMEOUT_MS,
  voiceAnswer,
  voiceOutcome,
  voiceRound,
  voiceSofar,
  voiceStart,
  PLAIN_ACK,
  plainSofar,
  sofarFact,
  type OutcomeFacts,
} from "../voice.js";

const reply = (content: string, model: CallResult["model"] = VOICE_MODEL): CallResult => ({
  message: { role: "assistant", content },
  finish: "stop",
  host: "together",
  model,
  ms: 300,
  inTok: 220,
  cachedTok: 0,
  outTok: 14,
  thinkTok: 0,
  usd: 0.00003,
});

/** A scripted call that answers `content`, recording what it was asked. */
function scripted(content: string | ((o: CallOpts) => string)) {
  const calls: CallOpts[] = [];
  const call = async (o: CallOpts) => {
    calls.push(o);
    return reply(typeof content === "string" ? content : content(o), o.model);
  };
  return { calls, call };
}

/** A call that answers only after `ms`, and says whether it was cancelled. */
function slow(ms: number, content = "Late line") {
  const state = { aborted: false };
  const call = (o: CallOpts) =>
    new Promise<CallResult>((resolve) => {
      o.signal?.addEventListener("abort", () => (state.aborted = true));
      setTimeout(() => resolve(reply(content)), ms);
    });
  return { state, call };
}

const failing = async (): Promise<CallResult> => {
  throw new Error("together 503");
};

const SUMMARY = 'Files: "Supplier RFI responses.docx".\nNo report yet.';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the voice's host", () => {
  it("one call on the fast model, reasoning off", async () => {
    const s = scripted("Checking the RFI file for minimum order quantities…");
    await voiceStart({
      question: "What do the RFI responses say?",
      summary: SUMMARY,
      call: s.call,
    });
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.model).toBe("deepseek-v4-flash");
    expect(s.calls[0]!.hostBody?.together).toMatchObject({ reasoning: { enabled: false } });
  });

  it("every narration call waits in its own lane, apart from the run's research and a file's calls", async () => {
    const s = scripted("Checking the RFI file for minimum order quantities…");
    await voiceStart({
      question: "What do the RFI responses say?",
      summary: SUMMARY,
      call: s.call,
    });
    expect(s.calls[0]!.lane).toBe("narration");
  });

  it("MOE_VOICE=off: no call at all, every moment falls back", async () => {
    vi.stubEnv("MOE_VOICE", "off");
    const s = scripted("Checking the RFI file…");
    // Code's plain ack stands; with the voice off nothing is dropped, so nothing is logged.
    await expect(voiceStart({ question: "q", summary: "", call: s.call })).resolves.toEqual({
      ack: PLAIN_ACK,
      voiced: false,
      call: null,
    });
    const facts: OutcomeFacts = { kind: "file failed", what: "slides", line: "Not made." };
    await expect(voiceOutcome({ facts, call: s.call })).resolves.toMatchObject({
      line: "Not made.",
      voiced: false,
    });
    expect(s.calls).toHaveLength(0);
  });

  it("no key for the voice's host and no scripted call: says nothing, asks nothing", async () => {
    vi.stubEnv("TOGETHER_API_KEY", "");
    vi.stubEnv("FIREWORKS_API_KEY", "");
    await expect(voiceStart({ question: "q", summary: "" })).resolves.toMatchObject({
      ack: PLAIN_ACK,
      voiced: false,
      call: null,
    });
  });

  it("on Groq: asks Groq's model first, with room for its reasoning, and the default host once when Groq fails", async () => {
    vi.stubEnv("VOICE_PROVIDER", "groq");
    vi.stubEnv("GROQ_API_KEY", "test-key");
    const asked: CallOpts[] = [];
    const call = async (o: CallOpts) => {
      asked.push(o);
      if (o.model === "voice-groq") throw new Error("groq 429");
      return reply("Reading the RFI file for minimum order quantities", o.model);
    };
    const out = await voiceRound({
      question: "What do the RFI responses say about MOQs?",
      calls: [{ name: "read", args: { source: "F1" } }],
      titles: ["Supplier RFI responses"],
      recent: [],
      call,
    });
    expect(asked.map((o) => o.model)).toEqual(["voice-groq", "deepseek-v4-flash"]);
    expect(asked[0]!.maxTokens).toBeGreaterThan(asked[1]!.maxTokens!);
    expect(out.line).toBe("Reading the RFI file for minimum order quantities");
  });
});

describe("start (the ack)", () => {
  it("is given the question and the briefing's summary, with the comms brief", async () => {
    const s = scripted("Checking the RFI file for minimum order quantities…");
    const out = await voiceStart({
      question: "What do the RFI responses say about minimum order quantities?",
      summary: SUMMARY,
      call: s.call,
    });
    expect(out.ack).toEqual({ text: "Checking the RFI file for minimum order quantities…" });
    expect(out.call?.usd).toBeGreaterThan(0);
    expect(s.calls[0]!.maxTokens).toBeLessThanOrEqual(100);
    expect(s.calls[0]!.messages[0]!.content).toBe(voiceBrief("start"));
    const user = String(s.calls[0]!.messages[1]!.content);
    expect(user).toMatch(/^MOMENT: start/);
    expect(user).toContain(SUMMARY);
    expect(user).toContain("minimum order quantities?");
  });

  it("too slow: gives up at 3 s, cancels the call, and code's plain ack stands, the drop logged as no reply", async () => {
    vi.useFakeTimers();
    const s = slow(5_000, "Looking up the market size…");
    const pending = voiceStart({ question: "How big?", summary: SUMMARY, call: s.call });
    await vi.advanceTimersByTimeAsync(VOICE_TIMEOUT_MS.start + 1);
    await expect(pending).resolves.toEqual({
      ack: PLAIN_ACK,
      voiced: false,
      call: null,
      dropped: { moment: "start", reason: "no reply in time", raw: "" },
    });
    expect(PLAIN_ACK.text).toBe("Looking at this…");
    expect(s.state.aborted).toBe(true);
  });

  it("a failed call is code's plain ack, never an error", async () => {
    await expect(voiceStart({ question: "q", summary: "", call: failing })).resolves.toMatchObject({
      ack: PLAIN_ACK,
      voiced: false,
      call: null,
    });
  });

  it("a dropped start line: code's plain ack, never a research label, and why it was dropped", async () => {
    const out = await voiceStart({
      question: "Make me 12 slides on heat pumps",
      summary: SUMMARY,
      call: scripted("Researching the heat pump market with place_on_canvas…").call,
    });
    expect(out).toMatchObject({ ack: PLAIN_ACK, voiced: false });
    expect(out.ack!.text).not.toMatch(/research|search/i);
    expect(out.dropped).toEqual({
      moment: "start",
      reason: "names an internal action",
      raw: "Researching the heat pump market with place_on_canvas…",
    });
  });

  it("one plain line is shown: quotes trimmed, long text cut at the screen's room, new figures and names dropped, ordinary words kept", () => {
    const german = "QUESTION\nGerman pod prices?";
    expect(cleanAck('"Searching for German pod prices…"', german)).toEqual({
      text: "Searching for German pod prices…",
    });
    const long = cleanAck(`Checking ${"the supplier files and ".repeat(20)}more…`, german)!;
    expect(long.text.length).toBeLessThanOrEqual(200);
    expect(long.text.endsWith("…")).toBe(true);
    expect(cleanAck("   ")).toBeNull();
    expect(cleanAck(null)).toBeNull();
    // Words the analyst uses are ordinary words: verified, gap and deck are not kept off the screen.
    expect(
      cleanAck("Looking for the verified figures and the pricing gap in the deck…", german)
    ).toEqual({
      text: "Looking for the verified figures and the pricing gap in the deck…",
    });
    // Only the names of Moe's own actions stay off it.
    expect(cleanAck("Running make_file now…")).toBeNull();
    // A figure the question gave may stay; one it did not may not.
    expect(cleanAck("Looking up pod prices for 2024…", "QUESTION\nPod prices in 2024?")).toEqual({
      text: "Looking up pod prices for 2024…",
    });
    expect(cleanAck("Looking up the €1.3 billion pod market…", "QUESTION\nPod market?")).toBeNull();
  });

  it("never names a company or place the material does not hold (a stem matches: Europe, European)", () => {
    const material = "QUESTION\nHow big is the European pod market?";
    expect(strayName("Searching for pod sales in Europe…", material)).toBeNull();
    expect(strayName("Searching for Vaillant pod sales…", material)).toBe("Vaillant");
    expect(cleanAck("Searching for Vaillant pod sales…", material)).toBeNull();
    // Two-letter abbreviations are left alone.
    expect(strayName("Checking the Rs figure…", material)).toBeNull();
    // Nothing is held, so a name is a name: the line is dropped with its reason.
    const why: string[] = [];
    expect(cleanRoundLine("Reading Statista for capsule sales", "", (r) => why.push(r))).toBeNull();
    expect(why).toEqual(['names "Statista", which the actions do not']);
  });

  it("never names a workspace file the ask does not (whole title, or three of its words in a row)", () => {
    const files = ["Supplier RFI responses.docx", "RFI.xlsx"];
    const material = "QUESTION\nHow big is the German pod market?";
    expect(
      cleanAck("Checking the RFI file and the pod market…", material, undefined, files)
    ).toBeNull();
    expect(cleanAck("Reading the supplier RFI responses…", material, undefined, files)).toBeNull();
    expect(cleanAck("Searching for German pod sales…", material, undefined, files)).not.toBeNull();
    // A file the question names may be named.
    expect(
      cleanAck("Reading the RFI file…", "QUESTION\nWhat does the RFI say?", undefined, files)
    ).not.toBeNull();
    // A round line: the round's own actions may name it.
    const given = {
      titles: files,
      given: 'QUESTION\nPod market?\n\nACTIONS\n- read: {"source":"RFI.xlsx"}',
    };
    expect(cleanRoundLine("Reading the RFI sheet", given.given, undefined, given)).toBe(
      "Reading the RFI sheet"
    );
    expect(
      cleanRoundLine("Reading supplier RFI responses", given.given, undefined, given)
    ).toBeNull();
  });

  it("reads a figure in any grouping and scale the material writes it in (point 69)", () => {
    const material = "QUESTION\nSize the market: 7,258.4 INR million, or 11,49,307 units?";
    expect(cleanAck("Checking the Rs 726 crore market…", material)).not.toBeNull();
    expect(cleanAck("Checking the 1,149,307 units…", material)).not.toBeNull();
    expect(cleanAck("Checking the Rs 7,258 crore market…", material)).toBeNull();
  });
});

describe("round", () => {
  const ROUND = {
    question: "How big were capsule sales in Germany in 2024?",
    calls: [{ name: "search", args: { query: "German capsule sales 2024" } }],
    titles: ["Coffee capsules - Germany | Statista Market Forecast"],
    recent: ["Looking up German capsule sales…"],
  };

  it("at most 40 tokens in 1.5 s, given the calls, the pages and the recent lines", async () => {
    const s = scripted("Looking for 2024 capsule sales in Germany to size the market");
    const out = await voiceRound({ ...ROUND, call: s.call });
    expect(out.line).toBe("Looking for 2024 capsule sales in Germany to size the market");
    expect(s.calls[0]!.maxTokens).toBeLessThanOrEqual(40);
    expect(s.calls[0]!.timeoutMs).toBe(1_500);
    const user = String(s.calls[0]!.messages[1]!.content);
    expect(user).toContain("German capsule sales 2024");
    expect(user).toContain("Statista Market Forecast");
    expect(user).toContain("Looking up German capsule sales…");
  });

  it("too slow: gives up at 1.5 s and says nothing (the raw round line stands)", async () => {
    vi.useFakeTimers();
    const pending = voiceRound({ ...ROUND, call: slow(5_000).call });
    await vi.advanceTimersByTimeAsync(VOICE_TIMEOUT_MS.round + 1);
    await expect(pending).resolves.toEqual({
      line: null,
      call: null,
      dropped: { moment: "round", reason: "no reply in time", raw: "" },
    });
  });

  it("a failed call is no line; an unusable line keeps its cost", async () => {
    await expect(voiceRound({ ...ROUND, call: failing })).resolves.toMatchObject({
      line: null,
      call: null,
    });
    const out = await voiceRound({ ...ROUND, call: scripted("Running put_in_report").call });
    expect(out.line).toBeNull();
    expect(out.call).not.toBeNull();
    expect(out.dropped).toEqual({
      moment: "round",
      reason: "names an internal action",
      raw: "Running put_in_report",
    });
  });

  it("drops a line holding a record id (regression set 13 Nov, R5), with any hyphen", () => {
    const why: string[] = [];
    const id = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    const actions = `ACTIONS\n- read_file: {"id":"${id}","section":"Key numbers"}`;
    expect(
      cleanRoundLine(`Reading the Key numbers section of document ${id}`, actions, (r) =>
        why.push(r)
      )
    ).toBeNull();
    expect(why).toEqual(["an internal record id"]);
    expect(
      cleanRoundLine("Reading document 1a2b3c4d‑5e6f‑4a7b‑8c9d‑0e1f2a3b4c5d", actions)
    ).toBeNull();
    expect(cleanRoundLine("Reading the Key numbers section", actions)).toBe(
      "Reading the Key numbers section"
    );
  });

  it("drops internal action names and figures or names the actions lack; keeps ordinary words and long lines", () => {
    const actions = "ACTIONS\n- search: Statista German capsule sales 2024";
    expect(cleanRoundLine("Running place_on_canvas")).toBeNull();
    // Ordinary words stay: the search tool, a verified figure, a model of the market.
    expect(cleanRoundLine("Checking the verified figures in the model", actions)).toBe(
      "Checking the verified figures in the model"
    );
    const long =
      "Reading the Statista page on German capsule sales because the analyst asked about the size of the market";
    expect(cleanRoundLine(long, actions)).toBe(long);
    expect(cleanRoundLine('"Reading Statista for capsule sales…"', actions)).toBe(
      "Reading Statista for capsule sales"
    );
    expect(
      cleanRoundLine("<think>hmm</think>Comparing pod prices in France and Italy.", "France Italy")
    ).toBe("Comparing pod prices in France and Italy");
    // A line like a recent one is shown: repeating is the voice's taste, not a fault.
    expect(cleanRoundLine("Reading Statista for capsule sales", actions)).toBe(
      "Reading Statista for capsule sales"
    );
    expect(
      cleanRoundLine("Checking the €1.3 billion figure", "ACTIONS\n- search: pods")
    ).toBeNull();
    expect(cleanRoundLine("Checking 2024 capsule sales", "ACTIONS\n- search: sales 2024")).toBe(
      "Checking 2024 capsule sales"
    );
  });
});

describe("sofar", () => {
  // A fake run log, as code records it (sofarFact): two searches and a read.
  const FACTS = [
    sofarFact({
      kind: "search",
      text: "Searched German capsule sales 2024 · 6 results",
      detail: "German capsule sales 2024",
      count: 6,
    }),
    sofarFact({ kind: "read", text: "Read statista.com: Coffee capsules - Germany" }),
    sofarFact({
      kind: "search",
      text: "Searched Nestlé capsule share",
      detail: "Nestlé capsule share",
    }),
  ];
  const run = (content: string) =>
    voiceSofar({
      question: "How big is the German pod market?",
      facts: FACTS,
      sources: 7,
      call: scripted(content).call,
    });

  it("the facts are code's, one per line with an id, every empty field 'none'", () => {
    expect(FACTS).toEqual([
      'search: query "German capsule sales 2024"; results 6',
      "read: statista.com: Coffee capsules - Germany",
      'search: query "Nestlé capsule share"; results none',
    ]);
  });

  it("given the facts by id and the sources, never the time; 2.5 s; the line kept when its cited facts hold its names and numbers", async () => {
    const s = scripted(
      '{"line":"Found 6 results on German capsule sales 2024 and read Statista. Now searching Nestlé capsule share.","used":["f1","f2","f3"]}'
    );
    const out = await voiceSofar({
      question: "How big is the German pod market?",
      facts: FACTS,
      sources: 7,
      call: s.call,
    });
    expect(out).toMatchObject({
      line: "Found 6 results on German capsule sales 2024 and read Statista. Now searching Nestlé capsule share.",
      voiced: true,
    });
    expect(out.dropped).toBeUndefined();
    expect(s.calls[0]!.timeoutMs).toBe(2_500);
    expect(s.calls[0]!.json).toBe(true);
    const user = String(s.calls[0]!.messages[1]!.content);
    expect(user).toMatch(/^MOMENT: sofar/);
    expect(user).toContain(
      'THE FACTS (one per line, by id; newest last)\nf1 search: query "German capsule sales 2024"; results 6\n' +
        "f2 read: statista.com: Coffee capsules - Germany\n"
    );
    expect(user).toContain("f4 sources found: 7");
    expect(user).not.toMatch(/elapsed|seconds/);
  });

  it("an invented number is dropped, with why, and code's plain line is shown", async () => {
    const out = await run(
      '{"line":"Found the German pod market at 1.3 billion euros. Now checking shares.","used":["f1"]}'
    );
    expect(out).toMatchObject({
      line: "Searched twice, read 1 page so far.",
      voiced: false,
    });
    expect(out.dropped).toMatchObject({ moment: "sofar" });
    expect(out.dropped!.reason).toMatch(/number/);
    expect(out.dropped!.raw).toContain("1.3 billion");
  });

  it("an invented name, no cited fact or an id that does not exist: dropped", async () => {
    for (const [content, why] of [
      [
        '{"line":"Found figures from Euromonitor. Now reading more.","used":["f1","f2"]}',
        /Euromonitor/,
      ],
      ['{"line":"Found figures on capsule sales.","used":[]}', /cites no fact/],
      ['{"line":"Found figures on capsule sales.","used":["f9"]}', /does not exist/],
      ["Found figures on capsule sales.", /cites no fact/],
    ] as const) {
      const out = await run(content);
      expect(out.voiced).toBe(false);
      expect(out.line).toBe("Searched twice, read 1 page so far.");
      expect(out.dropped!.reason).toMatch(why);
    }
  });

  it("code's plain line counts searches and reads and never says a time (it never counts up)", () => {
    expect(plainSofar({ searches: 6, reads: 3 })).toBe("Searched 6 times, read 3 pages so far.");
    expect(plainSofar({ searches: 1, reads: 0 })).toBe("Searched once so far.");
    // Nothing done yet: nothing true to say, so no line (the strip keeps the one it has).
    expect(plainSofar({ searches: 0, reads: 0 })).toBe("");
  });

  it("an old Bench line that still holds {{time}} is not filled with a blank: the default line stands", async () => {
    const scope: ContentScope = {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([
        [
          "copy:voice.PLAIN_SOFAR",
          {
            searched_once: "looked once",
            searched_twice: "searched twice",
            searched_many: "searched {{count}} times",
            read_one: "read 1 page",
            read_many: "read {{count}} pages",
            line: "{{parts}}, {{time}}.",
          },
        ],
      ]),
      draftOf: "00000000-0000-4000-8000-000000000001",
    };
    await withContentScope(scope, async () => {
      expect(plainSofar({ searches: 1, reads: 1 })).toBe("Looked once, read 1 page so far.");
    });
  });

  it("too slow: gives up at 2.5 s; code's plain line is shown, the drop logged as no reply", async () => {
    vi.useFakeTimers();
    const pending = voiceSofar({
      question: "q",
      facts: FACTS,
      sources: 2,
      call: slow(5_000).call,
    });
    await vi.advanceTimersByTimeAsync(VOICE_TIMEOUT_MS.sofar + 1);
    await expect(pending).resolves.toEqual({
      line: "Searched twice, read 1 page so far.",
      voiced: false,
      call: null,
      dropped: { moment: "sofar", reason: "no reply in time", raw: "" },
    });
  });

  it('a year range is the years it names: "2023\u201124" passes when the log holds 2023 and 2024', () => {
    expect(
      cleanSofar(
        "Found sales figures for 2023\u201124. Now checking shares.",
        "Searched sales Germany 2023 2024"
      )
    ).toBe("Found sales figures for 2023\u201124. Now checking shares.");
    expect(
      cleanSofar("Found sales figures for 2023-24.", "Searched sales Germany 2023")
    ).toBeNull();
  });

  it("no figure the log does not hold; a line cut short is dropped; length is the character cap's", () => {
    expect(cleanSofar("Found six results. Reading two of them. Then the FT.", "")).toBe(
      "Found six results. Reading two of them. Then the FT."
    );
    expect(cleanSofar(`Found ${"results and ".repeat(40)}more.`, "")).toBeNull();
    expect(
      cleanSofar("Found the market at €1.3 billion. Reading more.", "LOG\n- 6 results")
    ).toBeNull();
    expect(cleanSofar("Found 6 results on capsule sales. Reading two.", "LOG\n- 6 results")).toBe(
      "Found 6 results on capsule sales. Reading two."
    );
  });
});

describe("answer: when code asks for a re-flow (needsReflow)", () => {
  it("table rows with raw pipes outside a well-formed table", () => {
    expect(
      needsReflow(
        "Pod prices by market:\n\nGermany | €4.20 | 2024 [S1.1]\nFrance | €3.90 | 2024 [S2.1]"
      )
    ).toBe(true);
  });

  it("unbalanced bold or backticks", () => {
    expect(
      needsReflow("The **largest supplier is Nestlé, with 38% of sales [S1.1].\n\nIt grew.")
    ).toBe(true);
    expect(needsReflow("Use the `RFI tab for the order sizes [F1.2].")).toBe(true);
  });

  it("a heading, list or table with no blank line before it", () => {
    expect(needsReflow("Sales rose 4% in 2024 [S1.1].\n## Outlook\nGrowth slows [S2.1].")).toBe(
      true
    );
    expect(
      needsReflow("Three drivers stand out:\n- price [S1.1]\n- reach [S2.1]\n- habit [S3.1]")
    ).toBe(true);
    expect(
      needsReflow(
        "Here are the figures:\n| Market | Sales |\n|---|---|\n| Germany | €1.3 billion [S1.1] |"
      )
    ).toBe(true);
  });

  it("a run-on like sales.China's", () => {
    expect(
      needsReflow("Germany led Europe on capsule sales.China's market grew 12% in 2024 [S2.1].")
    ).toBe(true);
  });

  it("a paragraph over ~900 characters with no break", () => {
    const sentence =
      "Capsule sales in Germany kept growing through 2024 as discounters widened their ranges [S1.1]. ";
    expect(needsReflow(sentence.repeat(11))).toBe(true);
  });

  it("a clean answer asks for nothing (and makes no call)", async () => {
    const clean = [
      "German capsule sales reached €1.3 billion in 2024, up 4% on 2023 [S1.1]. Nestlé leads with 38% [S2.1].",
      "",
      "| Brand | Share 2024 | Source |",
      "|---|---|---|",
      "| Nespresso | 38% | [S2.1] |",
      "| Tchibo | 21% | [S2.2] |",
      "| Lavazza | 9% | [S3.1] |",
      "",
      "What drives it:",
      "",
      "- Discounters such as Aldi widened their ranges [S4.1].",
      "- Compostable pods (per statista.com and www.ft.com) gained 1.5 points [S5.2].",
      "",
      "## Outlook",
      "",
      "Growth slows to about 2% a year in the U.S. and Europe [S6.1].",
    ].join("\n");
    expect(needsReflow(clean)).toBe(false);
    const s = scripted("anything");
    await expect(voiceAnswer({ markdown: clean, call: s.call })).resolves.toEqual({
      text: null,
      call: null,
      reason: "not needed",
    });
    expect(s.calls).toHaveLength(0);
  });
});

describe("answer: code keeps a re-flow only when it changed the layout (sameFacts)", () => {
  const before =
    "Capsule sales reached €1.3 billion in 2024 [S1.1]. France followed with €0.9 billion [S2.1, S3].China grew 12% [S4.2].";
  const reflowed =
    "Capsule sales reached €1.3 billion in 2024 [S1.1].\n\n- France followed with €0.9 billion [S2.1, S3].\n- China grew 12% [S4.2].";

  it("accepts a pure re-flow, in any citation form", () => {
    expect(sameFacts(before, reflowed)).toBe(true);
    expect(sameFacts(before, reflowed.replace("[S4.2]", "(S4.2)"))).toBe(true);
  });

  it("rejects a dropped citation", () => {
    expect(sameFacts(before, reflowed.replace(" [S4.2]", ""))).toBe(false);
  });

  it("rejects a changed figure", () => {
    expect(sameFacts(before, reflowed.replace("12%", "13%"))).toBe(false);
    expect(sameFacts(before, reflowed.replace("€0.9", "€0.8"))).toBe(false);
  });

  it("rejects a text 20% shorter", () => {
    const long =
      "Capsule sales in Germany reached €1.3 billion in 2024, the highest level the market has ever seen [S1.1]. " +
      "France followed with €0.9 billion, still well behind its larger neighbour [S2.1].";
    const cut =
      "Capsule sales in Germany reached €1.3 billion in 2024 [S1.1]. " +
      "France followed with €0.9 billion, well behind [S2.1].";
    expect(sameFacts(long, cut)).toBe(false);
  });
});

describe("answer: the voice's re-flow", () => {
  const broken =
    "Pod prices by market:\nMarket | Price | Year\nGermany | €4.20 | 2024 [S1.1]\nFrance | €3.90 | 2024 [S2.1]\nPrices rose in both.Italy did not report [S3.1].";
  const fixed =
    "Pod prices by market:\n\n| Market | Price | Year |\n|---|---|---|\n| Germany | €4.20 | 2024 [S1.1] |\n| France | €3.90 | 2024 [S2.1] |\n\nPrices rose in both. Italy did not report [S3.1].";

  it("re-flows a broken answer with the format brief, in 6 s, and keeps it when the facts are the same", async () => {
    expect(needsReflow(broken)).toBe(true);
    const s = scripted("```markdown\n" + fixed + "\n```");
    const out = await voiceAnswer({ markdown: broken, call: s.call });
    expect(out.text).toBe(fixed);
    expect(s.calls[0]!.timeoutMs).toBe(6_000);
    expect(s.calls[0]!.messages[0]!.content).toBe(voiceBrief("answer"));
    expect(String(s.calls[0]!.messages[1]!.content)).toContain(broken);
  });

  it("writes every citation form as the bracket form the chat reads", async () => {
    const out = await voiceAnswer({
      markdown: broken,
      call: scripted(fixed.replace("[S3.1]", "【S3.1】")).call,
    });
    expect(out.text).toBe(fixed);
  });

  it("the original stands when the voice drops a citation, fails or is too slow", async () => {
    const dropped = await voiceAnswer({
      markdown: broken,
      call: scripted(fixed.replace(" [S3.1]", "")).call,
    });
    expect(dropped.text).toBeNull();
    expect(dropped.call).not.toBeNull();
    // Why it was not kept, for the re-flow's log line.
    expect(dropped.reason).toBe("not the same citations, figures and length");
    expect(dropped.dropped).toMatchObject({ moment: "answer", reason: dropped.reason });
    await expect(voiceAnswer({ markdown: broken, call: failing })).resolves.toMatchObject({
      text: null,
      call: null,
      reason: "no reply in time",
    });
    vi.useFakeTimers();
    const pending = voiceAnswer({ markdown: broken, call: slow(9_000, fixed).call });
    await vi.advanceTimersByTimeAsync(VOICE_TIMEOUT_MS.answer + 1);
    await expect(pending).resolves.toMatchObject({ text: null, call: null });
  });
});

describe("outcome", () => {
  const facts: OutcomeFacts = {
    kind: "file made",
    what: "spreadsheet",
    counts: { "figures not traced to a source": 2 },
    cents: 13,
    unresolved: [
      "not traced: Revenue FY25 (sheet P&L, C12)",
      "not traced: EBITDA FY25 (sheet P&L, C14)",
    ],
    line: "Made. 2 figures couldn't be traced to a source: Revenue FY25 (sheet P&L, C12); EBITDA FY25 (sheet P&L, C14).",
  };

  it("says how it turned out in plain words, from the facts", async () => {
    const s = scripted(
      "Your spreadsheet is ready. 2 figures, Revenue FY25 and EBITDA FY25 on the P&L sheet, couldn't be traced to a source."
    );
    const out = await voiceOutcome({ facts, call: s.call });
    expect(out.voiced).toBe(true);
    expect(out.line).toMatch(/^Your spreadsheet is ready/);
    expect(s.calls[0]!.timeoutMs).toBe(2_500);
    const user = String(s.calls[0]!.messages[1]!.content);
    expect(user).toContain("KIND\nfile made");
    expect(user).toContain("CHARGED\n13¢");
    expect(user).toContain("Revenue FY25 (sheet P&L, C12)");
  });

  it("code's line stands when the voice is slow, fails, drops a count, adds a figure or claims a clean file", async () => {
    vi.useFakeTimers();
    const pending = voiceOutcome({ facts, call: slow(5_000, "Ready.").call });
    await vi.advanceTimersByTimeAsync(VOICE_TIMEOUT_MS.outcome + 1);
    await expect(pending).resolves.toMatchObject({ line: facts.line, voiced: false });
    vi.useRealTimers();
    for (const text of [
      "Your spreadsheet is ready, with a few figures to check.",
      "Your spreadsheet is ready. 2 figures couldn't be traced; it cost 15¢.",
      "Your spreadsheet is ready and every figure checks out. 2 were left aside.",
    ]) {
      const out = await voiceOutcome({ facts, call: scripted(text).call });
      expect(out).toMatchObject({ line: facts.line, voiced: false });
    }
    await expect(voiceOutcome({ facts, call: failing })).resolves.toMatchObject({
      line: facts.line,
      voiced: false,
    });
  });
});

describe("the brief is the chat kit", () => {
  it("a comms moment reads the character, the role and its own paragraph only; the answer reads the character, the role and the format skill", () => {
    const voice = characterBrief("voice");
    expect(voiceBrief("round")).toBe(
      `${voice}\n\n${CHAT_KIT.role.body}\n\n${CHAT_KIT.moments.round}`
    );
    expect(voiceBrief("round")).toMatch(/\n\nround: /);
    for (const other of ["check:", "start:", "sofar:", "outcome:"])
      expect(voiceBrief("round")).not.toContain(other);
    expect(voiceBrief("answer")).toBe(
      `${voice}\n\n${CHAT_KIT.role.body}\n\n${CHAT_KIT.format.body}`
    );
    expect(voiceBrief("answer")).not.toContain("round:");
  });

  it("the character is loaded once into every moment's brief, not copied into the skills", () => {
    for (const m of ["start", "round", "sofar", "answer", "outcome"] as const) {
      const brief = voiceBrief(m);
      expect(brief.split("You are Moe, a seasoned research analyst").length - 1).toBe(1);
      expect(brief).toContain("## How you sound");
      expect(brief).not.toContain("## What stays hard");
    }
    expect(CHAT_KIT.role.body).not.toContain("seasoned research analyst");
    expect(CHAT_KIT.comms.body).not.toContain("seasoned research analyst");
  });
});

describe("a dropped line is logged without the analyst's words", () => {
  it("logs the moment, a reason with its quoted name taken out, and the line's length only", () => {
    const info = vi.fn();
    logVoiceDrop(
      { info },
      {
        moment: "start",
        reason: 'names "Acme Q3 board pack", which the material does not',
        raw: "Reading Acme's board pack and searching online for coffee market size.",
      },
      { runId: "r1" }
    );
    expect(info).toHaveBeenCalledWith(
      {
        runId: "r1",
        moment: "start",
        reason: 'names "…", which the material does not',
        rawChars: 70,
      },
      "moe: voice dropped"
    );
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/Acme|coffee/);
    logVoiceDrop({ info }, undefined);
    expect(info).toHaveBeenCalledTimes(1);
  });
});

describe("every dropped line says why (logged as moe: voice dropped)", () => {
  it("outcome: a line that drops a count; code's line shows", async () => {
    const out = await voiceOutcome({
      facts: {
        kind: "file made",
        what: "slides",
        counts: { "slides made": 12 },
        line: "12 slides made.",
      },
      call: scripted("Your slides are made.").call,
    });
    expect(out).toMatchObject({ line: "12 slides made.", voiced: false });
    expect(out.dropped).toEqual({
      moment: "outcome",
      reason: "drops the count 12",
      raw: "Your slides are made.",
    });
  });
});

describe("19 Oct fixes: plain one-line moments", () => {
  const facts = {
    kind: "file made" as const,
    what: "spreadsheet",
    cents: null,
    line: "Made.",
  };

  it("outcome: markdown, echoed labels, charge talk with nothing charged and the word code all fall back to code's line", async () => {
    for (const echoed of [
      '**Outcome** - **File made**: A spreadsheet was created. - **Charges**: None. - **Code line**: "Made.',
      "**Outcome** - The file was created as a spreadsheet. - No charges were applied.",
      "Outcome: the spreadsheet is ready.",
      "KIND file made. The spreadsheet is ready.",
      "Your spreadsheet is ready and nothing was charged.",
      "The spreadsheet was made, as code's line says.",
    ]) {
      const out = await voiceOutcome({ facts, call: scripted(echoed).call });
      expect(out, echoed).toMatchObject({ line: "Made.", voiced: false });
      expect(out.dropped?.moment).toBe("outcome");
    }
    const ok = await voiceOutcome({ facts, call: scripted("Your spreadsheet is ready.").call });
    expect(ok).toMatchObject({ line: "Your spreadsheet is ready.", voiced: true });
  });

  it("outcome: money is said when a real amount was charged", async () => {
    const out = await voiceOutcome({
      facts: { ...facts, cents: 40, line: "Made for 40¢." },
      call: scripted("Your spreadsheet is ready, and it cost 40¢.").call,
    });
    expect(out.voiced).toBe(true);
  });

  it("the outcome brief asks for plain sentences and money only when real", () => {
    const brief = voiceBrief("outcome").replace(/\s+/g, " ");
    expect(brief).toContain("one or two plain sentences");
    expect(brief).toContain("no headings, labels, lists or markdown");
    expect(brief).toContain("Money only when CHARGED is a real amount");
  });
});

describe("internal reference ids never reach the analyst", () => {
  it("strips fact ids, citation tags and document links from a line", () => {
    expect(
      cleanSofar(
        "Found growth projections (f2,f15), competitor share data (f3), and recent Atlas Copco financials (f17,f18,f19). Now checking shares.",
        ""
      )
    ).toBe(
      "Found growth projections, competitor share data, and recent Atlas Copco financials. Now checking shares."
    );
    expect(stripRefIds("Read the file [S3] and [S4, B1] and f12 and document://abc-123 too.")).toBe(
      "Read the file and and and too."
    );
    expect(stripRefIds("Amazon S3 has 2 buckets (about 5 of them).")).toBe(
      "Amazon S3 has 2 buckets (about 5 of them)."
    );
  });

  it("a bare source id the round named is taken out; real words and tickers stay (walk 11 Nov)", () => {
    const calls = [{ name: "read", args: { source: "S6", focus: "2024 business-area revenues" } }];
    expect(callIds(calls)).toEqual(["S6"]);
    expect(
      cleanRoundLine(
        "Reading S6 quarterly report to extract 2024 business-area revenues…",
        'QUESTION\n2024 revenue\n\nACTIONS\n- read: {"source":"S6"}',
        undefined,
        { titles: [], given: "" },
        callIds(calls)
      )
    ).toBe("Reading the quarterly report to extract 2024 business-area revenues");
    expect(stripRefIds("Reading S6 to extract the segment table.", ["S6"])).toBe(
      "Reading the source to extract the segment table."
    );
    expect(stripRefIds("Comparing figures from S6 and S7.", ["S6", "S7"])).toBe(
      "Comparing figures from the sources."
    );
    expect(stripRefIds("Checking the S6 segment table", ["S6"])).toBe("Checking the segment table");
    // Not an id the round named, or a word in its own right: kept.
    expect(stripRefIds("Amazon S3 has 2 buckets.", ["S6"])).toBe("Amazon S3 has 2 buckets.");
    expect(stripRefIds("Samsung Galaxy S6 sales and the C3.ai filing", ["S7", "C3"])).toBe(
      "Samsung Galaxy S6 sales and the C3.ai filing"
    );
    expect(stripRefIds("Reading S60 and S6.2 of the report", ["S6"])).toBe(
      "Reading S60 and S6.2 of the report"
    );
  });

  it("the round line is cleaned the same way", () => {
    expect(cleanRoundLine("Reading the Atlas Copco report (f4)", "read Atlas Copco report")).toBe(
      "Reading the Atlas Copco report"
    );
  });
});

describe("the simpledoc is never called a report on a progress line (walk 11 Nov)", () => {
  it("a round line that calls the simpledoc a report is dropped; an annual report the round reads is kept", () => {
    const given =
      "QUESTION\nSize the market and put it into the simpledoc\n\nACTIONS\n- put_in_simpledoc: {}";
    expect(
      cleanRoundLine("Adding this to the report", given, undefined, { titles: [], given })
    ).toBeNull();
    expect(
      cleanRoundLine("Putting this into the simpledoc", given, undefined, { titles: [], given })
    ).toBe("Putting this into the simpledoc");
    const reading =
      'QUESTION\nWhat did Atlas Copco disclose?\n\nACTIONS\n- read: {"source":"S3"}\n\nPAGES\n- Atlas Copco annual report 2024';
    expect(
      cleanRoundLine("Reading Atlas Copco's annual report", reading, undefined, {
        titles: [],
        given: reading,
      })
    ).toBe("Reading Atlas Copco's annual report");
  });

  it("a so-far line that calls it a report is dropped", () => {
    expect(
      cleanSofar("Searched 4 times and filed two parts into the report.", "search: query x")
    ).toBeNull();
  });

  it("the voice is shown put_in_report as the simpledoc's action, never the word report", async () => {
    const s = scripted("Filing the sizing into the simpledoc");
    await voiceRound({
      question: "Size it and put it in the simpledoc",
      calls: [{ name: "put_in_report", args: { answer: "this" } }],
      titles: [],
      recent: [],
      call: s.call,
    });
    const user = String(s.calls[0]!.messages.at(-1)!.content);
    expect(user).toContain("- put_in_simpledoc:");
    expect(user).not.toMatch(/\breport\b|put_in_report/);
  });
});
