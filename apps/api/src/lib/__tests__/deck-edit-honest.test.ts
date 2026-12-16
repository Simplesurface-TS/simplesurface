/**
 * A change to a deck is honest (sprint 10–12 Nov, from the tester's records of 10 Nov and the pre-release walk):
 *   - job 0de76a9a: Moe's change list named slide 1 (the cover) beside slides 2–10; the cover threw for the whole edit,
 *     nothing changed, and the job still ended as a finished file. The cover is declined on its own now, the others go
 *     ahead; a change that changes nothing ends saying so, with no new version of the file.
 *   - job 597dc96c: the card's line was cut at 600 characters mid-sentence ("…the US 10-y"). It is whole sentences now.
 *   - walk 10 Nov, check 4: a one-slide add on the Everyday tier stopped "while looking at the finished slides: it was
 *     costing more than its price". The price now counts the look a change runs, and a change at its ceiling during
 *     the look hands over the slides it wrote (a soft stop, as a new deck's).
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import {
  chargeableUsd,
  createOffer,
  jobCapUsd,
  readJob,
  startJob,
  type FileServices,
} from "../file-jobs.js";
import { fitLine, LINE_CHARS, shortDeclines } from "../../document-agents/deck-edit.js";
import { editQuote, writtenSlideCosts, writtenSlideUsd } from "../../document-agents/pptx.js";
import { addMaterial } from "../../document-agents/deck-material.js";
import {
  DECK_CHAT,
  DECK_SOURCES,
  fakeServices,
  THREAD,
  USER,
  WS,
} from "../../document-agents/__tests__/helpers.js";
import { planOf, withPlan } from "../../slide-maker/plan-file.js";
import { editWords } from "../../slide-maker/edit-words.js";
import { readFacts } from "../../slide-maker/facts.js";
import { jobText } from "../../routes/moe/artefact-read.js";
import { deckSlides } from "../../slide-maker/splice.js";
import { fakeModel, makeDeck, sampleFacts } from "../../slide-maker/__tests__/fake-model.js";
import type { CallOpts } from "../../moe-next/llm.js";

const FILE = "00000000-0000-4000-8000-00000000f11e";
const DATE = "13 October 2026";

async function deck(pages = 6) {
  const made = await makeDeck(
    sampleFacts(),
    { pages, date: DATE },
    { model: fakeModel().model, signal: new AbortController().signal }
  );
  return withPlan(made.pptx, { plan: made.plan, facts: sampleFacts() });
}

function services(bytes: Buffer, over: Partial<FileServices> = {}) {
  const replaced: Buffer[] = [];
  const made = fakeServices({
    model: fakeModel().model,
    readDocument: async () => bytes,
    readVersions: async () => [],
    fileOf: async () => ({ title: "US midterms and Indian stocks.pptx", format: "pptx" }),
    heldBy: async () => null,
    editRunning: async () => false,
    checkOut: async () => ({ ok: true, took: true, release: async () => {} }),
    replaceDocument: async (_job, _documentId, m) => {
      replaced.push(m.bytes);
      return { earlier: 1 };
    },
    ...over,
  });
  return { ...made, replaced };
}

async function run(svc: FileServices, edit: Record<string, unknown>) {
  const offer = fileOfferSchema.parse(
    await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "change the slides" },
      hints: { edit: edit as never },
    })
  );
  const job = fileJobSchema.parse(
    await startJob(svc, offer.offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: false })
  );
  await vi.waitFor(
    async () => expect((await svc.store.getJob(job.id))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return {
    done: fileJobSchema.parse(await readJob(svc, job.id)),
    row: (await svc.store.getJob(job.id))!,
  };
}

const COVER =
  "Slide 1 is the cover, drawn from the title and the reader, so it was left as it is: ask for a new title to change it.";

describe("tester 10 Nov, job 0de76a9a: the cover in a change list", () => {
  it("the cover is declined on its own; every other change goes ahead, and the card says both", async () => {
    const s = services(await deck(6));
    const { done } = await run(s.svc, {
      fileId: FILE,
      // As Moe passed it: slide 1 first, then the others.
      changes: [1, 2, 3, 4, 5, 6].map((slide) => ({ slide, change: "Say it more plainly" })),
    });
    expect(done.status).toBe("done");
    expect(s.replaced).toHaveLength(1);
    expect(done.edited).toEqual({
      fileId: FILE,
      line: `Slides 2, 3, 4, 5 and 6 changed; the other slide is as it was. ${COVER}`,
      earlier: 1,
    });
  }, 60_000);

  it("a change of the cover alone changes nothing: no new version, and the card says nothing changed and why", async () => {
    const s = services(await deck(6));
    const { done, row } = await run(s.svc, {
      fileId: FILE,
      changes: [{ slide: 1, change: "Cover: action headline with 8.6% rally." }],
    });
    expect(done.status).toBe("done");
    expect(s.replaced).toEqual([]);
    expect(done.edited).toEqual({ fileId: FILE, line: COVER, earlier: null, unchanged: true });
    // Nothing ran: nothing spent, nothing charged.
    expect(row.spentUsd).toBe(0);
    expect(done.chargedUsd).toBe(0);
  }, 60_000);

  it("a slide past the end is declined on its own too", async () => {
    const s = services(await deck(6));
    const { done } = await run(s.svc, {
      fileId: FILE,
      changes: [
        { slide: 3, change: "Plainer" },
        { slide: 9, change: "Plainer" },
      ],
    });
    expect(done.edited?.line).toBe(
      "Slide 3 changed; the other 5 are as they were. There is no slide 9 in this deck (the file has 6 slides), so nothing was done there."
    );
  }, 60_000);
});

/** The seven reasons job 597dc96c stored (outcome.declined), as the revision wrote them. */
const DECLINED_597 = [
  "The requested $103.82 billion callout for Indian goods exports to the US in calendar 2025 is not supported by the supplied facts. They give February’s 18% announced rate, June’s 12.5% proposed rate and July’s additional 10% duty, but no calendar-2025 export value. They also do not identify the requested Reuters/PIB/USTR/CRS/Embassy source list in full. I cannot make the requested change in full without adding unsupported information, so slide 3 wasn't changed.",
  "The sources support the Fed policy-rate range of 3¾–4% on October 28, the US 10-year Treasury yield of 4.835% on November 5, the RBI repo rate of 5.50% on October 7, and the RBI FY2026–27 inflation projection of 5.2%. They do not date that inflation projection to October or establish the requested yields/dollar → foreign investor hurdle/rupee → Indian valuations transmission. Nomura links its lower Indian market valuation multiple to harder developed-market interest rates and foreign outflows; Reuters reports dollar recovery despite declining Treasury yields. The requested change cannot be made in full without adding unsupported claims, so slide 4 wasn't changed.",
  "The supplied sources support NSDL total equity net investment of ₹14,767.73 crore, comprising stock-exchange route ₹14,729.37 crore and primary market and others ₹38.36 crore, with reporting date November 9—not necessarily a single trading day. They do not provide Brent at $98.29/barrel, a +3.88% move on November 5, or Citi estimates that a $10/barrel fall narrows CAD by 30–40 bp and eases inflation by about 50 bp. Nor do they provide Reuters or Citi–Business Standard source passages supporting those figures. The requested change therefore cannot be made in full from these facts, so slide 5 wasn't changed.",
  "The requested callouts cannot be supported by the supplied facts: they give worldwide IT spending growth of 15% for 2027, but no $7.35 trillion spending level or proposed $103,265 H-1B fee. They say visa costs should not be presented as a settled, universally applicable new charge, but do not establish that the fee is disputed. No Reuters source is supplied. The requested changes therefore cannot be made in full without adding unsupported figures and attribution, so slide 6 wasn't changed.",
  "The requested title says all 16 sectors rallied, but the sources describe only a broad rebound and give no sector count. The requested foreign-buying anchor of ₹14,767.73 crore is also absent: the foreign-buying evidence-anchor cells are empty. The sources support Brent at $98.29 per barrel on November 5, an additional India duty of 10%, and a proposed new H-1B fee of $103,265, but cannot support the requested change in full, so slide 8 wasn't changed.",
  "The requested changes cannot be supported in full. The sources give Nifty 50 election-week performance of 8.6%, Nomura’s March 2027 Nifty target of 24,000, and Morgan Stanley’s June 2027 Sensex targets of 89,000, 1,00,000 and 66,000. They do not give the 9 November Nifty level of 25,044.65, the 4.17% downside comparison, or the Morgan Stanley oil conditions below $75 and above $120. They also do not identify NSE, Nomura, Morgan Stanley and Reuters as the underlying sources for all those requested anchors. Nomura’s target predates the election rally and is not presented as a newly reaffirmed post-election forecast, so slide 9 wasn't changed.",
  "The sources support the Nifty close of 25,044.65 points, NSE-published Nifty P/E of 20.48 times and Citi’s December 2027 target of 28,000 points, with upside calculated from the close. They do not support the full requested change: the watchlist names US Treasury yields and IT contract conversion, not the dollar or H-1B; the outlook runs to November 2027, with no six-month assessment. Full NSE/Citi citations and channel-source details are also absent from the supplied facts. I therefore left the slide unchanged, so slide 10 wasn't changed.",
];

/** Every sentence of a line ends a sentence: nothing is cut in two. */
const whole = (line: string) => /[.!?]$/.test(line) && !/…$/.test(line);

describe("tester 10 Nov, job 597dc96c: the card's line is whole", () => {
  it("the recorded line (3,951 characters) becomes short lines per slide, each whole, within the card", () => {
    const line = fitLine([
      "Slides 2 and 7 changed; the other 8 are as they were.",
      ...shortDeclines(DECLINED_597),
    ]);
    expect(line.length).toBeLessThanOrEqual(LINE_CHARS);
    expect(whole(line)).toBe(true);
    expect(line).toBe(
      "Slides 2 and 7 changed; the other 8 are as they were. Slide 3 wasn't changed: the requested $103.82 billion callout for Indian goods exports to the US in calendar 2025 is not supported by the supplied facts. Slide 8 wasn't changed: the requested title says all 16 sectors rallied, but the sources describe only a broad rebound and give no sector count. Slide 9 wasn't changed: the requested changes cannot be supported in full. Slides 4, 5, 6 and 10 weren't changed; Moe has the reasons."
    );
  });

  it("more than the card holds: whole sentences while they fit, then how many more Moe has", () => {
    const many = Array.from(
      { length: 12 },
      (_, i) =>
        `The sources give no figure for the sector anchor number ${i + 1} that the change asks for on this slide, so slide ${i + 2} wasn't changed.`
    );
    const line = fitLine([
      "Slide 14 changed; the other 12 are as they were.",
      ...shortDeclines(many),
    ]);
    expect(line.length).toBeLessThanOrEqual(LINE_CHARS);
    expect(line.startsWith("Slide 14 changed; the other 12 are as they were. ")).toBe(true);
    expect(line).toMatch(/ \d+ more notes aren't shown here; Moe has them\.$/);
    const left = Number(/ (\d+) more notes/.exec(line)![1]);
    const shown = (line.match(/wasn't changed\./g) ?? []).length;
    expect(shown + left).toBe(12);
  });

  it("a line that fits is left exactly as it was", () => {
    expect(fitLine(["Slide 3 changed; the other 5 are as they were."])).toBe(
      "Slide 3 changed; the other 5 are as they were."
    );
    expect(shortDeclines(["The sources say otherwise, so slide 3 wasn't changed."])).toEqual([
      "The sources say otherwise, so slide 3 wasn't changed.",
    ]);
  });

  it("through the job: long declines from the revision still end as a whole line within the card", async () => {
    const s = services(await deck(6), {
      model: fakeModel({
        override: ({ edit, index }) =>
          edit && index > 0
            ? { decline: DECLINED_597[index]!.replace(/, so slide \d+ wasn't changed\.$/, "") }
            : undefined,
      }).model,
    });
    const { done } = await run(s.svc, {
      fileId: FILE,
      changes: [2, 3, 4, 5, 6].map((slide) => ({ slide, change: "Add the anchors" })),
    });
    const line = done.edited!.line;
    expect(line.length).toBeLessThanOrEqual(LINE_CHARS);
    expect(whole(line)).toBe(true);
    expect(line.startsWith("Slide 2 changed; the other 5 are as they were.")).toBe(true);
    // Every slide not changed is named on the card, with its reason or among those Moe has.
    for (const n of [3, 4, 5, 6]) expect(line).toMatch(new RegExp(`\\b${n}\\b`));
  }, 60_000);
});

/**
 * Walk 10 Nov, check 4 ("Add a slide on government schemes after slide 2", Everyday): stopped at "5¢ · not charged"
 * while looking at the finished slides; the retry, with no visual fix to make, finished at 3¢. The spend of the first
 * try, in the price's own units: the fill with its three fix rounds (four calls), a look, the visual fix, and a second
 * look. The price before counted three calls and one look, so its ceiling (1.5 times) fell inside the visual fix.
 */
describe("walk 10 Nov, check 4: a deck change's ceiling fits the look it runs", () => {
  const add = {
    fileId: FILE,
    changes: [{ kind: "add", slide: 2, change: "Government schemes", from: { answers: [1] } }],
  };
  const named = () =>
    addMaterial(
      { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: null },
      add.changes as never,
      "India quick commerce"
    ).chars.get(0)!;

  it("the price before stopped inside the look; the price now covers it", () => {
    const c = writtenSlideCosts(named(), "casual");
    const before = 3 * c.call + c.look;
    const now = writtenSlideUsd(named(), "casual");
    const atFix = 4 * c.call + c.look + c.visualFix;
    const all = atFix + c.look;
    expect(1.5 * before).toBeLessThan(atFix);
    expect(1.5 * now).toBeGreaterThan(all);
    // Pinned in dollars (provider cost, DeepSeek V4 Pro and GLM-5.3 Flash): a fill call $0.0081, the visual fix
    // $0.0101, a look $0.00075. Before: priced $0.0251, ceiling $0.0377, while the run reaches $0.0433 at its visual
    // fix (about 5¢ shown at cost plus 20%, as the walk saw). Now: priced $0.0360, ceiling $0.0540, the whole run $0.0441.
    expect(c.call).toBeCloseTo(0.0081, 4);
    expect(c.visualFix).toBeCloseTo(0.0101, 4);
    expect(c.look).toBeCloseTo(0.00075, 6);
    expect(before).toBeCloseTo(0.0251, 4);
    expect(atFix).toBeCloseTo(0.0433, 4);
    expect(now).toBeCloseTo(0.036, 4);
    expect(all).toBeCloseTo(0.0441, 4);
  });

  /** The fake model, priced as the walk's first try spent, with a design check that flags the new slide once. */
  function walkModel(prices: { fill: number; fix: number; look: number }) {
    const fake = fakeModel().model as unknown as {
      chatJSON: (o: CallOpts) => Promise<{ data: unknown; calls: { usd: number }[] }>;
    };
    let looks = 0;
    let fills = 0;
    return {
      looks: () => looks,
      model: {
        chatJSON: async (o: CallOpts) => {
          const system = typeof o.messages[0]?.content === "string" ? o.messages[0].content : "";
          if (system.includes("You review rendered slides")) {
            looks++;
            const page = Number(/Slides (\d+)/.exec(JSON.stringify(o.messages[1]?.content))?.[1]);
            const flags =
              looks === 1
                ? [
                    {
                      slide: page,
                      severity: "high",
                      message: "A third of the slide is empty.",
                      fix: "Fill it.",
                    },
                  ]
                : [];
            return {
              data: { flags },
              calls: [{ message: { role: "assistant", content: "{}" }, usd: prices.look }],
            };
          }
          const r = await fake.chatJSON(o);
          const visual = JSON.stringify(o.messages.at(-1)?.content ?? "").includes("Visual:");
          // The visual fix says something the fill did not, so the file shows whether it was drawn.
          if (visual) {
            const items = (r.data as { blocks?: { items?: { text: string }[] }[] }).blocks?.[0]
              ?.items;
            if (items?.[0]) items[0].text = FIXED;
          }
          // The first fill stands for the fill and its three fix rounds, as the walk's first try spent.
          const usd = visual ? prices.fix : fills++ === 0 ? 4 * prices.fill : prices.fill;
          return { ...r, calls: r.calls.map((c) => ({ ...c, usd })) };
        },
      } as never,
    };
  }

  const FIXED = "The visual fix redrew this point.";

  const render = async (pptx: Buffer) =>
    deckSlides(pptx).map((_, i) => ({ n: i + 1, png: Buffer.from("png") }));

  it("the walk's first try now runs to the end: the slide is added, charged what it used", async () => {
    const c = writtenSlideCosts(named(), "casual");
    const m = walkModel({ fill: c.call, fix: c.visualFix, look: c.look });
    const s = services(await deck(5), { model: m.model, renderFor: () => render });
    const { done, row } = await run(s.svc, add);
    expect(done.status).toBe("done");
    expect(done.edited?.line).toBe("A new slide added after 2; the other 5 are as they were.");
    expect(m.looks()).toBe(2);
    expect(row.spentUsd).toBeCloseTo(4 * c.call + c.visualFix + 2 * c.look, 9);
    expect(row.spentUsd).toBeLessThan(jobCapUsd(row));
    // The one billing rule, unchanged: what it used, at cost plus 20%.
    expect(done.chargedUsd).toBeCloseTo(Math.round(row.spentUsd * 1.2 * 1e6) / 1e6, 6);
  }, 60_000);

  it("past its ceiling during the look, a change stops softly: the slide it wrote is handed over, never thrown away", async () => {
    const c = writtenSlideCosts(named(), "casual");
    const cap = 1.5 * writtenSlideUsd(named(), "casual");
    // A look that costs most of the ceiling: the fill and the look pass it, the visual fix and second look are not made.
    const m = walkModel({ fill: c.call, fix: c.visualFix, look: cap * 0.9 });
    const s = services(await deck(5), { model: m.model, renderFor: () => render });
    const { done, row } = await run(s.svc, add);
    expect(done.status).toBe("done");
    expect(s.replaced).toHaveLength(1);
    expect(done.edited?.line).toBe("A new slide added after 2; the other 5 are as they were.");
    expect(m.looks()).toBe(1);
    expect(row.spentUsd).toBeGreaterThan(jobCapUsd(row));
    // Charged what it used up to its ceiling, at cost plus 20% (chargeableUsd), and the card shows it.
    expect(row.chargedUsd).toBeCloseTo(
      Math.round(chargeableUsd(row.spentUsd, jobCapUsd(row)) * 1.2 * 1e6) / 1e6,
      6
    );
    expect(done.costUsd).toBeGreaterThan(0);
  }, 60_000);

  it("review, must-fix 1: the visual fix crosses the ceiling; the file holds the fixed slide its saved plan says", async () => {
    const c = writtenSlideCosts(named(), "casual");
    const cap = 1.5 * writtenSlideUsd(named(), "casual");
    // The fill and the look stay under the ceiling; the visual fix call is the one that crosses it.
    const m = walkModel({ fill: c.call, fix: cap, look: c.look });
    const s = services(await deck(5), { model: m.model, renderFor: () => render });
    const { done, row } = await run(s.svc, add);
    expect(done.status).toBe("done");
    expect(row.spentUsd).toBeGreaterThan(jobCapUsd(row));
    // No second look past the ceiling.
    expect(m.looks()).toBe(1);
    const saved = s.replaced[0]!;
    const plan = planOf(saved)!.plan;
    expect(JSON.stringify(plan.slides[1]!.slide)).toContain(FIXED);
    // The page in the file is the one its plan saved: drawn again after the fix.
    expect(deckSlides(saved)[2]!.paragraphs.join(" ")).toContain(FIXED);
  }, 60_000);

  it("review, must-fix 3: a save that fails after the ceiling is a failure, logged, never called a cost stop", async () => {
    const c = writtenSlideCosts(named(), "casual");
    const cap = 1.5 * writtenSlideUsd(named(), "casual");
    const m = walkModel({ fill: c.call, fix: c.visualFix, look: cap * 0.9 });
    const errors: string[] = [];
    const s = services(await deck(5), {
      model: m.model,
      renderFor: () => render,
      replaceDocument: async () => {
        throw new Error("storage is down");
      },
    });
    const log = s.svc.log;
    s.svc.log = {
      ...log,
      error: (_o: unknown, msg?: string) => void errors.push(String(msg)),
    } as never;
    const { row } = await run(s.svc, add);
    expect(row.status).toBe("failed");
    expect(row.detail.endedNote).not.toMatch(/costing more than its price/);
    expect(errors).toContain("file job: failed");
  }, 60_000);

  it("review, small 7: nothing changed because of the cost limit says so, and is marked for Try again", async () => {
    // Slide 5's first fill types a figure no fact states; its fix round is past the ceiling.
    const fake = fakeModel({ typeFigureOn: [3] }).model as unknown as {
      chatJSON: (o: CallOpts) => Promise<{ data: unknown; calls: { usd: number }[] }>;
    };
    // The first fill alone passes the ceiling (under the runaway stop at twice it).
    const cap = 1.5 * editQuote({ fileId: FILE, changes: [{ slide: 5, change: "Plainer" }] }).usd;
    const model = {
      chatJSON: async (o: CallOpts) => {
        const r = await fake.chatJSON(o);
        return { ...r, calls: r.calls.map((x) => ({ ...x, usd: 1.1 * cap })) };
      },
    } as never;
    const s = services(await deck(6), { model });
    const { done } = await run(s.svc, {
      fileId: FILE,
      changes: [{ slide: 5, change: "Plainer" }],
    });
    expect(s.replaced).toEqual([]);
    expect(done.edited).toEqual({
      fileId: FILE,
      line: "The change reached its cost limit before this slide held, so slide 5 wasn't changed.",
      earlier: null,
      unchanged: true,
      retry: true,
    });
  }, 60_000);
});

describe("review, must-fix 2: a slide whose words alone change stops softly at the ceiling", () => {
  it("editWords at the limit declines its slide with why, never throws", async () => {
    const facts = readFacts(sampleFacts());
    const r = await editWords(
      facts,
      [{ page: 7, change: "Plainer", paragraphs: ["Added by hand", "Riders do more runs"] }],
      {
        model: fakeModel().model,
        signal: new AbortController().signal,
        onSpend: () => {},
        overBudget: () => true,
      }
    );
    expect(r.done.size).toBe(0);
    expect(r.limited).toBe(true);
    expect(r.declined).toEqual([
      {
        page: 7,
        why: "The change reached its cost limit before this slide held, so slide 7 wasn't changed.",
      },
    ]);
  });
});

describe("review, must-fix 4: a long reason is never dropped, for an add too", () => {
  const long = (tail: string) =>
    `The sources give no figure for the anchor the analyst asked for on this slide. ${"They name other measures for other years, none of them this one. ".repeat(4)}${tail}`;

  it("an add's long reason keeps its slide and its first sentence", () => {
    expect(
      shortDeclines([long("So the request can't be met, so the slide after 4 wasn't added.")])
    ).toEqual([
      "The slide after 4 wasn't added: the sources give no figure for the anchor the analyst asked for on this slide.",
    ]);
  });

  it("a long reason of no known form is counted, never left out", () => {
    expect(shortDeclines([long("Nothing more can be said.").replace(/\. /g, "; ")])).toEqual([
      "1 change wasn't made; Moe has the reason.",
    ]);
  });
});

describe("review, small 5: Moe's read of a change that changed nothing agrees with the card", () => {
  it("jobText says not made, and Nothing changed", () => {
    const text = jobText({
      id: "00000000-0000-4000-8000-0000000000aa",
      kind: "job",
      format: "pptx",
      status: "done",
      offerId: null,
      resultDocumentId: FILE,
      detail: {
        title: "Deck",
        edited: { fileId: FILE, line: COVER, earlier: null, unchanged: true },
      },
    } as never);
    expect(text).toContain("(not made)");
    expect(text).toContain(`Nothing changed: ${COVER}`);
    expect(text).not.toContain("What changed");
  });
});
