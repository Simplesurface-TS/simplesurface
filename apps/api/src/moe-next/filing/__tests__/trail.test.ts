/**
 * #97 — "Add to report" keeps the evidence trail. Step 1: nothing goes in silently, and parts keep their order.
 * Replayed on the staging thread's facts (trail-fixture.ts) with a scripted model: no paid call.
 */
import { describe, expect, it } from "vitest";
import { documentMap, markdownToDoc } from "@simplesurface/simpledoc";
import { buildMaterial, type ThreadMessage } from "../../update/material.js";
import { placeNewParts } from "../../update/outline.js";
import { addAsPart, NOT_ADDED, runFiling, undoPlan } from "../engine.js";
import { DOC, model, yReport, type Script } from "./helpers.js";
import {
  B_PARTS,
  TRAIL_REPORT,
  TRAIL_SOURCES,
  TRAIL_THREAD,
  trailWriter,
} from "./trail-fixture.js";

const bMaterial = () =>
  buildMaterial({
    messages: TRAIL_THREAD,
    sources: TRAIL_SOURCES,
    documentId: DOC,
    sinceSeq: 2,
    noReuse: true,
  });

async function fileB(
  r: ReturnType<typeof yReport>,
  planner: Record<string, unknown>,
  extra: Partial<Parameters<typeof runFiling>[0]> & { writer?: Script["writer"] } = {}
) {
  const loaded = await r.port.load(DOC);
  if (!loaded.ok) throw new Error("load");
  const call = model({ planner, writer: extra.writer ?? trailWriter });
  const out = await runFiling({
    filingId: "fil-b",
    threadId: "t",
    documentId: DOC,
    docTitle: loaded.map.title,
    doc: { json: loaded.json, map: loaded.map, analystEdited: [] },
    material: bMaterial(),
    answerAt: null,
    force: false,
    offerOffPlan: true,
    createdReport: false,
    call,
    port: r.port,
    ...extra,
  });
  return { ...out, call };
}

const bPlanner = {
  changes: B_PARTS.map((title) => ({
    kind: "add_section",
    afterSid: null,
    title,
    level: 2,
    label: `Add ${title}`,
    what: "",
    uses: ["A1"],
  })),
  offPlan: { topic: "Market entry implications", title: "Implications for market entry", uses: [] },
};

/** One answer of the thread, as material: a cited finding, or chat talk. */
const answerMaterial = (segments: ThreadMessage["segments"]) =>
  buildMaterial({
    messages: [{ sequenceNum: 6, role: "assistant", segments, toolCalls: [] }],
    sources: TRAIL_SOURCES,
    documentId: DOC,
  });
const finding = () =>
  answerMaterial([
    { type: "text", text: "Harris County signed a $2.5M procurement platform contract" },
    { type: "cite", sourceIds: ["s5"] },
    { type: "text", text: "." },
  ]);

const headings = (md: string) => [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim());

describe("#97 step 1 — parts keep their order, nothing goes in silently", () => {
  it("files B's parts in the order of their numbers, makes the empty part 1, and shows the line with the question", async () => {
    const r = yReport(TRAIL_REPORT);
    const { stored } = await fileB(r, bPlanner);
    expect(headings(r.md()).filter((h) => h !== "Sources")).toEqual([
      "1. Executive summary",
      "2. Market definition",
      "3. Market size",
      "4. How buyers buy",
      "5. Competitors",
      "6. Public buyers",
      "7. Pricing",
    ]);
    // Part 1 is there with nothing under it, and the line names it.
    expect(r.md()).toMatch(/## 1\. Executive summary\s+## 2\. Market definition/);
    const one = stored.filing.entries.find((e) => e.where === "1. Executive summary");
    expect(one).toMatchObject({ kind: "new_part", empty: true });
    expect(stored.filing.entries).toHaveLength(7);
    // The off-plan question and the filed line both stand: nothing went in unseen.
    expect(stored.filing.offPlan?.text).toBe(
      "Market entry implications isn't part of the simpledoc's plan yet."
    );
    expect(stored.filing.notAdded ?? null).toBeNull();
    // Every filed part gets a headline from its first sentence; the empty part has none.
    const map = documentMap(r.json());
    const head = (t: string) => map.sections.find((s) => s.title === t)?.headline ?? null;
    expect(head("2. Market definition")).toBe(
      "Procurement software sold to mid-market manufacturers"
    );
    expect(head("1. Executive summary")).toBeNull();
    // Undo takes out exactly those parts.
    await r.port.undoFiling(DOC, undoPlan(stored));
    expect(headings(r.md()).filter((h) => h !== "Sources")).toEqual([]);
  });

  it("a new part with no number and no anchor goes at the end, after the parts already there", async () => {
    const r = yReport(`${TRAIL_REPORT}\n## 1. Scope\n\nUS only.\n\n## 2. Size\n\nSmall.\n`);
    await fileB(
      r,
      {
        changes: [
          {
            kind: "add_section",
            afterSid: null,
            title: "Buyers",
            level: 2,
            label: "b",
            uses: ["A1"],
          },
        ],
      },
      { writer: () => ({ markdown: "Most buyers order by email.", conflicts: [] }) }
    );
    expect(headings(r.md())).toEqual(["1. Scope", "2. Size", "Buyers"]);
  });

  it("an answer that fits no part, with no question shown, says so and can go in as a part", async () => {
    const r = yReport(`${TRAIL_REPORT}\n## 1. Scope\n\nUS only.\n`);
    // The detour was offered on the previous filing: this time it is not asked again.
    const { stored } = await fileB(
      r,
      { ...bPlanner, changes: [] },
      { offerOffPlan: false, material: finding() }
    );
    expect(stored.filing.entries).toEqual([]);
    expect(stored.filing.offPlan).toBeNull();
    expect(stored.filing.notAdded).toEqual({
      text: NOT_ADDED.fitsNoPart,
      suggestedTitle: "Implications for market entry",
      answer: null,
    });
    const loaded = await r.port.load(DOC);
    if (!loaded.ok) throw new Error("load");
    const out = await addAsPart({
      stored,
      from: "notAdded",
      doc: { json: loaded.json, map: loaded.map, analystEdited: [] },
      material: finding(),
      call: model({
        planner: {},
        writer: () => ({ markdown: "Enter through public buyers.", conflicts: [] }),
      }),
      port: r.port,
    });
    if (!out.ok) throw new Error(out.error);
    expect(out.stored.filing.notAdded?.answer).toBe("add");
    expect(headings(r.md())).toEqual(["1. Scope", "Implications for market entry"]);
  });

  it("an answer with nothing new says 'nothing new', never a silent filing", async () => {
    const r = yReport(TRAIL_REPORT);
    const { stored } = await fileB(r, { changes: [], offPlan: null }, { material: finding() });
    expect(stored.filing.notAdded?.text).toBe(NOT_ADDED.nothingNew);
  });

  it("says nothing under chat talk; a numbered list is an ordinary answer", async () => {
    const r = yReport(TRAIL_REPORT);
    // Answer B is a numbered list with sources: nothing is guessed from its shape.
    const list = await fileB(r, { changes: [], offPlan: null });
    expect(list.stored.filing.notAdded?.text).toBe(NOT_ADDED.nothingNew);
    for (const text of [
      'The Excel is ready to start: it is made from "Untitled simple.doc" and holds 46 figures and the market-size table.',
      'The table of contents is now in "Untitled simple.doc" as nine parts (Executive summary through Market entry implications).',
    ]) {
      const talk = await fileB(
        r,
        { changes: [], offPlan: null },
        { material: answerMaterial([{ type: "text", text }]) }
      );
      expect(talk.stored.filing.notAdded, text).toBeUndefined();
      expect(talk.stored.filing.entries).toEqual([]);
    }
  });

  it("an existing part gets a headline when it has none, keeps the analyst's, and undo takes Moe's off", async () => {
    const r = yReport(
      `${TRAIL_REPORT}\n## 1. Scope <!-- ss {"sid":"scope00001","headline":"The analyst's own"} -->\n\nUS only.\n\n## 2. Size <!-- ss {"sid":"size000001"} -->\n\nSmall.\n`
    );
    const { stored } = await fileB(
      r,
      {
        changes: [
          { kind: "append_to_section", targetSid: "scope00001", label: "a", uses: ["A1"] },
          { kind: "append_to_section", targetSid: "size000001", label: "b", uses: ["A1"] },
        ],
      },
      {
        writer: (user) => ({
          markdown: user.includes("US only")
            ? "Buyers are mid-market manufacturers."
            : "The market grew steadily in 2025.",
          conflicts: [],
        }),
      }
    );
    const head = (sid: string) =>
      documentMap(r.json()).sections.find((s) => s.sid === sid)?.headline ?? null;
    expect(head("scope00001")).toBe("The analyst's own");
    expect(head("size000001")).toBe("The market grew steadily in 2025");
    await r.port.undoFiling(DOC, undoPlan(stored));
    expect(head("size000001")).toBeNull();
    expect(head("scope00001")).toBe("The analyst's own");
  });
});

describe("placeNewParts", () => {
  const map = (md: string) => documentMap(markdownToDoc(md));
  it("puts a numbered part after the highest-numbered part below it, else before the lowest above it", () => {
    const m = map(
      '# T\n\n## 2. B <!-- ss {"sid":"bbbbbbbbbb"} -->\n\nb\n\n## 5. E <!-- ss {"sid":"eeeeeeeeee"} -->\n\ne\n'
    );
    const [b, e] = m.sections.filter((s) => s.number).map((s) => s.sid);
    const out = placeNewParts(m, [
      { id: "c1", title: "4. D", level: 2, afterSid: null, sid: "d", markdown: "## 4. D" },
      { id: "c2", title: "1. A", level: 2, afterSid: null, sid: "a", markdown: "## 1. A" },
      { id: "c3", title: "3. C", level: 2, afterSid: null, sid: "c", markdown: "## 3. C" },
      { id: "c4", title: "Notes", level: 2, afterSid: null, sid: null, markdown: "## Notes" },
    ]);
    expect(out.get("c1")).toMatchObject({ kind: "insert_after", afterSid: b });
    expect(out.get("c2")).toMatchObject({ kind: "insert_after", afterSid: null });
    // 3 follows 2, ahead of the new 4.
    expect(out.get("c3")).toMatchObject({ kind: "insert_after", afterSid: b });
    expect(out.get("c4")).toMatchObject({ kind: "insert_end" });
    expect(e).toBeTruthy();
  });
});
