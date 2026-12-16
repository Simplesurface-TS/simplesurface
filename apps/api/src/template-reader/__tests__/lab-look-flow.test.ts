/**
 * The template's look rides the ONE lab record end to end: seeded on the firstOutline card → Research's replacement
 * card (which never sends labTemplate) → Start (answers.labTemplate) → Make → the plan, the preview pages and the
 * .pptx are drawn in the template's palette and font, and the output check reads it back from the file. A deck with
 * no lab record draws classic exactly as before. Fake model, in-memory store; no database, no paid call.
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import { createOffer, startJob, type FileServices } from "../../lib/file-jobs.js";
import { planOf } from "../../slide-maker/plan-file.js";
import { pagesOf } from "../../slide-maker/make.js";
import { readFacts } from "../../slide-maker/facts.js";
import { slideTheme } from "../../slide-maker/theme.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import type { OutlineIn } from "../../document-agents/deck-material.js";
import { fakeServices, THREAD, USER, WS } from "../../document-agents/__tests__/helpers.js";
import { checkLookCarried } from "../lab-look-check.js";
import { capLabTemplate, labTemplateFromCompile } from "../lab-template.js";
import { readTemplateLook } from "../template-look.js";
import { themedTemplate } from "./fixtures/synthetic-template.js";

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Launch with one discounter first", from: { answers: [3] } },
];

function services(files: Map<string, Buffer>): FileServices {
  return fakeServices({
    model: fakeModel().model,
    material: async () => {
      throw new Error("a deck never reads the chat file material");
    },
    putFile: async (path, bytes) => {
      files.set(path, bytes);
    },
  }).svc;
}

/** Seed (lab record on the firstOutline card), then Research's replacement card, as make_file sends it. */
async function researched(
  svc: FileServices,
  labTemplate?: ReturnType<typeof labTemplateFromCompile>
) {
  fileOfferSchema.parse(
    await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides" },
      hints: {
        outline: OUTLINE.map((r) => ({ title: r.title, from: {} })),
        firstOutline: true,
        title: "Lab look",
        skillClear: true,
        ...(labTemplate ? { labTemplate } : {}),
      },
    })
  );
  // Research's make_file: researched rows, no labTemplate (it is not on the tool's schema).
  return fileOfferSchema.parse(
    await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides" },
      hints: { outline: OUTLINE, title: "Lab look", skillClear: true },
    })
  );
}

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
  return { stored, pptx, file: planOf(pptx)! };
}

const xmlOf = (pptx: Buffer, re: RegExp) =>
  Object.entries(unzipSync(new Uint8Array(pptx)))
    .filter(([k]) => re.test(k))
    .map(([, v]) => strFromU8(v))
    .join("\n");

describe("the template's look reaches the deck (lab record, end to end)", () => {
  it("survives Research's replacement card and Start; the plan, pages and .pptx are in its palette and font", async () => {
    const files = new Map<string, Buffer>();
    const svc = services(files);
    const tokens = readTemplateLook(themedTemplate()).tokens;
    const labTemplate = labTemplateFromCompile({
      name: "Synthetic",
      slots: [
        {
          n: 1,
          title: "Cover",
          sourceFile: "slide1.xml",
          fit: "supported",
          classic: { note: "Cover/title treated as Classic cover chrome." },
        },
        {
          n: 2,
          title: "Market",
          sourceFile: "slide2.xml",
          fit: "supported",
          classic: { note: "x" },
        },
        { n: 3, title: "Plan", sourceFile: "slide3.xml", fit: "supported", classic: { note: "x" } },
      ],
      themeTokens: tokens,
    });
    const next = await researched(svc, labTemplate);

    // The replacement card carries the record, look tokens and all.
    const card = await svc.store.getOffer(next.offerId);
    expect(card!.detail.hints?.labTemplate?.theme).toEqual(tokens);

    const { stored, pptx, file } = await made(svc, files, next.offerId);
    // Start put the record on the job's answers, look tokens intact.
    expect(capLabTemplate(JSON.parse(stored.detail.answers.labTemplate!))?.theme).toEqual(tokens);

    // The plan carries the template palette (so every later edit keeps it).
    expect(file.plan.labPalette).toMatchObject({
      accent: "#C2185B",
      band: "#263238",
      titleInk: "#263238",
      font: "Georgia",
    });

    // Preview pages: every page set in Georgia, the cover's band in the template's dark.
    const pages = pagesOf(file.plan, readFacts(file.facts));
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) expect(p.layout.font).toBe("Georgia");
    expect(JSON.stringify(pages.map((p) => p.layout.elements))).toContain("#263238");

    // The .pptx: runs name Georgia, never Arial; the template's colours are painted; the theme names Georgia too.
    const slides = xmlOf(pptx, /^ppt\/slides\/slide\d+\.xml$/);
    expect(slides).toContain('typeface="Georgia"');
    expect(slides).not.toContain('typeface="Arial"');
    expect(slides).toContain("263238");
    const theme = xmlOf(pptx, /^ppt\/theme\/theme\d+\.xml$/);
    expect(theme).toMatch(/<a:minorFont>\s*<a:latin[^>]*typeface="Georgia"/);
    expect(theme).toContain('<a:accent1><a:srgbClr val="C2185B"/>');

    // The output check reads the look back from the file.
    const check = checkLookCarried(new Uint8Array(pptx), tokens)!;
    expect(check.fonts.verdict).toBe("match");
    expect(check.title).toMatchObject({ want: "#263238", got: "#263238", verdict: "match" });
    expect(check.body.verdict).toBe("match");
    expect(check.accent.verdict).toBe("match");
    // The palette alone never carries the look: with no frame to hold the deck to, at most "partly"
    // (lab-frame-flow.test.ts holds a framed deck to its template's frame).
    expect(check.frame).toBeNull();
    expect(check.carried).toBe("partly");
  }, 60_000);

  it("no lab record: the deck is classic exactly as before (no palette on the plan, Arial, classic colours)", async () => {
    const files = new Map<string, Buffer>();
    const svc = services(files);
    const next = await researched(svc);
    const { stored, pptx, file } = await made(svc, files, next.offerId);
    expect(stored.detail.answers.labTemplate).toBeUndefined();
    expect(file.plan).not.toHaveProperty("labPalette");
    const classic = slideTheme("classic");
    for (const p of pagesOf(file.plan, readFacts(file.facts)))
      expect(p.layout.font ?? "Arial").toBe(classic.font ?? "Arial");
    const slides = xmlOf(pptx, /^ppt\/slides\/slide\d+\.xml$/);
    expect(slides).not.toContain('typeface="Georgia"');
    expect(slides).toContain(classic.band.slice(1));
  }, 60_000);
});
