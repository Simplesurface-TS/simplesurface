/**
 * Filing engine (LEAD-CONTRACT.md Appendix F Behaviour 1–10, server side) on a real Y.Doc behind a fake port. Every model
 * call is scripted; no paid call, no database, no collaboration server.
 */
import { describe, expect, it } from "vitest";
import {
  applyMarkdownEdit,
  applySectionOps,
  deriveSnapshot,
  documentMap,
  emptyStateUpdate,
  idComment,
  newId,
} from "@simplesurface/simpledoc";
import { buildMaterial, type ThreadMessage } from "../../update/material.js";
import { plannerSystem, FILING_PROMPT_CHARS, plannerUserMessage } from "../../update/prompts.js";
import { placeholderSids } from "../../update/outline.js";
import { SOURCES } from "../../update/__tests__/fixtures.js";
import { reportFacts } from "../../briefing.js";
import {
  addAsPart,
  answerQuestion,
  contentChanges,
  EMPTY_INTERNALS,
  fileContents,
  runFiling,
  undoPlan,
  type StoredFiling,
} from "../engine.js";
import { contentsOf } from "../../put-in-report.js";
import { ThreadQueue } from "../queue.js";
import { DOC, model, yReport, type Script } from "./helpers.js";
import { UNDO_CHANGED } from "../undo.js";
import {
  EMPTY_STATE,
  docxSource,
  fileTarget,
  mayOfferOffPlan,
  resolveForceMessage,
  filingsOf,
  lastFilingSeq,
  stateOf,
  type FoundFiling,
} from "../../../routes/moe/file-store.js";
import type { ThreadMessageRow } from "../../../routes/moe/update-store.js";

const SRC = "1. [IEA Global EV Outlook](https://www.iea.org/r) — https://www.iea.org/r";

const report = (market: string) =>
  [
    "# EV Market Report",
    "",
    "Electric cars are a fast-growing share of new-car sales.",
    "",
    "## 1 · Market size",
    "",
    market,
    "",
    "## 2 · Players",
    "",
    "To come",
    "",
    "## 3 · Outlook",
    "",
    "To come",
    "",
    "## Sources",
    "",
    SRC,
    "",
  ].join("\n");

const THREAD: ThreadMessage[] = [
  {
    sequenceNum: 1,
    role: "user",
    segments: [{ type: "text", text: "How big is the EV market, and who sells most?" }],
    toolCalls: [],
  },
  {
    sequenceNum: 2,
    role: "assistant",
    segments: [
      { type: "text", text: "The global EV market reached $18.2B in 2025" },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: ".\n\nBYD sold 4.3 million cars" },
      { type: "cite", sourceIds: ["s2"] },
      { type: "text", text: "." },
    ],
    toolCalls: [],
  },
];
const material = () => buildMaterial({ messages: THREAD, sources: SOURCES, documentId: DOC });

async function file(
  r: ReturnType<typeof yReport>,
  planner: Record<string, unknown>,
  extra: Partial<Parameters<typeof runFiling>[0]> & { writer?: Script["writer"] } = {}
) {
  const loaded = await r.port.load(DOC);
  if (!loaded.ok) throw new Error("load");
  const call = model({ planner, writer: extra.writer });
  const out = await runFiling({
    filingId: "fil-1",
    threadId: "t",
    documentId: DOC,
    docTitle: "EV Market Report",
    doc: { json: loaded.json, map: loaded.map, analystEdited: [] },
    material: material(),
    answerAt: null,
    force: false,
    offerOffPlan: true,
    createdReport: false,
    call,
    port: r.port,
    lead: { briefing: "WORKSPACE BRIEFING.", chat: "Q: How big is the EV market?", asked: [] },
    ...extra,
  });
  return { ...out, call };
}

const ORIGINAL = report("The global EV market was worth $16.1B in 2023 [1].");

describe("filing: add-first", () => {
  it("appends to an analyst's part, never replacing it, fills a 'To come' part, and marks only what it wrote", async () => {
    const r = yReport(ORIGINAL);
    const before = r.md();
    const { stored } = await file(r, {
      changes: [
        // The planner asks to rewrite the analyst's part: filing turns it into an addition.
        {
          kind: "replace_section",
          targetSid: r.sid("1 · Market size"),
          label: "2025 size",
          what: "the 2025 size",
          uses: ["A1"],
        },
        {
          kind: "append_to_section",
          targetSid: r.sid("2 · Players"),
          label: "BYD",
          what: "BYD's sales",
          uses: ["A1"],
        },
      ],
      offPlan: null,
      next: ["Who else sells EVs at scale?"],
    });
    const after = r.md();
    expect(after).toContain("$16.1B in 2023");
    expect(after).toContain("$18.2B in 2025");
    expect(after.indexOf("$16.1B")).toBeLessThan(after.indexOf("$18.2B"));
    expect(after).toContain("BYD sold 4.3 million cars");
    // Players' placeholder replaced; Outlook keeps its own.
    expect(after.match(/To come/g)).toHaveLength(1);
    expect(stored.filing.entries.map((e) => [e.kind, e.where, e.what])).toEqual([
      ["added_to_part", "1 · Market size", "the 2025 size"],
      ["filled_planned_part", "2 · Players", "BYD's sales"],
    ]);
    expect(stored.filing.next).toEqual(["Who else sells EVs at scale?"]);
    expect(stored.filing.question).toBeNull();
    expect(stored.filing.versionId).not.toBeNull();
    // Every top-level block written carries the filing id; nothing of the analyst's does.
    expect(r.marked("fil-1")).toBe(2);
    for (const w of r.writes as { ops: { mark?: string }[] }[])
      expect(w.ops.every((o) => o.mark === "fil-1")).toBe(true);

    // Undo removes exactly those blocks and puts "To come" back.
    const undone = await r.port.undoFiling(DOC, undoPlan(stored));
    expect(undone).toMatchObject({ ok: true, removed: 2, restored: [r.sid("2 · Players")] });
    expect(r.md()).toBe(before);
  });

  it("undo takes out the sources the filing added, unless remaining text cites them; never renumbers", async () => {
    const r = yReport(ORIGINAL);
    const sourcesPart = () => r.md().slice(r.md().indexOf("## Sources"));
    const before = sourcesPart();
    const { stored } = await file(r, {
      changes: [
        {
          kind: "append_to_section",
          targetSid: r.sid("1 · Market size"),
          label: "a",
          uses: ["A1"],
        },
        { kind: "append_to_section", targetSid: r.sid("2 · Players"), label: "b", uses: ["A1"] },
      ],
    });
    expect(stored.filing.addedSourceNs).toEqual([2, 3]);
    expect(sourcesPart()).not.toBe(before);
    expect(undoPlan(stored).sourceNs).toEqual([2, 3]);
    await r.port.undoFiling(DOC, undoPlan(stored));
    expect(sourcesPart()).toBe(before);

    // The analyst cites [3] in their own text after the filing: [3] stays, [2] goes, nobody is renumbered.
    const r2 = yReport(ORIGINAL);
    const second = await file(r2, {
      changes: [
        {
          kind: "append_to_section",
          targetSid: r2.sid("1 · Market size"),
          label: "a",
          uses: ["A1"],
        },
        { kind: "append_to_section", targetSid: r2.sid("2 · Players"), label: "b", uses: ["A1"] },
      ],
    });
    applySectionOps(r2.ydoc, [{ kind: "insert_end", markdown: "My note [3]." }]);
    await r2.port.undoFiling(DOC, undoPlan(second.stored));
    const list = r2.md().slice(r2.md().indexOf("## Sources"));
    expect(list).toContain("1. [IEA Global EV Outlook]");
    expect(list).not.toMatch(/^2\. /m);
    expect(list).toMatch(/^3\. \[BYD annual results\]/m);
  });

  it("undo leaves later filings and the analyst's typing alone", async () => {
    const r = yReport(ORIGINAL);
    const { stored } = await file(r, {
      changes: [
        {
          kind: "append_to_section",
          targetSid: r.sid("1 · Market size"),
          label: "a",
          uses: ["A1"],
        },
      ],
    });
    // The analyst types in the part, and a later filing adds to Outlook.
    const map = documentMap(r.json());
    const outlook = map.sections.find((s) => s.title === "3 · Outlook")!;
    applySectionOps(r.ydoc, [
      {
        kind: "replace_section",
        sid: outlook.sid,
        expectHash: outlook.hash,
        markdown: "## 3 · Outlook\n\nLater filing.",
        mark: "fil-2",
      },
      { kind: "insert_end", markdown: "My own note." },
    ]);
    await r.port.undoFiling(DOC, undoPlan(stored));
    const md = r.md();
    expect(md).not.toContain("$18.2B");
    expect(md).toContain("My own note.");
    expect(md).toContain("Later filing.");
    expect(r.marked("fil-2")).toBe(1);
  });

  it("nothing fits and nothing is new: no write, a silent filing", async () => {
    const r = yReport(ORIGINAL);
    const { stored } = await file(r, { changes: [], offPlan: null, next: [] });
    expect(r.writes).toHaveLength(0);
    expect(stored.filing.entries).toEqual([]);
    expect(stored.filing.notFiled).toBeNull();
  });
});

describe("filing: a report whose parts were made from a list (before 13 Oct)", () => {
  // "Use as the report's parts" is gone (b6fb174d), but reports it made stay: numbered headings with a headline id,
  // a bulleted body or nothing under them, written as one marked filing that carried `fromList`.
  it("files into those parts and undoes as any report does; the old filing still undoes", async () => {
    const r = yReport(
      [
        "# EV Market Report",
        "",
        "Electric cars are a fast-growing share.",
        "",
        "## Sources",
        "",
        SRC,
        "",
      ].join("\n")
    );
    applySectionOps(r.ydoc, [
      {
        kind: "insert_end",
        markdown: [
          `## 1. Market size ${idComment({ sid: newId(), headline: "The market roughly doubled" })}`,
          "",
          "- The global EV market was worth $16.1B in 2023 [1].",
          "- Sales grew fastest in China [1].",
        ].join("\n"),
        mark: "fil-0",
      },
      {
        kind: "insert_end",
        markdown: `## 2. Players ${idComment({ sid: newId() })}`,
        mark: "fil-0",
      },
    ]);
    const legacyMd = r.md();
    expect(legacyMd).toContain("- The global EV market was worth $16.1B in 2023 [1].");

    const { stored } = await file(
      r,
      {
        changes: [
          {
            kind: "append_to_section",
            targetSid: r.sid("1. Market size"),
            label: "a",
            uses: ["A1"],
          },
          { kind: "append_to_section", targetSid: r.sid("2. Players"), label: "b", uses: ["A1"] },
        ],
      },
      {
        writer: (user) =>
          user.includes("CHANGE: b")
            ? { markdown: "BYD sold 4.3 million cars [2].", conflicts: [] }
            : { markdown: "The global EV market reached $18.2B in 2025 [1].", conflicts: [] },
      }
    );
    const after = r.md();
    // The list stays a list, untouched; the new text follows it.
    expect(after).toContain(
      "- The global EV market was worth $16.1B in 2023 [1].\n- Sales grew fastest in China [1]."
    );
    expect(after.indexOf("Sales grew fastest")).toBeLessThan(after.indexOf("$18.2B in 2025"));
    expect(after).toContain("BYD sold 4.3 million cars");
    expect(stored.filing.entries.map((e) => e.where)).toEqual(["1. Market size", "2. Players"]);

    await r.port.undoFiling(DOC, undoPlan(stored));
    expect(r.md()).toBe(legacyMd);

    // The filing that made the parts, as stored then (with `fromList`, which the schema no longer has), undoes too.
    const legacy = {
      filing: {
        id: "fil-0",
        threadId: "t",
        documentId: DOC,
        documentTitle: "EV Market Report",
        createdReport: false,
        versionId: null,
        entries: [
          { changeId: "p1", where: "1. Market size", sid: null, kind: "new_part", what: "" },
          {
            changeId: "p2",
            where: "2. Players",
            sid: null,
            kind: "new_part",
            what: "",
            empty: true,
          },
        ],
        question: null,
        offPlan: null,
        fromList: { made: 2, existing: [] },
        next: [],
        notFiled: null,
        undone: false,
        costUsd: 0,
        createdAt: "2026-10-12T10:00:00.000Z",
      },
      internals: EMPTY_INTERNALS,
    } as unknown as StoredFiling;
    const undone = await r.port.undoFiling(DOC, undoPlan(legacy));
    expect(undone).toMatchObject({ ok: true });
    expect(r.md()).not.toContain("Market size");
    expect(r.md()).not.toContain("Players");
    expect(r.md()).toContain("Electric cars are a fast-growing share.");
  });
});

describe("filing: a real conflict is held, the rest is filed", () => {
  const CONFLICTED = report("The global EV market was worth $16.1B in 2025 [1].");
  const planner = (r: ReturnType<typeof yReport>) => ({
    changes: [
      {
        kind: "append_to_section",
        targetSid: r.sid("1 · Market size"),
        label: "size",
        uses: ["A1"],
      },
      { kind: "append_to_section", targetSid: r.sid("2 · Players"), label: "BYD", uses: ["A1"] },
    ],
  });
  const writer = (user: string) =>
    user.includes("Players")
      ? { markdown: "BYD sold 4.3 million cars [2].", conflicts: [] }
      : {
          markdown: "The global EV market reached $18.2B in 2025 [1].",
          conflicts: [{ existing: "$16.1B", incoming: "$18.2B" }],
        };
  const held = async () => {
    const r = yReport(CONFLICTED);
    const { stored } = await file(r, planner(r), { writer });
    return { r, stored };
  };

  it("holds the figure as a question and still writes everything else", async () => {
    const { r, stored } = await held();
    expect(stored.filing.question).toMatchObject({
      where: "1 · Market size",
      existing: { value: "$16.1B" },
      incoming: { value: "$18.2B" },
      answer: null,
    });
    expect(stored.filing.question!.text).toContain("Which should the simpledoc use?");
    expect(r.md()).not.toContain("$18.2B");
    expect(r.md()).toContain("BYD sold 4.3 million cars");
    expect(stored.filing.entries.map((e) => e.kind)).toEqual(["filled_planned_part"]);
  });

  it("'existing' writes nothing", async () => {
    const { r, stored } = await held();
    const n = r.writes.length;
    const out = await answerQuestion({ stored, choice: "existing", port: r.port });
    expect(out.ok && out.stored.filing.question!.answer).toBe("existing");
    expect(r.writes).toHaveLength(n);
    expect(r.md()).toContain("$16.1B in 2025");
    expect(r.md()).not.toContain("$18.2B");
  });

  it("'both' appends the incoming sentence beside the existing one", async () => {
    const { r, stored } = await held();
    const out = await answerQuestion({ stored, choice: "both", port: r.port });
    expect(out.ok).toBe(true);
    const md = r.md();
    expect(md).toContain("$16.1B in 2025");
    expect(md).toContain("$18.2B in 2025");
    expect(md.indexOf("$16.1B")).toBeLessThan(md.indexOf("$18.2B"));
  });

  it("'incoming' swaps the figure in that sentence; undo puts it back only while the sentence is unchanged", async () => {
    const { r, stored } = await held();
    const out = await answerQuestion({ stored, choice: "incoming", port: r.port });
    if (!out.ok) throw new Error(out.error);
    expect(r.md()).toContain("The global EV market was worth $18.2B in 2025");
    expect(r.md()).not.toContain("$16.1B");
    expect(out.stored.filing.entries.at(-1)).toMatchObject({ kind: "figure_updated" });

    // Undo exactly: the figure, the filled part and its placeholder.
    const undone = await r.port.undoFiling(DOC, undoPlan(out.stored));
    expect(undone.ok).toBe(true);
    expect(r.md()).toBe(yReport(CONFLICTED).md());
  });

  it("undo of an answered figure whose sentence changed since is refused, and writes nothing", async () => {
    const { r, stored } = await held();
    const out = await answerQuestion({ stored, choice: "incoming", port: r.port });
    if (!out.ok) throw new Error(out.error);
    const market = documentMap(r.json()).sections.find((s) => s.title === "1 · Market size")!;
    applySectionOps(r.ydoc, [
      {
        kind: "replace_section",
        sid: market.sid,
        expectHash: market.hash,
        markdown: "## 1 · Market size\n\nThe analyst rewrote this.",
      },
    ]);
    const md = r.md();
    const undone = await r.port.undoFiling(DOC, undoPlan(out.stored));
    expect(undone).toMatchObject({ ok: false, status: 409, reason: UNDO_CHANGED });
    expect(r.md()).toBe(md);
  });
});

describe("filing: off the plan", () => {
  const detour = {
    changes: [],
    offPlan: { topic: "water use", title: "Energy and water limits", uses: ["A1"] },
    next: [],
  };

  it("is offered with a suggested title and the lead's question for the first empty part; not offered when the caller says so", async () => {
    const r = yReport(ORIGINAL);
    const { stored } = await file(r, {
      ...detour,
      next: [
        { q: "How much water does a battery plant use?", startsPart: null },
        { q: "Who are the main EV makers?", startsPart: r.sid("2 · Players") },
      ],
    });
    expect(stored.filing.offPlan).toEqual({
      text: "Water use isn't part of the simpledoc's plan yet.",
      suggestedTitle: "Energy and water limits",
      nextPart: { where: "2 · Players", question: "Who are the main EV makers?" },
      answer: null,
    });
    // While Moe asks, nothing else goes under the answer.
    expect(stored.filing.next).toEqual([]);
    const again = await file(yReport(ORIGINAL), detour, { offerOffPlan: false });
    expect(again.stored.filing.offPlan).toBeNull();
    expect(again.stored.internals.offPlan).toMatchObject({ title: "Energy and water limits" });
  });

  it("no question for the empty part from the lead: no 'Back to the report' question is made up", async () => {
    const { stored } = await file(yReport(ORIGINAL), detour);
    expect(stored.filing.offPlan?.nextPart).toBeNull();
  });

  it("'add' makes a new numbered part before Sources and files the detour there, marked", async () => {
    const r = yReport(ORIGINAL);
    const { stored } = await file(r, detour);
    const loaded = await r.port.load(DOC);
    if (!loaded.ok) throw new Error("load");
    const out = await addAsPart({
      stored,
      from: "offPlan",
      doc: { json: loaded.json, map: loaded.map, analystEdited: [] },
      material: material(),
      call: model({
        planner: {},
        writer: () => ({ markdown: "BYD sold 4.3 million cars [2].", conflicts: [] }),
      }),
      port: r.port,
    });
    if (!out.ok) throw new Error(out.error);
    const md = r.md();
    expect(md).toMatch(/## 4 · Energy and water limits\s+BYD sold/);
    expect(md.indexOf("## 4 · Energy")).toBeLessThan(md.indexOf("## Sources"));
    expect(out.stored.filing.offPlan!.answer).toBe("add");
    expect(out.stored.filing.entries).toEqual([
      expect.objectContaining({ kind: "new_part", where: "4 · Energy and water limits" }),
    ]);
    expect(r.marked(stored.filing.id)).toBe(2);
  });

  it("offered once per detour; 'chat' mutes offers until a filing lands in the plan", () => {
    const f = (o: {
      entries?: number;
      offPlan?: "offered" | "found" | null;
      answer?: "chat" | "add" | null;
    }): FoundFiling =>
      ({
        messageId: "m",
        runId: "t",
        stored: {
          filing: {
            documentId: DOC,
            entries: Array.from({ length: o.entries ?? 0 }, () => ({})),
            offPlan: o.offPlan === "offered" ? { answer: o.answer ?? null } : null,
          },
          internals: { offPlan: o.offPlan ? { topic: "x" } : null },
        },
      }) as never;
    expect(mayOfferOffPlan([], DOC)).toBe(true);
    expect(mayOfferOffPlan([f({ entries: 1 })], DOC)).toBe(true);
    // The previous filing was off the plan (offered, or found but not offered): no offer now.
    expect(mayOfferOffPlan([f({ offPlan: "offered" })], DOC)).toBe(false);
    expect(mayOfferOffPlan([f({ offPlan: "found" })], DOC)).toBe(false);
    // "Keep it in the chat", then a filing that found nothing off the plan but filed nothing either: still muted.
    const chat = f({ offPlan: "offered", answer: "chat", entries: 1 });
    expect(mayOfferOffPlan([chat, f({})], DOC)).toBe(false);
    // A filing lands in the plan: offers again.
    expect(mayOfferOffPlan([chat, f({ entries: 1 })], DOC)).toBe(true);
  });
});

describe("filing: thread state and requests", () => {
  const row = (
    seq: number,
    role: "user" | "assistant",
    text: string,
    id = `00000000-0000-4000-8000-0000000000${10 + seq}`
  ) =>
    ({
      id,
      sequenceNum: seq,
      role,
      segments: text ? [{ type: "text", text }] : [],
      toolCalls: [],
      createdAt: new Date(),
    }) as unknown as ThreadMessageRow;
  const rows = [
    row(1, "user", "q1"),
    row(2, "assistant", "a1"),
    row(3, "user", "q2"),
    row(4, "assistant", "a2"),
  ];

  it("an answer any filing covered is never material again, whatever came of it; only 'Add to report' brings it back", () => {
    const tool = (seq: number, name: string, output: object, input: object = {}) =>
      ({
        ...row(seq, "assistant", ""),
        toolCalls: [{ name, output, input }],
      }) as unknown as ThreadMessageRow;
    const filing = (seq: number, id: string, input: object, output: object = {}) =>
      tool(
        seq,
        "moe_file",
        {
          id,
          threadId: "t",
          documentId: DOC,
          entries: [],
          question: null,
          offPlan: null,
          notFiled: null,
          ...output,
        },
        input
      );
    const thread = [
      row(1, "user", "Costco membership fee income?"),
      row(2, "assistant", "Costco reported $5,323 million in membership fees in fiscal 2025."),
      filing(3, "f1", { materialThroughSeq: 2 }, { entries: [{}] }),
      row(5, "user", "How much water do the warehouses use?"),
      row(6, "assistant", "Costco's warehouses use about 9 million cubic metres of water a year."),
      // The detour: offered, the analyst picked "Back to the report". Answer 6 is covered.
      filing(
        7,
        "f2",
        { materialThroughSeq: 6, answerSeqs: [6], offPlan: { topic: "Water use" } },
        { offPlan: { answer: "back" } }
      ),
      row(8, "user", "Some trackers say $5.4 billion?"),
      row(9, "assistant", "I couldn't confirm that figure from either source."),
    ];
    const seqs = (messages: ThreadMessageRow[], onlySeqs?: Set<number>) =>
      buildMaterial({
        messages,
        sources: [],
        documentId: DOC,
        sinceSeq: lastFilingSeq(filingsOf(messages), stateOf(messages).state),
        onlySeqs,
        noReuse: true,
      }).answers.map((x) => x.seq);
    expect(seqs(thread)).toEqual([9]);

    // Answer 9 filed nothing ("nothing fits": no filing stored): the thread's marker still covers it.
    const afterNine = [...thread, tool(10, "moe_file_state", { consumedThroughSeq: 9 })];
    expect(seqs(afterNine)).toEqual([]);
    // A forced filing ("Add to report") of answer 9 covers only that answer, and moves nothing.
    const forced = [
      ...thread,
      filing(10, "f3", { materialThroughSeq: 9, forced: true }, { entries: [{}] }),
    ];
    expect(seqs(forced)).toEqual([9]);
    // A failed filing ("Try again") covers nothing.
    const failed = [
      ...thread,
      filing(
        10,
        "f4",
        { materialThroughSeq: 9 },
        { notFiled: "Moe couldn't write to the simpledoc. Try again." }
      ),
    ];
    expect(seqs(failed)).toEqual([9]);
    // "Add to report" brings the detour's answer back.
    expect(seqs(afterNine, new Set([6]))).toEqual([6]);
  });

  it("forceMessageId: a uuid, seq:<n> or latest; anything else is invalid", () => {
    expect(resolveForceMessage(rows, rows[1]!.id)).toBe(2);
    expect(resolveForceMessage(rows, "seq:2")).toBe(2);
    expect(resolveForceMessage(rows, "latest")).toBe(4);
    expect(resolveForceMessage(rows, "seq:3")).toBeNull(); // a question, not an answer
    expect(resolveForceMessage(rows, "00000000-0000-4000-8000-0000000000ff")).toBeNull();
    expect(resolveForceMessage(rows, "newest")).toBe("invalid");
    expect(resolveForceMessage(rows, "seq:")).toBe("invalid");
  });

  it("11 Nov: a DOCX is made from the simpledoc the analyst attached, when they attached one", () => {
    const ATTACHED = "00000000-0000-4000-8000-0000000000a7";
    expect(docxSource(DOC, [ATTACHED])).toBe(ATTACHED);
    expect(docxSource(null, [ATTACHED, ATTACHED])).toBe(ATTACHED);
    // None, or several: the chat's own, as before.
    expect(docxSource(DOC, [])).toBe(DOC);
    expect(docxSource(DOC, [ATTACHED, "00000000-0000-4000-8000-0000000000a8"])).toBe(DOC);
  });

  it("an asked filing goes into the thread's report, else the open doc, which becomes the report", () => {
    const exploring = { ...EMPTY_STATE, exploring: true, documentId: DOC };
    expect(fileTarget(exploring, null)).toEqual({ documentId: DOC, adopt: false });
    expect(fileTarget(EMPTY_STATE, null)).toBeNull();
    expect(fileTarget(EMPTY_STATE, DOC)).toEqual({ documentId: DOC, adopt: true });
    // The state is read back from the thread's own tool call (no migration).
    const stateRow = {
      ...row(5, "assistant", ""),
      toolCalls: [
        { name: "moe_file_state", output: { documentId: DOC, exploring: true, asked: true } },
      ],
    } as unknown as ThreadMessageRow;
    expect(stateOf([...rows, stateRow]).state).toEqual({
      documentId: DOC,
      exploring: true,
      offPlanMuted: false,
      consumedThroughSeq: 0,
      nudges: [],
      facts: null,
      answerNext: null,
      answerReplies: null,
    });
    expect(stateOf(rows).state).toEqual(EMPTY_STATE);
  });

  it("an answer's next questions and replies are read back from the thread state; old aim fields are ignored", () => {
    const answerId = "00000000-0000-4000-8000-0000000000aa";
    const stateRow = (output: Record<string, unknown>) =>
      ({
        ...row(5, "assistant", ""),
        toolCalls: [{ name: "moe_file_state", output }],
      }) as unknown as ThreadMessageRow;
    const read = stateOf([
      ...rows,
      stateRow({
        asked: true,
        aimOptions: ["A market overview", "", 3, "An investment memo", "A third"],
        answerNext: { messageId: answerId, next: ["Who sells most pods?", "", "Why?", "More?"] },
        answerReplies: {
          messageId: answerId,
          replies: ["Investors.", "", "A client.", "Us.", "Them."],
        },
      }),
    ]).state;
    expect(read).not.toHaveProperty("aimOptions");
    expect(read.answerNext).toEqual({
      messageId: answerId,
      next: ["Who sells most pods?", "Why?", "More?"],
    });
    expect(read.answerReplies).toEqual({
      messageId: answerId,
      replies: ["Investors.", "A client.", "Us.", "Them."],
    });
    // Malformed or cleared: nothing pending, nothing shown.
    const bad = stateOf([
      ...rows,
      stateRow({
        aimOptions: null,
        answerNext: { messageId: "latest", next: ["x?"] },
        answerReplies: { messageId: answerId, replies: [] },
      }),
    ]).state;
    expect(bad.answerNext).toBeNull();
    expect(bad.answerReplies).toBeNull();
  });

  it("one filing at a time per thread; other threads run alongside; a failure never blocks the next", async () => {
    const q = new ThreadQueue();
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a = q.run("t1", async () => {
      log.push("a:start");
      await gate;
      log.push("a:end");
      throw new Error("boom");
    });
    const b = q.run("t1", async () => {
      log.push("b");
      return 2;
    });
    const c = q.run("t2", async () => {
      log.push("c");
      return 3;
    });
    expect(await c).toBe(3);
    expect(log).toEqual(["a:start", "c"]);
    release();
    await expect(a).rejects.toThrow("boom");
    expect(await b).toBe(2);
    expect(log).toEqual(["a:start", "c", "a:end", "b"]);
    await Promise.resolve();
    expect(q.size).toBe(0);
  });

  it("the filing planner prompt stays under 30k characters with the lead's inputs, whatever the sizes", () => {
    const r = yReport(ORIGINAL);
    const big = Array.from(
      { length: 400 },
      (_, i) => `## Part ${i}\n\nText ${i} with $${i}.5B.`
    ).join("\n\n");
    const json = applyMarkdownEdit(emptyStateUpdate(), "replace", `# T\n\n${big}`);
    const map = documentMap(deriveSnapshot(json).json);
    const huge: ThreadMessage[] = [
      THREAD[0]!,
      { ...THREAD[1]!, segments: [{ type: "text", text: "x ".repeat(50_000) }] },
    ];
    const user = plannerUserMessage({
      map,
      analystEdited: new Set(),
      instructions: "",
      material: buildMaterial({ messages: huge, sources: SOURCES, documentId: DOC }),
      planned: "1 · a\n".repeat(2_000),
      placeholders: placeholderSids(r.json()),
      mode: "filing",
      nextPart: { sid: "s2", where: "2 · Players" },
      lead: { briefing: "B ".repeat(3_000), chat: "Q: x?\n".repeat(5_000) },
    });
    expect(plannerSystem("filing").length + user.length).toBeLessThanOrEqual(FILING_PROMPT_CHARS);
    // A cut takes the lead's inputs (last), never the material.
    expect(user).toContain("MATERIAL — newest answer");
  });
});

describe("filing: one answer filed to two places", () => {
  it("each writer is told what the other writes; code does not delete a sentence for overlapping another change", async () => {
    const r = yReport(ORIGINAL);
    const { stored, call } = await file(
      r,
      {
        changes: [
          {
            kind: "append_to_section",
            targetSid: r.sid("1 · Market size"),
            label: "Add the 2025 size",
            what: "the 2025 size",
            uses: ["A1"],
          },
          {
            kind: "append_to_section",
            targetSid: r.sid("3 · Outlook"),
            label: "What the size means",
            what: "what the size means",
            uses: ["A1"],
          },
        ],
        offPlan: null,
      },
      {
        // Both writers read the same answer and both write its paragraph (today's walk); the Outlook one adds a point.
        writer: (user) =>
          user.includes("3 · Outlook")
            ? {
                markdown:
                  "The global EV market reached $18.2B in 2025, as the IEA reports [1]. BYD sold 4.3 million cars that year [2].\n\nAt this pace, electric cars keep gaining share of new-car sales.",
                conflicts: [],
              }
            : {
                markdown:
                  "The global EV market reached $18.2B in 2025 [1]. BYD sold 4.3 million cars [2].",
                conflicts: [],
              },
      }
    );
    // Each writer is told what the other writes.
    const writerUsers = call.calls
      .filter((c) => !String(c.messages[0]?.content).includes("You plan"))
      .map((c) => String(c.messages[1]?.content));
    expect(writerUsers[0]).toContain(
      "OTHER CHANGES IN THIS UPDATE (other writers write these; leave their material to them)\n- 3 · Outlook: what the size means"
    );
    expect(writerUsers[1]).toContain("- 1 · Market size: the 2025 size");
    // Code does not delete a sentence two writers both wrote (the old 70%-overlap rule is gone): the writers are told
    // what the others write, and the analyst reads the filing.
    expect(r.md()).toContain("At this pace, electric cars keep gaining share of new-car sales.");
    expect(r.md().split("$18.2B").length - 1).toBe(2);
    expect(stored.filing.entries.map((e) => e.where)).toEqual(["1 · Market size", "3 · Outlook"]);
  });
});

describe("filing: a contents list Moe wrote", () => {
  const TOC =
    "**Table of contents**\n\n1. Market size\n2. Players\n   - Chinese makers\n   - Western makers\n3. Outlook";

  async function fileToc(r: ReturnType<typeof yReport>, toc = TOC, createdReport = true) {
    const loaded = await r.port.load(DOC);
    if (!loaded.ok) throw new Error("load");
    return fileContents({
      filingId: "fil-toc",
      threadId: "t",
      documentId: DOC,
      docTitle: "EV market 2025",
      doc: { json: loaded.json, map: loaded.map, analystEdited: [], title: loaded.title },
      entries: contentsOf(toc)!.entries,
      createdReport,
      port: r.port,
    });
  }

  it("each entry becomes a numbered part with To come under it, no model call; answers then fill them", async () => {
    const r = yReport("");
    await r.port.createSimpleDocFromMarkdown("w", "EV market 2025", "");
    const stored = await fileToc(r);
    expect(stored.filing).toMatchObject({ createdReport: true, notFiled: null });
    expect(stored.filing.entries.map((e) => [e.where, e.kind, e.empty])).toEqual([
      ["1 · Market size", "new_part", true],
      ["2 · Players", "new_part", true],
      ["3 · Outlook", "new_part", true],
    ]);
    const headings = [...r.md().matchAll(/^(#+) (.+)$/gm)].map((m) => `${m[1]} ${m[2]}`);
    expect(headings).toEqual([
      "## 1 · Market size",
      "## 2 · Players",
      "### Chinese makers",
      "### Western makers",
      "## 3 · Outlook",
    ]);
    // The leaves are planned parts, as the report's own plan would be.
    expect(placeholderSids(r.json()).size).toBe(4);
    expect(r.marked("fil-toc")).toBeGreaterThan(0);
    const loaded = await r.port.load(DOC);
    if (!loaded.ok) throw new Error("not loaded");
    expect(reportFacts("d", loaded)).toMatchObject({
      title: "EV market 2025",
      parts: [
        expect.objectContaining({ where: "1 · Market size" }),
        expect.objectContaining({ where: "2 · Players" }),
        expect.objectContaining({ where: "3 · Outlook" }),
      ],
    });

    // The next filing fills a planned part in place of "To come".
    const { stored: next } = await file(r, {
      changes: [
        {
          kind: "append_to_section",
          targetSid: r.sid("1 · Market size"),
          label: "size",
          uses: ["A1"],
        },
      ],
    });
    expect(next.filing.entries).toEqual([
      expect.objectContaining({ kind: "filled_planned_part", where: "1 · Market size" }),
    ]);
    expect(r.md()).toContain("## 1 · Market size\n\nThe global EV market reached $18.2B in 2025");
    expect(r.md().match(/To come/g)).toHaveLength(3);
  });

  it("Undo takes the parts out", async () => {
    const r = yReport("");
    await r.port.createSimpleDocFromMarkdown("w", "EV market 2025", "");
    const stored = await fileToc(r);
    const out = await r.port.undoFiling(DOC, undoPlan(stored));
    expect(out.ok).toBe(true);
    expect(r.md()).not.toMatch(/Market size|Players|Outlook/);
  });

  it("a part the report has is not made again; a new entry under it goes into it; new parts follow in order", async () => {
    const r = yReport(ORIGINAL);
    const stored = await fileToc(
      r,
      "- Market size\n- Players\n  - Chinese makers\n- Pricing\n- Outlook",
      false
    );
    expect(stored.filing.entries.map((e) => [e.where, e.kind])).toEqual([
      ["4 · Pricing", "new_part"],
      ["2 · Players", "added_to_part"],
    ]);
    const headings = [...r.md().matchAll(/^(#+) (.+)$/gm)].map((m) => `${m[1]} ${m[2]}`);
    expect(headings).toEqual([
      "# EV Market Report",
      "## 1 · Market size",
      "## 2 · Players",
      "### Chinese makers",
      "## 3 · Outlook",
      "## 4 · Pricing",
      "## Sources",
    ]);
    // Nothing new at all: said plainly, nothing written.
    const again = await fileToc(r, "- Market size\n- Outlook", false);
    expect(again.filing.entries).toEqual([]);
    expect(again.filing.notFiled).toBe("Nothing was added: the simpledoc already has those parts.");
  });

  it("content Moe places: into the part it names (by name or number), else a new part", async () => {
    const r = yReport(ORIGINAL);
    const loaded = await r.port.load(DOC);
    if (!loaded.ok) throw new Error("load");
    const doc = { json: loaded.json, map: loaded.map, analystEdited: [] };
    expect(contentChanges(doc, { part: "Players", title: null }, ["A1"])).toEqual([
      expect.objectContaining({ kind: "append_to_section", targetSid: r.sid("2 · Players") }),
    ]);
    expect(contentChanges(doc, { part: "part 3", title: null }, ["A1"])).toEqual([
      expect.objectContaining({ kind: "append_to_section", targetSid: r.sid("3 · Outlook") }),
    ]);
    expect(contentChanges(doc, { part: null, title: "Pricing" }, ["A1"])).toEqual([
      expect.objectContaining({ kind: "add_section", title: "4 · Pricing", level: 2 }),
    ]);
    expect(contentChanges(doc, { part: null, title: null }, ["A1"])).toBeUndefined();
  });
});
