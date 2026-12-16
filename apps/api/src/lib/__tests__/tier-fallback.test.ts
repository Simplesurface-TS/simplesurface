/**
 * A file job on the $$ tier whose OpenAI call fails goes on with the $ tier's models and says so in one plain line.
 * A fake host that fails, no network, no cost.
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import { createOffer, readJob, startJob, type FileServices } from "../file-jobs.js";
import { JSONReplyError, type CallOpts } from "../../moe-next/llm.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import {
  DOC_ID,
  fakeServices,
  outlineOfRows,
  THREAD,
  USER,
  WS,
} from "../../document-agents/__tests__/helpers.js";
import { everydayModelFor, FELL_BACK_NOTE, tierFallback } from "../tier-fallback.js";

const calls = () => {
  const seen: { model: string; effort?: unknown }[] = [];
  return { seen };
};

describe("the fallback", () => {
  it("maps a $$ model to the $ tier's model for the same step, and nothing else", () => {
    expect(everydayModelFor("serious", "gpt-6.1-sol")).toBe("deepseek-v4-pro");
    expect(everydayModelFor("serious", "gpt-6-luna")).toBe("deepseek-v4-flash");
    expect(everydayModelFor("serious", "deepseek-v4-pro")).toBeNull();
    expect(everydayModelFor("casual", "gpt-6.1-sol")).toBeNull();
  });

  it("a $$ call whose host fails is made again on the $ model, and the rest of the job stays there", async () => {
    const { seen } = calls();
    const inner = {
      chatJSON: vi.fn(async (o: { model: string; effort?: unknown }) => {
        seen.push({ model: o.model, effort: o.effort });
        if (o.model === "gpt-6.1-sol") throw new Error("openai 503");
        return { data: {}, calls: [] };
      }),
    };
    const fb = tierFallback("serious");
    const model = fb.json(inner as never) as unknown as typeof inner;
    await model.chatJSON({ model: "gpt-6.1-sol", effort: "low" });
    expect(fb.used()).toBe(true);
    await model.chatJSON({ model: "gpt-6.1-sol", effort: "low" });
    expect(seen).toEqual([
      { model: "gpt-6.1-sol", effort: "low" },
      { model: "deepseek-v4-pro", effort: undefined },
      { model: "deepseek-v4-pro", effort: undefined },
    ]);
  });

  it("a Stop, a reply the model got wrong, a $ model or the $ tier is not a reason to change models", async () => {
    const stop = new AbortController();
    const inner = (err: Error) => ({
      chatJSON: vi.fn(async () => {
        throw err;
      }),
    });
    for (const [tier, opts, err] of [
      ["serious", { model: "gpt-6.1-sol", signal: stop.signal }, new Error("stopped")],
      ["serious", { model: "gpt-6.1-sol" }, new JSONReplyError("not json", [])],
      ["serious", { model: "deepseek-v4-pro" }, new Error("503")],
      ["casual", { model: "gpt-6.1-sol" }, new Error("503")],
    ] as const) {
      if (opts.model === "gpt-6.1-sol" && "signal" in opts) stop.abort();
      const i = inner(err) as unknown as { chatJSON: ReturnType<typeof vi.fn> };
      const fb = tierFallback(tier);
      await expect(
        (fb.json(i as never) as unknown as typeof i).chatJSON(opts as never)
      ).rejects.toBe(err);
      expect(i.chatJSON).toHaveBeenCalledTimes(1);
      expect(fb.used()).toBe(false);
    }
  });

  it("the Excel maker's plain chat call falls back the same way", async () => {
    const seen: string[] = [];
    const chat = async (o: CallOpts) => {
      seen.push(o.model);
      if (o.model === "gpt-6.1-sol") throw new Error("openai 503");
      return { message: { role: "assistant", content: "ok" } } as never;
    };
    const fb = tierFallback("serious");
    await fb.chat(chat)({ model: "gpt-6.1-sol", messages: [] });
    expect(seen).toEqual(["gpt-6.1-sol", "deepseek-v4-pro"]);
    expect(fb.used()).toBe(true);
  });
});

describe("a $$ slides job when the OpenAI host does not answer", () => {
  it("is made on the everyday models, and the card says so in one line", async () => {
    const fake = fakeModel();
    const models: string[] = [];
    const failing = {
      chatJSON: (async (o: CallOpts) => {
        models.push(o.model);
        if (o.model === "gpt-6.1-sol") throw new Error("openai: the host did not answer");
        return (fake.model.chatJSON as unknown as (o: CallOpts) => Promise<unknown>)(o);
      }) as never,
    };
    const { svc } = fakeServices({ model: failing });
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
        tier: "serious",
        hints: { outline: outlineOfRows(3) },
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
      })
    );
    await settle(svc, job.id);
    const done = fileJobSchema.parse(await readJob(svc, job.id));
    expect(done.status).toBe("done");
    // One failed $$ call, then only $ models.
    expect(models.filter((m) => m === "gpt-6.1-sol")).toHaveLength(1);
    expect(models.length).toBeGreaterThan(2);
    expect(done.flags).toContain(FELL_BACK_NOTE);
    expect(done.flags.filter((f) => f === FELL_BACK_NOTE)).toHaveLength(1);
    expect(FELL_BACK_NOTE).toBe("Made on the everyday models: the $$ service didn't answer.");
  }, 60_000);

  it("a $$ job whose host answers has no such line, and a $ job never has one", async () => {
    const fake = fakeModel();
    const { svc } = fakeServices({ model: fake.model });
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "pptx",
        tier: "serious",
        hints: { outline: outlineOfRows(3) },
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: true,
      })
    );
    await settle(svc, job.id);
    const done = fileJobSchema.parse(await readJob(svc, job.id));
    expect(done.flags).not.toContain(FELL_BACK_NOTE);
  }, 60_000);
});

async function settle(svc: FileServices, id: string) {
  await vi.waitFor(async () => expect((await svc.store.getJob(id))!.status).not.toBe("running"), {
    timeout: 30_000,
    interval: 10,
  });
}
