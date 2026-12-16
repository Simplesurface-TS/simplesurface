/**
 * The document sub-agents: Word (the writer, no model) and PowerPoint (today's slide maker behind the agent contract,
 * driven here by a scripted model client: no paid call). Plus every registered agent's AGENT.md and skills.
 */
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { offerQuestionSchema } from "@simplesurface/shared";
import type { CallOpts } from "../../moe-next/llm.js";
import { briefingOf, takeSnapshot } from "../briefing.js";
import { docxAgent, unresolvedCitations } from "../docx.js";
import { agentFor, madeFormats } from "../index.js";
import {
  chatSlidesQuestions,
  estimateSlidesUsd,
  makeSlidesFromChat,
  pptxAgent,
  SLIDE_STEPS,
} from "../pptx.js";
import { planOf } from "../../slide-maker/plan-file.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import { agentKit, readAgentKit, skillsRoot } from "../skills.js";
import type { AgentDeps } from "../types.js";
import { DOC_ID, REPORT_MD, reportJson, snapshotOf } from "./helpers.js";

const noModel: AgentDeps["model"] = {
  chatJSON: async () => {
    throw new Error("no model call expected");
  },
};

function depsWith(over: Partial<AgentDeps> = {}) {
  const steps: number[] = [];
  let spent = 0;
  const controller = new AbortController();
  const deps: AgentDeps = {
    onStep: (i) => steps.push(i),
    onSpend: (usd) => (spent += usd),
    signal: controller.signal,
    model: noModel,
    ...over,
  };
  return { deps, steps, controller, spent: () => spent };
}

describe("the agents' files", () => {
  it("finds the skills root and reads every registered agent's AGENT.md and skills cleanly", async () => {
    // The repository's packages/shared/skills, or the installed package's copy of it.
    expect(skillsRoot()).toMatch(/shared[\\/]skills$/);
    const design = await agentKit("design");
    expect(design.agent.name).toBe("slides");
    expect(design.agent.metadata).toMatchObject({ format: "pptx", model: "deepseek-v4-pro" });
    expect(design.agent.body.split(/\s+/).length).toBeLessThan(150);
    expect(design.skills.map((s) => s.name)).toContain("reading-standard");
    const word = await agentKit("word");
    expect(word.agent.metadata).toMatchObject({ format: "docx", model: "none" });
  });

  it("refuses a kit with no AGENT.md", async () => {
    await expect(readAgentKit(skillsRoot()!, "no-such-agent")).rejects.toThrow(/No AGENT.md/);
  });
});

describe("Word", () => {
  it("embeds a picture in the report through the job's image reader", async () => {
    const src = "https://api.example.test/api/images/11111111-1111-4111-8111-111111111111";
    const md = REPORT_MD.replace(
      "| Brand |",
      `![Pod shelf in a discounter](${src})

The shelf above.

| Brand |`
    );
    const reads: string[] = [];
    // A 1×1 PNG header is enough for the writer to size the picture.
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64"
    );
    const { deps } = depsWith({
      readImage: async (s) => {
        reads.push(s);
        return { bytes: new Uint8Array(png), mimeType: "image/png", widthPx: 800, heightPx: 600 };
      },
    });
    const made = await docxAgent.make(
      briefingOf(snapshotOf(md), { skipEmptyParts: false }),
      {},
      deps
    );
    expect(reads).toEqual([src]);
    const files = unzipSync(new Uint8Array(made.bytes));
    expect(Object.keys(files)).toContain("word/media/image1.png");
    const doc = strFromU8(files["word/document.xml"]!);
    expect(doc).toContain(`descr="Pod shelf in a discounter"`);
    expect(doc).toContain("The shelf above.");
    expect(doc.indexOf("<w:drawing>")).toBeLessThan(doc.indexOf("The shelf above."));
  });

  it('is free, asks nothing, and makes the report as a .docx: no "To come", Sources last, no Summary repeating the whole of it', async () => {
    const s = snapshotOf();
    expect(docxAgent.quote(s)).toEqual({ usd: 0, units: "3 parts, 56 words" });
    expect(docxAgent.questions(s)).toEqual([]);
    const { deps, steps, spent } = depsWith();
    const made = await docxAgent.make(briefingOf(s, { skipEmptyParts: false }), {}, deps);
    expect(steps).toEqual([0, 1]);
    expect(spent()).toBe(0);
    expect(made.fileName).toBe("Coffee pods, Germany.docx");
    expect(made.mime).toMatch(/wordprocessingml/);
    expect(made.flags).toEqual(['Left out, still "To come": 2 · Suppliers.']);
    const files = unzipSync(new Uint8Array(made.bytes));
    const body = strFromU8(files["word/document.xml"]!);
    expect(body).toContain("Market size");
    // No length asked: every part is whole, so a Summary of their lead sentences would only repeat them (11 Nov).
    expect(body).not.toContain("Summary");
    expect(body).not.toContain("To come");
    expect(body).toContain("Euromonitor");
  });

  it("says which citations have no entry in Sources", () => {
    const s = snapshotOf(REPORT_MD.replace("[2]", "[7]").replace("for ten [1]", "for ten [9]"));
    const b = briefingOf(s, { skipEmptyParts: false });
    expect(unresolvedCitations(b)).toBe("2 citations have no entry in Sources: [7] and [9].");
  });

  it("leaves out what the report marks as having no source, and names how many figures that was", async () => {
    const md = REPORT_MD.replace(
      "Private label holds 21% of pod sales",
      "Private label holds 21% (to check: not found in the cited source's stored text) of pod sales"
    )
      .replace("up from 17% in 2023.", "up from 17% in 2023 (no source).")
      .replace("| Nespresso | 38% |", "| Nespresso | 38% (no source) |");
    const { deps } = depsWith();
    const made = await docxAgent.make(
      briefingOf(snapshotOf(md), { skipEmptyParts: false }),
      {},
      deps
    );
    const body = strFromU8(unzipSync(new Uint8Array(made.bytes))["word/document.xml"]!);
    expect(body).not.toMatch(/to check|no source/);
    // The sentence and the table row that carried a marked figure are out; the rest of the part stays.
    expect(body).not.toContain("Private label holds 21%");
    expect(body).not.toContain("Nespresso");
    expect(body).toContain("The German coffee pod market reached");
    // Left out silently (CEO, 22 Oct): no card line about removed figures.
    expect(made.flags.join(" ")).not.toMatch(/no source/);
  });

  it("stops when asked", async () => {
    const { deps, controller } = depsWith();
    controller.abort(new Error("stop"));
    await expect(
      docxAgent.make(briefingOf(snapshotOf(), { skipEmptyParts: false }), {}, deps)
    ).rejects.toThrow("stop");
  });
});

/* ───────────── PowerPoint: the slide maker, with the fake model (no paid call) ───────────── */

const sampleDoc = readFileSync(
  new URL("../../slide-maker/__tests__/fixtures/sample-doc.md", import.meta.url),
  "utf8"
);

describe("PowerPoint", () => {
  // The sample simpledoc as Moe files it: every sentence cites its source (a simpledoc part's uncited sentence is never
  // slide material, Phase 1 S2). The chat holds no page for it, so no figure is checked against a ledger.
  const cited = (md: string) =>
    md
      .split("\n")
      .map((l) => (!l.trim() || /^\s*(#|\|)/.test(l) ? l : l.replace(/([.!?])(?=\s|$)/g, " [1]$1")))
      .join("\n");
  const report = () =>
    takeSnapshot({
      documentId: DOC_ID,
      fallbackTitle: "Quick commerce",
      json: reportJson(
        "# India Quick-Commerce\n\nFor the investment committee. Should we back the category leader.\n\n" +
          cited(
            sampleDoc
              .split("\n")
              .filter((l) => !l.startsWith(">") && !l.startsWith("# "))
              .join("\n")
          ) +
          "\n\n## Sources\n\n1. [Quick commerce source](https://example.com/qc)\n"
      ),
      takenAt: "2026-10-08T10:42:00.000Z",
    });

  /** The sample simpledoc's parts, one slide each, in its order: an outline of `n` rows over them. */
  const PARTS = [
    "Executive summary",
    "The GMV build: four platforms, one race for density",
    "Where the unit economics actually break",
    "Order economics: from a ₹55 loss to a ₹6 profit",
    "Dark-store expansion: chasing tier-2 and tier-3 density",
    "What the reset means for capital and cap tables",
    "Outlook and risks",
  ];
  const outline = (n: number) =>
    JSON.stringify(
      Array.from({ length: n }, (_, i) => ({
        title: `The point of slide ${i + 2}`,
        from: { parts: [PARTS[i % PARTS.length]!] },
      }))
    );
  const deckOf = (answers: Record<string, string>, deps: AgentDeps) =>
    makeSlidesFromChat({
      title: "India Quick-Commerce",
      sources: async () => ({ messages: [], sessionSources: [], report: report() }),
      answers,
      deps,
    });

  it("prices planning plus each slide of the outline, and names only who reads it, as a line", () => {
    const s = report();
    const rows = (n: number) =>
      Array.from({ length: n }, () => ({ title: "x", from: { parts: ["Outlook and risks"] } }));
    // The outline's rows plus the cover price the file, and grow the price with it.
    expect(pptxAgent.quote(s, { outline: rows(39) })).toEqual({
      usd: estimateSlidesUsd(40),
      units: "40 slides",
    });
    expect(estimateSlidesUsd(40)).toBeGreaterThan(estimateSlidesUsd(15));
    const qs = chatSlidesQuestions({ outline: rows(11), reader: "Our lenders" });
    // One option: the card writes the plain line "For Our lenders" from the id; Start still sends it as the reader.
    expect(qs.map((x) => [x.id, x.label, x.options, x.picked])).toEqual([
      ["reader", "Who reads it", ["Our lenders"], "Our lenders"],
    ]);
    for (const x of qs) offerQuestionSchema.parse(x);
    // Never a template audience, and never a count to pick.
    expect(chatSlidesQuestions({ outline: rows(11) })).toEqual([]);
  });

  it("a title Moe wrote that loses a figure stays silent; the same title the analyst edited on the card is named (sprint B)", async () => {
    const rows = (signed: boolean) =>
      JSON.stringify(
        Array.from({ length: 3 }, (_, i) => ({
          title: `The point of slide ${i + 2}`,
          from: { parts: [PARTS[i % PARTS.length]!] },
          ...(signed && i === 0 ? { signed: true } : {}),
        }))
      );
    const made = async (signed: boolean) =>
      deckOf({ outline: rows(signed) }, depsWith({ model: fakeModel().model }).deps);
    // "slide 2" is read as a typed figure today (the shared reader), so the build takes its "2" out.
    expect((await made(false)).resultLine).toBe("4 slides made, as asked.");
    expect((await made(true)).resultLine).toMatch(/^4 slides made, as asked\. Slide 2's title /);
  });

  it("makes the slides through the model client it is given, with the steps, the spend and the outcome", async () => {
    const fake = fakeModel();
    const previews: unknown[][] = [];
    const { deps, steps, spent } = depsWith({
      model: fake.model,
      onPreview: (p) => previews.push(p),
    });
    const made = await deckOf({ outline: outline(8), reader: "Investment committee" }, deps);
    expect(made.mime).toMatch(/presentationml/);
    expect(made.units).toBe("9 slides");
    expect(made.resultLine).toBe("9 slides made, as asked.");
    expect(previews).toHaveLength(1);
    const files = unzipSync(new Uint8Array(made.bytes));
    expect(strFromU8(files["ppt/slides/slide1.xml"]!)).toContain("FOR INVESTMENT COMMITTEE");
    // The plan travels in the file, so one slide can be changed later.
    expect(planOf(made.bytes)?.plan.slides).toHaveLength(8);
    // Moe's own writing only: the simpledoc's parts the rows name.
    expect(planOf(made.bytes)!.facts.sources.every((x) => /^R\d+$/.test(x.id))).toBe(true);
    expect(spent()).toBeCloseTo(fake.log.length * 0.001, 9);
    expect(steps[0]).toBe(0);
    expect(steps).toEqual([...steps].sort((a, z) => a - z));
    expect(Math.max(...steps)).toBeLessThan(SLIDE_STEPS.length);
    expect(made.trace.reduce((n, t) => n + t.usd, 0)).toBeCloseTo(fake.log.length * 0.001, 9);
  }, 60_000);

  it("puts the design check in the job's outcome, on the tier's slides_review model; the card line is as before", async () => {
    const fake = fakeModel();
    const reviewModels: string[] = [];
    let looks = 0;
    const model: AgentDeps["model"] = {
      chatJSON: (async (o: CallOpts) => {
        const system = o.messages[0]?.content;
        if (typeof system === "string" && system.startsWith("You review rendered slides")) {
          reviewModels.push(o.model);
          looks++;
          return {
            data: {
              flags:
                looks === 1
                  ? [{ slide: 4, severity: "high", message: "Text runs off", fix: "Cut a bullet" }]
                  : [{ slide: 4, severity: "medium", message: "Still tight" }],
            },
            calls: [],
          };
        }
        return (fake.model.chatJSON as unknown as (o: CallOpts) => Promise<unknown>)(o);
      }) as AgentDeps["model"]["chatJSON"],
    };
    const render = async (bytes: Buffer) =>
      Object.keys(unzipSync(new Uint8Array(bytes)))
        .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
        .map((_, i) => ({ n: i + 1, png: Buffer.from("png") }));
    const { deps } = depsWith({ model, render, tier: "serious" });
    const made = await deckOf({ outline: outline(5) }, deps);
    expect(reviewModels.length).toBeGreaterThan(0);
    expect(new Set(reviewModels)).toEqual(new Set(["glm-5.3-flash"]));
    expect(made.outcome?.designCheck).toMatchObject({
      ran: true,
      found: 1,
      fixRound: true,
      changed: [4],
      left: 1,
      findings: [{ page: 4, text: "Still tight", severity: "medium" }],
    });
    expect(made.outcome?.problems).toEqual([{ page: 4, text: "Still tight", severity: "medium" }]);
    // The card's line is unchanged in form.
    expect(made.flags).toEqual(["Worth a look: slide 4."]);
  }, 60_000);

  it("changes one slide of a file it made; says plainly when a file has no plan", async () => {
    const fake = fakeModel();
    const b = briefingOf(report(), { skipEmptyParts: true });
    const made = await deckOf({ outline: outline(7) }, depsWith({ model: fake.model }).deps);
    const edit = JSON.stringify({ fileId: "doc-1", slide: 3, change: "Plainer" });
    const { deps } = depsWith({ model: fake.model, readDocument: async () => made.bytes });
    const changed = await pptxAgent.make(b, { edit }, deps);
    expect(changed.summary).toBe("Slide 3 changed; the other 7 are as they were.");
    // A file the old maker made (or one saved again in the editor) has no plan.
    const old = depsWith({
      model: fake.model,
      readDocument: async () => Buffer.from("PK old"),
    }).deps;
    await expect(pptxAgent.make(b, { edit }, old)).rejects.toThrow(/no slide plan in it/);
  }, 60_000);

  it("stops at once when the signal is aborted mid-run", async () => {
    const controller = new AbortController();
    const fake = fakeModel();
    const inner = fake.model.chatJSON as (o: CallOpts) => Promise<unknown>;
    let calls = 0;
    const { deps } = depsWith({
      signal: controller.signal,
      model: {
        chatJSON: (async (o: CallOpts) => {
          calls++;
          controller.abort(new Error("stopped by the analyst"));
          return inner(o);
        }) as AgentDeps["model"]["chatJSON"],
      },
    });
    await expect(deckOf({ outline: outline(6) }, deps)).rejects.toThrow();
    expect(calls).toBe(1);
  }, 60_000);

  it("a new deck is never made from the simpledoc alone: with no outline it is refused before any model call", async () => {
    const { deps } = depsWith();
    const b = briefingOf(report(), { skipEmptyParts: true });
    await expect(
      pptxAgent.make(b, { reader: "Board members", look: "Monsoon" }, deps)
    ).rejects.toThrow(/Ask Moe for the outline again/);
    await expect(deckOf({ reader: "Board members" }, deps)).rejects.toThrow(
      /Ask Moe for the outline again/
    );
  });

  it("is registered for slides and Word; Excel is made from the chat by the file maker", () => {
    expect(agentFor("pptx")).toBe(pptxAgent);
    expect(agentFor("docx")).toBe(docxAgent);
    expect(agentFor("xlsx")).toBeNull();
    expect(madeFormats()).toEqual(["pptx", "docx", "xlsx"]);
  });
});
