/**
 * The Word brief written by a model (fix round item 4): the asked length (within 25%), a Summary first, Sources last,
 * the key table kept, a figure the report marks as having no source left out and said in plain words. A fake model
 * writes it: no paid call.
 */
import { describe, expect, it, vi } from "vitest";
import { unzipSync } from "fflate";
import { fileJobSchema, fileOfferSchema, type FileJob } from "@simplesurface/shared";
import type { CallResult } from "../../moe-next/llm.js";
import { createOffer, readJob, startJob } from "../../lib/file-jobs.js";
import { briefingOf } from "../briefing.js";
import { plainWords } from "../brief.js";
import { estimateBriefUsd, writeBrief } from "../brief-model.js";
import { docxAgent } from "../docx.js";
import { snapshotOf, fakeServices, DOC_ID, THREAD, USER, WS } from "./helpers.js";

const REPORT = `# Coffee pods, Germany

For the category director. Should we launch, and with whom.

## 1 · Market size

The German coffee pod market reached €1.9B in 2025 [1]. Private label holds 21% of pod sales, up from 17% in 2023 [1]. Growth came from discounters, which now sell most pods in the country and keep widening their range of flavours every year.

| Brand | Share 2025 |
| --- | --- |
| Nespresso | 38% |
| Private label | 21% |

## 2 · Suppliers

To come

## 3 · Pricing

Discounters sell private-label pods at €2.49 for ten [1], against €4.20 for the leading brand [2]. The gap has stayed wide for three years running.

## Sources

1. [Euromonitor: coffee pods in Germany 2025](https://example.com/euromonitor)
2. [Retail price check, May 2025](https://example.com/prices)
`;

const briefing = (md = REPORT) => briefingOf(snapshotOf(md), { skipEmptyParts: false });

/** n words of plain filler that adds no figure. */
const filler = (n: number) =>
  Array.from({ length: n }, (_, i) => ["market", "pods", "buyers", "range", "growth"][i % 5]).join(
    " "
  );

/** A brief of about `body` words: Summary, the two parts, the table, and the report's own figures only. */
const written = (body: number, extra = "") =>
  [
    "## Summary",
    `The German pod market reached €1.9B in 2025 [1]. ${filler(Math.round(body * 0.2))}`,
    "## 1 · Market size",
    `Private label holds 21% of sales [1]. ${filler(Math.round(body * 0.4))} ${extra}`,
    "| Brand | Share 2025 |\n| --- | --- |\n| Nespresso | 38% |\n| Private label | 21% |",
    "## 3 · Pricing",
    `Discounters sell pods at €2.49 [1] against €4.20 [2]. ${filler(Math.round(body * 0.3))}`,
  ].join("\n\n");

function fakeModel(replies: (string | Error)[], usd = 0.004) {
  const calls: { messages: { role: string; content: unknown }[]; model: string }[] = [];
  const chatJSON = vi.fn(
    async (o: { model: string; messages: { role: string; content: unknown }[] }) => {
      calls.push({ messages: [...o.messages], model: o.model });
      const r = replies[Math.min(calls.length - 1, replies.length - 1)]!;
      if (r instanceof Error) throw r;
      const content = JSON.stringify({ markdown: r });
      return {
        data: { markdown: r },
        calls: [{ message: { role: "assistant", content }, usd } as unknown as CallResult],
      };
    }
  );
  return { model: { chatJSON: chatJSON as never }, calls };
}

const deps = (m: ReturnType<typeof fakeModel>, spend: number[] = []) => ({
  model: m.model,
  signal: new AbortController().signal,
  onSpend: (u: number) => spend.push(u),
  onStep: () => undefined,
});

const textOf = (bytes: Buffer) => {
  const xml = Buffer.from(unzipSync(new Uint8Array(bytes))["word/document.xml"]!).toString("utf8");
  return xml
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&");
};

describe("a model writes the brief at the length asked", () => {
  it("about 400 words: within 25%, Summary first, the table kept, Sources last, the cost counted", async () => {
    const m = fakeModel([written(330)]);
    const spend: number[] = [];
    const made = await docxAgent.make(briefing(), { words: "400" }, deps(m, spend) as never);
    expect(m.calls).toHaveLength(1);
    expect(spend).toEqual([0.004]);
    const text = textOf(made.bytes);
    const words = plainWords(text);
    expect(words).toBeGreaterThanOrEqual(300);
    expect(words).toBeLessThanOrEqual(500);
    expect(text).toContain("Private label");
    expect(text).toContain("Nespresso");
    expect(text).not.toMatch(/to come/i);
    expect(made.flags.join(" ")).toContain('Left out, still "To come": 2 · Suppliers.');
    expect(made.trace[0]).toMatchObject({ step: "Writing the brief", usd: 0.004 });
    const xml = Buffer.from(unzipSync(new Uint8Array(made.bytes))["word/document.xml"]!).toString(
      "utf8"
    );
    const heads = [...xml.matchAll(/<w:pStyle w:val="Heading\d"\/>.*?<\/w:p>/g)].map((x) =>
      x[0].replace(/<[^>]+>/g, "")
    );
    expect(heads[0]).toBe("Summary");
    expect(heads.at(-1)).toBe("Sources");
  });

  it("one part: no Summary is asked for, and one that only repeats the part is sent back (11 Nov)", async () => {
    const one = REPORT.replace(/## 2 · Suppliers[\s\S]*?(?=## Sources)/, "");
    const part = (body: number) =>
      [
        "## 1 · Market size",
        `The German coffee pod market reached €1.9B in 2025 [1]. ${filler(Math.round(body * 0.6))}`,
        "| Brand | Share 2025 |\n| --- | --- |\n| Nespresso | 38% |\n| Private label | 21% |",
      ].join("\n\n");
    const repeated = `## Summary\n\nThe German coffee pod market reached €1.9B in 2025 [1].\n\n${part(330)}`;
    const m = fakeModel([repeated, part(350)]);
    const out = await writeBrief(briefing(one), 300, deps(m));
    expect(String(m.calls[0]!.messages[1]!.content)).toContain("write no Summary");
    expect(String(m.calls[0]!.messages[1]!.content)).not.toContain('Start with a "## Summary"');
    expect(m.calls).toHaveLength(2);
    expect(String(m.calls[1]!.messages.at(-1)!.content)).toMatch(/leave out the Summary/);
    expect(out.brief?.markdown).not.toMatch(/^## Summary/m);
  });

  it("a brief the wrong length is sent back once with the numbers, and the right one is used", async () => {
    const m = fakeModel([written(900), written(330)]);
    const spend: number[] = [];
    const out = await writeBrief(briefing(), 400, deps(m, spend));
    expect(m.calls).toHaveLength(2);
    expect(String(m.calls[1]!.messages.at(-1)!.content)).toMatch(/between 300 and 500/);
    expect(out.brief).not.toBeNull();
    expect(out.brief!.words).toBeGreaterThanOrEqual(300);
    expect(out.brief!.words).toBeLessThanOrEqual(500);
    expect(out.usd).toBeCloseTo(0.008, 9);
  });

  it("a figure the report does not hold is sent back; twice wrong falls back to the report's own sentences", async () => {
    const m = fakeModel([written(330, "Sales reached 77% last year.")]);
    const made = await docxAgent.make(briefing(), { words: "400" }, deps(m) as never);
    expect(m.calls).toHaveLength(2);
    expect(String(m.calls[1]!.messages.at(-1)!.content)).toContain("77");
    // Fell back to the shaped brief: still the length asked, nothing invented.
    const text = textOf(made.bytes);
    expect(text).not.toContain("77%");
    expect(plainWords(text)).toBeGreaterThanOrEqual(80);
    expect(made.trace[0]!.step).toMatch(/shaped from the simpledoc instead/);
  });

  it("a failed call falls back to the shaped brief, with no file lost", async () => {
    const m = fakeModel([new Error("the host did not answer")]);
    const made = await docxAgent.make(briefing(), { words: "400" }, deps(m) as never);
    expect(made.bytes.length).toBeGreaterThan(1000);
    expect(textOf(made.bytes)).toContain("Summary");
  });

  it("a brief that leaves out every table is sent back once to keep the key one", async () => {
    const noTable = written(330).replace(/\| Brand[\s\S]*?\| Private label \| 21% \|/, "");
    const m = fakeModel([noTable, written(330)]);
    const out = await writeBrief(briefing(), 400, deps(m));
    expect(m.calls).toHaveLength(2);
    expect(String(m.calls[1]!.messages.at(-1)!.content)).toMatch(/table/);
    expect(out.brief!.markdown).toContain("Nespresso");
  });

  it("no length asked: no model call, the whole report, no Summary repeating it", async () => {
    const m = fakeModel([written(330)]);
    const made = await docxAgent.make(briefing(), {}, deps(m) as never);
    expect(m.calls).toHaveLength(0);
    expect(textOf(made.bytes)).toContain("widening their range of flavours");
    expect(textOf(made.bytes)).not.toMatch(/^Summary$/m);
  });
});

describe("a figure the report marks as having no source", () => {
  const NOTED = REPORT.replace(
    "Private label holds 21% of pod sales, up from 17% in 2023 [1].",
    "Private label holds 21% of pod sales (to check: the source says 19%)."
  );

  it("is left out of the DOCX file with its sentence, and the card says nothing of it (CEO, 22 Oct)", async () => {
    const made = await docxAgent.make(briefing(NOTED), {}, {
      onStep: () => undefined,
      onSpend: () => undefined,
      signal: new AbortController().signal,
    } as never);
    expect(made.flags.join(" ")).not.toMatch(/no source/);
    expect(textOf(made.bytes)).not.toContain("Private label holds 21% of pod sales");
    expect(made.flags.join(" ")).not.toMatch(/traced|check/i);
  });
});

describe("what the Word brief costs", () => {
  it("is priced only when a length is asked, and by the tier's writer", () => {
    const snap = snapshotOf();
    expect(docxAgent.quote(snap).usd).toBe(0);
    expect(docxAgent.quote(snap, { words: 400 }, "casual").usd).toBeGreaterThan(0);
    expect(estimateBriefUsd("serious")).toBeGreaterThan(estimateBriefUsd("casual"));
    // Cheap: about a cent of provider cost on the casual tier.
    expect(estimateBriefUsd("casual")).toBeLessThan(0.05);
  });

  it("a Word job with a length writes the brief, spends about a cent, is not stopped by its cap, and is charged", async () => {
    const m = fakeModel([written(330)], 0.012);
    const { svc, calls } = fakeServices({ model: m.model });
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "docx",
        request: {
          what: "a Word brief of about 400 words",
          assumptions: null,
          answers: null,
          uploads: null,
        },
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await vi.waitFor(
      async () => expect((await svc.store.getJob(job.id))!.status).not.toBe("running"),
      { timeout: 20_000, interval: 10 }
    );
    const done: FileJob = fileJobSchema.parse(await readJob(svc, job.id));
    expect(done.status).toBe("done");
    expect(m.calls).toHaveLength(1);
    expect(calls.settle).toHaveLength(1);
    expect(calls.settle[0]!.billedUsd).toBeCloseTo(0.012, 9);
    expect(done.chargedUsd).toBeGreaterThan(0);
  }, 30_000);

  it("a Word job with no length is free as before", async () => {
    const m = fakeModel([written(330)]);
    const { svc, calls } = fakeServices({ model: m.model });
    const offer = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "docx",
      })
    );
    const job = fileJobSchema.parse(
      await startJob(svc, offer.offerId, {
        userId: USER,
        answers: {},
        onlyPartsWithMaterial: false,
      })
    );
    await vi.waitFor(
      async () => expect((await svc.store.getJob(job.id))!.status).not.toBe("running"),
      { timeout: 20_000, interval: 10 }
    );
    expect(m.calls).toHaveLength(0);
    expect(calls.settle).toEqual([]);
  }, 30_000);
});
