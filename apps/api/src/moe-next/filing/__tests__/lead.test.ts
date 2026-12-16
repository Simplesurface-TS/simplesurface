/**
 * The lead line's rules in code (LEAD-CONTRACT.md §1): the nudge budget, the silence cases, the make-file and
 * report re-offer nudges, and the checks on what the filing call proposes. No model call anywhere.
 */
import { describe, expect, it } from "vitest";
import type { Nudge, NudgeRecord } from "@simplesurface/shared";
import type { BriefingFile, ReportFacts, ReportPart } from "../../briefing.js";
import {
  answerNudge,
  candidateNudge,
  asksToMake,
  cleanNext,
  decideNudge,
  leadOf,
  leadReplySchema,
  recordShown,
  threadDigest,
  type BudgetInput,
} from "../lead.js";

const LONG_Q = "How do Aldi and Lidl price their own coffee pods against Nespresso?";
const FILE = "00000000-0000-4000-8000-0000000000e1";

const part = (n: number, words: number, extra: Partial<ReportPart> = {}): ReportPart => ({
  sid: `s${n}`,
  where: `${n} · Part ${n}`,
  words,
  empty: words === 0,
  cites: words ? 1 : 0,
  tables: 0,
  edited: false,
  unseen: 0,
  ...extra,
});

const report = (words: number[], extra: Partial<ReportFacts> = {}): ReportFacts => {
  const parts = words.map((w, i) => part(i + 1, w));
  return {
    documentId: "00000000-0000-4000-8000-0000000000a1",
    title: "Private-label coffee pods, Germany",
    aim: "A launch recommendation for private-label pods",
    parts,
    words: words.reduce((a, b) => a + b, 0),
    tables: 0,
    unseen: 0,
    ...extra,
  };
};

const useFile: Nudge = {
  kind: "use_file",
  text: "Your Euromonitor sheet has pod prices by brand for 2023–2025; want me to use it for part 3?",
  subject: FILE,
  composer: { mentionDocumentId: FILE, text: "Use this for part 3" },
  format: null,
};

const budget = (over: Partial<BudgetInput> = {}): BudgetInput => ({
  answers: 6,
  nudges: [],
  exploring: false,
  questionPending: false,
  keptInChat: false,
  foundNothing: false,
  lastQuestion: LONG_Q,
  candidates: [useFile],
  ...over,
});

const rec = (over: Partial<NudgeRecord>): NudgeRecord => ({
  kind: "use_file",
  subject: FILE,
  atAnswer: 1,
  outcome: "shown",
  ...over,
});

describe("the nudge budget", () => {
  it("shows one nudge, the first candidate that passes", () => {
    const other = { ...useFile, subject: "00000000-0000-4000-8000-0000000000e3" };
    expect(decideNudge(budget({ candidates: [other, useFile] }))).toBe(other);
    expect(decideNudge(budget({ candidates: [null, useFile] }))).toBe(useFile);
    expect(decideNudge(budget({ candidates: [null, null] }))).toBeNull();
  });

  it("at most once per four answers, whatever the kind", () => {
    const shownAt4 = [rec({ kind: "thin_part", subject: "s3", atAnswer: 4 })];
    expect(decideNudge(budget({ answers: 5, nudges: shownAt4 }))).toBeNull();
    expect(decideNudge(budget({ answers: 7, nudges: shownAt4 }))).toBeNull();
    expect(decideNudge(budget({ answers: 8, nudges: shownAt4 }))).toBe(useFile);
  });

  it("a declined nudge of the same kind and subject never returns; another subject may", () => {
    const declined = [rec({ atAnswer: 1, outcome: "declined" })];
    expect(decideNudge(budget({ answers: 40, nudges: declined }))).toBeNull();
    const other = { ...useFile, subject: "00000000-0000-4000-8000-0000000000e2" };
    expect(decideNudge(budget({ answers: 40, nudges: declined, candidates: [other] }))).toBe(other);
    // Ignored (shown, not answered) may come back after four answers.
    expect(decideNudge(budget({ answers: 5, nudges: [rec({ atAnswer: 1 })] }))).toBe(useFile);
  });

  it("is silent while a question is pending", () => {
    expect(decideNudge(budget({ questionPending: true }))).toBeNull();
  });
  it("is silent on a detour kept in the chat", () => {
    expect(decideNudge(budget({ keptInChat: true }))).toBeNull();
  });
  it("is silent when the answer found nothing", () => {
    expect(decideNudge(budget({ foundNothing: true }))).toBeNull();
  });
  it("is silent after a short follow-up (under 8 words)", () => {
    expect(decideNudge(budget({ lastQuestion: "And in France?" }))).toBeNull();
    expect(
      decideNudge(budget({ lastQuestion: "What about the five largest German suppliers?" }))
    ).toBeNull();
    expect(
      decideNudge(budget({ lastQuestion: "What about the eight largest German pod suppliers?" }))
    ).toBe(useFile);
  });
  it("never offers a file unasked: a make_file nudge is never shown, after a short follow-up or not", () => {
    const offer = {
      kind: "make_file" as const,
      text: "Five of six parts have material, 1,100 words. Enough for slides, about 20¢.",
      subject: "pptx",
      composer: null,
      format: "pptx" as const,
    };
    expect(decideNudge(budget({ candidates: [offer, useFile] }))).toBe(useFile);
    expect(decideNudge(budget({ candidates: [offer] }))).toBeNull();
    expect(
      decideNudge(budget({ lastQuestion: "Summarise where we are.", candidates: [offer] }))
    ).toBeNull();
  });
  it("is silent while exploring", () => {
    expect(decideNudge(budget({ exploring: true }))).toBeNull();
  });

  it("records what was shown, and the analyst's answer on its newest record", () => {
    const shown = recordShown([], useFile, 6);
    expect(shown).toEqual([{ kind: "use_file", subject: FILE, atAnswer: 6, outcome: "shown" }]);
    const declined = answerNudge(shown, useFile, "declined");
    expect(declined).toEqual([{ ...shown[0], outcome: "declined" }]);
    expect(answerNudge(declined as NudgeRecord[], useFile, "accepted")).toBe("already_answered");
    expect(answerNudge([], useFile, "declined")).toBe("not_shown");
  });
});

describe("what the filing call proposes is checked", () => {
  const files: BriefingFile[] = [
    {
      documentId: FILE,
      name: "Euromonitor coffee pods DE 2025.xlsx",
      format: "xlsx",
      addedAt: "2026-10-02",
      readByMoe: false,
    },
    {
      documentId: "00000000-0000-4000-8000-0000000000e2",
      name: "Supplier RFI responses.docx",
      format: "docx",
      addedAt: "2026-10-02",
      readByMoe: true,
    },
  ];
  const r = report([300, 0, 0], { unseen: 4 });

  it("use_file: a file in the workspace Moe has not read, named as FILES shows it", () => {
    const raw = {
      kind: "use_file",
      text: useFile.text,
      subject: "Euromonitor coffee pods DE 2025.xlsx",
      composer: "Use this for part 3",
    };
    expect(candidateNudge(raw, { files, report: r })).toEqual(useFile);
    expect(
      candidateNudge({ ...raw, subject: "Supplier RFI responses.docx" }, { files, report: r })
    ).toBeNull(); // already read
    expect(
      candidateNudge({ ...raw, subject: "Made-up file.pdf" }, { files, report: r })
    ).toBeNull();
  });

  it("thin_part: only an empty part, with a question for the composer", () => {
    const raw = {
      kind: "thin_part",
      text: "Part 2 has nothing yet.",
      subject: "s2",
      composer: "Who are the main private-label pod makers in Germany?",
    };
    expect(candidateNudge(raw, { files, report: r })).toMatchObject({
      kind: "thin_part",
      subject: "s2",
      composer: { mentionDocumentId: null },
    });
    expect(candidateNudge({ ...raw, subject: "s1" }, { files, report: r })).toBeNull();
    expect(candidateNudge({ ...raw, composer: "" }, { files, report: r })).toBeNull();
  });

  it("unseen needs three new blocks; unknown kinds are dropped; ordinary words stay", () => {
    const raw = {
      kind: "unseen",
      text: "Four new additions since you last looked.",
      subject: "report",
    };
    expect(candidateNudge(raw, { files, report: r })?.kind).toBe("unseen");
    expect(candidateNudge(raw, { files, report: { ...r, unseen: 2 } })).toBeNull();
    expect(candidateNudge({ ...raw, kind: "make_file" }, { files, report: r })).toBeNull();
    expect(
      candidateNudge({ ...raw, text: "There is a gap in part 2." }, { files, report: r })?.kind
    ).toBe("unseen");
  });

  it("next questions: research questions only, never asked before, at most two", () => {
    const next = cleanNext(
      [
        { q: "Should the 92% figure in the report be corrected to 86%?", startsPart: null },
        { q: "Make slides from parts 1 to 3?", startsPart: null },
        { q: "How big is the German pod market?", startsPart: null },
        { q: "Draft the supplier section next", startsPart: null },
        {
          q: "Which suppliers can make compostable pods at 50 million units a year?",
          startsPart: "s2",
        },
        { q: "How do Aldi and Lidl price their own pods?", startsPart: null },
        { q: "What do retailers earn on a pod?", startsPart: null },
      ],
      ["How big is the German pod market?"]
    );
    expect(next).toEqual([
      {
        q: "Which suppliers can make compostable pods at 50 million units a year?",
        startsPart: "s2",
      },
      { q: "How do Aldi and Lidl price their own pods?", startsPart: null },
    ]);
  });

  it("a research question that mentions slides, a presentation or the report is kept; one that asks Moe to make or add something is not", () => {
    const keep = [
      "How do suppliers price presentation templates?",
      "What do analysts say about slide decks in sales pitches?",
      "Which firms published a report on German pod prices in 2025?",
      "Is the verified-supplier gap in Poland closing?",
    ];
    const drop = [
      "Can you add the pod prices to the report?",
      "Could you make 12 slides from part 3?",
      "Want me to draft the supplier section?",
      "Please put this in the report.",
      "Should the 92% figure in the report be corrected to 86%?",
      "Make slides from parts 1 to 3?",
    ];
    expect(asksToMake("Draft the supplier section next")).toBe(true);
    expect(
      cleanNext(
        keep.map((q) => ({ q, startsPart: null })),
        []
      ).map((n) => n.q)
    ).toEqual(keep.slice(0, 2));
    for (const q of drop) expect(asksToMake(q), q).toBe(true);
    for (const q of keep) expect(asksToMake(q), q).toBe(false);
    // Not ending in a question mark, or long, is no reason to lose a question; two at most is the only count.
    expect(
      cleanNext(
        [
          { q: "How many suppliers are there in Poland", startsPart: null },
          { q: `Which of ${"the largest ".repeat(25)}suppliers ship to Italy?`, startsPart: null },
          { q: "Who pays the most?", startsPart: null },
        ],
        []
      )
    ).toHaveLength(2);
  });

  it("a bad lead field never breaks the rest: strings or objects for next, null when missing", () => {
    const parsed = leadReplySchema.parse({ next: ["How many?", { q: "Who?", startsPart: "s2" }] });
    expect(leadOf(parsed)).toEqual({
      next: [
        { q: "How many?", startsPart: null },
        { q: "Who?", startsPart: "s2" },
      ],
      nudge: null,
      foundNothing: false,
    });
    expect(leadReplySchema.safeParse({ next: [{ nope: 1 }] }).success).toBe(false);
  });
});

describe("threadDigest: the newest answer keeps its closing recommendation", () => {
  const msg = (n: number, role: "user" | "assistant", text: string) => ({
    sequenceNum: n,
    role,
    segments: [{ type: "text" as const, text }],
    toolCalls: [],
  });
  const long = `${"Opening finding about coffee buying routes. ".repeat(30)}Recommended next sequence: verify the shortlisted buying routes, build workload economics, then turn the findings into the rulebook.`;

  it("marks the latest answer and keeps its last lines, where the recommendation sits", () => {
    const digest = threadDigest(
      [
        msg(1, "user", "How big is the cold chain market?"),
        msg(2, "assistant", "Cold chain is large. ".repeat(60)),
        msg(3, "user", "Now ready-to-drink coffee buying routes?"),
        msg(4, "assistant", long),
      ],
      { maxChars: 3_000, keep: "newest" }
    );
    expect(digest).toContain("A (the latest answer): Opening finding");
    expect(digest).toContain("Recommended next sequence: verify the shortlisted buying routes");
    expect(digest).toContain("[...]");
    // Older answers stay short and unmarked.
    expect(digest.match(/^A: /gm)).toHaveLength(1);
    expect(digest.indexOf("Now ready-to-drink")).toBeLessThan(
      digest.indexOf("(the latest answer)")
    );
  });

  it("a short latest answer is kept whole", () => {
    const digest = threadDigest([msg(1, "user", "Q?"), msg(2, "assistant", "Short answer.")]);
    expect(digest).toBe("Q: Q?\nA (the latest answer): Short answer.");
  });
});
