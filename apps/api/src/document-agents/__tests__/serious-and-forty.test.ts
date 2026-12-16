/**
 * The serious tier makes slides end to end from an outline over a simpledoc (release batch, item 10), and a 40-slide
 * deck fits (item 11): the offer, the sign-off, the estimate and the job's cap, the models and their allowance, the
 * plan, and the ceiling (rows plus the cover, never more than 40). A fake model, no database, no network, no cost.
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import {
  createOffer,
  jobCapUsd,
  signOffFor,
  startJob,
  type FileServices,
} from "../../lib/file-jobs.js";
import type { CallOpts } from "../../moe-next/llm.js";
import { MODELS, modelFor, TIERS, type Tier } from "../../moe-next/models.js";
import { factsFromBriefing } from "../../slide-maker/facts.js";
import { fakeModel, makeDeck } from "../../slide-maker/__tests__/fake-model.js";
import { briefingOf } from "../briefing.js";
import { estimateSlidesUsd } from "../pptx.js";
import { DOC_ID, fakeServices, snapshotOf, THREAD, USER, WS } from "./helpers.js";

/** A report of `parts` parts, each with its own paragraph of figures: material for a deck of dozens of slides. */
function reportOf(parts: number): string {
  const body = (n: number) =>
    [
      `Part ${n} covers one slice of the specialty coffee industry. Sales reached $${n + 1}.${n} billion in 2025, up ${10 + n}% on 2024 [1], and ${20 + n} chains opened ${100 * n + 50} new sites.`,
      `Premium roasters grew ${12 + n}% a year while the mass market grew ${2 + n / 2}% a year, so the premium share rose from ${20 + n}% to ${25 + n}% by 2025 [2]. Average spend per visit was $${4 + n}.${n}0 and ${30 + n}% of visits were repeat visits.`,
      `Supply is concentrated: the top ${3 + n} roasters hold ${40 + n}% of volume, and green coffee cost $${2 + n}.${n}0 a kilo in 2025 against $${1 + n}.${n}0 in 2024 [3]. ${"Buyers keep paying more for traceable origin and for fresher roasts. ".repeat(14)}`,
    ].join("\n\n");
  return `# Specialty coffee, global

For investors. Where is the growth?

${Array.from({ length: parts }, (_, i) => `## ${i + 1} · Part ${i + 1}\n\n${body(i + 1)}\n`).join("\n")}
## Sources

1. [Industry report](https://example.com/1)
2. [Trade body](https://example.com/2)
3. [Commodity data](https://example.com/3)
`;
}

const SIX_PARTS = reportOf(6);

function services(md: string) {
  const fake = fakeModel();
  const seen: CallOpts[] = [];
  const made = fakeServices({
    md,
    model: {
      chatJSON: ((o: CallOpts) => {
        seen.push(o);
        return (fake.model.chatJSON as (o: CallOpts) => Promise<unknown>)(o);
      }) as never,
    },
  });
  return { ...made, seen, fake };
}

/** An outline of `rows` rows spread over the simpledoc's six parts, in turn. */
const rowsOver = (rows: number) =>
  Array.from({ length: rows }, (_, i) => ({
    title: `Slide ${i + 2}: the growth in part ${(i % 6) + 1}`,
    from: { parts: [`Part ${(i % 6) + 1}`] },
  }));

/** A deck of `slides` slides: the cover and `slides - 1` rows. */
const offerFor = (svc: FileServices, tier: Tier, slides: number) =>
  createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: DOC_ID,
    format: "pptx",
    hints: { outline: rowsOver(slides - 1) },
    tier,
  });

async function settled(svc: FileServices, jobId: string) {
  await vi.waitFor(
    async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"),
    { timeout: 60_000, interval: 10 }
  );
  return (await svc.store.getJob(jobId))!;
}

describe("the serious tier's slide maker config", () => {
  it("resolves a model that exists, with a host to ask, and maker limits and a cap", () => {
    const key = modelFor("serious", "slides");
    expect(key).toBe("gpt-6.1-sol");
    expect(Object.keys(MODELS[key].hosts)).toContain("openai");
    const t = TIERS.serious;
    expect(t.capUsd).toBeGreaterThan(TIERS.casual.capUsd);
    expect(t.makerLimits.capUsd).toBeGreaterThan(TIERS.casual.makerLimits.capUsd);
    // The estimate (and so the job's 1.5x cap and the sign-off cap) grows with the model's price.
    expect(estimateSlidesUsd(12, "serious")).toBeGreaterThan(estimateSlidesUsd(12, "casual"));
  });

  it("makeSlides on the serious model resolves and runs: 8 slides, every call on the model, no throw", async () => {
    const fake = fakeModel();
    const seen: CallOpts[] = [];
    const briefing = briefingOf(snapshotOf(SIX_PARTS), { skipEmptyParts: true });
    const r = await makeDeck(
      factsFromBriefing(briefing),
      { pages: 8, date: "19 October 2026" },
      {
        model: {
          chatJSON: ((o: CallOpts) => {
            seen.push(o);
            return (fake.model.chatJSON as (o: CallOpts) => Promise<unknown>)(o);
          }) as never,
        },
        signal: new AbortController().signal,
        slideModel: modelFor("serious", "slides"),
      }
    );
    expect(r.pages).toHaveLength(8);
    expect(new Set(seen.map((o) => o.model))).toEqual(new Set(["gpt-6.1-sol"]));
    expect(seen.every((o) => o.effort === "low")).toBe(true);
  });

  it("the calls carry the serious model, low effort, and an allowance that is not eaten by the thinking", async () => {
    const { svc, mem, seen } = services(SIX_PARTS);
    const offer = fileOfferSchema.parse(await offerFor(svc, "serious", 8));
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
      })
    );
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(mem.jobs.get(job.id)!.tier).toBe("serious");
    expect(new Set(seen.map((o) => o.model))).toEqual(new Set(["gpt-6.1-sol"]));
    expect(seen.every((o) => o.effort === "low")).toBe(true);
    // A slide's fill is 2,400 tokens for a model that does not think aloud; this one gets four times that. (The outline's
    // titles here type "Point 1": the one headline rewrite before the fill is a small call of its own.)
    const slideCalls = seen.filter(
      (o) => !JSON.stringify(o.messages).includes("THE SLIDE'S HEADLINE")
    );
    expect(Math.min(...slideCalls.map((o) => o.maxTokens ?? 0))).toBeGreaterThanOrEqual(2_400 * 4);
  }, 60_000);

  it("a casual job is as it was: its own model, no reasoning effort, the small allowance", async () => {
    const { svc, seen } = services(SIX_PARTS);
    const offer = fileOfferSchema.parse(await offerFor(svc, "casual", 8));
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
      })
    );
    expect((await settled(svc, job.id)).status).toBe("done");
    expect(new Set(seen.map((o) => o.model))).toEqual(new Set(["deepseek-v4-pro"]));
    expect(seen.every((o) => o.effort === undefined)).toBe(true);
    expect(Math.min(...seen.map((o) => o.maxTokens ?? 0))).toBeLessThan(2_400 * 4);
  }, 60_000);

  it("a report job on the serious tier is priced for the serious model, so its cap is not the casual one (it would stop at 'costing more than its price')", async () => {
    const { svc, mem } = services(SIX_PARTS);
    const offer = fileOfferSchema.parse(await offerFor(svc, "serious", 8));
    const stored = mem.offers.get(offer.offerId)!;
    expect(stored.estimateUsd).toBeCloseTo(estimateSlidesUsd(8, "serious"), 9);
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
      })
    );
    const row = mem.jobs.get(job.id)!;
    expect(row.estimateUsd).toBeCloseTo(estimateSlidesUsd(8, "serious"), 9);
    expect(jobCapUsd(row)).toBeCloseTo(1.5 * estimateSlidesUsd(8, "serious"), 9);
    expect(jobCapUsd(row)).toBeGreaterThan(1.5 * estimateSlidesUsd(8, "casual"));
    await settled(svc, job.id);
  }, 60_000);
});

describe("40 slides from one question", () => {
  it("a 39-row outline on a six-part report: 40 slides (39 content and the cover), planned in runs of rows, spread over every part", async () => {
    const fake = fakeModel();
    const briefing = briefingOf(snapshotOf(SIX_PARTS), { skipEmptyParts: true });
    expect(briefing.parts).toHaveLength(6);
    const r = await makeDeck(
      factsFromBriefing(briefing),
      { pages: 40, date: "19 October 2026" },
      { model: fake.model, signal: new AbortController().signal }
    );
    // The plan: the cover and 39 content slides, exactly.
    expect(r.pages).toHaveLength(40);
    expect(r.plan.slides).toHaveLength(39);
    expect(r.plan.dropped).toEqual([]);
    expect(r.plan.countNote).toBeNull();
    // No call plans more than 15 slides: three runs of 13 rows, all at once.
    const planCalls = fake.log.filter((l) => l.purpose === "plan").length;
    expect(planCalls).toBe(3);
    expect(fake.log.filter((l) => l.purpose === "fill")).toHaveLength(39);
    // The spread: each of the six parts (R1 … R6) carries slides, and no part carries a third of the deck.
    const perPart = new Map<string, number>();
    for (const s of r.plan.slides) {
      const parts = new Set(s.planned.from.map((id) => id.split(".")[0]!));
      for (const p of parts) perPart.set(p, (perPart.get(p) ?? 0) + 1);
    }
    expect([...perPart.keys()].sort()).toEqual(["R1", "R2", "R3", "R4", "R5", "R6"]);
    for (const n of perPart.values()) {
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(39 / 3);
    }
  }, 60_000);

  it("the offer for 40 slides on a report that can carry them: the cap is shown, nothing else is priced", async () => {
    const { svc } = services(SIX_PARTS);
    for (const tier of ["casual", "serious"] as const) {
      const offer = fileOfferSchema.parse(await offerFor(svc, tier, 40));
      expect(offer.blocked).toBeNull();
      expect(offer.outline).toHaveLength(39);
      expect(offer.units).toBe("40 slides");
      expect(offer.note).toBeUndefined();
      // The cap is the tier's own: the serious model's is the larger.
      expect(offer.signOff).toEqual(signOffFor(40, 1.2, tier));
      expect(JSON.stringify(offer)).not.toMatch(/quoteUsd/);
    }
    expect(signOffFor(40, 1.2, "serious")!.capUsd).toBeGreaterThan(
      signOffFor(40, 1.2, "casual")!.capUsd
    );
  });

  it("starting 40 slides needs the sign-off; with it the job runs on the serious model to a deck", async () => {
    const { svc, mem, seen } = services(SIX_PARTS);
    const offer = fileOfferSchema.parse(await offerFor(svc, "serious", 40));
    const cap = offer.signOff!.capUsd;
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: true,
    });
    expect(refused).toMatchObject({
      status: 422,
      error: "sign_off_required",
      extra: { signOff: { capUsd: cap } },
    });
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
        acceptCapUsd: cap,
      })
    );
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(done.detail.signedCapUsd).toBe(cap);
    expect(done.detail.units).toMatch(/^(39|40|41) slides$/);
    expect(new Set(seen.map((o) => o.model))).toEqual(new Set(["gpt-6.1-sol"]));
    expect(mem.jobs.get(job.id)!.tier).toBe("serious");
  }, 120_000);

  it("a thin simpledoc never cuts a 40-slide outline: the count is the rows, and the sign-off comes first (m3e)", async () => {
    // One part of a few hundred words used to be "enough for about 9 slides".
    const { svc } = services(reportOf(1));
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
        hints: {
          outline: Array.from({ length: 39 }, (_, i) => ({
            title: `Point ${i + 2}`,
            from: { parts: ["Part 1"] },
          })),
        },
      })
    );
    expect(offer.blocked).toBeNull();
    expect(offer.units).toBe("40 slides");
    expect(offer.note).toBeUndefined();
    expect(offer.signOff).toEqual(signOffFor(40, 1.2, "casual"));
    // Nothing starts, and nothing is spent, without the analyst's OK on the cap.
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect(refused).toMatchObject({ status: 422, error: "sign_off_required" });
    expect(await svc.store.countRunning(USER)).toBe(0);
  });
});

describe("the ceiling: rows plus the cover, never more than 40", () => {
  it("a 45-row outline: the offer holds 39 rows and the cover, says why, and needs the 40-slide sign-off", async () => {
    const { svc, mem } = services(SIX_PARTS);
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
        hints: { outline: rowsOver(45), slidesAsked: 46 },
      })
    );
    expect(offer.outline).toHaveLength(39);
    expect(mem.offers.get(offer.offerId)!.detail.outline).toHaveLength(39);
    expect(offer.units).toBe("40 slides");
    // Its own line, with the count it holds for: the card shows it only while it shows 40 slides.
    expect(offer.limit).toEqual({
      text: "40 is the most in one set, so this offer is for 40.",
      slides: 40,
    });
    expect(offer.note).toBeUndefined();
    expect(offer.signOff).toEqual(signOffFor(40, 1.2, "casual"));
    expect(mem.offers.get(offer.offerId)!.estimateUsd).toBeCloseTo(estimateSlidesUsd(40), 9);
  });

  it("45 rows sent at Start (an offer stored under a higher ceiling): held to 39 and the cover, signed off at 40", async () => {
    const { svc, mem } = services(SIX_PARTS);
    const offer = fileOfferSchema.parse(await offerFor(svc, "casual", 40));
    // As if stored when a set held more: 45 rows on the record.
    const stored = mem.offers.get(offer.offerId)!;
    stored.detail.outline = rowsOver(45).map((r, i) => ({
      id: `r${i + 1}`,
      title: r.title,
      from: r.from,
      fromLabel: `From: simpledoc part “${r.from.parts[0]}”`,
    }));
    const { toFileOffer } = await import("../../lib/file-jobs.js");
    // The card never shows more than a set holds.
    expect(toFileOffer(stored).outline).toHaveLength(39);
    const sent = stored.detail.outline.map((r) => ({ id: r.id, title: r.title }));
    expect(sent).toHaveLength(45);
    const refused = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
      outline: sent,
    });
    expect(refused).toMatchObject({
      status: 422,
      error: "sign_off_required",
      extra: { signOff: signOffFor(40, 1.2, "casual") },
    });
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
        outline: sent,
        acceptCapUsd: signOffFor(40, 1.2, "casual")!.capUsd,
      })
    );
    const row = mem.jobs.get(job.id)!;
    expect(JSON.parse(row.detail.answers.outline!)).toHaveLength(39);
    expect(row.estimateUsd).toBeCloseTo(estimateSlidesUsd(40), 9);
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(done.detail.units).toMatch(/^(39|40) slides$/);
  }, 120_000);

  it("removing a row on the card takes a 40-slide deck under the sign-off line", async () => {
    const { svc } = services(SIX_PARTS);
    const offer = fileOfferSchema.parse(await offerFor(svc, "casual", 40));
    const kept = offer.outline!.slice(1).map((r) => ({ id: r.id, title: r.title }));
    const job = await startJob(svc, offer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
      outline: kept,
    });
    expect(job).toMatchObject({ status: "running" });
    await settled(svc, (job as { id: string }).id);
  }, 120_000);
});
