import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";

const calls: CallOpts[] = [];

const result = (content: string, model: CallOpts["model"]): CallResult => ({
  message: { role: "assistant", content },
  finish: "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});

vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    return result(
      'The memo says revenue was "$1.2 billion" [F1.1] and the sheet lists India at $1.2 billion [F2.1].',
      o.model
    );
  }),
  chatJSON: vi.fn(async (o: CallOpts) => {
    calls.push(o);
    return {
      data: { results: [{ i: 0, verdict: "supported" }], replacements: [] },
      calls: [result("{}", o.model)],
    };
  }),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";

describe("runAgentTurn — attached files", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("makes each readable file its own source F1, F2… and names an unreadable one with its reason", async () => {
    const activity: string[] = [];
    const turn = await runAgentTurn({
      agent: MOE,
      question: "What was India's revenue?",
      depth: "quick",
      today: "2026-10-06",
      rewrite: false,
      files: [
        {
          name: "Memo.docx",
          documentId: "doc-memo",
          reading: { ok: true, passages: ["Revenue was $1.2 billion in FY2025."] },
        },
        {
          name: "Regions.xlsx",
          reading: {
            ok: true,
            passages: [
              "Sheet Revenue, rows 1–2:\n| Region | FY2025 |\n|---|---|\n| India | $1.2 billion |",
            ],
            note: "Read sheets 1–1 of 3.",
          },
        },
        {
          name: "Scan.pdf",
          reading: { ok: false, reason: "This PDF is a scan with no text in it" },
        },
        { name: "Blank.txt", reading: { ok: true, passages: [] } },
      ],
      onActivity: (a) => activity.push(a.text),
    });

    const research = calls.find((c) => c.model === MOE.model)!;
    const question = String(research.messages.at(-1)!.content);
    expect(question).toContain("4 files were given with this question");
    expect(question).toContain("[F1] Memo.docx\n[F1.1] Revenue was $1.2 billion in FY2025.");
    // The reader's note is shown beside the file; table rows keep their line breaks.
    expect(question).toContain("[F2] Regions.xlsx (Read sheets 1–1 of 3.)");
    expect(question).toContain(
      "[F2.1] Sheet Revenue, rows 1–2:\n| Region | FY2025 |\n|---|---|\n| India | $1.2 billion |"
    );
    // Unreadable files: one line each, in the reader's words, telling Moe not to guess.
    expect(question).toContain(
      "Scan.pdf: couldn't be read. Reason: This PDF is a scan with no text in it. Tell the user it could not be read and why, in those words; do not guess what it says."
    );
    expect(question).toContain("Blank.txt: couldn't be read. Reason: The file is empty.");

    // A workspace file carries its document's address, so the chat can list and open it.
    expect(turn.evidence.sources[0]?.url).toBe("document://doc-memo");
    expect(turn.evidence.sources[1]?.url).toBeUndefined();
    expect(turn.evidence.sources.map((s) => [s.id, s.kind, s.title])).toEqual([
      ["F1", "file", "Memo.docx"],
      ["F2", "file", "Regions.xlsx"],
    ]);
    expect(turn.evidence.passages.map((p) => p.id)).toEqual(["F1.1", "F2.1"]);
    expect(turn.answer).toContain("[F1.1]");
    expect(turn.answer).toContain("[F2.1]");

    expect(activity[0]).toBe("Reading 4 attached files");
    expect(activity).toContain("Couldn't read Scan.pdf");
    expect(activity).toContain("Couldn't read Blank.txt");
  });

  it("says 'the attached file' for one file", async () => {
    const activity: string[] = [];
    await runAgentTurn({
      agent: MOE,
      question: "Summarise",
      depth: "quick",
      today: "2026-10-06",
      rewrite: false,
      files: [
        { name: "Memo.docx", reading: { ok: true, passages: ["Revenue was $1.2 billion."] } },
      ],
      onActivity: (a) => activity.push(a.text),
    });
    expect(activity[0]).toBe("Reading the attached file");
    const research = calls.find((c) => c.model === MOE.model)!;
    expect(String(research.messages.at(-1)!.content)).toContain(
      "A file was given with this question. Quote and cite it with these ids"
    );
  });
});
