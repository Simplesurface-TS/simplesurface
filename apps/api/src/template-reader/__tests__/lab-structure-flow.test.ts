/**
 * The template's structure end to end: a library record seeded on the first card survives Research's replacement and
 * Start; at Make the planner sees the library (never a layout laid on a row by position), its pick is checked by code
 * and stored on the file's plan (plan.slides[i].planned.tpl) and the job (labPlanned[i].tpl, labVerify.rows[i]), and
 * the grade reads the drawn slides. The no-template arm (labClear) inherits no record. Fake model, in-memory store.
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import { createOffer, startJob, type FileServices } from "../../lib/file-jobs.js";
import { planOf } from "../../slide-maker/plan-file.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import type { OutlineIn } from "../../document-agents/deck-material.js";
import { fakeServices, THREAD, USER, WS } from "../../document-agents/__tests__/helpers.js";
import { labTemplateFromCompile } from "../lab-template.js";
import { gradeByPick, libraryOf } from "../lab-structure.js";
import { CONSULTING_REPORT_SLOTS } from "./fixtures/consulting-report-slots.js";

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Launch with one discounter first", from: { answers: [3] } },
];

const record = () =>
  labTemplateFromCompile({ name: "Consulting Report", slots: CONSULTING_REPORT_SLOTS });

function services(files: Map<string, Buffer>, texts: string[]): FileServices {
  return fakeServices({
    model: fakeModel({
      // The planner picks the options comparison for row 1, and an id the template does not have for row 2.
      planExtra: (at, text) => {
        texts.push(text);
        return at === 0 ? { tpl: "t16", why: "" } : { tpl: "t99", why: "a mix of both" };
      },
    }).model,
    material: async () => {
      throw new Error("a deck never reads the chat file material");
    },
    putFile: async (path, bytes) => {
      files.set(path, bytes);
    },
  }).svc;
}

const offer = (svc: FileServices, hints: Record<string, unknown>) =>
  createOffer(svc, {
    threadId: THREAD,
    workspaceId: WS,
    userId: USER,
    documentId: null,
    format: "pptx",
    request: { what: "slides" },
    hints: { title: "Pods", skillClear: true, ...hints },
  });

async function made(svc: FileServices, files: Map<string, Buffer>, offerId: string) {
  const job = fileJobSchema.parse(
    await startJob(svc, offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: false })
  );
  await vi.waitFor(
    async () => expect((await svc.store.getJob(job.id))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  const stored = (await svc.store.getJob(job.id))!;
  expect(stored.status).toBe("done");
  const pptx = [...files.entries()].find(([p]) => p.endsWith(".pptx"))![1];
  return { stored, file: planOf(pptx)! };
}

describe("the template's structure reaches the deck by meaning (lab record, end to end)", () => {
  it("the planner picks from the library; code checks the pick; the pick is stored and graded on the drawn slides", async () => {
    const files = new Map<string, Buffer>();
    const texts: string[] = [];
    const svc = services(files, texts);
    // Seed: rows with layouts from their slots (positions the replacement card will not keep).
    fileOfferSchema.parse(
      await offer(svc, {
        outline: OUTLINE.map((r) => ({
          title: r.title,
          from: {},
          labSkeleton: "panel",
          labBlocks: ["points"],
        })),
        firstOutline: true,
        labTemplate: record(),
      })
    );
    const next = fileOfferSchema.parse(await offer(svc, { outline: OUTLINE }));
    const { stored, file } = await made(svc, files, next.offerId);

    // The planner saw the library and the rule, and no layout laid on a row by position.
    const call = texts[0]!;
    expect(call).toContain("THE ANALYST'S TEMPLATE");
    expect(call).toContain("t16 · Options comparison · full + table");
    expect(call).toContain('"tpl":"t4","why":"…"');
    expect(call).not.toContain("This slide's layout in the template");

    // The pick on the file's plan: plan.slides[i].planned.tpl; an unknown id dropped by code, said why.
    expect(file.plan.slides[0]!.planned.tpl).toBe("t16");
    expect(file.plan.slides[1]!.planned.tpl).toBeUndefined();
    expect(file.plan.slides[1]!.planned.why).toMatch(
      /picked t99, which the template does not have/
    );
    // …and on the job: labPlanned[i].tpl, labVerify.rows[i] (graded on the drawn slide).
    expect(stored.detail.labPlanned?.[0]?.tpl).toBe("t16");
    expect(stored.detail.labVerify?.rows[0]).toMatchObject({ tpl: "t16" });
    expect(stored.detail.labVerify?.rows[0]?.grade).toMatch(/^(met|partly|not)$/);
    expect(stored.detail.labVerify?.rows[0]?.drawn?.skeleton).toBeTruthy();
    // The same grade, read again from the file (as the grade route does).
    const again = gradeByPick({
      slides: file.plan.slides.map((s) => ({ planned: s.planned, slide: s.slide })),
      library: libraryOf(record()),
    });
    expect(again[0]!.grade).toBe(stored.detail.labVerify?.rows[0]?.grade);
    expect(again[1]!.grade).toBe("none");
  }, 60_000);

  it("the forced arm draws the picked slide's layout", async () => {
    const files = new Map<string, Buffer>();
    const svc = services(files, []);
    const o = fileOfferSchema.parse(
      await offer(svc, { outline: OUTLINE, labTemplate: record(), labForceLayout: true })
    );
    const { file } = await made(svc, files, o.offerId);
    expect(file.plan.slides[0]!.planned).toMatchObject({
      tpl: "t16",
      skeleton: "full",
      blocks: ["table"],
    });
  }, 60_000);

  it("the no-template arm (labClear) inherits no record from the card it replaces, and plans as a normal deck", async () => {
    const files = new Map<string, Buffer>();
    const texts: string[] = [];
    const svc = services(files, texts);
    await offer(svc, { outline: OUTLINE, labTemplate: record() });
    const none = fileOfferSchema.parse(await offer(svc, { outline: OUTLINE, labClear: true }));
    const card = await svc.store.getOffer(none.offerId);
    expect(card!.detail.hints?.labTemplate).toBeUndefined();
    const { stored, file } = await made(svc, files, none.offerId);
    expect(stored.detail.answers.labTemplate).toBeUndefined();
    expect(texts[0]).not.toContain("THE ANALYST'S TEMPLATE");
    expect(file.plan).not.toHaveProperty("labPalette");
  }, 60_000);

  it("a re-seed of a changed record in the same chat is a new card, never the stale one", async () => {
    const svc = services(new Map(), []);
    const a = fileOfferSchema.parse(await offer(svc, { outline: OUTLINE, labTemplate: record() }));
    const same = fileOfferSchema.parse(
      await offer(svc, { outline: OUTLINE, labTemplate: record() })
    );
    expect(same.offerId).toBe(a.offerId);
    const changed = { ...record(), theme: { lookV: "1", accent: "#C2185B" } };
    const b = fileOfferSchema.parse(await offer(svc, { outline: OUTLINE, labTemplate: changed }));
    expect(b.offerId).not.toBe(a.offerId);
  }, 60_000);
});
