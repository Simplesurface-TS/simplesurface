/**
 * Walk 11 Nov (#1099): "From Atlas Copco's 2024 annual report, build an .xlsx revenue model…". Moe read and cited the
 * 2024 business-area revenues, but the offer passed them to the maker as "Moe's assumptions" with no source, one was
 * pinned on the analyst, the card's note read "Moe's assumption: adjust as needed): base 4% CAGR…", the card showed
 * twice, and the file was named after the request's words. No database, no network, no model call.
 */
import { describe, expect, it } from "vitest";
import { addPassage, newEvidence, webSource } from "../../moe-next/evidence.js";
import { clausesOf, moesAssumptionNote, offerArgs, unmarked } from "../../moe-next/asks.js";
import { sourceOf } from "../../moe-next/sourced-figures.js";
import { requestOf } from "../../document-agents/make-file.js";
import { requestText } from "../job.js";
import { gatherMaterial } from "../material.js";
import { safeFileTitle } from "../loop.js";
import { XLSX_SKILL } from "../skills/xlsx.js";
import { chatFileTitle, createOffer, excelTitle, type PlacedOffer } from "../../lib/file-jobs.js";
import { fakeServices, THREAD, USER, WS } from "../../document-agents/__tests__/helpers.js";
import type { ThreadMessage } from "../../moe-next/update/material.js";

const ASK =
  "From Atlas Copco's 2024 annual report, build an .xlsx revenue model: 2024 revenue by business area as inputs, base, high and low growth cases to 2029, and the 2029 total for each case.";
const REPORT_URL = "https://www.atlascopcogroup.com/q4-2024-report.pdf";
/** The Q4 report as a PDF's text: Swedish grouping (a space between thousands), its page labels. */
const REPORT = [
  "Page 1:",
  "Atlas Copco Group Q4 2024. Orders received increased 4% organically in the quarter.",
  "Page 3:",
  "Revenues by business area, MSEK, full year 2024",
  "Compressor Technique 78 259",
  "Vacuum Technique 40 441",
  "Industrial Technique 29 522",
  "Power Technique 29 622",
  "Common group items/eliminations -1 073",
  "Atlas Copco Group revenues 176 771",
].join("\n");

/** What the turn read: the report whole, as the read tool keeps it, and one shown passage of it. */
function readReport() {
  const ev = newEvidence();
  const src = webSource(ev, { url: REPORT_URL, title: "Atlas Copco Q4 2024 report" });
  ev.setPage(src.id, REPORT, { state: "full" });
  addPassage(ev, src, "Compressor Technique 78 259 Vacuum Technique 40 441", { keepLines: true });
  return { ev, id: src.id };
}

/** Moe's call as it was, near enough: every figure in `assumptions`, his own marks in it. */
const MOES_CALL = {
  format: "xlsx",
  what: "an .xlsx revenue model: 2024 revenue by business area as inputs, base/high/low growth cases to 2029",
  assumptions:
    "2024 revenue by business area as inputs; Compressor Technique 2024 revenue 78,259 MSEK; Vacuum Technique 2024 revenue 40,441 MSEK; Industrial Technique 2024 revenue 29,522 MSEK; Power Technique 2024 revenue 29,622 MSEK; eliminations 2024 -1,073 MSEK; Total 2024 revenue 176,771 MSEK; Growth rates (Moe's assumption, adjust as needed): base 4% CAGR, high 7% CAGR, low 1% CAGR",
};

describe("an offer from a cited answer carries the figures' source", () => {
  it("the figures Moe read reach the maker with their source and page; only the growth rates are Moe's", () => {
    const { ev } = readReport();
    const out = offerArgs(MOES_CALL, ASK, ev);
    expect(out.sourced.map((s) => s.figure)).toEqual([
      "Compressor Technique 2024 revenue 78,259 MSEK",
      "Vacuum Technique 2024 revenue 40,441 MSEK",
      "Industrial Technique 2024 revenue 29,522 MSEK",
      "Power Technique 2024 revenue 29,622 MSEK",
      "eliminations 2024 -1,073 MSEK",
      "Total 2024 revenue 176,771 MSEK",
    ]);
    for (const s of out.sourced)
      expect(s).toMatchObject({ source: "Atlas Copco Q4 2024 report", url: REPORT_URL, page: 3 });
    // Each item of the list keeps its subject (walk 17 Nov: "high +15%" reached the card on its own).
    expect(out.moes).toEqual([
      "Growth rates: base 4% CAGR",
      "Growth rates: high 7% CAGR",
      "Growth rates: low 1% CAGR",
    ]);
    // Nothing is the analyst's: the clause that only restates the ask is not passed on as theirs.
    expect(out.args.assumptions).toBe(
      "Moe's assumption: Growth rates: base 4% CAGR; Moe's assumption: Growth rates: high 7% CAGR; Moe's assumption: Growth rates: low 1% CAGR"
    );
    expect(String(out.args.assumptions)).not.toMatch(/78,259|176,771|by business area/);

    // What the maker is handed: the figures under their own heading, each with its source and page.
    const req = requestOf(out.args);
    expect(req.figures).toHaveLength(6);
    const t = requestText(req);
    expect(t).toContain("Figures from the chat's sources (source figures, not assumptions");
    expect(t).toContain(
      "Compressor Technique 2024 revenue 78,259 MSEK (Atlas Copco Q4 2024 report, page 3)"
    );
    expect(t).not.toContain('"assumption, from the analyst" in its Notes. 2024 revenue');
    // The skill says the same, without renumbering its rules (the box's checks cite them by number).
    expect(XLSX_SKILL).toContain('under "Figures from the chat\'s sources" is\n    the opposite');
    expect(XLSX_SKILL).toMatch(/\n15\. Inputs sit on their own sheet/);
  });

  it("Moe's `figures` are checked: one no source read holds is shown as his", () => {
    const { ev } = readReport();
    const out = offerArgs(
      {
        what: "a revenue model",
        figures: "Compressor Technique revenue 78,259 MSEK; Vacuum Technique revenue 41,000 MSEK",
        assumptions: "base growth 4%",
      },
      ASK,
      ev
    );
    expect(out.sourced.map((s) => s.figure)).toEqual(["Compressor Technique revenue 78,259 MSEK"]);
    expect(out.moes).toEqual(["Vacuum Technique revenue 41,000 MSEK", "base growth 4%"]);
    expect(out.args).not.toHaveProperty("figures");
  });

  it("a rate is not sourced because the report holds the same number: its words must name the same thing", () => {
    const { ev } = readReport();
    // The report says "increased 4% organically": a 4% growth case of Moe's is still Moe's.
    expect(sourceOf("base 4% CAGR", ev)).toBeNull();
    expect(sourceOf("base case growth 4% CAGR", ev)).toBeNull();
    // A small number with no words in common, and a year alone, are no figures from the report.
    expect(sourceOf("3 new plants", ev)).toBeNull();
    expect(sourceOf("2024 revenue by business area", ev)).toBeNull();
    // Grouped any way, the figure is found, on its page.
    expect(sourceOf("Power Technique 29622", ev)).toMatchObject({ page: 3 });
    expect(sourceOf("Power Technique 29 622", ev)).toMatchObject({ page: 3 });
    // No evidence, nothing sourced.
    expect(sourceOf("Power Technique 29,622", null)).toBeNull();
  });

  it("the analyst's own figure stays theirs, even when the report holds it", () => {
    const { ev } = readReport();
    const out = offerArgs(
      { what: "a model", assumptions: "Compressor Technique 78,259 MSEK" },
      "Use Compressor Technique at 78,259 MSEK.",
      ev
    );
    expect(out.args.assumptions).toBe("Compressor Technique 78,259 MSEK");
    expect(out.sourced).toEqual([]);
  });

  it("the maker is given the text of a source the figures name, when the answer it is made from cites another", async () => {
    const messages: ThreadMessage[] = [
      { sequenceNum: 1, role: "user", segments: [{ type: "text", text: ASK }], toolCalls: [] },
      {
        sequenceNum: 2,
        role: "assistant",
        segments: [
          { type: "text", text: "Here are the growth cases." },
          { type: "file_offer", offerId: "o1" },
        ],
        toolCalls: [],
      },
    ];
    const got = await gatherMaterial({
      messages,
      sessionSources: [
        {
          sourceId: "s6",
          url: REPORT_URL,
          title: "Atlas Copco Q4 2024 report",
          bodyText: REPORT,
          readStatus: "full",
        },
      ],
      req: {
        what: "a revenue model",
        figures: [
          {
            figure: "Compressor Technique 78,259 MSEK",
            source: "Atlas Copco Q4 2024 report",
            url: REPORT_URL,
            page: 3,
          },
        ],
      },
      offerId: "o1",
      uploads: [],
      readFull: async () => null,
    });
    expect(got.sources).toHaveLength(1);
    expect(got.sources[0]).toMatchObject({
      title: "Atlas Copco Q4 2024 report",
      url: REPORT_URL,
      named: true,
    });
    expect(got.sources[0]!.text).toContain("Compressor Technique 78 259");
  });
});

describe("figures read on an earlier turn, offered on a later one", () => {
  it("this turn holds only the source's shown passages: its stored text finds the figures, with their page", () => {
    // Turn 2's store: the report came back from turn 1 as a few shown passages, not its page (run.ts earlierSources).
    const ev = newEvidence();
    const src = webSource(ev, { url: REPORT_URL, title: "Atlas Copco Q4 2024 report" });
    addPassage(
      ev,
      src,
      "Atlas Copco Group Q4 2024. Orders received increased 4% organically in the quarter."
    );
    const call = {
      what: "a revenue model",
      assumptions: "Total 2024 revenue 176,771 MSEK; base 4% CAGR",
    };
    // Without the stored text: not found, so shown as Moe's.
    expect(offerArgs(call, ASK, ev).sourced).toEqual([]);
    const out = offerArgs(call, ASK, ev, [
      { title: "Atlas Copco Q4 2024 report", url: REPORT_URL, text: REPORT },
    ]);
    expect(out.sourced).toEqual([
      {
        figure: "Total 2024 revenue 176,771 MSEK",
        source: "Atlas Copco Q4 2024 report",
        url: REPORT_URL,
        page: 3,
      },
    ]);
    expect(out.moes).toEqual(["base 4% CAGR"]);
  });
});

describe("the card's note assembles cleanly", () => {
  it("Moe's own marks are taken off, and the note carries one mark", () => {
    expect(
      clausesOf("Growth rates (Moe's assumption, adjust as needed): base 4% CAGR, high 7% CAGR")
    ).toEqual([
      "Growth rates (Moe's assumption, adjust as needed): base 4% CAGR",
      "Growth rates (Moe's assumption, adjust as needed): high 7% CAGR",
    ]);
    expect(unmarked("Growth rates (Moe's assumption: adjust as needed): base 4% CAGR")).toBe(
      "Growth rates: base 4% CAGR"
    );
    expect(unmarked("Moe's assumption: Moe's assumption: 8% growth")).toBe("8% growth");
    expect(unmarked("Moe’s assumptions: 8% growth (adjustable)")).toBe("8% growth");
    // A minus before a figure is its sign, never a mark.
    expect(unmarked("Moe's assumption: -2% price change")).toBe("-2% price change");
    expect(unmarked("-1,073 eliminations")).toBe("-1,073 eliminations");
    const { args } = offerArgs(
      {
        what: "a model",
        assumptions:
          "Growth rates (Moe's assumption: adjust as needed): base 4% CAGR, high 7% CAGR, low 1% CAGR",
      },
      ASK
    );
    expect(moesAssumptionNote({ extra: args })).toBe(
      // One list under its subject: one mark, nothing left dangling.
      "Moe's assumption: Growth rates: base 4% CAGR, high 7% CAGR, low 1% CAGR."
    );
    expect(
      moesAssumptionNote({ extra: { moesAssumptions: ["Moe's assumption: 15% margin."] } })
    ).toBe("Moe's assumption: 15% margin.");
  });

  it("the same call passed on twice is passed on the same: no second mark, no second card", async () => {
    const once = offerArgs({ what: "a model", assumptions: "base 4% CAGR; high 7% CAGR" }, ASK);
    const twice = offerArgs(once.args, ASK);
    expect(twice.args).toEqual(once.args);

    const { svc } = fakeServices();
    const offer = () =>
      createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "xlsx",
        request: requestOf(once.args),
        hints: { title: "Atlas Copco revenue model 2024–2029" },
      }) as Promise<PlacedOffer>;
    const first = await offer();
    const again = await offer();
    expect(first.same).toBeUndefined();
    expect(again.same).toBe(true);
    expect(again.offerId).toBe(first.offerId);
    expect((await svc.store.openOffers(THREAD, "xlsx")).map((o) => o.id)).toEqual([first.offerId]);
    expect(first.note).toBe("Moe's assumptions: base 4% CAGR; high 7% CAGR.");
    // The database gives the stored request back with its keys in its own order (jsonb): still the same card.
    await svc.store.editOffer(first.offerId, (o) => ({
      request: Object.fromEntries(
        Object.entries(o.detail.request ?? {}).reverse()
      ) as typeof o.detail.request,
    }));
    expect((await offer()).same).toBe(true);
  });
});

describe("the file's title is short and names its subject", () => {
  it("Moe's title names the workbook, and its file name keeps the dash", async () => {
    const { svc } = fakeServices();
    const out = (await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "xlsx",
      request: { what: MOES_CALL.what },
      hints: { title: "Atlas Copco revenue model 2024–2029" },
    })) as PlacedOffer;
    expect(out.documentTitle).toBe("Atlas Copco revenue model 2024–2029");
    expect(safeFileTitle(out.documentTitle)).toBe("Atlas Copco revenue model 2024-2029");
  });

  it("with no title from Moe, the ask's own words are not the name", () => {
    expect(excelTitle({ what: MOES_CALL.what })).toBe("Revenue model");
    expect(excelTitle({ what: "Build me a spreadsheet of GSK India's P&L for FY26" })).toBe(
      "GSK India's P&L for FY26"
    );
    expect(excelTitle({ what: "" })).toBe("Spreadsheet from the chat");
    // Decks and change cards keep their own fallback, as it was.
    expect(chatFileTitle("Make slides: the pod market")).toBe("Make slides: the pod market");
  });

  it("make_file's spec asks for a title that names the subject, for every file", async () => {
    const { makeFileSpec } = await import("../../document-agents/make-file.js");
    const spec = makeFileSpec(["xlsx", "pptx", "docx"]);
    const props = (
      spec.function.parameters as { properties: Record<string, { description?: string }> }
    ).properties;
    expect(props.title!.description).toMatch(
      /^The file's title: one short name for the work that names its subject/
    );
    // 20 Nov ("European residential heat pumps 2025–2030 — board pre-read"): one name, no second part, no deck type.
    expect(props.title!.description).toMatch(/no second part joined on with a dash or a colon/);
    expect(props.title!.description).toMatch(/no deck type or kind of document in it/);
    expect(props.figures!.description).toMatch(/never as an assumption/);
  });
});
