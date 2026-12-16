/**
 * A file job runs on the tier its chat ran on (moe-next/models.ts TIERS): the offer copies the chat's tier, the job
 * copies the offer's, and the job's model calls and priced estimate follow it. No database, no paid call.
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema, type FileJob } from "@simplesurface/shared";
import { createOffer, readJob, startJob, type FileServices } from "../../lib/file-jobs.js";
import { estimateSlidesUsd } from "../pptx.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import type { CallOpts } from "../../moe-next/llm.js";
import type { Tier } from "../../moe-next/models.js";
import { fakeServices, outlineOfRows, THREAD, USER, WS } from "./helpers.js";

function services() {
  const fake = fakeModel();
  const models: string[] = [];
  const made = fakeServices({
    model: {
      chatJSON: ((o: CallOpts) => {
        models.push(o.model);
        return (fake.model.chatJSON as (o: CallOpts) => Promise<unknown>)(o);
      }) as never,
    },
  });
  return { ...made, models };
}

const offer = (svc: FileServices, tier?: Tier) =>
  createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "slides of the market answer" },
    hints: { outline: outlineOfRows(5) },
    ...(tier ? { tier } : {}),
  });

async function settled(svc: FileServices, jobId: string): Promise<FileJob> {
  await vi.waitFor(
    async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return fileJobSchema.parse(await readJob(svc, jobId));
}

describe("a file job's tier", () => {
  it("is casual when the chat names none, and the slides are written by the casual model", async () => {
    const { svc, mem, models } = services();
    const o = fileOfferSchema.parse(await offer(svc));
    expect(mem.offers.get(o.offerId)!.tier).toBe("casual");
    const job = fileJobSchema.parse(
      await startJob(svc, o.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    expect(mem.jobs.get(job.id)!.tier).toBe("casual");
    await settled(svc, job.id);
    expect(models.length).toBeGreaterThan(0);
    expect(new Set(models)).toEqual(new Set(["deepseek-v4-pro"]));
  }, 60_000);

  it("copies the chat's tier onto the offer and the job, writes with the tier's slides model and prices for it", async () => {
    const { svc, mem, models } = services();
    const o = fileOfferSchema.parse(await offer(svc, "serious"));
    const stored = mem.offers.get(o.offerId)!;
    expect(stored.tier).toBe("serious");
    // The estimate (the balance gate and the job's 1.5x cap) is the serious tier's, not DeepSeek's.
    expect(stored.estimateUsd).toBeCloseTo(estimateSlidesUsd(6, "serious"), 9);
    expect(stored.estimateUsd).toBeGreaterThan(estimateSlidesUsd(6, "casual"));

    const job = fileJobSchema.parse(
      await startJob(svc, o.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    expect(mem.jobs.get(job.id)!.tier).toBe("serious");
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(new Set(models)).toEqual(new Set(["gpt-6.1-sol"]));
    // The job's trace names the model it ran on.
    const named = mem.jobs.get(job.id)!.detail.trace.flatMap((t) => (t.model ? [t.model] : []));
    expect(named.length).toBeGreaterThan(0);
    expect(new Set(named)).toEqual(new Set(["gpt-6.1-sol"]));
  }, 60_000);
});
