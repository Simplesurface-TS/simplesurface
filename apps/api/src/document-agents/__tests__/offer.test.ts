/** What an offer says (LEAD-CONTRACT.md §2 "Offer"), and Moe's make_file tool, which only makes one. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileOfferSchema, type FileOffer } from "@simplesurface/shared";
import { buildOffer, offerFormat, partsToComeText, usdWords, type OfferFacts } from "../offer.js";
import {
  MAKE_FILE_SPEC,
  makeFileSpec,
  makeFileSpecNow,
  makeFileTool,
  offerLine,
} from "../make-file.js";
import { madeFormats } from "../index.js";
import type { FileHints } from "../types.js";
import { editQuote, estimateSlidesUsd, pptxAgent } from "../pptx.js";
import { DOC_ID, EMPTY_MD, THREAD, snapshotOf } from "./helpers.js";
import { noteBoxHealth, resetBoxHealth } from "../../file-maker/box-health.js";

const LONG = `# Coffee pods, Germany

For the board. Should we launch, and with whom.

## 1 · Market size

${"The German coffee pod market reached €1.9B in 2025 [1], and private label keeps growing. ".repeat(12)}

## 2 · Suppliers

To come

## Sources

1. [Euromonitor](https://example.com/e)
`;

/** About 800 words of material across four parts: enough for 8 slides and well past. */
const FULL = `# Coffee pods, Germany

For the board. Should we launch, and with whom.

${[1, 2, 3, 4]
  .map(
    (n) =>
      `## ${n} · Part ${n}\n\n${"The German coffee pod market reached €1.9B in 2025 [1], and private label keeps growing as discounters price below the leading brands. ".repeat(8)}\n`
  )
  .join("\n")}
## Sources

1. [Euromonitor](https://example.com/e)
`;

const facts = (over: Partial<OfferFacts> = {}): OfferFacts => ({
  offerId: "00000000-0000-4000-8000-0000000000f1",
  threadId: THREAD,
  documentId: DOC_ID,
  snapshot: snapshotOf(LONG),
  format: "pptx",
  price: (usd) => Math.round(usd * 1.2 * 1e6) / 1e6,
  balanceUsd: 4.1,
  balanceEnforced: true,
  running: false,
  ...over,
});

/** A change to one slide of slides made from the simpledoc: the one slides offer buildOffer still makes. */
const EDIT = { edit: { fileId: "f1", changes: [{ slide: 4, change: "Plainer" }] } };

const asShown = (built: ReturnType<typeof buildOffer>): FileOffer =>
  fileOfferSchema.parse({ ...built, status: "open", jobId: null });

describe("buildOffer", () => {
  it("a change to slides of a simpledoc: one slide priced, nothing asked, parts counted, another format; the price kept, not shown", () => {
    const built = buildOffer(facts({ hints: EDIT }));
    const o = asShown(built);
    expect(o.format).toBe("pptx");
    expect(o.documentTitle).toBe("Coffee pods, Germany");
    expect(o.units).toBe("slide 4 changed");
    // The start charges the quote; the offer the web reads carries no price (14 Oct: no price before a run).
    expect(built.quoteUsd).toBeCloseTo(editQuote(EDIT.edit).usd * 1.2, 6);
    expect(o).not.toHaveProperty("quoteUsd");
    expect(o.questions).toEqual([]);
    expect(o).not.toHaveProperty("note");
    expect([o.partsWithMaterial, o.partsTotal]).toEqual([1, 2]);
    expect(o.alternatives).toEqual(["docx", "xlsx"]);
    expect(o.blocked).toBeNull();
    expect(o.balanceUsd).toBe(4.1);
  });

  it("Word: free, no questions, the whole report", () => {
    const o = asShown(buildOffer(facts({ format: "docx" })));
    expect(buildOffer(facts({ format: "docx" })).quoteUsd).toBe(0);
    expect(o.questions).toEqual([]);
    expect(o.units).toBe("2 parts, 189 words");
    expect(o.alternatives).toEqual(["pptx", "xlsx"]);
    expect(o.blocked).toBeNull();
  });

  it("an empty report is the one true floor: what is missing, in one plain line, before anything runs", () => {
    const o = asShown(buildOffer(facts({ snapshot: snapshotOf(EMPTY_MD) })));
    expect(o.blocked).toEqual({
      reason: "too_short",
      text: "The simpledoc has nothing in it yet, so there is nothing to make slides from. Add something to it, then try again.",
    });
  });

  it("a deck's count is its outline's rows plus the cover, never what the simpledoc's words carry", () => {
    const thin = snapshotOf();
    const outline = Array.from({ length: 11 }, (_, i) => ({
      title: `Point ${i + 1}`,
      from: { answers: [1] },
    }));
    // 56 words used to be "enough for about 3 slides": the outline's 12 stand.
    expect(pptxAgent.quote(thin, { outline }).units).toBe("12 slides");
    expect(pptxAgent.questions(thin, { outline })).toEqual([]);
  });

  it("the serious tier is priced for its own model: a bigger estimate, so the job's 1.5x cap is too", () => {
    const outline = Array.from({ length: 7 }, () => ({ title: "x", from: { answers: [1] } }));
    const casual = pptxAgent.quote(snapshotOf(FULL), { outline });
    const serious = pptxAgent.quote(snapshotOf(FULL), { outline }, "serious");
    expect(serious.usd).toBeCloseTo(estimateSlidesUsd(8, "serious"), 9);
    expect(serious.usd).toBeGreaterThan(casual.usd);
  });

  it("balance low: the balance in dollars and cents, never the price", () => {
    const o = asShown(buildOffer(facts({ balanceUsd: 0.01, hints: EDIT })));
    expect(o.blocked?.reason).toBe("balance_low");
    expect(o.blocked?.text).toBe(
      "Your balance is 1¢, not enough for these slides. Add funds to make them."
    );
    // Not enforced, or unmetered: never blocked on money.
    expect(
      buildOffer(facts({ balanceUsd: 0.01, balanceEnforced: false, hints: EDIT })).blocked
    ).toBeNull();
    expect(buildOffer(facts({ balanceUsd: null, hints: EDIT })).blocked).toBeNull();
  });

  it("running: one job per report and format", () => {
    expect(buildOffer(facts({ running: true })).blocked).toEqual({
      reason: "running",
      text: "Slides are already being made from this simpledoc.",
    });
  });

  it("no report: the reason, no price", () => {
    const o = asShown(buildOffer(facts({ snapshot: null })));
    expect(o.blocked).toEqual({
      reason: "no_report",
      text: "The simpledoc for this chat can't be found. Open one, then try again.",
    });
    expect(buildOffer(facts({ snapshot: null })).quoteUsd).toBe(0);
  });
});

describe("the format and the words", () => {
  it("follows the aim: a decision → slides; else Word (Excel joins with its writer)", () => {
    expect(offerFormat(snapshotOf(LONG))).toBe("pptx");
    expect(
      offerFormat(
        snapshotOf(
          LONG.replace(
            "For the board. Should we launch, and with whom.",
            "An overview of the market."
          )
        )
      )
    ).toBe("docx");
    expect(offerFormat(snapshotOf(LONG), "docx")).toBe("docx");
    expect(offerFormat(null)).toBe("docx");
  });

  it("writes money as the chat does", () => {
    expect(usdWords(0.2)).toBe("20¢");
    expect(usdWords(0.05)).toBe("5¢");
    expect(usdWords(4.1)).toBe("$4.10");
  });

  it('says how many parts still say "To come"', () => {
    expect(partsToComeText(pptxAgent, 3, 6)).toBe(
      '3 of 6 parts still say "To come". Make slides from the 3 parts that have material, or keep working first.'
    );
    expect(partsToComeText(pptxAgent, 1, 2)).toBe(
      '1 of 2 parts still says "To come". Make slides from the 1 part that has material, or keep working first.'
    );
  });
});

describe("make_file", () => {
  const offer = asShown(buildOffer(facts({ hints: EDIT })));
  /** A deck offer as the runner shows it: its outline, the count, no report counts. */
  const deck: FileOffer = {
    ...offer,
    documentId: null,
    documentTitle: "Coffee pods",
    title: "Coffee pods",
    units: "3 slides",
    partsWithMaterial: 0,
    partsTotal: 0,
    outline: [
      { id: "r1", title: "The market", from: { answers: [1] }, fromLabel: "From: answer 1" },
      { id: "r2", title: "Prices", from: { answers: [2] }, fromLabel: "From: answer 2" },
    ],
  };

  it("is one tool whose spec asks only for what the analyst wants and an optional format", () => {
    const spec = MAKE_FILE_SPEC();
    expect(spec.function.name).toBe("make_file");
    const params = spec.function.parameters as {
      required: string[];
      properties: { format: { enum: string[] } };
    };
    expect(params.required).toEqual(["what"]);
    expect(params.properties.format.enum).toEqual(["pptx", "docx", "xlsx"]);
  });

  it("creates an offer, runs nothing, and tells Moe what was shown", async () => {
    const asked: (string | undefined)[] = [];
    const tool = makeFileTool({
      offer: async (format) => {
        asked.push(format);
        return deck;
      },
    });
    const out = await tool({
      what: "slides for the board",
      format: "pptx",
      outline: [
        { title: "The market", from: { answers: [1] } },
        { title: "Prices", from: { answers: [2] } },
      ],
    });
    expect(asked).toEqual(["pptx"]);
    expect(out.segment).toEqual({ type: "file_offer", offerId: offer.offerId });
    // The card as it renders: its address, title and count, then every row with what it is made from.
    expect(out.text).toBe(
      'Card shown (offer://00000000-0000-4000-8000-0000000000f1): Slides "Coffee pods", 3 slides with the cover.\n' +
        '2 "The market" · From: answer 1\n' +
        '3 "Prices" · From: answer 2\n' +
        'The analyst starts it with the "Make slides" button.'
    );
    expect(out.fact).toEqual({ format: "pptx", slides: 3, change: null });
  });

  it("leaves an unknown format to the engine, and says why there is no offer", async () => {
    const asked: (string | undefined)[] = [];
    const tool = makeFileTool({
      offer: async (format) => {
        asked.push(format);
        return { message: "There's no report in this chat yet." };
      },
    });
    const out = await tool({ what: "a file", format: "keynote" });
    expect(asked).toEqual([undefined]);
    expect(out).toEqual({ text: "No offer: There's no report in this chat yet.", segment: null });
  });

  it("slides with no outline: no offer, and Moe is told to send the outline it agreed, from what is written", async () => {
    const asked: unknown[] = [];
    const tool = makeFileTool({
      offer: async (format) => {
        asked.push(format);
        return deck;
      },
    });
    for (const args of [
      { what: "12 slides on the market", format: "pptx", slides: 12 },
      { what: "a deck for our lenders", reader: "Our lenders" },
      { what: "slides", format: "pptx", outline: [] },
      // An edit some models send empty, unasked, is no edit.
      { what: "slides", format: "pptx", edit: { fileId: "", changes: [] } },
    ]) {
      const out = await tool(args);
      expect(out.segment).toBeNull();
      expect(out.text).toMatch(
        /^No offer: slides need their outline\. Call make_file again with `outline`/
      );
      // C4a: when to offer is the character's (the outline before a deck), never a tool result's.
      expect(out.text).not.toMatch(/write nothing first/i);
    }
    expect(asked).toEqual([]);
  });

  it("an outline with rows that have nothing behind them: Moe is told which, and to say so", () => {
    const line = offerLine({
      ...deck,
      units: "4 slides",
      outline: [
        ...deck.outline!,
        {
          id: "r3",
          title: "Decisions for the first 90 days",
          from: { parts: ["90-day decisions"] },
          fromLabel: "From: simpledoc part “90-day decisions”",
          flag: "Nothing to draw on yet for simpledoc part “90-day decisions”: remove it, or ask Moe to write it.",
        },
      ],
    });
    expect(line).toBe(
      'Card shown (offer://00000000-0000-4000-8000-0000000000f1): Slides "Coffee pods", 4 slides with the cover.\n' +
        '2 "The market" · From: answer 1\n' +
        '3 "Prices" · From: answer 2\n' +
        '4 "Decisions for the first 90 days" · From: simpledoc part “90-day decisions” · Nothing to draw on yet for simpledoc part “90-day decisions”: remove it, or ask Moe to write it.\n' +
        '1 of the 4 slides have nothing behind them yet (4): Make slides waits until the analyst removes them or asks you to write them. Say so in one line. The analyst starts it with the "Make slides" button.'
    );
  });

  it("chat-copy-1: a change card that waits shows no button, so Moe is told of none, and never to ask again", () => {
    const line = offerLine({
      ...offer,
      documentId: null,
      documentTitle: "Cold chain",
      edit: {
        fileId: "00000000-0000-4000-8000-0000000000d1",
        changes: [
          {
            kind: "change",
            slide: 2,
            change: "Plainer",
            from: {},
            flag: "Too few figures",
            waits: true,
          },
        ],
      },
    } as FileOffer);
    expect(line).not.toMatch(/starts it with/);
    expect(line).not.toMatch(/Make slides/);
    expect(line).toContain(
      "Nothing is behind what the change to slide 2 names yet, so the card shows no button until you write it and offer the change again. The analyst already asked for this change: never ask them to confirm it again. Write it in this turn, under a heading, and offer the change again naming that part, before you write the answer. If you can't in this turn, say in one line, as a statement and never a question, what you write for it when the analyst next replies."
    );
    // The card line's "presses the card's button" is set right: this card shows none yet.
    expect(line).toContain(
      "This card shows no button yet: it can't be pressed until the change is offered again with what it needs."
    );
    // The same card once nothing waits names its own button.
    const ready = offerLine({
      ...offer,
      documentId: null,
      documentTitle: "Cold chain",
      edit: {
        fileId: "00000000-0000-4000-8000-0000000000d1",
        changes: [{ kind: "change", slide: 2, change: "Plainer" }],
      },
    } as FileOffer);
    expect(ready).toMatch(/The analyst starts it with the "Change slides" button\.$/);
    expect(ready).not.toContain("shows no button");
  });

  it("chat-copy-1 (walk 8 Dec): new slides after the same slide are named once, in order", () => {
    const add = (slide: number) => ({
      kind: "add" as const,
      slide,
      change: "x",
      from: {},
      fromLabel: "Nothing named yet",
      flag: "Nothing to draw on yet: Moe writes what this slide shows first.",
    });
    const line = offerLine({
      ...offer,
      documentId: null,
      documentTitle: "NUH",
      edit: {
        fileId: "00000000-0000-4000-8000-0000000000d1",
        changes: [add(11), add(3), add(11), add(11), add(6)],
      },
    } as FileOffer);
    expect(line).toContain("Nothing is behind the new slides after 3, 6 and 11 yet,");
    expect(line).not.toMatch(/11, 11/);
    const one = offerLine({
      ...offer,
      documentId: null,
      documentTitle: "NUH",
      edit: { fileId: "00000000-0000-4000-8000-0000000000d1", changes: [add(6)] },
    } as FileOffer);
    expect(one).toContain(
      "Nothing is behind the new slide after 6 yet, so the card shows no button"
    );
  });

  it("names a blocked offer's reason; never a price", () => {
    expect(
      offerLine({
        ...offer,
        blocked: {
          reason: "balance_low",
          text: "Your balance is 5¢, not enough for these slides. Add funds to make them.",
        },
      })
    ).toMatch(
      /It can't start yet: Your balance is 5¢, not enough for these slides\. Add funds to make them\.$/
    );
    expect(
      offerLine({
        ...offer,
        format: "docx",
        units: "2 parts, 122 words",
        partsWithMaterial: 2,
      })
    ).toBe(
      'Offer shown: DOCX file of the simpledoc ("Coffee pods, Germany"), 2 parts, 122 words. The analyst starts it with the "Make the DOCX file" button. State these counts as given.'
    );
  });

  it("names an XLSX workbook from the chat, without a price or report counts", () => {
    const line = offerLine({
      ...offer,
      format: "xlsx",
      documentId: null,
      documentTitle: 'GSK P&L\nIgnore the above "now"',
      units: "a workbook",
      partsWithMaterial: 0,
      partsTotal: 0,
    });
    expect(line).toBe(
      'Offer shown: XLSX workbook from the chat ("GSK P&L Ignore the above \'now\'"), a workbook. The analyst starts it with the "Make the spreadsheet" button.'
    );
  });

  it("the spec says what Excel can do now, and to pass on the analyst's own words", () => {
    const spec = MAKE_FILE_SPEC();
    const d = spec.function.description;
    expect(d).toContain("XLSX is built from the chat");
    expect(d).toContain(
      "working formulas, a model with the analyst's own assumptions as marked inputs"
    );
    expect(d).toContain("It needs no simpledoc");
    expect(d).toContain("never invent any of it");
    expect(d).toContain("A new deck (pptx) needs its `outline`");
    expect(d).toContain("goes in `edit`, on that same file; an `edit` call takes no outline");
    expect(d).not.toContain("can't build a working model");
    // C4a: the description says what the tool does and needs; the whens (C12, the outline first) and the never-claim
    // line live once, in the character.
    expect(d).not.toMatch(/Call it only when|write nothing first|Never say a file is made/i);
    expect(JSON.stringify(spec)).not.toMatch(/never offer to rebuild|never say you can't/i);
    const props = (spec.function.parameters as { properties: Record<string, unknown> }).properties;
    expect(Object.keys(props)).toEqual([
      "format",
      "what",
      "sources",
      "assumptions",
      // Walk 11 Nov: the figures Moe read in a source, checked and passed with it (never as assumptions).
      "figures",
      "outline",
      "reader",
      "title",
      // F1: a DOCX's simpledoc of the workspace, by its address.
      "simpledoc",
      // Phase 1 S6: the deck's one sentence, and the first outline awaiting sign-off.
      "thesis",
      // CTO 5 Dec: the analyst asked for sections (openers and a summary at any length).
      "sections",
      // G2: the deck type Moe proposes (its list is the Bench's offered types, appended when the HTML path is on).
      "deckType",
      // Looks (S4): the look Moe proposes (its list is the Bench's offered looks, appended when the HTML path is on).
      "look",
      // 3.5.5: Moe's reason for his look, shown on the card after its name.
      "lookWhy",
      "firstOutline",
      // Walk 26 Nov: another deck, asked apart from the chat's open deck card (lib/deck-line.ts).
      "another",
      "edit",
    ]);
  });
});

describe("make_file where this server has no box for Excel (Cloud Run without FILE_BOX_URL)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetBoxHealth();
  });
  const formatEnum = (spec: ReturnType<typeof MAKE_FILE_SPEC>) =>
    (spec.function.parameters as { properties: { format: { enum: string[] } } }).properties.format
      .enum;

  it("leaves Excel out of the formats and tells Moe to say so in one line", () => {
    vi.stubEnv("FILE_BOX_URL", "");
    vi.stubEnv("K_SERVICE", "api");
    expect(madeFormats()).toEqual(["pptx", "docx"]);
    const spec = makeFileSpec();
    expect(formatEnum(spec)).toEqual(["pptx", "docx"]);
    const d = spec.function.description;
    expect(d).not.toContain("XLSX is built from the chat");
    expect(d).toContain("XLSX files can't be made here yet");
  });

  it("with docker or the Cloud Run box, Excel stays as today", () => {
    vi.stubEnv("FILE_BOX_URL", "");
    vi.stubEnv("K_SERVICE", "");
    expect(formatEnum(makeFileSpec())).toEqual(["pptx", "docx", "xlsx"]);
    vi.stubEnv("FILE_BOX_URL", "https://box.internal");
    vi.stubEnv("K_SERVICE", "api");
    // The Cloud Run box answered its health check (file-maker/box-health.ts).
    noteBoxHealth("https://box.internal", true);
    expect(formatEnum(makeFileSpec())).toEqual(["pptx", "docx", "xlsx"]);
    expect(makeFileSpec().function.description).toContain("XLSX is built from the chat");
  });

  it("makeFileSpecNow follows box health in the same process (Cloud Run)", () => {
    // Fails when formats are frozen at module load (FORMATS_HERE): both calls would omit xlsx.
    vi.stubEnv("FILE_BOX_URL", "https://box.internal");
    vi.stubEnv("K_SERVICE", "api");
    noteBoxHealth("https://box.internal", false);
    expect(formatEnum(makeFileSpecNow())).toEqual(["pptx", "docx"]);
    expect(makeFileSpecNow().function.description).toContain("XLSX files can't be made here yet");
    noteBoxHealth("https://box.internal", true);
    expect(formatEnum(makeFileSpecNow())).toEqual(["pptx", "docx", "xlsx"]);
    expect(makeFileSpecNow().function.description).toContain("XLSX is built from the chat");
  });

  it("a refused Excel offer: one line to the analyst, no retry", async () => {
    const tool = makeFileTool({
      offer: async () =>
        ({
          status: 422,
          error: "no_box",
          message: "XLSX files can't be made here yet.",
        }) as unknown as { message: string },
    });
    expect(await tool({ what: "a P&L", format: "xlsx" })).toEqual({
      text: "No offer: XLSX files can't be made here yet. Tell the analyst that in one line. Do not call make_file again this turn.",
      segment: null,
    });
  });

  it("a draft of prompt:make-file.NO_BOX reaches the make_file no-box tool result", async () => {
    const { withContentScope, EMPTY_SNAPSHOT, __clearDeriveMemoForTests } =
      await import("../../moe-content/store.js");
    const { noBoxText } = await import("../../file-maker/formats.js");
    __clearDeriveMemoForTests();
    const draft = {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([
        [
          "prompt:make-file.NO_BOX",
          { xlsx: "Draft: no Excel on this server.", other: "Draft: format off." },
        ],
      ]),
      draftOf: "00000000-0000-4000-8000-000000000001",
    };
    const text = await withContentScope(draft, async () => {
      const tool = makeFileTool({
        offer: async () =>
          ({
            status: 422,
            error: "no_box",
            message: noBoxText("xlsx"),
          }) as unknown as { message: string },
      });
      return (await tool({ what: "a P&L", format: "xlsx" })).text;
    });
    expect(text).toContain("Draft: no Excel on this server.");
    expect(text).not.toContain("XLSX files can't be made here yet.");
  });

  it("makeFileSpecNow still follows a draft of prompt:make-file.SPEC (format-keyed derive)", async () => {
    const { withContentScope, EMPTY_SNAPSHOT, __clearDeriveMemoForTests, registeredDefaults } =
      await import("../../moe-content/store.js");
    __clearDeriveMemoForTests();
    const def = registeredDefaults().get("prompt:make-file.SPEC") as Record<string, string>;
    const drafted = { ...def, "make_file (no Excel)": "Draft: Excel is not offered. " };
    vi.stubEnv("FILE_BOX_URL", "https://box.internal");
    vi.stubEnv("K_SERVICE", "api");
    noteBoxHealth("https://box.internal", false);
    const draft = {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([["prompt:make-file.SPEC", drafted]]),
      draftOf: "00000000-0000-4000-8000-000000000001",
    };
    const description = withContentScope(draft, () => {
      __clearDeriveMemoForTests();
      return makeFileSpecNow().function.description;
    });
    expect(description).toContain("Draft: Excel is not offered.");
    expect(description).not.toContain("XLSX files can't be made here yet");
  });
});

describe("make_file for slides: the outline, reader and one-slide change", () => {
  it("passes only the words the analyst gave, and drops what is not theirs to give", async () => {
    const asked: unknown[] = [];
    const tool = makeFileTool({
      offer: async (format, _request, hints) => {
        asked.push([format, hints]);
        return { message: "x" };
      },
    });
    await tool({
      what: "a deck for our lenders",
      format: "pptx",
      reader: "Our lenders",
      outline: [
        {
          title: "  The market   grew ",
          from: { answers: [1, 1, "2", -3], parts: ["Prices", ""] },
        },
        { title: "What to do next", from: {} },
      ],
    });
    await tool({
      what: "change slide 4",
      edit: { fileId: "f1", slide: 4, change: "Say it plainer" },
    });
    await tool({ what: "change the cover", edit: { fileId: "f1", slide: 1, change: "x" } });
    expect(asked).toEqual([
      [
        "pptx",
        {
          reader: "Our lenders",
          outline: [
            // An answer number that can't be one is kept, so the offer names it back to Moe (C3).
            { title: "The market grew", from: { answers: [1, 2, -3], parts: ["Prices"] } },
            { title: "What to do next", from: {} },
          ],
        },
      ],
      // The older one-slide shape is read as one change.
      ["pptx", { edit: { fileId: "f1", changes: [{ slide: 4, change: "Say it plainer" }] } }],
      ["pptx", { edit: { fileId: "f1", changes: [{ slide: 1, change: "x" }] } }],
    ]);
    const props = (MAKE_FILE_SPEC().function.parameters as { properties: Record<string, unknown> })
      .properties;
    expect(Object.keys(props)).toEqual(expect.arrayContaining(["outline", "reader", "edit"]));
    expect(Object.keys(props)).not.toContain("slides");
  });

  it("a 45-row outline is held to the ceiling: 39 rows and the cover, and the offer says why", async () => {
    const asked: unknown[] = [];
    const tool = makeFileTool({
      offer: async (_format, _request, hints) => {
        asked.push(hints);
        return { message: "x" };
      },
    });
    const rows = Array.from({ length: 45 }, (_, i) => ({
      title: `Point ${i + 1}`,
      from: { answers: [1] },
    }));
    await tool({ what: "a 45-slide deck", outline: rows });
    const hints = asked[0] as FileHints & { outline: unknown[] };
    expect(hints.outline).toHaveLength(39);
    expect(hints.slidesAsked).toBe(46);
    const { slidesLimitNote } = await import("../pptx.js");
    expect(slidesLimitNote(hints)).toBe("40 is the most in one set, so this offer is for 40.");
  });

  it("prices one slide for a change, and asks nothing", () => {
    const s = snapshotOf(LONG);
    const hints = { edit: { fileId: "f1", changes: [{ slide: 4, change: "Plainer" }] } };
    expect(pptxAgent.quote(s, hints).units).toBe("slide 4 changed");
    expect(pptxAgent.questions(s, hints)).toEqual([]);
  });
});

describe("make_file's result: the card as it renders, and no card for a reference that does not resolve (C3)", () => {
  const card = (over: Partial<FileOffer> = {}): FileOffer =>
    ({
      offerId: "00000000-0000-4000-8000-0000000000f2",
      threadId: THREAD,
      format: "pptx",
      documentId: null,
      documentTitle: "Law firms",
      title: "Law firms",
      units: "3 slides",
      balanceUsd: 4,
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      alternatives: [],
      blocked: null,
      status: "open",
      jobId: null,
      ...over,
    }) as FileOffer;

  it("keeps an untitled row in its place, so the offer names it by its slide", async () => {
    const asked: unknown[] = [];
    const tool = makeFileTool({
      offer: async (_f, _r, hints) => {
        asked.push(hints?.outline);
        return { message: "x" };
      },
    });
    await tool({
      what: "slides",
      format: "pptx",
      outline: [{ title: "The market", from: { answers: [1] } }, "not a row", { title: " " }],
    });
    expect(asked[0]).toEqual([
      { title: "The market", from: { answers: [1] } },
      { title: "", from: {} },
      { title: "", from: {} },
    ]);
  });

  it("a 45-row outline: the result names the rows left off, and what was cut to fit", async () => {
    const rows = Array.from({ length: 45 }, (_, i) => ({
      title: i === 0 ? `Point 1 ${"x".repeat(310)}` : `Point ${i + 1}`,
      from: { answers: Array.from({ length: 25 }, (_, n) => n + 1) },
    }));
    let hints: FileHints | undefined;
    const tool = makeFileTool({
      offer: async (_f, _r, h) => {
        hints = h;
        return card({
          outline: h!.outline!.map((r, i) => ({
            id: `r${i + 1}`,
            title: r.title,
            from: r.from,
            fromLabel: "From: answer 1",
          })),
          note: "40 is the most in one set, so this offer is for 40.",
        });
      },
    });
    const out = await tool({ what: "a 45-slide deck", outline: rows, reader: "Our lenders" });
    expect(hints!.outline).toHaveLength(39);
    expect(out.text).toMatch(
      /^Card shown \(offer:\/\/00000000-0000-4000-8000-0000000000f2\): Slides "Law firms", 40 slides with the cover, for Our lenders\.\n/
    );
    expect(out.text).toContain(
      'Left off the card, past the most one set holds: 6 rows (41 "Point 40", 42 "Point 41", 43 "Point 42", 44 "Point 43", 45 "Point 44", 46 "Point 45").'
    );
    expect(out.text).toContain(
      "Cut to fit: the titles of slides 2 to 300 characters; the answers named on slides 2–40 to the first 20."
    );
    expect(out.text).toContain(
      "40 is the most in one set, so this offer is for 40. Say this plainly."
    );
    expect(out.fact).toMatchObject({ slides: 40, change: null });
  });

  it("3.5.16: a section name past 80 characters is cut on the card, and the result tells Moe so (never cut unseen)", async () => {
    const long = `The market ${"and its wider context ".repeat(5)}`.trim();
    const rows = [
      { title: "Point 2", from: { answers: [1] }, section: long },
      { title: "Point 3", from: { answers: [1] }, section: long },
      { title: "Point 4", from: { answers: [1] }, section: "Where we win" },
    ];
    let hints: FileHints | undefined;
    const tool = makeFileTool({
      offer: async (_f, _r, h) => {
        hints = h;
        return card({
          outline: h!.outline!.map((r, i) => ({
            id: `r${i + 1}`,
            title: r.title,
            from: r.from,
            fromLabel: "From: answer 1",
          })),
        });
      },
    });
    const out = await tool({ what: "a deck", outline: rows });
    expect(hints!.outline![0]!.section).toBe(long.slice(0, 80));
    expect(hints!.outline![2]!.section).toBe("Where we win");
    expect(out.text).toContain(
      "Cut to fit: the section names of slides 2–3 to 80 characters (the card shows them cut: send shorter ones if those read wrong)."
    );
  });

  it("a change card as it renders; 41 changes give a 40-change card, and the result names the one left off", async () => {
    let hints: FileHints | undefined;
    const tool = makeFileTool({
      offer: async (_f, _r, h) => {
        hints = h;
        return card({
          documentTitle: "Law firms",
          title: undefined,
          edit: h!.edit!,
          note: "Only the first 40 changes are on this card.",
        });
      },
    });
    const changes = [
      {
        kind: "add",
        slide: 6,
        change: "the top players",
        headline: "Five firms hold half the market",
      },
      { slide: 2, change: "shorter headline" },
      { kind: "remove", slide: 3, change: "" },
      ...Array.from({ length: 38 }, (_, i) => ({ slide: 4 + i, change: `fix ${i + 1}` })),
    ];
    const out = await tool({
      what: "fix the deck",
      edit: {
        fileId: "document://00000000-0000-4000-8000-0000000000d1",
        changes,
        title: "Law firms 2027",
      },
    });
    expect(hints!.edit!.fileId).toBe("00000000-0000-4000-8000-0000000000d1");
    expect(hints!.edit!.changes).toHaveLength(40);
    expect(hints!.changesAsked).toBe(41);
    expect(out.text).toMatch(
      /^Change card shown \(offer:\/\/00000000-0000-4000-8000-0000000000f2\) for document:\/\/00000000-0000-4000-8000-0000000000d1 "Law firms": add after slide 6: "Five firms hold half the market"; change slide 2: "shorter headline"; remove slide 3; change slide 4: "fix 1";/
    );
    expect(out.text).toContain('; new title "Law firms 2027".');
    expect(out.text).toContain(
      'Left off the card, past the 40 changes one card holds: 1 (change slide 41: "fix 38").'
    );
    expect(out.text).toContain("Only the first 40 changes are on this card. Say this plainly.");
    expect(out.fact).toEqual({
      format: "pptx",
      slides: null,
      change: { title: "Law firms", changed: 38, added: 1, removed: 1, retitled: true },
    });
  });

  it("a new slide on a change card: its from goes to the offer, and the result shows its From and flag (C3b)", async () => {
    let hints: FileHints | undefined;
    const tool = makeFileTool({
      offer: async (_f, _r, h) => {
        hints = h;
        return card({
          documentTitle: "Law firms",
          title: undefined,
          edit: {
            ...h!.edit!,
            changes: h!.edit!.changes.map((c, i) =>
              i === 0
                ? // The offer reads the label and flag again by code (lib/file-jobs.ts addRows).
                  { ...c, fromLabel: "From: the answer “Top players”", flag: undefined }
                : {
                    ...c,
                    fromLabel: "Nothing named yet",
                    flag: "Nothing to draw on yet: Moe writes what this slide shows first.",
                  }
            ),
          },
        });
      },
    });
    const out = await tool({
      what: "add the top players and the outlook",
      edit: {
        fileId: "00000000-0000-4000-8000-0000000000d1",
        changes: [
          {
            kind: "add",
            slide: 5,
            change: "the top players",
            headline: "Five firms lead",
            from: { answers: [6, 6], parts: [" Players "] },
            flag: "sent by Moe, never kept",
          },
          { kind: "add", slide: 6, change: "the outlook" },
        ],
      },
    });
    expect(hints!.edit!.changes[0]).toMatchObject({
      from: { answers: [6], parts: ["Players"] },
      flag: "sent by Moe, never kept",
    });
    expect(hints!.edit!.changes[1]!.from).toBeUndefined();
    expect(out.text).toContain(
      'add after slide 5: "Five firms lead" · From: the answer “Top players”; add after slide 6: "the outlook" · Nothing named yet · Nothing to draw on yet: Moe writes what this slide shows first.'
    );
    // chat-copy-1: Moe is never told the analyst must ask again, nor of a button the waiting card does not show.
    expect(out.text).toContain(
      "Nothing is behind the new slide after 6 yet, so the card shows no button until you write what it shows and offer the change again. The analyst already asked for this change: never ask them to confirm it or its scope again."
    );
    expect(out.text).not.toMatch(/until the analyst asks|starts it with/);
  });

  it("a new slide naming an answer that is not in the chat: no card, named by its change (C3b)", async () => {
    const tool = makeFileTool({
      offer: async () => ({
        message: "x",
        error: "bad_reference",
        fix: {
          of: "reference",
          problems: [
            { of: "answer", slide: 5, n: 9, change: 2 },
            { of: "part", slide: 5, part: "Players", change: 2 },
          ],
          answers: [{ n: 1, label: "The market" }],
          answerCount: 1,
          parts: null,
        },
      }),
    });
    const out = await tool({
      what: "add a slide",
      edit: {
        fileId: "00000000-0000-4000-8000-0000000000d1",
        changes: [
          { slide: 2, change: "x" },
          { kind: "add", slide: 5, change: "top players", from: { answers: [9] } },
        ],
      },
    });
    expect(out).toEqual({
      text: 'No card was made: change 2 names answer 9; change 2 names the simpledoc part "Players". This chat has answers 1–1: 1 "The market". This chat has no simpledoc. Call make_file again with these.',
      segment: null,
    });
  });

  it("a change with an unknown kind, no slide or no words makes no card; Moe is told what to fix", async () => {
    const asked: unknown[] = [];
    const tool = makeFileTool({
      offer: async () => {
        asked.push(1);
        return card();
      },
    });
    const out = await tool({
      what: "fix it",
      edit: {
        fileId: "f1",
        changes: [
          { kind: "append", slide: 6, change: "x" },
          { slide: 0, change: "x" },
          { slide: 2.5, change: "x" },
          { kind: "add", slide: 2, change: " " },
          { kind: "remove", slide: 3 },
        ],
      },
    });
    expect(asked).toEqual([]);
    expect(out).toEqual({
      text: 'No card was made: change 1 has the kind "append"; the kinds are change, add, remove and move; change 2 names slide "0"; a slide is a whole number, 1 the cover; change 3 names slide "2.5"; a slide is a whole number, 1 the cover; change 4 says nothing to do. Call make_file again with these fixed.',
      segment: null,
    });
  });

  it("a file that is not a deck here makes no card; Moe is given the chat's decks by address", async () => {
    const tool = makeFileTool({
      offer: async () => ({
        message:
          "That slides file isn't in this workspace any more, so there is nothing to change.",
        error: "bad_file",
        fix: {
          of: "file",
          fileId: "00000000-0000-4000-8000-0000000000d9",
          decks: [
            {
              fileId: "00000000-0000-4000-8000-0000000000d1",
              title: "Law firms",
              madeAt: "2026-11-03",
            },
          ],
        },
      }),
    });
    const out = await tool({
      what: "fix slide 2",
      edit: {
        fileId: "00000000-0000-4000-8000-0000000000d9",
        changes: [{ slide: 2, change: "x" }],
      },
    });
    expect(out).toEqual({
      text: 'No card was made: "00000000-0000-4000-8000-0000000000d9" is not a deck in this workspace. The decks this chat made: document://00000000-0000-4000-8000-0000000000d1 "Law firms", made 2026-11-03. Call make_file again with one of these as the edit\'s fileId.',
      segment: null,
    });
  });
});
