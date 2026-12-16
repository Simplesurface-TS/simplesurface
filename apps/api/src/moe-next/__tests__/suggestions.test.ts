/**
 * Suggestion chips (moe-next/suggestions.ts and voice.ts voiceChips): the wording loads apart from the chat's, the
 * context a place is given and its caps, the basis, the repair of what the model wrote, and the call. The model call
 * is scripted; no paid call, no database.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";
import { skillsRoot } from "../../document-agents/skills.js";
import { CHAT_KIT, characterBrief } from "../chat-kit.js";
import {
  CHIP_TEXT_MAX,
  CONTEXT_MAX_CHARS,
  cleanFill,
  cleanText,
  HOME_SCAN_MAX,
  HOME_WORKSPACES,
  homeBasis,
  homeContext,
  kindMix,
  kindOf,
  parseChips,
  pickHomeWorkspaces,
  readSuggestionsSkill,
  repairChips,
  suggestionParts,
  suggestionsBrief,
  SUGGESTIONS_TIMEOUT_MS,
  workspaceBasis,
  workspaceContext,
  workspaceIsEmpty,
  NO_FILES,
  type HomeFacts,
  type WorkspaceBasisFacts,
  type WorkspaceFacts,
} from "../suggestions.js";
import { voiceBrief, voiceChips } from "../voice.js";

const reply = (content: string, model: CallResult["model"] = "deepseek-v4-flash"): CallResult => ({
  message: { role: "assistant", content },
  finish: "stop",
  host: "together",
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

const GOOD = JSON.stringify({
  chips: [
    {
      kind: "compare",
      text: "Own-label pod prices at Aldi and Lidl",
      fill: "Compare own-label coffee pod prices at Aldi and Lidl in Germany in 2026.",
    },
    {
      kind: "slides",
      text: "Six slides on the German pod market",
      fill: "Make six slides on the German coffee pod market from what we found.",
    },
    {
      kind: "sources",
      text: "Check the Nespresso share figure",
      fill: "Check the sources behind the 40% Nespresso share in Germany.",
    },
  ],
});

const WS: WorkspaceFacts = {
  workspaceId: "11111111-1111-4111-8111-111111111111",
  name: "Coffee pods",
  answer: {
    id: "22222222-2222-4222-8222-222222222222",
    runTitle: "German pod market",
    question: "How big is the German pod market?",
    text: "The German coffee pod market was €1.3 billion in 2024 [S1.1]. Next, compare own-label prices.",
    next: ["Who sells most pods in Germany?"],
  },
  documents: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      title: "Pod market brief",
      firstLine: "Germany leads Europe in pods.",
    },
  ],
  files: [{ id: "44444444-4444-4444-8444-444444444444", name: "Supplier RFI responses.docx" }],
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("the suggestions wording", () => {
  it("loads from its own skill file, with a shared part and one paragraph per place", () => {
    const parts = readSuggestionsSkill(skillsRoot()!);
    expect(parts.shared).toContain("explore");
    expect(parts.shared).toContain('{"chips"');
    expect(parts.workspace).toMatch(/^workspace: /);
    expect(parts.home).toMatch(/^home: /);
    expect(parts.workspace).not.toContain("home:");
    expect(parts.home).not.toContain("workspace:");
  });

  it("a place's brief is the suggestions skill alone (22 Oct): not Moe's character or the chat's role", () => {
    const brief = suggestionsBrief("workspace");
    const parts = readSuggestionsSkill(skillsRoot()!);
    expect(brief).toBe(`${parts.shared}\n\n${parts.workspace}`);
    expect(brief).not.toContain(characterBrief("voice"));
    expect(brief).not.toContain(CHAT_KIT.role.body);
    expect(suggestionsBrief("home")).not.toContain(characterBrief("voice"));
    expect(brief).toContain("workspace: ");
    expect(brief).not.toContain("home: ");
    expect(suggestionsBrief("home")).toContain("home: ");
  });

  it("is not part of the chat's moments", () => {
    expect(voiceBrief("outcome")).not.toContain('{"chips"');
    expect(Object.keys(CHAT_KIT.moments)).not.toContain("workspace");
    expect(Object.keys(CHAT_KIT.moments)).not.toContain("home");
  });

  it("a file without a place's paragraph throws", () => {
    expect(() => suggestionParts("Shared.\n\nworkspace: only this")).toThrow(/home/);
    expect(() => readSuggestionsSkill("/no/such/root")).toThrow(/No /);
  });
});

describe("the workspace context", () => {
  it("names the workspace, the latest answer, what was shown for it, documents and files, in that order", () => {
    const c = workspaceContext(WS)!;
    expect(c).toContain("THE WORKSPACE\nCoffee pods");
    expect(c).toContain("THE LATEST ANSWER (German pod market)");
    expect(c).toContain("Q: How big is the German pod market?");
    expect(c).toContain("€1.3 billion");
    expect(c).toContain("NEXT QUESTIONS SHOWN FOR IT\n- Who sells most pods in Germany?");
    expect(c).toContain('- "Pod market brief": Germany leads Europe in pods.');
    expect(c).toContain('FILES (newest first)\n- "Supplier RFI responses.docx"');
    expect(c.indexOf("THE LATEST ANSWER")).toBeLessThan(c.indexOf("DOCUMENTS"));
    expect(c.indexOf("DOCUMENTS")).toBeLessThan(c.indexOf("FILES"));
  });

  it("a name alone is not context: first visit", () => {
    expect(workspaceContext({ ...WS, answer: null, documents: [], files: [] })).toBeNull();
    expect(workspaceContext({ ...WS, answer: null, documents: [] })).not.toBeNull();
  });

  it("is capped at about 1,500 tokens, keeping the newest and saying how many were left", () => {
    const long = "x".repeat(20_000);
    const many = Array.from({ length: 200 }, (_, i) => ({
      id: `d${i}`,
      title: `Document ${i} ${"t".repeat(100)}`,
      firstLine: "y".repeat(400),
    }));
    const files = Array.from({ length: 200 }, (_, i) => ({ id: `f${i}`, name: `File ${i}.pdf` }));
    const c = workspaceContext({
      ...WS,
      answer: { ...WS.answer!, text: long, question: long, next: Array(10).fill("q?") },
      documents: many,
      files,
    })!;
    expect(c.length).toBeLessThanOrEqual(CONTEXT_MAX_CHARS);
    expect(c).toContain("[...]");
    expect(c).toContain('"Document 0 ');
    expect(c).not.toContain('"Document 199 ');
    expect(c).toMatch(/- … and \d+ more/);
    expect(c).toContain('"File 0.pdf"');
  });
});

describe("the home context", () => {
  const HOME: HomeFacts = {
    workspaces: [
      { id: "a", name: "Coffee pods", answer: { id: "m1", title: "German pod market" } },
      { id: "b", name: "Heat pumps", answer: null },
    ],
  };

  it("lists the recent workspaces newest first, each with a label, and gives the labels' ids", () => {
    expect(homeContext(HOME)).toEqual({
      text:
        "RECENT WORKSPACES (newest first)\n" +
        '- W1 "Coffee pods": latest answer "German pod market"\n' +
        '- W2 "Heat pumps": no answer yet',
      workspaces: [
        { label: "W1", id: "a" },
        { label: "W2", id: "b" },
      ],
    });
  });

  it("labels only the workspaces it lists, in order, so W2 is always the second line", () => {
    const c = homeContext({
      workspaces: [
        { id: "a", name: "Coffee pods", answer: { id: "m1", title: "German pod market" } },
        { id: "u", name: "Untitled", answer: null },
        { id: "b", name: "Heat pumps", answer: null },
      ],
    })!;
    expect(c.workspaces).toEqual([
      { label: "W1", id: "a" },
      { label: "W2", id: "b" },
    ]);
    expect(c.text).toContain('- W2 "Heat pumps"');
  });

  it("leaves out bench eval workspaces, so they don't feed Home chips", () => {
    const c = homeContext({
      workspaces: [
        {
          id: "eval",
          name: "bench golden-conversations 4",
          answer: { id: "m0", title: "A graded turn" },
        },
        { id: "a", name: "Coffee pods", answer: { id: "m1", title: "German pod market" } },
      ],
    })!;
    expect(c.workspaces.map((w) => w.id)).toEqual(["a"]);
    expect(c.text).not.toContain("bench golden");
  });

  it("no workspaces, or none with an answer: first visit", () => {
    expect(homeContext({ workspaces: [] })).toBeNull();
    expect(homeContext({ workspaces: [{ id: "b", name: "Heat pumps", answer: null }] })).toBeNull();
  });

  it("reads the last three workspaces by default, or the limit given", () => {
    const ws = Array.from({ length: 8 }, (_, i) => ({
      id: `w${i}`,
      name: `Subject number ${i}`,
      answer: { id: `m${i}`, title: `Title ${i}` },
    }));
    expect(HOME_WORKSPACES).toBe(3);
    const c = homeContext({ workspaces: ws })!;
    expect(c.text).toContain('"Subject number 2"');
    expect(c.text).not.toContain('"Subject number 3"');
    expect(c.workspaces.map((w) => w.id)).toEqual(["w0", "w1", "w2"]);
    expect(homeContext({ workspaces: ws }, 5)!.workspaces).toHaveLength(5);
  });
});

describe("the basis", () => {
  const BASIS: WorkspaceBasisFacts = {
    workspaceId: WS.workspaceId,
    answerId: WS.answer!.id,
    documents: { count: 1, latest: "2026-10-20T10:00:00.000Z", ids: "d-digest-1" },
    files: { count: 1, latest: "2026-10-19T10:00:00.000Z", ids: "f-digest-1" },
  };

  it("is made from cheap metadata only: no titles, text, first lines or shown questions in it", () => {
    // The type has no room for them; the same metadata gives the same basis.
    expect(workspaceBasis({ ...BASIS })).toBe(workspaceBasis(BASIS));
    expect(Object.keys(BASIS).sort()).toEqual(["answerId", "documents", "files", "workspaceId"]);
  });

  it("changes when an answer finishes, or a document or file is added or swapped", () => {
    const a = workspaceBasis(BASIS);
    expect(workspaceBasis({ ...BASIS, answerId: "new-answer" })).not.toBe(a);
    expect(
      workspaceBasis({
        ...BASIS,
        documents: { count: 2, latest: "2026-10-21T10:00:00.000Z", ids: "d-digest-2" },
      })
    ).not.toBe(a);
    expect(workspaceBasis({ ...BASIS, files: { ...BASIS.files, count: 2 } })).not.toBe(a);
    // A delete and an add at once: same count, same newest time, other ids.
    expect(workspaceBasis({ ...BASIS, files: { ...BASIS.files, ids: "f-digest-2" } })).not.toBe(a);
    expect(workspaceBasis({ ...BASIS, workspaceId: "other" })).not.toBe(a);
  });

  it("an empty workspace (no answer, document or file) is a first visit", () => {
    expect(
      workspaceIsEmpty({ ...BASIS, answerId: null, documents: NO_FILES, files: NO_FILES })
    ).toBe(true);
    expect(workspaceIsEmpty({ ...BASIS, answerId: null, documents: NO_FILES })).toBe(false);
  });

  it("home: made from the workspace list alone; any new activity changes it, a rename or a new order does not", () => {
    const one = [
      { id: "a", name: "A", lastActivityAt: "2026-10-20T10:00:00.000Z" },
      { id: "b", name: "B", lastActivityAt: "2026-10-19T10:00:00.000Z" },
    ];
    const b = homeBasis(one);
    expect(homeBasis([...one].reverse())).toBe(b);
    expect(homeBasis([{ ...one[0]!, name: "Renamed" }, one[1]!])).toBe(b);
    // A Moe message or a document saved in one of them.
    expect(
      homeBasis([one[0]!, { ...one[1]!, lastActivityAt: "2026-10-21T10:00:00.000Z" }])
    ).not.toBe(b);
    expect(homeBasis(one.slice(0, 1))).not.toBe(b);
    // How many Home lists is part of it (the bench can change it).
    expect(homeBasis(one, 2)).not.toBe(b);
  });
});

describe("repairing the model's reply", () => {
  it("parses {chips}, a bare list, fenced JSON and reasoning; nothing from prose", () => {
    expect(parseChips(GOOD)).toHaveLength(3);
    expect(parseChips("```json\n" + GOOD + "\n```")).toHaveLength(3);
    expect(parseChips("<think>{not json}</think>" + GOOD)).toHaveLength(3);
    expect(parseChips('[{"kind":"explore","text":"a","fill":"b"}]')).toHaveLength(1);
    expect(parseChips("Sorry, I can't.")).toEqual([]);
    expect(parseChips('{"chips": "three"}')).toEqual([]);
    expect(parseChips(null)).toEqual([]);
  });

  it("a kind outside the six is read from the words; known aliases are mapped", () => {
    expect(kindOf("Deck", "")).toBe("slides");
    expect(kindOf("excel", "")).toBe("spreadsheet");
    expect(kindOf("report", "")).toBe("document");
    expect(kindOf("SOURCES", "")).toBe("sources");
    expect(kindOf("banana", "Build a workbook of prices")).toBe("spreadsheet");
    expect(kindOf(42, "Compare Aldi and Lidl")).toBe("compare");
    expect(kindOf(undefined, "What drives pod prices?")).toBe("explore");
  });

  it("labels lose a kind in front and quotes, take sentence case, and are cut to 60 at a word", () => {
    expect(cleanText("Compare · own-label prices")).toBe("Own-label prices");
    expect(cleanText("Slides: six on the pod market")).toBe("Six on the pod market");
    expect(cleanText('"who leads in Italy?"')).toBe("Who leads in Italy?");
    const long = cleanText(
      "A very long label about the German coffee pod market and its own-label prices at Aldi"
    );
    expect(long.length).toBeLessThanOrEqual(CHIP_TEXT_MAX);
    expect(long.endsWith("…")).toBe(true);
    expect(long).not.toMatch(/\s…$/);
  });

  it("N5: a label never passes 60, even when its first letter upper-cases to two, and never splits an emoji", () => {
    const sharp = cleanText(`ß${"a".repeat(80)}`);
    expect(sharp.startsWith("SS")).toBe(true);
    expect(sharp.length).toBeLessThanOrEqual(CHIP_TEXT_MAX);
    const emoji = cleanText(`${"x".repeat(58)}😀😀😀`);
    expect(emoji.length).toBeLessThanOrEqual(CHIP_TEXT_MAX);
    expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(emoji).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    const fill = cleanFill(`ß ${"word ".repeat(200)}`);
    expect(fill.length).toBeLessThanOrEqual(500);
  });

  it("drops bad items, repeats and anything shown; at most three; a missing label comes from the message", () => {
    const chips = repairChips(
      [
        "not an object",
        { kind: "explore", text: "", fill: "" },
        { kind: "explore", text: "Who sells most pods in Germany?", fill: "Who sells most pods?" },
        {
          kind: "bogus",
          text: "Pod prices in France",
          fill: "What do pods cost in France in 2026?",
        },
        { kind: "explore", text: "pod prices in France", fill: "Again?" },
        { kind: "document", fill: "Write a two-page brief on the German pod market." },
        { kind: "compare", text: "Aldi against Lidl", fill: "Compare Aldi and Lidl pod prices." },
        { kind: "explore", text: "A fourth", fill: "A fourth one." },
      ],
      ["Who sells most pods in Germany?"]
    );
    expect(chips).toEqual([
      {
        kind: "explore",
        text: "Pod prices in France",
        fill: "What do pods cost in France in 2026?",
      },
      {
        kind: "document",
        text: "Write a two-page brief on the German pod market.",
        fill: "Write a two-page brief on the German pod market.",
      },
      { kind: "compare", text: "Aldi against Lidl", fill: "Compare Aldi and Lidl pod prices." },
    ]);
  });

  it("more than three usable chips: the three that cover the most kinds, in the model's order", () => {
    const chip = (kind: string, n: number) => ({ kind, text: `Chip ${n}`, fill: `Message ${n}?` });
    const picked = repairChips(
      [
        chip("explore", 1),
        chip("explore", 2),
        chip("explore", 3),
        chip("slides", 4),
        chip("compare", 5),
      ],
      []
    );
    expect(picked.map((c) => [c.kind, c.text])).toEqual([
      ["explore", "Chip 1"],
      ["slides", "Chip 4"],
      ["compare", "Chip 5"],
    ]);
    // Only one kind on offer beyond the first: the rest is filled in order.
    const two = repairChips(
      [chip("explore", 1), chip("explore", 2), chip("explore", 3), chip("sources", 4)],
      []
    );
    expect(two.map((c) => c.text)).toEqual(["Chip 1", "Chip 2", "Chip 4"]);
    // A set is never refused for its mix: three of a kind stay three.
    expect(
      repairChips([chip("explore", 1), chip("explore", 2), chip("explore", 3)], [])
    ).toHaveLength(3);
    expect(kindMix(two)).toBe(2);
  });

  it("fewer than three usable chips stay fewer: the caller shows the fixed sets", () => {
    expect(repairChips([{ kind: "explore", text: "One", fill: "One?" }], [])).toHaveLength(1);
  });
});

describe("Home's chips about a recent workspace (22 Oct)", () => {
  const LABELS = [
    { label: "W1", id: "11111111-1111-4111-8111-111111111111" },
    { label: "W2", id: "22222222-2222-4222-8222-222222222222" },
  ];
  const home = (raw: unknown[], shown: string[] = []) =>
    repairChips(raw, shown, undefined, 3, [], ["Atlas Copco vs Siemens Energy"], LABELS);

  it("a chip naming a listed label carries that workspace's id; the model never writes the id", () => {
    const chips = home([
      {
        kind: "continue",
        text: "Continue research on Atlas Copco vs Siemens Energy",
        fill: "Continue the Atlas Copco and Siemens Energy comparison with their 2026 order books.",
        workspace: "W1",
      },
      {
        kind: "slides",
        text: "Create a PPTX from your heat pump research",
        fill: "Make a 10-slide PPTX from the heat pump research, for a board.",
        workspace: "w2",
      },
      { kind: "explore", text: "Coffee prices this year", fill: "What drives coffee prices?" },
    ]);
    expect(chips.map((c) => c.workspaceId ?? null)).toEqual([LABELS[0]!.id, LABELS[1]!.id, null]);
    expect(chips[0]!.kind).toBe("continue");
  });

  it("a label the context did not list leaves the chip out; outside Home a label is never honoured", () => {
    const chip = {
      kind: "continue",
      text: "Continue research on X",
      fill: "Go on.",
      workspace: "W7",
    };
    expect(home([chip])).toEqual([]);
    expect(home([{ ...chip, workspace: LABELS[0]!.id }])).toEqual([]);
    expect(repairChips([{ ...chip, workspace: "W1" }], [])).toEqual([]);
    expect(home([{ ...chip, workspace: "none" }])[0]).not.toHaveProperty("workspaceId");
  });

  it("a different action on the same workspace is not a repeat; the same words are", () => {
    const shown = ["Continue research on Atlas Copco vs Siemens Energy"];
    const chips = home(
      [
        { kind: "continue", text: shown[0]!, fill: "Again.", workspace: "W1" },
        {
          kind: "slides",
          text: "Create a PPTX from your Atlas Copco vs Siemens Energy research",
          fill: "Make a PPTX from the Atlas Copco vs Siemens Energy research.",
          workspace: "W1",
        },
      ],
      shown
    );
    expect(chips.map((c) => c.kind)).toEqual(["slides"]);
  });
});

describe("kinds", () => {
  it("reads continue and the file extensions", () => {
    expect(kindOf("continue", "")).toBe("continue");
    expect(kindOf(undefined, "Continue research on coffee")).toBe("continue");
    expect(kindOf(undefined, "Create a PPTX from your coffee research")).toBe("slides");
    expect(kindOf(undefined, "Build an XLSX model of pod prices")).toBe("spreadsheet");
    expect(kindOf(undefined, "Turn it into a DOCX brief")).toBe("document");
  });
});

describe("voiceChips (the call)", () => {
  it("asks the voice's fast model with the place's brief, its material and what was shown", async () => {
    vi.stubEnv("MOE_VOICE", "");
    vi.stubEnv("VOICE_PROVIDER", "");
    const s = scripted(GOOD);
    const out = await voiceChips({
      where: "workspace",
      context: workspaceContext(WS)!,
      shown: ["Who sells most pods in Germany?"],
      today: new Date("2026-10-21T00:00:00Z"),
      call: s.call,
    });
    expect(out.chips).toHaveLength(3);
    expect(out.chips.map((c) => c.kind)).toEqual(["compare", "slides", "sources"]);
    expect(out.call?.usd).toBe(0.0002);
    const o = s.calls[0]!;
    expect(o.model).toBe("deepseek-v4-flash");
    expect(o.json).toBe(true);
    expect(o.lane).toBe("narration");
    expect(o.timeoutMs).toBe(SUGGESTIONS_TIMEOUT_MS);
    expect(o.hostBody?.together).toMatchObject({ reasoning: { enabled: false } });
    expect(o.messages[0]!.content).toBe(suggestionsBrief("workspace"));
    const user = String(o.messages[1]!.content);
    expect(
      user.startsWith("MOMENT: workspace\n\nTODAY\n2026-10-21\n\nTHE WORKSPACE\nCoffee pods")
    ).toBe(true);
    expect(user).toContain("SHOWN ALREADY\n- Who sells most pods in Germany?");
  });

  it("an unusable reply gives no chips, keeps the call (to account for it) and says why", async () => {
    const s = scripted('{"chips":[{"kind":"explore","text":"Only one","fill":"Only one?"}]}');
    const out = await voiceChips({
      where: "home",
      context: "RECENT WORK",
      shown: [],
      call: s.call,
    });
    expect(out.chips).toEqual([]);
    expect(out.call).not.toBeNull();
    expect(out.dropped).toMatchObject({ moment: "home", reason: "1 usable chips of 1 written" });
  });

  it("too slow: gives up at its time limit with no call", async () => {
    vi.useFakeTimers();
    const call = (o: CallOpts) =>
      new Promise<CallResult>((resolve) => {
        setTimeout(() => resolve(reply(GOOD, o.model)), SUGGESTIONS_TIMEOUT_MS + 5_000);
      });
    const pending = voiceChips({ where: "home", context: "RECENT WORK", shown: [], call });
    await vi.advanceTimersByTimeAsync(SUGGESTIONS_TIMEOUT_MS + 1);
    await expect(pending).resolves.toEqual({
      chips: [],
      call: null,
      calls: [],
      repeated: false,
      dropped: { moment: "home", reason: "no reply in time", raw: "" },
    });
  });

  it("the voice off: no call, no chips", async () => {
    vi.stubEnv("MOE_VOICE", "off");
    const s = scripted(GOOD);
    const out = await voiceChips({
      where: "home",
      context: "RECENT WORK",
      shown: [],
      call: s.call,
    });
    expect(out).toEqual({ chips: [], call: null, calls: [], repeated: false });
    expect(s.calls).toHaveLength(0);
  });

  /** A call that gives the replies in order. */
  function inOrder(...contents: string[]) {
    const calls: CallOpts[] = [];
    const call = async (o: CallOpts) => {
      calls.push(o);
      return reply(contents.shift() ?? "", o.model);
    };
    return { calls, call };
  }
  const OLD = JSON.parse(GOOD).chips as { kind: string; text: string; fill: string }[];
  const shownOld = OLD.flatMap((c) => [c.text, c.fill]);

  it("S5: every shown entry is checked, not only those the prompt lists", async () => {
    const shown = [...Array.from({ length: 50 }, (_, i) => `filler ${i}`), ...shownOld];
    const s = inOrder(GOOD);
    const out = await voiceChips({ where: "home", context: "RECENT WORK", shown, call: s.call });
    expect(out.chips).toEqual([]);
    expect(out.repeated).toBe(true);
  });

  it("S5: a repeated set is asked once more when retrying; the retry is told what was kept", async () => {
    const fresh = {
      chips: [
        {
          kind: "explore",
          text: "Pod sales in Austria",
          fill: "How many coffee pods were sold in Austria in 2025?",
        },
        {
          kind: "compare",
          text: "Austria against Switzerland",
          fill: "Compare pod prices in Austria and Switzerland.",
        },
      ],
    };
    const s = inOrder(
      JSON.stringify({
        chips: [
          OLD[0],
          OLD[1],
          { kind: "explore", text: "Brand new", fill: "Brand new question?" },
        ],
      }),
      JSON.stringify(fresh)
    );
    const out = await voiceChips({
      where: "workspace",
      context: "THE WORKSPACE",
      shown: shownOld,
      call: s.call,
      retryOnRepeat: true,
      partialOnRepeat: true,
    });
    expect(s.calls).toHaveLength(2);
    expect(out.calls).toHaveLength(2);
    expect(out.chips.map((c) => c.text)).toEqual([
      "Brand new",
      "Pod sales in Austria",
      "Austria against Switzerland",
    ]);
    expect(String(s.calls[1]!.messages[1]!.content)).toContain("SHOWN ALREADY\n- Brand new");
  });

  it("S5: still repeating after the retry: what is new (partial), or nothing", async () => {
    const one = { kind: "explore", text: "Brand new", fill: "Brand new question?" };
    const partial = await voiceChips({
      where: "home",
      context: "RECENT WORK",
      shown: shownOld,
      call: inOrder(JSON.stringify({ chips: OLD }), JSON.stringify({ chips: [OLD[0], one] })).call,
      retryOnRepeat: true,
      partialOnRepeat: true,
    });
    expect(partial.chips.map((c) => c.text)).toEqual(["Brand new"]);
    const none = await voiceChips({
      where: "home",
      context: "RECENT WORK",
      shown: shownOld,
      call: inOrder(JSON.stringify({ chips: OLD }), JSON.stringify({ chips: OLD })).call,
      retryOnRepeat: true,
      partialOnRepeat: true,
    });
    expect(none.chips).toEqual([]);
    expect(none.calls).toHaveLength(2);
    // Without the retry (a GET): one call, and fewer than three is no set.
    const get = await voiceChips({
      where: "home",
      context: "RECENT WORK",
      shown: shownOld,
      call: inOrder(JSON.stringify({ chips: [OLD[0], one] })).call,
    });
    expect(get.chips).toEqual([]);
    expect(get.calls).toHaveLength(1);
  });
});

describe("Home reads the workspaces that have work in them (22 Oct)", () => {
  const ws = (id: string, answer: string | null, document: string | null = null) => ({
    id,
    name: `Subject ${id}`,
    answer: answer ? { id: `a-${id}`, title: answer } : null,
    document: document ? { id: `d-${id}`, title: document } : null,
  });

  it("skips the newest empty workspaces and takes the three newest with an answer or a document", async () => {
    const all = [
      ws("e1", null),
      ws("e2", null),
      ws("sum", "What is 3 + 3? Answer in one word."),
      ws("e3", null),
      ws("pods", "German pod market"),
      ws("doc", null, "Heat pump installers brief"),
      ws("solar", "UK solar market"),
      ws("old", "Older work"),
    ];
    const read = vi.fn(async (w: (typeof all)[number]) => w);
    const picked = await pickHomeWorkspaces(all, read);
    expect(picked.map((w) => w.id)).toEqual(["pods", "doc", "solar"]);
    // Read one at a time, newest first, and no further than needed.
    expect(read).toHaveBeenCalledTimes(7);
  });

  it("reads no more than HOME_SCAN_MAX workspaces", async () => {
    const empty = Array.from({ length: HOME_SCAN_MAX + 5 }, (_, i) => ws(`e${i}`, null));
    const read = vi.fn(async (w: (typeof empty)[number]) => w);
    expect(await pickHomeWorkspaces(empty, read)).toEqual([]);
    expect(read).toHaveBeenCalledTimes(HOME_SCAN_MAX);
  });

  it("a workspace with only a document is listed by its document, and counts as work", () => {
    const c = homeContext({
      workspaces: [ws("doc", null, "Heat pump installers brief"), ws("pumps", null, "Untitled")],
    })!;
    expect(c.text).toBe(
      [
        "RECENT WORKSPACES (newest first)",
        '- W1 "Subject doc": latest document "Heat pump installers brief"',
        '- W2 "Subject pumps": a document, no answer yet',
      ].join(String.fromCharCode(10))
    );
    expect(c.workspaces.map((w) => w.id)).toEqual(["doc", "pumps"]);
  });
});

describe("Home's tags stay out of the words (review N7)", () => {
  it("a W tag the model wrote into the label or message is taken out; the chip keeps its workspace", () => {
    const labels = [{ label: "W1", id: "11111111-1111-4111-8111-111111111111" }];
    const [chip] = repairChips(
      [
        {
          kind: "slides",
          text: "W1: Create a PPTX from your pod research",
          fill: "Make a PPTX from the pod research (W1) for a board.",
          workspace: "W1",
        },
      ],
      [],
      undefined,
      3,
      [],
      [],
      labels
    );
    expect(chip).toMatchObject({
      text: "Create a PPTX from your pod research",
      fill: "Make a PPTX from the pod research for a board.",
      workspaceId: labels[0]!.id,
    });
  });
});
