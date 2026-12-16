/**
 * Walk H3 (local, 22 Oct, live on Groq gpt-oss-120b): chips about the workspace list rather than research, quoting
 * cut-off auto-names ("What is 2 + 2? Answer in one") and "Untitled", and a refresh that repeated the last set's
 * subjects in new words. The wording, the context builders and the repair now keep chips on the analyst's subjects.
 */
import { describe, expect, it } from "vitest";
import type { CallOpts } from "../llm.js";
import { RETRY_NOTE, voiceChips } from "../voice.js";
import {
  aboutWorkspaces,
  homeContext,
  isPlaceholderName,
  isTrivialArithmetic,
  looksCutOff,
  repairChips,
  sameTopic,
  subjectName,
  suggestionsBrief,
  topicOf,
  workspaceContext,
  type HomeFacts,
  type WorkspaceFacts,
} from "../suggestions.js";

/** The walk's Home (local data, 21 Oct). */
const WALK_HOME: HomeFacts = {
  workspaces: [
    {
      id: "h1",
      name: "What is 3 + 3? Answer in one",
      answer: { id: "h1a", title: "What is 3 + 3? Answer in one word." },
    },
    { id: "h2", name: "What is 2 + 2? Answer in one", answer: null },
    {
      id: "h3",
      name: "Which state in this file has Panaji as",
      answer: { id: "h3a", title: "Which state in this file has Panaji as its capital?" },
    },
    { id: "h4", name: "Untitled", answer: null },
    {
      id: "h5",
      name: "Untitled",
      answer: { id: "h5a", title: "European E-Bike Market — Buy-and-Build of E-Bike Retailers" },
    },
  ],
};

describe("the wording", () => {
  it("chips are actions on the analyst's subjects; a refresh takes another action; placeholder names are no subject", () => {
    for (const where of ["home", "workspace"] as const) {
      const brief = suggestionsBrief(where).replace(/\s+/g, " ");
      expect(brief).toContain("never about the app itself");
      expect(brief).toContain("take a different action or angle, not the same words");
      // CEO, 22 Oct: file types by extension only; a simple.doc is a document; no team wording; dollars.
      expect(brief).toContain("Name a file type only by its extension (PPTX, XLSX, DOCX)");
      expect(brief).not.toMatch(/\b(?:Word|PowerPoint|Excel)\b/);
      expect(brief).toContain('the word "report" is never used');
      expect(brief).toContain("never mention a team");
      expect(brief).toContain("US dollars");
    }
    expect(suggestionsBrief("home").replace(/\s+/g, " ")).toContain(
      'A name like "Untitled", or one that stops mid-sentence, is not a subject: use its latest answer, and never quote it.'
    );
  });
});

describe("names that are not subjects", () => {
  it("placeholders, toy sums and cut-off auto-names", () => {
    for (const n of ["Untitled", "untitled (2)", "New workspace", "Workspace 3", ""])
      expect(isPlaceholderName(n), n).toBe(true);
    expect(isPlaceholderName("UK heat pumps")).toBe(false);
    for (const n of [
      "What is 3 + 3? Answer in one",
      "45 + 43",
      "what is 45 + 43?",
      "2 + 2 vs 3 + 3",
    ])
      expect(isTrivialArithmetic(n), n).toBe(true);
    expect(isTrivialArithmetic("What is the capital of Kerala? One line.")).toBe(false);
    expect(isTrivialArithmetic("Atlas Copco 2024 acquisitions")).toBe(false);
    expect(looksCutOff("Which state in this file has Panaji as")).toBe(true);
    expect(looksCutOff("How big is the UK heat pump installer market, how fast is it")).toBe(true);
    expect(looksCutOff("German pod market", "German pod market size in 2024?")).toBe(true);
    expect(looksCutOff("[Test 13 Oct] W10 Atlas Copco PDF")).toBe(false);
    expect(looksCutOff("What is the capital of Kerala? One line.")).toBe(false);
    expect(subjectName("Coffee pods")).toBe("Coffee pods");
    expect(subjectName("Untitled")).toBeNull();
  });
});

describe("Home's material", () => {
  it("leaves out toy-sum and placeholder workspaces with no real answer, and never quotes a cut-off name", () => {
    const c = homeContext(WALK_HOME, 5)!;
    expect(c.text).toBe(
      "RECENT WORKSPACES (newest first)\n" +
        '- W1: latest answer "Which state in this file has Panaji as its capital?"\n' +
        '- W2: latest answer "European E-Bike Market — Buy-and-Build of E-Bike Retailers"'
    );
    expect(c.workspaces.map((w) => w.id)).toEqual(["h3", "h5"]);
    expect(c.text).not.toContain("Untitled");
    expect(c.text).not.toContain("Answer in one");
  });

  it("only toy sums and placeholders: first visit", () => {
    expect(homeContext({ workspaces: WALK_HOME.workspaces.slice(0, 2) })).toBeNull();
  });
});

describe("the workspace's material", () => {
  const base: WorkspaceFacts = {
    workspaceId: "w",
    name: "Untitled",
    answer: {
      id: "a",
      runTitle: "European e-bike retailers buy-and-build",
      question: "Build me the investment thesis",
      text: "The thesis is …",
      next: [],
    },
    documents: [],
    files: [],
  };

  it("a placeholder or cut-off name gives way to the answer's title, or to nothing", () => {
    expect(workspaceContext(base)!).toMatch(
      /^THE WORKSPACE\nEuropean e-bike retailers buy-and-build\n/
    );
    const cut = workspaceContext({
      ...base,
      name: "How big is the UK heat pump installer market, how fast is it",
      answer: {
        ...base.answer!,
        runTitle: "How big is the UK heat pump installer market, how fast is it",
      },
    })!;
    expect(cut).not.toContain("THE WORKSPACE");
    expect(cut).not.toContain("how fast is it");
    expect(workspaceContext({ ...base, name: "Coffee pods" })!).toMatch(
      /^THE WORKSPACE\nCoffee pods\n/
    );
  });
});

describe("repair: chips about workspaces, and repeats in other words", () => {
  const chip = (text: string, fill: string, kind = "explore") => ({ kind, text, fill });
  const names = WALK_HOME.workspaces.map((w) => w.name);

  it("drops the walk's housekeeping chips and the ones quoting cut-off names", () => {
    const out = repairChips(
      [
        chip(
          "Untitled (new)",
          "Review the 'Untitled' workspace with no answer yet and identify the core question to address."
        ),
        chip("Rename the workspaces", "Give each workspace a clear name."),
        chip(
          "Calculate 2 + 2",
          "Find the numeric answer for the question titled “What is 2 + 2? Answer in one” and return it as a single word."
        ),
        chip("What is 2 + 2? Answer in one", "Answer it."),
        chip(
          "Goa's economy since 2020",
          "How has Goa's economy grown since 2020, and what drives it?"
        ),
      ],
      [],
      undefined,
      3,
      [],
      names
    );
    expect(out.map((c) => c.text)).toEqual(["Goa's economy since 2020"]);
    expect(aboutWorkspaces("German heat pump sales", "Sales in 2024?", ["German heat pumps"])).toBe(
      false
    );
    expect(aboutWorkspaces("German heat pumps", "Tell me more.", ["German heat pumps"])).toBe(true);
  });

  it("a refresh's chip on the same subject in other words counts as a repeat (and asks again)", () => {
    expect(sameTopic(topicOf("2 + 2 vs 3 + 3"), topicOf("Additions 2 + 2 vs 3 + 3"))).toBe(true);
    expect(
      sameTopic(topicOf("Panaji capital source check"), topicOf("State with Panaji capital"))
    ).toBe(true);
    expect(
      sameTopic(
        topicOf("Installer margins and cost differences"),
        topicOf("Installer margins and costs by size")
      )
    ).toBe(true);
    expect(
      sameTopic(topicOf("Goa's economy since 2020"), topicOf("State with Panaji capital"))
    ).toBe(false);
    const stats = { repeated: 0 };
    const out = repairChips(
      [
        chip("2 + 2 vs 3 + 3", "Compare the two sums and how the answers were formatted."),
        chip("Panaji capital source check", "Check the source for Panaji being the capital."),
        chip("Kerala tourism figures 2025", "How many tourists visited Kerala in 2025, by month?"),
      ],
      ["Additions 2 + 2 vs 3 + 3", "State with Panaji capital"],
      stats
    );
    expect(out.map((c) => c.text)).toEqual(["Kerala tourism figures 2025"]);
    expect(stats.repeated).toBe(2);
  });
});

describe("after the live check (22 Oct)", () => {
  it("a workspace whose only answer is a toy sum, with no document or file, has nothing to go on", () => {
    const toy: WorkspaceFacts = {
      workspaceId: "w",
      name: "what is 45 + 43?",
      answer: {
        id: "a",
        runTitle: "what is 45 + 43?",
        question: "what is 45 + 43?",
        text: "45 + 43 = 88.",
        next: [],
      },
      documents: [],
      files: [],
    };
    expect(workspaceContext(toy)).toBeNull();
    expect(workspaceContext({ ...toy, files: [{ id: "f", name: "Sales 2024.xlsx" }] })).toBe(
      'FILES (newest first)\n- "Sales 2024.xlsx"'
    );
  });

  it("a name cut mid-word is cut off", () => {
    expect(looksCutOff("What is the size of India's cold chain l")).toBe(true);
    expect(looksCutOff("Vitamin A")).toBe(false);
    expect(looksCutOff("Plan B")).toBe(false);
  });

  it("a label that is only part of a longer name stays", () => {
    const name = ["What is the size of India's cold chain l"];
    expect(aboutWorkspaces("Verify cold chain data sources", "Check the sources.", name)).toBe(
      false
    );
    expect(
      aboutWorkspaces("Verify source for Kerala capital", "Find it.", [
        "What is the capital of Kerala? One line.",
      ])
    ).toBe(false);
  });

  it("the second ask of a refresh says the last chips repeated what was shown", async () => {
    const replies = [
      JSON.stringify({
        chips: [
          chipOf("Installer margins and costs"),
          chipOf("Top ten installer share"),
          chipOf("Validate install totals"),
        ],
      }),
      JSON.stringify({
        chips: [
          chipOf("Heat pump grant uptake 2026"),
          chipOf("Boiler ban timeline"),
          chipOf("Installer training capacity"),
        ],
      }),
    ];
    const asked: CallOpts[] = [];
    const out = await voiceChips({
      where: "workspace",
      context: "THE WORKSPACE\nUK heat pumps",
      shown: ["Installer margins and costs", "Top ten installer share", "Validate install totals"],
      retryOnRepeat: true,
      partialOnRepeat: true,
      call: async (o: CallOpts) => {
        asked.push(o);
        return {
          message: { role: "assistant", content: replies.shift()! },
          finish: "stop",
          host: "together",
          model: o.model,
          ms: 1,
          inTok: 1,
          cachedTok: 0,
          outTok: 1,
          thinkTok: 0,
          usd: 0,
        };
      },
    });
    expect(asked).toHaveLength(2);
    expect(String(asked[0]!.messages[1]!.content)).not.toContain(RETRY_NOTE);
    expect(String(asked[1]!.messages[1]!.content).endsWith(RETRY_NOTE)).toBe(true);
    expect(asked[1]!.temperature).toBe(0.9);
    expect(out.chips.map((c) => c.text)).toEqual([
      "Heat pump grant uptake 2026",
      "Boiler ban timeline",
      "Installer training capacity",
    ]);
  });
});

function chipOf(text: string) {
  return { kind: "explore", text, fill: `${text}: what does the latest data say?` };
}
